// Generators: layer types that build a whole part of a planet from a few authored settings, rather than a pattern.
// This one, Topobathy, builds the surface's elevation above and below a shoreline datum: continents, the land's
// topography and the seabed's bathymetry, on the sphere (no seam, no pinching).
//
// Elevation e runs -1 (the deepest trench) .. 0 (the datum: the continents' edge) .. 1 (the highest peak).
//   - Continents: a low-frequency field, part noise and part plates (continental or oceanic crust), thresholded so
//     the land covers the asked fraction of the sphere's area (the threshold is measured on the GPU, see prepare()).
//     A land guide painted with the brush (white: land, black: sea) overrides it locally.
//   - Plates: Voronoi cells on the sphere with warped edges, each turning about its own axis. Where two meet,
//     closing motion raises mountain belts on land and digs trenches at sea; opening motion splits rift valleys on
//     land and lifts mid-ocean ridges at sea.
//   - Topography: lowlands rising inland, hills, collision belts, interior ranges, rifts, plateaus (terraces).
//   - Bathymetry: continental shelf, slope, abyssal plain with abyssal hills, ridges, trenches, seamounts.
//   - A fluid (none, liquid, ice or lava) fills everything below its level. With none, the low ground is dry basin:
//     the same generator makes airless and desert worlds.
// The height map: datum + e x land relief above it, datum + e x sea depth below it; the fluid's surface flattens
// it (optional). The layer's region can come from the generator: land, mountain, water, deep water, ice or lava.
(function () {
'use strict';
const G = window.GENERATORS = window.GENERATORS || {};
const MAXP = 24;

// ---------- GLSL ----------
const LIB = `
uniform int uPN; uniform vec4 uPl[${MAXP}]; uniform vec3 uOm[${MAXP}];
uniform vec3 uSeedOff;
uniform float uContScale, uContWarp, uCoastRough, uPlateCrust, uPlateWarp;
struct Plates { int i1; int i2; float bd; float conv; float crust; };
float plateConv( vec3 q, int i, int j ) {   // how fast plates i and j close at q (> 0: they close)
  vec3 t = uPl[j].xyz - uPl[i].xyz; t -= q * dot( q, t ); t /= max( length( t ), 1e-5 );   // towards the other plate
  return dot( cross( uOm[i], q ) - cross( uOm[j], q ), t ); }
// The crust and the closing speed blend over every plate nearby, not only the nearest two: where the second nearest
// changes (near a point where three plates meet) those would jump, and cut a cliff through land and coast. With only two
// plates near they are those two's own. Every sum is the same whichever plate is called nearest, so nothing jumps.
Plates plates( vec3 P ) {
  vec3 s = P * 2.0 + uSeedOff;
  vec3 q = normalize( P + uPlateWarp * vec3( fbm( s + vec3( 1.3, 7.1, 4.4 ), 4, 2.0, 0.5 ), fbm( s + vec3( 8.2, 2.6, 5.9 ), 4, 2.0, 0.5 ),
                                            fbm( s + vec3( 3.7, 9.4, 0.8 ), 4, 2.0, 0.5 ) ) );
  float d1 = 9.0, d2 = 9.0; int i1 = 0, i2 = 0;
  float nd[6]; int ni[6]; for( int k = 0; k < 6; ++k ) { nd[k] = 9.0; ni[k] = -1; }   // the six nearest
  for( int i = 0; i < min( uPN, ${MAXP} ) + uLoop0; ++i ) {
    float d = acos( clamp( dot( q, uPl[i].xyz ), -1.0, 1.0 ) );
    int id = i; for( int k = 0; k < 6; ++k ) if( d < nd[k] ) { float td = nd[k]; int ti = ni[k]; nd[k] = d; ni[k] = id; d = td; id = ti; } }
  d1 = nd[0]; i1 = max( ni[0], 0 ); d2 = nd[1]; i2 = max( ni[1], 0 );
  Plates r; r.i1 = i1; r.i2 = i2; r.bd = ( d2 - d1 ) * 0.5;   // radians of arc to the boundary (about)
  // the sixth fades out, so which plate it is doesn't show either
  float cut = ni[5] < 0 ? 0.0 : exp( ( d2 - nd[5] ) / 0.06 ), w[5], cr = 0.0, crw = 0.0, cv = 0.0, cvw = 0.0;
  for( int k = 0; k < 5; ++k ) {
    w[k] = ni[k] < 0 ? 0.0 : max( exp( ( d2 - nd[k] ) / 0.06 ) - cut, 0.0 ); if( ni[k] < 0 ) continue;
    float s = smoothstep( 0.0, 0.28, nd[k] - d1 ), f = ( 1.0 - s ) / ( 1.0 + s );
    if( ni[5] >= 0 ) { float s5 = smoothstep( 0.0, 0.28, nd[5] - d1 ); f = max( f - ( 1.0 - s5 ) / ( 1.0 + s5 ), 0.0 ); }
    cr += f * uPl[ni[k]].w; crw += f; }
  for( int i = 0; i < 4; ++i ) for( int j = i + 1; j < 5; ++j ) {
    float ww = w[i] * w[j]; if( ww <= 0.0 ) continue; cv += ww * plateConv( q, ni[i], ni[j] ); cvw += ww; }
  r.conv = cvw > 0.0 ? cv / cvw : 0.0; r.crust = crw > 0.0 ? cr / crw : uPl[i1].w;
  return r; }
vec3 contP( vec3 P ) {
  vec3 p = P * uContScale + uSeedOff;
  return p + uContWarp * vec3( fbm( p * 0.7 + vec3( 5.2, 1.3, 7.1 ), 4, 2.0, 0.5 ), fbm( p * 0.7 + vec3( 1.7, 9.2, 3.4 ), 4, 2.0, 0.5 ),
                               fbm( p * 0.7 + vec3( 8.3, 2.8, 6.6 ), 4, 2.0, 0.5 ) ); }
float coastDetail( vec3 P ) { return fbm( contP( P ) * 4.0 + vec3( 2.2, 6.1, 9.9 ), 6, 2.0, 0.55 ) * uCoastRough * 0.35; }
// the continents before the threshold: broad shapes + the plates' crust + the coastline's detail
float continentRaw( vec3 P, Plates pl ) { return fbm( contP( P ), 4, 2.0, 0.5 ) + pl.crust * uPlateCrust * 0.35 + coastDetail( P ); }
`;

// the elevation: continentality, then topography above the datum and bathymetry below it (shared with the Planet generator)
const ELEV = `
uniform float uThr, uNorm;   // land where continentRaw > uThr; uNorm scales it to about -1..1
uniform sampler2D uGuide; uniform float uGuideK;
uniform float uLowland, uUplift, uHills, uHillScale, uMount, uMountW, uRanges, uRifts, uPlat, uPlatSteps, uMountLine, uRangeGate, uRangeChains;
float gMtn;   // set by topoElev: 1 in mountain ground (a collision belt or an interior range's footprint), 0 elsewhere
uniform float uShelfW, uShelfD, uSlopeW, uAbyss, uAbyssHills, uRidges, uTrench, uSeamounts;
float belt( float bd, float wDeg ) { float w = max( wDeg, 0.05 ) * PI / 180.0; return exp( -( bd * bd ) / ( w * w ) ); }
// continentality: 0 at the coast, + inland, - out to sea (about -1..1)
float topoCs( vec2 uv, vec3 P, Plates pl ) {
  float cs = ( continentRaw( P, pl ) - uThr ) * uNorm;
  vec4 g = texture( uGuide, uv );
  if( g.a > 0.0 ) cs = mix( cs, ( g.r * 2.0 - 1.0 ) * uGuideK + coastDetail( P ) * uNorm, g.a );
  return cs; }
// elevation -1 (deepest) .. 0 (datum) .. 1 (highest)
float topoElev( vec3 P, Plates pl, float cs ) {
  vec3 p = P + uSeedOff * 0.37;
  float conv = clamp( pl.conv * 1.5, -1.0, 1.0 );
  float bm = belt( pl.bd, uMountW ), coll = bm * max( conv, 0.0 ), opening = max( -conv, 0.0 );
  float rd = ridged( p * 6.0, 8, 2.0, 0.5 );
  float e; gMtn = 0.0;
  if( cs >= 0.0 ) {
    float inl = smoothstep( 0.0, max( uUplift, 0.01 ), cs ), coast = smoothstep( 0.0, 0.06, cs );
    e = inl * uLowland;
    e += uHills * 0.12 * ( 0.5 + 0.5 * fbm( p * uHillScale, 6, 2.0, 0.5 ) ) * ( 0.3 + 0.7 * inl ) * coast;
    e += uMount * coll * ( 0.35 + 0.65 * rd ) * coast * 0.9;
    // interior ranges: blobs (Topobathy's) or chains along the zero lines of a warped noise, as Earth's ranges run
    float rv = 0.5 + 0.5 * fbm( p * 2.2 + vec3( 3.3, 1.1, 7.7 ), 4, 2.0, 0.5 );
    if( uRangeChains > 0.0 ) { vec3 q = p * 1.6 + vec3( 5.1, 2.7, 0.4 ); q += 0.35 * vec3( fbm( q * 1.3, 3, 2.0, 0.5 ), fbm( q * 1.3 + 7.1, 3, 2.0, 0.5 ), fbm( q * 1.3 + 3.9, 3, 2.0, 0.5 ) );
      float ch = 1.0 - abs( fbm( q, 4, 2.0, 0.5 ) ) * 2.2;
      rv = mix( rv, 0.75 * ch + 0.25 * rv, uRangeChains ); }
    float rm = smoothstep( uRangeGate, uRangeGate + 0.2, rv );
    e += uRanges * rm * rd * 0.5 * inl;
    gMtn = max( step( 0.001, uMount ) * smoothstep( 0.2, 0.45, coll ) * coast, step( 0.001, uRanges ) * smoothstep( 0.25, 0.6, rm ) * smoothstep( 0.0, 0.12, inl ) );
    e -= uRifts * belt( pl.bd, uMountW * 0.4 ) * opening * 0.15 * coast;
    if( uPlat > 0.0 && e > 0.0 ) { float s = max( uPlatSteps, 1.0 ), t = e * s; e = mix( e, ( floor( t ) + smoothstep( 0.3, 0.7, fract( t ) ) ) / s, uPlat ); }
  } else {
    float d = -cs, sw = max( uShelfW, 1e-3 );
    float ab = smoothstep( sw, sw + max( uSlopeW, 1e-3 ), d );
    e = -( d < sw ? uShelfD * d / sw : mix( uShelfD, uAbyss, ab ) );
    e += uAbyssHills * 0.06 * fbm( p * 10.0, 5, 2.0, 0.5 ) * ab;
    float rb = belt( pl.bd, uMountW * 1.6 ) * opening;   // mid-ocean ridges: a broad swell, a rift down the axis
    e += uRidges * ab * ( rb * ( 0.32 + 0.12 * rd ) - belt( pl.bd, uMountW * 0.15 ) * opening * 0.06 );
    e -= uTrench * belt( pl.bd, uMountW * 0.35 ) * max( conv, 0.0 ) * 0.45 * smoothstep( 0.0, 0.06, d );
    vec2 w = worley( p * 9.0 + vec3( 4.4, 0.3, 2.1 ) );
    float gate = smoothstep( 0.15, 0.45, 0.5 + 0.5 * fbm( p * 3.0 + vec3( 9.1, 3.3, 0.7 ), 3, 2.0, 0.5 ) );
    e += uSeamounts * 0.3 * pow( max( 0.0, 1.0 - w.x * 2.4 ), 2.0 ) * gate * ab;
  }
  return clamp( e, -1.0, 1.0 ); }
`;

const LAYER = LIB + ELEV + `
uniform float uDatum, uLandRelief, uSeaDepth, uFluid, uFluidLevel, uFlatten, uDeepAt;
uniform float uLandRough, uBasinRough, uFluidRough; uniform vec3 uFluidEm; uniform int uView;
uniform int uGN2, uGN3; uniform float uGP2[8], uGP3[8]; uniform vec3 uGC2[8], uGC3[8];
vec3 basinGrad( float v ) {
  if( uGN2 < 1 ) return vec3( v ); if( v <= uGP2[0] ) return uGC2[0];
  for( int i = 1; i < 8; ++i ) { if( i >= uGN2 ) break; if( v <= uGP2[i] ) return mix( uGC2[i - 1], uGC2[i], ( v - uGP2[i - 1] ) / max( uGP2[i] - uGP2[i - 1], 1e-5 ) ); }
  return uGC2[uGN2 - 1]; }
vec3 fluidGrad( float v ) {
  if( uGN3 < 1 ) return vec3( v ); if( v <= uGP3[0] ) return uGC3[0];
  for( int i = 1; i < 8; ++i ) { if( i >= uGN3 ) break; if( v <= uGP3[i] ) return mix( uGC3[i - 1], uGC3[i], ( v - uGP3[i - 1] ) / max( uGP3[i] - uGP3[i - 1], 1e-5 ) ); }
  return uGC3[uGN3 - 1]; }
vec3 plateHue( float h ) { return clamp( abs( fract( h + vec3( 0.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 ) - 1.0, 0.0, 1.0 ); }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  Plates pl = plates( P );
  float cs = topoCs( uv, P, pl );
  float conv = clamp( pl.conv * 1.5, -1.0, 1.0 );
  float e = topoElev( P, pl, cs );
  float h = uDatum + ( e > 0.0 ? e * uLandRelief : e * uSeaDepth );
  float fl = uDatum + ( uFluidLevel > 0.0 ? uFluidLevel * uLandRelief : uFluidLevel * uSeaDepth );
  // the shoreline and the land / basin edge blend over about a pixel (no stair-steps)
  float aa = max( fwidth( e ) * 0.75, 1e-5 );
  float wt = uFluid > 0.5 ? smoothstep( uFluidLevel + aa, uFluidLevel - aa, e ) : 0.0;
  bool wet = wt > 0.5;
  float depth = uFluidLevel - e, up = smoothstep( -aa, aa, e );
  vec3 col = mix( basinGrad( max( -e, 0.0 ) ), gradient( max( e, 0.0 ) ), up ); float ro = mix( uBasinRough, uLandRough, up ); vec3 em = vec3( 0.0 );
  gRegion = e >= uMountLine ? 1.0 : 0.0;
  if( wt > 0.0 ) {
    col = mix( col, fluidGrad( clamp( depth / max( uFluidLevel + 1.0, 0.05 ), 0.0, 1.0 ) ), wt ); ro = mix( ro, uFluidRough, wt );
    if( wet ) gRegion = uFluid < 1.5 ? ( depth > uDeepAt ? 3.0 : 2.0 ) : uFluid < 2.5 ? 4.0 : 5.0;
    if( uFluid > 2.5 ) em = uFluidEm * wt;
    if( uFlatten > 0.5 ) h = mix( h, max( h, fl ), wt );
  }
  if( uView == 1 ) { col = vec3( e * 0.5 + 0.5 ); if( wet ) col *= vec3( 0.55, 0.75, 1.0 ); if( abs( e - uFluidLevel ) < 0.004 && uFluid > 0.5 ) col = vec3( 1.0, 0.9, 0.2 ); }
  if( uView == 2 ) col = cs >= 0.0 ? mix( vec3( 0.25, 0.2, 0.1 ), vec3( 1.0, 0.85, 0.4 ), clamp( cs, 0.0, 1.0 ) ) : mix( vec3( 0.1, 0.2, 0.3 ), vec3( 0.05, 0.25, 0.9 ), clamp( -cs, 0.0, 1.0 ) );
  if( uView == 3 ) {
    col = plateHue( fract( float( pl.i1 ) * 0.618034 ) ) * ( uPl[pl.i1].w > 0.0 ? 0.75 : 0.35 ) + 0.1;
    float edge = belt( pl.bd, 0.6 );
    col = mix( col, conv > 0.15 ? vec3( 1.0, 0.15, 0.1 ) : conv < -0.15 ? vec3( 0.2, 0.6, 1.0 ) : vec3( 1.0, 0.9, 0.2 ), edge ); }
  m = Mat( col, h, ro, 0.0, em, 0.0 ); }`;

// the continents' raw field into a small float target, for the land fraction's threshold
const STATS = LIB + `
out vec4 o;
void main() { vec3 P = sphereP( mapUV() ); o = vec4( continentRaw( P, plates( P ) ), 0.0, 0.0, 1.0 ); }`;

// ---------- plates (from the seed, on the CPU) ----------
function rng(seed) { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function unit(r) { const z = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - z * z); return [s * Math.cos(a), z, s * Math.sin(a)]; }
function platesOf(P) {
  const n = Math.max(1, Math.min(MAXP, Math.round(P.plates ?? 12))), r = rng(Math.imul((P.seed ?? 1) | 0, 0x9E3779B1) + 97);
  const pos = new Float32Array(MAXP * 4), om = new Float32Array(MAXP * 3);
  // centres: random, but not too close (best of a few tries each)
  const cs = [];
  for (let i = 0; i < n; i++) {
    let best = null, bd = -1;
    for (let t = 0; t < 8; t++) { const c = unit(r); const d = cs.reduce((m, q) => Math.min(m, 1 - (c[0] * q[0] + c[1] * q[1] + c[2] * q[2])), 9); if (d > bd) { bd = d; best = c; } }
    cs.push(best);
  }
  const land = P.landFraction ?? 0.35;
  cs.forEach((c, i) => {
    pos.set([c[0], c[1], c[2], r() < land ? 1 : -1], i * 4);
    const ax = unit(r), sp = (0.4 + 0.6 * r()) * (P.plateSpeed ?? 1);
    om.set([ax[0] * sp, ax[1] * sp, ax[2] * sp], i * 3);
  });
  return {n, pos, om};
}
function seedOff(seed) { const s = (window.ComposerConst.seedOf((seed ?? 1) + 311)) >>> 0; return [(s & 1023) / 10.24, ((s >>> 10) & 1023) / 10.24, ((s >>> 20) & 1023) / 10.24]; }

function fieldUniforms(c, P) {
  const pl = platesOf(P), gl = c.gl;
  c.u1i('uPN', pl.n); gl.uniform4fv(c.L('uPl[0]'), pl.pos); gl.uniform3fv(c.L('uOm[0]'), pl.om);
  gl.uniform1ui(c.L('seedU'), window.ComposerConst.seedOf(P.seed ?? 1));
  c.u3f('uSeedOff', seedOff(P.seed));
  c.u1f('uContScale', P.continentScale ?? 1.6); c.u1f('uContWarp', P.continentWarp ?? 0.6); c.u1f('uCoastRough', P.coastRoughness ?? 0.5);
  c.u1f('uPlateCrust', P.plateInfluence ?? 0.5); c.u1f('uPlateWarp', P.plateWarp ?? 0.25);
}

// The land fraction's threshold: the raw field at 256 x 128, its area-weighted quantile. Cached per setting.
const STAT_KEYS = ['seed', 'plates', 'plateSpeed', 'landFraction', 'continentScale', 'continentWarp', 'coastRoughness', 'plateInfluence', 'plateWarp'];
function prepare(c, doc, L) { return thresholds(c, L.params); }
function thresholds(c, P) {
  const key = JSON.stringify(STAT_KEYS.map(k => P[k]));
  c.topoStats = c.topoStats || new Map();
  if (c.topoStats.has(key)) return c.topoStats.get(key);
  const W = 256, H = 128, K = window.ComposerConst;
  const t = c.tex(W, H, 'rgba32f', null, {nearest: true});
  c.use(c.prog('topobathy:stats', K.HEAD + K.NOISE + STATS));
  fieldUniforms(c, P);
  c.draw([t], W, H, {fullW: W, fullH: H, offY: 0});
  const f = c.readFloat(t, 0, 0, W, H); c.free(t);
  const v = new Float32Array(W * H), w = new Float32Array(W * H);
  let tot = 0;
  for (let y = 0; y < H; y++) { const wy = Math.cos(((y + 0.5) / H - 0.5) * Math.PI); for (let x = 0; x < W; x++) { const i = y * W + x; v[i] = f[i * 4]; w[i] = wy; tot += wy; } }
  const idx = Array.from(v.keys()).sort((a, b) => v[b] - v[a]);   // high (land) first
  const lf = Math.max(0, Math.min(1, P.landFraction ?? 0.35));
  let thr;
  if (lf <= 0) thr = v[idx[0]] + 0.01;
  else if (lf >= 1) thr = v[idx[idx.length - 1]] - 0.01;
  else { let acc = 0, j = 0; for (; j < idx.length - 1; j++) { acc += w[idx[j]]; if (acc >= lf * tot) break; } thr = v[idx[j]]; }
  let dev = 0; for (let i = 0; i < v.length; i++) dev += Math.abs(v[i] - thr) * w[i];
  const st = {thr, norm: 1 / Math.max(2 * dev / tot, 1e-3)};
  if (c.topoStats.size > 64) c.topoStats.clear();
  c.topoStats.set(key, st);
  return st;
}

const FLUIDS = {none: 0, liquid: 1, ice: 2, lava: 3};
const VIEWS = {result: 0, elevation: 1, continents: 2, plates: 3};
// the elevation's uniforms (LIB + ELEV): P the settings, guideL the layer whose 'pa' raster is the land guide
function elevUniforms(c, P, st, guideL) {
  fieldUniforms(c, P);
  c.u1f('uThr', st.thr); c.u1f('uNorm', st.norm);
  c.sampler('uGuide', (guideL && c.paintTex(guideL, 'pa', false)) || c.zero); c.u1f('uGuideK', P.guideStrength ?? 0.6);
  c.u1f('uLowland', P.lowlands ?? 0.12); c.u1f('uUplift', P.uplift ?? 0.35); c.u1f('uHills', P.hills ?? 0.35); c.u1f('uHillScale', P.hillScale ?? 8);
  c.u1f('uMount', P.mountains ?? 0.8); c.u1f('uMountW', P.mountainWidth ?? 4); c.u1f('uRanges', P.ranges ?? 0.3); c.u1f('uRifts', P.rifts ?? 0.3);
  c.u1f('uPlat', P.plateaus ?? 0); c.u1f('uPlatSteps', P.plateauSteps ?? 6); c.u1f('uMountLine', P.mountainLine ?? 0.45); c.u1f('uRangeGate', P.rangeGate ?? 0.55); c.u1f('uRangeChains', P.rangeChains ?? 0);
  c.u1f('uShelfW', P.shelfWidth ?? 0.12); c.u1f('uShelfD', P.shelfDepth ?? 0.08); c.u1f('uSlopeW', P.slopeWidth ?? 0.12); c.u1f('uAbyss', P.abyssDepth ?? 0.65);
  c.u1f('uAbyssHills', P.abyssHills ?? 0.3); c.u1f('uRidges', P.ridges ?? 0.6); c.u1f('uTrench', P.trenches ?? 0.6); c.u1f('uSeamounts', P.seamounts ?? 0.3);
}
function bind(c, doc, L, st) {
  const P = L.params, K = window.ComposerConst;
  elevUniforms(c, P, st, L);
  c.u1f('uDatum', P.datum ?? 0.5); c.u1f('uLandRelief', P.landRelief ?? 0.35); c.u1f('uSeaDepth', P.seaDepth ?? 0.3);
  c.u1f('uFluid', FLUIDS[P.fluid] ?? 1); c.u1f('uFluidLevel', P.fluidLevel ?? 0); c.u1f('uFlatten', P.flatten === false ? 0 : 1); c.u1f('uDeepAt', P.deepAt ?? 0.15);
  c.u1f('uLandRough', P.landRough ?? 0.8); c.u1f('uBasinRough', P.basinRough ?? 0.85); c.u1f('uFluidRough', P.fluidRough ?? 0.15);
  c.u3f('uFluidEm', K.hex3(P.fluidEmissive || '#000000').map(v => v * (P.fluidGlow ?? 1)));
  c.u1i('uView', VIEWS[P.view] ?? 0);
  c.gradient(P.basinGradient, '2'); c.gradient(P.fluidGradient, '3');
}

// ---------- the editor's side ----------
const S = (...s) => s.map(([p, c]) => ({p, c}));
const LAND = () => S([0, '#c8b98a'], [0.04, '#4f7a3a'], [0.25, '#3d6230'], [0.45, '#7a7448'], [0.65, '#8a7356'], [0.8, '#8c8780'], [0.92, '#eef0f3']);
const BASIN = () => S([0, '#b9a57e'], [0.3, '#8c7a62'], [0.7, '#5e5550'], [1, '#3a3634']);
const WATER = () => S([0, '#2a8c9c'], [0.06, '#1d5a7c'], [0.3, '#0e2a49'], [1, '#06182e']);
const defaults = () => ({
  seed: 1, view: 'result',
  // continents
  landFraction: 0.35, continentScale: 1.6, continentWarp: 0.6, coastRoughness: 0.5, plates: 12, plateInfluence: 0.5, plateWarp: 0.25, plateSpeed: 1, guideStrength: 0.6,
  // topography
  datum: 0.5, landRelief: 0.35, lowlands: 0.12, uplift: 0.35, hills: 0.35, hillScale: 8, mountains: 0.8, mountainWidth: 4, ranges: 0.3, rifts: 0.3,
  plateaus: 0, plateauSteps: 6, mountainLine: 0.45,
  // bathymetry
  seaDepth: 0.3, shelfWidth: 0.12, shelfDepth: 0.08, slopeWidth: 0.12, abyssDepth: 0.65, abyssHills: 0.3, ridges: 0.6, trenches: 0.6, seamounts: 0.3,
  // fluid
  fluid: 'liquid', fluidLevel: 0, flatten: true, deepAt: 0.15,
  // surface
  gradient: LAND(), basinGradient: BASIN(), fluidGradient: WATER(), landRough: 0.8, basinRough: 0.85, fluidRough: 0.15, fluidEmissive: '#d03a00', fluidGlow: 1,
});

// the panel: H gives the row makers (R range, B check, S select, C colour, GR gradient, T heading, N hint)
function specs(H, l) {
  const {R, B, S: SEL, C, GR, T, N} = H, wet = P => P.fluid !== 'none';
  return [
    SEL('view', 'Show', [['result', 'Result'], ['elevation', 'Elevation (grey)'], ['continents', 'Continents (land / sea)'], ['plates', 'Plates and boundaries']], {re: 1}),
    {k: 'seed', l: 'Seed', t: 'seed'},
    T('Continents'),
    R('landFraction', 'Land', 0, 1, 0.01, {title: 'The share of the sphere above the datum (the continents). 1: no ocean basins'}),
    R('continentScale', 'Size', 0.3, 6, 0.05, {title: 'Higher: more, smaller continents'}),
    R('continentWarp', 'Warp', 0, 3, 0.01), R('coastRoughness', 'Coastline', 0, 2, 0.01, {title: 'How broken up the coasts are'}),
    R('plates', 'Plates', 1, 24, 1), R('plateInfluence', 'Plate crust', 0, 2, 0.01, {title: 'How much the plates (continental or oceanic) decide where land is'}),
    R('plateWarp', 'Plate edges', 0, 1, 0.01, {title: 'How irregular the plate boundaries are'}), R('plateSpeed', 'Plate motion', 0, 2, 0.01, {title: 'Scales how strongly boundaries close (mountains, trenches) or open (rifts, ridges)'}),
    R('guideStrength', 'Guide reach', 0.05, 1.5, 0.01, {title: 'How far inland / out to sea the painted land guide pushes'}),
    N('Paint the land guide with the brush (B): it paints land, Alt or X paints sea, the eraser gives it back to the generator.'),
    T('Topography (land)'),
    R('datum', 'Datum height', 0, 1, 0.005, {title: 'The height-map value at the continents\' edge (elevation 0)'}),
    R('landRelief', 'Land relief', 0, 1, 0.005, {title: 'Height from the datum to the highest peak'}),
    R('lowlands', 'Interior rise', 0, 0.6, 0.005), R('uplift', 'Rise distance', 0.02, 1.5, 0.01, {title: 'How far inland the interior reaches its height'}),
    R('hills', 'Hills', 0, 2, 0.01), R('hillScale', 'Hill scale', 2, 40, 0.1),
    R('mountains', 'Collision belts', 0, 2, 0.01, {title: 'Mountains where plates close'}), R('mountainWidth', 'Belt width (°)', 0.5, 15, 0.1),
    R('ranges', 'Interior ranges', 0, 2, 0.01), R('rifts', 'Rift valleys', 0, 2, 0.01, {title: 'Valleys where plates open on land'}),
    R('plateaus', 'Plateaus', 0, 1, 0.01, {title: 'Terraces the land into steps'}), R('plateauSteps', 'Steps', 1, 24, 1, {show: P => P.plateaus > 0}),
    R('mountainLine', 'Mountain region', 0, 1, 0.01, {title: 'Elevation above which the region is mountain (provinces)'}),
    T('Bathymetry (seabed and basins)'),
    R('seaDepth', 'Sea depth', 0, 1, 0.005, {title: 'Height from the datum down to the deepest trench'}),
    R('shelfWidth', 'Shelf width', 0, 0.6, 0.005), R('shelfDepth', 'Shelf depth', 0, 0.5, 0.005, {title: 'Elevation below the datum at the shelf break'}),
    R('slopeWidth', 'Slope width', 0.005, 0.6, 0.005), R('abyssDepth', 'Abyssal plain', 0, 1, 0.005),
    R('abyssHills', 'Abyssal hills', 0, 2, 0.01), R('ridges', 'Mid-ocean ridges', 0, 2, 0.01), R('trenches', 'Trenches', 0, 2, 0.01), R('seamounts', 'Seamounts', 0, 2, 0.01),
    T('Fluid'),
    SEL('fluid', 'Fills', [['none', 'Nothing (dry world)'], ['liquid', 'Liquid (water, seas)'], ['ice', 'Ice (frozen seas)'], ['lava', 'Lava']], {re: 1}),
    R('fluidLevel', 'Level', -1, 1, 0.005, {show: wet, title: 'Elevation of the surface: 0 floods the basins exactly, below leaves dry shelves, above drowns the coasts'}),
    B('flatten', 'Flat surface (height map)', {show: wet}), R('deepAt', 'Deep water from', 0, 1, 0.005, {show: P => P.fluid === 'liquid', title: 'Depth below the surface where the region becomes deep water'}),
    T('Surface'),
    GR('gradient', 'Land colour (by elevation)', {ch: 'color'}), R('landRough', 'Land roughness', 0, 1, 0.01, {ch: 'rough'}),
    GR('basinGradient', 'Dry basin colour (by depth)', {ch: 'color'}), R('basinRough', 'Basin roughness', 0, 1, 0.01, {ch: 'rough'}),
    GR('fluidGradient', 'Fluid colour (shallow → deep)', {ch: 'color', show: wet}), R('fluidRough', 'Fluid roughness', 0, 1, 0.01, {ch: 'rough', show: wet}),
    C('fluidEmissive', 'Fluid glow', {ch: 'emissive', show: wet}), R('fluidGlow', 'Glow', 0, 8, 0.05, {ch: 'emissive', show: wet}),
  ];
}

G.topobathy = {
  label: 'Topobathy', icon: '⛰', guide: true,
  glsl: LAYER, prepare, bind, specs, defaults, gradients: {LAND, BASIN, WATER},
  make: () => ({channels: {color: true, height: true, rough: true, emissive: false, clouds: false}, region: 'auto', params: defaults()}),
  parts: {LIB, ELEV, thresholds, elevUniforms, seedOff, MAXP},
  hint: 'Builds the elevation: continents, topography and bathymetry. Its region (Provinces) comes from what it makes: land, mountain, water, deep water, ice or lava.',
};
})();

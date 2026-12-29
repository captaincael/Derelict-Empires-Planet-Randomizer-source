// The Planet generator on the GPU: the layer types one press makes (Terrain, Land cover, Ocean, Ice, Clouds) and the
// fields they share, worked out once per change of the planet's settings in their prepare():
//   E    (512 x 256): elevation e (-1..1, after the Earth hypsometry), continentality, the raw elevation
//   LUT  (256 x 1):   the hypsometry: this planet's land / sea elevation quantiles -> GEBCO's
//   O1/O2 (256 x 128): how much fluid is around, within about 4 and 16 degrees (lat-corrected blurs of the wet mask)
//   CLIM (256 x 128): sea-level temperature (C), relative humidity, seasonal range (C), cloudiness
// The layers read E and CLIM by the pixel's uv and take the elevation of what's below (a.a): paint on the terrain
// and the snow, the cover and the shoreline follow it.
(function () {
'use strict';
const G = window.GENERATORS = window.GENERATORS || {};
const M = window.PLANET_MODEL;
const TB = G.topobathy && G.topobathy.parts;
if (!TB || !M) { console.error('planet-gpu.js needs topobathy.js and planet-model.js first'); return; }
const K = () => window.ComposerConst;
const EW = 512, EH = 256, CW = 256, CH = 128;
const FLUIDS = {none: 0, liquid: 1, ice: 2, lava: 3};
const VIEWS = {result: 0, elevation: 1, continents: 2, plates: 3, temperature: 4, humidity: 5, cover: 6, civ: 7, rivers: 8, rainfall: 9};

// ---------- the settings a layer reads ----------
const planetOf = (doc, L) => (doc && doc.planets && L.params && doc.planets[L.params.planet]) || null;
const terrainOf = (doc, id) => (doc.layers || []).find(l => l.type === 'planetTerrain' && l.params && l.params.planet === id) || null;
// the Topobathy settings, with Tectonics scaling what the plates do
function elevParams(P) {
  const t = P.tectonics ?? 1, q = Object.assign({}, P);
  for (const k of ['mountains', 'ranges', 'rifts', 'ridges', 'trenches']) q[k] = (P[k] ?? 0) * t;
  q.plateSpeed = (P.plateSpeed ?? 1) * Math.min(1.5, 0.3 + 0.7 * t);
  return q;
}
const fluidE = P => P.fluid === 'none' ? -2 : (P.fluidLevel ?? 0);
const fluidH = P => (P.datum ?? 0.5) + ((P.fluidLevel ?? 0) > 0 ? (P.fluidLevel ?? 0) * (P.landRelief ?? 0.35) : (P.fluidLevel ?? 0) * (P.seaDepth ?? 0.3));

// ---------- GLSL ----------
const HYPSO = `
uniform sampler2D uLut; uniform float uHypso;
// after topoElev (it sets gMtn): lowland and mountain ground each take Earth's heights for their own kind of land
float hypso( float e ) {
  if( uHypso <= 0.0 ) return e;
  vec3 t = texture( uLut, vec2( clamp( abs( e ), 0.0, 1.0 ) * 255.0 / 256.0 + 0.5 / 256.0, 0.5 ) ).rgb;
  return mix( e, e >= 0.0 ? mix( t.r, t.b, gMtn ) : -t.g, uHypso ); }
`;
// erosion (erosion.js, worked out on the icosahedral grid): a height change per cell, added to the land wherever the
// elevation is drawn (the fields' map, the Terrain layer at any export size). Land stays above the sea's level, so the
// coastline doesn't move; the sea floor is left as it is. Sampled smoothly (icoSmooth: each cell's change carried along
// its gradient), so the relief shows no facets along the cell triangles at export sizes.
const ERO = window.ICOGRID.glsl() + `
uniform sampler2D uEro, uIcoPos; uniform float uEroOn, uEroSea;
float eroded( vec3 P, float e ) {
  if( uEroOn < 0.5 || e < uEroSea ) return e;
  return max( e + icoSmooth( uEro, uIcoPos, P ), uEroSea + 1e-4 ); }
`;
const E_FS = `
out vec4 o;
void main() { vec2 uv = mapUV(); vec3 P = sphereP( uv ); Plates pl = plates( P ); float cs = topoCs( uv, P, pl ); float e0 = topoElev( P, pl, cs );
  o = vec4( eroded( P, hypso( e0 ) ), cs, e0, gMtn ); }`;
const WET_FS = `
uniform sampler2D uE; uniform float uFluidE, uFluidOn; out vec4 o;
void main() { float e = texture( uE, mapUV() ).r; float w = uFluidOn > 0.5 ? smoothstep( uFluidE + 0.01, uFluidE - 0.01, e ) : 0.0; o = vec4( w, w, w, 1.0 ); }`;
const BLUR1_FS = `
uniform sampler2D s; uniform vec2 dir; uniform float radDeg; out vec4 o;
void main() {
  vec2 uv = mapUV();
  float r = dir.x > 0.5 ? radDeg / 360.0 * full.x / max( cos( latOf( uv ) ), 0.05 ) : radDeg / 180.0 * full.y;
  r = min( r, dir.x > 0.5 ? full.x * 0.5 : full.y * 0.25 );
  float sigma = max( r * 0.5, 0.3 ), st = max( r / 24.0, 1.0 ); vec4 a = vec4( 0.0 ); float ws = 0.0;
  for( int i = -24; i <= 24; ++i ) { float d = float( i ) * st; if( abs( d ) > r * 1.5 + 0.5 ) continue;
    float w = exp( -0.5 * d * d / ( sigma * sigma ) ); a += texture( s, local( dir * d ) ) * w; ws += w; }
  o = a / ws; }`;
const CURVES = `
uniform sampler2D uCurA, uCurB;
vec4 curA( float latDeg ) { return texture( uCurA, vec2( ( latDeg + 90.0 ) / 181.0 + 0.5 / 181.0, 0.5 ) ); }
vec4 curB( float latDeg ) { return texture( uCurB, vec2( ( latDeg + 90.0 ) / 181.0 + 0.5 / 181.0, 0.5 ) ); }
`;
const CLIM_FS = CURVES + `
uniform sampler2D uE, uO1, uO2; uniform float uPeakKm, uRainShadow, uMoist, uHydro, uAtmo, uRegional; uniform vec3 uRegSeed;
out vec4 o;
void main() {
  vec2 uv = mapUV(); float latR = latOf( uv ), lat = latR * 180.0 / PI;
  vec4 A = curA( lat ), B = curB( lat );
  float e = texture( uE, uv ).r, km = max( e, 0.0 ) * uPeakKm;
  float near = texture( uO1, uv ).r, far = texture( uO2, uv ).r;
  // upwind along the parallel: the fluid the air crossed, and the highest ground it had to climb
  float u = A.a, dirx = u >= 0.0 ? -1.0 : 1.0, stepU = 2.0 / 360.0 / max( cos( latR ), 0.12 );
  // three paths fanned 14 degrees apart (wind is never exactly zonal): one row alone gives stripes, as neighbouring rows
  // see different mountains upwind
  float fetch = 0.0, ws = 0.0, barrier = 0.0;
  for( int r = -1; r <= 1; ++r ) {
    float bar = 0.0, dy = float( r ) * 0.25 * 2.0 * stepU * max( cos( latR ), 0.12 );
    for( int i = 1; i <= 14; ++i ) {
      vec2 q = vec2( uv.x + dirx * stepU * float( i ), clamp( uv.y + dy * float( i ), 0.0, 1.0 ) );
      float w = pow( 0.78, float( i ) ); fetch += texture( uO1, q ).r * w; ws += w;
      bar = max( bar, max( texture( uE, q ).r, 0.0 ) * uPeakKm * pow( 0.94, float( i ) ) ); }
    barrier += bar / 3.0; }
  fetch /= ws;
  float wind = abs( u );
  float c = clamp( max( near, mix( near, fetch, 0.5 * wind ) ) + far * 0.12, 0.0, 1.0 );
  c = smoothstep( 0.0, 0.85, c );
  float shadow = smoothstep( 0.6, 3.0, barrier - km ) * uRainShadow * wind;
  float rh = mix( A.b, A.g, c ) - shadow * 0.25;
  // regional wet and dry lands (the Sahara beside the monsoon coasts): broad noise on the sphere, so humidity isn't
  // only latitude and coast; Earth's spread (spreadRH) then sets how far they run
  rh += uRegional * 0.3 * fbm( sphereP( uv ) * 1.7 + uRegSeed, 3, 2.0, 0.5 ) * smoothstep( 0.0, 0.3, 1.0 - near );
  rh = clamp( rh * pow( max( uMoist, 0.0 ), 0.7 ) * uHydro, 0.03, 1.0 );
  float cl = clamp( B.b * ( 0.45 + 0.55 * rh / 0.72 ) + near * 0.06 - shadow * 0.2, 0.0, 1.0 ) * clamp( uHydro * 1.3, 0.0, 1.0 ) * uAtmo;
  o = vec4( A.r, rh, mix( B.g, B.r, c ), cl ); }`;

// what every planet layer has: the fields, the elevation of what's below, the temperature there
const COMMON = `
uniform sampler2D uE, uClim; uniform float uDatum, uLandRelief, uSeaDepth, uPeakKm, uLapse, uFluid, uFluidH, uFluidE; uniform int uPView;
float elevOfH( float h ) { return h >= uDatum ? ( h - uDatum ) / max( uLandRelief, 1e-4 ) : ( h - uDatum ) / max( uSeaDepth, 1e-4 ); }
float tempAt( vec2 uv, float h ) { return texture( uClim, uv ).r + uLapse * max( elevOfH( h ), 0.0 ) * uPeakKm; }
vec3 hueShift( vec3 c, float deg, float sat, float bri ) { vec3 h = rgb2hsv( c ); h.x = fract( h.x + deg / 360.0 ); h.y = clamp( h.y * sat, 0.0, 1.0 ); h.z = clamp( h.z * ( 1.0 + bri ), 0.0, 1.0 ); return hsv2rgb( h ); }
`;

// Earth's relief as detail: GEBCO patches (data/earth-detail.png, 4 x 4), one per cell of a grid on each of three
// planes, turned at random and blended over the cells: no tiling, no seam
const DETAIL = `
uniform sampler2D uEx; uniform float uExScale;
float exPlane( vec2 q, int salt ) {
  vec2 c = floor( q - 0.5 ), f = fract( q - 0.5 ), wf = f * f * ( 3.0 - 2.0 * f ); float s = 0.0;
  for( int j = 0; j < 2; ++j ) for( int i = 0; i < 2; ++i ) {
    vec2 cc = c + vec2( i, j ); vec3 r = rand3( ivec3( ivec2( cc ), salt ) );
    int idx = int( r.x * 15.999 ); float an = r.y * 6.2831853, ca = cos( an ), sa = sin( an );
    vec2 lq = q - ( cc + 0.5 ); lq = vec2( ca * lq.x - sa * lq.y, sa * lq.x + ca * lq.y );
    vec2 t = clamp( lq * 0.45 + 0.5, 0.0, 1.0 ), tile = vec2( float( idx % 4 ), float( idx / 4 ) );
    float w = ( i == 0 ? 1.0 - wf.x : wf.x ) * ( j == 0 ? 1.0 - wf.y : wf.y );
    s += ( texture( uEx, ( tile + 0.02 + t * 0.96 ) / 4.0 ).r - 0.5 ) * w; }
  return s; }
float earthDetail( vec3 P ) {
  vec3 w = pow( abs( P ), vec3( 4.0 ) ); w /= w.x + w.y + w.z; vec3 q = P * uExScale;
  return exPlane( q.yz, 11 ) * w.x + exPlane( q.zx, 23 ) * w.y + exPlane( q.xy, 37 ) * w.z; }
`;

const TERRAIN = TB.LIB + TB.ELEV + HYPSO + COMMON + DETAIL + ERO + `
uniform float uDetail, uCraters, uCrScale, uLandRough, uBasinRough;
uniform sampler2D uRiv;   // the Rivers view: drainage over the cells (riverTex)
uniform sampler2D uRainTab; uniform vec3 uRainT, uRainH; uniform float uRainShare;   // the Rainfall view: Earth's rainfall by climate (mm)
float rainMm( float T, float rh ) {
  vec2 t = vec2( clamp( ( rh - uRainH.x ) / ( uRainH.y - uRainH.x ), 0.5 / uRainH.z, 1.0 - 0.5 / uRainH.z ), clamp( ( T - uRainT.x ) / ( uRainT.y - uRainT.x ), 0.5 / uRainT.z, 1.0 - 0.5 / uRainT.z ) );
  return texture( uRainTab, t ).r * uRainShare; }
uniform int uGN2; uniform float uGP2[8]; uniform vec3 uGC2[8];
vec3 basinGrad( float v ) {
  if( uGN2 < 1 ) return vec3( v ); if( v <= uGP2[0] ) return uGC2[0];
  for( int i = 1; i < 8; ++i ) { if( i >= uGN2 ) break; if( v <= uGP2[i] ) return mix( uGC2[i - 1], uGC2[i], ( v - uGP2[i - 1] ) / max( uGP2[i] - uGP2[i - 1], 1e-5 ) ); }
  return uGC2[uGN2 - 1]; }
vec3 plateHue( float h ) { return clamp( abs( fract( h + vec3( 0.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 ) - 1.0, 0.0, 1.0 ); }
vec3 ramp( float t, vec3 a, vec3 b, vec3 c, vec3 d, vec3 e ) { t = clamp( t, 0.0, 1.0 ) * 4.0;
  return t < 1.0 ? mix( a, b, t ) : t < 2.0 ? mix( b, c, t - 1.0 ) : t < 3.0 ? mix( c, d, t - 2.0 ) : mix( d, e, t - 3.0 ); }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  Plates pl = plates( P );
  float cs = topoCs( uv, P, pl );
  float e = eroded( P, hypso( topoElev( P, pl, cs ) ) );
  // Earth's relief: more of it in high ground, a little on the plains and the seabed
  // mountain ground is rugged whatever its height (GMBA's mountains are defined by ruggedness)
  if( uDetail > 0.0 ) e += uDetail * earthDetail( P ) * ( e > 0.0 ? 0.05 + 0.3 * max( smoothstep( 0.04, 0.5, e ), 0.6 * gMtn * smoothstep( 0.0, 0.03, e ) ) : 0.03 );
  if( uCraters > 0.0 ) e += uCraters * ( craterField( P * uCrScale + uSeedOff ) - 0.5 ) * 0.35;
  e = clamp( e, -1.0, 1.0 );
  float h = uDatum + ( e > 0.0 ? e * uLandRelief : e * uSeaDepth );
  float aa = max( fwidth( e ) * 0.75, 1e-5 ), up = smoothstep( -aa, aa, e );
  vec3 col = mix( basinGrad( max( -e, 0.0 ) ), gradient( max( e, 0.0 ) ), up );
  float ro = mix( uBasinRough, uLandRough, up );
  gRegion = gMtn > 0.5 && e > 0.0 ? 1.0 : 0.0;   // mountain ground, as the generator made it (Provinces)
  if( uPView == 1 ) { col = vec3( e * 0.5 + 0.5 ); if( e < uFluidE && uFluid > 0.5 ) col *= vec3( 0.55, 0.75, 1.0 ); }
  if( uPView == 2 ) col = cs >= 0.0 ? mix( vec3( 0.25, 0.2, 0.1 ), vec3( 1.0, 0.85, 0.4 ), clamp( cs, 0.0, 1.0 ) ) : mix( vec3( 0.1, 0.2, 0.3 ), vec3( 0.05, 0.25, 0.9 ), clamp( -cs, 0.0, 1.0 ) );
  if( uPView == 3 ) { float conv = clamp( pl.conv * 1.5, -1.0, 1.0 );
    col = plateHue( fract( float( pl.i1 ) * 0.618034 ) ) * ( uPl[pl.i1].w > 0.0 ? 0.75 : 0.35 ) + 0.1;
    col = mix( col, conv > 0.15 ? vec3( 1.0, 0.15, 0.1 ) : conv < -0.15 ? vec3( 0.2, 0.6, 1.0 ) : vec3( 1.0, 0.9, 0.2 ), belt( pl.bd, 0.6 ) ); }
  if( uPView == 4 ) { float t = tempAt( uv, max( h, uFluidH ) );
    col = ramp( ( t + 40.0 ) / 80.0, vec3( 0.2, 0.1, 0.5 ), vec3( 0.3, 0.55, 1.0 ), vec3( 0.95 ), vec3( 0.95, 0.75, 0.2 ), vec3( 0.8, 0.1, 0.05 ) );
    if( abs( t ) < 0.6 ) col = vec3( 0.0 ); }
  if( uPView == 5 ) col = ramp( texture( uClim, uv ).g, vec3( 0.55, 0.3, 0.1 ), vec3( 0.85, 0.7, 0.35 ), vec3( 0.5, 0.75, 0.3 ), vec3( 0.15, 0.55, 0.45 ), vec3( 0.1, 0.25, 0.7 ) );
  // rivers: the land in grey by height, the sea dark; channels where more than about 30 cells drain through, wider and
  // brighter as the flow grows; lakes (filled depressions) pale blue
  if( uPView == 8 ) { vec4 r = icoSample( uRiv, P );
    float land = uFluid > 0.5 ? smoothstep( uFluidE - aa, uFluidE + aa, e ) : step( 0.0, e );   // the pixel's own coast, not the cells'
    col = mix( vec3( 0.06, 0.1, 0.18 ), vec3( 0.3 + 0.55 * clamp( e, 0.0, 1.0 ) ), land );
    float lake = smoothstep( 0.0005, 0.004, r.y ) * land, riv = smoothstep( 1.3, 2.2, r.x ) * land;
    col = mix( col, vec3( 0.55, 0.8, 0.95 ), lake );
    col = mix( col, mix( vec3( 0.1, 0.35, 0.95 ), vec3( 0.0, 0.2, 0.75 ), smoothstep( 2.5, 4.0, r.x ) ), riv ); }
  // rainfall (mm a year) on land: desert tan under 250, steppe, green from about 500, blue-green over 2000
  if( uPView == 9 ) { float land = uFluid > 0.5 ? smoothstep( uFluidE - aa, uFluidE + aa, e ) : 1.0;
    float mm = rainMm( tempAt( uv, max( h, uFluidH ) ), texture( uClim, uv ).g ), t = clamp( log( max( mm, 25.0 ) / 25.0 ) / log( 4000.0 / 25.0 ), 0.0, 1.0 );
    col = mix( vec3( 0.06, 0.1, 0.18 ), ramp( t, vec3( 0.85, 0.7, 0.45 ), vec3( 0.9, 0.85, 0.55 ), vec3( 0.55, 0.75, 0.3 ), vec3( 0.15, 0.55, 0.3 ), vec3( 0.1, 0.35, 0.65 ) ), land ); }
  m = Mat( col, h, ro, 0.0, vec3( 0.0 ), 0.0 ); }`;

const COVER = COMMON + `
uniform vec3 uSeedOff;
uniform sampler2D uCovF, uCovG, uCovM, uCovK, uCovK2; uniform vec3 uCovT, uCovH;
uniform float uLife, uVegDensity, uVegHue, uVegSat, uVegBright, uSoilHue, uSoilSat, uSoilBright, uPatch, uRealism, uLandRough, uVivid, uBright, uSoilRock;
vec2 tab( float T, float rh ) { return vec2( clamp( ( rh - uCovH.x ) / ( uCovH.y - uCovH.x ), 0.5 / uCovH.z, 1.0 - 0.5 / uCovH.z ),
                                            clamp( ( T - uCovT.x ) / ( uCovT.y - uCovT.x ), 0.5 / uCovT.z, 1.0 - 0.5 / uCovT.z ) ); }
vec3 coverCol( float T, int i ) { return texture( uCovK, vec2( clamp( ( T - uCovT.x ) / ( uCovT.y - uCovT.x ), 0.5 / uCovT.z, 1.0 - 0.5 / uCovT.z ), ( float( i ) + 0.5 ) / 5.0 ) ).rgb; }
// by temperature and humidity (TerraMesh: wet savanna green, dry steppe tan); t = tab( T, rh )
vec3 coverColTH( vec2 t, int i ) { return texture( uCovK2, vec2( t.x, ( float( i ) + t.y ) / 5.0 ) ).rgb; }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  float h = a.a, e = elevOfH( h );
  float aa = max( fwidth( h ) * 0.75, 1e-6 );
  float land = uFluid > 0.5 ? smoothstep( uFluidH - aa, uFluidH + aa, h ) : 1.0 - 0.7 * smoothstep( 0.02, 0.25, -e );
  vec4 cl = texture( uClim, uv );
  float T = cl.r + uLapse * max( e, 0.0 ) * uPeakKm, rh = cl.g;
  vec2 t = tab( T, rh );
  vec4 f = texture( uCovF, t ), g = texture( uCovG, t ); vec3 mean = texture( uCovM, t ).rgb;
  // the shares: trees, wetland, grass (crops and rangeland), bare, snow
  float snow = g.r * smoothstep( 0.12, 0.4, rh ), vf = clamp( uLife * uVegDensity, 0.0, 2.0 );   // snow needs moisture: dry cold worlds stay bare
  vec3 veg = f.rgb * vf; float vs = veg.r + veg.g + veg.b, room = max( 1.0 - snow, 0.0 );
  if( vs > room ) { veg *= room / vs; vs = room; }
  // steep and high ground is rock
  float mg = texture( uE, uv ).a * smoothstep( 0.0, 0.08, e );   // mountain ground: bare rock shows through
  float slope = slopeAt( uv ), rock = clamp( smoothstep( 0.5, 1.6, slope ) * 0.85 + smoothstep( 0.45, 0.9, e ) * 0.5 + mg * 0.3, 0.0, 1.0 );
  veg *= 1.0 - rock; vs = veg.r + veg.g + veg.b;
  float bare = max( 1.0 - snow - vs, 0.0 );
  // patches: each cover comes and goes with its own noise
  vec3 p = P * 22.0 + uSeedOff;
  vec4 n = vec4( fbm( p, 5, 2.0, 0.5 ), fbm( p + vec3( 5.1, 2.3, 8.8 ), 5, 2.0, 0.5 ), fbm( p * 1.7 + vec3( 1.9, 7.4, 3.3 ), 5, 2.0, 0.5 ), fbm( p * 0.8 + vec3( 9.2, 4.6, 0.4 ), 5, 2.0, 0.5 ) );
  vec4 w = vec4( veg, bare ) * max( vec4( 0.0 ), 1.0 + uPatch * 2.2 * n );
  float ws = w.x + w.y + w.z + w.w;
  w = ws > 1e-4 ? w * ( 1.0 - snow ) / ws : vec4( 0.0, 0.0, 0.0, 1.0 - snow );
  // Sentinel-2's medians take in dry seasons and bare fields; the climate's NDVI says how green its plants are:
  // the covers lean toward a canopy's colour (reflectance about 0.035, 0.075, 0.03) as far as NDVI says
  float gr = smoothstep( 0.2, 0.75, g.g ) * 0.75; const vec3 leaf = vec3( 0.21, 0.31, 0.19 );
  vec3 cT = hueShift( mix( coverColTH( t, 0 ), leaf * 0.85, gr ), uVegHue, uVegSat, uVegBright ), cW = hueShift( mix( coverColTH( t, 1 ), leaf, gr ), uVegHue, uVegSat, uVegBright );
  vec3 cG = hueShift( mix( coverColTH( t, 2 ), leaf * 1.15, gr * 0.85 ), uVegHue, uVegSat, uVegBright );
  vec3 cB = hueShift( mix( coverColTH( t, 3 ), a.rgb, max( rock * 0.8, uSoilRock ) ), uSoilHue, uSoilSat, uSoilBright );   // bare ground: Earth's, or the planet's own rock
  vec3 col = cT * w.x + cW * w.y + cG * w.z + cB * w.w + coverCol( T, 4 ) * snow;
  // the table's own mean colour (Sentinel-2 over Earth's land in that climate), where it applies
  float same = uLife * clamp( 1.0 - abs( uVegDensity - 1.0 ), 0.0, 1.0 ) * ( 1.0 - rock );
  vec3 meanS = mix( mean, hueShift( mean, uVegHue, uVegSat, uVegBright ), clamp( vs * 1.5, 0.0, 1.0 ) );
  col = mix( col, meanS, uRealism * same * ( 1.0 - 0.5 * uPatch ) );
  col = hueShift( col, 0.0, uVivid, uBright );
  col *= 0.9 + 0.2 * ( 0.5 + 0.5 * fbm( P * 90.0 + uSeedOff, 4, 2.0, 0.5 ) );
  float ro = dot( w, vec4( 0.95, 0.75, 0.9, uLandRough ) ) + snow * 0.6;
  m = Mat( clamp( col, 0.0, 1.0 ), h, ro, 0.0, vec3( 0.0 ), 0.0 );
  if( uPView == 6 ) m.col = vec3( 0.1, 0.45, 0.12 ) * w.x + vec3( 0.2, 0.6, 0.6 ) * w.y + vec3( 0.65, 0.8, 0.3 ) * w.z + vec3( 0.8, 0.65, 0.45 ) * w.w + vec3( 1.0 ) * snow;
  float on = ( uPView == 0 || uPView == 6 ) ? land : 0.0;
  k = Cov( on, 0.0, on, 0.0, 0.0 ); }`;

// The Ocean also draws the land's rivers and lakes (riverData, on a liquid world with Rivers above 0): the same water,
// colour and roughness as the sea. A river runs from each cell's centre to its receiver's, as wide as its discharge
// makes it (times the Rivers setting), its course wiggled by a noise about a cell across so it doesn't run straight;
// thinner than a pixel it fades rather than breaking up. A lake fills its cells up to their spill height, so its shore
// follows the land's own detail; flat on the height map like the sea. RIVERS is shared with the Civilisation layer
// (no city fabric on the water); its noise has its own seed, and riverWarp below is the same arithmetic on the CPU.
const RIVERS = window.ICOGRID.glsl() + `
uniform sampler2D uRivA, uRivB, uLake, uRivPos; uniform float uRivOn, uRivW; uniform uint uRivSeedU; uniform vec3 uRivSeed;
vec3 rivGrad( ivec3 c ) { vec3 r = vec3( pcg3( uvec3( c ) ^ uvec3( uRivSeedU, uRivSeedU * 747796405u, uRivSeedU * 2891336453u ) ) ) * ( 1.0 / 4294967295.0 );
  float z = r.x * 2.0 - 1.0, a = r.y * 2.0 * PI, s = sqrt( max( 0.0, 1.0 - z * z ) ); return vec3( s * cos( a ), s * sin( a ), z ); }
float rivNoise( vec3 p ) {
  ivec3 i = ivec3( floor( p ) ); vec3 f = fract( p ), u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  float n000 = dot( rivGrad( i ), f ), n100 = dot( rivGrad( i + ivec3( 1, 0, 0 ) ), f - vec3( 1, 0, 0 ) );
  float n010 = dot( rivGrad( i + ivec3( 0, 1, 0 ) ), f - vec3( 0, 1, 0 ) ), n110 = dot( rivGrad( i + ivec3( 1, 1, 0 ) ), f - vec3( 1, 1, 0 ) );
  float n001 = dot( rivGrad( i + ivec3( 0, 0, 1 ) ), f - vec3( 0, 0, 1 ) ), n101 = dot( rivGrad( i + ivec3( 1, 0, 1 ) ), f - vec3( 1, 0, 1 ) );
  float n011 = dot( rivGrad( i + ivec3( 0, 1, 1 ) ), f - vec3( 0, 1, 1 ) ), n111 = dot( rivGrad( i + ivec3( 1, 1, 1 ) ), f - vec3( 1, 1, 1 ) );
  return mix( mix( mix( n000, n100, u.x ), mix( n010, n110, u.x ), u.y ), mix( mix( n001, n101, u.x ), mix( n011, n111, u.x ), u.y ), u.z ) * 1.8; }
float rivFbm( vec3 p ) { float s = 0.0, a = 0.5, n = 0.0; for( int o = 0; o < 3 + uLoop0; ++o ) { s += a * rivNoise( p ); n += a; p = p * 2.0 + vec3( 17.3, 9.1, 3.7 ); a *= 0.5; } return s / n; }
float segDist( vec3 P, vec3 a, vec3 b ) { vec3 ab = b - a; float t = clamp( dot( P - a, ab ) / max( dot( ab, ab ), 1e-14 ), 0.0, 1.0 ); return length( P - a - ab * t ); }
// a cell's segments: to its receiver (A.x, half width A.y) and from its three biggest tributaries (A.z, B.x, B.z)
float riverCov( vec3 P, float px ) {
  ivec3 c; vec3 w; icoLocate( P, c, w ); float cov = 0.0;
  for( int i = 0; i < 3; ++i ) {
    int k = c[i]; vec4 A = icoFetch( uRivA, k ), B = icoFetch( uRivB, k ); vec3 pk = icoFetch( uRivPos, k ).xyz;
    vec4 to = vec4( A.x, A.z, B.x, B.z ), hw = vec4( A.y, A.w, B.y, B.w ) * uRivW;
    for( int j = 0; j < 4; ++j ) {
      if( to[j] < 0.0 || hw[j] < px * 0.03 ) continue;
      float d = segDist( P, pk, icoFetch( uRivPos, int( to[j] ) ).xyz ), r = max( hw[j], 0.5 * px );
      cov = max( cov, min( hw[j] / ( 0.5 * px ), 1.0 ) * smoothstep( r + 0.5 * px, r - 0.5 * px, d ) ); } }
  return cov; }
// the rivers' courses and the lakes' shores, bent by a noise about a cell across
vec3 rivBend( vec3 P ) {
  float s = 1.2 / float( uIcoN ); vec3 q = P / s + uRivSeed;
  return normalize( P + 0.6 * s * vec3( rivFbm( q ), rivFbm( q + vec3( 3.7, 1.1, 5.9 ) ), rivFbm( q + vec3( 8.2, 6.4, 2.6 ) ) ) ); }
// the lake level of the cells around (-9: none) and how far into lake cells P is
vec2 lakeAt( vec3 P ) {
  ivec3 c; vec3 w; icoLocate( P, c, w );
  vec4 a = icoFetch( uLake, c.x ), b = icoFetch( uLake, c.y ), d = icoFetch( uLake, c.z );
  return vec2( max( a.x, max( b.x, d.x ) ), a.y * w.x + b.y * w.y + d.y * w.z ); }
// the river at P (0..1; px: the pixel's size in radians), its course bent by a noise about a cell across
float riverWater( vec3 P, float px ) { return riverCov( rivBend( P ), px ); }
// a lake at P (0..1): e the pixel's elevation, aaE its antialiasing; level: the lake's, in elevation (-9: none)
// the shore is where the land meets the level, leaning toward the lake cells (about the relief detail's size), so a
// shallow lake's floor detail doesn't break it into specks
float lakeWater( vec3 P, float e, float aaE, out float level ) {
  vec2 lk = lakeAt( rivBend( P ) ); level = lk.x;   // bent, or a small lake shows its cells' straight edges
  if( lk.x < -5.0 ) return 0.0;
  return smoothstep( 0.02, 0.15, lk.y ) * smoothstep( -aaE, aaE, lk.x - e + 0.03 * ( lk.y - 0.5 ) ); }`;

const OCEAN = COMMON + RIVERS + `
uniform vec3 uSeedOff;
uniform float uFlatten, uDeepAt, uFluidRough; uniform vec3 uFluidEm;
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  float h = a.a, aa = max( fwidth( h ) * 0.75, 1e-6 );
  float wt = uFluid > 0.5 ? smoothstep( uFluidH + aa, uFluidH - aa, h ) : 0.0;
  float depth = ( uFluidH - h ) / max( uSeaDepth, 1e-4 );
  vec3 col = gradient( clamp( depth / max( uFluidE + 1.0, 0.05 ), 0.0, 1.0 ) );
  vec3 em = uFluid > 2.5 ? uFluidEm : vec3( 0.0 );
  float hOut = uFlatten > 0.5 ? max( h, uFluidH ) : h, hCov = uFlatten > 0.5 ? wt : 0.0, water = wt, lake = 0.0;
  float e = elevOfH( h ), aaE = max( fwidth( e ) * 0.75, 1e-6 ), px = max( length( dFdx( P ) ), length( dFdy( P ) ) );   // before any branch
  if( uRivOn > 0.5 && wt < 0.999 ) {
    float lv; lake = lakeWater( P, e, aaE, lv );
    if( lake > 0.0 ) {
      float lh = uDatum + lv * uLandRelief;
      col = mix( col, gradient( clamp( ( lh - h ) / max( uSeaDepth, 1e-4 ) / max( uFluidE + 1.0, 0.05 ) + 0.03, 0.0, 1.0 ) ), lake * ( 1.0 - wt ) );
      if( uFlatten > 0.5 ) { hOut = max( hOut, mix( h, lh, step( 0.0, lake - 1e-3 ) ) ); hCov = max( hCov, lake ); } }
    float riv = riverWater( P, px ) * ( 1.0 - max( wt, lake ) );
    col = mix( col, gradient( 0.08 ), riv );
    water = max( max( wt, lake ), riv + max( wt, lake ) ); }
  water = min( water, 1.0 );
  m = Mat( col, hOut, uFluidRough, 0.0, em, 0.0 );
  if( uPView != 0 && uPView != 6 ) { water = 0.0; wt = 0.0; hCov = 0.0; }
  k = Cov( water, hCov, water, wt, 0.0 );
  if( wt > 0.5 ) gRegion = uFluid < 1.5 ? ( depth > uDeepAt ? 3.0 : 2.0 ) : uFluid < 2.5 ? 4.0 : 5.0;
  else if( lake > 0.5 ) gRegion = 2.0; }`;

const ICE = COMMON + `
uniform vec3 uSeedOff;
uniform vec3 uIceCol; uniform float uPolarIce, uIceLine, uSeaIce, uSeaIceT, uIceRough, uIceEdge;
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  float h = a.a, rg = b.a;
  bool wet = abs( rg - 2.0 ) < 0.5 || abs( rg - 3.0 ) < 0.5 || abs( rg - 6.0 ) < 0.5;
  vec4 cl = texture( uClim, uv );
  float T = wet ? cl.r : tempAt( uv, h ), tr = cl.b;
  float n = fbm( P * 7.0 + uSeedOff * 0.3, 6, 2.0, 0.55 ) * uIceEdge * 8.0;
  // permanent ice: the warmest month stays below the ice line; sea ice: the year's mean below its threshold
  float landIce = wet ? 0.0 : uPolarIce * smoothstep( uIceLine + 1.5, uIceLine - 1.5, T + tr * 0.25 + n ) * smoothstep( 0.03, 0.12, cl.g );   // and water to build it
  float seaIce = wet ? uSeaIce * smoothstep( uSeaIceT + 1.5, uSeaIceT - 1.5, T + n * 0.6 ) : 0.0;
  float cov = max( landIce, seaIce );
  vec3 col = uIceCol * ( 0.94 + 0.08 * fbm( P * 40.0, 4, 2.0, 0.5 ) );
  if( seaIce > landIce ) col *= vec3( 0.9, 0.95, 1.0 );
  m = Mat( clamp( col, 0.0, 1.0 ), h, seaIce > landIce ? uIceRough * 0.75 : uIceRough, 0.0, vec3( 0.0 ), 0.0 );
  if( uPView != 0 && uPView != 6 ) cov = 0.0;
  k = Cov( cov, 0.0, cov, 0.0, 0.0 );
  if( cov > 0.5 ) gRegion = 4.0; }`;

const CLOUDS = COMMON + `
uniform vec3 uSeedOff;
uniform float uCover, uCScale, uCStretch, uCSwirl, uCSharp; uniform vec3 uCOff;
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  float base = texture( uClim, uv ).a;
  vec3 p = vec3( P.x, P.y * uCStretch, P.z ) * uCScale + uCOff;
  p += uCSwirl * vec3( fbm( p * 0.6 + vec3( 5.2, 1.3, 7.1 ), 4, 2.0, 0.5 ), fbm( p * 0.6 + vec3( 1.7, 9.2, 3.4 ), 4, 2.0, 0.5 ), fbm( p * 0.6 + vec3( 8.3, 2.8, 6.6 ), 4, 2.0, 0.5 ) );
  float v = 0.5 + 0.5 * fbm( p, 8, 2.0, 0.5 );
  float f = clamp( uCover * base * 1.6, 0.0, 1.0 );   // the share of sky covered here
  float thr = 0.5 + 0.3 * ( 1.0 - 2.0 * f ), s = 0.12 / max( uCSharp, 0.1 );
  float cv = f <= 0.001 ? 0.0 : smoothstep( thr - s, thr + s, v );
  m.cl = cv;
  k = Cov( 0.0, 0.0, 0.0, 0.0, uPView == 0 ? 1.0 : 0.0 ); }`;

// ---------- the fields ----------
let detailImg = null, detailReady = false;
try {
  detailImg = new Image();
  detailImg.onload = () => { detailReady = true; if (window.LAYERS && window.LAYERS._debug) window.LAYERS._debug.requestCompose(0); };
  detailImg.src = 'data/earth-detail.png';
} catch (e) { detailImg = null; }
function detailTex(c) {
  if (c.planetDetail) return c.planetDetail;
  if (!detailReady) { c.planetGray = c.planetGray || c.tex(1, 1, 'rgba8', new Uint8Array([128, 128, 128, 255])); return c.planetGray; }
  const gl = c.gl, t = gl.createTexture();
  c.scratch(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, detailImg);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  t.w = detailImg.width; t.h = detailImg.height; t.fmt = 'rgba8';
  return (c.planetDetail = t);
}
function tables(c) {
  if (c.planetTables) return c.planetTables;
  const T = M.coverTables();
  if (!T) return null;
  const mk = (w, h, data) => c.tex(w, h, 'rgba32f', data, {clampS: true});
  return (c.planetTables = {F: mk(T.NH, T.NT, T.F), G: mk(T.NH, T.NT, T.G), M: mk(T.NH, T.NT, T.M), K: mk(T.NT, 5, T.K), K2: mk(T.NH, T.NT * 5, T.K2), t: T.t, h: T.h});
}
const ELEV_KEYS = ['seed', 'plates', 'plateSpeed', 'landFraction', 'continentScale', 'continentWarp', 'coastRoughness', 'plateInfluence', 'plateWarp', 'tectonics',
  'lowlands', 'uplift', 'hills', 'hillScale', 'mountains', 'mountainWidth', 'ranges', 'rifts', 'plateaus', 'plateauSteps', 'shelfWidth', 'shelfDepth', 'slopeWidth',
  'abyssDepth', 'abyssHills', 'ridges', 'trenches', 'seamounts'];
const progE = c => c.prog('planet:E', K().HEAD + K().NOISE + TB.LIB + TB.ELEV + HYPSO + ERO + E_FS);
function eroUniforms(c, ero) {
  c.sampler('uEro', ero ? ero.tex : c.zero); c.sampler('uIcoPos', ero ? cellPosTex(c, ero.cl.grid) : c.zero); c.u1f('uEroOn', ero ? 1 : 0); c.u1f('uEroSea', ero ? ero.sea : 0); c.u1i('uIcoN', ero ? ero.n : 1);
}
function elevDraw(c, EP, st, guideL, lut, hyp, W, H, t, ero) {   // EP: elevParams(P) (tectonics applied once); ero: erosionFor's
  c.use(progE(c));
  TB.elevUniforms(c, EP, st, guideL);
  c.sampler('uLut', lut || c.zero); c.u1f('uHypso', hyp);
  eroUniforms(c, ero);
  c.draw([t], W, H, {fullW: W, fullH: H, offY: 0});
}
// The hypsometry: this planet's elevations (unguided, 256 x 128) -> Earth's at the same area quantile, lowland and
// mountain ground apart (GMBA: a quarter of Earth's ice-free land is mountains, with their own heights). First the
// interior ranges' gate is found that gives the planet its share of mountain ground (the 'mountainShare' setting).
const MTN = () => (window.EARTH_PRIORS && window.EARTH_PRIORS.mountains) || null;
function hypsoLut(c, P, st) {
  const key = JSON.stringify(ELEV_KEYS.map(k => P[k]).concat([P.mountainShare]));
  c.planetLuts = c.planetLuts || new Map();
  if (c.planetLuts.has(key)) return c.planetLuts.get(key);
  const W = 256, H = 128, t = c.tex(W, H, 'rgba32f', null, {nearest: true});
  const measure = (gate) => {
    elevDraw(c, Object.assign({}, P, {rangeGate: gate}), st, null, null, 0, W, H, t);
    const f = c.readFloat(t, 0, 0, W, H);
    let L = 0, Mt = 0;
    for (let y = 0; y < H; y++) { const w = Math.cos(((y + 0.5) / H - 0.5) * Math.PI); for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (f[i] >= 0) { L += w; if (f[i + 3] > 0.5) Mt += w; } } }
    return {f, share: L ? Mt / L : 0};
  };
  const target = P.mountainShare ?? (MTN() ? MTN().share : 0.25);
  // the gate: high = fewer ranges; the share falls as it rises (a negative share: Topobathy's fixed gate)
  let lo = -0.5, hi = 1.2, gate = 0.55, m = measure(target < 0 ? gate : hi);
  if (target < 0) { /* as it was */ }
  else if (m.share >= target || !((P.ranges ?? 0.3) > 0)) gate = (P.ranges ?? 0.3) > 0 ? hi : 0.55;   // belts alone reach it (or there are no ranges)
  else {
    for (let i = 0; i < 9; i++) { gate = (lo + hi) / 2; m = measure(gate); if (m.share > target) lo = gate; else hi = gate; }
    gate = (lo + hi) / 2; m = measure(gate);
  }
  const f = m.f; c.free(t);
  const low = [], mtn = [], sea = [];
  for (let y = 0; y < H; y++) { const w = Math.cos(((y + 0.5) / H - 0.5) * Math.PI); for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, e = f[i]; (e < 0 ? sea : f[i + 3] > 0.5 ? mtn : low).push([Math.abs(e), w]); } }
  const E = window.EARTH_PRIORS, lut = new Float32Array(256 * 4), Mp = MTN();
  const TOP = E ? E.relief.hypsoLand[E.relief.hypsoLand.length - 1] : 1;
  const curve = (arr, ref, top0) => {   // e (0..1) -> the reference elevation at its quantile, normalised to the top
    const out = new Float32Array(256);
    if (!arr.length || !ref) { for (let i = 0; i < 256; i++) out[i] = i / 255; return out; }
    arr.sort((a, b) => a[0] - b[0]);
    let tot = 0; for (const v of arr) tot += v[1];
    const top = top0 || ref[ref.length - 1] || 1, emax = Math.max(arr[arr.length - 1][0], 1e-3);
    let j = 0, acc = 0;
    for (let i = 0; i < 256; i++) {
      const e = i / 255 * emax;
      while (j < arr.length && arr[j][0] <= e) { acc += arr[j][1]; j++; }
      const q = Math.min(1, acc / tot) * (ref.length - 1), q0 = Math.floor(q), q1 = Math.min(ref.length - 1, q0 + 1);
      out[i] = (ref[q0] + (ref[q1] - ref[q0]) * (q - q0)) / top * emax;
    }
    // the LUT is indexed by e / 1, not e / emax: re-sample
    const o2 = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const e = i / 255, x = Math.min(255, e / emax * 255), x0 = Math.floor(x), x1 = Math.min(255, x0 + 1); o2[i] = e > emax ? out[255] + (e - emax) : out[x0] + (out[x1] - out[x0]) * (x - x0); }
    return o2;
  };
  // without the mountain priors (or mountain ground), the world's land curve for all of it
  const Lc = curve(Mp && mtn.length ? low : low.concat(mtn), Mp && mtn.length ? Mp.hypsoLowland : E && E.relief.hypsoLand, TOP);
  const Mc = Mp && mtn.length ? curve(mtn, Mp.hypsoMountain, TOP) : Lc, S = curve(sea, E && E.relief.hypsoSea);
  for (let i = 0; i < 256; i++) lut.set([Lc[i], S[i], Mc[i], 1], i * 4);
  const tex = c.tex(256, 1, 'rgba32f', lut, {clampS: true});
  if (c.planetLuts.size > 24) { for (const v of c.planetLuts.values()) c.free(v.tex); c.planetLuts.clear(); }
  const out = {tex, gate, share: m.share};
  c.planetLuts.set(key, out);
  return out;
}
// Earth's spread of land humidity: the model's humidity varies too little at one latitude (WorldClim's land at 20-30
// degrees runs from 0.2 to 0.8). For each row, the land within 5 degrees is ranked by humidity, and each place takes
// the planet's median there plus Earth's quantile at its rank minus Earth's median (at the latitude with the same
// place in the circulation). The model's ordering (coasts, fetch, rain shadows) stays; Moisture still moves the median.
function spreadRH(c, P, F, cells) {
  const s = P.humiditySpread ?? 1, Q = window.EARTH_PRIORS && window.EARTH_PRIORS.climate.rhQ;
  if (!(s > 0) || !Q) return;
  const C = c.readFloat(F.C, 0, 0, CW, CH), E = c.readFloat(F.E, 0, 0, EW, EH), fe = fluidE(P), dry = P.fluid === 'none';
  const land = new Uint8Array(CW * CH);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) land[y * CW + x] = dry || E[((y * 2) * EW + x * 2) * 4] >= fe ? 1 : 0;
  const qAt = (le, q) => {   // Earth's land humidity at |latitude| le, quantile q (0..1), interpolated between bins
    const bq = Math.max(0, Math.min(Q.length - 1, le / 5 - 0.5)), b0 = Math.floor(bq), b1 = Math.min(Q.length - 1, b0 + 1), fb = bq - b0;
    const row = (b) => { for (let k = 0; k < Q.length; k++) { const r = Q[Math.max(0, Math.min(Q.length - 1, b + (k % 2 ? -(k + 1) / 2 : k / 2)))]; if (r) return r; } return null; };
    const at = (r) => { const t = q * 20, i = Math.min(19, Math.floor(t)); return r[i] + (r[i + 1] - r[i]) * (t - i); };
    const r0 = row(b0), r1 = row(b1);
    return at(r0) * (1 - fb) + at(r1) * fb;
  };
  const out = new Float32Array(CW * CH), half = Math.round(5 / (180 / CH));
  for (let y = 0; y < CH; y++) {
    const lat = 90 - (y + 0.5) * 180 / CH, le = M.earthLat(Math.abs(lat), cells || 3);
    const vals = [];
    for (let yy = Math.max(0, y - half); yy <= Math.min(CH - 1, y + half); yy++) {
      if ((90 - (yy + 0.5) * 180 / CH) * lat < 0 && Math.abs(lat) > 3) continue;   // the same hemisphere
      for (let x = 0; x < CW; x++) if (land[yy * CW + x]) vals.push(C[(yy * CW + x) * 4 + 1]);
    }
    if (vals.length < 24) { for (let x = 0; x < CW; x++) out[y * CW + x] = C[(y * CW + x) * 4 + 1]; continue; }
    vals.sort((a, b) => a - b);
    const med = vals[vals.length >> 1], e50 = qAt(le, 0.5);
    for (let x = 0; x < CW; x++) {
      const i = y * CW + x, v = C[i * 4 + 1];
      if (!land[i]) { out[i] = v; continue; }
      let lo = 0, hi = vals.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vals[m] < v) lo = m + 1; else hi = m; }
      let up = lo; while (up < vals.length && vals[up] === v) up++;
      const q = Math.min(1, Math.max(0, ((lo + up) / 2) / vals.length));
      out[i] = Math.max(0.02, Math.min(1.05, v + s * (med + (qAt(le, q) - e50) - v)));
    }
  }
  // smooth the adjustment across rows (each row ranks its own window: neighbouring rows' medians differ a little)
  const dl = new Float32Array(CW * CH);
  for (let i = 0; i < CW * CH; i++) dl[i] = land[i] ? out[i] - C[i * 4 + 1] : 0;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
    const i = y * CW + x; if (!land[i]) continue;
    let s2 = 0, n = 0;
    for (let dy = -3; dy <= 3; dy++) { const yy = y + dy; if (yy < 0 || yy >= CH) continue; for (let dx = -1; dx <= 1; dx++) { const j = yy * CW + ((x + dx + CW) % CW); if (land[j]) { const w = 1 - Math.abs(dy) / 4; s2 += dl[j] * w; n += w; } } }
    C[i * 4 + 1] = Math.max(0.02, Math.min(1.05, C[i * 4 + 1] + s2 / n));
  }
  c.free(F.C); F.C = c.tex(CW, CH, 'rgba32f', C);
}
function blur(c, src, dst, tmp, W, H, rad) {
  const p = c.prog('planet:blur', K().HEAD + BLUR1_FS);
  c.use(p); c.sampler('s', src); c.u2f('dir', 1, 0); c.u1f('radDeg', rad); c.draw([tmp], W, H, {fullW: W, fullH: H, offY: 0});
  c.use(p); c.sampler('s', tmp); c.u2f('dir', 0, 1); c.u1f('radDeg', rad); c.draw([dst], W, H, {fullW: W, fullH: H, offY: 0});
}
// The fields of a planet: cached per planet and settings; with a painted land guide, once per compose.
function fields(c, doc, L) {
  const P = planetOf(doc, L);
  if (!P) return null;
  const id = L.params.planet, tl = terrainOf(doc, id), guide = tl ? c.paintTex(tl, 'pa', false) : null;
  const fk = JSON.stringify(Object.keys(P).filter(k => !M.COLOUR_ONLY.has(k)).sort().map(k => [k, P[k]])) + (guide ? '#g' + (c.frame | 0) : '');
  c.planetFields = c.planetFields || new Map();
  const old = c.planetFields.get(id);
  if (old && old.key === fk && !(c.syncPlanet && old.eroMissing)) return old;   // an export doesn't go without the erosion
  const EP = elevParams(P), st = TB.thresholds(c, EP), hl = hypsoLut(c, EP, st), lut = hl.tex;
  EP.rangeGate = hl.gate;
  const F = old || {E: c.tex(EW, EH, 'rgba32f', null), wet: c.tex(CW, CH, 'rgba16f', null), O1: c.tex(CW, CH, 'rgba16f', null), O2: c.tex(CW, CH, 'rgba16f', null),
    tmp: c.tex(CW, CH, 'rgba16f', null), C: c.tex(CW, CH, 'rgba32f', null), curA: null, curB: null};
  F.gate = hl.gate; F.st = st; F.lut = lut;
  // the climate is worked out from the land before erosion (erosion needs its rainfall; it moves no coast and changes
  // heights little), then the elevation is drawn again with the erosion
  elevDraw(c, EP, st, tl, lut, P.hypsometry ?? 0.6, EW, EH, F.E, null);
  c.use(c.prog('planet:wet', K().HEAD + WET_FS));
  c.sampler('uE', F.E); c.u1f('uFluidE', fluidE(P)); c.u1f('uFluidOn', P.fluid === 'none' ? 0 : 1);
  c.draw([F.wet], CW, CH, {fullW: CW, fullH: CH, offY: 0});
  blur(c, F.wet, F.O1, F.tmp, CW, CH, 4);
  blur(c, F.wet, F.O2, F.tmp, CW, CH, 16);
  const cv = M.curves(P);
  c.free(F.curA); c.free(F.curB);
  F.curA = c.tex(181, 1, 'rgba32f', cv.A, {clampS: true}); F.curB = c.tex(181, 1, 'rgba32f', cv.B, {clampS: true});
  c.use(c.prog('planet:clim', K().HEAD + K().NOISE + CLIM_FS));
  { const sd = TB.seedOff((P.seed ?? 1) + 977); c.u3f('uRegSeed', sd.map(v => v * 0.37)); c.u1f('uRegional', P.regional ?? 1); }
  c.sampler('uE', F.E); c.sampler('uO1', F.O1); c.sampler('uO2', F.O2); c.sampler('uCurA', F.curA); c.sampler('uCurB', F.curB);
  c.u1f('uPeakKm', P.peakKm ?? 8.8); c.u1f('uRainShadow', P.rainShadow ?? 1); c.u1f('uMoist', P.moisture ?? 1);
  c.u1f('uHydro', {none: 0.3, liquid: 1, ice: 0.55, lava: 0.2}[P.fluid] ?? 1);
  c.u1f('uAtmo', Math.min(1, Math.max(0, (P.pressure ?? 1) / 0.05)));
  c.draw([F.C], CW, CH, {fullW: CW, fullH: CH, offY: 0});
  spreadRH(c, P, F, cv.n);
  F.ero = erosionFor(c, id, P, F, tl, fk); F.eroMissing = P.erosion > 0 && !F.ero;
  if (F.ero) elevDraw(c, EP, st, tl, lut, P.hypsometry ?? 0.6, EW, EH, F.E, F.ero);
  F.key = fk; F.st = st; F.lut = lut; F.cells = cv.n; F.tg = cv.tg;
  c.planetFields.set(id, F);
  return F;
}

// ---------- the elevation on the icosahedral grid (icogrid.js) ----------
// The Terrain's own elevation, worked out at each cell's centre instead of each map pixel, for drainage and erosion.
// Each texel of a TEX_W-wide target is one cell: the same four values as E (after the hypsometry, continentality,
// before the hypsometry, mountain ground). Earth detail and craters are left out: they are finer than the cells.
// Cached on the planet's fields, so it is redone only when an elevation setting or the land guide changes.
const CELL_FS = `
uniform sampler2D uIcoPos; uniform int uIcoCount; out vec4 o;
void main() {
  ivec2 q = ivec2( gl_FragCoord.xy ); int k = q.y * int( tgt.x ) + q.x;
  if( k >= uIcoCount ) { o = vec4( 0.0 ); return; }
  vec3 P = normalize( texelFetch( uIcoPos, q, 0 ).xyz );
  vec2 uv = vec2( fract( atan( P.z, P.x ) / ( 2.0 * PI ) ), 0.5 - asin( clamp( P.y, -1.0, 1.0 ) ) / PI );
  Plates pl = plates( P ); float cs = topoCs( uv, P, pl ); float e0 = topoElev( P, pl, cs );
  o = vec4( hypso( e0 ), cs, e0, gMtn ); }`;
function cellPosTex(c, g) {
  c.icoPos = c.icoPos || new Map();
  if (c.icoPos.has(g.n)) return c.icoPos.get(g.n);
  const IG = window.ICOGRID, d = new Float32Array(IG.TEX_W * IG.texRows(g.N) * 4);
  for (let k = 0; k < g.N; k++) d.set([g.pos[k * 3], g.pos[k * 3 + 1], g.pos[k * 3 + 2], 1], k * 4);
  const t = c.tex(IG.TEX_W, IG.texRows(g.N), 'rgba32f', d, {nearest: true});
  if (c.icoPos.size >= 2) { const [k0, t0] = c.icoPos.entries().next().value; c.free(t0); c.icoPos.delete(k0); }
  c.icoPos.set(g.n, t);
  return t;
}
// the planet id's elevation on a grid of 10 n^2 + 2 cells: {n, grid, E} with E 4 floats per cell, as above (before
// erosion: erosion starts from it)
function cells(c, doc, id, n = 128) {
  const tl = terrainOf(doc, id);
  if (!window.ICOGRID || !tl) return null;
  const F = fields(c, doc, tl);
  return F ? cellsFor(c, planetOf(doc, tl), F, tl, F.key, n) : null;
}
// fk: the fields' key (F.key once fields() is done; fields() calls this before it is)
function cellsFor(c, P, F, tl, fk, n) {
  const IG = window.ICOGRID;
  F.cellE = F.cellE || new Map();
  const key = fk + '|' + n;
  if (F.cellE.has(n) && F.cellE.get(n).key === key) return F.cellE.get(n);
  const g = IG.build(n), W = IG.TEX_W, H = IG.texRows(g.N);
  const t = c.tex(W, H, 'rgba32f', null, {nearest: true});
  c.use(c.prog('planet:cells', K().HEAD + K().NOISE + TB.LIB + TB.ELEV + HYPSO + CELL_FS));
  TB.elevUniforms(c, Object.assign(elevParams(P), {rangeGate: F.gate}), F.st, tl);
  c.sampler('uLut', F.lut); c.u1f('uHypso', P.hypsometry ?? 0.6);
  c.sampler('uIcoPos', cellPosTex(c, g)); c.u1i('uIcoCount', g.N);
  c.draw([t], W, H, {fullW: W, fullH: H, offY: 0});
  const all = c.readFloat(t, 0, 0, W, H); c.free(t);
  const out = {key, n, grid: g, E: all.subarray(0, g.N * 4)};
  for (const [k, v] of F.cellE) if (!v.key.startsWith(fk + '|')) F.cellE.delete(k);   // other sizes of the same terrain stay
  F.cellE.set(n, out);
  return out;
}

// ---------- erosion (erosion.js) on those cells ----------
// The Erosion setting (0: none, as every planet before it) carves the land along its drainage. It runs in a worker
// (erosion-worker.js, about 0.7 s at n = 128): until the result comes back the planet shows without it, then the
// fields are redone with it. Exports (c.syncPlanet) work it out at once. Results are kept per planet and key.
const ERO_N = 128;
const seaE = P => P.fluid === 'none' ? 0 : fluidE(P);
let eroWorker, eroJob = 0;
const eroDone = new Map();   // planet id -> {key, h, delta} from the worker
const eroWait = new Map();   // planet id -> the key being worked out
function worker() {
  if (eroWorker !== undefined) return eroWorker;
  try {
    eroWorker = new Worker('erosion-worker.js');
    eroWorker.onmessage = (ev) => {
      const m = ev.data, id = m.planet;
      if (eroWait.get(id) !== m.key) return;   // something newer was asked for
      eroWait.delete(id);
      if (m.error) { console.error('erosion: ' + m.error); return; }
      eroDone.set(id, {key: m.key, h: m.h, delta: m.delta});
      if (window.LAYERS && window.LAYERS._debug) { const c = window.LAYERS.composer, F = c && c.planetFields && c.planetFields.get(id); if (F) F.key = null; window.LAYERS._debug.requestCompose(0); }
    };
    eroWorker.onerror = (e) => { console.error('erosion worker: ' + (e.message || e)); eroWorker = null; eroWait.clear(); };
  } catch (e) { eroWorker = null; }
  return eroWorker;
}
// ---------- rainfall on the cells ----------
// Each cell's annual rainfall (mm): Earth's land rainfall for its climate (WorldClim, planet-model.js rainAt) at its
// temperature (the climate's, lapsed to the cell's height) and relative humidity, times the share that falls as
// running water (rainShare: none on a dry, lava or airless world). What runs off is what evaporation leaves: Budyko's
// curve from the ratio of potential evaporation to rain (a desert loses about 99% of its rain, the wet tropics two
// thirds; Earth's land about 65%). Drainage and erosion weigh each cell's water by its runoff, as a share of Earth's
// mean (RUNOFF x 802 mm), so an Earth-like planet erodes about as before, wet regions carry the big rivers and deserts
// barely erode. Cached on the cells.
const RUNOFF = 0.35;   // Earth's land: about 280 mm of its 802 mm runs off
// potential (open-water) evaporation, mm a year: about 1800 at 25 C and 300 at 0 in middling air, more in dry air
const evapMm = (T, rh) => Math.min(2000, Math.max(50, 60 * (T + 5))) * (0.4 + 1.6 * (1 - Math.min(1, Math.max(0, rh))));
const budyko = (phi) => phi <= 0 ? 0 : Math.sqrt(phi * Math.tanh(1 / phi) * (1 - Math.exp(-phi)));   // evaporation / rain
function cellRain(c, P, F, cl) {
  if (cl.rain) return cl.rain;
  const g = cl.grid, mm = new Float64Array(g.N), run = new Float64Array(g.N), pet = new Float64Array(g.N), T = new Float32Array(g.N), rh = new Float32Array(g.N), share = M.rainShare(P), RT = M.rainTable();
  const C = c.readFloat(F.C, 0, 0, CW, CH), lapse = P.lapse ?? -5.5, pk = P.peakKm ?? 8.8;
  for (let k = 0; k < g.N; k++) {
    const [u, v] = g.uv(k), x = u * CW - 0.5, y = Math.min(CH - 1.001, Math.max(0, v * CH - 0.5)), x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const at = (ch) => { const p = (xx, yy) => C[(yy * CW + ((xx % CW) + CW) % CW) * 4 + ch];
      return (p(x0, y0) * (1 - fx) + p(x0 + 1, y0) * fx) * (1 - fy) + (p(x0, y0 + 1) * (1 - fx) + p(x0 + 1, y0 + 1) * fx) * fy; };
    T[k] = at(0) + lapse * Math.max(cl.E[k * 4], 0) * pk; rh[k] = at(1);
    pet[k] = evapMm(T[k], rh[k]);
    if (share > 0 && RT) { mm[k] = share * M.rainAt(T[k], rh[k]); run[k] = mm[k] > 0 ? mm[k] * Math.max(0, 1 - budyko(pet[k] / mm[k])) : 0; }
  }
  const w = new Float64Array(g.N), mean = RT ? RT.earthMean : 1;
  for (let k = 0; k < g.N; k++) w[k] = run[k] / (RUNOFF * mean);
  return (cl.rain = {mm, run, pet, w, T, rh, mean});
}

function erosionFor(c, id, P, F, tl, fk) {
  const E = window.EROSION;
  if (!(P.erosion > 0) || !E) { if (F.ero) c.free(F.ero.tex); return null; }
  // the erosion's own key: the elevation's settings and the guide, not the frame (a painted guide's key changes
  // every frame; the worker's result is matched by what it was worked out from)
  const cl = cellsFor(c, P, F, tl, fk, ERO_N), g = cl.grid, sea = seaE(P);
  const ek = fk.replace(/#g\d+$/, '') + (fk.includes('#g') ? '#g' + hashCells(cl.E) : '');
  if (F.ero && F.ero.key === ek) return F.ero;
  let r = eroDone.get(id);
  if (!r || r.key !== ek) {
    const w = !c.syncPlanet && worker();
    if (w) {
      if (eroWait.get(id) !== ek) {
        const h = new Float64Array(g.N); for (let k = 0; k < g.N; k++) h[k] = cl.E[k * 4];
        const rain = Float64Array.from(cellRain(c, P, F, cl).w);
        eroWait.set(id, ek);
        w.postMessage({id: ++eroJob, planet: id, key: ek, n: ERO_N, h, rain, sea, strength: P.erosion}, [h.buffer, rain.buffer]);
      }
      if (F.ero) c.free(F.ero.tex);
      return null;   // the planet without erosion until the worker is done
    }
    const h = new Float64Array(g.N); for (let k = 0; k < g.N; k++) h[k] = cl.E[k * 4];
    const o = E.erode(g, h, {sea, strength: P.erosion, rain: cellRain(c, P, F, cl).w});
    r = {key: ek, h: o.h, delta: o.delta}; eroDone.set(id, r);
  }
  const IG = window.ICOGRID, f = IG.smoothTexData(g, r.delta);   // the change and its gradient, for icoSmooth
  if (F.ero) c.free(F.ero.tex);
  return {key: ek, n: ERO_N, sea, h: r.h, delta: r.delta, cl, tex: c.tex(IG.TEX_W, IG.texRows(g.N), 'rgba32f', f, {nearest: true})};
}
function hashCells(E) { let h = 2166136261; const u = new Uint32Array(E.buffer, E.byteOffset, E.length); for (let i = 0; i < u.length; i += 4) h = Math.imul(h ^ u[i], 16777619); return (h >>> 0).toString(36); }
// is an erosion still being worked out (tests and exports wait for it)
const erosionPending = () => eroWait.size > 0;

// ---------- drainage (drainage.js) on those cells ----------
// Where water goes on the planet: the sea takes it away (on a dry world, the basins below the datum do); depressions
// fill to their spill height as lakes. Each cell's water is its area x its runoff (cellRain). Cached with the
// cells. The view's texture over the cells: log10 of the cells upstream (the cell's own included), lake depth (e),
// 1 for the sea, the cell's height.
function drainage(c, doc, id, n = ERO_N) {
  const cl = cells(c, doc, id, n), D = window.DRAINAGE;
  if (!cl || !D) return null;
  const F = c.planetFields.get(id), ero = F && F.ero && F.ero.n === n ? F.ero : null, dk = ero ? ero.key : '-';   // on the eroded land, once it's there
  if (cl.drain && cl.drain.dk === dk) return cl.drain;
  const P = doc.planets[id], g = cl.grid, h = new Float64Array(g.N), fe = seaE(P);
  for (let k = 0; k < g.N; k++) h[k] = ero ? ero.h[k] : cl.E[k * 4];
  const rain = cellRain(c, P, F, cl);
  const d = D.drain(g, h, {sea: fe, rain: rain.w});
  d.rain = rain.mm; d.runoff = rain.run; d.w = rain.w; d.cells = cl; d.seaE = fe; d.h = h; d.dk = dk;
  return (cl.drain = d);
}
function riverTex(c, doc, id) {
  const d = drainage(c, doc, id);
  if (!d) return null;
  if (d.tex) return d.tex;
  const g = d.cells.grid, IG = window.ICOGRID, mean = 4 * Math.PI / g.N, f = new Float32Array(g.N * 4);
  for (let k = 0; k < g.N; k++) f.set([Math.log10(Math.max(d.flow[k] / mean, 1e-6)), d.level[k] - d.h[k], d.outlet[k], d.h[k]], k * 4);
  // freed with the planet's other textures: keep one per planet
  c.planetRiv = c.planetRiv || new Map();
  const old = c.planetRiv.get(id); if (old) c.free(old);
  d.tex = c.tex(IG.TEX_W, IG.texRows(g.N), 'rgba32f', IG.texData(g, f, 4), {nearest: true});
  c.planetRiv.set(id, d.tex);
  return d.tex;
}

// ---------- rivers and lakes for the Ocean layer ----------
// Each river's width from its discharge: the water running off the cells upstream (cellRain), and Leopold & Maddock's
// hydraulic geometry, width about 8 m x sqrt(Q in
// m3/s): the Amazon (about 200,000 m3/s) 3.6 km, the Mississippi 1 km. Kept as half widths in radians; the Rivers
// setting scales them (Earth's are a pixel or less even on an 8192 map).
// Lakes: a depression fills to its spill height only if the water running into it outweighs what its surface
// evaporates (evapMm). Otherwise it is a terminal lake
// (the Caspian, the Dead Sea, Lake Eyre) covering only the share of its floor the inflow can keep wet, from the lowest
// up, and the rivers below it carry none of that water; a dry one is a bare salt flat.
const WIDTH_M = 8;
function lakeBalance(d) {
  const g = d.cells.grid, N = g.N, R = d.cells.rain, lvl = Float64Array.from(d.level), flow = Float64Array.from(d.flow);
  const isLake = (k) => !d.outlet[k] && d.level[k] > d.h[k] + 1e-9, comp = new Int32Array(N).fill(-1), lakes = [];
  for (let s = 0; s < N; s++) {
    if (comp[s] >= 0 || !isLake(s)) continue;
    const cells = [s], id = lakes.length; comp[s] = id;
    for (let i = 0; i < cells.length; i++) { const k = cells[i]; for (let j = 0; j < 6; j++) { const q = g.nb[k * 6 + j]; if (q >= 0 && comp[q] < 0 && isLake(q) && Math.abs(d.level[q] - d.level[k]) < 1e-6) { comp[q] = id; cells.push(q); } } }
    let exit = -1; for (const k of cells) if (d.recv[k] < 0 || comp[d.recv[k]] !== id) exit = k;
    lakes.push({cells, exit});
  }
  const at = new Int32Array(N); for (let i = 0; i < N; i++) at[d.stack[i]] = i;
  lakes.sort((a, b) => at[b.exit] - at[a.exit]);   // upstream lakes first: a terminal lake starves those below it
  let terminal = 0, dry = 0;
  for (const L of lakes) {
    let A = 0, ev = 0; for (const k of L.cells) { A += g.area[k]; ev += g.area[k] * R.pet[k] / (RUNOFF * R.mean); }   // in the flow's units
    const f = L.exit >= 0 ? flow[L.exit] / Math.max(ev, 1e-30) : 1;
    if (f >= 1) continue;
    terminal++;
    const cs = L.cells.slice().sort((a, b) => d.h[a] - d.h[b]); let acc = 0, top = -Infinity;
    for (const k of cs) { if (acc + 0.5 * g.area[k] > f * A) break; acc += g.area[k]; top = d.h[k]; }
    for (const k of cs) lvl[k] = d.h[k] < top + 1e-12 && acc > 0 ? Math.max(top, d.h[k] + 1e-9) : d.h[k];
    if (!(acc > 0)) dry++;
    const out = flow[L.exit]; for (let x = L.exit; x >= 0; x = d.recv[x]) flow[x] = Math.max(0, flow[x] - out);
  }
  return {level: lvl, flow, lakes: lakes.length, terminal, dry};
}
function riverData(c, doc, id) {
  const d = drainage(c, doc, id);
  if (!d) return null;
  if (!d.rivData) {
    const P = doc.planets[id], g = d.cells.grid, N = g.N, R = P.radiusKm ?? 6371, RT = M.rainTable(), mean = RT ? RT.earthMean : 800;
    const lb = lakeBalance(d), flow = lb.flow, level = lb.level;
    const toQ = R * R * 1e6 * (RUNOFF * mean / 1000) / 3.156e7;   // flow (sr x runoff / Earth's mean runoff) -> m3/s
    const hw = new Float32Array(N);
    for (let k = 0; k < N; k++) hw[k] = d.outlet[k] ? 0 : 0.5 * WIDTH_M * Math.sqrt(flow[k] * toQ) / 1000 / R;
    const up = new Int32Array(N * 3).fill(-1);   // the three biggest tributaries
    for (let q = 0; q < N; q++) {
      const r = d.recv[q]; if (r < 0 || d.outlet[q]) continue;
      for (let j = 0; j < 3; j++) { const o = up[r * 3 + j]; if (o < 0 || flow[q] > flow[o]) { for (let m = 2; m > j; m--) up[r * 3 + m] = up[r * 3 + m - 1]; up[r * 3 + j] = q; break; } }
    }
    const A = new Float32Array(N * 4), B = new Float32Array(N * 4), Lk = new Float32Array(N * 4);
    const w = (q) => q < 0 ? 0 : hw[q];
    for (let k = 0; k < N; k++) {
      const u0 = up[k * 3], u1 = up[k * 3 + 1], u2 = up[k * 3 + 2];
      A.set([d.recv[k] >= 0 && !d.outlet[k] ? d.recv[k] : -1, hw[k], u0, w(u0)], k * 4);
      B.set([u1, w(u1), u2, w(u2)], k * 4);
      const lake = !d.outlet[k] && level[k] > d.h[k] + 1e-9;
      Lk.set([lake ? level[k] : -9, lake ? 1 : 0, 0, 0], k * 4);
    }
    const IG = window.ICOGRID, mk = (f) => c.tex(IG.TEX_W, IG.texRows(N), 'rgba32f', IG.texData(g, f, 4), {nearest: true});
    c.planetRivD = c.planetRivD || new Map();
    const old = c.planetRivD.get(id); if (old) { c.free(old.A); c.free(old.B); c.free(old.L); }
    let la = 0, land = 0; for (let k = 0; k < N; k++) if (!d.outlet[k]) { land += g.area[k]; if (level[k] > d.h[k] + 1e-9) la += g.area[k]; }
    d.rivData = {A: mk(A), B: mk(B), L: mk(Lk), pos: cellPosTex(c, g), hw, flow, level, segA: A, segB: B, lakeL: Lk, lakes: lb.lakes, terminal: lb.terminal, dry: lb.dry, lakeShare: la / land};
    c.planetRivD.set(id, d.rivData);
  }
  return d.rivData;
}
// not while the erosion is still being worked out: the land before it holds far more water in its hollows
// ---------- the drawn rivers on the CPU ----------
// The same noise as RIVERS' rivFbm (composer.js's pcg3 and gradient noise, in 32-bit integers), so the CPU knows
// where a river shows: the Civilisation generator builds cities on them.
function pcg3u(x, y, z) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0; y = (Math.imul(y, 1664525) + 1013904223) >>> 0; z = (Math.imul(z, 1664525) + 1013904223) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0; y = (y + Math.imul(z, x)) >>> 0; z = (z + Math.imul(x, y)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; y = (y ^ (y >>> 16)) >>> 0; z = (z ^ (z >>> 16)) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0; y = (y + Math.imul(z, x)) >>> 0; z = (z + Math.imul(x, y)) >>> 0;
  return [x, y, z];
}
function rivNoiseJS(px, py, pz, su) {
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz), fx = px - ix, fy = py - iy, fz = pz - iz;
  const s1 = Math.imul(su, 747796405) >>> 0, s2 = Math.imul(su, 2891336453 | 0) >>> 0;
  const gd = (dx, dy, dz) => {
    const r = pcg3u(((ix + dx) ^ su) >>> 0, ((iy + dy) ^ s1) >>> 0, ((iz + dz) ^ s2) >>> 0);
    const z = r[0] / 4294967295 * 2 - 1, a = r[1] / 4294967295 * 2 * Math.PI, s = Math.sqrt(Math.max(0, 1 - z * z));
    return s * Math.cos(a) * (fx - dx) + s * Math.sin(a) * (fy - dy) + z * (fz - dz);
  };
  const q = (f) => f * f * f * (f * (f * 6 - 15) + 10), ux = q(fx), uy = q(fy), uz = q(fz), mix = (a, b, w) => a + (b - a) * w;
  return mix(mix(mix(gd(0, 0, 0), gd(1, 0, 0), ux), mix(gd(0, 1, 0), gd(1, 1, 0), ux), uy), mix(mix(gd(0, 0, 1), gd(1, 0, 1), ux), mix(gd(0, 1, 1), gd(1, 1, 1), ux), uy), uz) * 1.8;
}
function rivFbmJS(x, y, z, su) { let s = 0, a = 0.5, n = 0; for (let o = 0; o < 3; o++) { s += a * rivNoiseJS(x, y, z, su); n += a; x = x * 2 + 17.3; y = y * 2 + 9.1; z = z * 2 + 3.7; a *= 0.5; } return s / n; }
// where the shader looks up the river for the point X (riverWater's warp)
function riverWarp(X, rs, n) {
  const s = 1.2 / n, q = [X[0] / s + rs.off[0], X[1] / s + rs.off[1], X[2] / s + rs.off[2]], k = 0.6 * s;
  const w = [X[0] + k * rivFbmJS(q[0], q[1], q[2], rs.u), X[1] + k * rivFbmJS(q[0] + 3.7, q[1] + 1.1, q[2] + 5.9, rs.u), X[2] + k * rivFbmJS(q[0] + 8.2, q[1] + 6.4, q[2] + 2.6, rs.u)];
  const l = Math.hypot(w[0], w[1], w[2]); return [w[0] / l, w[1] / l, w[2] / l];
}
// the planet's drawn rivers, for placing things on them (null without rivers):
//   dist(X): radians from X to the nearest river's centre line as drawn, and that river's half width (real, radians)
//   onRiver(k, t): a point on the drawn river from cell k toward its receiver, about t of the way (null if none)
function riverGeom(c, doc, id, F) {
  const P = doc.planets[id];
  if (!P || !riversOn(P, F)) return null;
  const rd = riverData(c, doc, id), D = rd && drainage(c, doc, id);
  if (!rd || !D) return null;
  const g = D.cells.grid, pos = g.pos, rs = riverSeed(P), L = new Float64Array(6);
  const pt = (k) => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]];
  const near = (W, a, b) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], aw = [W[0] - a[0], W[1] - a[1], W[2] - a[2]];
    const t = Math.min(1, Math.max(0, (aw[0] * ab[0] + aw[1] * ab[1] + aw[2] * ab[2]) / Math.max(ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2], 1e-14)));
    return [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]; };
  const dist = (X) => {
    const W = riverWarp(X, rs, ERO_N); g.locate(W[0], W[1], W[2], L); let best = Infinity, bhw = 0;
    for (let i = 0; i < 3; i++) {
      const k = L[i], A = rd.segA, B = rd.segB, to = [A[k * 4], A[k * 4 + 2], B[k * 4], B[k * 4 + 2]], hw = [A[k * 4 + 1], A[k * 4 + 3], B[k * 4 + 1], B[k * 4 + 3]];
      for (let j = 0; j < 4; j++) { if (to[j] < 0) continue; const Q = near(W, pt(k), pt(to[j])), d = Math.hypot(W[0] - Q[0], W[1] - Q[1], W[2] - Q[2]); if (d < best) { best = d; bhw = hw[j]; } }
    }
    return {d: best, hw: bhw};
  };
  const onRiver = (k, t) => {
    const r = D.recv[k]; if (r < 0) return null;
    const a = pt(k), b = pt(r); let X = norm3([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]), err = 1;
    // move X until the point the shader looks up lies on the segment (a damped fixed point: the warp bends by under a cell)
    for (let it = 0; it < 40 && err > 1e-7; it++) { const W = riverWarp(X, rs, ERO_N), Q = near(W, a, b), rv = [W[0] - Q[0], W[1] - Q[1], W[2] - Q[2]]; err = Math.hypot(rv[0], rv[1], rv[2]); X = norm3([X[0] - 0.7 * rv[0], X[1] - 0.7 * rv[1], X[2] - 0.7 * rv[2]]); }
    return err < 0.02 * 1.2 / ERO_N ? X : null;
  };
  return {P, D, rd, g, dist, onRiver, R: P.radiusKm ?? 6371};
}
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

// the RIVERS uniforms, for the Ocean and the Civilisation layers (riverData already worked out in their prepare)
function riverUniforms(c, P, id, F) {
  const rd = riversOn(P, F) && c.planetRivD && c.planetRivD.get(id);
  c.u1f('uRivOn', rd ? 1 : 0); c.u1f('uRivW', P.rivers ?? 0); c.u1i('uIcoN', ERO_N);
  c.sampler('uRivA', rd ? rd.A : c.zero); c.sampler('uRivB', rd ? rd.B : c.zero); c.sampler('uLake', rd ? rd.L : c.zero); c.sampler('uRivPos', rd ? rd.pos : c.zero);
  const rs = riverSeed(P); c.gl.uniform1ui(c.L('uRivSeedU'), rs.u); c.u3f('uRivSeed', rs.off);
  return rd;
}
// the noise's seeds: the planet's, as the Ocean's own noise had them
function riverSeed(P) { const s = K().seedOf((P.seed ?? 1) + 311); return {u: K().seedOf(P.seed ?? 1), off: [(s & 1023) / 10.24, ((s >>> 10) & 1023) / 10.24, ((s >>> 20) & 1023) / 10.24]}; }
const riversOn = (P, F) => (P.rivers ?? 0) > 0 && P.fluid === 'liquid' && !(F && F.eroMissing);

// ---------- binding ----------
function common(c, doc, L, F) {
  const P = planetOf(doc, L);
  c.sampler('uE', F.E); c.sampler('uClim', F.C);
  c.u1f('uDatum', P.datum ?? 0.5); c.u1f('uLandRelief', P.landRelief ?? 0.35); c.u1f('uSeaDepth', P.seaDepth ?? 0.3);
  c.u1f('uPeakKm', P.peakKm ?? 8.8); c.u1f('uLapse', P.lapse ?? -5.5);
  c.u1f('uFluid', FLUIDS[P.fluid] ?? 1); c.u1f('uFluidH', fluidH(P)); c.u1f('uFluidE', fluidE(P));
  c.u1i('uPView', VIEWS[P.view] ?? 0);
  c.gl.uniform1ui(c.L('seedU'), K().seedOf(P.seed ?? 1));
  const s = K().seedOf((P.seed ?? 1) + 311);
  c.u3f('uSeedOff', [(s & 1023) / 10.24, ((s >>> 10) & 1023) / 10.24, ((s >>> 20) & 1023) / 10.24]);
  return P;
}
const hex3 = h => K().hex3(h);
const BINDS = {
  planetTerrain(c, doc, L, F) {
    const P = planetOf(doc, L);
    TB.elevUniforms(c, Object.assign(elevParams(P), {rangeGate: F.gate}), F.st, L);
    common(c, doc, L, F);
    c.sampler('uLut', F.lut); c.u1f('uHypso', P.hypsometry ?? 0.6);
    c.sampler('uEx', detailTex(c)); c.u1f('uExScale', (P.radiusKm ?? 6371) / 107 / Math.max(P.detailScale ?? 1, 0.05)); c.u1f('uDetail', P.earthDetail ?? 0.5);
    c.u1f('uCraters', P.craters ?? 0); c.u1f('uCrScale', P.craterScale ?? 6);
    c.u1f('crDensity', 0.5); c.u1f('crDepth', P.craterDepth ?? 0.6); c.u1f('crRim', (P.craterDepth ?? 0.6) * 0.5);
    c.u1f('uMountLine', P.mountainLine ?? 0.45); c.u1f('uLandRough', P.landRough ?? 0.85); c.u1f('uBasinRough', P.basinRough ?? 0.85);
    c.gradient(P.gradient); c.gradient(P.basinGradient, '2');
    { const RT = M.rainTable();
      if (RT && !c.planetRainTab) c.planetRainTab = c.tex(RT.NH, RT.NT, 'rgba32f', RT.data, {clampS: true});
      c.sampler('uRainTab', c.planetRainTab || c.zero); c.u3f('uRainT', RT ? RT.t : [0, 1, 1]); c.u3f('uRainH', RT ? RT.h : [0, 1, 1]); c.u1f('uRainShare', M.rainShare(P)); }
    eroUniforms(c, F.ero);   // sets uIcoN: the erosion and the rivers share the grid (ERO_N)
    const rv = P.view === 'rivers' && c.planetRiv && c.planetRiv.get(L.params.planet);
    c.sampler('uRiv', rv || c.zero); if (rv && !F.ero) c.u1i('uIcoN', ERO_N);
  },
  planetCover(c, doc, L, F) {
    const P = common(c, doc, L, F), T = tables(c);
    if (T) { c.sampler('uCovF', T.F); c.sampler('uCovG', T.G); c.sampler('uCovM', T.M); c.sampler('uCovK', T.K); c.sampler('uCovK2', T.K2); c.u3f('uCovT', T.t); c.u3f('uCovH', T.h); }
    c.u1f('uLife', P.life === false ? 0 : 1); c.u1f('uVegDensity', P.vegDensity ?? 1); c.u1f('uVegHue', P.vegHue ?? 0); c.u1f('uVegSat', P.vegSat ?? 1); c.u1f('uVegBright', P.vegBright ?? 0);
    c.u1f('uSoilHue', P.soilHue ?? 0); c.u1f('uSoilSat', P.soilSat ?? 1); c.u1f('uSoilBright', P.soilBright ?? 0);
    c.u1f('uPatch', P.patchiness ?? 0.6); c.u1f('uRealism', P.realism ?? 0.3); c.u1f('uLandRough', P.landRough ?? 0.85); c.u1f('uVivid', P.vivid ?? 1.5); c.u1f('uSoilRock', P.soilRock ?? 0.15); c.u1f('uBright', P.brightness ?? 0.15);
  },
  planetOcean(c, doc, L, F) {
    const P = common(c, doc, L, F);
    c.u1f('uFlatten', P.flatten === false ? 0 : 1); c.u1f('uDeepAt', P.deepAt ?? 0.15); c.u1f('uFluidRough', P.fluidRough ?? 0.15);
    riverUniforms(c, P, L.params.planet, F);
    c.u3f('uFluidEm', hex3(P.fluidEmissive || '#000000').map(v => v * (P.fluidGlow ?? 1)));
    c.gradient(P.fluidGradient);
  },
  planetIce(c, doc, L, F) {
    const P = common(c, doc, L, F);
    c.u3f('uIceCol', hex3(P.iceColor || '#eef3f8')); c.u1f('uPolarIce', P.polarIce === false ? 0 : 1); c.u1f('uIceLine', P.iceLine ?? -3);
    c.u1f('uSeaIce', P.seaIce === false || P.fluid !== 'liquid' ? 0 : 1); c.u1f('uSeaIceT', P.seaIceT ?? -8); c.u1f('uIceRough', P.iceRough ?? 0.45); c.u1f('uIceEdge', P.iceEdge ?? 0.5);
  },
  planetClouds(c, doc, L, F) {
    const P = common(c, doc, L, F);
    c.u1f('uCover', P.cloudCover ?? 0.55); c.u1f('uCScale', P.cloudScale ?? 2.6); c.u1f('uCStretch', P.cloudStretch ?? 2.2); c.u1f('uCSwirl', P.cloudSwirl ?? 1.1); c.u1f('uCSharp', P.cloudSharp ?? 1);
    const s = K().seedOf((P.seed ?? 1) + 977); c.u3f('uCOff', [(s & 1023) / 10.24, ((s >>> 10) & 1023) / 10.24, ((s >>> 20) & 1023) / 10.24]);
  },
};

// ---------- the layer types ----------
const editRow = (H) => ({t: 'btn', l: '🌍 Edit planet…', fn: (l) => window.PLANET_MENU && window.PLANET_MENU.open('edit', l.params.planet)});
const TYPES = {
  planetTerrain: {label: 'Terrain', icon: '⛰', glsl: TERRAIN, ch: {color: true, height: true, rough: true, emissive: false, clouds: false}, region: 'auto', guide: true,
    hint: 'The planet\'s elevation: continents and plates, relief tuned to Earth\'s (GEBCO hypsometry and detail), the seabed. Paint the land guide with the brush (B).'},
  planetCover: {label: 'Land cover', icon: '🌿', glsl: COVER, ch: {color: true, height: false, rough: true, emissive: false, clouds: false}, region: '',
    hint: 'Forest, wetland, grassland, bare ground and snow from each place\'s climate, in the shares and colours Earth has them (TerraMesh: Sentinel-2 and Esri land cover, joined with WorldClim).'},
  planetOcean: {label: 'Ocean', icon: '🌊', glsl: OCEAN, ch: {color: true, height: true, rough: true, emissive: true, clouds: false}, region: 'auto',
    hint: 'The fluid (water, ice or lava) filling everything below its level. Reads the height below it: sculpting raises islands out of it.'},
  planetIce: {label: 'Ice', icon: '❄', glsl: ICE, ch: {color: true, height: false, rough: true, emissive: false, clouds: false}, region: 'auto',
    hint: 'Ice caps and glaciers where the warmest month stays below the ice line, and sea ice where the year is cold enough.'},
  planetClouds: {label: 'Clouds', icon: '☁', glsl: CLOUDS, ch: {color: false, height: false, rough: false, emissive: false, clouds: true}, region: '',
    hint: 'Clouds where the air is wet: the tropical rain belt, the storm tracks, the coasts; clear over the subtropical deserts.'},
};
for (const [k, t] of Object.entries(TYPES)) {
  G[k] = {
    label: t.label, icon: t.icon, hidden: true, guide: !!t.guide, planet: true,
    glsl: t.glsl,
    prepare: (c, doc, L) => {   // the drainage (the Rivers view, the Ocean's rivers) is worked out here, before the layer's program is bound
      const F = fields(c, doc, L), P = planetOf(doc, L);
      if (F && k === 'planetTerrain' && P && P.view === 'rivers') riverTex(c, doc, L.params.planet);
      if (F && k === 'planetOcean' && P && riversOn(P, F)) riverData(c, doc, L.params.planet);
      return F; },
    bind: (c, doc, L, F) => { if (F) BINDS[k](c, doc, L, F); else c.u1f('uOpacity', 0); },   // no settings: the layer changes nothing
    specs: (H, l) => [editRow(H), {t: 'n', l: 'Every setting of the planet is in its menu. This layer\'s blend, opacity, mask and region work as on any layer.'}],
    defaults: () => ({}),
    make: () => ({channels: Object.assign({}, t.ch), region: t.region, params: {planet: ''}}),
    hint: t.hint,
  };
}

// ---------- the group one press makes ----------
const ORDER = ['planetTerrain', 'planetCover', 'planetOcean', 'planetIce', 'planetClouds'];
function makeGroup(makeLayer, id) {
  return ORDER.map(t => makeLayer(t, {name: TYPES[t].label, params: {planet: id}}));
}
// stats for the menu: land, water, ice, mean temperature, from the fields (CPU read of 256 x 128)
function stats(c, doc, id) {
  const F = c.planetFields && c.planetFields.get(id), P = doc.planets && doc.planets[id];
  if (!F || !P) return null;
  const C = c.readFloat(F.C, 0, 0, CW, CH), Ev = c.readFloat(F.E, 0, 0, EW, EH);
  const fe = fluidE(P), wetOn = P.fluid !== 'none';
  let tot = 0, land = 0, T = 0, Tl = 0, ice = 0, rhL = 0, cold = 0, hot = 0, mtn = 0, rain = 0;
  const share = M.rainShare(P);
  for (let y = 0; y < CH; y++) {
    const w = Math.cos(((y + 0.5) / CH - 0.5) * Math.PI);
    for (let x = 0; x < CW; x++) {
      const i = (y * CW + x) * 4, e = Ev[((y * 2) * EW + x * 2) * 4], wet = wetOn && e < fe;
      const t = C[i] + (wet ? 0 : (P.lapse ?? -5.5) * Math.max(e, 0) * (P.peakKm ?? 8.8)), tr = C[i + 2];
      tot += w; T += t * w;
      if (!wet) { land += w; Tl += t * w; if (e > 0 && Ev[((y * 2) * EW + x * 2) * 4 + 3] > 0.5) mtn += w; rhL += C[i + 1] * w; if (share > 0) rain += (M.rainAt(t, C[i + 1]) || 0) * share * w; if (P.polarIce !== false && t + tr * 0.25 < (P.iceLine ?? -3) && C[i + 1] > 0.075) ice += w; }
      else if (P.seaIce !== false && P.fluid === 'liquid' && t < (P.seaIceT ?? -8)) ice += w;
      if (t < -20) cold += w; if (t > 30) hot += w;
    }
  }
  return {land: land / tot, meanT: T / tot, landT: land ? Tl / land : 0, landRH: land ? rhL / land : 0, landRain: land ? rain / land : 0, ice: ice / tot, mountains: land ? mtn / land : 0, cells: F.cells, tg: F.tg};
}

// what the ground is, for Provinces' terrain types (CPU, EW x EH): mountain ground (0..1), land temperature (C), and the
// shares of trees, wetland, grass, bare ground and snow the Land cover paints there, without its patches
function ground(c, doc, id) {
  const F = c.planetFields && c.planetFields.get(id), P = doc.planets && doc.planets[id], T = M.coverTables();
  if (!F || !P || !T) return null;
  const C = c.readFloat(F.C, 0, 0, CW, CH), Ev = c.readFloat(F.E, 0, 0, EW, EH), n = EW * EH;
  const out = {W: EW, H: EH, mtn: new Float32Array(n), T: new Float32Array(n), trees: new Float32Array(n), wet: new Float32Array(n), grass: new Float32Array(n), bare: new Float32Array(n), snow: new Float32Array(n)};
  const step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const axis = (v, ax) => Math.min(ax[2] - 1, Math.max(0, (v - ax[0]) / (ax[1] - ax[0]) * ax[2] - 0.5));
  const vf = P.life === false ? 0 : Math.min(2, Math.max(0, P.vegDensity ?? 1)), f = [0, 0, 0, 0];
  for (let y = 0; y < EH; y++) for (let x = 0; x < EW; x++) {
    const i = y * EW + x, j = ((y >> 1) * CW + (x >> 1)) * 4, e = Ev[i * 4], t = C[j] + (P.lapse ?? -5.5) * Math.max(e, 0) * (P.peakKm ?? 8.8), rh = C[j + 1];
    const a = axis(rh, T.h), b = axis(t, T.t), a0 = Math.floor(a), b0 = Math.floor(b), a1 = Math.min(a0 + 1, T.h[2] - 1), b1 = Math.min(b0 + 1, T.t[2] - 1), fa = a - a0, fb = b - b0;
    const at = (tab, k) => (tab[(b0 * T.NH + a0) * 4 + k] * (1 - fa) + tab[(b0 * T.NH + a1) * 4 + k] * fa) * (1 - fb) + (tab[(b1 * T.NH + a0) * 4 + k] * (1 - fa) + tab[(b1 * T.NH + a1) * 4 + k] * fa) * fb;
    const snow = at(T.G, 0) * step(0.12, 0.4, rh), room = Math.max(0, 1 - snow), mtn = e > 0 ? Ev[i * 4 + 3] : 0;
    for (let k = 0; k < 3; k++) f[k] = at(T.F, k) * vf;
    const vs = f[0] + f[1] + f[2], rock = Math.min(1, step(0.45, 0.9, e) * 0.5 + mtn * step(0, 0.08, e) * 0.3), s = (vs > room ? room / vs : 1) * (1 - rock);
    out.mtn[i] = mtn; out.T[i] = t; out.trees[i] = f[0] * s; out.wet[i] = f[1] * s; out.grass[i] = f[2] * s; out.snow[i] = snow; out.bare[i] = Math.max(0, 1 - snow - vs * s);
  }
  return out;
}

if (G.topobathy) G.topobathy.hidden = true;   // the Planet generator took it over (old documents' Topobathy layers open as planets)
window.PLANET_GPU = {ORDER, makeGroup, stats, ground, riverData, lakeBalance, riverGeom, riverWarp, riverUniforms, riversOn, RIVERS, fields, cells, drainage, erosionPending, planetOf, terrainOf, TYPES, common, COMMON, fluidE, fluidH, EW, EH, CW, CH};
})();

// The layer compositor: a planet document's layers, bottom to top, composited on the GPU (WebGL2) into
// equirectangular maps. Everything is per pixel of the map, with the pixel's point on the sphere at hand, so
// procedural layers, masks by latitude and brushes are seamless and round on the planet.
//
// The accumulation is three half-float targets:
//   A: colour (sRGB-encoded, as an image editor blends) + height
//   D: the clouds' colour (linear) x their amount; the amount alone (its largest channel) is also in B.b
//   B: roughness, metallic, clouds, region (provinces: 0 land, 1 mountain, 2 water, 3 deep water, 4 ice, 5 lava, 6 ice over water)
//   C: emissive (sRGB-encoded) + unused
// Each layer is one pass (blur filters three) that reads what's below and writes the result. A layer with children
// (layer.parent = its id) is first drawn alone, at full strength and without its masks, into a set of its own with its
// coverage in C.a; the children run on that, bottom to top; then one more pass mixes the result over what's below by
// the parent's opacity and masks. So a child blur or adjustment changes only its parent. The finish pass turns
// it into the exported maps (RGBA8): basecolor, normal (from the height), ORM, emissive and clouds.
// Rows: texture row 0 is the north edge (v = 0), as in the map files.
(function () {
'use strict';

// ---------- GLSL ----------
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform vec2 full;   // the whole map, px
uniform vec2 off;    // this target's first pixel in the whole map (strips)
uniform vec2 tgt;    // this target, px
const float PI = 3.141592654;
vec2 mapUV() { return ( gl_FragCoord.xy + off ) / full; }
vec3 sphereP( vec2 uv ) { float lon = uv.x * 2.0 * PI, lat = ( 0.5 - uv.y ) * PI; return vec3( cos( lat ) * cos( lon ), sin( lat ), cos( lat ) * sin( lon ) ); }
float latOf( vec2 uv ) { return ( 0.5 - uv.y ) * PI; }
vec2 local( vec2 d ) { return ( gl_FragCoord.xy + d ) / tgt; }  // this target's texture coordinate, d px away
float luma( vec3 c ) { return dot( c, vec3( 0.299, 0.587, 0.114 ) ); }
`;

const NOISE = `
uvec3 pcg3( uvec3 v ) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v; }
uniform uint seedU;
uniform int uLoop0;   // never set: always 0. Loop bounds + uLoop0 are unknown to the shader compiler, so it keeps them loops (D3D unrolled every octave of every call: minutes of compiling)
vec3 rand3( ivec3 c ) { return vec3( pcg3( uvec3( c ) ^ uvec3( seedU, seedU * 747796405u, seedU * 2891336453u ) ) ) * ( 1.0 / 4294967295.0 ); }
vec3 grad3( ivec3 c ) { vec3 r = rand3( c ); float z = r.x * 2.0 - 1.0, a = r.y * 2.0 * PI, s = sqrt( max( 0.0, 1.0 - z * z ) ); return vec3( s * cos( a ), s * sin( a ), z ); }
float gnoise( vec3 p ) {    // gradient noise, about -1..1
  ivec3 i = ivec3( floor( p ) ); vec3 f = fract( p );
  vec3 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  float n000 = dot( grad3( i ), f ), n100 = dot( grad3( i + ivec3( 1, 0, 0 ) ), f - vec3( 1, 0, 0 ) );
  float n010 = dot( grad3( i + ivec3( 0, 1, 0 ) ), f - vec3( 0, 1, 0 ) ), n110 = dot( grad3( i + ivec3( 1, 1, 0 ) ), f - vec3( 1, 1, 0 ) );
  float n001 = dot( grad3( i + ivec3( 0, 0, 1 ) ), f - vec3( 0, 0, 1 ) ), n101 = dot( grad3( i + ivec3( 1, 0, 1 ) ), f - vec3( 1, 0, 1 ) );
  float n011 = dot( grad3( i + ivec3( 0, 1, 1 ) ), f - vec3( 0, 1, 1 ) ), n111 = dot( grad3( i + ivec3( 1, 1, 1 ) ), f - vec3( 1, 1, 1 ) );
  return mix( mix( mix( n000, n100, u.x ), mix( n010, n110, u.x ), u.y ), mix( mix( n001, n101, u.x ), mix( n011, n111, u.x ), u.y ), u.z ) * 1.8; }
float fbm( vec3 p, int oct, float lac, float gain ) {
  float s = 0.0, a = 0.5, n = 0.0;
  for( int o = 0; o < oct + uLoop0; ++o ) { s += a * gnoise( p ); n += a; p = p * lac + vec3( 17.3, 9.1, 3.7 ); a *= gain; }
  return s / n; }
float ridged( vec3 p, int oct, float lac, float gain ) {   // 0..1, sharp crests
  float s = 0.0, a = 0.5, n = 0.0, w = 1.0;
  for( int o = 0; o < oct + uLoop0; ++o ) { float r = 1.0 - abs( gnoise( p ) ); r *= r; r *= w; w = clamp( r * 2.0, 0.0, 1.0 );
    s += a * r; n += a; p = p * lac + vec3( 17.3, 9.1, 3.7 ); a *= gain; }
  return s / n; }
float billow( vec3 p, int oct, float lac, float gain ) {
  float s = 0.0, a = 0.5, n = 0.0;
  for( int o = 0; o < oct + uLoop0; ++o ) { s += a * abs( gnoise( p ) ); n += a; p = p * lac + vec3( 17.3, 9.1, 3.7 ); a *= gain; }
  return s / n; }
vec2 worley( vec3 p ) {     // F1, F2
  ivec3 i = ivec3( floor( p ) ); vec3 f = fract( p ); float d1 = 8.0, d2 = 8.0;
  for( int z = -1; z <= 1; ++z ) for( int y = -1; y <= 1; ++y ) for( int x = -1; x <= 1; ++x ) {
    ivec3 c = ivec3( x, y, z ); vec3 r = vec3( c ) + rand3( i + c ) - f; float d = dot( r, r );
    if( d < d1 ) { d2 = d1; d1 = d; } else if( d < d2 ) d2 = d; }
  return sqrt( vec2( d1, d2 ) ); }
// Craters: three sizes of bowls with raised rims, at random places on the sphere. 0.5 is level ground.
uniform float crDensity, crDepth, crRim;
float craterField( vec3 p ) {
  float h = 0.0;
  for( int o = 0; o < 3; ++o ) {
    float sc = pow( 2.3, float( o ) );
    vec3 q = p * sc; ivec3 i = ivec3( floor( q ) ); vec3 f = fract( q );
    for( int z = -1; z <= 1; ++z ) for( int y = -1; y <= 1; ++y ) for( int x = -1; x <= 1; ++x ) {
      ivec3 c = ivec3( x, y, z ) + ivec3( o * 7919, o * 104729, 0 );
      vec3 r = rand3( i + ivec3( x, y, z ) + c * 0 + ivec3( o * 911, o * 37, o * 5 ) );
      if( r.x > crDensity ) continue;
      vec3 ctr = vec3( x, y, z ) + rand3( i + ivec3( x, y, z ) + ivec3( 401, 7, o * 13 ) ) - f;
      float rad = 0.18 + 0.27 * r.y, d = length( ctr ) / rad;
      if( d > 1.6 ) continue;
      float bowl = d < 1.0 ? ( d * d - 1.0 ) : 0.0;
      float rim = exp( -( d - 1.0 ) * ( d - 1.0 ) * 14.0 );
      h += ( bowl * crDepth + rim * crRim ) * ( 0.55 + 0.45 * r.z ) / sc;
    } }
  return 0.5 + h * 0.5; }
`;

const BLEND = `
vec3 blendSep( int m, vec3 a, vec3 b ) {
  if( m == 1 ) return a * b;
  if( m == 2 ) return a + b - a * b;
  if( m == 3 ) return mix( 2.0 * a * b, 1.0 - 2.0 * ( 1.0 - a ) * ( 1.0 - b ), step( 0.5, a ) );
  if( m == 4 ) { vec3 d = mix( ( ( 16.0 * a - 12.0 ) * a + 4.0 ) * a, sqrt( a ), step( 0.25, a ) );
                 return mix( a - ( 1.0 - 2.0 * b ) * a * ( 1.0 - a ), a + ( 2.0 * b - 1.0 ) * ( d - a ), step( 0.5, b ) ); }
  if( m == 5 ) return mix( 2.0 * a * b, 1.0 - 2.0 * ( 1.0 - a ) * ( 1.0 - b ), step( 0.5, b ) );
  if( m == 6 ) return mix( min( vec3( 1.0 ), a / max( 1.0 - b, 1e-4 ) ), vec3( 1.0 ), step( 1.0, b ) );
  if( m == 7 ) return mix( 1.0 - min( vec3( 1.0 ), ( 1.0 - a ) / max( b, 1e-4 ) ), vec3( 0.0 ), step( b, vec3( 0.0 ) ) );
  if( m == 8 ) return min( a, b );
  if( m == 9 ) return max( a, b );
  if( m == 10 ) return abs( a - b );
  if( m == 11 ) return a + b - 2.0 * a * b;
  if( m == 12 ) return a + b;
  if( m == 13 ) return a - b;
  if( m == 18 ) return a + 2.0 * b - 1.0;   // linear light
  return b; }
float lumW( vec3 c ) { return dot( c, vec3( 0.3, 0.59, 0.11 ) ); }
vec3 clipC( vec3 c ) { float l = lumW( c ), n = min( min( c.r, c.g ), c.b ), x = max( max( c.r, c.g ), c.b );
  if( n < 0.0 ) c = l + ( c - l ) * l / max( l - n, 1e-5 ); if( x > 1.0 ) c = l + ( c - l ) * ( 1.0 - l ) / max( x - l, 1e-5 ); return c; }
vec3 setLum( vec3 c, float l ) { return clipC( c + ( l - lumW( c ) ) ); }
float satW( vec3 c ) { return max( max( c.r, c.g ), c.b ) - min( min( c.r, c.g ), c.b ); }
vec3 setSat( vec3 c, float s ) { float n = min( min( c.r, c.g ), c.b ), x = max( max( c.r, c.g ), c.b );
  return x > n ? ( c - n ) * s / ( x - n ) : vec3( 0.0 ); }
vec3 blendC( int m, vec3 a, vec3 b ) {
  if( m == 14 ) return setLum( setSat( b, satW( a ) ), lumW( a ) );
  if( m == 15 ) return setLum( setSat( a, satW( b ) ), lumW( a ) );
  if( m == 16 ) return setLum( b, lumW( a ) );
  if( m == 17 ) return setLum( a, lumW( b ) );
  return clamp( blendSep( m, a, b ), 0.0, 1.0 ); }
vec3 rgb2hsv( vec3 c ) { vec4 K = vec4( 0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0 ); vec4 p = mix( vec4( c.bg, K.wz ), vec4( c.gb, K.xy ), step( c.b, c.g ) );
  vec4 q = mix( vec4( p.xyw, c.r ), vec4( c.r, p.yzx ), step( p.x, c.r ) ); float d = q.x - min( q.w, q.y ), e = 1.0e-10;
  return vec3( abs( q.z + ( q.w - q.y ) / ( 6.0 * d + e ) ), d / ( q.x + e ), q.x ); }
vec3 hsv2rgb( vec3 c ) { vec3 p = abs( fract( c.xxx + vec3( 1.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 ); return c.z * mix( vec3( 1.0 ), clamp( p - 1.0, 0.0, 1.0 ), c.y ); }
`;

// One pass per layer. The type's material comes from LAYER_CODE[type].
const LAYER_COMMON = `
uniform sampler2D pA, pB, pC, pD;
uniform float uOpacity; uniform int uBlend, uHBlend;
uniform vec4 uChan;      // colour, height, rough+metal, emissive (1 = this layer changes it)
uniform float uChanCl;   // clouds
uniform float uRegion;   // -1: none, -2: the layer's own (gRegion, generators)
float gRegion = -1.0;    // a generator's region at this pixel
uniform sampler2D uMaskTex; uniform float uHasMask, uMaskInv;
uniform vec4 uMH, uMS, uML;  // auto masks (on, min, max, soft): height, slope, latitude (degrees, abs)
uniform vec4 uMN;            // edge noise: amount, scale, latitude signed (1) or both hemispheres (0), -
uniform float bumpK;         // the document's relief: height per radian of arc that makes a 45 degree slope = 1/bumpK
uniform float uIso;          // 1: the parent of children, drawn alone (full strength, no masks, coverage into C.a)
uniform float uCloudIn;      // 1: a child of a layer that draws only clouds (2: a filter): the clouds are its colour map
vec3 gCloud = vec3( -1.0 );  // a layer's own coloured clouds, as D stores them; below 0: white ones, m.cl of them
float max3( vec3 c ) { return max( c.r, max( c.g, c.b ) ); }
// a picture's colour <-> D: its brightness (largest channel) is the amount of cloud and stays as it is, the hue goes to linear
vec3 cloudStore( vec3 c ) { float m = max3( c ); return m < 1e-4 ? vec3( m ) : m * pow( max( c / m, 0.0 ), vec3( 2.2 ) ); }
vec3 cloudView( vec3 c ) { float m = max3( c ); return m < 1e-4 ? vec3( m ) : m * pow( max( c / m, 0.0 ), vec3( 1.0 / 2.2 ) ); }
float gAlpha = -1.0;         // a layer's own coverage for C.a (filters: the blurred coverage); -1: keep what's below
// the gradient (colour by value): up to 8 stops
uniform int uGN; uniform float uGP[8]; uniform vec3 uGC[8];
vec3 gradient( float v ) {
  if( uGN < 1 ) return vec3( v );
  if( v <= uGP[0] ) return uGC[0];
  for( int i = 1; i < 8; ++i ) { if( i >= uGN ) break; if( v <= uGP[i] ) return mix( uGC[i - 1], uGC[i], ( v - uGP[i - 1] ) / max( uGP[i] - uGP[i - 1], 1e-5 ) ); }
  return uGC[uGN - 1]; }
struct Mat { vec3 col; float h; float rough; float metal; vec3 em; float cl; };
struct Cov { float col; float h; float rm; float em; float cl; };
layout( location = 0 ) out vec4 oA; layout( location = 1 ) out vec4 oB; layout( location = 2 ) out vec4 oC; layout( location = 3 ) out vec4 oD;
float slopeAt( vec2 uv ) {
  float lat = latOf( uv ), ce = max( cos( lat ), 0.02 );
  float he = texture( pA, local( vec2( 1.0, 0.0 ) ) ).a, hw = texture( pA, local( vec2( -1.0, 0.0 ) ) ).a;
  float hn = texture( pA, local( vec2( 0.0, -1.0 ) ) ).a, hs = texture( pA, local( vec2( 0.0, 1.0 ) ) ).a;
  float gx = ( he - hw ) / ( 2.0 * 2.0 * PI * ce / full.x ), gy = ( hn - hs ) / ( 2.0 * PI / full.y );
  return length( vec2( gx, gy ) ) * bumpK; }
float window( vec4 w, float x ) { float s = max( w.w, 1e-4 ); return smoothstep( w.y - s, w.y + s, x ) * ( 1.0 - smoothstep( w.z - s, w.z + s, x ) ); }
`;
const LAYER_MAIN = `
void main() {
  vec2 uv = mapUV(); vec3 P = sphereP( uv );
  vec4 a = texture( pA, local( vec2( 0.0 ) ) ), b = texture( pB, local( vec2( 0.0 ) ) ), c = texture( pC, local( vec2( 0.0 ) ) );
  vec4 d = texture( pD, local( vec2( 0.0 ) ) );
  if( uCloudIn > 0.5 ) a.rgb = cloudView( d.rgb );
  Mat m = Mat( a.rgb, a.a, b.r, b.g, c.rgb, b.b ); Cov k = Cov( 1.0, 1.0, 1.0, 1.0, 1.0 );
  layerMat( uv, P, a, b, c, m, k );
  if( uCloudIn > 1.5 ) m.col = cloudView( gCloud );
  // the mask: painted x automatic (height, slope, latitude of what's below), edges broken up by noise
  float mk = uOpacity;
  if( uIso < 0.5 ) {
    if( uHasMask > 0.5 ) { float t = texture( uMaskTex, uv ).r; mk *= uMaskInv > 0.5 ? 1.0 - t : t; }
    float en = uMN.x > 0.0 ? fbm( P * uMN.y + vec3( 3.1, 7.7, 1.3 ), 5, 2.0, 0.5 ) * uMN.x : 0.0;
    if( uMH.x > 0.5 ) mk *= window( uMH, a.a + en * 0.25 );
    if( uMS.x > 0.5 ) mk *= window( uMS, slopeAt( uv ) + en * 0.5 );
    if( uML.x > 0.5 ) { float l = latOf( uv ) * 180.0 / PI; mk *= window( uML, ( uMN.z > 0.5 ? l : abs( l ) ) + en * 30.0 ); } }
  // drawn alone: each map at full strength where the layer covers at all (its coverage goes to C.a), so mixing the
  // result over what's below by coverage x opacity x masks later gives what one pass would
  float kmax = 0.0;
  if( uChan.x > 0.5 ) kmax = max( kmax, k.col ); if( uChan.y > 0.5 ) kmax = max( kmax, k.h ); if( uChan.z > 0.5 ) kmax = max( kmax, k.rm );
  if( uChan.w > 0.5 ) kmax = max( kmax, k.em ); if( uChanCl > 0.5 ) kmax = max( kmax, k.cl );
  if( uIso > 0.5 ) mk = 1.0 / max( kmax, 1e-4 );
  vec3 col = a.rgb; float h = a.a; vec3 em = c.rgb; float ro = b.r, me = b.g, rg = b.a; vec3 cd = d.rgb;
  if( uChan.x > 0.5 ) { float t = k.col * mk; col = mix( a.rgb, blendC( uBlend, a.rgb, clamp( m.col, 0.0, 1.0 ) ), t ); }
  if( uChan.y > 0.5 ) { float t = k.h * mk;
    if( uHBlend == 1 ) h = a.a + m.h * t; else if( uHBlend == 2 ) h = a.a - m.h * t;
    else if( uHBlend == 3 ) h = mix( a.a, a.a * m.h, t ); else if( uHBlend == 4 ) h = mix( a.a, max( a.a, m.h ), t );
    else if( uHBlend == 5 ) h = mix( a.a, min( a.a, m.h ), t ); else h = mix( a.a, m.h, t ); }
  if( uChan.z > 0.5 ) { float t = k.rm * mk; ro = mix( b.r, m.rough, t ); me = mix( b.g, m.metal, t ); }
  if( uChan.w > 0.5 ) { float t = k.em * mk; em = mix( c.rgb, uBlend == 0 ? m.em : blendC( uBlend, c.rgb, clamp( m.em, 0.0, 1.0 ) ), t ); }
  if( uCloudIn > 0.5 && uIso < 0.5 && uChan.x > 0.5 ) cd = cloudStore( clamp( col, 0.0, 1.0 ) );   // how bright it is: how much cloud
  if( uChanCl > 0.5 ) { float t = k.cl * mk; cd = mix( cd, gCloud.x < 0.0 ? vec3( m.cl ) : gCloud, t ); }
  float rgn = uRegion < -1.5 ? gRegion : uRegion;
  if( abs( rgn - 4.0 ) < 0.5 && ( abs( rg - 2.0 ) < 0.5 || abs( rg - 3.0 ) < 0.5 || abs( rg - 6.0 ) < 0.5 ) ) rgn = 6.0;   // ice over water is still sea to Provinces
  if( rgn >= 0.0 && ( uIso > 0.5 ? kmax : max( max( k.col, k.h ), max( k.rm, k.em ) ) * mk ) > 0.5 ) rg = rgn;
  float al = uIso > 0.5 ? kmax : gAlpha < 0.0 ? c.a : mix( c.a, gAlpha, clamp( mk, 0.0, 1.0 ) );
  oA = vec4( clamp( col, 0.0, 1.0 ), h ); oB = vec4( clamp( ro, 0.0, 1.0 ), clamp( me, 0.0, 1.0 ), clamp( max3( cd ), 0.0, 1.0 ), rg ); oD = vec4( clamp( cd, 0.0, 1.0 ), 1.0 ); oC = vec4( max( em, 0.0 ), al );
}`;

const LAYER_CODE = {
  fill: `
uniform vec3 uCol, uEm; uniform float uH, uRough, uMetal, uCl;
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  m = Mat( uCol, uH, uRough, uMetal, uEm, uCl ); }`,
  noise: `
uniform int uKind, uOct; uniform float uScale, uLac, uGain, uWarp, uContrast, uBias, uInvert, uAlphaV, uStretch;
uniform vec3 uSeedOff, uEm; uniform float uHLo, uHHi, uRLo, uRHi, uMetal, uEmV, uBands, uTurb;
float noiseValue( vec3 P ) {
  vec3 p = P * vec3( 1.0, uStretch, 1.0 ) * uScale + uSeedOff;
  if( uWarp > 0.0 ) p += uWarp * vec3( fbm( p * 0.5 + vec3( 5.2, 1.3, 7.1 ), 4, 2.0, 0.5 ), fbm( p * 0.5 + vec3( 1.7, 9.2, 3.4 ), 4, 2.0, 0.5 ), fbm( p * 0.5 + vec3( 8.3, 2.8, 6.6 ), 4, 2.0, 0.5 ) );
  float v;
  if( uKind == 1 ) v = ridged( p, uOct, uLac, uGain );
  else if( uKind == 2 ) v = billow( p, uOct, uLac, uGain ) * 1.6;
  else if( uKind == 3 ) { vec2 w = worley( p ); v = clamp( w.x, 0.0, 1.0 ); }
  else if( uKind == 4 ) { vec2 w = worley( p ); v = clamp( ( w.y - w.x ) * 1.5, 0.0, 1.0 ); }
  else if( uKind == 5 ) v = craterField( p );
  else if( uKind == 6 ) { float t = P.y * uBands + fbm( p, uOct, uLac, uGain ) * uTurb; v = 0.5 + 0.5 * sin( t * PI ) * 0.7 + 0.3 * fbm( vec3( 0.0, P.y * uBands * 3.1, 0.0 ) + p * 0.15, 3, 2.0, 0.5 ); }
  else v = 0.5 + 0.5 * fbm( p, uOct, uLac, uGain );
  if( uInvert > 0.5 ) v = 1.0 - v;                  // invert first, then contrast and bias (as levels on the inverted value)
  return clamp( ( v - 0.5 ) * uContrast + 0.5 + uBias, 0.0, 1.0 ); }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  float v = noiseValue( P );
  m = Mat( gradient( v ), mix( uHLo, uHHi, v ), mix( uRLo, uRHi, v ), uMetal, uEm * ( uEmV > 0.5 ? v : 1.0 ), v );
  if( uAlphaV > 0.5 ) k = Cov( v, v, v, v, v ); }`,
  image: `
uniform sampler2D uImg; uniform int uMap; uniform vec2 uTile, uOffs; uniform float uTri, uHFromL, uHLo, uHHi, uRough, uMetal, uCl, uClFromL, uEmFromImg, uSeam; uniform vec3 uEm;
vec4 imgAt( vec2 uv, vec3 P ) {
  if( uMap == 0 ) {
    vec2 t = uv * uTile + uOffs;
    if( uSeam <= 0.0 ) return texture( uImg, t );
    // an image whose left and right edges differ: use its first 1 - uSeam of width and fade the strip past that
    // into the start, so the wrap meets itself (gradients from t, which has no jump, so no mip line at the wrap)
    float x = fract( t.x ) * ( 1.0 - uSeam );
    vec2 gx = dFdx( t ) * vec2( 1.0 - uSeam, 1.0 ), gy = dFdy( t ) * vec2( 1.0 - uSeam, 1.0 );
    vec4 s0 = textureGrad( uImg, vec2( x, t.y ), gx, gy );
    if( x >= uSeam ) return s0;
    vec4 s1 = textureGrad( uImg, vec2( x + 1.0 - uSeam, t.y ), gx, gy );
    return mix( s1, s0, smoothstep( 0.0, 1.0, x / uSeam ) ); }
  vec3 w = pow( abs( P ), vec3( uTri ) ); w /= w.x + w.y + w.z;   // tiled from three sides: no pinching at the poles
  vec3 q = P * uTile.x;
  return texture( uImg, q.zy + uOffs ) * w.x + texture( uImg, q.xz + uOffs ) * w.y + texture( uImg, q.xy + uOffs ) * w.z; }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  vec4 s = imgAt( uv, P );
  float l = luma( s.rgb );
  m = Mat( s.rgb, uHFromL > 0.5 ? mix( uHLo, uHHi, l ) : uHLo, uRough, uMetal, uEmFromImg > 0.5 ? s.rgb * uEm : uEm, uCl );
  if( uClFromL > 0.5 ) { gCloud = cloudStore( s.rgb ) * uCl; m.cl = max3( gCloud ); }
  k = Cov( s.a, s.a, s.a, s.a, s.a ); }`,
  paint: `
uniform sampler2D uPA, uPB, uPC, uPD;   // colour+cov, height delta/rough/metal/cov, emissive+cov, clouds/cov
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  vec4 pa = texture( uPA, uv ), pb = texture( uPB, uv ), pc = texture( uPC, uv ), pd = texture( uPD, uv );
  m = Mat( pa.rgb, pb.r, pb.g, pb.b, pc.rgb, pd.r );
  k = Cov( pa.a, 1.0, pb.a, pc.a, pd.g ); }`,
  adjust: `
uniform int uAdj, uTarget; uniform vec4 uA0, uA1;   // per kind
float levels( float x ) { x = clamp( ( x - uA0.x ) / max( uA0.y - uA0.x, 1e-4 ), 0.0, 1.0 ); x = pow( x, 1.0 / max( uA0.z, 1e-3 ) ); return mix( uA1.x, uA1.y, x ); }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  vec3 col = a.rgb; float h = a.a;
  if( uTarget == 1 ) {          // height
    if( uAdj == 2 ) h = levels( h );
    else if( uAdj == 4 ) h = step( uA0.x, h ) * uA0.y + ( 1.0 - step( uA0.x, h ) ) * uA0.z;
    else if( uAdj == 5 ) h = uA0.x + uA0.y - h;
    else if( uAdj == 6 ) { float s = max( uA0.x, 1.0 ); float t = h * s; float f = fract( t ); h = ( floor( t ) + smoothstep( 0.5 - uA0.y * 0.5, 0.5 + uA0.y * 0.5, f ) ) / s; }
    else if( uAdj == 1 ) h = ( h - 0.5 ) * uA0.y + 0.5 + uA0.x;
    m.h = h; return; }
  if( uAdj == 0 ) { vec3 hsv = rgb2hsv( col ); hsv.x = fract( hsv.x + uA0.x / 360.0 ); hsv.y = clamp( hsv.y * uA0.y, 0.0, 1.0 ); col = hsv2rgb( hsv );
                    col = uA0.z >= 0.0 ? mix( col, vec3( 1.0 ), uA0.z ) : col * ( 1.0 + uA0.z ); }
  else if( uAdj == 1 ) col = ( col - 0.5 ) * uA0.y + 0.5 + uA0.x;
  else if( uAdj == 2 ) col = vec3( levels( col.r ), levels( col.g ), levels( col.b ) );
  else if( uAdj == 3 ) { float s = uA1.z > 0.5 ? clamp( ( h - uA1.x ) / max( uA1.y - uA1.x, 1e-4 ), 0.0, 1.0 ) : luma( col ); col = gradient( s ); }
  else if( uAdj == 4 ) col = vec3( step( uA0.x, luma( col ) ) );
  else if( uAdj == 5 ) col = 1.0 - col;
  else if( uAdj == 6 ) { float s = max( uA0.x, 2.0 ); col = floor( col * s ) / ( s - 1.0 ); }
  m.col = clamp( col, 0.0, 1.0 ); }`,
  filter: `
uniform sampler2D uFA, uFB, uFC, uFD;   // what's below, blurred
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  vec4 fa = texture( uFA, local( vec2( 0.0 ) ) ), fb = texture( uFB, local( vec2( 0.0 ) ) ), fc = texture( uFC, local( vec2( 0.0 ) ) );
  m = Mat( fa.rgb, fa.a, fb.r, fb.g, fc.rgb, fb.b ); gAlpha = fc.a; gCloud = texture( uFD, local( vec2( 0.0 ) ) ).rgb; }`,
  // a parent's result (drawn alone, then its children) over what's below; coverage in C.a
  group: `
uniform sampler2D uGrA, uGrB, uGrC, uGrD;
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  vec4 ga = texture( uGrA, local( vec2( 0.0 ) ) ), gb = texture( uGrB, local( vec2( 0.0 ) ) ), gc = texture( uGrC, local( vec2( 0.0 ) ) );
  m = Mat( ga.rgb, ga.a, gb.r, gb.g, gc.rgb, gb.b ); float t = clamp( gc.a, 0.0, 1.0 ); k = Cov( t, t, t, t, t );
  gCloud = texture( uGrD, local( vec2( 0.0 ) ) ).rgb; gRegion = floor( gb.a + 0.5 ); }`,
};

// Separable gaussian over all three targets; along the row the radius grows towards the poles (same arc).
const BLUR_FS = HEAD + `
uniform sampler2D sA, sB, sC, sD; uniform vec2 dir; uniform float radDeg;
uniform int prem;   // weighted by the coverage in C.a: 0 in plain, out premultiplied; 1 in premultiplied, out plain
layout( location = 0 ) out vec4 oA; layout( location = 1 ) out vec4 oB; layout( location = 2 ) out vec4 oC; layout( location = 3 ) out vec4 oD;
void main() {
  vec2 uv = mapUV();
  float r = dir.x > 0.5 ? radDeg / 360.0 * full.x / max( cos( latOf( uv ) ), 0.05 ) : radDeg / 180.0 * full.y;
  r = min( r, dir.x > 0.5 ? full.x * 0.25 : full.y * 0.05 );
  float sigma = max( r * 0.5, 0.3 ), st = max( r / 24.0, 1.0 );
  vec4 a = vec4( 0.0 ), b = vec4( 0.0 ), c = vec4( 0.0 ); vec3 cd = vec3( 0.0 ); float wsum = 0.0;
  for( int i = -24; i <= 24; ++i ) {
    float d = float( i ) * st; if( abs( d ) > r * 1.5 + 0.5 ) continue;
    float w = exp( -0.5 * d * d / ( sigma * sigma ) );
    vec2 t = local( dir * d );
    vec4 sa = texture( sA, t ), sb = texture( sB, t ), sc = texture( sC, t );
    float al = prem == 0 ? sc.a : 1.0;
    a += sa * al * w; b += vec4( sb.rgb * al, 0.0 ) * w; c += vec4( sc.rgb * al, sc.a ) * w; cd += texture( sD, t ).rgb * al * w; wsum += w; }
  vec4 b0 = texture( sB, local( vec2( 0.0 ) ) );
  a /= wsum; b /= wsum; c /= wsum; cd /= wsum;
  if( prem == 1 ) { float q = c.a > 1e-4 ? 1.0 / c.a : 0.0; a *= q; b.rgb *= q; c.rgb *= q; cd *= q; }
  oA = a; oB = vec4( b.rgb, b0.a ); oC = c; oD = vec4( cd, 1.0 );
}`;

// The exported maps from the accumulation.
const FINISH_FS = HEAD + `
uniform sampler2D sA, sB, sC, sD; uniform float bumpK, aoK, normalGL; uniform int part;
layout( location = 0 ) out vec4 o0; layout( location = 1 ) out vec4 o1; layout( location = 2 ) out vec4 o2;
vec3 s2l( vec3 c ) { return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( 0.04045, c ) ); }   // the target encodes it back
float hAt( vec2 d ) { return texture( sA, local( d ) ).a; }
void main() {
  vec2 uv = mapUV(); float lat = latOf( uv ), ce = max( cos( lat ), 0.02 );
  vec4 a = texture( sA, local( vec2( 0.0 ) ) ), b = texture( sB, local( vec2( 0.0 ) ) ), c = texture( sC, local( vec2( 0.0 ) ) );
  if( part == 1 ) { o0 = vec4( s2l( clamp( c.rgb, 0.0, 1.0 ) ), 1.0 ); o1 = vec4( clamp( texture( sD, local( vec2( 0.0 ) ) ).rgb, 0.0, 1.0 ), 1.0 ); o2 = vec4( 0.0 ); return; }
  float arcE = 2.0 * PI * ce / full.x, arcN = PI / full.y;
  float gE = ( hAt( vec2( 1.0, 0.0 ) ) - hAt( vec2( -1.0, 0.0 ) ) ) / ( 2.0 * arcE );
  float gN = ( hAt( vec2( 0.0, -1.0 ) ) - hAt( vec2( 0.0, 1.0 ) ) ) / ( 2.0 * arcN );   // row - 1 is north
  // tangent space: x east (+U); y south (+V, DirectX) or north (OpenGL)
  vec3 n = normalize( vec3( -gE * bumpK, ( normalGL > 0.5 ? -gN : gN ) * bumpK, 1.0 ) );
  // cavity: lower than its surroundings (about a degree around) -> darker
  float avg = 0.0, rr = max( 1.0, full.y / 180.0 );
  for( int i = 0; i < 8; ++i ) { float t = float( i ) * PI * 0.25; avg += hAt( vec2( cos( t ) / ce, sin( t ) ) * rr * 2.0 ); }
  avg /= 8.0;
  float ao = clamp( 1.0 - max( avg - a.a, 0.0 ) * bumpK * 6.0 * aoK, 0.0, 1.0 );
  o0 = vec4( s2l( clamp( a.rgb, 0.0, 1.0 ) ), 1.0 );
  o1 = vec4( n * 0.5 + 0.5, 1.0 );
  o2 = vec4( ao, b.r, b.g, 1.0 );
}`;

const CLEAR_FS = HEAD + `
uniform vec4 cA, cB, cC;
layout( location = 0 ) out vec4 oA; layout( location = 1 ) out vec4 oB; layout( location = 2 ) out vec4 oC; layout( location = 3 ) out vec4 oD;
void main() { oA = cA; oB = cB; oC = cC; oD = vec4( 0.0, 0.0, 0.0, 1.0 ); }`;

const COPY_FS = HEAD + `
uniform sampler2D sA, sB, sC, sD;
layout( location = 0 ) out vec4 oA; layout( location = 1 ) out vec4 oB; layout( location = 2 ) out vec4 oC; layout( location = 3 ) out vec4 oD;
void main() { vec2 t = local( vec2( 0.0 ) ); oA = texture( sA, t ); oB = texture( sB, t ); oC = texture( sC, t ); oD = texture( sD, t ); }`;

// The region map (provinces), at any size: what the accumulation says, nearest.
const REGION_FS = HEAD + `
uniform sampler2D sB; out vec4 o;
void main() { o = vec4( texture( sB, mapUV() ).a / 255.0, 0.0, 0.0, 1.0 ); }`;

// Brushes: dabs along a stroke, round on the sphere. Writes one paint texture (or a mask) from its old content.
const BRUSH_FS = `   // after HEAD + NOISE (the brush texture)
uniform sampler2D old; uniform vec4 dabs[48]; uniform int nd; uniform float rad, hard, flow, texAmt, texScale;
uniform int kind, mode;      // kind: 0 rgb+cov, 1 height/rough/metal/cov, 2 clouds/cov, 3 mask   mode: 0 paint, 1 erase, 2 raise, 3 lower, 4 smudge
uniform vec3 prevP;          // smudge: where the dab came from
vec2 uvOf( vec3 p ) { float lon = atan( p.z, p.x ); return vec2( fract( lon / ( 2.0 * PI ) ), 0.5 - asin( clamp( p.y, -1.0, 1.0 ) ) / PI ); }
uniform vec4 val; uniform vec4 chan;   // chan: (height, rough+metal) for kind 1
out vec4 o;
void main() {
  vec2 uv = mapUV(); vec3 P = sphereP( uv );
  vec4 od = texture( old, local( vec2( 0.0 ) ) );
  float al = 0.0;
  for( int i = 0; i < 48; ++i ) { if( i >= nd ) break;
    float ang = acos( clamp( dot( P, dabs[i].xyz ), -1.0, 1.0 ) ), d = ang / rad;
    if( d >= 1.0 ) continue;
    float f = 1.0 - smoothstep( hard * 0.999, 1.0, d );
    al = 1.0 - ( 1.0 - al ) * ( 1.0 - f * flow * dabs[i].w ); }
  if( texAmt > 0.0 ) al *= clamp( mix( 1.0, 0.5 + 0.9 * fbm( P * texScale, 5, 2.0, 0.55 ), texAmt ), 0.0, 1.0 );
  vec4 r = od;
  if( mode == 4 ) {           // drag what's under the brush along: read from where the point was a dab ago
    vec3 cur = dabs[0].xyz, ax = cross( cur, prevP ); float sn = length( ax ), cs = dot( cur, prevP );
    vec3 Q = P;
    if( sn > 1e-6 ) { ax /= sn; Q = P * cs + cross( ax, P ) * sn + ax * dot( ax, P ) * ( 1.0 - cs ); }
    o = mix( od, texture( old, uvOf( Q ) ), al ); return; }
  if( kind == 3 ) { r.r = mode == 1 ? mix( od.r, 0.0, al ) : mix( od.r, 1.0, al ); r.a = 1.0; }
  else if( kind == 1 ) {
    if( mode == 1 ) { r.r = od.r * ( 1.0 - al ); r.a = od.a * ( 1.0 - al ); }
    else {
      if( chan.x > 0.5 ) r.r = od.r + ( mode == 3 ? -val.r : val.r ) * al * ( mode >= 2 ? 1.0 : 0.0 ) + ( mode == 0 ? ( val.r - od.r ) * al : 0.0 );
      if( chan.y > 0.5 && mode == 0 ) { float na = al + od.a * ( 1.0 - al ); r.gb = ( val.gb * al + od.gb * od.a * ( 1.0 - al ) ) / max( na, 1e-4 ); r.a = na; } } }
  else if( kind == 2 ) {
    if( mode == 1 ) r.g = od.g * ( 1.0 - al );
    else { float na = al + od.g * ( 1.0 - al ); r.r = ( val.r * al + od.r * od.g * ( 1.0 - al ) ) / max( na, 1e-4 ); r.g = na; } }
  else {
    if( mode == 1 ) r.a = od.a * ( 1.0 - al );
    else { float na = al + od.a * ( 1.0 - al ); r.rgb = ( val.rgb * al + od.rgb * od.a * ( 1.0 - al ) ) / max( na, 1e-4 ); r.a = na; } }
  o = r;
}`;

const COPY1_FS = HEAD + 'uniform sampler2D s; out vec4 o; void main(){ o = texture( s, mapUV() ); }';
const BLIT_FS = `#version 300 es
precision highp float; uniform sampler2D s; uniform int dy; uniform vec2 full, off, tgt; out vec4 o;
void main() { ivec2 p = ivec2( gl_FragCoord.xy ); o = texelFetch( s, ivec2( p.x, p.y + dy ), 0 ); }`;
const SRGB_MAP = {base: true, emissive: true};   // stored sRGB: the GPU decodes on sampling (as the engine does)

const VS = `#version 300 es
in vec2 a; void main() { gl_Position = vec4( a, 0.0, 1.0 ); }`;

// ---------- the document's numbers -> uniforms ----------
const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'softlight', 'hardlight', 'dodge', 'burn', 'darken', 'lighten', 'difference',
  'exclusion', 'add', 'subtract', 'hue', 'saturation', 'color', 'luminosity', 'linearlight'];
const HBLENDS = ['normal', 'add', 'subtract', 'multiply', 'max', 'min'];
const NOISE_KINDS = ['fbm', 'ridged', 'billow', 'cells', 'cellEdges', 'craters', 'bands'];
const ADJ_KINDS = ['hsl', 'brightnessContrast', 'levels', 'gradientMap', 'threshold', 'invert', 'terrace'];
const REGIONS = {land: 0, mountain: 1, water: 2, deep: 3, ice: 4, lava: 5};
const hex3 = (h) => { const s = String(h || '#808080').replace('#', ''); return [0, 2, 4].map(i => parseInt(s.substr(i, 2), 16) / 255 || 0); };
// The layers as a tree: [{L, kids: [...]}], bottom to top, from layer.parent (a parent's id; a missing parent or a
// loop makes a layer top-level). flattenTree gives the order compose expects: each layer right above its children.
function layerTree(layers) {
  const byId = new Map();
  for (const L of layers) if (L && L.id != null && !byId.has(L.id)) byId.set(L.id, {L, kids: []});
  const roots = [];
  for (const n of byId.values()) {
    let p = n.L.parent != null ? byId.get(n.L.parent) : null;
    for (let q = p, steps = 0; q; q = q.L.parent != null ? byId.get(q.L.parent) : null) if (q === n || ++steps > byId.size) { p = null; break; }
    (p ? p.kids : roots).push(n);
  }
  return roots;
}
// a layer that draws clouds and nothing else: its children work on the clouds
const onlyClouds = L => { const c = L.channels || {}; return !!c.clouds && !c.color && !c.height && !c.rough && !c.emissive; };
function flattenTree(nodes, out = []) { for (const n of nodes) { flattenTree(n.kids, out); out.push(n.L); } return out; }
function seedOf(s) { let x = (Math.floor(+s) || 0) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0; return (x ^ (x >>> 16)) >>> 0; }

class Composer {
  constructor(gl) {
    this.gl = gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This GPU can\'t render to float textures (EXT_color_buffer_float)');
    gl.getExtension('OES_texture_float_linear');
    // textures made or changed between a layer's samplers and its draw (a generator's tables, made on first use) go
    // through a unit no sampler uses: binding them on the active unit would swap out an input the layer just bound
    this.scratchUnit = Math.min(gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS), 32) - 1;
    this.progs = {};
    this.vbuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.zero = this.tex(1, 1, 'rgba8', new Uint8Array([0, 0, 0, 0]));
    this.white = this.tex(1, 1, 'rgba8', new Uint8Array([255, 255, 255, 255]));
    this.fbo = gl.createFramebuffer();
    this.res = new Map();   // layer id -> {pa, pb, pc, pd, mask, img} textures
    this.sets = null; this.W = 0; this.H = 0;
    this.finals = null;
    this.check = null;      // {k, set}: the accumulation below layer k, kept for fast repaints
  }

  // ---------- GL plumbing ----------
  tex(w, h, fmt, data, opt = {}) {
    const gl = this.gl, t = gl.createTexture();
    this.scratch(); gl.bindTexture(gl.TEXTURE_2D, t);
    const F = {rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE], srgb8: [gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE], rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT], rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT]}[fmt];
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, F[0], w, h, 0, F[1], F[2], data || null);
    const lin = opt.nearest ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opt.mips ? gl.LINEAR_MIPMAP_LINEAR : lin);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, lin);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, opt.clampS ? gl.CLAMP_TO_EDGE : gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    t.w = w; t.h = h; t.fmt = fmt;
    return t;
  }
  scratch() { this.gl.activeTexture(this.gl.TEXTURE0 + this.scratchUnit); }
  free(t) { if (t && t !== this.zero && t !== this.white) this.gl.deleteTexture(t); }
  prog(key, fs) {
    if (this.progs[key]) return this.progs[key];
    const gl = this.gl;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(key + ': ' + gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(key + ': ' + gl.getProgramInfoLog(p));
    p.loc = {}; p.unit = 0;
    this.progs[key] = p;
    return p;
  }
  use(p) { this.gl.useProgram(p); p.unit = 0; this.cur = p; }
  L(n) { const p = this.cur; return n in p.loc ? p.loc[n] : (p.loc[n] = this.gl.getUniformLocation(p, n)); }
  u1f(n, v) { this.gl.uniform1f(this.L(n), +v || 0); }
  u1i(n, v) { this.gl.uniform1i(this.L(n), v | 0); }
  u2f(n, a, b) { this.gl.uniform2f(this.L(n), a, b); }
  u3f(n, v) { this.gl.uniform3f(this.L(n), v[0], v[1], v[2]); }
  u4f(n, v) { this.gl.uniform4f(this.L(n), v[0], v[1], v[2], v[3]); }
  sampler(n, t) { const gl = this.gl, u = this.cur.unit++; gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t || this.zero); gl.uniform1i(this.L(n), u); }
  // draw into textures (MRT) over rows [y0, y1) of a target of size w x h; the map is fullW x fullH from offY
  draw(targets, w, h, geo, y0 = 0, y1 = h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    for (let i = 0; i < 4; i++) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, targets[i] || null, 0);
    gl.drawBuffers(targets.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    gl.viewport(0, 0, w, h);
    if (y0 > 0 || y1 < h) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, w, y1 - y0); }
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    this.u2f('full', geo.fullW, geo.fullH); this.u2f('off', 0, geo.offY); this.u2f('tgt', w, h);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbuf); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.SCISSOR_TEST);
    for (let i = 0; i < 4; i++) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  newSet(w, h) { return [0, 1, 2, 3].map(() => this.tex(w, h, 'rgba16f')); }
  freeSet(s) { if (s) s.forEach(t => this.free(t)); }

  // ---------- per-layer GPU resources ----------
  r(layer) { let r = this.res.get(layer.id); if (!r) this.res.set(layer.id, r = {}); return r; }
  // a paint texture of the layer (allocated on first use): pa colour, pb height/rough/metal, pc emissive, pd clouds; mask
  paintTex(layer, key, create) {
    const r = this.r(layer);
    if (!r[key] && create) r[key] = this.tex(this.pw, this.ph, key === 'pb' ? 'rgba16f' : 'rgba8', null);
    return r[key] || null;
  }
  dropLayer(id) { const r = this.res.get(id); if (r) { Object.values(r).forEach(t => this.free(t)); this.res.delete(id); } }
  setImage(layer, source) {   // an ImageBitmap / canvas / image
    const gl = this.gl, r = this.r(layer);
    this.free(r.img);
    const t = gl.createTexture();
    this.scratch(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    t.w = source.width; t.h = source.height; t.fmt = 'rgba8';
    r.img = t;
  }

  // ---------- composing ----------
  // the size painting happens at (paint layers, masks): W x W/2. Changing it resamples what's painted.
  setPaintSize(w) {
    const h = w / 2;
    if (this.pw === w) return;
    const old = this.pw;
    this.pw = w; this.ph = h;
    if (!old) return;
    for (const r of this.res.values()) for (const k of ['pa', 'pb', 'pc', 'pd', 'mask']) {
      if (!r[k]) continue;
      const t = this.tex(w, h, r[k].fmt, null);
      this.use(this.prog('copy1', COPY1_FS)); this.sampler('s', r[k]); this.draw([t], w, h, {fullW: w, fullH: h, offY: 0});
      this.free(r[k]); r[k] = t;
    }
  }
  // the preview's size (the composite the 3D view and flat views show)
  setDocSize(w, h) {
    if (this.docW === w && this.docH === h) return;
    this.docW = w; this.docH = h;
    this.freeSet(this.sets && this.sets[0]); this.freeSet(this.sets && this.sets[1]); this.freeSet(this.tmp);
    this.freePool(this.gpool); this.gpool = null;
    if (this.check) this.freeSet(this.check.set);
    this.sets = null; this.check = null;
    if (this.finals) Object.values(this.finals).forEach(t => this.free(t));
    this.finals = null;
  }
  ensurePreview() {
    const w = this.docW, h = this.docH;
    if (!this.sets) { this.sets = [this.newSet(w, h), this.newSet(w, h)]; this.tmp = this.newSet(w, h); }
    if (!this.finals) {
      this.finals = {};
      for (const k of ['base', 'normal', 'orm', 'emissive', 'clouds']) this.finals[k] = this.tex(w, h, SRGB_MAP[k] ? 'srgb8' : 'rgba8', null, {mips: true});
    }
  }

  // The document into the preview targets (document size) and finals. `from`: the lowest layer that changed.
  compose(doc, from = 0, opt = {}) {
    this.frame = (this.frame | 0) + 1;   // generators cache per frame what a painted guide changes
    this.ensurePreview();
    const w = this.docW, h = this.docH, geo = {fullW: w, fullH: h, offY: 0};
    const layers = doc.layers, roots = layerTree(layers), flat = flattenTree(roots);
    // repaints start at the top-level layer (with its children) the change is in; only when the array is in tree order
    const inOrder = flat.length === layers.length && flat.every((l, i) => l === layers[i]);
    const starts = []; let n = 0;
    for (const r of roots) { starts.push(n); n += flattenTree([r]).length; }
    from = inOrder ? Math.max(0, Math.min(from | 0, layers.length)) : 0;
    let fromS = 0; for (const s of starts) if (s <= from) fromS = s;
    if (from >= layers.length) fromS = layers.length;
    if (this.check && this.check.k !== fromS) { this.freeSet(this.check.set); this.check = null; }
    let a = this.sets[0], b = this.sets[1];
    const skip = this.check ? fromS : 0;
    if (this.check) this.copySet(this.check.set, a, w, h, geo);
    else this.clear(a, w, h, geo, doc);
    this.gpool = this.gpool || this.newPool(w, h);
    for (let ri = 0; ri <= roots.length; ri++) {
      const s = ri < roots.length ? starts[ri] : layers.length;
      if (s < skip) continue;
      if (s === fromS && fromS > 0 && !this.check) {   // keep what's below the layer being worked on: repaints start there
        this.check = {k: fromS, set: this.newSet(w, h)};
        this.copySet(a, this.check.set, w, h, geo);
      }
      if (ri === roots.length) break;
      const r = this.runNodes(doc, [roots[ri]], a, b, w, h, geo, this.tmp, this.gpool);
      if (r !== a) { b = a; a = r; }
    }
    this.acc = a;
    const f = this.finals;
    this.finish(doc, this.acc, [f.base, f.normal, f.orm, f.emissive, f.clouds], w, h, geo, opt.normalGL);
    const gl = this.gl;
    this.scratch(); for (const t of Object.values(f)) { gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); }
  }
  clear(set, w, h, geo, doc) {
    this.use(this.prog('clear', CLEAR_FS));
    const b = doc.base || {};
    const col = hex3(b.color || '#7f7f7f');
    this.u4f('cA', [col[0], col[1], col[2], b.height ?? 0.5]);
    this.u4f('cB', [b.rough ?? 0.8, b.metal ?? 0, 0, REGIONS[b.region || 'land'] ?? 0]);
    this.u4f('cC', [0, 0, 0, 1]);
    this.draw(set, w, h, geo);
  }
  copySet(src, dst, w, h, geo) {
    this.use(this.prog('copy', COPY_FS));
    this.sampler('sA', src[0]); this.sampler('sB', src[1]); this.sampler('sC', src[2]); this.sampler('sD', src[3]);
    this.draw(dst, w, h, geo);
  }
  bumpK(doc) { return 0.05 * (doc.bump ?? 1); }
  // sets for parents' own results, two per level of nesting
  newPool(w, h) { return {w, h, levels: []}; }
  freePool(pool) { if (pool) for (const lv of pool.levels) { this.freeSet(lv[0]); this.freeSet(lv[1]); } }
  poolAt(pool, depth) { return pool.levels[depth] || (pool.levels[depth] = [this.newSet(pool.w, pool.h), this.newSet(pool.w, pool.h)]); }
  // Layers (tree nodes, bottom to top) over set a, ping-ponging with b; returns the set that holds the result.
  // cloud: they are children of a layer that draws only clouds, so what they do to the colour they do to the clouds.
  runNodes(doc, nodes, a, b, w, h, geo, tmp, pool, depth = 0, cloud = false) {
    for (const n of nodes) {
      if (!n.L.visible) continue;
      if (!n.kids.some(k => k.L.visible)) { this.layerPass(doc, n.L, a, b, w, h, geo, tmp, {cloud}); [a, b] = [b, a]; continue; }
      const [g0, g1] = this.poolAt(pool, depth);
      this.layerPass(doc, n.L, a, g0, w, h, geo, tmp, {iso: true, cloud});
      const r = this.runNodes(doc, n.kids, g0, g1, w, h, geo, tmp, pool, depth + 1, onlyClouds(n.L));
      this.layerPass(doc, n.L, a, b, w, h, geo, tmp, {group: r, cloud});
      [a, b] = [b, a];
    }
    return a;
  }
  layerPass(doc, L, src, dst, w, h, geo, tmp, opt = {}) {
    if (opt.group) return this.groupPass(doc, L, src, dst, w, h, geo, opt.group, opt.cloud);
    const type = L.type;
    if (type === 'filter') {   // blur what's below into tmp (two passes through dst), then mix by the mask
      const p = this.prog('blur', BLUR_FS);
      this.use(p); this.sampler('sA', src[0]); this.sampler('sB', src[1]); this.sampler('sC', src[2]); this.sampler('sD', src[3]);
      this.u2f('dir', 1, 0); this.u1f('radDeg', L.params.radius ?? 1); this.u1i('prem', 0);
      this.draw(dst, w, h, geo);
      this.use(p); this.sampler('sA', dst[0]); this.sampler('sB', dst[1]); this.sampler('sC', dst[2]); this.sampler('sD', dst[3]);
      this.u2f('dir', 0, 1); this.u1f('radDeg', L.params.radius ?? 1); this.u1i('prem', 1);
      this.draw(tmp, w, h, geo);
    }
    const gen = window.GENERATORS && window.GENERATORS[type];   // generators/*.js
    const gst = gen && gen.prepare ? gen.prepare(this, doc, L) : null;
    const p = this.prog('layer:' + type, HEAD + NOISE + BLEND + LAYER_COMMON + (gen ? gen.glsl : LAYER_CODE[type]) + LAYER_MAIN);
    this.use(p);
    this.common(doc, L, src, opt.iso, opt.cloud);
    this.u1i('uBlend', Math.max(0, BLENDS.indexOf(L.blend || 'normal')));
    this.u1i('uHBlend', type === 'paint' ? 1 : Math.max(0, HBLENDS.indexOf(L.heightBlend || 'normal')));
    this.u1f('uRegion', L.region === 'auto' ? -2 : L.region && REGIONS[L.region] !== undefined ? REGIONS[L.region] : -1);
    const r = this.r(L);
    this.gradient(L.params.gradient);
    const P = L.params || {};
    if (type === 'fill' || type === 'image') {
      this.u3f('uCol', hex3(P.color)); this.u3f('uEm', hex3(P.emissive || '#000000').map(v => v * (P.emissiveStrength ?? 1)));
      this.u1f('uH', P.height ?? 0.5); this.u1f('uRough', P.rough ?? 0.8); this.u1f('uMetal', P.metal ?? 0); this.u1f('uCl', P.clouds ?? 1);
    }
    if (type === 'noise') {
      this.u1i('uKind', Math.max(0, NOISE_KINDS.indexOf(P.kind || 'fbm'))); this.u1i('uOct', P.octaves ?? 7);
      this.u1f('uScale', P.scale ?? 3); this.u1f('uLac', P.lacunarity ?? 2); this.u1f('uGain', P.gain ?? 0.5); this.u1f('uWarp', P.warp ?? 0);
      this.u1f('uContrast', P.contrast ?? 1); this.u1f('uBias', P.bias ?? 0); this.u1f('uInvert', P.invert ? 1 : 0); this.u1f('uAlphaV', P.alphaFromValue ? 1 : 0);
      this.u1f('uStretch', P.stretch ?? 1);
      const s = seedOf((P.seed ?? 1) + 77);
      this.u3f('uSeedOff', [(s & 1023) / 10.24, ((s >>> 10) & 1023) / 10.24, ((s >>> 20) & 1023) / 10.24]);
      this.u1f('uHLo', P.heightLow ?? 0); this.u1f('uHHi', P.heightHigh ?? 1); this.u1f('uRLo', P.roughLow ?? 0.8); this.u1f('uRHi', P.roughHigh ?? 0.8);
      this.u1f('uMetal', P.metal ?? 0); this.u3f('uEm', hex3(P.emissive || '#000000').map(v => v * (P.emissiveStrength ?? 1))); this.u1f('uEmV', P.emissiveByValue ? 1 : 0);
      this.u1f('uBands', P.bands ?? 10); this.u1f('uTurb', P.turbulence ?? 1);
      this.u1f('crDensity', P.density ?? 0.5); this.u1f('crDepth', P.depth ?? 0.5); this.u1f('crRim', P.rim ?? 0.3);
    }
    if (type === 'image') {
      this.sampler('uImg', r.img || this.white);
      this.u1i('uMap', P.mapping === 'triplanar' ? 1 : 0);
      this.u2f('uTile', P.tile ?? 1, P.mapping === 'triplanar' ? (P.tile ?? 1) : (P.tileY ?? P.tile ?? 1)); this.u2f('uOffs', P.offsetX ?? 0, P.offsetY ?? 0);
      this.u1f('uTri', P.sharpness ?? 4); this.u1f('uSeam', P.mapping === 'triplanar' ? 0 : (P.seam ?? 0)); this.u1f('uHFromL', P.heightFromImage ? 1 : 0);
      this.u1f('uHLo', P.heightFromImage ? (P.heightLow ?? 0) : (P.height ?? 0.5)); this.u1f('uHHi', P.heightHigh ?? 1);
      this.u1f('uClFromL', P.cloudsFromImage || opt.cloud ? 1 : 0); this.u1f('uEmFromImg', P.emissiveFromImage ? 1 : 0);
    }
    if (type === 'paint') {
      this.sampler('uPA', r.pa); this.sampler('uPB', r.pb); this.sampler('uPC', r.pc); this.sampler('uPD', r.pd);
    }
    if (type === 'adjust') {
      this.u1i('uAdj', Math.max(0, ADJ_KINDS.indexOf(P.kind || 'hsl'))); this.u1i('uTarget', P.target === 'height' ? 1 : 0);
      const k = P.kind || 'hsl';
      let a0 = [0, 1, 0, 0], a1 = [0, 1, 0, 0];
      if (k === 'hsl') a0 = [P.hue ?? 0, P.saturation ?? 1, P.lightness ?? 0, 0];
      if (k === 'brightnessContrast') a0 = [P.brightness ?? 0, P.contrast ?? 1, 0, 0];
      if (k === 'levels') { a0 = [P.inBlack ?? 0, P.inWhite ?? 1, P.gamma ?? 1, 0]; a1 = [P.outBlack ?? 0, P.outWhite ?? 1, 0, 0]; }
      if (k === 'gradientMap') a1 = [P.heightMin ?? 0, P.heightMax ?? 1, P.source === 'height' ? 1 : 0, 0];
      if (k === 'threshold') a0 = [P.level ?? 0.5, P.high ?? 1, P.low ?? 0, 0];
      if (k === 'invert') a0 = [P.low ?? 0, P.high ?? 1, 0, 0];
      if (k === 'terrace') a0 = [P.steps ?? 8, P.smooth ?? 0.4, 0, 0];
      this.u4f('uA0', a0); this.u4f('uA1', a1);
    }
    if (type === 'filter') { this.sampler('uFA', tmp[0]); this.sampler('uFB', tmp[1]); this.sampler('uFC', tmp[2]); this.sampler('uFD', tmp[3]); }
    if (gen) gen.bind(this, doc, L, gst);
    this.draw(dst, w, h, geo);
  }
  // what every layer pass binds: what's below, opacity, channels, masks
  common(doc, L, src, iso, cloud) {
    this.sampler('pA', src[0]); this.sampler('pB', src[1]); this.sampler('pC', src[2]); this.sampler('pD', src[3]);
    const ch = L.channels || {}, mk = L.mask || {}, r = this.r(L);
    this.u1f('uOpacity', L.opacity ?? 1); this.u1f('uIso', iso ? 1 : 0); this.u1f('uCloudIn', !cloud ? 0 : L.type === 'filter' ? 2 : 1);
    this.u4f('uChan', [ch.color ? 1 : 0, ch.height ? 1 : 0, ch.rough ? 1 : 0, ch.emissive ? 1 : 0]);
    // an adjustment changes colour or height only; in a cloud layer, Colour already is the clouds (paint has both)
    this.u1f('uChanCl', ch.clouds && L.type !== 'adjust' && !(cloud && ch.color && L.type !== 'paint') ? 1 : 0);
    this.sampler('uMaskTex', mk.paint && r.mask ? r.mask : this.white);
    this.u1f('uHasMask', mk.paint && r.mask ? 1 : 0); this.u1f('uMaskInv', mk.invert ? 1 : 0);
    const win = (m) => m && m.on ? [1, m.min ?? 0, m.max ?? 1, m.soft ?? 0.02] : [0, 0, 0, 0];
    this.u4f('uMH', win(mk.height)); this.u4f('uMS', win(mk.slope)); this.u4f('uML', win(mk.lat));
    this.u4f('uMN', [mk.edge ? (mk.edgeAmount ?? 0.3) : 0, mk.edgeScale ?? 6, mk.latSigned ? 1 : 0, 0]);
    this.gl.uniform1ui(this.L('seedU'), seedOf((L.params && L.params.seed) ?? 1));
    this.u1f('bumpK', this.bumpK(doc));
  }
  // a parent's result g (drawn alone, then its children) over src by the parent's opacity and masks; its blend modes
  // are already in g
  groupPass(doc, L, src, dst, w, h, geo, g, cloud) {
    this.use(this.prog('layer:group', HEAD + NOISE + BLEND + LAYER_COMMON + LAYER_CODE.group + LAYER_MAIN));
    this.common(doc, L, src, false, cloud);
    this.u1i('uBlend', 0); this.u1i('uHBlend', 0);
    this.u1f('uRegion', L.region ? -2 : -1);
    this.gradient(null);
    this.sampler('uGrA', g[0]); this.sampler('uGrB', g[1]); this.sampler('uGrC', g[2]); this.sampler('uGrD', g[3]);
    this.draw(dst, w, h, geo);
  }
  gradient(g, sfx = '') {   // into uGN, uGP, uGC (+ sfx: generators have more than one)
    const stops = (g && g.length ? g : [{p: 0, c: '#000000'}, {p: 1, c: '#ffffff'}]).slice(0, 8).sort((a, b) => a.p - b.p);
    this.u1i('uGN' + sfx, stops.length);
    const gl = this.gl, P = new Float32Array(8), C = new Float32Array(24);
    stops.forEach((s, i) => { P[i] = s.p; const c = hex3(s.c); C[i * 3] = c[0]; C[i * 3 + 1] = c[1]; C[i * 3 + 2] = c[2]; });
    gl.uniform1fv(this.L('uGP' + sfx + '[0]'), P); gl.uniform3fv(this.L('uGC' + sfx + '[0]'), C);
  }
  finish(doc, acc, outs, w, h, geo, normalGL) {
    this.use(this.prog('finish', FINISH_FS));
    this.sampler('sA', acc[0]); this.sampler('sB', acc[1]); this.sampler('sC', acc[2]); this.sampler('sD', acc[3]);
    this.u1f('bumpK', this.bumpK(doc)); this.u1f('aoK', doc.ao ?? 0.6); this.u1f('normalGL', normalGL ? 1 : 0);
    this.u1i('part', 0); this.draw(outs.slice(0, 3), w, h, geo);
    this.u1i('part', 1); this.draw(outs.slice(3, 5), w, h, geo);
  }

  // ---------- reading back ----------
  readRGBA(t, x, y, w, h) {
    const gl = this.gl, out = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }
  readFloat(t, x, y, w, h) {
    const gl = this.gl, out = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, out);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }
  // The exported maps at W x W/2, rendered in strips (only a strip and its margin are on the GPU at once).
  // onStrip(key, y0, rows, rgb): RGB bytes of rows [y0, y0 + rows), rows from the north edge.
  renderMaps(doc, W, opt, onStrip) {
    const H = W / 2, keys = ['base', 'normal', 'orm', 'emissive', 'clouds'];
    const whole = W <= 2048, margin = whole ? 0 : Math.max(16, Math.ceil(H / 180 * 6));
    const stripH = whole ? H : Math.max(64, Math.floor((1 << 22) / W / 8) * 8);
    const th = whole ? H : stripH + 2 * margin;
    const sets = [this.newSet(W, th), this.newSet(W, th)], tmp = this.newSet(W, th), pool = this.newPool(W, th);
    const fin = keys.map(k => this.tex(W, th, SRGB_MAP[k] ? 'srgb8' : 'rgba8', null));
    const stats = {emissiveMax: 0, cloudsMax: 0};
    this.frame = (this.frame | 0) + 1;
    try {
      for (let y0 = 0; y0 < H; y0 += stripH) {
        const rows = Math.min(stripH, H - y0), geo = {fullW: W, fullH: H, offY: y0 - margin};
        this.clear(sets[0], W, th, geo, doc);
        const res = this.runNodes(doc, layerTree(doc.layers), sets[0], sets[1], W, th, geo, tmp, pool);
        this.finish(doc, res, fin, W, th, geo, opt && opt.normalGL);
        keys.forEach((k, i) => {
          const px = this.readRGBA(fin[i], 0, margin, W, rows), rgb = new Uint8Array(W * rows * 3);
          let mx = 0;
          for (let j = 0, n = W * rows; j < n; j++) { const r = px[j * 4], g = px[j * 4 + 1], b = px[j * 4 + 2]; rgb[j * 3] = r; rgb[j * 3 + 1] = g; rgb[j * 3 + 2] = b; if (r > mx) mx = r; if (g > mx) mx = g; if (b > mx) mx = b; }
          if (k === 'emissive') stats.emissiveMax = Math.max(stats.emissiveMax, mx);
          if (k === 'clouds') stats.cloudsMax = Math.max(stats.cloudsMax, mx);
          onStrip(k, y0, rows, rgb);
        });
      }
    } finally { this.freeSet(sets[0]); this.freeSet(sets[1]); this.freeSet(tmp); this.freePool(pool); fin.forEach(t => this.free(t)); }
    return stats;
  }
  // One preview map scaled to w x h, RGBA bytes (thumbnails, the rim colour).
  thumb(key, w, h) {
    const t = this.tex(w, h, SRGB_MAP[key] ? 'srgb8' : 'rgba8', null);
    this.use(this.prog('copy1', COPY1_FS));
    this.sampler('s', this.finals[key]);
    this.draw([t], w, h, {fullW: w, fullH: h, offY: 0});
    const px = this.readRGBA(t, 0, 0, w, h); this.free(t);
    return px;
  }
  // seaIce: ice over water comes as 6 (Provinces); without it, as ice (4)
  regions(w, h, seaIce = false) {
    const t = this.tex(w, h, 'rgba8', null);
    this.use(this.prog('region', REGION_FS));
    const g = this.gl; this.sampler('sB', this.acc[1]);
    this.scratch(); g.bindTexture(g.TEXTURE_2D, this.acc[1]); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
    this.draw([t], w, h, {fullW: w, fullH: h, offY: 0});
    this.scratch(); g.bindTexture(g.TEXTURE_2D, this.acc[1]); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    const px = this.readRGBA(t, 0, 0, w, h); this.free(t);
    const cls = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) { const r = Math.min(6, px[i * 4]); cls[i] = r === 6 && !seaIce ? 4 : r; }
    return cls;
  }

  // ---------- painting ----------
  // A stroke on a layer's paint textures (or its mask). keys: the textures it writes ('pa', 'pb', 'pc', 'pd', 'mask').
  beginStroke(layer, keys) {
    const st = {layer, keys, y0: Infinity, y1: -Infinity, before: {}};
    for (const k of keys) {
      const t = k === 'mask' ? this.maskTex(layer, true) : this.paintTex(layer, k, true);
      st.before[k] = this.copyTex(t);
    }
    this.stroke = st;
    return st;
  }
  maskTex(layer, create) {
    const r = this.r(layer);
    if (!r.mask && create) r.mask = this.tex(this.pw, this.ph, 'rgba8', new Uint8Array(this.pw * this.ph * 4).fill(255));
    return r.mask || null;
  }
  // texel copies by drawing (copyTexSubImage can't read half-float targets everywhere)
  blit(src, dst, srcY, dstY, rows) {
    this.use(this.prog('blit', BLIT_FS));
    this.sampler('s', src); this.gl.uniform1i(this.L('dy'), srcY - dstY);
    this.draw([dst], dst.w, dst.h, {fullW: dst.w, fullH: dst.h, offY: 0}, dstY, dstY + rows);
  }
  copyTex(t, y0 = 0, rows = t.h) { const c = this.tex(t.w, rows, t.fmt, null); this.blit(t, c, y0, 0, rows); return c; }
  putRows(dst, src, y0) { this.blit(src, dst, 0, y0, src.h); }   // src (rows tall) into dst from row y0
  // dabs: [{p: [x,y,z] unit, s: strength 0..1}], brush: {size (degrees), hardness, flow, texture, textureScale, mode,
  // color, height, rough, metal, emissive, clouds, channels}
  dabs(dabs, brush) {
    const st = this.stroke; if (!st || !dabs.length) return;
    const W = this.pw, H = this.ph, rad = Math.max(0.0005, (brush.size ?? 2) * Math.PI / 180);
    // the rows the dabs reach (whole rows: round on the sphere, wraps at the seam)
    let y0 = H, y1 = 0;
    for (const d of dabs) {
      const lat = Math.asin(Math.max(-1, Math.min(1, d.p[1])));
      const a = Math.floor((0.5 - (lat + rad) / Math.PI) * H) - 2, b = Math.ceil((0.5 - (lat - rad) / Math.PI) * H) + 2;
      y0 = Math.min(y0, a); y1 = Math.max(y1, b);
    }
    y0 = Math.max(0, y0); y1 = Math.min(H, y1);
    if (y1 <= y0) return;
    st.y0 = Math.min(st.y0, y0); st.y1 = Math.max(st.y1, y1);
    const mode = {paint: 0, erase: 1, raise: 2, lower: 3, smudge: 4}[brush.mode] ?? 0;
    const per = mode === 4 ? 1 : 48;
    for (let i = 0; i < dabs.length; i += per) {
      const part = dabs.slice(i, i + per), D = new Float32Array(48 * 4);
      part.forEach((d, j) => { D.set([d.p[0], d.p[1], d.p[2], d.s ?? 1], j * 4); });
      for (const key of st.keys) {
        const t = key === 'mask' ? this.maskTex(st.layer, true) : this.paintTex(st.layer, key, true);
        const kind = key === 'mask' ? 3 : key === 'pb' ? 1 : key === 'pd' ? 2 : 0;
        let val = [0, 0, 0, 0], chan = [0, 0, 0, 0];
        if (key === 'pa') val = hex3(brush.color).concat(1);
        if (key === 'pc') val = hex3(brush.emissive || '#000000').map(v => v * (brush.emissiveStrength ?? 1)).concat(1);
        if (key === 'pd') val = [brush.clouds ?? 1, 0, 0, 0];
        if (key === 'pb') { val = [mode >= 2 ? (brush.heightAmount ?? 0.02) : (brush.height ?? 0), brush.rough ?? 0.8, brush.metal ?? 0, 0];
          chan = [brush.channels.height ? 1 : 0, brush.channels.rough ? 1 : 0, 0, 0]; }
        const scratch = this.scratchFor(t);
        this.use(this.prog('brush', HEAD + NOISE + BRUSH_FS));
        this.sampler('old', t);
        this.gl.uniform4fv(this.L('dabs[0]'), D); this.u1i('nd', part.length);
        this.u1f('rad', rad); this.u1f('hard', brush.hardness ?? 0.5); this.u1f('flow', brush.flow ?? 0.5);
        this.u1f('texAmt', brush.texture ?? 0); this.u1f('texScale', brush.textureScale ?? 40);
        this.gl.uniform1ui(this.L('seedU'), 12345);
        this.u1i('kind', kind); this.u1i('mode', mode === 4 ? 4 : key === 'mask' ? (brush.mode === 'erase' || brush.maskHide ? 1 : 0) : mode);
        this.u4f('val', val); this.u4f('chan', chan);
        this.u3f('prevP', part[0].q || part[0].p);
        this.draw([scratch], W, H, {fullW: W, fullH: H, offY: 0}, y0, y1);
        this.blit(scratch, t, y0, y0, y1 - y0);   // the changed rows back into the texture
      }
    }
  }
  scratchFor(t) {
    this.scratch = this.scratch || {};
    const k = t.fmt + t.w + 'x' + t.h;
    if (!this.scratch[k]) this.scratch[k] = this.tex(t.w, t.h, t.fmt, null);
    return this.scratch[k];
  }
  // The stroke's undo: the rows it changed, before and after. null when it changed nothing.
  endStroke() {
    const st = this.stroke; this.stroke = null;
    if (!st) return null;
    const entry = st.y1 > st.y0 ? {layer: st.layer.id, y0: st.y0, parts: []} : null;
    for (const k of st.keys) {
      const t = k === 'mask' ? this.maskTex(st.layer) : this.paintTex(st.layer, k);
      if (entry && t) entry.parts.push({key: k, before: this.copyTex(st.before[k], st.y0, st.y1 - st.y0), after: this.copyTex(t, st.y0, st.y1 - st.y0)});
      this.free(st.before[k]);
    }
    return entry;
  }
  applyPixels(layer, entry, which) {   // which: 'before' | 'after'
    for (const part of entry.parts) {
      const t = part.key === 'mask' ? this.maskTex(layer, true) : this.paintTex(layer, part.key, true);
      this.putRows(t, part[which], entry.y0);
    }
  }
  freePixels(entry) { if (entry) for (const p of entry.parts) { this.free(p.before); this.free(p.after); } }

  // ---------- the paint of a layer, in and out (for saving) ----------
  layerData(layer) {   // {key: {w, h, fmt, bytes}} of its textures
    const r = this.res.get(layer.id) || {}, out = {};
    for (const k of ['pa', 'pb', 'pc', 'pd', 'mask']) {
      const t = r[k]; if (!t) continue;
      if (t.fmt === 'rgba16f') {
        const f = this.readFloat(t, 0, 0, t.w, t.h), hb = new Uint16Array(f.length);
        for (let i = 0; i < f.length; i++) hb[i] = toHalf(f[i]);
        out[k] = {w: t.w, h: t.h, fmt: t.fmt, bytes: new Uint8Array(hb.buffer)};
      } else out[k] = {w: t.w, h: t.h, fmt: t.fmt, bytes: this.readRGBA(t, 0, 0, t.w, t.h)};
    }
    return out;
  }
  setLayerData(layer, key, d) {
    const r = this.r(layer);
    this.free(r[key]);
    let data = d.bytes;
    if (d.fmt === 'rgba16f') data = new Uint16Array(d.bytes.buffer, d.bytes.byteOffset, d.bytes.byteLength / 2);
    r[key] = this.tex(d.w, d.h, d.fmt, data);
    if (d.w !== this.pw || d.h !== this.ph) {   // painted at another size: scale to this document
      const t = this.tex(this.pw, this.ph, d.fmt, null);
      this.use(this.prog('copy1', COPY1_FS));
      this.sampler('s', r[key]); this.draw([t], this.pw, this.ph, {fullW: this.pw, fullH: this.ph, offY: 0});
      this.free(r[key]); r[key] = t;
    }
  }
}
function toHalf(v) {
  const f = new Float32Array(1), i = new Uint32Array(f.buffer);
  f[0] = v; const x = i[0];
  const s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7c00;
  return s | (e << 10) | (m >>> 13);
}

window.Composer = Composer;
window.ComposerConst = {BLENDS, HBLENDS, NOISE_KINDS, ADJ_KINDS, REGIONS, HEAD, NOISE, seedOf, hex3, layerTree, flattenTree, onlyClouds};
})();

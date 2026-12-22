// The icosahedral grid: the sphere as 10 n^2 + 2 cells of nearly equal size, for work that runs on cells rather
// than on map pixels (drainage and erosion). The 512 x 256 map squeezes its cells toward the poles (a polar pixel
// covers a hundredth of an equatorial one); here the largest cell is about twice the smallest, with no seam and
// no pole.
//
// The cells are the points of a geodesic grid: each of the icosahedron's 20 faces is cut into n^2 small
// triangles, and the lattice points are pushed out onto the sphere along their rays (the gnomonic projection). 12
// cells (the icosahedron's corners) have 5 neighbours, every other cell has 6. A cell's area is its Voronoi area.
//
// Because each lattice point lies on the ray through it, a point on the sphere is placed exactly: its face is the
// one whose centre is nearest, its ray meets the face's plane in a lattice triangle, and that triangle's corners and
// weights interpolate any field over the cells. The same arithmetic runs in GLSL (glsl()), so a field worked out on
// the cells can be drawn at any texture size without seams.
//
// Cell numbering (the same in JS and GLSL): the 12 corners, then the n - 1 points inside each of the 30 edges (from
// the edge's lower-numbered corner to its higher), then the (n - 1)(n - 2) / 2 points inside each of the 20 faces.
// Positions use the composer's axes: y is north, longitude runs from +x toward +z (sphereP in composer.js).
(function () {
'use strict';

// ---------- the icosahedron ----------
const V = [], F = [], EDGE = new Int32Array(144).fill(-1), EDGES = [];
(function () {
  const lat = Math.atan(0.5), at = (la, lo) => [Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo)];
  V.push([0, 1, 0]);
  for (let k = 0; k < 5; k++) V.push(at(lat, k * 2 * Math.PI / 5));
  for (let k = 0; k < 5; k++) V.push(at(-lat, (k + 0.5) * 2 * Math.PI / 5));
  V.push([0, -1, 0]);
  const u = k => 1 + (k % 5), l = k => 6 + (k % 5);
  for (let k = 0; k < 5; k++) F.push([0, u(k), u(k + 1)], [u(k), l(k), u(k + 1)], [u(k + 1), l(k), l(k + 1)], [11, l(k + 1), l(k)]);
  // every face counter-clockwise seen from outside
  for (const f of F) { const [a, b, c] = f.map(i => V[i]); if (dot(cross(sub(b, a), sub(c, a)), a) < 0) { const t = f[1]; f[1] = f[2]; f[2] = t; } }
  for (const f of F) for (let s = 0; s < 3; s++) {
    const p = Math.min(f[s], f[(s + 1) % 3]), q = Math.max(f[s], f[(s + 1) % 3]);
    if (EDGE[p * 12 + q] < 0) { EDGE[p * 12 + q] = EDGE[q * 12 + p] = EDGES.length; EDGES.push([p, q]); }
  }
})();
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; }
// per face: the centre's direction, the plane (unit normal, distance) and the dual basis that turns a point in the
// plane into its weights on b and c
const FACE = F.map(([ia, ib, ic]) => {
  const a = V[ia], b = V[ib], c = V[ic], e1 = sub(b, a), e2 = sub(c, a), N = cross(e1, e2), Nh = norm(N);
  const bu = cross(e2, N), bv = cross(N, e1), su = dot(e1, bu), sv = dot(e2, bv);
  return {cen: norm([a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]]), nrm: Nh, d: dot(Nh, a),
    bu: bu.map(x => x / su), bv: bv.map(x => x / sv), a};
});

// ---------- numbering ----------
// the cell at lattice point (i, j) of face f: weight n - i - j on the face's first corner, i on its second, j on its third
function cellIndex(n, f, i, j) {
  const k = n - i - j, [a, b, c] = F[f];
  if (i === 0 && j === 0) return a;
  if (k === 0 && j === 0) return b;
  if (k === 0 && i === 0) return c;
  let u, v, w;   // an edge: from corner u to corner v, w steps along
  if (j === 0) { u = a; v = b; w = i; } else if (i === 0) { u = a; v = c; w = j; } else if (k === 0) { u = b; v = c; w = j; }
  else return 12 + 30 * (n - 1) + f * ((n - 1) * (n - 2) / 2) + (i - 1) * (n - 1) - ((i - 1) * i) / 2 + (j - 1);
  return 12 + EDGE[u * 12 + v] * (n - 1) + (v > u ? w : n - w) - 1;
}

// ---------- placing a point ----------
function faceOf(x, y, z) {
  let best = 0, bd = -2;
  for (let f = 0; f < 20; f++) { const c = FACE[f].cen, d = c[0] * x + c[1] * y + c[2] * z; if (d > bd) { bd = d; best = f; } }
  return best;
}
// the lattice triangle the point (any length) falls in: out = [cell, cell, cell, weight, weight, weight]
function locate(n, x, y, z, out) {
  out = out || new Float64Array(6);
  const f = faceOf(x, y, z), Fa = FACE[f], s = Fa.d / (Fa.nrm[0] * x + Fa.nrm[1] * y + Fa.nrm[2] * z);
  const qx = x * s - Fa.a[0], qy = y * s - Fa.a[1], qz = z * s - Fa.a[2];
  let u = qx * Fa.bu[0] + qy * Fa.bu[1] + qz * Fa.bu[2], v = qx * Fa.bv[0] + qy * Fa.bv[1] + qz * Fa.bv[2];
  u = Math.max(0, u); v = Math.max(0, v); if (u + v > 1) { const t = u + v; u /= t; v /= t; }
  const px = u * n, py = v * n;
  let i0 = Math.floor(px), j0 = Math.floor(py);
  if (i0 + j0 >= n) { if (i0 > 0) i0--; else j0--; }
  let fx = px - i0, fy = py - j0;
  if (fx + fy > 1 && i0 + j0 >= n - 1) { const t = fx + fy; fx /= t; fy /= t; }   // on the face's far edge, by rounding
  if (fx + fy <= 1) { out[0] = cellIndex(n, f, i0, j0); out[1] = cellIndex(n, f, i0 + 1, j0); out[2] = cellIndex(n, f, i0, j0 + 1); out[3] = 1 - fx - fy; out[4] = fx; out[5] = fy; }
  else { out[0] = cellIndex(n, f, i0 + 1, j0 + 1); out[1] = cellIndex(n, f, i0, j0 + 1); out[2] = cellIndex(n, f, i0 + 1, j0); out[3] = fx + fy - 1; out[4] = 1 - fx; out[5] = 1 - fy; }
  return out;
}

// ---------- the grid ----------
const cache = new Map();
function build(n) {
  n = Math.max(1, Math.floor(n));
  if (cache.has(n)) return cache.get(n);
  const N = 10 * n * n + 2, pos = new Float32Array(N * 3), done = new Uint8Array(N);
  const nb = new Int32Array(N * 6).fill(-1), deg = new Uint8Array(N);
  const tri = new Int32Array(20 * n * n * 3);
  let nt = 0;
  const link = (p, q) => {
    for (let s = 0; s < deg[p]; s++) if (nb[p * 6 + s] === q) return;
    nb[p * 6 + deg[p]++] = q;
  };
  for (let f = 0; f < 20; f++) {
    const [a, b, c] = F[f].map(i => V[i]);
    const id = (i, j) => {
      const k = cellIndex(n, f, i, j);
      if (!done[k]) {
        const w0 = n - i - j, p = norm([a[0] * w0 + b[0] * i + c[0] * j, a[1] * w0 + b[1] * i + c[1] * j, a[2] * w0 + b[2] * i + c[2] * j]);
        pos[k * 3] = p[0]; pos[k * 3 + 1] = p[1]; pos[k * 3 + 2] = p[2]; done[k] = 1;
      }
      return k;
    };
    const add = (p, q, r) => { tri[nt++] = p; tri[nt++] = q; tri[nt++] = r; link(p, q); link(q, p); link(q, r); link(r, q); link(r, p); link(p, r); };
    for (let j = 0; j < n; j++) for (let i = 0; i + j < n; i++) {
      add(id(i, j), id(i + 1, j), id(i, j + 1));
      if (i + j < n - 1) add(id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
    }
  }
  // neighbours counter-clockwise seen from outside (north, then west, south, east)
  for (let p = 0; p < N; p++) {
    const P = [pos[p * 3], pos[p * 3 + 1], pos[p * 3 + 2]];
    let w = cross([0, 1, 0], P); if (Math.hypot(...w) < 1e-6) w = [0, 0, -1]; w = norm(w);   // west
    const nn = cross(P, w), d = deg[p], ang = [];   // north
    for (let s = 0; s < d; s++) { const q = nb[p * 6 + s], v = [pos[q * 3] - P[0], pos[q * 3 + 1] - P[1], pos[q * 3 + 2] - P[2]]; ang.push([Math.atan2(dot(v, w), dot(v, nn)), q]); }
    ang.sort((x, y) => y[0] - x[0]);
    for (let s = 0; s < d; s++) nb[p * 6 + s] = ang[s][1];
  }
  // Voronoi areas: the cell's corners are the circumcentres of the triangles around it
  const area = new Float64Array(N), P3 = k => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]];
  const sph = (a, b, c) => 2 * Math.atan2(Math.abs(dot(a, cross(b, c))), 1 + dot(a, b) + dot(b, c) + dot(c, a));
  for (let p = 0; p < N; p++) {
    const A = P3(p), d = deg[p], cc = [];
    for (let s = 0; s < d; s++) { const B = P3(nb[p * 6 + s]), C = P3(nb[p * 6 + (s + 1) % d]); cc.push(norm(cross(sub(B, A), sub(C, A)))); }
    let t = 0; for (let s = 0; s < d; s++) t += sph(A, cc[s], cc[(s + 1) % d]);
    area[p] = t;
  }
  const g = {n, N, pos, nb, deg, tri, area,
    // the lattice triangle a point falls in, and its weights (see locate)
    locate: (x, y, z, out) => locate(n, x, y, z, out),
    // a field over the cells (stride values per cell) at a point: linear across the lattice triangle
    sample(field, x, y, z, stride = 1, c = 0) { const L = locate(n, x, y, z, tmp); return field[L[0] * stride + c] * L[3] + field[L[1] * stride + c] * L[4] + field[L[2] * stride + c] * L[5]; },
    // smooth: each corner's value carried along its gradient to the point, blended by the squared weights (see smooth())
    sampleSmooth(field, grad, x, y, z) { const L = locate(n, x, y, z, tmp); return smoothAt(L, field, grad, pos, x, y, z); },
    // the cell whose Voronoi area holds the point: from the triangle's heaviest corner, step to a nearer neighbour
    nearest(x, y, z) {
      const L = locate(n, x, y, z, tmp); let k = L[3] >= L[4] && L[3] >= L[5] ? L[0] : L[4] >= L[5] ? L[1] : L[2];
      const dk = q => pos[q * 3] * x + pos[q * 3 + 1] * y + pos[q * 3 + 2] * z;
      for (let moved = true; moved;) { moved = false; const b = dk(k); for (let s = 0; s < deg[k]; s++) { const q = nb[k * 6 + s]; if (dk(q) > b + 1e-12) { k = q; moved = true; break; } } }
      return k;
    },
    // the cell's place on the map (the composer's uv: u from longitude, v = 0 at the north pole)
    uv(k) { const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2]; let u = Math.atan2(z, x) / (2 * Math.PI); if (u < 0) u += 1; return [u, 0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI]; },
    // the arc between two cells, in radians of the unit sphere
    arc(p, q) { return Math.acos(Math.max(-1, Math.min(1, pos[p * 3] * pos[q * 3] + pos[p * 3 + 1] * pos[q * 3 + 1] + pos[p * 3 + 2] * pos[q * 3 + 2]))); },
  };
  const tmp = new Float64Array(6);
  cache.set(n, g);
  if (cache.size > 4) cache.delete(cache.keys().next().value);
  return g;
}

// ---------- smooth sampling ----------
// Linear interpolation across the lattice triangles is continuous, but its slope jumps at every triangle edge (by
// about the field's curvature x the cell spacing): relief drawn from it shows facets. The smooth sample instead lets
// each corner i carry its value along its own gradient to the point, v_i + g_i . (P - p_i), and blends the three by
// w_i^2 / sum w_j^2. A weight's square has no slope where the weight is zero, so a corner fades out flat at the
// opposite edge; what's left of the jump is the difference between two corners' estimates, about curvature x
// spacing^2. Linear fields come back to within about spacing^2; the result is continuous everywhere.
//
// gradient(g, field): each cell's gradient in its tangent plane (least squares over its neighbours), 3 floats per cell
function gradient(g, field) {
  const N = g.N, pos = g.pos, out = new Float32Array(N * 3);
  for (let k = 0; k < N; k++) {
    const px = pos[k * 3], py = pos[k * 3 + 1], pz = pos[k * 3 + 2];
    let t1 = Math.abs(py) < 0.9 ? [-pz, 0, px] : [0, pz, -py];   // a tangent: (0,1,0) x p, or (1,0,0) x p near the poles
    let l = Math.hypot(t1[0], t1[1], t1[2]); t1 = [t1[0] / l, t1[1] / l, t1[2] / l];
    const t2 = [py * t1[2] - pz * t1[1], pz * t1[0] - px * t1[2], px * t1[1] - py * t1[0]];
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    for (let s = 0; s < g.deg[k]; s++) {
      const q = g.nb[k * 6 + s], dx = pos[q * 3] - px, dy = pos[q * 3 + 1] - py, dz = pos[q * 3 + 2] - pz;
      const u = dx * t1[0] + dy * t1[1] + dz * t1[2], v = dx * t2[0] + dy * t2[1] + dz * t2[2], df = field[q] - field[k];
      a11 += u * u; a12 += u * v; a22 += v * v; b1 += u * df; b2 += v * df;
    }
    const det = a11 * a22 - a12 * a12; if (!(Math.abs(det) > 1e-30)) continue;
    const gu = (a22 * b1 - a12 * b2) / det, gv = (a11 * b2 - a12 * b1) / det;
    out[k * 3] = gu * t1[0] + gv * t2[0]; out[k * 3 + 1] = gu * t1[1] + gv * t2[1]; out[k * 3 + 2] = gu * t1[2] + gv * t2[2];
  }
  return out;
}
function smoothAt(L, field, grad, pos, x, y, z) {
  let s = 0, ws = 0;
  for (let i = 0; i < 3; i++) {
    const k = L[i], w = L[3 + i] * L[3 + i];
    s += w * (field[k] + grad[k * 3] * (x - pos[k * 3]) + grad[k * 3 + 1] * (y - pos[k * 3 + 1]) + grad[k * 3 + 2] * (z - pos[k * 3 + 2]));
    ws += w;
  }
  return s / ws;
}

// ---------- the cells on the GPU ----------
// A field over the cells goes into a texture TEX_W wide, cell k at (k % TEX_W, k / TEX_W).
const TEX_W = 2048;
const texRows = N => Math.ceil(N / TEX_W);
const f9 = x => (Math.abs(x) < 1e-12 ? 0 : x).toPrecision(9);
const v3 = a => `vec3( ${a.map(f9).join(', ')} )`;
// icoLocate( P, cells, w ): the lattice triangle P falls in, as locate() does; icoSample( s, P ): a field's value there
function glsl() {
  return `
const int ICO_TEX_W = ${TEX_W};
uniform int uIcoN;
const vec3 ICO_CEN[20] = vec3[20]( ${FACE.map(f => v3(f.cen)).join(', ')} );
const vec3 ICO_NRM[20] = vec3[20]( ${FACE.map(f => v3(f.nrm)).join(', ')} );
const float ICO_D[20] = float[20]( ${FACE.map(f => f9(f.d)).join(', ')} );
const vec3 ICO_A[20] = vec3[20]( ${FACE.map(f => v3(f.a)).join(', ')} );
const vec3 ICO_BU[20] = vec3[20]( ${FACE.map(f => v3(f.bu)).join(', ')} );
const vec3 ICO_BV[20] = vec3[20]( ${FACE.map(f => v3(f.bv)).join(', ')} );
const ivec3 ICO_F[20] = ivec3[20]( ${F.map(f => `ivec3( ${f.join(', ')} )`).join(', ')} );
const int ICO_E[144] = int[144]( ${Array.from(EDGE).join(', ')} );
int icoCell( int f, int i, int j ) {
  int n = uIcoN, k = n - i - j; ivec3 t = ICO_F[f];
  if( i == 0 && j == 0 ) return t.x;
  if( k == 0 && j == 0 ) return t.y;
  if( k == 0 && i == 0 ) return t.z;
  int u, v, w;
  if( j == 0 ) { u = t.x; v = t.y; w = i; } else if( i == 0 ) { u = t.x; v = t.z; w = j; } else if( k == 0 ) { u = t.y; v = t.z; w = j; }
  else return 12 + 30 * ( n - 1 ) + f * ( ( n - 1 ) * ( n - 2 ) / 2 ) + ( i - 1 ) * ( n - 1 ) - ( ( i - 1 ) * i ) / 2 + ( j - 1 );
  return 12 + ICO_E[u * 12 + v] * ( n - 1 ) + ( v > u ? w : n - w ) - 1; }
void icoLocate( vec3 P, out ivec3 cells, out vec3 w ) {
  int f = 0; float bd = -2.0;
  for( int i = 0; i < 20; ++i ) { float d = dot( ICO_CEN[i], P ); if( d > bd ) { bd = d; f = i; } }
  vec3 q = P * ( ICO_D[f] / dot( ICO_NRM[f], P ) ) - ICO_A[f];
  float u = max( dot( q, ICO_BU[f] ), 0.0 ), v = max( dot( q, ICO_BV[f] ), 0.0 );
  if( u + v > 1.0 ) { float t = u + v; u /= t; v /= t; }
  float n = float( uIcoN ), px = u * n, py = v * n;
  int i0 = int( floor( px ) ), j0 = int( floor( py ) );
  if( i0 + j0 >= uIcoN ) { if( i0 > 0 ) i0--; else j0--; }
  float fx = px - float( i0 ), fy = py - float( j0 );
  if( fx + fy > 1.0 && i0 + j0 >= uIcoN - 1 ) { float t = fx + fy; fx /= t; fy /= t; }
  if( fx + fy <= 1.0 ) { cells = ivec3( icoCell( f, i0, j0 ), icoCell( f, i0 + 1, j0 ), icoCell( f, i0, j0 + 1 ) ); w = vec3( 1.0 - fx - fy, fx, fy ); }
  else { cells = ivec3( icoCell( f, i0 + 1, j0 + 1 ), icoCell( f, i0, j0 + 1 ), icoCell( f, i0 + 1, j0 ) ); w = vec3( fx + fy - 1.0, 1.0 - fx, 1.0 - fy ); } }
vec4 icoFetch( sampler2D s, int k ) { return texelFetch( s, ivec2( k % ICO_TEX_W, k / ICO_TEX_W ), 0 ); }
vec4 icoSample( sampler2D s, vec3 P ) { ivec3 c; vec3 w; icoLocate( P, c, w ); return icoFetch( s, c.x ) * w.x + icoFetch( s, c.y ) * w.y + icoFetch( s, c.z ) * w.z; }
// smooth (see smoothAt): s holds (value, gradient xyz) per cell (smoothTexData), pos the cells' positions (xyz)
float icoSmooth( sampler2D s, sampler2D pos, vec3 P ) {
  ivec3 c; vec3 w; icoLocate( P, c, w ); w *= w;
  float r = 0.0;
  for( int i = 0; i < 3; ++i ) { int k = c[i]; vec4 f = icoFetch( s, k ); r += w[i] * ( f.x + dot( f.yzw, P - icoFetch( pos, k ).xyz ) ); }
  return r / ( w.x + w.y + w.z ); }
`;
}
// a field and its gradients as RGBA32F texels for icoSmooth
function smoothTexData(g, field, grad) {
  grad = grad || gradient(g, field);
  const out = new Float32Array(TEX_W * texRows(g.N) * 4);
  for (let k = 0; k < g.N; k++) { out[k * 4] = field[k]; out[k * 4 + 1] = grad[k * 3]; out[k * 4 + 2] = grad[k * 3 + 1]; out[k * 4 + 3] = grad[k * 3 + 2]; }
  return out;
}

// a field over the cells (stride values per cell, up to 4) as RGBA32F texels, ready for a TEX_W x texRows(N) texture
function texData(g, field, stride = 1) {
  const out = new Float32Array(TEX_W * texRows(g.N) * 4);
  for (let k = 0; k < g.N; k++) for (let c = 0; c < stride; c++) out[k * 4 + c] = field[k * stride + c];
  return out;
}

const api = {build, glsl, texData, smoothTexData, gradient, TEX_W, texRows, cellIndex, faceOf, V, F, EDGES};
if (typeof window !== 'undefined') window.ICOGRID = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

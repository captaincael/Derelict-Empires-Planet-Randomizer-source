// The icosahedral grid (app/icogrid.js): cell count, neighbours, Voronoi areas, placing points, sampling, and the
// same result every time. The GLSL twin is checked on the GPU by test/icogrid-gpu.js.
"use strict";
const assert = require("assert");
const IG = require("../app/icogrid.js");
let checks = 0;
const ok = (m) => { checks++; console.log("ok  " + m); };

// a fixed stream of points on the sphere
function points(count, seed) {
  let s = seed >>> 0; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (let i = 0; i < count; i++) { const z = r() * 2 - 1, a = r() * 2 * Math.PI, c = Math.sqrt(1 - z * z); out.push([c * Math.cos(a), z, c * Math.sin(a)]); }
  // and the awkward ones: poles, corners, edge midpoints
  out.push([0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, -1]);
  for (const v of IG.V) out.push(v.slice());
  for (const [p, q] of IG.EDGES) { const a = IG.V[p], b = IG.V[q]; out.push([a[0] + b[0], a[1] + b[1], a[2] + b[2]]); }
  return out.map(([x, y, z]) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; });
}

for (const n of [1, 2, 3, 8, 64]) {
  const g = IG.build(n), N = 10 * n * n + 2;
  assert.strictEqual(g.N, N);
  // every cell placed, on the unit sphere
  for (let k = 0; k < N; k++) assert(Math.abs(Math.hypot(g.pos[k * 3], g.pos[k * 3 + 1], g.pos[k * 3 + 2]) - 1) < 1e-6, `n=${n} cell ${k} off the sphere`);
  // 12 cells of 5 neighbours, the rest 6; links go both ways; no cell twice
  let fives = 0;
  for (let k = 0; k < N; k++) {
    const d = g.deg[k];
    assert(d === 5 || d === 6, `n=${n} cell ${k} has ${d} neighbours`);
    if (d === 5) { fives++; assert(k < 12, `n=${n} a five-neighbour cell ${k} isn't a corner`); }
    const seen = new Set();
    for (let s = 0; s < d; s++) {
      const q = g.nb[k * 6 + s]; assert(q >= 0 && q < N && q !== k && !seen.has(q)); seen.add(q);
      let back = false; for (let t = 0; t < g.deg[q]; t++) if (g.nb[q * 6 + t] === k) back = true;
      assert(back, `n=${n} ${k}->${q} has no way back`);
    }
    if (d === 5) assert.strictEqual(g.nb[k * 6 + 5], -1);
  }
  assert.strictEqual(fives, 12);
  // Euler: V - E + F = 2 on the triangles
  let links = 0; for (let k = 0; k < N; k++) links += g.deg[k];
  assert.strictEqual(N - links / 2 + g.tri.length / 3, 2);
  // the areas cover the sphere once
  let tot = 0, mn = Infinity, mx = 0;
  for (let k = 0; k < N; k++) { tot += g.area[k]; mn = Math.min(mn, g.area[k]); mx = Math.max(mx, g.area[k]); assert(g.area[k] > 0); }
  assert(Math.abs(tot - 4 * Math.PI) < 1e-6 * N, `n=${n} areas sum to ${tot}`);
  if (n >= 8) assert(mx / mn < 2.2, `n=${n} cells from ${mn} to ${mx}`);
  // triangles face outward
  for (let t = 0; t < g.tri.length; t += 3) {
    const P = i => [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], a = P(g.tri[t]), b = P(g.tri[t + 1]), c = P(g.tri[t + 2]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert(cr[0] * a[0] + cr[1] * a[1] + cr[2] * a[2] > 0, `n=${n} triangle ${t / 3} faces in`);
  }
  // a point: the triangle's weights are >= 0 and sum to 1, its corners are linked, and they put the point back on
  // its own ray (the gnomonic plane is linear); the nearest cell is the brute-force nearest
  const L = new Float64Array(6);
  for (const [x, y, z] of points(n >= 64 ? 3000 : 400, 7 + n)) {
    g.locate(x, y, z, L);
    const c = [L[0], L[1], L[2]], w = [L[3], L[4], L[5]];
    assert(w.every(v => v >= -1e-9 && v <= 1 + 1e-9) && Math.abs(w[0] + w[1] + w[2] - 1) < 1e-9, `n=${n} weights ${w}`);
    assert(new Set(c).size === 3, `n=${n} triangle ${c}`);
    for (const [p, q] of [[0, 1], [1, 2], [2, 0]]) { let lk = false; for (let s = 0; s < 6; s++) if (g.nb[c[p] * 6 + s] === c[q]) lk = true; assert(lk, `n=${n} ${c[p]}, ${c[q]} aren't neighbours`); }
    let fx = 0, fy = 0, fz = 0;
    for (let s = 0; s < 3; s++) {   // back to the plane: each corner's position over its distance along the face normal
      const k = c[s], P = [g.pos[k * 3], g.pos[k * 3 + 1], g.pos[k * 3 + 2]], f = IG.faceOf(x, y, z);
      const A = IG.V[IG.F[f][0]], B = IG.V[IG.F[f][1]], C = IG.V[IG.F[f][2]];
      const nr = [(B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])];
      const sc = (nr[0] * A[0] + nr[1] * A[1] + nr[2] * A[2]) / (nr[0] * P[0] + nr[1] * P[1] + nr[2] * P[2]);
      fx += P[0] * sc * w[s]; fy += P[1] * sc * w[s]; fz += P[2] * sc * w[s];
    }
    const l = Math.hypot(fx, fy, fz);
    assert(fx / l * x + fy / l * y + fz / l * z > 1 - 1e-9, `n=${n} the weights miss the point`);
    let bk = 0, bd = -2;
    for (let k = 0; k < N; k++) { const d = g.pos[k * 3] * x + g.pos[k * 3 + 1] * y + g.pos[k * 3 + 2] * z; if (d > bd) { bd = d; bk = k; } }
    const nk = g.nearest(x, y, z), nd = g.pos[nk * 3] * x + g.pos[nk * 3 + 1] * y + g.pos[nk * 3 + 2] * z;
    assert(nk === bk || Math.abs(nd - bd) < 1e-7, `n=${n} nearest ${nk}, should be ${bk}`);
  }
  console.log(`    n=${n}: ${N} cells, area max/min ${(mx / mn).toFixed(3)}`);
  ok(`n=${n}: cells, neighbours, areas, placing`);
}

// a smooth field comes back from the cells at points between them
{
  const g = IG.build(64), f = new Float32Array(g.N);
  const fn = (x, y, z) => Math.sin(3 * x) + y * y - Math.cos(2 * z);
  for (let k = 0; k < g.N; k++) f[k] = fn(g.pos[k * 3], g.pos[k * 3 + 1], g.pos[k * 3 + 2]);
  let worst = 0;
  for (const [x, y, z] of points(2000, 99)) worst = Math.max(worst, Math.abs(g.sample(f, x, y, z) - fn(x, y, z)));
  assert(worst < 2e-3, `sampling error ${worst}`);
  // and it is continuous: points either side of a face edge agree
  for (const [p, q] of IG.EDGES) for (const t of [0.13, 0.5, 0.77]) {
    const a = IG.V[p], b = IG.V[q], m = [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t];
    const off = [m[1] * 1e-7, -m[0] * 1e-7, m[2] * 1e-7];
    const s1 = g.sample(f, m[0] + off[0], m[1] + off[1], m[2] + off[2]), s2 = g.sample(f, m[0] - off[0], m[1] - off[1], m[2] - off[2]);
    assert(Math.abs(s1 - s2) < 1e-5, `seam at edge ${p}-${q}: ${s1} vs ${s2}`);
  }
  ok(`sampling: within ${worst.toExponential(1)} of a smooth field, no seams`);
}

// the same grid every time, and from the cache
{
  const a = IG.build(16), bpos = Float32Array.from(a.pos), bnb = Int32Array.from(a.nb);
  for (let i = 0; i < 5; i++) IG.build(3 + i);
  const b = IG.build(16);
  assert.deepStrictEqual(b.pos, bpos); assert.deepStrictEqual(b.nb, bnb);
  ok("the same grid every time");
}

// the cell textures and the GLSL
{
  const g = IG.build(8), d = IG.texData(g, new Float32Array(g.N).map((_, k) => k));
  assert.strictEqual(d.length, IG.TEX_W * IG.texRows(g.N) * 4);
  assert.strictEqual(d[(g.N - 1) * 4], g.N - 1);
  const s = IG.glsl();
  assert(/void icoLocate/.test(s) && /vec4 icoSample/.test(s) && !/NaN|undefined/.test(s));
  ok("texture layout and GLSL text");
}
console.log(`icogrid: ${checks} checks passed`);

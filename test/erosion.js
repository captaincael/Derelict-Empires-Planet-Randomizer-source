// Erosion on the icosahedral grid (app/erosion.js): rivers cut valleys, lakes drain, the land keeps its cells and its
// height distribution, the sea floor is untouched, and the same heights erode the same way.
"use strict";
const assert = require("assert");
const IG = require("../app/icogrid.js"), { drain } = require("../app/drainage.js"), { erode } = require("../app/erosion.js");
let checks = 0;
const ok = (m) => { checks++; console.log("ok  " + m); };

function terrain(g, seed) {   // waves plus a hash wobble: many closed depressions (as test/drainage.js)
  const h = new Float64Array(g.N);
  let s = seed >>> 0; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const waves = Array.from({ length: 24 }, () => { const z = r() * 2 - 1, a = r() * 6.283, c = Math.sqrt(1 - z * z); return [c * Math.cos(a), z, c * Math.sin(a), 1 + r() * 9, r() * 6.283, 0.3 / (1 + r() * 3)]; });
  for (let k = 0; k < g.N; k++) {
    const x = g.pos[k * 3], y = g.pos[k * 3 + 1], z = g.pos[k * 3 + 2];
    let v = 0; for (const [a, b, c, f, p, amp] of waves) v += amp * Math.sin(f * (a * x + b * y + c * z) + p);
    const hs = Math.sin(k * 12.9898 + seed) * 43758.5453; h[k] = v + 0.06 * (hs - Math.floor(hs) - 0.5);
  }
  return h;
}
const lakeArea = (g, h, d) => { let a = 0; for (let k = 0; k < g.N; k++) if (!d.outlet[k] && d.level[k] > h[k] + 1e-9) a += g.area[k]; return a; };
// area-weighted quantiles of the land
function quantiles(g, h, sea) {
  const idx = []; let tot = 0; for (let k = 0; k < g.N; k++) if (h[k] >= sea) { idx.push(k); tot += g.area[k]; }
  idx.sort((a, b) => h[a] - h[b]);
  const out = []; let acc = 0, j = 0;
  for (const q of [0.05, 0.25, 0.5, 0.75, 0.95]) { while (j < idx.length - 1 && acc + g.area[idx[j]] < q * tot) acc += g.area[idx[j++]]; out.push(h[idx[j]]); }
  return out;
}

const g = IG.build(64), h0 = terrain(g, 21), sea = 0.05;
{
  const r = erode(g, h0, { sea, strength: 0 });
  assert(r.delta.every((v) => v === 0));
  ok("strength 0 changes nothing");
}
for (const s of [0.3, 1]) {
  const t0 = Date.now(), r = erode(g, h0, { sea, strength: s }), ms = Date.now() - t0, h = r.h;
  // the same cells are land, and the sea floor is as it was
  for (let k = 0; k < g.N; k++) { assert.strictEqual(h[k] >= sea, h0[k] >= sea, `cell ${k} crossed the coast`); if (h0[k] < sea) assert.strictEqual(h[k], h0[k]); }
  // the land's height distribution is kept
  const q0 = quantiles(g, h0, sea), q1 = quantiles(g, h, sea);
  q0.forEach((v, i) => assert(Math.abs(v - q1[i]) < 2e-3, `quantile ${i}: ${v} -> ${q1[i]}`));
  // the big rivers sank against their surroundings: the cells with the most water fell in rank
  const d0 = drain(g, h0, { sea }), d1 = drain(g, h, { sea });
  const land = []; for (let k = 0; k < g.N; k++) if (h0[k] >= sea) land.push(k);
  const rank = (arr) => { const o = land.slice().sort((a, b) => arr[a] - arr[b]), r = new Float64Array(g.N); o.forEach((k, i) => { r[k] = i / o.length; }); return r; };
  const r0 = rank(h0), r1 = rank(h);
  const wet = land.filter((k) => d0.flow[k] > 60 * 4 * Math.PI / g.N && d0.level[k] <= h0[k] + 1e-12);
  const fall = wet.reduce((a, k) => a + (r0[k] - r1[k]), 0) / wet.length;
  assert(fall > 0.02, `river cells fell ${fall} in rank`);
  // lakes drain as their rims wear down
  const l0 = lakeArea(g, h0, d0), l1 = lakeArea(g, h, d1);
  assert(l1 < l0 * 0.8, `lakes ${l0} -> ${l1}`);
  // still every cell reaches the sea
  for (let k = 0; k < g.N; k++) if (!d1.outlet[k]) assert(d1.outlet[d1.basin[k]]);
  ok(`strength ${s}: coast and sea floor kept, quantiles kept, river cells fell ${(fall * 100).toFixed(1)}% in rank, lakes ${(l0 / (4 * Math.PI) * 100).toFixed(2)}% -> ${(l1 / (4 * Math.PI) * 100).toFixed(2)}% of the sphere (${ms} ms)`);
}
{
  const a = erode(g, h0, { sea, strength: 0.5 }), b = erode(g, h0, { sea, strength: 0.5 });
  assert.deepStrictEqual(a.h, b.h);
  ok("the same heights erode the same way");
}
// about alike on a coarse and a fine grid: the share of land that sank more than 0.05 below its rank's old height
{
  const sank = (n) => { const gg = IG.build(n), hh = terrain(gg, 21), r = erode(gg, hh, { sea, strength: 0.6 }); let a = 0, t = 0; for (let k = 0; k < gg.N; k++) if (hh[k] >= sea) { t += gg.area[k]; if (r.delta[k] < -0.05) a += gg.area[k]; } return a / t; };
  const a = sank(48), b = sank(96);
  assert(b / a > 0.5 && b / a < 2, `coarse ${a}, fine ${b}`);
  ok(`a coarse and a fine grid carve about alike: ${(a * 100).toFixed(1)}% and ${(b * 100).toFixed(1)}% of the land sank more than 0.05`);
}
console.log(`erosion: ${checks} checks passed`);

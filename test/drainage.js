// Drainage on the icosahedral grid (app/drainage.js): every cell reaches an outlet, lakes fill to their spill height
// and no higher, water is neither made nor lost, and the same heights give the same rivers.
"use strict";
const assert = require("assert");
const IG = require("../app/icogrid.js"), { drain } = require("../app/drainage.js");
let checks = 0;
const ok = (m) => { checks++; console.log("ok  " + m); };

// rough terrain with many closed depressions: sums of waves plus a hash-noise wobble
function terrain(g, seed) {
  const h = new Float64Array(g.N);
  let s = seed >>> 0; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const waves = Array.from({ length: 24 }, () => { const z = r() * 2 - 1, a = r() * 6.283, c = Math.sqrt(1 - z * z); return [c * Math.cos(a), z, c * Math.sin(a), 1 + r() * 9, r() * 6.283, 0.3 / (1 + r() * 3)]; });
  for (let k = 0; k < g.N; k++) {
    const x = g.pos[k * 3], y = g.pos[k * 3 + 1], z = g.pos[k * 3 + 2];
    let v = 0; for (const [a, b, c, f, p, amp] of waves) v += amp * Math.sin(f * (a * x + b * y + c * z) + p);
    const hsh = Math.sin(k * 12.9898 + seed) * 43758.5453; v += 0.12 * (hsh - Math.floor(hsh) - 0.5);
    h[k] = v;
  }
  return h;
}
// does every cell's path of receivers end at an outlet (and how long is the longest)
function paths(g, d) {
  let longest = 0;
  for (let k = 0; k < g.N; k++) { let c = k, n = 0; while (d.recv[c] >= 0) { c = d.recv[c]; if (++n > g.N) return -1; } if (!d.outlet[c] && d.stacked === g.N && d.recv[c] < 0 && !d.single) return -2; longest = Math.max(longest, n); }
  return longest;
}

for (const n of [16, 64]) {
  const g = IG.build(n), h = terrain(g, 11 + n), d = drain(g, h, { sea: 0 });
  // every cell is in the stack once: no cycles
  assert.strictEqual(d.stacked, g.N);
  const seen = new Uint8Array(g.N); for (const k of d.stack) { assert(!seen[k]); seen[k] = 1; }
  // receivers are neighbours, and the stack puts each cell after its receiver
  const at = new Int32Array(g.N); d.stack.forEach((k, i) => { at[k] = i; });
  let land = 0, lakes = 0, lakeCells = 0;
  for (let k = 0; k < g.N; k++) {
    const r = d.recv[k];
    if (d.outlet[k]) { assert.strictEqual(r, -1); assert.strictEqual(d.level[k], h[k]); continue; }
    land++;
    assert(r >= 0, `n=${n} land cell ${k} has nowhere to go`);
    let isNb = false; for (let s = 0; s < g.deg[k]; s++) if (g.nb[k * 6 + s] === r) isNb = true;
    assert(isNb, `n=${n} ${k} drains to ${r}, not a neighbour`);
    assert(at[r] < at[k]);
    assert(d.outlet[d.basin[k]], `n=${n} ${k} ends at ${d.basin[k]}, not an outlet`);
    // the filled surface is the least one that drains: level = max(h, the lowest neighbour's level)
    let m = Infinity; for (let s = 0; s < g.deg[k]; s++) m = Math.min(m, d.level[g.nb[k * 6 + s]]);
    assert(Math.abs(d.level[k] - Math.max(h[k], m)) < 1e-12, `n=${n} cell ${k}: level ${d.level[k]}, h ${h[k]}, lowest neighbour ${m}`);
    assert(d.level[k] >= h[k]);
    if (d.level[k] > h[k] + 1e-9) { lakeCells++; }
    // water doesn't climb: the receiver's level is no higher
    assert(d.level[r] <= d.level[k] + 1e-12);
  }
  // lakes: connected cells with the same level above the ground
  const lk = new Uint8Array(g.N);
  for (let k = 0; k < g.N; k++) if (!lk[k] && !d.outlet[k] && d.level[k] > h[k] + 1e-9) { lakes++; const st = [k]; lk[k] = 1; while (st.length) { const c = st.pop(); for (let s = 0; s < g.deg[c]; s++) { const q = g.nb[c * 6 + s]; if (!lk[q] && !d.outlet[q] && d.level[q] > h[q] + 1e-9 && d.level[q] === d.level[c]) { lk[q] = 1; st.push(q); } } } }
  // water in = water out: all of it reaches the outlets
  let tot = 0, atOut = 0; for (let k = 0; k < g.N; k++) { tot += g.area[k]; if (d.outlet[k]) atOut += d.flow[k]; }
  assert(Math.abs(atOut - tot) < 1e-9 * tot && Math.abs(tot - 4 * Math.PI) < 1e-6);
  // the biggest river carries a good share of the land
  let big = 0; for (let k = 0; k < g.N; k++) if (!d.outlet[k] && d.recv[k] >= 0 && d.outlet[d.recv[k]]) big = Math.max(big, d.flow[k]);
  console.log(`    n=${n}: ${land} land cells, ${lakes} lakes (${lakeCells} cells), longest path ${paths(g, d)} cells, biggest river mouth ${(big / tot * 100).toFixed(2)}% of the sphere`);
  assert(lakes > 0, "the test terrain should have lakes");
  ok(`n=${n}: every cell reaches the sea, lakes fill to their spill height, water is kept`);
}

// a lake whose spill height is known: a bowl in a slope that falls to the sea
{
  const g = IG.build(48), h = new Float64Array(g.N), B = [0, 0, 1], R = 0.25;   // the bowl at lon 90, lat 0
  for (let k = 0; k < g.N; k++) {
    const x = g.pos[k * 3], y = g.pos[k * 3 + 1], z = g.pos[k * 3 + 2], a = Math.acos(Math.min(1, x * B[0] + y * B[1] + z * B[2]));
    h[k] = y + 0.5 + (a < R ? 0.3 * (a / R - 1) : 0) + (a >= R && a < R * 1.5 ? 0.05 : 0);   // rim 0.05 high around it
  }
  const d = drain(g, h, { sea: 0 });
  // the lake's level: the lowest rim cell's height (water spills over the lowest point of the rim)
  let spill = Infinity, lake = 0;
  const inBowl = (k) => Math.acos(Math.min(1, g.pos[k * 3 + 2])) < R;
  for (let k = 0; k < g.N; k++) if (inBowl(k)) for (let s = 0; s < g.deg[k]; s++) { const q = g.nb[k * 6 + s]; if (!inBowl(q)) spill = Math.min(spill, h[q]); }
  // that rim cell may itself be lower than its outer neighbours: then the level is the rim's lowest pass out
  let maxLevel = -Infinity, minLevel = Infinity; for (let k = 0; k < g.N; k++) if (inBowl(k) && d.level[k] > h[k] + 1e-9) { maxLevel = Math.max(maxLevel, d.level[k]); minLevel = Math.min(minLevel, d.level[k]); lake++; }
  const centre = g.nearest(0, 0, 1);
  assert(d.level[centre] > h[centre] + 0.05, "the bowl holds a lake");
  assert(maxLevel - minLevel < 1e-12 && d.level[centre] === maxLevel, "the lake is flat");
  assert(d.level[centre] >= spill - 1e-12 && d.level[centre] <= spill + 0.05 + 1e-9, `the lake stands at its rim: ${d.level[centre]} vs ${spill}`);
  assert(d.outlet[d.basin[centre]], "the lake drains to the sea");
  ok(`a bowl fills to its rim (${lake} cells deep ${(d.level[centre] - h[centre]).toFixed(3)}) and spills to the sea`);
}

// no sea at all: one sink, the lowest cell, takes everything
{
  const g = IG.build(16), h = terrain(g, 5), d = drain(g, h, { outlet: () => false });
  let sinks = 0; for (let k = 0; k < g.N; k++) if (d.recv[k] < 0) sinks++;
  assert.strictEqual(sinks, 1); assert.strictEqual(d.stacked, g.N);
  ok("a world without a sea drains to its lowest point");
}

// rain: twice the rain, twice the flow; rain only on one cell flows down its path alone
{
  const g = IG.build(16), h = terrain(g, 3), a = drain(g, h), b = drain(g, h, { rain: new Float64Array(g.N).fill(2) });
  for (let k = 0; k < g.N; k++) assert(Math.abs(b.flow[k] - 2 * a.flow[k]) < 1e-12);
  let src = 0; while (a.outlet[src]) src++;
  const one = new Float64Array(g.N); one[src] = 1;
  const c = drain(g, h, { rain: one }), path = new Set(); for (let k = src; k >= 0; k = c.recv[k]) path.add(k);
  for (let k = 0; k < g.N; k++) assert.strictEqual(c.flow[k] > 0, path.has(k));
  ok("rain scales the flow and follows the paths");
}

// the same heights, the same rivers; and the speed at n = 128
{
  const g = IG.build(128), h = terrain(g, 9), t0 = Date.now(), a = drain(g, h), ms = Date.now() - t0, b = drain(g, h);
  assert.deepStrictEqual(a.recv, b.recv); assert.deepStrictEqual(a.flow, b.flow);
  ok(`the same every time; n=128 (${g.N} cells) drains in ${ms} ms`);
}
console.log(`drainage: ${checks} checks passed`);

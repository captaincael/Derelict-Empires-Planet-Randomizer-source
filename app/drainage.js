// Drainage on the icosahedral grid (icogrid.js): where water goes and how much passes each cell.
//
//   1. Fill: Priority-Flood with epsilon (Barnes, Lehman & Mulla 2014). From the outlets (sea cells) inward, every
//      cell is reached from its lowest way out; a cell lower than that way out is in a depression, and its water
//      level is the depression's spill height (a lake). The routing surface climbs by a tiny epsilon across each lake
//      and flat, so every cell has a strictly lower neighbour and water crosses lakes toward their outlet.
//   2. Receivers: each cell drains to its steepest-descent neighbour on that surface (slope = drop / arc).
//   3. Order and flow: the receivers form a forest rooted at the outlets. A stack ordered from outlets upstream
//      (Braun & Willett 2013) adds each cell's water (its area x rain) to its receiver, from the headwaters down.
//
// drain(g, h, opt): g a grid from ICOGRID.build, h the heights (one per cell). opt:
//   outlet(k) -> true for cells that take water away (the sea); default: h < opt.sea (default 0)
//   rain:      water per unit area per cell (array), default 1 everywhere
// Returns typed arrays over the cells:
//   level   the water surface: max(h, the depression's spill height); level - h is a lake's depth
//   recv    the cell it drains to (-1 for an outlet, and for a sink when there is no outlet at all)
//   flow    the water through the cell: its own plus everything upstream (area units of the unit sphere x rain)
//   basin   the outlet cell it drains to
//   stack   every cell, each after the cell it drains to (outlets first)
(function () {
'use strict';
const EPS = 1e-10;

// a binary min-heap of cells by key
function heap(N) {
  const k = new Int32Array(N), v = new Float64Array(N); let n = 0;
  return {
    get size() { return n; },
    push(c, x) { let i = n++; while (i > 0) { const p = (i - 1) >> 1; if (v[p] <= x) break; k[i] = k[p]; v[i] = v[p]; i = p; } k[i] = c; v[i] = x; },
    pop() {
      const top = k[0], lk = k[--n], lv = v[n]; let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && v[c + 1] < v[c]) c++; if (v[c] >= lv) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = lk; v[i] = lv; return top;
    },
  };
}

function drain(g, h, opt = {}) {
  const N = g.N, nb = g.nb, deg = g.deg, pos = g.pos;
  const sea = opt.sea ?? 0, isOut = opt.outlet || (k => h[k] < sea);
  const level = new Float64Array(N), route = new Float64Array(N), closed = new Uint8Array(N), out = new Uint8Array(N);
  const pq = heap(N), pit = new Int32Array(N); let ph = 0, pt = 0;
  // 1. fill from the outlets (no outlet: the lowest cell is the one sink)
  let nOut = 0;
  for (let k = 0; k < N; k++) if (isOut(k)) { out[k] = 1; closed[k] = 1; level[k] = route[k] = h[k]; pq.push(k, h[k]); nOut++; }
  if (!nOut) { let m = 0; for (let k = 1; k < N; k++) if (h[k] < h[m]) m = k; closed[m] = 1; level[m] = route[m] = h[m]; pq.push(m, h[m]); }
  while (ph < pt || pq.size) {
    const c = ph < pt ? pit[ph++] : pq.pop(), rc = route[c];
    for (let s = 0; s < deg[c]; s++) {
      const q = nb[c * 6 + s];
      if (closed[q]) continue;
      closed[q] = 1;
      if (h[q] <= rc) { route[q] = rc + EPS * Math.max(1, Math.abs(rc)); level[q] = Math.max(h[q], level[c]); pit[pt++] = q; }
      else { route[q] = level[q] = h[q]; pq.push(q, h[q]); }
    }
  }
  // 2. receivers: steepest descent on the routing surface
  const recv = new Int32Array(N).fill(-1);
  for (let k = 0; k < N; k++) {
    if (out[k]) continue;
    let best = -1, bs = 0;
    const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
    for (let s = 0; s < deg[k]; s++) {
      const q = nb[k * 6 + s], drop = route[k] - route[q];
      if (drop <= 0) continue;
      const d = Math.acos(Math.min(1, x * pos[q * 3] + y * pos[q * 3 + 1] + z * pos[q * 3 + 2])), sl = drop / d;
      if (sl > bs) { bs = sl; best = q; }
    }
    recv[k] = best;
  }
  // 3. donors (compressed), the stack from the roots upstream, then the flow from the headwaters down
  const dn = new Int32Array(N + 1);
  for (let k = 0; k < N; k++) if (recv[k] >= 0) dn[recv[k] + 1]++;
  for (let k = 0; k < N; k++) dn[k + 1] += dn[k];
  const don = new Int32Array(dn[N]), fill = dn.slice(0, N);
  for (let k = 0; k < N; k++) if (recv[k] >= 0) don[fill[recv[k]]++] = k;
  const stack = new Int32Array(N), basin = new Int32Array(N); let sn = 0;
  for (let k = 0; k < N; k++) if (recv[k] < 0) { stack[sn++] = k; basin[k] = k; }
  for (let i = 0; i < sn; i++) { const c = stack[i]; for (let j = dn[c]; j < dn[c + 1]; j++) { const d = don[j]; basin[d] = basin[c]; stack[sn++] = d; } }
  const flow = new Float64Array(N), rain = opt.rain;
  for (let k = 0; k < N; k++) flow[k] = g.area[k] * (rain ? rain[k] : 1);
  for (let i = N - 1; i >= 0; i--) { const c = stack[i]; if (recv[c] >= 0) flow[recv[c]] += flow[c]; }
  return {level, recv, flow, basin, stack, outlet: out, stacked: sn};
}

const api = {drain};
if (typeof window !== 'undefined') window.DRAINAGE = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

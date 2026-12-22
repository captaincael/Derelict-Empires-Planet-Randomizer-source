// Fluvial erosion on the icosahedral grid (icogrid.js), with the drainage of drainage.js.
//
// Stream-power incision, dh/dt = -K A^m S^n with m = 1/2, n = 1, solved implicitly down each drainage path (Braun &
// Willett 2013): from the outlets upstream, h[k] <- (h[k] + F h[r]) / (1 + F), F = K dt sqrt(A) / L, where r is the
// cell k drains to, A the area draining through k and L the arc between them. With m = 1/2 and n = 1, sqrt(A) / L
// has no units, so a coarse and a fine grid carve about alike. The implicit step never takes a cell below the cell it
// drains to, so it is stable for any K.
//   - Sea level is the base level: land is never cut below it, so the coastline stays where it is.
//   - Cells under a lake aren't cut (they hold water, not a stream); their outlet's rim is, so lakes drain away as
//     the rims wear down.
//   - Each round drains the terrain again, so rivers that capture others take their water.
// Then the land is put back on its own height distribution (remap): the eroded heights, ranked by area, take the
// uneroded heights at the same rank. Order is kept (rivers still run downhill, ridges stay ridges), and so are the
// height distribution (the Earth hypsometry) and the land share.
//
// erode(g, h, opt): g a grid, h heights (one per cell). opt: sea (default 0), strength (0..1, default 0.5),
// rounds (default 16), remap (default true), rain (per cell, optional). Returns {h, delta, rounds, drain} with h the
// eroded heights, delta = h - the input, drain the last round's drainage.
(function () {
'use strict';
const D = (typeof window !== 'undefined' && window.DRAINAGE) || require('./drainage.js');

// land cells' values y put on the distribution of x (both by area w): y's rank -> x's value at that rank
function remapTo(cellsIdx, x, y, w) {
  const n = cellsIdx.length;
  if (n < 2) return;
  const bx = Int32Array.from(cellsIdx).sort((a, b) => x[a] - x[b]), by = Int32Array.from(cellsIdx).sort((a, b) => y[a] - y[b] || a - b);
  let tot = 0; for (const k of cellsIdx) tot += w[k];
  const cx = new Float64Array(n); let acc = 0;
  for (let i = 0; i < n; i++) { acc += w[bx[i]]; cx[i] = (acc - w[bx[i]] / 2) / tot; }   // mid-rank of each x
  let j = 0; acc = 0;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const k = by[i], q = (acc + w[k] / 2) / tot; acc += w[k];
    while (j < n - 2 && cx[j + 1] < q) j++;
    const t = Math.max(0, Math.min(1, (q - cx[j]) / Math.max(cx[j + 1] - cx[j], 1e-300)));
    out[i] = x[bx[j]] + (x[bx[j + 1]] - x[bx[j]]) * t;
  }
  for (let i = 0; i < n; i++) y[by[i]] = out[i];
}

function erode(g, h0, opt = {}) {
  const N = g.N, sea = opt.sea ?? 0, s = Math.max(0, opt.strength ?? 0.5), rounds = Math.max(1, opt.rounds ?? 16);
  const pos = g.pos, h = Float64Array.from(h0);
  // K dt per round: at strength 1 a river draining a 1000th of the sphere (sqrt(A) / L about 40 at any resolution)
  // closes most of its drop to the next cell each round; a headwater stream (a few cells) barely moves
  const K = 0.06 * s;
  let d = null;
  for (let it = 0; it < rounds && K > 0; it++) {
    d = D.drain(g, h, {sea, rain: opt.rain});
    const st = d.stack, recv = d.recv, flow = d.flow, level = d.level, out = d.outlet;
    for (let i = 0; i < N; i++) {
      const k = st[i], r = recv[k];
      if (r < 0 || out[k]) continue;
      if (level[k] > h[k] + 1e-12) continue;   // under a lake
      const hr = out[r] ? Math.max(h[r], sea) : h[r];
      if (h[k] <= hr) continue;
      const L = Math.acos(Math.min(1, pos[k * 3] * pos[r * 3] + pos[k * 3 + 1] * pos[r * 3 + 1] + pos[k * 3 + 2] * pos[r * 3 + 2]));
      const F = K * Math.sqrt(flow[k]) / L;
      h[k] = (h[k] + F * hr) / (1 + F);
    }
  }
  // land back on its own distribution
  if (opt.remap !== false && K > 0) {
    const land = []; for (let k = 0; k < N; k++) if (h0[k] >= sea) land.push(k);
    remapTo(land, h0, h, g.area);
  }
  const delta = new Float64Array(N); for (let k = 0; k < N; k++) delta[k] = h[k] - h0[k];
  return {h, delta, rounds, drain: d};
}

const api = {erode, remapTo};
if (typeof window !== 'undefined') window.EROSION = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

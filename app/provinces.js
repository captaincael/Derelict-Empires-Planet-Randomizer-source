// Province editor module for the Derelict Empires Planet Studio.
// Data model mirrors FDE_PlanetProvinceField: a county-of-pixel map (row-major, W*H, -1 = unassigned),
// counties grouped into provinces. Everything lives in the planet texture's equirectangular UV space.
(function () {
'use strict';
const $ = id => document.getElementById(id);
const PV = window.PROV = { active: false, overlayCanvas: document.createElement('canvas'), overlayVersion: 0 };

// ---------------- state ----------------
let W = 512, H = 256, N = W * H;
let vec = null, area = null;         // per-pixel unit vector (x,y,z) and area weight cos(lat)
let cls = null;                       // planet classification (0 land, 1 mtn, 2 water, 3 deep, 4 ice, 5 lava, 6 ice over water) or null
let county = null;                    // Int32Array county id per pixel
let counties = [];                    // id -> {id, prov, seed:[x,y,z]} | null
let provinces = [];                   // id -> {id, name, terrain, color:[r,g,b], deposits, state} | null
let loadedBuildings = [];             // placedBuildings from a loaded colony (for index warnings)
let loadedPath = '';
let TERRAINS = [];
let derived = null;                   // cached adjacency / centroids / areas
let genKinds = null;                  // for that layout: which provinces are water, and which of those lakes
let genMask = null;                   // the land (0), water (1) and mountains (2) the layout was generated on; null once it is edited or loaded
let undoStack = [], redoStack = [];
let selProv = -1, selCounty = -1, hoverProv = -1, hoverCounty = -1;
let tool = 'select', targetMode = 'province', brushSize = 8, protect = true;
let fillA = 0.45, showCounties = true, showLabels = true, view = '2d';

// Ocean provinces have no counties: they aren't drawn, counted or saved (their pixels' county is -1, their province as
// ever). The editor still keeps its cells there, which its tools and borders work on. The old Unreal project rebuilds a
// colony's provinces from their counties' centres, so files for it need them: oceanCounties.
let oceanCounties = false;
const countyless = p => !oceanCounties && !!p && isOcean(p.terrain || '');
// terrain types by their path in colony files, with the ground each is found on (the Terrain tab)
let KNOWN = new Map();
const isOcean = t => /[_.\/](Deep)?Ocean$/.test(t) || /^(Deep)?Ocean$/.test((KNOWN.get(t) || {}).ground || '');

const DEFAULT_STATE_ID = '00000000000000000000000000000000';

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function setField(w, h) {
  W = w; H = h; N = W * H;
  vec = new Float32Array(N * 3); area = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    const lat = Math.PI / 2 - (y + 0.5) / H * Math.PI, cl = Math.cos(lat), sl = Math.sin(lat);
    for (let x = 0; x < W; x++) {
      const lon = (x + 0.5) / W * 2 * Math.PI, i = y * W + x;
      vec[i * 3] = cl * Math.cos(lon); vec[i * 3 + 1] = sl; vec[i * 3 + 2] = cl * Math.sin(lon);
      area[i] = cl;
    }
  }
  county = new Int32Array(N).fill(-1);
  ovLab = new Int32Array(N * 2);
}
let ovLab = null;

function provColor(id) {
  const h = (id * 0.618033988749895 + 0.13) % 1, s = 0.62, l = 0.52;
  const f = n => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}
const colorOf = p => { const t = byTerrain && KNOWN.get(p.terrain); return t ? [1, 3, 5].map(i => parseInt(t.color.slice(i, i + 2), 16)) : byTerrain ? [90, 90, 90] : p.color; };
let byTerrain = false;
const newProv = (extra) => { const id = provinces.length; provinces.push(Object.assign({ id, name: '', terrain: '', color: provColor(id), deposits: [], state: null }, extra || {})); return id; };
const newCounty = (prov, seed) => { const id = counties.length; counties.push({ id, prov, seed: seed || [1, 0, 0] }); return id; };
const provOfCounty = c => (c >= 0 && counties[c]) ? counties[c].prov : -1;
const provAt = i => provOfCounty(county[i]);
// 4-neighbours with the equirectangular seam wrap, plus the pole crossing: along the top and
// bottom rows, pixel x touches pixel x+W/2 across the pole.
function nb4(i, x, y) {
  const a = [y * W + (x + 1) % W, y * W + (x - 1 + W) % W, y > 0 ? i - W : y * W + (x + W / 2) % W, y < H - 1 ? i + W : y * W + (x + W / 2) % W];
  return a;
}

// ---------------- undo ----------------
function snapshot() { return { county: county.slice(), counties: JSON.stringify(counties), provinces: JSON.stringify(provinces), W, H }; }
function restore(s) {
  if (s.W !== W || s.H !== H) setField(s.W, s.H);
  genMask = null; county = s.county.slice(); counties = JSON.parse(s.counties); provinces = JSON.parse(s.provinces);
  changed();
}
function push() { genMask = null; undoStack.push(snapshot()); if (undoStack.length > 60) undoStack.shift(); redoStack = []; }
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); status('Undo'); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); status('Redo'); }

// ---------------- derived data ----------------
function derive() {
  if (derived) return derived;
  const C = counties.length;
  const cArea = new Float64Array(C), cSum = new Float64Array(C * 3), cPix = new Int32Array(C);
  const adj = new Map(); // county -> Map(neighbor -> shared edge count)
  const addAdj = (a, b) => {
    let m = adj.get(a); if (!m) adj.set(a, m = new Map()); m.set(b, (m.get(b) || 0) + 1);
    let n = adj.get(b); if (!n) adj.set(b, n = new Map()); n.set(a, (n.get(a) || 0) + 1);
  };
  let unassigned = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, c = county[i];
    if (c < 0) { unassigned++; continue; }
    const w = area[i]; cArea[c] += w; cPix[c]++;
    cSum[c * 3] += vec[i * 3] * w; cSum[c * 3 + 1] += vec[i * 3 + 1] * w; cSum[c * 3 + 2] += vec[i * 3 + 2] * w;
    const r = y * W + (x + 1) % W; if (county[r] !== c && county[r] >= 0) addAdj(c, county[r]);
    if (y + 1 < H) { const d = i + W; if (county[d] !== c && county[d] >= 0) addAdj(c, county[d]); }
    if ((y === 0 || y === H - 1) && x < W / 2) { const o = y * W + x + W / 2; if (county[o] !== c && county[o] >= 0) addAdj(c, county[o]); }
  }
  const cCent = new Float64Array(C * 3);
  for (let c = 0; c < C; c++) {
    const l = Math.hypot(cSum[c * 3], cSum[c * 3 + 1], cSum[c * 3 + 2]) || 1;
    cCent[c * 3] = cSum[c * 3] / l; cCent[c * 3 + 1] = cSum[c * 3 + 1] / l; cCent[c * 3 + 2] = cSum[c * 3 + 2] / l;
    if (counties[c] && cPix[c]) counties[c].seed = [cCent[c * 3], cCent[c * 3 + 1], cCent[c * 3 + 2]];
  }
  const P = provinces.length, pArea = new Float64Array(P), pSum = new Float64Array(P * 3), pCounties = Array.from({ length: P }, () => []);
  let totalArea = 0;
  for (let c = 0; c < C; c++) {
    if (!counties[c] || !cPix[c]) continue;
    const p = counties[c].prov; if (p < 0 || !provinces[p]) continue;
    pArea[p] += cArea[c]; pCounties[p].push(c); totalArea += cArea[c];
    for (let k = 0; k < 3; k++) pSum[p * 3 + k] += cSum[c * 3 + k];
  }
  const pAdj = Array.from({ length: P }, () => new Map());
  for (const [a, m] of adj) for (const [b, n] of m) {
    const pa = provOfCounty(a), pb = provOfCounty(b);
    if (pa >= 0 && pb >= 0 && pa !== pb) pAdj[pa].set(pb, (pAdj[pa].get(pb) || 0) + n);
  }
  derived = { C, P, cArea, cPix, cCent, adj, pArea, pSum, pCounties, pAdj, unassigned, totalArea };
  return derived;
}
function vecToUV(x, y, z) {
  let lon = Math.atan2(z, x); if (lon < 0) lon += 2 * Math.PI;
  return [lon / (2 * Math.PI), 0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI];
}
function provCentroid(p) {
  const d = derive(), l = Math.hypot(d.pSum[p * 3], d.pSum[p * 3 + 1], d.pSum[p * 3 + 2]) || 1;
  return [d.pSum[p * 3] / l, d.pSum[p * 3 + 1] / l, d.pSum[p * 3 + 2] / l];
}

let changeTimer = null;
function changed(light) {
  derived = null;
  renderOverlay();
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => { refreshPanels(); }, light ? 250 : 0);
}

// ---------------- generation ----------------
// The land/sea map: the regions the layers give the planet (each layer's Region where it covers it), W x H.
async function fetchMask() {
  try {
    const a = window.getRegions ? window.getRegions(W) : null;
    return a && a.length === N ? a : null;
  } catch (e) { return null; }
}
const isWater = c => c === 2 || c === 3 || c === 5 || c === 6;

const waterMask = m => { const w = new Uint8Array(N); for (let i = 0; i < N; i++) w[i] = isWater(m[i]) ? 1 : 0; return w; };

// the planet's ground at the field's size: mountain share (its regions or the generator's, also under ice) and the
// generator's cover (null on planets made of plain layers)
function readGround() {
  let g = null; try { g = window.getGround ? window.getGround() : null; } catch (e) { console.error(e); }
  const mtn = new Float32Array(N), at = new Int32Array(g ? N : 0);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    if (g) { at[i] = Math.floor((y + 0.5) / H * g.H) * g.W + Math.floor((x + 0.5) / W * g.W); mtn[i] = g.mtn[at[i]]; }
    if (cls && cls[i] === 1) mtn[i] = 1;
  }
  return { mtn, at, cover: g };
}
const kindMap = (water, mtn) => water.map((w, i) => w ? 1 : mtn[i] > 0.5 ? 2 : 0);

// The bodies the provinces fill: connected land or water, as {of: body per pixel, water: [0|1], area: [share of the
// surface], n}. A lake or island smaller than minShare can't hold a province, so it joins what surrounds it, smallest
// first; past maxBodies the next smallest go too, so the number of provinces holds.
function bodies(water, minShare, maxBodies) {
  const of = new Int32Array(N).fill(-1), ar = [], wet = [], nbs = [];
  let tot = 0;
  for (let s = 0; s < N; s++) {
    if (of[s] >= 0) continue;
    const id = ar.length, list = [s]; of[s] = id; let a = 0;
    for (let k = 0; k < list.length; k++) {
      const i = list[k]; a += area[i];
      for (const j of nb4(i, i % W, (i / W) | 0)) if (of[j] < 0 && water[j] === water[s]) { of[j] = id; list.push(j); }
    }
    ar.push(a); wet.push(water[s]); nbs.push(new Set()); tot += a;
  }
  for (let i = 0; i < N; i++) for (const j of nb4(i, i % W, (i / W) | 0)) if (of[j] !== of[i]) { nbs[of[i]].add(of[j]); nbs[of[j]].add(of[i]); }
  const into = ar.map((_, k) => k), live = new Set(into);
  while (live.size > 1) {
    let s = -1; for (const k of live) if (s < 0 || ar[k] < ar[s]) s = k;
    if (ar[s] / tot >= minShare && live.size <= maxBodies) break;
    // everything around it is of the other kind: it and all its neighbours become one body
    const around = [...nbs[s]]; let t = around[0]; for (const k of around) if (ar[k] > ar[t]) t = k;
    for (const k of [s, ...around]) {
      if (k === t) continue;
      ar[t] += ar[k]; into[k] = t; live.delete(k);
      for (const q of nbs[k]) { nbs[q].delete(k); if (q !== t) { nbs[q].add(t); nbs[t].add(q); } }
    }
    nbs[t].delete(t);
  }
  const root = k => { while (into[k] !== k) k = into[k]; return k; };
  const ids = [...live], num = new Map(ids.map((k, n) => [k, n]));
  for (let i = 0; i < N; i++) of[i] = num.get(root(of[i]));
  return { of, water: ids.map(k => wet[k]), area: ids.map(k => ar[k] / tot), n: ids.length };
}
// n shared out by weight, at least min[k] each
function share(n, weights, min) {
  const out = min.slice(); let left = n - out.reduce((a, b) => a + b, 0);
  while (left-- > 0) { let b = 0; for (let k = 1; k < out.length; k++) if (weights[k] / out[k] > weights[b] / out[b]) b = k; out[b]++; }
  return out;
}

// each pixel's nearest seed in its own body
function assignNearest(seeds, seedBody, B) {
  const byBody = Array.from({ length: B.n }, () => []);
  seedBody.forEach((b, s) => byBody[b].push(s));
  const out = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const px = vec[i * 3], py = vec[i * 3 + 1], pz = vec[i * 3 + 2];
    let best = -1, bd = -2;
    for (const s of byBody[B.of[i]]) {
      const d = px * seeds[s * 3] + py * seeds[s * 3 + 1] + pz * seeds[s * 3 + 2];
      if (d > bd) { bd = d; best = s; }
    }
    out[i] = best;
  }
  return out;
}

// a water province is this many times the size of a land one, so it holds that many times the counties
const WATER_SIZE = 1.75;
// Fractal jittered Voronoi (boristhebrave.com/2026/08/29/fractal-jittered-voronoi-partitions), on the sphere: ever finer
// layers of jittered points, each point in the county of the nearest point of the layer above, the seeds being the first
// layer; a pixel is in the county of the nearest point of the last. Points only look to their own body, so counties stay
// on their side of the coast. detail (0..1) is the first layer's spacing, against the article's half of a county's: the
// size of the largest wiggles.
function assignFractal(seeds, seedBody, B, seed, detail) {
  const px = 2 * Math.PI / W, step = Math.sqrt(4 * Math.PI / seedBody.length) / 2 * detail;
  if (step < px) return assignNearest(seeds, seedBody, B);
  const byBody = Array.from({ length: B.n }, () => []); seedBody.forEach((b, s) => byBody[b].push(s));
  const nearestSeed = (x, y, z, b) => { let best = -1, bd = -2; for (const s of byBody[b]) { const d = x * seeds[s * 3] + y * seeds[s * 3 + 1] + z * seeds[s * 3 + 2]; if (d > bd) { bd = d; best = s; } } return best; };
  // a layer: rows of latitude, each cut into cells about as wide as it is high, one point in each
  let up = null;
  const nearest = (L, x, y, z, b) => {
    const row = Math.min(L.rows - 1, Math.floor((0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI) * L.rows));
    let lon = Math.atan2(z, x) / (2 * Math.PI); if (lon < 0) lon += 1;
    let best = -1, bd = -2;
    for (let r = Math.max(0, row - 2); r <= Math.min(L.rows - 1, row + 2); r++) {
      const n = L.count[r], c = Math.floor(lon * n), all = n <= 7;   // near a pole: the whole row
      for (let k = all ? 0 : -2; k <= (all ? n - 1 : 2); k++) {
        const i = L.first[r] + (all ? k : ((c + k) % n + n) % n); if (L.body[i] !== b) continue;
        const d = x * L.pos[i * 3] + y * L.pos[i * 3 + 1] + z * L.pos[i * 3 + 2]; if (d > bd) { bd = d; best = i; }
      }
    }
    return best < 0 ? nearestSeed(x, y, z, b) : L.root[best];
  };
  for (let s = step, k = 0; s >= px; s /= 2, k++) {
    const R = rng(seed + 7919 * (k + 1)), rows = Math.max(3, Math.round(Math.PI / s)), first = [], count = []; let n = 0;
    for (let r = 0; r < rows; r++) { first.push(n); count.push(Math.max(3, Math.round(2 * rows * Math.sin((r + 0.5) / rows * Math.PI)))); n += count[r]; }
    const L = { rows, first, count, pos: new Float64Array(n * 3), body: new Int32Array(n), root: new Int32Array(n) };
    for (let r = 0, i = 0; r < rows; r++) for (let c = 0; c < count[r]; c++, i++) {
      const v = (r + R()) / rows, u = (c + R()) / count[r], sl = Math.sin(v * Math.PI);
      const x = sl * Math.cos(2 * Math.PI * u), y = Math.cos(v * Math.PI), z = sl * Math.sin(2 * Math.PI * u);
      L.pos[i * 3] = x; L.pos[i * 3 + 1] = y; L.pos[i * 3 + 2] = z;
      L.body[i] = B.of[Math.min(H - 1, Math.floor(v * H)) * W + Math.min(W - 1, Math.floor(u * W))];
      L.root[i] = up ? nearest(up, x, y, z, L.body[i]) : nearestSeed(x, y, z, L.body[i]);
    }
    up = L;
  }
  const out = new Int32Array(N);
  for (let i = 0; i < N; i++) out[i] = nearest(up, vec[i * 3], vec[i * 3 + 1], vec[i * 3 + 2], B.of[i]);
  return out;
}

let generating = null;
function generate() { return generating || (generating = doGenerate().finally(() => { generating = null; })); }
async function doGenerate() {
  const nP = Math.max(1, +$('pgProvinces').value | 0);
  const seed = +$('pgSeed').value | 0, lloyd = +$('pgLloyd').value | 0, aware = $('pgAware').checked;
  const minShare = Math.max(0, +$('pgMinBody').value || 0) / 100;
  const fw = +$('pgSize').value;
  push();
  status('Generating…');
  await new Promise(r => setTimeout(r, 10));
  if (fw !== W) setField(fw, fw / 2);
  cls = aware ? await fetchMask() : null;
  const R = rng(seed), mask = cls ? waterMask(cls) : new Uint8Array(N), ground = readGround();
  const B = bodies(mask, minShare, Math.max(2, Math.round(nP / 3)));
  // provinces by each body's area, water's counting for less; then counties by area alone, so they're all about one size
  const provsOf = share(nP, B.area.map((a, b) => B.water[b] ? a / WATER_SIZE : a), new Array(B.n).fill(1)), nC = Math.max(provsOf.reduce((a, b) => a + b, 0), +$('pgCounties').value | 0);
  const countiesOf = share(nC, B.area, provsOf);
  // county seeds: pixels of the body, by area
  const seeds = new Float64Array(nC * 3), seedBody = [];
  const cum = B.area.map(() => []), pix = B.area.map(() => []);
  for (let i = 0; i < N; i++) { const b = B.of[i], c = cum[b]; pix[b].push(i); c.push((c.length ? c[c.length - 1] : 0) + area[i]); }
  for (let b = 0; b < B.n; b++) {
    const used = new Set(), c = cum[b];
    for (let k = 0; k < countiesOf[b]; k++) {
      let i = 0;
      for (let tries = 0; tries < 50; tries++) {
        const t = R() * c[c.length - 1]; let lo = 0, hi = c.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < t) lo = m + 1; else hi = m; }
        i = pix[b][lo]; if (!used.has(i)) break;
      }
      used.add(i);
      for (let j = 0; j < 3; j++) seeds[seedBody.length * 3 + j] = vec[i * 3 + j];
      seedBody.push(b);
    }
  }
  let asg = assignNearest(seeds, seedBody, B);
  for (let it = 0; it < lloyd; it++) {
    const sum = new Float64Array(nC * 3);
    for (let i = 0; i < N; i++) { const s = asg[i], w = area[i]; sum[s * 3] += vec[i * 3] * w; sum[s * 3 + 1] += vec[i * 3 + 1] * w; sum[s * 3 + 2] += vec[i * 3 + 2] * w; }
    for (let s = 0; s < nC; s++) { const l = Math.hypot(sum[s * 3], sum[s * 3 + 1], sum[s * 3 + 2]); if (l > 0) { seeds[s * 3] = sum[s * 3] / l; seeds[s * 3 + 1] = sum[s * 3 + 1] / l; seeds[s * 3 + 2] = sum[s * 3 + 2] / l; } }
    asg = assignNearest(seeds, seedBody, B);
  }
  asg = assignFractal(seeds, seedBody, B, seed, Math.max(0, Math.min(1, +$('pgDetail').value || 0)));
  counties = []; provinces = [];
  for (let s = 0; s < nC; s++) { const c = newCounty(-1, [seeds[s * 3], seeds[s * 3 + 1], seeds[s * 3 + 2]]); counties[c].body = seedBody[s]; }
  county = asg;
  derived = null;
  for (let k = 0; k < 20 && fixCountyFragments(B.of) > 0; k++);
  dropEmptyCounties();
  clusterProvinces(provsOf, R);
  dropEmpty();
  const wetProv = provinces.map(() => 0), lake = provinces.map(() => 0);
  for (const c of counties) if (c) { wetProv[c.prov] = B.water[c.body]; lake[c.prov] = B.water[c.body] && B.area[c.body] < 0.01 ? 1 : 0; delete c.body; }
  genKinds = cls ? { wet: wetProv, lake } : null;
  autoTerrain(false, genKinds, ground);
  selProv = -1; selCounty = -1;
  genMask = kindMap(mask, ground.mtn);
  changed();
  const live = provinces.filter(Boolean), nW = live.filter(p => wetProv[p.id]).length;
  status(`Generated ${gameCounties()} counties → ${live.length} provinces` + (cls ? ` (${live.length - nW} land, ${nW} water)` : ''));
}

// The planet changed: a layout nobody has edited follows its new coastline, mountains and climate; an edited or loaded one is kept.
async function followPlanet() {
  if (!PV.active || generating || !genMask || !$('pgAware').checked) return;
  const m = await fetchMask(); if (!m || !genMask || genMask.length !== N) return;
  cls = m; const ground = readGround(), w = kindMap(waterMask(m), ground.mtn); let diff = 0, tot = 0;
  for (let i = 0; i < N; i++) { tot += area[i]; if (w[i] !== genMask[i]) diff += area[i]; }
  if (diff / tot > 0.002) { await generate(); return; }
  const before = provinces.map(p => p && p.terrain).join(); autoTerrain(false, genKinds, ground);
  if (provinces.map(p => p && p.terrain).join() !== before) changed();
}

// provsOf: how many provinces each body gets. They grow over the body's counties, evenly by area.
function clusterProvinces(provsOf, R) {
  const d = derive();
  const lists = provsOf.map(() => []);
  for (const c of counties) if (c && d.cPix[c.id] > 0) lists[c.body].push(c.id);
  const cent = c => [d.cCent[c * 3], d.cCent[c * 3 + 1], d.cCent[c * 3 + 2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  lists.forEach((list, body) => {
    if (!list.length) return;
    // farthest-point seeds
    const seedsC = [list[Math.floor(R() * list.length)]];
    while (seedsC.length < Math.min(provsOf[body], list.length)) {
      let best = -1, bd = 3;
      for (const c of list) { if (seedsC.includes(c)) continue; let m = -2; for (const s of seedsC) m = Math.max(m, dot(cent(c), cent(s))); if (m < bd) { bd = m; best = c; } }
      seedsC.push(best);
    }
    const pids = seedsC.map(s => { const p = newProv(); counties[s].prov = p; return p; });
    const pa = new Map(pids.map((p, j) => [p, d.cArea[seedsC[j]]]));
    const pc = new Map(pids.map((p, j) => [p, cent(seedsC[j])]));
    const inList = new Set(list);
    let remaining = list.length - seedsC.length;
    const stuck = new Set();
    while (remaining > 0) {
      let bestP = -1, ba = Infinity;
      for (const p of pids) if (!stuck.has(p) && pa.get(p) < ba) { ba = pa.get(p); bestP = p; }
      if (bestP < 0) break;
      let pick = -1, pd = -2;
      for (const c of list) if (counties[c].prov === bestP) {
        const m = d.adj.get(c); if (!m) continue;
        for (const nb of m.keys()) if (inList.has(nb) && counties[nb].prov < 0) { const v = dot(cent(nb), pc.get(bestP)); if (v > pd) { pd = v; pick = nb; } }
      }
      if (pick < 0) { stuck.add(bestP); continue; }
      counties[pick].prov = bestP; pa.set(bestP, pa.get(bestP) + d.cArea[pick]); remaining--;
    }
    for (const c of list) if (counties[c].prov < 0) counties[c].prov = pids[0];
  });
  derived = null;
}

const liveCounties = () => { const d = derive(); return counties.filter(c => c && d.cPix[c.id] > 0).length; };
const gameCounties = () => { const d = derive(); return counties.filter(c => c && d.cPix[c.id] > 0 && !countyless(provinces[c.prov])).length; };
const liveProvinces = () => { const d = derive(); return provinces.filter(p => p && d.pCounties[p.id].length).length; };
function dropEmptyCounties() { const d = derive(); for (const c of counties) if (c && !d.cPix[c.id]) counties[c.id] = null; derived = null; }
function dropEmpty() {
  dropEmptyCounties();
  const d = derive();
  for (const p of provinces) if (p && !d.pCounties[p.id].length) provinces[p.id] = null;
  derived = null;
}

// ---------------- terrain ----------------
function terrainPath(name) { return TERRAINS.find(t => t.endsWith('DA_Terrain_' + name)) || ''; }
// A land province's terrain from the ground under it: g has its shares of mountain ground, trees, wetland, grass, bare
// ground and snow, and its mean temperature. Snowfields and tundra are Plains: the game has no frozen terrain.
function landTerrain(g) {
  if (g.mtn > 0.35) return 'Mountain';
  if (g.mtn > 0.25) return 'Hills';
  if (g.wet > 0.08) return 'Marsh';
  if (g.trees > 0.3 && g.trees >= g.bare) return g.T > 19 && g.trees > 0.45 ? 'Jungle' : 'Forests';
  if (g.bare > 0.45 && (g.T > 5 || g.lifeless)) return 'Desert';
  return 'Plains';
}
// A terrain set's pick for a province: its terrain found on that ground, or on the nearest ground it has one for; of
// several, by weight. Those found anywhere are scattered over the land by their share. null: the set has nothing for it
// (a sea, and no water in the set), so it gets what it would without a set.
const NEAR = { Snow: ['Plains', 'Hills'], Jungle: ['Forests', 'Marsh', 'Plains'], Forests: ['Jungle', 'Plains'], Marsh: ['Plains', 'Forests', 'Jungle'], Desert: ['Plains', 'Hills'], Hills: ['Mountain', 'Plains', 'Desert'],
  Mountain: ['Hills', 'Desert'], Plains: ['Forests', 'Desert', 'Hills'], Lava: ['Ocean', 'DeepOcean', 'Lake'], Lake: ['Ocean', 'DeepOcean'], Ocean: ['DeepOcean', 'Lake'], DeepOcean: ['Ocean', 'Lake'] };
const WET = ['Lake', 'Ocean', 'DeepOcean', 'Lava'];
function setPicker() {
  const T = window.TERRAIN, set = T && T.info.sets.find(s => s.rel === T.planetSet()); if (!set) return null;
  const all = set.entries.map(e => { const path = T.gamePath(e.terrain); return { path, w: e.weight, g: (KNOWN.get(path) || {}).ground }; }).filter(e => e.w > 0 && e.g);
  const land = all.filter(e => !WET.includes(e.g)), any = land.filter(e => e.g === 'Anywhere'), sum = l => l.reduce((a, e) => a + e.w, 0);
  const roll = (l, r) => { r *= sum(l); for (const e of l) if ((r -= e.w) < 0) return e.path; return l.length ? l[l.length - 1].path : null; };
  return (kind, r1, r2) => {   // kind '': land of no known ground
    const wet = WET.includes(kind);
    if (!wet && any.length && r1 < sum(any) / sum(land)) return roll(any, r2);
    for (const g of kind ? [kind, ...(NEAR[kind] || [])] : []) { const l = all.filter(e => e.g === g); if (l.length) return roll(l, r2); }
    return wet ? null : roll(land.some(e => e.g !== 'Anywhere') ? land.filter(e => e.g !== 'Anywhere') : land, r2);
  };
}
// kinds: which provinces are water, and which of those lakes, when generate() knows; else from the planet under them.
// Planets made of plain layers have no climate: their land that isn't mountain goes by the template's name.
function autoTerrain(onlyEmpty, kinds, ground) {
  if (!cls || cls.length !== N) { const a = window.getRegions ? window.getRegions(W) : null; cls = a && a.length === N ? a : null; }
  ground = ground || readGround();
  const d = derive(), biome = (window.getBiome ? window.getBiome() : '') || '', cover = ground.cover;
  const R = rng((+$('pgSeed').value | 0) + 99), R2 = rng((+$('pgSeed').value | 0) + 177), fromSet = setPicker();
  const landPick = () => {
    const pick = arr => arr[Math.floor(R() * arr.length)];
    if (/Desert/.test(biome)) return pick(['Desert', 'Desert', 'Desert', 'Hills']);
    if (/Arid/.test(biome)) return pick(['Desert', 'Plains', 'Hills', 'Desert']);
    if (/Jungle/.test(biome)) return pick(['Jungle', 'Jungle', 'Marsh', 'Forests']);
    if (/Barren|Rocky/.test(biome)) return pick(['Hills', 'Hills', 'Plains', 'Subterranean']);
    if (/Volcanic/.test(biome)) return pick(['Hills', 'Hills', 'Plains']);
    if (/Frozen|Tundra/.test(biome)) return pick(['Plains', 'Hills', 'Forests']);
    if (/Gas/.test(biome)) return pick(['Plains']);
    return pick(['Plains', 'Forests', 'Forests', 'Hills', 'Marsh', 'Plains']);
  };
  // each province's area by region, and its land's ground
  const KEYS = ['trees', 'wet', 'grass', 'bare', 'snow', 'T'], sum = provinces.map(() => ({ hist: [0, 0, 0, 0, 0, 0, 0], tot: 0, land: 0, mtn: 0, trees: 0, wet: 0, grass: 0, bare: 0, snow: 0, T: 0 }));
  for (let i = 0; i < N; i++) {
    const s = sum[provAt(i)]; if (!s) continue;
    const w = area[i], k = cls ? cls[i] : 0; s.hist[k] += w; s.tot += w;
    if (isWater(k)) continue;
    s.land += w; s.mtn += ground.mtn[i] * w;
    if (cover) for (const q of KEYS) s[q] += cover[q][ground.at[i]] * w;
  }
  const lifeless = !!cover && !sum.some(s => s.trees + s.grass + s.wet > 0);
  for (const p of provinces) {
    if (!p) continue;
    const random = landPick(), r1 = R2(), r2 = R2(); if (onlyEmpty && p.terrain) continue;
    const s = sum[p.id], hist = s.hist, tot = s.tot || 1, g = { lifeless };
    for (const q of ['mtn', ...KEYS]) g[q] = s[q] / (s.land || 1);
    const water = kinds ? kinds.wet[p.id] : (hist[2] + hist[3] + hist[5] + hist[6]) / tot;
    let name, kind;
    if (hist[5] / tot > 0.5) kind = 'Lava', name = TERRAINS.some(t => /DA_Terrain_Lava/.test(t)) ? 'Lava' : 'Ocean';
    else if (water > 0.5) {
      const small = kinds ? kinds.lake[p.id] : d.pArea[p.id] / (d.totalArea || 1) < 0.006 && ![...d.pAdj[p.id].keys()].some(q => { const pq = provinces[q]; return pq && isOcean(pq.terrain || ''); });
      name = small ? 'Lake' : hist[3] > hist[2] + hist[6] ? 'DeepOcean' : 'Ocean';
    } else { name = cover || g.mtn > 0.25 ? landTerrain(g) : random; }
    if (!kind) kind = water > 0.5 ? name : g.mtn <= 0.25 && (g.snow > 0.5 || hist[4] / (s.land || 1) > 0.5) ? 'Snow' : cover || g.mtn > 0.25 ? name : '';
    p.terrain = (fromSet && fromSet(kind, r1, r2)) || terrainPath(name) || p.terrain;
  }
}

// ---------------- editing operations ----------------
// within: a body per pixel (generate): stray pieces stay on their side of the coast
function fixCountyFragments(within) {
  // 1) fill unassigned pixels from nearest assigned neighbour (multi-source BFS)
  let q = [];
  for (let i = 0; i < N; i++) if (county[i] >= 0) { const x = i % W, y = (i / W) | 0; const nb = nb4(i, x, y); if (nb.some(j => j >= 0 && county[j] < 0)) q.push(i); }
  while (q.length) {
    const nq = [];
    for (const i of q) { const x = i % W, y = (i / W) | 0; for (const j of nb4(i, x, y)) if (j >= 0 && county[j] < 0) { county[j] = county[i]; nq.push(j); } }
    q = nq;
  }
  // 2) keep each county's largest connected piece; give stray pieces to their dominant neighbour
  const label = new Int32Array(N).fill(-1); const comps = [];
  for (let s = 0; s < N; s++) {
    if (label[s] >= 0 || county[s] < 0) continue;
    const c = county[s], id = comps.length, list = [s]; label[s] = id;
    for (let k = 0; k < list.length; k++) {
      const i = list[k], x = i % W, y = (i / W) | 0;
      for (const j of nb4(i, x, y)) if (j >= 0 && label[j] < 0 && county[j] === c) { label[j] = id; list.push(j); }
    }
    comps.push({ c, list });
  }
  const largest = new Map();
  for (const cp of comps) { const b = largest.get(cp.c); if (!b || cp.list.length > b.list.length) largest.set(cp.c, cp); }
  let moved = 0;
  for (const cp of comps) {
    if (largest.get(cp.c) === cp) continue;
    const votes = new Map();
    for (const i of cp.list) { const x = i % W, y = (i / W) | 0; for (const j of nb4(i, x, y)) if (j >= 0 && county[j] !== cp.c && county[j] >= 0 && (!within || within[j] === within[i])) votes.set(county[j], (votes.get(county[j]) || 0) + 1); }
    let best = -1, bv = 0; for (const [k, v] of votes) if (v > bv) { bv = v; best = k; }
    if (best >= 0) { for (const i of cp.list) county[i] = best; moved += cp.list.length; }
  }
  derived = null;
  return moved;
}
function fixProvinceFragments() {
  const d = derive(); let moved = 0;
  for (const p of provinces) {
    if (!p) continue;
    const list = d.pCounties[p.id]; if (list.length < 2) continue;
    const set = new Set(list), seen = new Set(), parts = [];
    for (const c of list) {
      if (seen.has(c)) continue;
      const part = [c]; seen.add(c);
      for (let k = 0; k < part.length; k++) { const m = d.adj.get(part[k]); if (m) for (const nb of m.keys()) if (set.has(nb) && !seen.has(nb)) { seen.add(nb); part.push(nb); } }
      parts.push(part);
    }
    if (parts.length < 2) continue;
    parts.sort((a, b) => b.reduce((s, c) => s + d.cArea[c], 0) - a.reduce((s, c) => s + d.cArea[c], 0));
    for (const part of parts.slice(1)) {
      const votes = new Map();
      for (const c of part) { const m = d.adj.get(c); if (m) for (const [nb, n] of m) { const q = provOfCounty(nb); if (q !== p.id && q >= 0) votes.set(q, (votes.get(q) || 0) + n); } }
      let best = -1, bv = 0; for (const [k, v] of votes) if (v > bv) { bv = v; best = k; }
      if (best >= 0) { for (const c of part) counties[c].prov = best; moved += part.length; }
    }
  }
  derived = null;
  return moved;
}
function smoothBorders(iters, onlyProv) {
  for (let it = 0; it < iters; it++) {
    const out = county.slice();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, c = county[i];
      const cnt = new Map();
      for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= H) continue; for (let dx = -1; dx <= 1; dx++) { const j = yy * W + (x + dx + W) % W; cnt.set(county[j], (cnt.get(county[j]) || 0) + 1); } }
      let best = c, bv = cnt.get(c) || 0; for (const [k, v] of cnt) if (v > bv) { bv = v; best = k; }
      if (best !== c && bv >= 5 && best >= 0) {
        if (onlyProv >= 0 && provOfCounty(c) !== onlyProv && provOfCounty(best) !== onlyProv) continue;
        out[i] = best;
      }
    }
    county = out;
  }
  derived = null;
}

function nearestCountyOf(list, i) {
  let best = list[0].id, bd = -2; const px = vec[i * 3], py = vec[i * 3 + 1], pz = vec[i * 3 + 2];
  for (const c of list) { const d = px * c.seed[0] + py * c.seed[1] + pz * c.seed[2]; if (d > bd) { bd = d; best = c.id; } }
  return best;
}

// stroke state for brush / lasso
let stroke = null;
function beginStroke(i) {
  push();
  derive(); // refresh seeds
  const tgtP = targetMode === 'province' ? selProv : provOfCounty(selCounty);
  const tgtC = targetMode === 'county' ? selCounty : -1;
  const list = tgtP >= 0 ? counties.filter(c => c && c.prov === tgtP && derived.cPix[c.id] > 0) : [];
  stroke = { tgtP, tgtC, list, protect: null };
  return (targetMode === 'county' ? tgtC >= 0 : (tgtP >= 0 && list.length > 0));
}
function assignPixel(i) {
  const cur = county[i];
  if (targetMode === 'county') {
    if (cur === stroke.tgtC) return;
    if (protect) { if (stroke.protect === null) stroke.protect = cur; if (cur !== stroke.protect) return; }
    county[i] = stroke.tgtC;
  } else {
    const cp = provOfCounty(cur);
    if (cp === stroke.tgtP) return;
    if (protect) { if (stroke.protect === null) stroke.protect = cp; if (cp !== stroke.protect) return; }
    county[i] = nearestCountyOf(stroke.list, i);
  }
}
function paintAt(fx, fy) {
  const xc = Math.floor(((fx % W) + W) % W), yc = Math.max(0, Math.min(H - 1, Math.floor(fy)));
  const ci = yc * W + xc, cx = vec[ci * 3], cy = vec[ci * 3 + 1], cz = vec[ci * 3 + 2];
  const ang = (brushSize / W) * 2 * Math.PI, ca = Math.cos(ang);
  const y0 = Math.max(0, yc - brushSize - 1), y1 = Math.min(H - 1, yc + brushSize + 1);
  for (let y = y0; y <= y1; y++) {
    const lat = Math.PI / 2 - (y + 0.5) / H * Math.PI, cl = Math.max(Math.cos(lat), 1e-3);
    const half = Math.min(W / 2, Math.ceil(brushSize / cl) + 1);
    for (let dx = -half; dx <= half; dx++) {
      const x = ((xc + dx) % W + W) % W, i = y * W + x;
      if (vec[i * 3] * cx + vec[i * 3 + 1] * cy + vec[i * 3 + 2] * cz >= ca) assignPixel(i);
    }
  }
}
function fillPolygon(pts) {
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(H - 1, Math.ceil(maxY)); y++) {
    const sy = y + 0.5, xs = [];
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length];
      if ((a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy)) xs.push(a[0] + (sy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let x = Math.ceil(xs[k] - 0.5); x <= Math.floor(xs[k + 1] - 0.5); x++) assignPixel(y * W + ((x % W) + W) % W);
  }
}
function endStroke() {
  stroke = null;
  const fx = $('pAutoFix') && $('pAutoFix').checked;
  if (fx) { fixCountyFragments(); dropEmptyCounties(); fixProvinceFragments(); }
  dropEmpty();
  changed();
}

function reassignCounty(c) {
  if (c < 0 || selProv < 0 || !counties[c] || counties[c].prov === selProv) return false;
  counties[c].prov = selProv; derived = null; return true;
}
function splitCounty(i, asNewProvince) {
  const c = county[i]; if (c < 0) return;
  push();
  const d = derive();
  const pix = []; for (let j = 0; j < N; j++) if (county[j] === c) pix.push(j);
  if (pix.length < 8) { status('County too small to split'); return; }
  const b = [vec[i * 3], vec[i * 3 + 1], vec[i * 3 + 2]];
  let a = [d.cCent[c * 3], d.cCent[c * 3 + 1], d.cCent[c * 3 + 2]];
  if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.99995) { // clicked on the centre: use farthest pixel as the other seed
    let far = pix[0], fd = 2; for (const j of pix) { const dd = vec[j * 3] * b[0] + vec[j * 3 + 1] * b[1] + vec[j * 3 + 2] * b[2]; if (dd < fd) { fd = dd; far = j; } }
    a = [vec[far * 3], vec[far * 3 + 1], vec[far * 3 + 2]];
  }
  const prov = asNewProvince ? newProv({ terrain: provinces[counties[c].prov] ? provinces[counties[c].prov].terrain : '' }) : counties[c].prov;
  const nc = newCounty(prov, b);
  for (const j of pix) { const da = vec[j * 3] * a[0] + vec[j * 3 + 1] * a[1] + vec[j * 3 + 2] * a[2], db = vec[j * 3] * b[0] + vec[j * 3 + 1] * b[1] + vec[j * 3 + 2] * b[2]; if (db > da) county[j] = nc; }
  derived = null; fixCountyFragments(); dropEmptyCounties(); fixProvinceFragmentsIfAuto(); dropEmpty();
  selCounty = nc; if (asNewProvince) selProv = prov;
  changed(); status(asNewProvince ? 'Split county into a new province' : 'Split county');
}
function mergeProvinceInto(src, dst) {
  if (src < 0 || dst < 0 || src === dst || !provinces[src]) return;
  push();
  for (const c of counties) if (c && c.prov === src) c.prov = dst;
  provinces[src] = null; derived = null; changed(); status(`Merged province ${src} into ${dst}`);
}
function dissolveCounty(c) {
  if (c < 0 || !counties[c]) return;
  const d = derive(); const m = d.adj.get(c);
  if (!m || !m.size) { status('County has no neighbours'); return; }
  push();
  const nbs = [...m.keys()].map(k => counties[k]).filter(Boolean);
  for (let i = 0; i < N; i++) if (county[i] === c) county[i] = nearestCountyOf(nbs, i);
  counties[c] = null; derived = null; fixCountyFragments(); dropEmpty(); selCounty = -1; changed(); status('Dissolved county');
}
function deleteProvince(p) {
  if (p < 0 || !provinces[p]) return;
  const d = derive();
  push();
  for (const c of d.pCounties[p]) {
    const m = d.adj.get(c); if (!m) continue;
    let best = -1, bv = 0; const votes = new Map();
    for (const [nb, n] of m) { const q = provOfCounty(nb); if (q !== p && q >= 0) votes.set(q, (votes.get(q) || 0) + n); }
    for (const [k, v] of votes) if (v > bv) { bv = v; best = k; }
    if (best >= 0) counties[c].prov = best;
  }
  derived = null; fixProvinceFragments(); dropEmpty(); selProv = -1; changed(); status('Deleted province ' + p);
}
function provinceFromCounty(c) {
  if (c < 0 || !counties[c]) return;
  push();
  const old = counties[c].prov;
  const p = newProv({ terrain: provinces[old] ? provinces[old].terrain : '' });
  counties[c].prov = p; derived = null; selProv = p; dropEmpty(); changed(); status('New province ' + p);
}

// ---------------- validation ----------------
function validate() {
  const d = derive(), issues = [];
  const nC = gameCounties(), nP = liveProvinces();
  // the counties rule is for a whole surface: scaled to the part that has counties
  const withC = provinces.filter(p => p && d.pCounties[p.id].length && !countyless(p)), part = withC.reduce((s, p) => s + d.pArea[p.id], 0) / (d.totalArea || 1);
  const cMin = Math.floor(+$('pvCMin').value * part), cMax = Math.max(Math.ceil(+$('pvCMax').value * part), withC.length), pMin = +$('pvPMin').value, pMax = +$('pvPMax').value;
  if (nC < cMin || nC > cMax) issues.push({ lvl: 'warn', msg: `${nC} counties (rule: ${cMin}–${cMax}${part < 0.999 ? ` for the ${Math.round(part * 100)}% that isn't ocean` : ''})` });
  if (nP < pMin || nP > pMax) issues.push({ lvl: 'warn', msg: `${nP} provinces (rule: ${pMin}–${pMax})` });
  if (d.unassigned) issues.push({ lvl: 'err', msg: `${d.unassigned} unassigned pixels`, fix: 'fix' });
  // county contiguity
  const seen = new Uint8Array(N), pieces = new Map();
  for (let s = 0; s < N; s++) {
    if (seen[s] || county[s] < 0) continue;
    const c = county[s]; pieces.set(c, (pieces.get(c) || 0) + 1);
    const st = [s]; seen[s] = 1;
    while (st.length) { const i = st.pop(), x = i % W, y = (i / W) | 0; for (const j of nb4(i, x, y)) if (j >= 0 && !seen[j] && county[j] === c) { seen[j] = 1; st.push(j); } }
  }
  const badC = [...pieces].filter(([, n]) => n > 1).map(([c]) => c);
  if (badC.length) issues.push({ lvl: 'err', msg: `${badC.length} counties split into pieces`, fix: 'fix', sel: { county: badC[0] } });
  // province contiguity
  for (const p of provinces) {
    if (!p) continue; const list = d.pCounties[p.id]; if (list.length < 2) continue;
    const set = new Set(list), seenC = new Set([list[0]]), st = [list[0]];
    while (st.length) { const m = d.adj.get(st.pop()); if (m) for (const nb of m.keys()) if (set.has(nb) && !seenC.has(nb)) { seenC.add(nb); st.push(nb); } }
    if (seenC.size < list.length) issues.push({ lvl: 'err', msg: `Province ${p.id} is not contiguous`, fix: 'fix', sel: { prov: p.id } });
  }
  const noTerr = provinces.filter(p => p && d.pCounties[p.id].length && !p.terrain);
  if (noTerr.length) issues.push({ lvl: 'warn', msg: `${noTerr.length} provinces have no terrain type`, fix: 'terrain', sel: { prov: noTerr[0].id } });
  const tiny = provinces.filter(p => p && d.pCounties[p.id].length && d.pArea[p.id] / (d.totalArea || 1) < Math.min(0.002, (+$('pgMinBody').value || 0) / 100));
  if (tiny.length) issues.push({ lvl: 'warn', msg: `${tiny.length} very small provinces`, sel: { prov: tiny[0].id } });
  if (loadedBuildings.length) {
    const ex = buildExport(true), map = ex.provMap;
    for (const b of loadedBuildings) for (const op of (b.occupiedProvinces || [])) {
      if (!(op in map)) issues.push({ lvl: 'err', msg: `Building ${b.category || ''} occupies province ${op}, which no longer exists` });
      else if (map[op] !== op) issues.push({ lvl: 'warn', msg: `Building ${b.category || ''}: province ${op} will be renumbered to ${map[op]} (update placedBuildings)` });
    }
  }
  return { issues, nC, nP };
}

// ---------------- export / import ----------------
function buildExport(dry) {
  const d = derive();
  const liveP = provinces.filter(p => p && d.pCounties[p.id].length).sort((a, b) => a.id - b.id);
  const provMap = {}; liveP.forEach((p, k) => provMap[p.id] = k);
  if (dry) return { provMap };
  const liveC = counties.filter(c => c && d.cPix[c.id] > 0 && provMap[c.prov] !== undefined && !countyless(provinces[c.prov])).sort((a, b) => a.id - b.id);
  const cMap = new Int32Array(counties.length).fill(-1); liveC.forEach((c, k) => cMap[c.id] = k);
  const region = new Array(N), cop = new Array(N);
  for (let i = 0; i < N; i++) { const c = county[i]; const cm = c >= 0 ? cMap[c] : -1; cop[i] = cm; region[i] = provMap[provOfCounty(c)] ?? -1; }
  const uv = v => { const [x, y] = vecToUV(v[0], v[1], v[2]); return { x, y }; };
  const provs = liveP.map(p => ({
    provinceIndex: provMap[p.id],
    terrainType: p.terrain || 'None',
    neighborProvinceIndices: [...d.pAdj[p.id].keys()].filter(q => provMap[q] !== undefined).map(q => provMap[q]).sort((a, b) => a - b),
    centroidUV: uv(provCentroid(p.id)),
    deposits: p.deposits || [],
  }));
  const cnts = liveC.map(c => ({ countyIndex: cMap[c.id], centroidUV: uv([d.cCent[c.id * 3], d.cCent[c.id * 3 + 1], d.cCent[c.id * 3 + 2]]), owningProvinceIndex: provMap[c.prov] }));
  const states = liveP.map(p => Object.assign({ occupyingInstanceId: DEFAULT_STATE_ID }, p.state || {}, { provinceIndex: provMap[p.id] }));
  return {
    provMap,
    data: {
      provinceField: { fieldWidth: W, fieldHeight: H, provinces: provs, counties: cnts, bakedVisualTexture: 'None' },
      regionOfPixel: region, countyOfPixel: cop, provinceStates: states,
      _provinceEditor: { tool: 'Planet Studio', version: 1, names: liveP.map(p => p.name || ''), note: 'Editor metadata; ignored by the colony importer.' },
    },
  };
}

function loadFromColony(j) {
  const pf = j.provinceField;
  if (!pf || !pf.fieldWidth) throw new Error('File has no provinceField');
  const w = pf.fieldWidth, h = pf.fieldHeight;
  const cop = (j.countyOfPixel && j.countyOfPixel.length === w * h) ? j.countyOfPixel : null;
  const rop = (j.regionOfPixel && j.regionOfPixel.length === w * h) ? j.regionOfPixel : null;
  if (!cop && !rop) throw new Error('File has no regionOfPixel/countyOfPixel of the right size');
  push();
  setField(w, h); cls = null;
  provinces = []; counties = [];
  const names = (j._provinceEditor && j._provinceEditor.names) || [];
  const maxP = Math.max(-1, ...(pf.provinces || []).map(p => p.provinceIndex), ...(rop ? [Math.max(...rop.slice(0, 1))] : []));
  for (const p of (pf.provinces || [])) {
    while (provinces.length <= p.provinceIndex) provinces.push(null);
    provinces[p.provinceIndex] = { id: p.provinceIndex, name: names[p.provinceIndex] || '', terrain: p.terrainType && p.terrainType !== 'None' ? p.terrainType : '', color: provColor(p.provinceIndex), deposits: p.deposits || [], state: null };
  }
  for (const s of (j.provinceStates || [])) if (provinces[s.provinceIndex]) { const st = Object.assign({}, s); delete st.provinceIndex; provinces[s.provinceIndex].state = st; }
  if (cop) {
    for (const c of (pf.counties || [])) { while (counties.length <= c.countyIndex) counties.push(null); counties[c.countyIndex] = { id: c.countyIndex, prov: c.owningProvinceIndex, seed: [1, 0, 0] }; }
    const cell = new Map();   // a province without counties gets one cell to edit
    for (let i = 0; i < N; i++) {
      let c = cop[i];
      if (c < 0 && rop && rop[i] >= 0) { if (!cell.has(rop[i])) cell.set(rop[i], newCounty(rop[i])); c = cell.get(rop[i]); }
      county[i] = c; if (c >= 0 && !counties[c]) { while (counties.length <= c) counties.push(null); counties[c] = { id: c, prov: rop ? rop[i] : -1, seed: [1, 0, 0] }; } }
  } else {
    for (let i = 0; i < N; i++) { const r = rop[i]; county[i] = r; if (r >= 0 && !counties[r]) { while (counties.length <= r) counties.push(null); counties[r] = { id: r, prov: r, seed: [1, 0, 0] }; } }
  }
  for (const c of counties) if (c && !provinces[c.prov]) { while (provinces.length <= c.prov) provinces.push(null); provinces[c.prov] = { id: c.prov, name: '', terrain: '', color: provColor(c.prov), deposits: [], state: null }; }
  loadedBuildings = j.placedBuildings || [];
  derived = null; selProv = -1; selCounty = -1;
  changed();
  status(`Loaded ${gameCounties()} counties / ${liveProvinces()} provinces (${w}×${h})`);
  void maxP;
}

// ---------------- rendering: overlay ----------------
// Drawn on the GPU at several times the field's size: each pixel's shares of the provinces and counties around it (a
// 4 x 4 kernel) round the field's steps off, and where the two largest are equal is the border, drawn as a thin line.
const OV_FS = `#version 300 es
precision highp float; precision highp int; precision highp isampler2D;
uniform isampler2D lab; uniform sampler2D cols; uniform ivec2 size; uniform float scale, fill, line; uniform int selP, hovP, selC; uniform bool showC;
out vec4 o;
void main() {
  vec2 p = vec2(gl_FragCoord.x, float(size.y) * scale - gl_FragCoord.y) / scale; ivec2 b = ivec2(floor(p - 0.5)) - 1;
  ivec2 l[16]; vec3 w[16]; bool one = true;
  for (int k = 0; k < 16; k++) {
    ivec2 q = b + ivec2(k & 3, k >> 2); vec2 d = p - vec2(q) - 0.5;
    float t = max(0.0, 1.0 - dot(d, d) / 4.0); w[k] = vec3(t * t, -t * d);   // the weight and its gradient
    q.y = clamp(q.y, 0, size.y - 1); q.x = (q.x + size.x) % size.x; l[k] = texelFetch(lab, q, 0).xy;
    if (l[k] != l[0]) one = false;
  }
  ivec2 me = l[0]; float dP = 1e3, dC = 1e3; int other = -9;
  if (!one) {
    vec3 A = vec3(-1), B = vec3(-1);
    for (int i = 0; i < 16; i++) {
      bool seen = false; vec3 s = vec3(0);
      for (int j = 0; j < 16; j++) if (l[j].y == l[i].y) { if (j < i) { seen = true; break; } s += w[j]; }
      if (seen) continue;
      if (s.x > A.x) { B = A; other = me.y; if (A.x < 0.0) other = -9; A = s; me = l[i]; } else if (s.x > B.x) { B = s; other = l[i].y; }
    }
    if (B.x >= 0.0) dP = (A.x - B.x) / max(length(A.yz - B.yz), 1e-4);
    A = vec3(-1); B = vec3(-1); int P = me.y;
    for (int i = 0; i < 16; i++) {
      if (l[i].y != P) continue;
      bool seen = false; vec3 s = vec3(0);
      for (int j = 0; j < 16; j++) if (l[j] == l[i]) { if (j < i) { seen = true; break; } s += w[j]; }
      if (seen) continue;
      if (s.x > A.x) { B = A; A = s; me = l[i]; } else if (s.x > B.x) B = s;
    }
    if (B.x >= 0.0) dC = (A.x - B.x) / max(length(A.yz - B.yz), 1e-4);
  }
  vec4 c = me.y < 0 ? vec4(0) : texelFetch(cols, ivec2(me.y & 1023, me.y >> 10), 0);
  float al = fill; vec3 col = c.rgb;
  if (c.a == 0.0) { bool s = ((int(p.x) + int(p.y)) >> 2 & 1) == 1; col = s ? vec3(1, 0, 1) : vec3(0.47, 0, 0.47); al = 0.78; }
  else {
    if (me.y == selP) { al = min(1.0, al + 0.27); col = col * 0.6 + vec3(0.4, 0.376, 0.157); } else if (me.y == hovP) al = min(1.0, al + 0.18);
    if (me.x == selC) { al = min(1.0, al + 0.24); col = col * 0.5 + 0.5; }
    float aa = 0.6 / scale;
    if (showC && c.a > 0.75) { float k = 0.45 * (1.0 - smoothstep(line * 0.35 - aa, line * 0.35 + aa, dC)); float na = k + al * (1.0 - k); col = (col * al * (1.0 - k) + vec3(0.05) * k) / max(na, 1e-3); al = na; }
    bool sel = selP >= 0 && (me.y == selP || other == selP); float hw = sel ? line : line * 0.6, k = 0.92 * (1.0 - smoothstep(hw - aa, hw + aa, dP));
    float na = k + al * (1.0 - k); col = (col * al * (1.0 - k) + (sel ? vec3(1.0, 0.94, 0.47) : vec3(0.05, 0.05, 0.06)) * k) / max(na, 1e-3); al = na;
  }
  o = vec4(col * al, al);
}`;
let ov = null, ovLine = 0;
function overlayGL() {
  if (ov) return ov;
  const gl = PV.overlayCanvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, preserveDrawingBuffer: true });
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error('Province overlay: ' + gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0, 1); }')); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, OV_FS));
  gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Province overlay: ' + gl.getProgramInfoLog(prog));
  gl.useProgram(prog); gl.bindVertexArray(gl.createVertexArray());
  for (let k = 0; k < 2; k++) { gl.activeTexture(gl.TEXTURE0 + k); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST); }
  const u = n => gl.getUniformLocation(prog, n);
  gl.uniform1i(u('lab'), 0); gl.uniform1i(u('cols'), 1);
  return ov = { gl, u };
}
// the borders' width in field pixels: about the same on screen at any zoom of the flat map
const lineWidth = () => view === '2d' ? Math.max(0.15, Math.min(1, 1.5 / s2)) : 0.4;
function renderOverlay() {
  if (!county) return;
  const { gl, u } = overlayGL(), cv = PV.overlayCanvas, w = Math.min(4096, W * 8), scale = w / W;
  if (cv.width !== w || cv.height !== H * scale) { cv.width = w; cv.height = H * scale; }
  for (let i = 0; i < N; i++) { const p = provOfCounty(county[i]); ovLab[i * 2] = county[i]; ovLab[i * 2 + 1] = provinces[p] ? p : -1; }
  const rows = Math.max(1, Math.ceil(provinces.length / 1024)), cols = new Uint8Array(rows * 4096);
  provinces.forEach((p, i) => { if (p) cols.set([...colorOf(p), countyless(p) ? 128 : 255], i * 4); });
  gl.activeTexture(gl.TEXTURE0); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32I, W, H, 0, gl.RG_INTEGER, gl.INT, ovLab);
  gl.activeTexture(gl.TEXTURE1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1024, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, cols);
  ovLine = lineWidth();
  gl.viewport(0, 0, cv.width, cv.height);
  gl.uniform2i(u('size'), W, H); gl.uniform1f(u('scale'), scale); gl.uniform1f(u('fill'), fillA); gl.uniform1f(u('line'), ovLine);
  gl.uniform1i(u('selP'), selProv >= 0 ? selProv : -2); gl.uniform1i(u('hovP'), hoverProv >= 0 ? hoverProv : -2); gl.uniform1i(u('selC'), selCounty >= 0 ? selCounty : -2); gl.uniform1i(u('showC'), showCounties ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  PV.overlayVersion++;
  draw2D();
}

// ---------------- 2D view ----------------
let cv2, ctx2, baseImg = null, baseSrc = '', bgOverride = null;
let s2 = 1, ox = 0, oy = 0, fitDone = false;
function fit() {
  const r = cv2.getBoundingClientRect();
  s2 = Math.min(r.width / W, r.height / H) * 0.96; ox = (r.width - W * s2) / 2; oy = (r.height - H * s2) / 2; fitDone = true;
}
function draw2D() {
  if (!cv2 || view !== '2d' || !PV.active) return;
  const dpr = Math.min(devicePixelRatio || 1, 2), r = cv2.getBoundingClientRect();
  if (cv2.width !== (r.width * dpr | 0) || cv2.height !== (r.height * dpr | 0)) { cv2.width = r.width * dpr | 0; cv2.height = r.height * dpr | 0; }
  if (!fitDone) fit();
  if (county && Math.abs(lineWidth() / ovLine - 1) > 0.15) { renderOverlay(); return; }   // zoomed: the borders keep their width on screen
  ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2.fillStyle = '#07080b'; ctx2.fillRect(0, 0, r.width, r.height);
  const tw = W * s2;
  ox = ((ox % tw) + tw) % tw - tw; // keep tiles covering the view
  const src = bgOverride || (window.maps && window.maps.base);
  if (src && src !== baseSrc) { baseSrc = src; const im = new Image(); im.onload = () => { baseImg = im; draw2D(); }; im.src = src; }
  for (let k = 0; ox + k * tw < r.width; k++) {
    const x0 = ox + k * tw;
    if (x0 + tw < 0) continue;
    ctx2.imageSmoothingEnabled = true;
    if (baseImg) ctx2.drawImage(baseImg, x0, oy, tw, H * s2);
    ctx2.imageSmoothingQuality = 'high';
    ctx2.drawImage(PV.overlayCanvas, x0, oy, tw, H * s2);
    ctx2.strokeStyle = 'rgba(255,255,255,0.12)'; ctx2.lineWidth = 1; ctx2.strokeRect(x0 + 0.5, oy + 0.5, tw, H * s2);
  }
  if (showLabels) {
    const d = derive();
    ctx2.font = `${Math.max(10, Math.min(16, s2 * 5))}px Segoe UI, sans-serif`; ctx2.textAlign = 'center'; ctx2.textBaseline = 'middle';
    for (const p of provinces) {
      if (!p || !d.pCounties[p.id].length) continue;
      const [u, v] = vecToUV(...provCentroid(p.id));
      for (let k = 0; ox + k * tw < r.width; k++) {
        const x = ox + k * tw + u * tw, y = oy + v * H * s2;
        if (x < -40 || x > r.width + 40) continue;
        const t = p.name ? `${p.id} ${p.name}` : String(p.id);
        ctx2.lineWidth = 3; ctx2.strokeStyle = 'rgba(0,0,0,0.75)'; ctx2.strokeText(t, x, y);
        ctx2.fillStyle = p.id === selProv ? '#ffe27a' : '#fff'; ctx2.fillText(t, x, y);
      }
    }
  }
  // brush cursor / lasso path
  if (cursor && (tool === 'brush')) {
    const rad = brushSize * s2;
    ctx2.strokeStyle = 'rgba(255,255,255,0.85)'; ctx2.lineWidth = 1.2;
    const lat = Math.PI / 2 - cursor.fy / H * Math.PI, cl = Math.max(Math.cos(lat), 0.05);
    ctx2.beginPath(); ctx2.ellipse(cursor.sx, cursor.sy, Math.min(rad / cl, tw / 2), rad, 0, 0, Math.PI * 2); ctx2.stroke();
  }
  if (lasso && lasso.length > 1) {
    ctx2.strokeStyle = '#ffb27a'; ctx2.lineWidth = 1.5; ctx2.setLineDash([5, 4]); ctx2.beginPath();
    lasso.forEach((p, k) => { const x = ox + p[0] * s2 + lassoTile * tw, y = oy + p[1] * s2; k ? ctx2.lineTo(x, y) : ctx2.moveTo(x, y); });
    ctx2.closePath(); ctx2.stroke(); ctx2.setLineDash([]);
  }
}
let cursor = null, lasso = null, lassoTile = 0, panning = null, painting = false, dragReassign = false;
function screenToField(e) {
  const r = cv2.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  const ux = (sx - ox) / s2, fy = (sy - oy) / s2;
  return { sx, sy, ux, fx: ((ux % W) + W) % W, fy };
}
const pixAt = (fx, fy) => (fy < 0 || fy >= H) ? -1 : Math.floor(fy) * W + Math.floor(fx);

function pointerDownField(f, e) {
  const i = pixAt(f.fx, f.fy);
  if (e.altKey || tool === 'pick') { if (i >= 0) { selCounty = county[i]; selProv = provAt(i); changed(true); } return true; }
  if (i < 0) return false;
  switch (tool) {
    case 'select':
      if (e.shiftKey) { selCounty = county[i]; selProv = provAt(i); } else { selProv = provAt(i); selCounty = county[i]; }
      changed(true); return true;
    case 'brush':
      if (!beginStroke(i)) { undoStack.pop(); status(targetMode === 'county' ? 'Select a county first (Shift+click or Alt+click)' : 'Select a province first (click it with Select, or Alt+click)'); return true; }
      painting = true; paintAt(f.fx, f.fy); renderOverlay(); return true;
    case 'lasso':
      if (!beginStroke(i)) { undoStack.pop(); status('Select a target province/county first'); return true; }
      lasso = [[f.ux, f.fy]]; return true;
    case 'reassign':
      if (selProv < 0) { status('Select the province that should receive counties first'); return true; }
      push(); dragReassign = true; if (!reassignCounty(county[i])) { /* nothing */ } renderOverlay(); return true;
    case 'split': splitCounty(i, e.shiftKey); return true;
    case 'merge':
      if (selProv < 0) { status('Select the province to keep first'); return true; }
      mergeProvinceInto(provAt(i), selProv); return true;
  }
  return false;
}
function pointerMoveField(f) {
  const i = pixAt(f.fx, f.fy);
  const hp = i >= 0 ? provAt(i) : -1, hc = i >= 0 ? county[i] : -1;
  if (hp !== hoverProv || hc !== hoverCounty) {
    hoverProv = hp; hoverCounty = hc;
    const p = provinces[hp];
    $('pHover').textContent = i >= 0 ? `Province ${hp}${p && p.name ? ' "' + p.name + '"' : ''} · County ${hc}${p && p.terrain ? ' · ' + p.terrain.split('.').pop().replace('DA_Terrain_', '') : ''}` : '';
    if (!painting) renderOverlay();
  }
  if (painting && stroke) { paintAt(f.fx, f.fy); renderOverlay(); }
  if (dragReassign && i >= 0) { if (reassignCounty(county[i])) renderOverlay(); }
  if (lasso) { lasso.push([f.ux, f.fy]); }
}
function pointerUpField() {
  if (painting) { painting = false; endStroke(); }
  if (lasso) {
    if (lasso.length > 2) { lassoTile = 0; fillPolygon(lasso); }
    lasso = null; endStroke();
  }
  if (dragReassign) { dragReassign = false; fixProvinceFragmentsIfAuto(); dropEmpty(); changed(); }
}
function fixProvinceFragmentsIfAuto() { if ($('pAutoFix') && $('pAutoFix').checked) fixProvinceFragments(); }

function setup2D() {
  cv2 = $('provCanvas'); ctx2 = cv2.getContext('2d');
  cv2.addEventListener('contextmenu', e => e.preventDefault());
  cv2.addEventListener('pointerdown', e => {
    cv2.setPointerCapture(e.pointerId);
    const f = screenToField(e);
    if (e.button === 1 || e.button === 2 || spaceDown) { panning = { x: e.clientX, y: e.clientY, ox, oy }; return; }
    pointerDownField(f, e); draw2D();
  });
  cv2.addEventListener('pointermove', e => {
    const f = screenToField(e); cursor = f;
    if (panning) { ox = panning.ox + e.clientX - panning.x; oy = panning.oy + e.clientY - panning.y; draw2D(); return; }
    pointerMoveField(f); draw2D();
  });
  cv2.addEventListener('pointerup', () => { panning = null; pointerUpField(); draw2D(); });
  cv2.addEventListener('pointerleave', () => { cursor = null; draw2D(); });
  cv2.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey && tool === 'brush') { setBrush(brushSize * (e.deltaY > 0 ? 0.9 : 1.1)); draw2D(); return; }
    const f = screenToField(e), k = e.deltaY > 0 ? 0.88 : 1.14;
    const ns = Math.max(0.3, Math.min(60, s2 * k));
    ox = f.sx - f.ux * ns; oy = f.sy - f.fy * ns; s2 = ns; draw2D();
  }, { passive: false });
  new ResizeObserver(() => draw2D()).observe(cv2);
}
let spaceDown = false;

// 3D view hooks (called from index.html's pointer handlers)
PV.capture3D = (e, phase, uv) => {
  if (!PV.active || view !== '3d' || e.button === 2 || e.button === 1) return false;
  if (tool === 'select' && phase === 'down' && !e.altKey && !uv) return false;
  if (!uv) return phase !== 'down' ? (painting || dragReassign || !!lasso) : false;
  const f = { fx: uv[0] * W, fy: uv[1] * H, ux: uv[0] * W, sx: 0, sy: 0 };
  if (phase === 'down') { if (tool === 'lasso') { status('Lasso works in the 2D map view'); return true; } return pointerDownField(f, e); }
  if (phase === 'move') { pointerMoveField(f); return painting || dragReassign; }
  if (phase === 'up') { const was = painting || dragReassign; pointerUpField(); return was; }
  return false;
};

// ---------------- UI ----------------
function status(t) { const el = $('pStatus'); if (el) el.textContent = t; }
function setTool(t) {
  tool = t;
  document.querySelectorAll('#provLeft [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  const hints = {
    select: 'Click a province to select it. Shift+click selects a county. Alt+click works in every tool.',
    brush: 'Paint the selected province (or county) onto the map. "Protect" only eats the region you start on. Ctrl+wheel = size.',
    lasso: 'Draw a shape in the 2D map; everything inside joins the selected province/county.',
    reassign: 'Click or drag over counties to move them, whole, into the selected province.',
    split: 'Click inside a county to split it in two at that point. Shift+click: the new half becomes a new province.',
    merge: 'Click a province to merge it into the selected one.',
  };
  $('pToolHint').textContent = hints[t] || '';
  draw2D();
}
function setBrush(v) { brushSize = Math.max(1, Math.min(80, Math.round(v))); $('pBrush').value = brushSize; $('pBrushO').textContent = brushSize; }

function refreshPanels() {
  if (!PV.active || !county) return;
  const d = derive();
  // selection panel
  const p = provinces[selProv];
  $('pSelNone').classList.toggle('hidden', !!p);
  $('pSelBox').classList.toggle('hidden', !p);
  if (p) {
    $('pSelTitle').textContent = `Province ${p.id}`;
    $('pSelName').value = p.name || '';
    $('pSelTerrain').value = p.terrain || '';
    const pct = (d.pArea[p.id] / (d.totalArea || 1) * 100).toFixed(2);
    $('pSelInfo').textContent = `${countyless(p) ? 'no' : d.pCounties[p.id].length} counties · ${pct}% of surface · neighbours: ${[...d.pAdj[p.id].keys()].sort((a, b) => a - b).join(', ') || 'none'}` + (p.deposits && p.deposits.length ? ` · ${p.deposits.length} deposit(s) kept` : '') + (selCounty >= 0 ? ` · selected county ${selCounty}` : '');
  }
  // validation
  const v = validate();
  $('pCounts').textContent = `${v.nC} counties · ${v.nP} provinces · ${W}×${H}`;
  const box = $('pIssues'); box.innerHTML = '';
  if (!v.issues.length) box.innerHTML = '<div class="ok">✔ No problems found</div>';
  for (const it of v.issues) {
    const el = document.createElement('div'); el.className = it.lvl === 'err' ? 'err' : 'warnl';
    el.textContent = (it.lvl === 'err' ? '✖ ' : '⚠ ') + it.msg;
    if (it.sel) { el.style.cursor = 'pointer'; el.onclick = () => { if (it.sel.prov !== undefined) selProv = it.sel.prov; if (it.sel.county !== undefined) { selCounty = it.sel.county; selProv = provOfCounty(it.sel.county); } changed(true); }; }
    if (it.fix) { const b = document.createElement('button'); b.textContent = it.fix === 'terrain' ? 'Auto' : 'Fix'; b.className = 'mini'; b.onclick = ev => { ev.stopPropagation(); if (it.fix === 'terrain') { push(); autoTerrain(true); changed(); } else cmdFix(); }; el.appendChild(b); }
    box.appendChild(el);
  }
  // list
  const list = $('pList'); list.innerHTML = '';
  for (const q of provinces) {
    if (!q || !d.pCounties[q.id].length) continue;
    const row = document.createElement('div'); row.className = 'prow' + (q.id === selProv ? ' on' : '');
    const t = q.terrain ? q.terrain.split('.').pop().replace('DA_Terrain_', '') : '—';
    row.innerHTML = `<span class="sw2" style="background:rgb(${colorOf(q).join(',')})"></span><b>${q.id}</b><span class="nm">${q.name || ''}</span><span class="tt">${t}</span><span class="cc">${countyless(q) ? '—' : d.pCounties[q.id].length}</span>`;
    row.onclick = () => { selProv = q.id; selCounty = -1; changed(true); };
    list.appendChild(row);
  }
}

function cmdFix() {
  push();
  let a = 0; for (let k = 0; k < 6; k++) { const m = fixCountyFragments(); a += m; if (!m) break; }
  dropEmpty(); let b = 0; for (let k = 0; k < 4; k++) { const m = fixProvinceFragments(); b += m; if (!m) break; } dropEmpty();
  changed(); status(`Fixed: ${a} stray pixels, ${b} detached counties`);
}

function buildUI() {
  const L = $('provLeft'), R = $('provRight');
  L.innerHTML = `
  <section><h2>Generate provinces</h2>
    <div class="row" style="grid-template-columns:96px 1fr"><label>Field size</label><select id="pgSize"><option value="256">256 × 128</option><option value="512" selected>512 × 256 (game)</option><option value="1024">1024 × 512</option></select></div>
    <div class="row" style="grid-template-columns:96px 1fr"><label>Counties</label><input type="number" id="pgCounties" value="175" min="4" max="2000"></div>
    <div class="row" style="grid-template-columns:96px 1fr"><label>Provinces</label><input type="number" id="pgProvinces" value="35" min="1" max="500"></div>
    <div class="row" style="grid-template-columns:96px 1fr"><label>Seed</label><div class="seedrow"><input type="number" id="pgSeed"><button id="pgNewSeed">⟳</button></div></div>
    <div class="row" style="grid-template-columns:96px 1fr"><label>Relax passes</label><input type="number" id="pgLloyd" value="2" min="0" max="10"></div>
    <div class="row" style="grid-template-columns:96px 1fr" title="Lakes and islands smaller than this share of the planet's surface join the province around them"><label>Min lake/isle %</label><input type="number" id="pgMinBody" value="0.1" min="0" max="5" step="0.05"></div>
    <div class="row" title="How far county and province borders wander: 0 is straight lines, 1 the most ragged"><label>Border detail</label><input type="range" id="pgDetail" min="0" max="1" step="0.05" value="0.6"><output id="pgDetailO">0.60</output></div>
    <div class="row" style="grid-template-columns:96px 1fr" title="Which terrain types this planet's provinces get, and how common each is: made on the Terrain tab, and saved with the planet"><label>Terrain set</label><select id="pgSet"></select></div>
    <label class="chk"><input type="checkbox" id="pgAware" checked> Follow coastlines (land/sea provinces separate)</label>
    <label class="chk" title="Off: ocean provinces have no counties, on screen or in saved files. Hyperborea is fine with that; the old Unreal project rebuilds provinces from their counties, so turn it on before saving a file for it"><input type="checkbox" id="pgOceanC"> Counties in oceans (for Unreal files)</label>
    <div class="btns full"><button class="primary big" id="pgGo">Generate</button></div>
  </section>
  <section><h2>Edit bounds</h2>
    <div class="toolgrid">
      <button data-tool="select" title="Select (V)">⬚ Select <kbd>V</kbd></button>
      <button data-tool="brush" title="Brush (B)">🖌 Brush <kbd>B</kbd></button>
      <button data-tool="lasso" title="Lasso (L)">➰ Lasso <kbd>L</kbd></button>
      <button data-tool="reassign" title="Move county (R)">⇄ Move county <kbd>R</kbd></button>
      <button data-tool="split" title="Split county (S)">✂ Split county <kbd>S</kbd></button>
      <button data-tool="merge" title="Merge province (M)">⊕ Merge prov. <kbd>M</kbd></button>
    </div>
    <div class="hint" id="pToolHint"></div>
    <div class="row"><label>Brush size</label><input type="range" id="pBrush" min="1" max="80" value="8"><output id="pBrushO">8</output></div>
    <div class="row" style="grid-template-columns:96px 1fr"><label>Paint target</label><select id="pTarget"><option value="province">Selected province</option><option value="county">Selected county</option></select></div>
    <label class="chk"><input type="checkbox" id="pProtect" checked> Protect: only take from the region I start on</label>
    <label class="chk"><input type="checkbox" id="pAutoFix" checked> Auto-fix stray fragments after each edit</label>
    <div class="btns full" style="margin-top:6px"><button id="pUndo">↶ Undo</button><button id="pRedo">↷ Redo</button></div>
  </section>
  <section><h2>Commands</h2>
    <div class="btns full" style="flex-direction:column">
      <button id="pcNewProv">New province from selected county</button>
      <button id="pcDissolve">Dissolve selected county into neighbours</button>
      <button id="pcDelete">Delete selected province (give to neighbours)</button>
      <div class="btns full"><button id="pcSmooth">Smooth borders</button><select id="pcSmoothScope" style="width:auto"><option value="sel">selected</option><option value="all">all</option></select></div>
      <button id="pcFix">Fix fragments / unassigned</button>
      <button id="pcTerrain">Auto-assign terrain from planet</button>
    </div>
  </section>
  <section><h2>Display</h2>
    <div class="row"><label>Overlay</label><input type="range" id="pFill" min="0" max="1" step="0.01" value="0.45"><output id="pFillO">0.45</output></div>
    <label class="chk"><input type="checkbox" id="pShowC" checked> Show county borders</label>
    <label class="chk" title="Each province in its terrain type's map colour (Terrain tab)"><input type="checkbox" id="pByT"> Colour by terrain</label>
    <label class="chk"><input type="checkbox" id="pShowL" checked> Show province labels</label>
    <div class="row" style="grid-template-columns:1fr auto"><input type="text" id="pBgPath" placeholder="Background texture (.tga/.png), blank = current planet"><button id="pBgLoad">Load</button></div>
    <div class="btns full"><button id="pView2d" class="on">2D map</button><button id="pView3d">3D globe</button><button id="pFit">Fit</button></div>
    <div class="hint">2D: wheel = zoom · right/middle-drag or Space+drag = pan · the map wraps so you can edit across the seam. 3D: tools paint on the globe, right-drag rotates.</div>
  </section>`;
  R.innerHTML = `
  <section><h2>Selected</h2>
    <div id="pSelNone" class="hint">Nothing selected. Use Select (V) or Alt+click.</div>
    <div id="pSelBox" class="hidden">
      <div style="font-weight:600;margin-bottom:6px" id="pSelTitle"></div>
      <div class="row" style="grid-template-columns:70px 1fr"><label>Name</label><input type="text" id="pSelName" placeholder="(editor only)"></div>
      <div class="row" style="grid-template-columns:70px 1fr"><label>Terrain</label><select id="pSelTerrain"></select></div>
      <div class="hint" id="pSelInfo"></div>
    </div>
  </section>
  <section><h2>Validation</h2><div class="stat" id="pCounts" style="margin:-4px 0 8px"></div>
    <div class="row" style="grid-template-columns:auto 1fr auto 1fr auto 1fr auto 1fr;gap:4px;font-size:11px"><label>C</label><input type="number" id="pvCMin" value="150"><label>–</label><input type="number" id="pvCMax" value="200"><label>P</label><input type="number" id="pvPMin" value="30"><label>–</label><input type="number" id="pvPMax" value="40"></div>
    <div id="pIssues" class="issues"></div>
  </section>
  <section><h2>Provinces</h2><div id="pList" class="plist"></div></section>
  <section><h2>Colony JSON</h2>
    <div class="row" style="grid-template-columns:1fr"><select id="pFiles"><option value="">— colony files in project —</option></select></div>
    <div class="row" style="grid-template-columns:1fr"><input type="text" id="pPath" placeholder="C:\\...\\Colony_Import_X.json"></div>
    <div class="btns full"><button id="pLoad">Open</button><button class="primary" id="pSave">Save into colony</button></div>
    <div class="btns full" style="margin-top:6px"><button id="pSaveAs">Export province JSON</button><button id="pPng">Export PNG</button></div>
    <div class="hint">"Save into colony" replaces only provinceField, regionOfPixel, countyOfPixel and provinceStates in that file (a timestamped .bak is written first). Province indices are renumbered 0…N-1 on save.</div>
    <div id="pLog" class="plog"></div>
  </section>`;

  $('pgSeed').value = Math.floor(Math.random() * 1e6);
  $('pgNewSeed').onclick = () => { $('pgSeed').value = Math.floor(Math.random() * 1e6); };
  $('pgGo').onclick = generate;
  document.querySelectorAll('#provLeft [data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  $('pBrush').oninput = e => setBrush(+e.target.value);
  $('pTarget').onchange = e => targetMode = e.target.value;
  $('pProtect').onchange = e => protect = e.target.checked;
  $('pgDetail').oninput = e => { $('pgDetailO').textContent = (+e.target.value).toFixed(2); };
  $('pgOceanC').onchange = e => { oceanCounties = e.target.checked; changed(); };
  $('pUndo').onclick = undo; $('pRedo').onclick = redo;
  $('pcNewProv').onclick = () => selCounty >= 0 ? provinceFromCounty(selCounty) : status('Select a county first (Shift+click)');
  $('pcDissolve').onclick = () => selCounty >= 0 ? dissolveCounty(selCounty) : status('Select a county first (Shift+click)');
  $('pcDelete').onclick = () => selProv >= 0 ? deleteProvince(selProv) : status('Select a province first');
  $('pcSmooth').onclick = () => { const sc = $('pcSmoothScope').value; if (sc === 'sel' && selProv < 0) { status('Select a province or choose "all"'); return; } push(); smoothBorders(2, sc === 'sel' ? selProv : -1); fixCountyFragments(); dropEmpty(); changed(); status('Smoothed borders'); };
  $('pcFix').onclick = cmdFix;
  $('pcTerrain').onclick = async () => { push(); if (!cls || cls.length !== N) cls = await fetchMask(); autoTerrain(false); changed(); status('Terrain assigned from the current planet'); };
  $('pFill').oninput = e => { fillA = +e.target.value; $('pFillO').textContent = fillA.toFixed(2); renderOverlay(); };
  $('pShowC').onchange = e => { showCounties = e.target.checked; renderOverlay(); };
  $('pByT').onchange = e => { byTerrain = e.target.checked; renderOverlay(); refreshPanels(); };
  $('pgSet').onchange = e => window.TERRAIN.setPlanetSet(e.target.value);
  $('pShowL').onchange = e => { showLabels = e.target.checked; draw2D(); };
  $('pBgLoad').onclick = async () => {
    const path = $('pBgPath').value.trim();
    if (!path) { bgOverride = null; baseSrc = ''; if (window.setPreviewBase) window.setPreviewBase(null); draw2D(); status('Background: current planet'); return; }
    try { const r = await window.api('/api/prov/image', { Path: path }); bgOverride = r.data; baseSrc = ''; if (window.setPreviewBase) window.setPreviewBase(r.data); draw2D(); status('Background loaded'); }
    catch (e) { log('✖ ' + e.message, 'err'); }
  };
  $('pView2d').onclick = () => setView('2d');
  $('pView3d').onclick = () => setView('3d');
  $('pFit').onclick = () => { fit(); draw2D(); };
  $('pSelName').oninput = e => { if (provinces[selProv]) { genMask = null; provinces[selProv].name = e.target.value; draw2D(); } };
  $('pSelName').onchange = () => refreshPanels();
  $('pSelTerrain').onchange = e => { if (provinces[selProv]) { push(); provinces[selProv].terrain = e.target.value; changed(); } };
  $('pFiles').onchange = e => { if (e.target.value) $('pPath').value = e.target.value; };
  $('pLoad').onclick = async () => {
    const path = $('pPath').value.trim(); if (!path) return;
    try { const j = await window.api('/api/prov/load', { Path: path }); loadFromColony(j); loadedPath = path; log('Opened ' + path, 'ok'); }
    catch (e) { log('✖ ' + e.message, 'err'); }
  };
  $('pSave').onclick = async () => {
    const path = $('pPath').value.trim(); if (!path) { log('Choose a colony JSON first', 'err'); return; }
    const v = validate(); const errs = v.issues.filter(i => i.lvl === 'err' && !/renumbered/.test(i.msg));
    if (errs.length && !confirm(`There are ${errs.length} validation errors (e.g. "${errs[0].msg}"). Save anyway?`)) return;
    try { const r = await window.api('/api/prov/save', { path, mode: 'merge', data: buildExport().data }); log(`✔ Saved into ${r.path}` + (r.backup ? `\n  backup: ${r.backup}` : ''), 'ok'); }
    catch (e) { log('✖ ' + e.message, 'err'); }
  };
  $('pSaveAs').onclick = async () => {
    const dir = (window.getOutDir ? window.getOutDir() : '') || '';
    const name = (window.getName ? window.getName() : 'Planet') + '_provinces.json';
    const path = dir ? dir.replace(/[\\/]+$/, '') + '\\' + name : name;
    try { const r = await window.api('/api/prov/save', { path, mode: 'new', data: buildExport().data }); log('✔ Wrote ' + r.path, 'ok'); }
    catch (e) { log('✖ ' + e.message, 'err'); }
  };
  $('pPng').onclick = async () => {
    const c = document.createElement('canvas'), k = Math.max(1, Math.round(2048 / W)); c.width = W * k; c.height = H * k;
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    const keep = fillA; fillA = 1; const ks = selProv, kh = hoverProv; selProv = -1; hoverProv = -1; renderOverlay();
    x.drawImage(PV.overlayCanvas, 0, 0, c.width, c.height);
    fillA = keep; selProv = ks; hoverProv = kh; renderOverlay();
    const dir = (window.getOutDir ? window.getOutDir() : '') || '';
    const path = (dir ? dir.replace(/[\\/]+$/, '') + '\\' : '') + (window.getName ? window.getName() : 'Planet') + '_provinces.png';
    try { const r = await window.api('/api/prov/png', { path, data: c.toDataURL('image/png') }); log('✔ Wrote ' + r.path, 'ok'); }
    catch (e) { log('✖ ' + e.message, 'err'); }
  };
  setTool('select');
}
function log(t, c) { const d = document.createElement('div'); d.className = c || ''; d.textContent = t; $('pLog').prepend(d); }
function setView(v) {
  view = v;
  $('pView2d').classList.toggle('on', v === '2d'); $('pView3d').classList.toggle('on', v === '3d');
  $('provCanvas').classList.toggle('hidden', v !== '2d');
  PV.show3DOverlay = v === '3d';
  draw2D();
  renderOverlay();   // the borders' width goes by the view
}

document.addEventListener('keydown', e => {
  if (!PV.active) return;
  if (e.target.matches('input[type=text],input[type=number],select,textarea')) return;
  if (e.code === 'Space') { spaceDown = true; e.preventDefault(); e.stopImmediatePropagation(); return; }
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); e.stopImmediatePropagation(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); e.stopImmediatePropagation(); return; }
  const map = { v: 'select', b: 'brush', l: 'lasso', r: 'reassign', s: 'split', m: 'merge' };
  if (map[k] && !e.ctrlKey) { setTool(map[k]); e.stopImmediatePropagation(); }
  if (k === '[') setBrush(brushSize - 2); if (k === ']') setBrush(brushSize + 2);
  if (k === 'escape') { selProv = -1; selCounty = -1; changed(true); }
  if (k === 'delete' && selProv >= 0) deleteProvince(selProv);
  if (k === 'e' || k === 'u') e.stopImmediatePropagation();
}, true);
document.addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

// the project's terrain types and sets, when they're read or change (the Terrain tab)
function syncSets() { $('pgSet').innerHTML = window.TERRAIN.setOptions(window.TERRAIN.planetSet(), 'None (all terrain types)'); $('pgSet').value = window.TERRAIN.planetSet(); }
function useTerrains(list) {
  TERRAINS = list; KNOWN = new Map(window.TERRAIN.info.terrains.map(t => [window.TERRAIN.gamePath(t.rel), t]));
  const label = t => (KNOWN.get(t) || {}).name || t.split('.').pop().replace('DA_Terrain_', ''), sel = $('pSelTerrain'), was = sel.value;
  sel.innerHTML = '<option value="">— none —</option>'; for (const t of TERRAINS) sel.add(new Option(label(t), t)); sel.value = was;
  syncSets();
}
window.addEventListener('terrains', async () => {
  if (!$('pgSet')) return;
  try { useTerrains((await window.api('/api/prov/info')).terrains || []); } catch (e) { log('✖ ' + e.message, 'err'); return; }
  if (PV.active) { await followPlanet(); changed(true); }
});
window.addEventListener('terrainset', () => {
  if (!$('pgSet')) return; syncSets();
  if (!PV.active) return;
  if (genMask) followPlanet(); else status('This layout is edited or loaded, so its terrain stays: "Auto-assign terrain from planet" applies the set');
});

PV.init = async function () {
  buildUI(); setup2D();
  setField(512, 256);
  try {
    const info = await window.api('/api/prov/info');
    useTerrains(info.terrains || []);
    if (info.colonyDir) {
      const l = await window.api('/api/prov/list', { Dir: info.colonyDir });
      $('pFiles').innerHTML = '<option value="">— colony files in project —</option>' + (l.files || []).map(f => `<option value="${f}">${f.split(/[\\/]/).pop()}</option>`).join('');
      $('pPath').placeholder = info.colonyDir + '\\Colony_Import_X.json';
    }
    log(info.project ? 'Project: ' + info.project : 'No Hyperborea project yet (Hyperborea tab); terrain list uses defaults.', '');
  } catch (e) { log('✖ ' + e.message, 'err'); }
  renderOverlay();
};
PV.setActive = function (on) {
  PV.active = on;
  if (on) { if (!fitDone) setTimeout(() => { fit(); draw2D(); }, 0); if (!liveCountiesSafe()) generate(); else { renderOverlay(); refreshPanels(); followPlanet(); } }
};
function liveCountiesSafe() { try { return county && liveCounties(); } catch (e) { return 0; } }
PV.planetChanged = () => { cls = null; draw2D(); followPlanet(); };
// test hooks
PV._debug = { generate, validate, buildExport, loadFromColony, getState: () => ({ W, H, counties, provinces, county }), setTool, paintAt, beginStroke, endStroke, selectProv: p => { selProv = p; }, splitCounty, mergeProvinceInto, fixProvinceFragments, bodies, idle: () => generating };
})();

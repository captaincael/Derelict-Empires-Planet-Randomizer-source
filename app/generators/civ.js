// The Civilisation generator: cities, towns, roads and farmland on a planet, where Earth's people build and farm, and
// the city lights. One layer (planetCiv) over the planet's others; its settings are the planet's civ* settings
// (planet-model.js), edited on the Planet menu's Civilisation tab, which the 🏙 Civilisation… button opens.
//
// Where: Earth's built-up and cropland shares by climate (TerraMesh's Esri land cover joined with WorldClim, the same
// table as the land cover), changed by height, mountain ground (GMBA) and distance from the coast as on Earth
// (data/earth-priors.js: civ). Worked out on the CPU from the planet's fields, once per change of the settings:
//   cities: Zipf-sized, placed by that suitability, kept apart; towns spread thin over the good land. A share of them
//           (On rivers) is built on the planet's drawn rivers: by suitability and the river's size, more at
//           confluences and mouths, at the very point the river shows (PLANET_GPU.riverGeom)
//   D (1024 x 512): built share, farmed share, light halo, centrality (the density's rank). The built share is the cities'
//                   density ranked over the land and given Earth's spread of built share (the 2.6 km patches'
//                   quantiles), scaled to the Built-up setting; farmland goes where crops grow, near people
//   R (2048 x 1024): roads between neighbouring cities over land
//   rings: arcology cities, concentric rings of light (uniform arrays)
// The layer draws the fine pattern on the GPU: city fabric covering each pixel's built share, streets and their lights,
// field patchworks, the rings. Lights are emissive, on day and night alike (kept dim: Light).
(function () {
'use strict';
const G = window.GENERATORS = window.GENERATORS || {};
const PG = window.PLANET_GPU, M = window.PLANET_MODEL;
if (!PG || !M) { console.error('civ.js needs planet-model.js and planet-gpu.js first'); return; }
const K = () => window.ComposerConst;
const PRI = () => window.EARTH_PRIORS || null;
const DW = 1024, DH = 512, RW = 2048, RH = 1024, MAXR = 48;
// the settings that move the cities, roads and shares (the CPU fields); the rest only change how they're drawn
const SHAPE = ['civBuilt', 'civFarm', 'civCities', 'civZipf', 'civCitySize', 'civCluster', 'civClimate', 'civCoast', 'civRivers', 'rivers', 'civTowns', 'civRoads', 'civRoadReach', 'civRings', 'civRingSize'];

// ---------- small helpers ----------
function rng32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// value noise on the sphere (CPU): -1..1
function hash3(x, y, z, s) { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ Math.imul(s, 2246822519); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1; }
function vnoise(x, y, z, s) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t, h = (i, j, k) => hash3(xi + i, yi + j, zi + k, s);
  return L(L(L(h(0, 0, 0), h(1, 0, 0), u), L(h(0, 1, 0), h(1, 1, 0), u), v), L(L(h(0, 0, 1), h(1, 0, 1), u), L(h(0, 1, 1), h(1, 1, 1), u), v), w);
}
function fbm3(x, y, z, s, oct) { let a = 0.5, t = 0, n = 0; for (let o = 0; o < oct; o++) { t += a * vnoise(x, y, z, s + o * 101); n += a; x *= 2.03; y *= 2.03; z *= 2.03; a *= 0.5; } return t / n; }
const sph = (u, v) => { const lon = u * 2 * Math.PI, lat = (0.5 - v) * Math.PI, c = Math.cos(lat); return [c * Math.cos(lon), Math.sin(lat), c * Math.sin(lon)]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const arc = (a, b) => Math.acos(clamp(dot(a, b), -1, 1));
const uvOf = (p) => [((Math.atan2(p[2], p[0]) / (2 * Math.PI)) % 1 + 1) % 1, 0.5 - Math.asin(clamp(p[1], -1, 1)) / Math.PI];
// a [t][h] table on the cover table's axes, bilinear
function tableAt(tab, T, rh) {
  const C = PRI().cover, [T0, T1, NT] = C.t, [H0, H1, NH] = C.h;
  const ft = clamp((T - T0) / (T1 - T0) * NT - 0.5, 0, NT - 1), fh = clamp((rh - H0) / (H1 - H0) * NH - 0.5, 0, NH - 1);
  const t0 = Math.floor(ft), h0 = Math.floor(fh), t1 = Math.min(NT - 1, t0 + 1), h1 = Math.min(NH - 1, h0 + 1), a = ft - t0, b = fh - h0;
  const g = (t, h) => tab[t * NH + h];
  return (g(t0, h0) * (1 - b) + g(t0, h1) * b) * (1 - a) + (g(t1, h0) * (1 - b) + g(t1, h1) * b) * a;
}
function binAt(bins, vals, x) { for (let i = 0; i < vals.length; i++) if (x < bins[i + 1]) return vals[i] ?? 1; return vals[vals.length - 1] ?? 1; }
// separable box blur, wrapping east-west, n passes (about a gaussian)
function blurField(src, W, H, rx, ry, passes = 2) {
  let a = Float32Array.from(src), b = new Float32Array(W * H);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < H; y++) {
      const lat = (0.5 - (y + 0.5) / H) * Math.PI, r = Math.min(W >> 2, Math.max(1, Math.round(rx / Math.max(Math.cos(lat), 0.1))));
      let s = 0; for (let k = -r; k <= r; k++) s += a[y * W + ((k % W) + W) % W];
      for (let x = 0; x < W; x++) { b[y * W + x] = s / (2 * r + 1); s += a[y * W + (x + r + 1) % W] - a[y * W + ((x - r) % W + W) % W]; }
    }
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0; for (let k = 0; k <= ry && k < H; k++) { s += b[k * W + x]; n++; }
      for (let y = 0; y < H; y++) { a[y * W + x] = s / n; const add = y + ry + 1, sub = y - ry; if (add < H) { s += b[add * W + x]; n++; } if (sub >= 0) { s -= b[sub * W + x]; n--; } }
    }
  }
  return a;
}

// ---------- the fields (CPU) ----------
function civFields(c, doc, L, F) {
  const P = PG.planetOf(doc, L), E = PRI();
  if (!P || !F || !E || !E.civ) return null;
  // a painted land guide makes the planet's fields per frame: the civilisation follows the settings, not every stroke
  // and the rivers, once they are drawn (after the erosion)
  const key = String(F.key).replace(/#g\d+$/, '#g') + '|' + JSON.stringify(SHAPE.map(k => P[k])) + '|' + (PG.riversOn(P, F) ? 'r' + (F.ero ? 'e' : '') : '-');
  c.civFields = c.civFields || new Map();
  const id = L.params.planet, old = c.civFields.get(id);
  if (old && old.key === key) return old;
  const t0 = performance.now(), CV = E.civ, R_KM = P.radiusKm ?? 6371;
  const EW = PG.EW, EH = PG.EH, CW = PG.CW, CH = PG.CH;
  const Ev = c.readFloat(F.E, 0, 0, EW, EH), Cv = c.readFloat(F.C, 0, 0, CW, CH);
  const fe = PG.fluidE(P), dry = P.fluid === 'none', lapse = P.lapse ?? -5.5, peak = P.peakKm ?? 8.8;
  const rnd = rng32(K().seedOf((P.seed ?? 1) + 8123)), sd = K().seedOf((P.seed ?? 1) + 31) & 0xffff;
  // per cell of the elevation grid (512 x 256): land, climate, suitability for building and for crops
  const N = EW * EH, land = new Uint8Array(N), sB = new Float32Array(N), sC = new Float32Array(N), area = new Float32Array(N);
  for (let y = 0; y < EH; y++) for (let x = 0; x < EW; x++) { const i = y * EW + x; land[i] = dry || Ev[i * 4] >= fe ? 1 : 0; area[i] = Math.cos(((y + 0.5) / EH - 0.5) * Math.PI); }
  // distance from the coast, km (two-pass chamfer on the sphere's grid, wrapping east-west)
  const dist = new Float32Array(N).fill(1e9);
  let anyWater = false;
  for (let i = 0; i < N; i++) if (!land[i]) { dist[i] = 0; anyWater = true; }
  if (anyWater) {
    const dy = Math.PI * R_KM / EH;
    for (let round = 0; round < 2; round++) {
      for (let y = 0; y < EH; y++) { const dx = 2 * Math.PI * R_KM * Math.max(Math.cos(((y + 0.5) / EH - 0.5) * Math.PI), 0.01) / EW, dd = Math.hypot(dx, dy);
        for (let x = 0; x < EW; x++) { const i = y * EW + x; let v = dist[i];
          v = Math.min(v, dist[y * EW + (x + EW - 1) % EW] + dx);
          if (y > 0) { v = Math.min(v, dist[(y - 1) * EW + x] + dy, dist[(y - 1) * EW + (x + EW - 1) % EW] + dd, dist[(y - 1) * EW + (x + 1) % EW] + dd); }
          dist[i] = v; } }
      for (let y = EH - 1; y >= 0; y--) { const dx = 2 * Math.PI * R_KM * Math.max(Math.cos(((y + 0.5) / EH - 0.5) * Math.PI), 0.01) / EW, dd = Math.hypot(dx, dy);
        for (let x = EW - 1; x >= 0; x--) { const i = y * EW + x; let v = dist[i];
          v = Math.min(v, dist[y * EW + (x + 1) % EW] + dx);
          if (y < EH - 1) { v = Math.min(v, dist[(y + 1) * EW + x] + dy, dist[(y + 1) * EW + (x + 1) % EW] + dd, dist[(y + 1) * EW + (x + EW - 1) % EW] + dd); }
          dist[i] = v; } }
    }
  } else dist.fill(5000);
  const clim = P.civClimate ?? 1, coast = P.civCoast ?? 1;
  let mB = 0, mC = 0, wl = 0;
  for (let y = 0; y < EH; y++) for (let x = 0; x < EW; x++) {
    const i = y * EW + x; if (!land[i]) continue;
    const e = Ev[i * 4], mtn = Ev[i * 4 + 3] > 0.5 && e > 0, j = ((y >> 1) * CW + (x >> 1)) * 4;
    const T = Cv[j] + lapse * Math.max(e, 0) * peak, rh = Cv[j + 1], m = Math.max(e, 0) * peak * 1000;
    sB[i] = tableAt(CV.built, T, rh) * binAt(CV.elevBins, CV.builtByElev, m) * (mtn ? CV.builtMountain : 1) * Math.pow(binAt(CV.distBins, CV.builtByDist, dist[i]), coast);
    sC[i] = tableAt(CV.crop, T, rh) * binAt(CV.elevBins, CV.cropByElev, m) * (mtn ? CV.cropMountain : 1) * Math.pow(binAt(CV.distBins, CV.cropByDist, dist[i]), coast);
    if (T < -12) { sB[i] *= 0.05; sC[i] = 0; }   // frozen ground: Earth's table has almost nothing there either
    mB += sB[i] * area[i]; mC += sC[i] * area[i]; wl += area[i];
  }
  mB = wl ? mB / wl : 0; mC = wl ? mC / wl : 0;
  if (clim < 1) for (let i = 0; i < N; i++) if (land[i]) { sB[i] = mB + (sB[i] - mB) * clim; sC[i] = mC + (sC[i] - mC) * clim; }   // 0: anywhere on land alike

  // ---- cities: Zipf sizes, placed by suitability (raised to Clustering), kept apart ----
  const nC = Math.round(P.civCities ?? 160), zipf = P.civZipf ?? 1, cl = P.civCluster ?? 1.5, csz = P.civCitySize ?? 1;
  const cum = new Float64Array(N); let tot = 0;
  for (let i = 0; i < N; i++) { tot += land[i] ? Math.pow(Math.max(sB[i], 0), cl) * area[i] : 0; cum[i] = tot; }
  // river sites: every drawn river's stretch from a cell toward its receiver, weighted by the land's suitability there
  // and the river's size (half width, about the square root of its discharge); three times at a confluence (a second
  // tributary at least a quarter of the river) and at a mouth, where Earth's river cities gather
  const onR = clamp(P.civRivers ?? 0, 0, 1), RG = onR > 0 && tot > 0 ? PG.riverGeom(c, doc, L.params.planet, F) : null;
  let rSites = null, rCum = null, rTot = 0;
  if (RG) {
    const {D, rd, g} = RG, minHw = 0.15 / RG.R;   // rivers at least 300 m wide, as Earth's: none of the brooks
    rSites = []; const w = [];
    const suitAt = (k) => { const [u, v] = uvOf([g.pos[k * 3], g.pos[k * 3 + 1], g.pos[k * 3 + 2]]); const i = Math.min(EH - 1, Math.floor(v * EH)) * EW + Math.min(EW - 1, Math.floor(u * EW)); return land[i] ? Math.pow(Math.max(sB[i], 0), cl) : 0; };
    for (let k = 0; k < g.N; k++) {
      const r = D.recv[k]; if (r < 0 || D.outlet[k] || rd.hw[k] < minHw) continue;
      const u1 = rd.segB[k * 4], conf = u1 >= 0 && rd.flow[u1] > 0.25 * rd.flow[k], mouth = !!D.outlet[r];
      const s = suitAt(k) * rd.hw[k] * (conf || mouth ? 3 : 1);
      if (s > 0) { rSites.push([k, conf, mouth]); w.push(s); }
    }
    rCum = new Float64Array(w.length); for (let i = 0; i < w.length; i++) { rTot += w[i]; rCum[i] = rTot; }
  }
  const inLake = (p) => { if (!RG) return false; const k = RG.g.nearest(p[0], p[1], p[2]); return RG.rd.level[k] > RG.D.h[k] + 1e-9; };
  const landAt = (p) => { const [u, v] = uvOf(p); return land[Math.min(EH - 1, Math.floor(v * EH)) * EW + Math.min(EW - 1, Math.floor(u * EW))] === 1; };
  const cities = [];
  if (tot > 0 && (P.civBuilt ?? 0) > 0) for (let k = 0; k < nC; k++) {
    const size = Math.pow(k + 1, -zipf), rad = (0.55 * Math.sqrt(size) + 0.06) * csz * Math.PI / 180;   // the biggest about 0.6 degrees across its core
    const river = rTot > 0 && rnd() < onR;   // (no draw without rivers: the cities are as before)
    for (let tries = 0; tries < 30; tries++) {
      let p;
      if (river) {
        const r = rnd() * rTot; let lo = 0, hi = rCum.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (rCum[mid] < r) lo = mid + 1; else hi = mid; }
        const [ck, conf, mouth] = rSites[lo];
        p = RG.onRiver(ck, conf ? rnd() * 0.12 : mouth ? 0.2 + rnd() * 0.5 : 0.1 + rnd() * 0.8);
        if (!p || !landAt(p) || inLake(p)) continue;
      } else {
        const r = rnd() * tot; let lo = 0, hi = N - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
        p = sph(((lo % EW) + rnd()) / EW, (Math.floor(lo / EW) + rnd()) / EH);
      }
      if (cities.some(q => arc(p, q.p) < (q.rad + rad) * 1.3)) continue;
      cities.push({p, size, rad, river}); break;
    }
  }
  // ---- density on the 1024 x 512 grid: the cities' irregular blobs plus towns over the good land ----
  const ND = DW * DH, dens = new Float32Array(ND), landD = new Uint8Array(ND), aD = new Float32Array(ND), sBD = new Float32Array(ND), sCD = new Float32Array(ND);
  for (let y = 0; y < DH; y++) for (let x = 0; x < DW; x++) { const i = y * DW + x, j = (y >> 1) * EW + (x >> 1); landD[i] = land[j]; aD[i] = Math.cos(((y + 0.5) / DH - 0.5) * Math.PI); sBD[i] = sB[j]; sCD[i] = sC[j]; }
  for (const ct of cities) {
    const [u, v] = uvOf(ct.p), reach = ct.rad * 3.2, yc = v * DH, ry = Math.ceil(reach / Math.PI * DH) + 1;
    for (let y = Math.max(0, Math.floor(yc - ry)); y <= Math.min(DH - 1, Math.ceil(yc + ry)); y++) {
      const lat = (0.5 - (y + 0.5) / DH) * Math.PI, rx = Math.min(DW >> 1, Math.ceil(reach / (2 * Math.PI) * DW / Math.max(Math.cos(lat), 0.05)) + 1), xc = u * DW;
      for (let xx = Math.floor(xc - rx); xx <= Math.ceil(xc + rx); xx++) {
        const x = ((xx % DW) + DW) % DW, i = y * DW + x; if (!landD[i]) continue;
        const q = sph((x + 0.5) / DW, (y + 0.5) / DH), d = arc(q, ct.p); if (d > reach) continue;
        const wob = 1 + 0.55 * fbm3(q[0] * 9, q[1] * 9, q[2] * 9, sd + 7, 3);   // sprawl along some directions more than others
        dens[i] += Math.pow(ct.size, 0.6) * Math.exp(-2 * (d / (ct.rad * wob)) ** 2);
      }
    }
  }
  const towns = P.civTowns ?? 0.5;
  for (let y = 0; y < DH; y++) for (let x = 0; x < DW; x++) {
    const i = y * DW + x; if (!landD[i]) continue;
    const q = sph((x + 0.5) / DW, (y + 0.5) / DH), n = 0.5 + 0.5 * fbm3(q[0] * 40, q[1] * 40, q[2] * 40, sd + 3, 3);
    dens[i] += towns * 0.02 * sBD[i] / Math.max(mB, 1e-6) * n * n + 1e-7 * n;   // the noise also orders the empty land
  }
  // ---- the built share: the density's rank over the land -> Earth's spread of built share, scaled to the setting ----
  const target = clamp(P.civBuilt ?? 0.034, 0, 1), Q = CV.builtQ;
  const idx = []; let wL = 0;
  for (let i = 0; i < ND; i++) if (landD[i]) { idx.push(i); wL += aD[i]; }
  idx.sort((a, b) => dens[a] - dens[b]);
  const pr = new Float32Array(idx.length); { let acc = 0; for (let k = 0; k < idx.length; k++) { const w = aD[idx[k]]; pr[k] = (acc + w / 2) / Math.max(wL, 1e-9); acc += w; } }
  const qAt = (p) => { const t = p * (Q.length - 1), i = Math.min(Q.length - 2, Math.floor(t)); return Q[i] + (Q[i + 1] - Q[i]) * (t - i); };
  const qv = Float32Array.from(pr, qAt);
  const meanWith = (k, m) => { let s = 0; for (let j = 0; j < idx.length; j++) s += (Math.min(1, qv[j] * k) * (1 - m) + m) * aD[idx[j]]; return s / Math.max(wL, 1e-9); };
  const KMAX = 40; let kk = 1, mm = 0;
  if (target <= 0 || !idx.length) kk = 0;
  else if (meanWith(KMAX, 0) >= target) { let lo = 0, hi = KMAX; for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (meanWith(mid, 0) < target) lo = mid; else hi = mid; } kk = (lo + hi) / 2; }
  else { kk = KMAX; const A = meanWith(KMAX, 0); mm = clamp((target - A) / Math.max(1 - A, 1e-6), 0, 1); }   // past what Earth's spread gives: all land fills in
  const built = new Float32Array(ND), rank = new Float32Array(ND);
  for (let j = 0; j < idx.length; j++) { built[idx[j]] = kk ? Math.min(1, qv[j] * kk) * (1 - mm) + mm : 0; rank[idx[j]] = pr[j]; }
  // ---- halos: the lights' glow, and where people are (farms gather near them) ----
  const halo = blurField(built, DW, DH, 2, 2), near = blurField(built, DW, DH, 10, 10);
  let nMax = 0; for (let i = 0; i < ND; i++) nMax = Math.max(nMax, near[i]);
  // ---- farmland: crops where they grow, more of it near people, never on built ground ----
  const ftarget = clamp(P.civFarm ?? 0.12, 0, 1), farm = new Float32Array(ND);
  const base = new Float32Array(ND);
  for (let i = 0; i < ND; i++) if (landD[i]) base[i] = sCD[i] * (0.25 + 0.75 * Math.sqrt(nMax > 0 ? near[i] / nMax : 0));
  const farmWith = (g) => { let s = 0; for (const i of idx) s += Math.min(1 - built[i], base[i] * g) * aD[i]; return s / Math.max(wL, 1e-9); };
  if (ftarget > 0 && idx.length) {
    let lo = 0, hi = 1; while (farmWith(hi) < ftarget && hi < 1e6) hi *= 2;
    for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (farmWith(mid) < ftarget) lo = mid; else hi = mid; }
    const g = (lo + hi) / 2; for (const i of idx) farm[i] = Math.min(1 - built[i], base[i] * g);
  }
  // ---- roads: each city to its nearest neighbours within reach, over land ----
  const road = new Float32Array(RW * RH), reachR = (P.civRoadReach ?? 10) * Math.PI / 180, edges = [];
  const wetAt = (p) => { const [u, v] = uvOf(p), x = Math.min(EW - 1, Math.floor(u * EW)), y = Math.min(EH - 1, Math.floor(v * EH)); return !land[y * EW + x]; };
  if ((P.civRoads ?? 1) > 0 && cities.length > 1) {
    const seen = new Set();
    cities.forEach((a, ia) => {
      const nb = cities.map((b, ib) => [ib, arc(a.p, b.p)]).filter(([ib, d]) => ib !== ia && d < reachR).sort((x, y) => x[1] - y[1]);
      const pick = nb.slice(0, 2 + Math.round((P.civRoads ?? 1)));
      const bigger = nb.find(([ib]) => ib < ia); if (bigger && !pick.includes(bigger)) pick.push(bigger);
      for (const [ib, d] of pick) {
        const k = ia < ib ? ia + ',' + ib : ib + ',' + ia; if (seen.has(k)) continue; seen.add(k);
        const b = cities[ib]; let wet = 0; for (let s = 1; s < 24; s++) { const t = s / 24, p = norm(a.p.map((v, j) => v * (1 - t) + b.p[j] * t)); if (wetAt(p)) wet++; }
        if (wet > 3) continue;
        edges.push([ia, ib, d]);
      }
    });
    for (const [ia, ib, d] of edges) {
      const a = cities[ia].p, b = cities[ib].p, nrm = norm(cross(a, b)), w = 0.35 + 0.65 * Math.sqrt(Math.min(cities[ia].size, cities[ib].size) / cities[0].size);
      const f1 = 2 + rnd() * 3, f2 = 5 + rnd() * 6, ph1 = rnd() * 6.28, ph2 = rnd() * 6.28, amp = d * 0.07;
      const steps = Math.ceil(d / Math.PI * RH * 2.5);
      for (let s = 0; s <= steps; s++) {
        const t = s / steps, sn = Math.sin(d), wa = Math.sin((1 - t) * d) / sn, wb = Math.sin(t * d) / sn;
        const off = amp * Math.sin(Math.PI * t) * (0.6 * Math.sin(t * f1 * Math.PI + ph1) + 0.4 * Math.sin(t * f2 * Math.PI + ph2));
        const p = norm([a[0] * wa + b[0] * wb + nrm[0] * off, a[1] * wa + b[1] * wb + nrm[1] * off, a[2] * wa + b[2] * wb + nrm[2] * off]);
        const [u, v] = uvOf(p), fx = u * RW - 0.5, fy = v * RH - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
        for (const [dx, dy, ww] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]]) {
          const y = y0 + dy; if (y < 0 || y >= RH) continue; const i = y * RW + (((x0 + dx) % RW) + RW) % RW;
          road[i] = Math.max(road[i], w * Math.min(1, ww * 1.6));
        }
      }
    }
  }
  // ---- arcologies: rings of light around some of the biggest cities, with smaller circles beside them ----
  const ringA = new Float32Array(MAXR * 4), ringB = new Float32Array(MAXR * 4); let nR = 0;
  const rp = P.civRings ?? 0, rs = P.civRingSize ?? 1;
  if (rp > 0) for (const ct of cities) {
    if (nR >= MAXR - 1) break;
    if (rnd() >= rp) continue;
    const add = (p, rad, n, inten) => { if (nR >= MAXR) return; ringA.set([p[0], p[1], p[2], rad], nR * 4); ringB.set([n, rnd() * 100, inten, rnd() < 0.4 ? 1 : 0], nR * 4); nR++; };
    const big = (0.7 + 2.6 * Math.sqrt(ct.size / cities[0].size)) * rs * Math.PI / 180, inten = 0.55 + 0.45 * Math.sqrt(ct.size / cities[0].size);
    add(ct.p, big, 3 + Math.floor(rnd() * 5), inten);
    const sat = Math.floor(rnd() * 4);
    for (let s = 0; s < sat; s++) {
      const t = norm(cross(ct.p, [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5])), off = big * (1.1 + rnd() * 1.3);
      add(norm(ct.p.map((v, j) => v * Math.cos(off) + t[j] * Math.sin(off))), big * (0.25 + rnd() * 0.35), 2 + Math.floor(rnd() * 4), inten * 0.8);
    }
  }
  // ---- to the GPU ----
  const Dd = new Float32Array(ND * 4);
  for (let i = 0; i < ND; i++) { Dd[i * 4] = built[i]; Dd[i * 4 + 1] = farm[i]; Dd[i * 4 + 2] = halo[i]; Dd[i * 4 + 3] = built[i] > 0 ? rank[i] : 0; }
  const Rd = new Uint8Array(RW * RH * 4);
  for (let i = 0; i < RW * RH; i++) Rd[i * 4] = Math.round(clamp(road[i], 0, 1) * 255);
  const Z = old || {};
  c.free(Z.D); c.free(Z.R);
  Z.D = c.tex(DW, DH, 'rgba32f', Dd); Z.R = c.tex(RW, RH, 'rgba8', Rd);
  let sb = 0, sf = 0; for (const i of idx) { sb += built[i] * aD[i]; sf += farm[i] * aD[i]; }
  Object.assign(Z, {key, ringA, ringB, nR, cities, stats: {built: wL ? sb / wL : 0, farm: wL ? sf / wL : 0, cities: cities.length, riverCities: cities.filter(q => q.river).length, roads: edges.length, rings: nR, ms: Math.round(performance.now() - t0)}});
  c.civFields.set(id, Z);
  return Z;
}

// the colour tables: built-up land and crops by climate (sRGB), on the cover table's axes
function civTables(c) {
  if (c.civTables) return c.civTables;
  const E = PRI(); if (!E || !E.civ) return null;
  const [, , NT] = E.cover.t, [, , NH] = E.cover.h;
  const mk = (src) => { const a = new Float32Array(NT * NH * 4); for (let i = 0; i < NT * NH; i++) a.set([src[i * 3], src[i * 3 + 1], src[i * 3 + 2], 1], i * 4); return c.tex(NH, NT, 'rgba32f', a, {clampS: true}); };
  return (c.civTables = {B: mk(E.civ.builtRgb), C: mk(E.civ.cropRgb)});
}

// ---------- the layer (GPU) ----------
const CIV = PG.COMMON + PG.RIVERS + `
uniform vec3 uSeedOff;
uniform sampler2D uCivD, uCivR, uCivBT, uCivCT; uniform vec3 uCovT, uCovH;
uniform float uCivGlow, uCivWhite, uCivHalo, uCivRoadLight, uCivScale, uCivDark, uCivFarmVivid, uCivRingGaps, uVivid, uBright;
uniform vec3 uLightA, uLightB;
uniform vec4 uRingA[${MAXR}], uRingB[${MAXR}]; uniform int uRingN;
vec2 ctab( float T, float rh ) { return vec2( clamp( ( rh - uCovH.x ) / ( uCovH.y - uCovH.x ), 0.5 / uCovH.z, 1.0 - 0.5 / uCovH.z ),
                                             clamp( ( T - uCovT.x ) / ( uCovT.y - uCovT.x ), 0.5 / uCovT.z, 1.0 - 0.5 / uCovT.z ) ); }
float phiN( float x ) { return 0.5 * ( 1.0 + tanh( 0.7978845608 * ( x + 0.044715 * x * x * x ) ) ); }   // the normal CDF
// covers about s of the area: a noise of unit spread through its CDF, cut at 1 - s; soft where finer than a pixel
float shareMask( float s, float n ) { float u = phiN( n ), w = clamp( fwidth( u ) * 0.75, 0.01, 0.5 ); return smoothstep( 1.0 - s - w, 1.0 - s + w, u ); }
float lineOf( float d, float px, float wd ) { return 1.0 - smoothstep( wd, wd + px, d ); }
void layerMat( vec2 uv, vec3 P, vec4 a, vec4 b, vec4 c, inout Mat m, inout Cov k ) {
  float h = a.a, e = elevOfH( h ), aa = max( fwidth( h ) * 0.75, 1e-6 );
  float land = uFluid > 0.5 ? smoothstep( uFluidH - aa, uFluidH + aa, h ) : 1.0;
  if( abs( b.a - 4.0 ) < 0.5 || abs( b.a - 6.0 ) < 0.5 ) land = 0.0;   // ice, on land or water
  // rivers and lakes (the Ocean's own): the city stops at the bank
  float aaE = max( fwidth( e ) * 0.75, 1e-6 ), px = max( length( dFdx( P ) ), length( dFdy( P ) ) );
  if( uRivOn > 0.5 && land > 0.0 ) { float lv; land *= 1.0 - max( riverWater( P, px ), lakeWater( P, e, aaE, lv ) ); }
  vec4 D = texture( uCivD, uv ); float road = texture( uCivR, uv ).r;
  float s = D.r, f = D.g;
  vec4 cl = texture( uClim, uv ); float T = cl.r + uLapse * max( e, 0.0 ) * uPeakKm, rh = cl.g; vec2 tc = ctab( T, rh );
  vec3 q = P * 150.0 * uCivScale + uSeedOff;
  float pxc = length( fwidth( q ) );   // cells of q per pixel
  // the city fabric, covering the pixel's built share
  float urban = shareMask( s, fbm( q, 5, 2.0, 0.55 ) / 0.21 ) * step( 1e-4, s );
  // streets: the edges of cells at two scales, nodes at their centres; faded to their mean where finer than a pixel
  vec2 w1 = worley( q * 1.6 ), w2 = worley( q * 6.0 + vec3( 3.3, 1.1, 7.7 ) );
  float f1 = 1.0 - smoothstep( 0.3, 0.9, pxc * 1.6 ), f2 = 1.0 - smoothstep( 0.3, 0.9, pxc * 6.0 );
  float st1 = mix( 0.3, lineOf( w1.y - w1.x, fwidth( w1.y - w1.x ), 0.05 ), f1 ), st2 = mix( 0.25, lineOf( w2.y - w2.x, fwidth( w2.y - w2.x ), 0.07 ), f2 );
  float streets = max( st1, st2 * 0.7 ), nodes = mix( 0.15, 1.0 - smoothstep( 0.0, 0.14, w1.x ), f1 );
  // arcologies: rings of light, broken into arcs, some with spokes
  float ringL = 0.0;
  for( int i = 0; i < ${MAXR}; ++i ) {
    if( i >= uRingN ) break;
    vec4 A = uRingA[i], B = uRingB[i];
    float d = acos( clamp( dot( P, A.xyz ), -1.0, 1.0 ) ) / A.w;
    if( d > 1.08 ) continue;
    vec3 t1 = normalize( cross( A.xyz, abs( A.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ) ) ), t2 = cross( A.xyz, t1 );
    float th = atan( dot( P, t2 ), dot( P, t1 ) );
    float fr = d * B.x, ring = floor( fr + 0.5 );
    float ln = ring >= 1.0 ? lineOf( abs( fr - ring ), fwidth( fr ), 0.05 ) : 0.0;
    float gap = fbm( vec3( cos( th ) * 1.7, sin( th ) * 1.7, ring * 3.1 + B.y ), 3, 2.0, 0.5 );
    ln *= smoothstep( uCivRingGaps - 0.55, uCivRingGaps - 0.45, 0.5 + gap );
    if( B.w > 0.5 ) { float sp = abs( fract( th / 6.2831853 * 12.0 + B.y ) - 0.5 ); ln = max( ln, lineOf( sp, fwidth( th / 6.2831853 * 12.0 ), 0.04 ) * step( 0.3, d ) * 0.7 ); }
    ringL = max( ringL, ln * B.z * ( 1.0 - smoothstep( 0.98, 1.08, d ) ) );
  }
  urban = max( urban, ringL * 0.85 );
  // farmland: a patchwork of fields
  float farm = 0.0; vec3 fcol = vec3( 0.0 );
  if( f > 0.0005 ) {
    farm = shareMask( f, fbm( q * 0.6 + vec3( 4.1, 1.7, 9.3 ), 4, 2.0, 0.5 ) / 0.21 ) * ( 1.0 - urban );
    vec3 r3 = rand3( ivec3( floor( q * 1.1 ) ) + ivec3( 7, 3, 1 ) );
    vec2 wf = worley( q * 1.1 + vec3( 0.5 ) );
    fcol = texture( uCivCT, tc ).rgb * ( 0.78 + 0.44 * r3.x );
    fcol = hueShift( fcol, ( r3.y - 0.5 ) * 36.0, uCivFarmVivid * ( 0.75 + 0.7 * r3.z ), 0.0 );
    fcol *= 1.0 - 0.22 * mix( 0.2, lineOf( wf.y - wf.x, fwidth( wf.y - wf.x ), 0.03 ), 1.0 - smoothstep( 0.3, 0.9, pxc * 1.1 ) );
    fcol = hueShift( fcol, 0.0, uVivid, uBright );
  }
  vec3 bcol = texture( uCivBT, tc ).rgb * ( 0.82 + 0.36 * ( 0.5 + 0.5 * fbm( q * 2.5, 3, 2.0, 0.5 ) ) );
  bcol = hueShift( bcol * ( 1.0 + 0.25 * streets ), 0.0, uVivid, uBright ) * ( 1.0 - uCivDark );
  vec3 col = mix( a.rgb, fcol, farm );
  col = mix( col, bcol, urban );
  col = mix( col, bcol * 0.95, clamp( road, 0.0, 1.0 ) * 0.35 * ( 1.0 - urban ) );
  // lights: filaments (cell edges at three scales, the widest showing even on small maps) and knots at the cells'
  // hearts, over the built land; brighter toward the centres (D.a: the density's rank), so even an ecumenopolis has
  // bright clusters and dim stretches; the glow around cities; the roads
  vec2 w0 = worley( q * 0.42 + vec3( 9.1, 2.2, 5.5 ) );
  float f0 = 1.0 - smoothstep( 0.35, 1.0, pxc * 0.42 );
  float net0 = mix( 0.35, lineOf( w0.y - w0.x, fwidth( w0.y - w0.x ), 0.04 ), f0 ), knot = mix( 0.2, 1.0 - smoothstep( 0.0, 0.22, w0.x ), f0 );
  float dots = mix( 0.75, 0.55 + 0.45 * step( 0.45, fract( fbm( q * 9.0, 2, 2.0, 0.5 ) * 7.0 ) ), f2 );   // lights come in strings of dots
  float net = max( max( net0, st1 * 0.85 ), st2 * 0.6 ) * dots;
  float cen = D.a * D.a * D.a;
  float lit = sqrt( s ) * ( 0.06 + 0.94 * cen ) * ( 0.1 + 0.9 * max( net, knot * ( 0.4 + 0.6 * cen ) ) ) * 1.3 + ringL * 0.95;
  lit += D.b * uCivHalo * ( 0.5 + 0.5 * cen ) + road * uCivRoadLight;
  vec3 lc = mix( uLightA, uLightB, step( 1.0 - uCivWhite, rand3( ivec3( floor( q * 0.3 ) ) + ivec3( 11, 5, 2 ) ).x ) );   // districts of one colour
  vec3 em = max( c.rgb, lc * lit * uCivGlow * land );
  m = Mat( clamp( col, 0.0, 1.0 ), h, mix( mix( b.r, 0.9, farm ), 0.72, urban ), b.g, em, 0.0 );
  float on = ( uPView == 0 || uPView == 6 ) ? land : 0.0;
  if( uPView == 7 ) {   // where the civilisation is: built white, farms gold, roads orange, light halos
    m.col = land > 0.5 ? vec3( 0.05 ) + vec3( 0.75, 0.6, 0.15 ) * f + vec3( 0.9, 0.4, 0.1 ) * max( road, ringL ) + vec3( 0.25 ) * D.b + vec3( 1.0 ) * sqrt( s ) : vec3( 0.02, 0.04, 0.08 );
    m.em = c.rgb; on = 1.0; }
  k = Cov( on, 0.0, on, on, 0.0 ); }`;

const hex3 = h => K().hex3(h);
G.planetCiv = {
  label: 'Civilisation', icon: '🏙', hidden: true, planet: true,
  glsl: CIV,
  prepare(c, doc, L) { const F = PG.fields(c, doc, L); return F ? {F, Z: civFields(c, doc, L, F)} : null; },
  bind(c, doc, L, st) {
    const T = civTables(c);
    if (!st || !st.Z || !T) { c.u1f('uOpacity', 0); return; }   // no planet, or no priors: the layer changes nothing
    const P = PG.common(c, doc, L, st.F), Z = st.Z, cov = PRI().cover;
    c.sampler('uCivD', Z.D); c.sampler('uCivR', Z.R); c.sampler('uCivBT', T.B); c.sampler('uCivCT', T.C);
    c.u3f('uCovT', cov.t); c.u3f('uCovH', cov.h);
    c.u1f('uCivGlow', P.civGlow ?? 0.6); c.u1f('uCivWhite', P.civWhite ?? 0.25); c.u1f('uCivHalo', P.civHalo ?? 0.35); c.u1f('uCivRoadLight', (P.civRoadLight ?? 0.5) * Math.min(1, P.civRoads ?? 1));
    c.u1f('uCivScale', P.civScale ?? 1); c.u1f('uCivDark', P.civDark ?? 0); c.u1f('uCivFarmVivid', P.civFarmVivid ?? 1); c.u1f('uCivRingGaps', P.civRingGaps ?? 0.5);
    c.u1f('uVivid', P.vivid ?? 1.5); c.u1f('uBright', P.brightness ?? 0.15);
    c.u3f('uLightA', hex3(P.civLight || '#ffb35c')); c.u3f('uLightB', hex3(P.civLight2 || '#e6edff'));
    PG.riverUniforms(c, P, L.params.planet, st.F);
    c.gl.uniform4fv(c.L('uRingA[0]'), Z.ringA); c.gl.uniform4fv(c.L('uRingB[0]'), Z.ringB); c.u1i('uRingN', Z.nR);
  },
  specs: () => [{t: 'btn', l: '🏙 Edit civilisation…', fn: (l) => open(l.params.planet)},
    {t: 'n', l: 'Every setting is on the Planet menu\'s Civilisation tab. This layer\'s blend, opacity, mask and region work as on any layer.'}],
  defaults: () => ({}),
  make: () => ({channels: {color: true, height: false, rough: true, emissive: true, clouds: false}, region: '', params: {planet: ''}}),
  hint: 'Cities, towns, roads and farmland where Earth\'s people build and farm (Esri land cover in TerraMesh, by climate, height and coast), and their lights.',
};

// ---------- the button: a Civilisation layer on the planet, then its tab ----------
function planetIds(doc) { return Object.keys((doc && doc.planets) || {}).filter(id => (doc.layers || []).some(l => l.params && l.params.planet === id)); }
function ensureLayer(A, id) {
  const d = A.doc;
  if (d.layers.some(l => l.type === 'planetCiv' && l.params.planet === id)) return null;
  const P = d.planets[id];
  for (const [k, v] of Object.entries(M.civDefaults())) if (P[k] === undefined) P[k] = v;
  const l = A.makeLayer('planetCiv', {name: 'Civilisation', params: {planet: id}});
  // above the planet's surface layers, under its clouds
  const mine = d.layers.map((x, i) => [x, i]).filter(([x]) => x.params && x.params.planet === id);
  const clouds = mine.find(([x]) => x.type === 'planetClouds');
  const at = clouds ? clouds[1] : (mine.length ? mine[mine.length - 1][1] + 1 : d.layers.length);
  d.layers.splice(at, 0, l);
  return l;
}
function open(id) {
  const A = window.LAYERS && window.LAYERS.planet, PM = window.PLANET_MENU;
  if (!A || !PM) return;
  if (PM.state && PM.state.mode === 'new') {   // building a new planet: it gets a civilisation too
    const l = ensureLayer(A, PM.state.id); if (l) { A.renderAll(); A.requestCompose(0); }
    PM.showTab('Civilisation'); return;
  }
  const ids = planetIds(A.doc), sel = window.LAYERS._debug && window.LAYERS._debug.selected && window.LAYERS._debug.selected();
  id = id || (sel && sel.params && ids.includes(sel.params.planet) ? sel.params.planet : ids[0]);
  if (!id) {   // no planet yet: make one, with a civilisation
    PM.open('new');
    if (!PM.state) return;
    ensureLayer(A, PM.state.id); A.renderAll(); A.requestCompose(0);
    PM.showTab('Civilisation'); return;
  }
  PM.close(true);
  A.beforeChange('');
  const l = ensureLayer(A, id);
  if (l) { A.renderAll(); A.requestCompose(0); }
  PM.open('edit', id, {tab: 'Civilisation', added: l ? l.id : null});
}
function stats(c, id) { const Z = c && c.civFields && c.civFields.get(id); return Z ? Z.stats : null; }
window.CIV = {open, stats, civFields, SHAPE};
})();

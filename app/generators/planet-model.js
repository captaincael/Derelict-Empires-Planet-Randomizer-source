// The Planet generator's model: one set of settings that shapes a whole planet (body, continents, relief, oceans,
// atmosphere, climate, life, ice, clouds, surface), its presets, and the climate curves worked out on the CPU from
// those settings and the Earth priors (data/earth-priors.js: WorldClim, GEBCO and TerraMesh, distilled by
// scripts/planetdata).
//
// A planet lives in the document as doc.planets[id]; its layers (planet-gpu.js: Terrain, Land cover, Ocean, Ice,
// Clouds) carry params.planet = id and read the settings from there, so the menu (planet-menu.js) edits one object
// and every layer follows.
(function () {
'use strict';
const E = window.EARTH_PRIORS || null;
const S = (...s) => s.map(([p, c]) => ({p, c}));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------- the settings ----------
const ROCK = () => S([0, '#6b6152'], [0.15, '#7d705d'], [0.4, '#8a7c68'], [0.7, '#968c80'], [1, '#d8d6d2']);
const BASIN = () => S([0, '#b9a57e'], [0.3, '#8c7a62'], [0.7, '#5e5550'], [1, '#3a3634']);
const WATER = () => S([0, '#2a8c9c'], [0.06, '#1d5a7c'], [0.3, '#0e2a49'], [1, '#06182e']);
const ICEW = () => S([0, '#cfe3ee'], [0.3, '#a9c7da'], [1, '#7fa4bf']);
const LAVA = () => S([0, '#ff8a2a'], [0.08, '#e0561a'], [0.4, '#a8230a'], [1, '#7a1505']);
const gainLand = E ? E.relief.gainLand : 0.75;
function defaults() {
  return {
    seed: 1, preset: 'Earth-like', view: 'result',
    // body
    radiusKm: 6371, tilt: 23.44, dayHours: 24, cells: 0, starLight: 1, albedo: 0.3, peakKm: 8.8, trenchKm: 11, tectonics: 1,
    // continents and plates (the Topobathy settings)
    landFraction: 0.29, continentScale: 1.6, continentWarp: 0.6, coastRoughness: 0.5, plates: 12, plateInfluence: 0.5, plateWarp: 0.25, plateSpeed: 1, guideStrength: 0.6,
    // relief
    datum: 0.5, landRelief: 0.35, lowlands: 0.12, uplift: 0.35, hills: 0.35, hillScale: 8, mountains: 0.8, mountainWidth: 4, ranges: 0.3, rifts: 0.3,
    plateaus: 0, plateauSteps: 6, mountainShare: E && E.mountains ? E.mountains.share : 0.25, rangeChains: 1, erosion: 0.5, hypsometry: 0.6, earthDetail: 0.5, detailScale: 1, craters: 0, craterScale: 6, craterDepth: 0.6,
    seaDepth: 0.3, shelfWidth: 0.12, shelfDepth: 0.08, slopeWidth: 0.12, abyssDepth: 0.65, abyssHills: 0.3, ridges: 0.6, trenches: 0.6, seamounts: 0.3,
    // oceans
    fluid: 'liquid', fluidLevel: 0, flatten: true, deepAt: 0.15, fluidGradient: WATER(), fluidRough: 0.15, rivers: 15, fluidEmissive: '#d03a00', fluidGlow: 1,
    // atmosphere
    pressure: 1, greenhouse: 33, heatTransport: 1, cloudCover: 0.36, cloudScale: 2.6, cloudStretch: 1.5, cloudSwirl: 1.5, cloudSharp: 1,
    // climate
    tempOffset: 0, moisture: 1, rainShadow: 1, humiditySpread: 1, regional: 1, seasonality: 1, lapse: E ? E.climate.lapse : -5.5,
    // life
    life: true, vegDensity: 1, vegHue: 0, vegSat: 1, vegBright: 0, patchiness: 0.6, realism: 0.2, vivid: 1.5, brightness: 0.15,
    // ice
    polarIce: true, iceLine: -3, seaIce: true, seaIceT: -8, iceColor: '#eef3f8', iceRough: 0.45, iceEdge: 0.5,
    // surface
    gradient: ROCK(), basinGradient: BASIN(), soilRock: 0.15, soilHue: 0, soilSat: 1, soilBright: 0, landRough: 0.85, basinRough: 0.85,
    rockGain: gainLand,
    // civilisation (civ.js; the layer is added by its own button): Earth today by default
    ...civDefaults(),
  };
}
// Earth's built-up and farmed shares of land (Esri land cover in TerraMesh: 3.4% and 12%)
const EC = () => (E && E.civ) || {builtShare: 0.034, cropShare: 0.12};
function civDefaults() {
  return {
    civPreset: 'Earth today', civBuilt: EC().builtShare, civFarm: EC().cropShare, civCities: 160, civZipf: 1, civCitySize: 1, civCluster: 1.5, civClimate: 1, civCoast: 1, civRivers: 0.5,
    civTowns: 0.5, civRoads: 1, civRoadReach: 10, civRings: 0, civRingSize: 1, civRingGaps: 0.5,
    civGlow: 0.6, civLight: '#ffb35c', civLight2: '#e6edff', civWhite: 0.25, civHalo: 0.35, civRoadLight: 0.5, civScale: 1, civDark: 0, civFarmVivid: 1,
  };
}
// development presets (the Civilisation tab's first row): each sets these keys
const CIV_PRESETS = {
  'None': {civBuilt: 0, civFarm: 0, civCities: 0, civRoads: 0, civTowns: 0, civRings: 0},
  'Frontier': {civBuilt: 0.004, civFarm: 0.03, civCities: 40, civRoads: 0.6, civTowns: 0.2, civRings: 0, civCluster: 2.5},
  'Earth today': {},
  'Dense': {civBuilt: 0.15, civFarm: 0.3, civCities: 320, civRoads: 1.5, civTowns: 1, civHalo: 0.5, civRings: 0},
  'Ecumenopolis': {civBuilt: 0.97, civFarm: 0, civCities: 500, civRoads: 2, civTowns: 2, civClimate: 0.2, civCluster: 0.5, civDark: 0.45, civGlow: 0.45, civHalo: 0.5, civRings: 0.1},
  'Arcology world': {civBuilt: 0.02, civFarm: 0.02, civCities: 70, civRoads: 1.2, civTowns: 0.2, civRings: 0.85, civRingSize: 1.4, civLight: '#ff9a3c', civWhite: 0, civDark: 0.2, civGlow: 0.9},
};
const CIV_KEYS = Object.keys(civDefaults());
function civPreset(name) { return Object.assign(civDefaults(), clone(CIV_PRESETS[name] || {}), {civPreset: CIV_PRESETS[name] ? name : 'Earth today'}); }
// the settings that only colour things: changing them leaves the elevation and climate fields alone
const COLOUR_ONLY = new Set(['preset', 'view', 'vivid', 'brightness', 'fluidGradient', 'fluidRough', 'rivers', 'fluidEmissive', 'fluidGlow', 'cloudCover', 'cloudScale', 'cloudStretch', 'cloudSwirl', 'cloudSharp',
  'life', 'vegDensity', 'vegHue', 'vegSat', 'vegBright', 'patchiness', 'realism', 'polarIce', 'iceLine', 'seaIce', 'seaIceT', 'iceColor', 'iceRough', 'iceEdge',
  'gradient', 'basinGradient', 'soilHue', 'soilSat', 'soilBright', 'landRough', 'basinRough', 'earthDetail', 'detailScale', 'craters', 'craterScale', 'craterDepth', 'deepAt', 'flatten',
  // the civilisation has fields of its own (civ.js), worked out from these fields
  'civPreset', 'civBuilt', 'civFarm', 'civCities', 'civZipf', 'civCitySize', 'civCluster', 'civClimate', 'civCoast', 'civRivers', 'civTowns', 'civRoads', 'civRoadReach', 'civRings', 'civRingSize', 'civRingGaps',
  'civGlow', 'civLight', 'civLight2', 'civWhite', 'civHalo', 'civRoadLight', 'civScale', 'civDark', 'civFarmVivid']);

// ---------- presets ----------
const PRESETS = {
  'Earth-like': {},
  'Ocean world': {landFraction: 0.08, continentScale: 2.8, seamounts: 0.9, fluidLevel: 0.03, moisture: 1.2, cloudCover: 0.45},
  'Archipelago': {landFraction: 0.18, continentScale: 3.4, continentWarp: 0.9, coastRoughness: 0.9, plates: 18, cloudCover: 0.6, tempOffset: 3},
  'Jungle': {tempOffset: 2, moisture: 1.8, vegDensity: 1.3, rainShadow: 0.5, landFraction: 0.35, cloudCover: 0.35, polarIce: false, tilt: 8, greenhouse: 36, heatTransport: 1.4},
  'Desert': {landFraction: 0.62, moisture: 0.45, tempOffset: 9, greenhouse: 42, cloudCover: 0.2, fluidLevel: -0.1, vegDensity: 0.6, soilHue: 8, soilSat: 1.2, soilRock: 0},
  'Tundra': {tempOffset: -14, greenhouse: 22, moisture: 0.85, cloudCover: 0.5, landFraction: 0.4},
  'Snowball': {tempOffset: -32, greenhouse: 10, fluid: 'ice', moisture: 0.5, cloudCover: 0.3, landFraction: 0.3, life: false, fluidGradient: ICEW(), fluidRough: 0.35},
  'Mars-like': {radiusKm: 3390, tilt: 25.2, dayHours: 24.6, pressure: 0.006, greenhouse: 5, starLight: 0.43, albedo: 0.25, fluid: 'none', landFraction: 0.55, plates: 4,
    mountains: 0.5, ranges: 0.2, ridges: 0.2, trenches: 0.2, peakKm: 21, craters: 0.7, life: false, moisture: 0.2, cloudCover: 0.05, soilRock: 0.85, soilSat: 1.1,
    gradient: S([0, '#6e3a22'], [0.3, '#8a4a2a'], [0.6, '#a05e3a'], [1, '#c8a080']), basinGradient: S([0, '#9a5a36'], [0.5, '#7a4228'], [1, '#4a2a1c']), iceLine: -85, seaIce: false, iceColor: '#f2ece6'},
  'Airless moon': {radiusKm: 1737, tilt: 1.5, pressure: 0, greenhouse: 0, fluid: 'none', landFraction: 0.6, plates: 3, tectonics: 0.2, mountains: 0.2, ranges: 0.1, rifts: 0.1,
    ridges: 0.1, trenches: 0.1, craters: 1.2, craterScale: 5, life: false, moisture: 0, cloudCover: 0, polarIce: false, seaIce: false, soilRock: 1, soilSat: 0.2,
    gradient: S([0, '#4a4846'], [0.5, '#76726e'], [1, '#a8a49e']), basinGradient: S([0, '#5a5754'], [1, '#2e2c2a'])},
  'Lava world': {fluid: 'lava', landFraction: 0.5, fluidLevel: -0.05, mountains: 1.1, rifts: 0.8, tempOffset: 60, greenhouse: 120, life: false, moisture: 0.1, cloudCover: 0.25,
    fluidGradient: LAVA(), fluidRough: 0.6, fluidGlow: 0.8, polarIce: false, seaIce: false, soilRock: 0.8, soilSat: 0.5,
    gradient: S([0, '#14100e'], [0.3, '#241d19'], [0.6, '#3d322b'], [1, '#7d6e62']), basinGradient: S([0, '#2a221d'], [1, '#14100e'])},
  'Alien (violet)': {vegHue: 150, vegSat: 1.3, tempOffset: 4, moisture: 1.1, cloudCover: 0.5, fluidGradient: S([0, '#3a9c8c'], [0.06, '#1d6a6c'], [0.3, '#0e3a49'], [1, '#061e2e'])},
};
const PRESET_NAMES = Object.keys(PRESETS);
const clone = o => JSON.parse(JSON.stringify(o));
function fromPreset(name, seed) {
  const p = Object.assign(defaults(), clone(PRESETS[name] || {}));
  p.preset = PRESETS[name] ? name : 'Earth-like'; p.seed = seed ?? 1;
  return p;
}
// Randomize: a new seed and a shuffle of the shape settings around the current ones (the preset's character stays)
const JITTER = {landFraction: [0.6, 1.5, 0.02, 0.85], continentScale: [0.7, 1.4, 0.4, 6], continentWarp: [0.6, 1.6, 0, 3], coastRoughness: [0.6, 1.6, 0, 2],
  plates: [0.6, 1.5, 2, 24], plateSpeed: [0.7, 1.3, 0, 2], mountains: [0.7, 1.4, 0, 2], ranges: [0.5, 1.8, 0, 2], hills: [0.6, 1.5, 0, 2], tilt: [0.5, 1.6, 0, 60],
  moisture: [0.85, 1.15, 0, 2], cloudCover: [0.8, 1.2, 0, 1]};
function randomize(p, rnd = Math.random) {
  const q = clone(p);
  q.seed = Math.floor(rnd() * 1e9);
  for (const [k, [a, b, lo, hi]] of Object.entries(JITTER)) {
    if (!(k in q)) continue;
    const base = q[k] || (k === 'tilt' ? 10 : 0);
    let v = base * (a + (b - a) * rnd());
    v = clamp(v, lo, hi);
    q[k] = k === 'plates' ? Math.round(v) : Math.round(v * 1000) / 1000;
  }
  return q;
}

// ---------- the climate curves (CPU), by latitude 0..90 ----------
// Annual-mean insolation (relative to the solar constant / pi) at a latitude for an axial tilt: circular orbit.
function insolation(latDeg, tiltDeg) {
  const phi = latDeg * Math.PI / 180, eps = tiltDeg * Math.PI / 180;
  let s = 0; const N = 96;
  for (let i = 0; i < N; i++) {
    const lam = (i + 0.5) / N * 2 * Math.PI, dec = Math.asin(Math.sin(eps) * Math.sin(lam));
    const x = -Math.tan(phi) * Math.tan(dec), h0 = x >= 1 ? 0 : x <= -1 ? Math.PI : Math.acos(x);
    s += h0 * Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.sin(h0);
  }
  return s / N;
}
function profile(tiltDeg) {   // 91 values (0..90 deg), area-mean 1
  const q = [], n = 91; let m = 0, w = 0;
  for (let i = 0; i < n; i++) { q.push(insolation(i, tiltDeg)); const c = Math.cos(i * Math.PI / 180); m += q[i] * c; w += c; }
  return q.map(v => v / (m / w));
}
// a prior array (2 degree bins from -90) at a latitude: linear between the bins, both hemispheres averaged where both
// have data, gaps bridged
function priorAt(arr, latDeg) {
  if (!arr) return null;
  const lat = E.climate.lat;
  const at = (L) => {   // interpolated at a signed latitude, null without data within 6 degrees
    let lo = -1, hi = -1;
    for (let i = 0; i < lat.length; i++) if (arr[i] !== null && arr[i] !== undefined) { if (lat[i] <= L) lo = i; else if (hi < 0) hi = i; }
    if (lo >= 0 && hi >= 0 && lat[hi] - lat[lo] <= 12) return arr[lo] + (arr[hi] - arr[lo]) * (L - lat[lo]) / (lat[hi] - lat[lo]);
    if (lo >= 0 && L - lat[lo] < 6) return arr[lo];
    if (hi >= 0 && lat[hi] - L < 6) return arr[hi];
    return null;
  };
  const vals = [at(latDeg), at(-latDeg)].filter(v => v !== null);
  if (vals.length) return vals.reduce((x, y) => x + y, 0) / vals.length;
  let best = null, bd = 1e9;   // no data near: the nearest there is
  for (let i = 0; i < lat.length; i++) if (arr[i] !== null) { const d = Math.abs(Math.abs(lat[i]) - latDeg); if (d < bd) { bd = d; best = arr[i]; } }
  return best;
}
// The fit of Earth's land temperature (northern hemisphere, 0..75: the south's is Antarctica's ice plateau) to the
// insolation at Earth's tilt: T = a + k (Q - 1). k sets how strongly insolation turns into temperature.
let FIT = null;
function earthFit() {
  if (FIT) return FIT;
  const q = profile(23.44); let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  if (E) for (let lat = 0; lat <= 74; lat += 2) {
    const i = E.climate.lat.findIndex(v => Math.abs(v - (lat + 1)) < 0.6), t = i >= 0 ? E.climate.tmean[i] : null;
    if (t === null || t === undefined) continue;
    const x = q[lat + 1] - 1; sx += x; sy += t; sxx += x * x; sxy += x * t; n++;
  }
  const k = n > 2 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : 60;
  FIT = {k: isFinite(k) ? k : 60, a: n ? (sy - k * sx) / n : 14};
  return FIT;
}
// circulation cells per hemisphere: Earth's three at a 24 h day; faster spin, more cells
const cellsOf = p => p.cells > 0 ? Math.round(p.cells) : clamp(Math.round(3 * Math.sqrt(24 / Math.max(p.dayHours || 24, 1))), 1, 7);
// a latitude on the planet -> the latitude on Earth with the same place in the circulation (0-30 Hadley, 30-60 Ferrel, 60-90 polar)
function earthLat(lat, n) {
  const w = 90 / n, i = Math.min(n - 1, Math.floor(lat / w)), f = (lat - i * w) / w;
  if (i === 0) return n === 1 ? f * 30 : f * 30;
  if (i === n - 1) return 60 + f * 30;
  return 30 + f * 30;
}
function windU(lat, n) {   // + westerly (blows to the east), - easterly
  const w = 90 / n, i = Math.min(n - 1, Math.floor(lat / w)), f = (lat - i * w) / w;
  const dir = i === 0 || i === n - 1 ? -1 : (i % 2 ? 1 : -1);
  return dir * Math.sin(Math.PI * f) ** 0.5;
}
// Earth's cloudiness by circulation latitude: the ITCZ, clear subtropics, storm tracks, the polar front
function cloudAt(le) {
  const pts = [[0, 0.72], [8, 0.6], [18, 0.36], [26, 0.3], [36, 0.5], [50, 0.74], [62, 0.78], [75, 0.6], [90, 0.45]];
  for (let i = 1; i < pts.length; i++) if (le <= pts[i][0]) { const [a, va] = pts[i - 1], [b, vb] = pts[i]; return va + (vb - va) * (le - a) / (b - a); }
  return 0.45;
}
// the global mean surface temperature (C): radiative balance plus the greenhouse
function globalT(p) {
  const S0 = Math.max(p.starLight ?? 1, 0), A = clamp(p.albedo ?? 0.3, 0, 0.95);
  const teq = 278.6 * Math.pow(S0 * (1 - A), 0.25);
  return teq + (p.greenhouse ?? 33) - 273.15 + (p.tempOffset ?? 0);
}
// equator-to-pole contrast: thick air carries heat poleward (Venus: flat), thin air can't (Mars: steep)
function contrast(p) {
  const pr = Math.max(p.pressure ?? 1, 1e-4);
  return clamp(1 / (1 + 0.3 * Math.log(pr)), 0.12, 2.2) / Math.max(p.heatTransport ?? 1, 0.05);
}
// The curves, 181 latitudes (-90..90): [T sea level, RH coastal, RH interior, wind u] and [range coastal, range interior, cloud, earth lat]
function curves(p) {
  // the fit is to land; the oceans carry heat poleward and even it out (0.8: Earth's zonal means, land and sea)
  const n = cellsOf(p), q = profile(clamp(p.tilt ?? 23.44, 0, 90)), fit = earthFit(), tg = globalT(p), kc = fit.k * 0.8 * contrast(p);
  const seas = clamp((p.tilt ?? 23.44) / 23.44, 0, 3) * (p.seasonality ?? 1);
  const A = new Float32Array(181 * 4), B = new Float32Array(181 * 4);
  for (let j = 0; j < 181; j++) {
    const lat = Math.abs(j - 90), le = earthLat(lat, n);
    const T = tg + kc * (q[lat] - 1);
    let rc = 0.75, ri = 0.55, trc = 10, tri = 20;
    if (E) {
      rc = priorAt(E.climate.rhCoastal, le) ?? 0.75; ri = priorAt(E.climate.rhInterior, le) ?? rc * 0.75;
      trc = priorAt(E.climate.trangeCoastal, lat) ?? 10; tri = priorAt(E.climate.trangeInterior, lat) ?? trc * 1.6;
    }
    A.set([T, Math.min(rc, 1), Math.min(ri, 1), windU(lat, n)], j * 4);
    B.set([trc * seas, tri * seas, cloudAt(le), le], j * 4);
  }
  return {A, B, n, tg};
}

// the cover table as arrays the GPU takes (16 x 16 RGBA): [trees, wetland, grass, bare], [snow, ndvi, -, -], [mean colour]; class colours by T (16 x 5)
// Earth's land rainfall by climate (WorldClim precipitation, scripts/planetdata/precipitation.py): mm a year at a mean
// annual temperature T (C) and relative humidity rh, bilinear in the table (the cover table's axes); null without it
function rainAt(T, rh) {
  const R = E && E.climate.rain;
  if (!R) return null;
  const NT = R.t[2], NH = R.h[2], tb = R.table;
  const x = Math.min(NH - 1, Math.max(0, (rh - R.h[0]) / (R.h[1] - R.h[0]) * NH - 0.5)), y = Math.min(NT - 1, Math.max(0, (T - R.t[0]) / (R.t[1] - R.t[0]) * NT - 0.5));
  const x0 = Math.min(Math.floor(x), NH - 2), y0 = Math.min(Math.floor(y), NT - 2), fx = x - x0, fy = y - y0;
  return (tb[y0 * NH + x0] * (1 - fx) + tb[y0 * NH + x0 + 1] * fx) * (1 - fy) + (tb[(y0 + 1) * NH + x0] * (1 - fx) + tb[(y0 + 1) * NH + x0 + 1] * fx) * fy;
}
// the same table as a texture (x = humidity, y = temperature, mm in .r), for the Rainfall view
function rainTable() {
  const R = E && E.climate.rain;
  if (!R) return null;
  const NT = R.t[2], NH = R.h[2], d = new Float32Array(NT * NH * 4);
  for (let i = 0; i < NT * NH; i++) d[i * 4] = R.table[i];
  return {data: d, NT, NH, t: R.t, h: R.h, earthMean: R.landMeanNoAntarctica};
}
// how much of it falls as water that runs off: a liquid world all of it; an ice world (frozen seas) little; no fluid,
// lava or no air, none
function rainShare(P) {
  const air = Math.min(1, Math.max(0, (P.pressure ?? 1) / 0.05));
  return air * ({liquid: 1, ice: 0.25}[P.fluid] ?? 0);
}

function coverTables() {
  if (!E) return null;
  const c = E.cover, NT = c.t[2], NH = c.h[2];
  const F = new Float32Array(NT * NH * 4), G = new Float32Array(NT * NH * 4), M = new Float32Array(NT * NH * 4), K = new Float32Array(NT * 5 * 4);
  for (let t = 0; t < NT; t++) for (let h = 0; h < NH; h++) {
    const i = t * NH + h, o = (t * NH + h) * 4;   // texture: x = humidity, y = temperature
    F.set([c.frac[i * 5], c.frac[i * 5 + 1], c.frac[i * 5 + 2], c.frac[i * 5 + 3]], o);
    G.set([c.frac[i * 5 + 4], c.ndvi[i], 0, 1], o);
    M.set([c.rgb[i * 3], c.rgb[i * 3 + 1], c.rgb[i * 3 + 2], 1], o);
  }
  for (let t = 0; t < NT; t++) for (let k = 0; k < 5; k++) { const i = (t * 5 + k) * 3; K.set([c.coverRgb[i], c.coverRgb[i + 1], c.coverRgb[i + 2], 1], (k * NT + t) * 4); }   // x = T, y = cover
  // each cover's colour by temperature and humidity: x = humidity, y = cover * NT + temperature (5 blocks)
  const K2 = new Float32Array(NH * NT * 5 * 4), src = c.coverRgbTH;
  for (let t = 0; t < NT; t++) for (let h = 0; h < NH; h++) for (let k = 0; k < 5; k++) {
    const i = ((t * NH + h) * 5 + k) * 3;
    K2.set(src ? [src[i], src[i + 1], src[i + 2], 1] : [c.coverRgb[(t * 5 + k) * 3], c.coverRgb[(t * 5 + k) * 3 + 1], c.coverRgb[(t * 5 + k) * 3 + 2], 1], ((k * NT + t) * NH + h) * 4);
  }
  return {F, G, M, K, K2, NT, NH, t: c.t, h: c.h};
}

window.PLANET_MODEL = {defaults, civDefaults, CIV_PRESETS, CIV_KEYS, civPreset, PRESETS, PRESET_NAMES, fromPreset, randomize, curves, coverTables, rainAt, rainTable, rainShare, cellsOf, earthLat, globalT, contrast, insolation, profile, earthFit, COLOUR_ONLY,
  gradients: {ROCK, BASIN, WATER, ICEW, LAVA}, hasPriors: !!E};
})();

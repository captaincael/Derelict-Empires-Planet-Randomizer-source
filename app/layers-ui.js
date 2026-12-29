// The layer editor (Textures tab, left): the planet document as a stack of layers, as in Photoshop: blend modes,
// opacity, visibility, masks (painted, and automatic by height, slope and latitude) and brushes that paint on the
// 3D planet or the flat map, with undo. composer.js composites the stack on the GPU into the maps that the preview
// and every export use.
//
// The document: {format: 'dplanet', version: 1, template, seed, base: {color, height, rough, metal, region}, bump, ao,
// paintSize, layers: [bottom ... top]}. Painted pixels live in the composer's textures and imported images in
// `images` (data URLs); both are saved beside the document (docfile.js).
(function () {
'use strict';
const $ = id => document.getElementById(id);
const clone = o => JSON.parse(JSON.stringify(o));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const clampv = (x, a, b) => Math.max(a, Math.min(b, x));
const rseed = () => Math.floor(Math.random() * 1e9);
const fmt = (v, s) => s >= 1 ? String(Math.round(v)) : s >= 0.1 ? (+v).toFixed(1) : s >= 0.01 ? (+v).toFixed(2) : (+v).toFixed(3);
const api = (p, b) => window.native.api(p, b).then(r => { if (r && r.__error) { const e = new Error(r.__error); e.code = r.__code; throw e; } return r; });
const K = window.ComposerConst;

let comp = null;            // the Composer
let doc = null;             // the document
let selId = null;           // the selected layer
let onMask = false;         // a paint layer: the brush edits its mask instead of its paint
const images = new Map();   // image layer id -> data URL
let idN = 0;
const uid = () => 'l' + Date.now().toString(36) + (idN++).toString(36);
const status = (t, cls) => { if (window.logLine) window.logLine(t, cls); };

// ---------- layers ----------
const CH = s => ({color: s.includes('c'), height: s.includes('h'), rough: s.includes('r'), emissive: s.includes('e'), clouds: s.includes('k')});
const MASK0 = () => ({paint: false, invert: false, height: {on: false, min: 0, max: 0.5, soft: 0.02}, slope: {on: false, min: 0.5, max: 10, soft: 0.1},
  lat: {on: false, min: 60, max: 90, soft: 3}, latSigned: false, edge: false, edgeAmount: 0.3, edgeScale: 6});
const GRAY = () => [{p: 0, c: '#000000'}, {p: 1, c: '#ffffff'}];
const TYPES = {
  fill: {label: 'Fill', icon: '■', make: () => ({channels: CH('c'), params: {color: '#808080', height: 0.5, rough: 0.8, metal: 0, emissive: '#000000', emissiveStrength: 1, clouds: 1}})},
  noise: {label: 'Noise', icon: '≋', make: () => ({channels: CH('c'), params: {kind: 'fbm', seed: rseed(), scale: 3, octaves: 7, lacunarity: 2, gain: 0.5, warp: 0, stretch: 1,
    contrast: 1, bias: 0, invert: false, alphaFromValue: false, gradient: GRAY(), heightLow: 0, heightHigh: 1, roughLow: 0.8, roughHigh: 0.8, metal: 0,
    emissive: '#000000', emissiveStrength: 1, emissiveByValue: false, bands: 10, turbulence: 1, density: 0.5, depth: 0.5, rim: 0.3}})},
  image: {label: 'Image', icon: '▣', make: () => ({channels: CH('c'), params: {file: '', mapping: 'equirect', tile: 1, tileY: 1, offsetX: 0, offsetY: 0, seam: 0, sharpness: 4,
    heightFromImage: false, heightLow: 0, heightHigh: 1, height: 0.5, rough: 0.8, metal: 0, emissiveFromImage: false, emissive: '#ffffff', emissiveStrength: 1,
    cloudsFromImage: false, clouds: 1}})},
  paint: {label: 'Paint', icon: '✎', make: () => ({channels: CH('chrek'), params: {}})},
  adjust: {label: 'Adjustment', icon: '◐', make: () => ({channels: CH('c'), params: {target: 'color', kind: 'hsl', hue: 0, saturation: 1, lightness: 0, brightness: 0, contrast: 1,
    inBlack: 0, inWhite: 1, gamma: 1, outBlack: 0, outWhite: 1, gradient: GRAY(), source: 'luminance', heightMin: 0, heightMax: 1, level: 0.5, high: 1, low: 0, steps: 8, smooth: 0.4}})},
  filter: {label: 'Blur', icon: '◌', make: () => ({channels: CH('chrek'), params: {radius: 1}})},
};
// generators (generators/*.js): layer types that build a part of the planet (Topobathy: continents, topography, bathymetry)
for (const [k, g] of Object.entries(window.GENERATORS || {})) TYPES[k] = {label: g.label, icon: g.icon, gen: g, make: g.make};
const genOf = l => (l && TYPES[l.type] && TYPES[l.type].gen) || null;
function merge(a, b) {
  for (const [k, v] of Object.entries(b || {})) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) merge(a[k], v);
    else a[k] = clone(v);
  }
  return a;
}
function makeLayer(type, over = {}) {
  const d = TYPES[type].make();
  return merge({id: uid(), name: TYPES[type].label, type, visible: true, opacity: 1, blend: 'normal', heightBlend: 'normal', channels: d.channels,
    region: d.region || '', mask: MASK0(), params: d.params}, over);
}
const newDoc = (over = {}) => merge({format: 'dplanet', version: 1, template: '', seed: 1,
  base: {color: '#7f7f7f', height: 0.5, rough: 0.8, metal: 0, region: 'land'}, bump: 1, ao: 0.6, paintSize: 2048, layers: [], planets: {}}, over);
// ---------- the Planet generator (generators/planet-*.js): a group of layers sharing doc.planets[id] ----------
const PM = window.PLANET_MODEL, PG = window.PLANET_GPU;
const newPlanetId = () => 'p' + Date.now().toString(36) + (idN++).toString(36);
// a document that is one planet: its settings from a preset, its layers
function planetDoc(preset, seed) {
  const id = newPlanetId(), d = newDoc({template: 'Planet: ' + preset, seed, base: {color: '#3d6230'}});
  d.planets[id] = PM.fromPreset(preset, seed);
  d.layers = PG.makeGroup(makeLayer, id);
  return d;
}
// Topobathy layers (before the Planet generator) become a planet's Terrain + Ocean, looking as they did
function migrateTopobathy(d) {
  if (!PM || !PG || !d.layers.some(l => l.type === 'topobathy')) return d;
  d.planets = d.planets || {};
  const out = [];
  for (const l of d.layers) {
    if (l.type !== 'topobathy') { out.push(l); continue; }
    const id = newPlanetId(), p = Object.assign(PM.defaults(), clone(l.params), {hypsometry: 0, earthDetail: 0, mountainShare: -1, rangeChains: 0, erosion: 0, rivers: 0, preset: 'Topobathy (migrated)', tectonics: 1});
    p.basinGradient = l.params.basinGradient || p.basinGradient; p.gradient = l.params.gradient || p.gradient;
    d.planets[id] = p;
    const keep = {visible: l.visible, opacity: l.opacity, blend: l.blend, mask: l.mask};
    out.push(merge(makeLayer('planetTerrain', {id: l.id, name: l.name + ' · Terrain', params: {planet: id}}), keep));   // same id: its land guide stays
    out.push(merge(makeLayer('planetOcean', {name: l.name + ' · Ocean', params: {planet: id}}), keep));
  }
  d.layers = out;
  return d;
}

// ---------- templates: a starting stack for each of the old generator's biomes ----------
const G = (...s) => s.map(([p, c]) => ({p, c}));
const L = makeLayer;
const land = (name, grad, o = {}) => L('noise', merge({name, channels: CH('chr'), params: {kind: 'fbm', scale: 1.4, octaves: 9, warp: 0.7, contrast: 1.3,
  roughLow: 0.85, roughHigh: 0.72, gradient: grad}}, o));
const ridges = (o = {}) => L('noise', merge({name: 'Mountain ridges', channels: CH('h'), heightBlend: 'add', region: 'mountain',
  params: {kind: 'ridged', scale: 3.5, octaves: 8, heightLow: 0, heightHigh: 0.14}, mask: {height: {on: true, min: 0.6, max: 5, soft: 0.05}}}, o));
const detail = (o = {}) => L('noise', merge({name: 'Detail', blend: 'overlay', opacity: 0.35, params: {kind: 'fbm', scale: 16, octaves: 6}}, o));
// seas: deep and shallow colour (by height under the sea level), then the surface flattened to the sea level
function sea(lv, deep, shallow, o = {}) {
  const ch = o.emissive ? CH('cre') : CH('cr'), em = o.emissive ? {emissive: o.emissive, emissiveStrength: o.glow ?? 1.5} : {};
  return [
    L('fill', {name: o.deepName || 'Deep sea', channels: ch, region: o.region || 'deep', params: Object.assign({color: deep, rough: o.rough ?? 0.2}, em),
      mask: {height: {on: true, min: -5, max: lv - 0.08, soft: 0.03}}}),
    L('fill', {name: o.name || 'Shallows', channels: ch, region: o.region || 'water', params: Object.assign({color: shallow, rough: o.rough ?? 0.22}, em),
      mask: {height: {on: true, min: lv - 0.08, max: lv, soft: 0.012}}}),
    L('fill', {name: o.levelName || 'Sea level', channels: CH('h'), params: {height: lv}, mask: {height: {on: true, min: -5, max: lv, soft: 0.004}}}),
  ];
}
const ice = (lat, o = {}) => L('fill', merge({name: 'Polar ice', channels: CH('cr'), region: 'ice', params: {color: '#e9eef4', rough: 0.5},
  mask: {lat: {on: true, min: lat, max: 95, soft: 3}, edge: true, edgeAmount: 0.5, edgeScale: 4}}, o));
const clouds = (bias, o = {}) => L('noise', merge({name: 'Clouds', channels: CH('k'), params: {kind: 'fbm', scale: 2.6, octaves: 8, warp: 1.3, contrast: 1.9, bias}}, o));
const craters = (o = {}) => L('noise', merge({name: 'Craters', channels: CH('h'), heightBlend: 'add', params: {kind: 'craters', scale: 4, density: 0.45, depth: 0.6, rim: 0.35,
  heightLow: -0.25, heightHigh: 0.25}}, o));
const lavaCracks = (o = {}) => L('noise', merge({name: 'Lava cracks', channels: CH('ce'), region: 'lava', params: {kind: 'cellEdges', scale: 5, invert: true, contrast: 9, bias: -3.6,
  alphaFromValue: true, gradient: G([0, '#c62a00'], [1, '#ff8a2a']), emissive: '#e04000', emissiveStrength: 0.7, emissiveByValue: true}}, o));
const GREEN = G([0, '#2b4a22'], [0.52, '#3d6230'], [0.6, '#6c7a42'], [0.7, '#8a7356'], [0.82, '#8c8780'], [0.92, '#eef0f3']);
const TEMPLATES = {
  'Terrain': () => ({base: {color: '#3d6230'}, layers: [land('Continents', GREEN), ridges(), detail(), ...sea(0.52, '#0e2a49', '#1d5a7c'), ice(72), clouds(-0.38)]}),
  'Archipelago': () => ({base: {color: '#3d6230'}, layers: [land('Islands', GREEN, {params: {scale: 3.2, warp: 0.9}}), ridges({params: {heightHigh: 0.08}}), detail(),
    ...sea(0.6, '#0b3352', '#1f8aa0'), ice(78), clouds(-0.28)]}),
  'Water': () => ({base: {color: '#3d6230'}, layers: [land('Sea floor', GREEN, {params: {scale: 2}}), detail(), ...sea(0.66, '#082646', '#17577a'), ice(70), clouds(-0.3)]}),
  'Arid': () => ({base: {color: '#9a7046'}, layers: [land('Plains', G([0, '#4f4a2c'], [0.5, '#7d6a3e'], [0.62, '#a5804e'], [0.78, '#b99a6e'], [0.9, '#d8c9a8']),
    {params: {roughLow: 0.9, roughHigh: 0.8}}), ridges(), detail(), ...sea(0.44, '#123248', '#2c6b78'), ice(80), clouds(-0.45)]}),
  'Desert': () => ({base: {color: '#b98a55'}, layers: [land('Sands', G([0, '#6e4426'], [0.35, '#9c6a3c'], [0.6, '#c8945a'], [0.8, '#dcb27a'], [1, '#efd5a5']),
    {params: {roughLow: 0.92, roughHigh: 0.88}}),
    L('noise', {name: 'Dunes', channels: CH('ch'), blend: 'softlight', heightBlend: 'add', opacity: 0.8, params: {kind: 'ridged', scale: 22, stretch: 0.5, octaves: 4,
      heightLow: 0, heightHigh: 0.03}}), ridges({params: {heightHigh: 0.1}}), ice(82), clouds(-0.6)]}),
  'Barren': () => ({base: {color: '#7a7570'}, layers: [land('Regolith', G([0, '#3c3a38'], [0.4, '#5e5a56'], [0.7, '#86817b'], [1, '#b0aba4']), {params: {warp: 0.3, roughLow: 0.95, roughHigh: 0.85}}),
    craters(), detail({opacity: 0.5})]}),
  'Rocky-Unstable': () => ({base: {color: '#5a4c44'}, layers: [land('Crust', G([0, '#2a2220'], [0.45, '#4a3c34'], [0.7, '#6e5c50'], [1, '#9c8a7c']), {params: {warp: 1.2}}),
    ridges({params: {scale: 5, heightHigh: 0.18}, mask: {height: {min: 0.5}}}), craters({opacity: 0.6}), lavaCracks({params: {scale: 3}, opacity: 0.7})]}),
  'Frozen': () => ({base: {color: '#dfe7ef'}, layers: [land('Ice fields', G([0, '#8ea4b4'], [0.5, '#bccbd6'], [0.7, '#dde6ee'], [1, '#ffffff']), {params: {roughLow: 0.55, roughHigh: 0.5}}),
    ridges({params: {heightHigh: 0.08}}), ...sea(0.46, '#3d6e8a', '#8fbfd4', {region: 'ice', rough: 0.3, deepName: 'Frozen sea', name: 'Thin ice'}), ice(30, {params: {color: '#f4f8fb'}}), clouds(-0.4)]}),
  'Tundra': () => ({base: {color: '#6f7560'}, layers: [land('Steppe', G([0, '#3c4334'], [0.5, '#5d6650'], [0.65, '#7f8270'], [0.8, '#a19c8e'], [0.9, '#eef1f4']), {params: {roughLow: 0.9}}),
    ridges(), detail(), ...sea(0.47, '#132c40', '#2a5468'), ice(55), clouds(-0.32)]}),
  'Jungle': () => ({base: {color: '#1f4a1c'}, layers: [land('Canopy', G([0, '#14361a'], [0.55, '#1f5222'], [0.68, '#356b2a'], [0.8, '#5b6b3a'], [0.92, '#c9d0c4']), {params: {roughLow: 0.95, roughHigh: 0.85}}),
    ridges({params: {heightHigh: 0.1}}), detail({opacity: 0.45}), ...sea(0.5, '#0d2f3f', '#1e6a66'), clouds(-0.28)]}),
  'Volcanic': () => ({base: {color: '#2a2320'}, layers: [land('Basalt', G([0, '#14100e'], [0.45, '#241d19'], [0.65, '#3d322b'], [0.85, '#5e5046'], [1, '#7d6e62']), {params: {warp: 0.5, roughLow: 0.92, roughHigh: 0.78}}),
    ridges({params: {heightHigh: 0.12}, mask: {height: {min: 0.62}}}),
    lavaCracks({mask: {height: {on: true, min: -5, max: 0.62, soft: 0.04}}}),
    ...sea(0.38, '#a8230a', '#e0561a', {region: 'lava', emissive: '#d03a00', glow: 0.7, rough: 0.6, deepName: 'Lava', name: 'Lava shore', levelName: 'Lava level'})]}),
  'Lava Ocean': () => ({base: {color: '#2a2320'}, layers: [land('Crust', G([0, '#14100e'], [0.6, '#2a221d'], [1, '#5e5046']), {params: {scale: 2.2, warp: 0.9}}),
    ...sea(0.6, '#9a2008', '#e0561a', {region: 'lava', emissive: '#d03a00', glow: 0.8, rough: 0.6, deepName: 'Lava', name: 'Lava shore', levelName: 'Lava level'}),
    L('noise', {name: 'Floating crust', channels: CH('cer'), region: 'lava', params: {kind: 'fbm', scale: 7, octaves: 6, warp: 0.8, contrast: 4, bias: -0.45, alphaFromValue: true,
      gradient: G([0, '#1a1412'], [1, '#2e2420']), roughLow: 0.9, roughHigh: 0.9, emissive: '#000000'}, mask: {height: {on: true, min: -5, max: 0.6, soft: 0.01}}})]}),
  'Gas Giant': () => ({base: {color: '#c9a77a', rough: 0.9}, layers: [
    L('noise', {name: 'Bands', channels: CH('cr'), params: {kind: 'bands', bands: 9, turbulence: 1.2, scale: 2, octaves: 6, roughLow: 0.9, roughHigh: 0.9,
      gradient: G([0, '#7a5232'], [0.35, '#b88a5c'], [0.6, '#e3cfaa'], [0.8, '#c99b6a'], [1, '#f2e6cf'])}}),
    L('noise', {name: 'Turbulence', blend: 'overlay', opacity: 0.45, params: {kind: 'fbm', scale: 5, warp: 1.6, stretch: 3, octaves: 7}}),
    L('noise', {name: 'Storms', channels: CH('c'), params: {kind: 'cells', scale: 4, invert: true, contrast: 6, bias: -2, alphaFromValue: true,
      gradient: G([0, '#b85a32'], [1, '#f4e8d8'])}})]}),
  'Blank': () => ({layers: [L('paint', {name: 'Paint'})]}),
};
// the Planet generator's presets, as templates
if (PM && PG) for (const n of PM.PRESET_NAMES) TEMPLATES['Planet: ' + n] = () => ({planet: n});
const TEMPLATE_NAMES = Object.keys(TEMPLATES);
function fromTemplate(name, seed) {
  const t = TEMPLATES[name] ? TEMPLATES[name]() : TEMPLATES.Terrain();
  if (t.planet) { const d = planetDoc(t.planet, seed); d.template = name; reseed(d, seed); return d; }
  const d = newDoc({template: name, seed, base: t.base || {}});
  d.layers = t.layers;
  reseed(d, seed);
  return d;
}
// every seeded layer's seed from the document's
function reseed(d, seed) {
  d.seed = seed;
  d.layers.forEach((l, i) => { if (l.params && 'seed' in l.params) l.params.seed = (seed + 7919 * (i + 1)) % 1000000007; });
  Object.values(d.planets || {}).forEach((p, i) => { p.seed = (seed + 104729 * (i + 1)) % 1000000007; });
}

// ---------- undo ----------
const hist = [], redo = [];
const HIST_MAX = 60;
let lastKey = '', lastT = 0;
function pushHist(e) {
  hist.push(e);
  while (hist.length > HIST_MAX) freeEntry(hist.shift());
  while (redo.length) freeEntry(redo.pop());
  syncUndo();
}
const freeEntry = e => { if (e && e.kind === 'px' && comp) comp.freePixels(e.entry); };
// a document edit is about to happen; edits with the same key within a moment are one step
function beforeChange(key) {
  const now = performance.now();
  if (key && key === lastKey && now - lastT < 900) { lastT = now; return; }
  lastKey = key || ''; lastT = now;
  pushHist({kind: 'doc', state: JSON.stringify(doc)});
}
function undoRedo(from, to) {
  const e = from.pop(); if (!e) return;
  lastKey = '';
  if (e.kind === 'doc') { const now = JSON.stringify(doc); doc = JSON.parse(e.state); e.state = now; if (window.HB) window.HB.useAtmosphere(doc.atmosphere); }
  else { const l = doc.layers.find(x => x.id === e.layer) || {id: e.layer}; comp.applyPixels(l, e.entry, from === hist ? 'before' : 'after'); }
  to.push(e);
  if (!doc.layers.some(l => l.id === selId)) selId = doc.layers.length ? doc.layers[doc.layers.length - 1].id : null;
  renderAll(); requestCompose(0); syncUndo();
}
const undo = () => undoRedo(hist, redo), redoFn = () => undoRedo(redo, hist);
function syncUndo() { if ($('undoB')) { $('undoB').disabled = !hist.length; $('redoB').disabled = !redo.length; } }
function clearHist() { while (hist.length) freeEntry(hist.pop()); while (redo.length) freeEntry(redo.pop()); syncUndo(); }

// ---------- composing ----------
let pending = -1;          // lowest layer index to recompose from, -1: nothing
let idleTimer = null;
const layerIndex = id => doc.layers.findIndex(l => l.id === id);
function requestCompose(from) { pending = pending < 0 ? from : Math.min(pending, from); }
// called by the preview's frame: composes if something changed; true if it did
function flush() {
  if (!comp || !doc || pending < 0) return false;
  const from = pending; pending = -1;
  try { comp.compose(doc, from); } catch (e) { console.error(e); status('✖ Compositing: ' + e.message, 'err'); }
  clearTimeout(idleTimer); idleTimer = setTimeout(analyse, stroke ? 600 : 220);
  return true;
}
// after the composite settles: thumbnails, the rim colour, which maps there are, the base for Provinces
function analyse() {
  if (!comp || !comp.finals) return;
  if (stroke) { idleTimer = setTimeout(analyse, 400); return; }
  const w = 256, h = 128;
  const px = {}; for (const k of ['base', 'normal', 'orm', 'emissive', 'clouds']) px[k] = comp.thumb(k, w, h);
  const reg = comp.regions(w, h);
  let em = 0, cl = 0;
  for (let i = 0; i < w * h; i++) { const j = i * 4; em = Math.max(em, px.emissive[j], px.emissive[j + 1], px.emissive[j + 2]); cl = Math.max(cl, px.clouds[j], px.clouds[j + 1], px.clouds[j + 2]); }
  // the rim colour: the seas', else the whole planet's
  let s = [0, 0, 0], n = 0;
  for (let pass = 0; pass < 2 && !n; pass++) for (let i = 0; i < w * h; i++) {
    if (pass === 0 && !(reg[i] === 2 || reg[i] === 3)) continue;
    s[0] += px.base[i * 4]; s[1] += px.base[i * 4 + 1]; s[2] += px.base[i * 4 + 2]; n++;
  }
  const avg = s.map(v => v / Math.max(n, 1)), m = Math.max(...avg, 1);
  const thumbs = {};
  for (const k of Object.keys(px)) thumbs[k] = rgbaURL(px[k], w, h);
  if (window.planetAnalysed) window.planetAnalysed({hasEmissive: em > 2, hasClouds: cl > 2, atmo: avg.map(v => Math.pow(0.35 + 0.65 * v / m, 2.2)), thumbs});
  // the base at 1024 for Provinces' 2D view
  const W = Math.min(1024, comp.docW), H = W / 2;
  const big = comp.thumb('base', W, H), c = canvasOf(big, W, H);
  c.toBlob(b => { if (b && window.planetBase) window.planetBase(URL.createObjectURL(b)); }, 'image/png');
}
function canvasOf(rgba, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'), im = ctx.createImageData(w, h);
  im.data.set(rgba); for (let i = 3; i < rgba.length; i += 4) im.data[i] = 255;
  ctx.putImageData(im, 0, 0);
  return c;
}
const rgbaURL = (rgba, w, h) => canvasOf(rgba, w, h).toDataURL('image/png');

// ---------- the document in and out ----------
async function setDoc(d, extra = {}) {
  for (const id of [...comp.res.keys()]) comp.dropLayer(id);
  images.clear(); clearHist();
  doc = d;
  normalize();
  comp.setPaintSize(doc.paintSize || 2048);
  for (const [id, r] of Object.entries(extra.rasters || {})) { const l = doc.layers.find(x => x.id === id); if (l) for (const [k, v] of Object.entries(r)) comp.setLayerData(l, k, v); }
  for (const [id, url] of Object.entries(extra.images || {})) { const l = doc.layers.find(x => x.id === id); if (l) await setLayerImage(l, url); }
  selId = doc.layers.length ? doc.layers[doc.layers.length - 1].id : null; onMask = false;
  if (window.HB) window.HB.useAtmosphere(doc.atmosphere);   // the haze and clouds' settings (hyperborea-ui.js)
  renderAll(); requestCompose(0);
  if (window.docChanged) window.docChanged();
}
// a data URL to a Blob (fetch() of data: URLs is outside the window's Content-Security-Policy)
function dataBlob(url) {
  const i = url.indexOf(','), mime = (url.slice(5, i).split(';')[0]) || 'image/png', bin = atob(url.slice(i + 1));
  const a = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k);
  return new Blob([a], {type: mime});
}
async function setLayerImage(l, url) {
  const blob = dataBlob(url);
  const bm = await createImageBitmap(blob, {colorSpaceConversion: 'none', premultiplyAlpha: 'none'});
  comp.setImage(l, bm); bm.close();
  images.set(l.id, url);
}
// what's saved: the document, painted pixels, images
function payload() {
  flush();
  const rasters = {}, imgs = {};
  for (const l of doc.layers) {
    const r = comp.res.get(l.id);
    if (r && ['pa', 'pb', 'pc', 'pd', 'mask'].some(k => r[k])) rasters[l.id] = comp.layerData(l);
    if (l.type === 'image' && images.has(l.id)) imgs[l.id] = images.get(l.id);
  }
  return {doc: clone(doc), images: imgs, rasters};
}
async function openPath(p) {
  try {
    if (/\.json$/i.test(p)) return await openLegacy(p);
    const r = await api('/api/doc/load', {path: p});
    await setDoc(newDocFrom(r.doc), r);
    afterOpen(r.doc, p);
    status('Opened ' + p, 'ok');
    return true;
  } catch (e) { status('✖ ' + e.message, 'err'); return false; }
}
async function openFolder(folder) {   // a generated planet in the Hyperborea project
  const r = await api('/api/doc/load', {folder});
  await setDoc(newDocFrom(r.doc), r);
  afterOpen(r.doc, r.path);
  return r.doc;
}
const newDocFrom = d => migrateTopobathy(merge(newDoc(), d));
function afterOpen(d, p) {
  const n = String(p || '').split(/[\\/]/).pop().replace(/\.dplanet$/i, '');
  if (n && $('name')) { $('name').value = n; $('name').dispatchEvent(new Event('input')); }
  if (d.export && d.export.hyperborea && window.HB) window.HB.setMaterialOptions(Object.assign({}, d.export.hyperborea.material, d.atmosphere));
}
// A planet the old generator made: its maps become image layers (its _params.json, or the textures beside it).
async function openLegacy(p, folder) {
  const r = folder ? await api('/api/doc/legacyFolder', {folder}) : await api('/api/doc/legacy', {path: p});
  const d = newDoc({template: r.biome || '', seed: r.seed || 1});
  const add = (name, url, over) => { const l = makeLayer('image', merge({name}, over)); d.layers.push(l); return [l, url]; };
  const imgs = [];
  if (r.base) imgs.push(add('Basecolor (old generator)', r.base, {channels: CH('c')}));
  if (r.height) imgs.push(add('Height (old generator)', r.height, {channels: CH('h'), params: {heightFromImage: true, heightLow: 0.3, heightHigh: 0.7}}));
  if (r.emissive) imgs.push(add('Emissive (old generator)', r.emissive, {channels: CH('e'), params: {emissiveFromImage: true, emissive: '#ffffff'}}));
  if (r.clouds) imgs.push(add('Clouds (old generator)', r.clouds, {channels: CH('k'), params: {cloudsFromImage: true}}));
  d.layers.push(makeLayer('paint', {name: 'Paint'}));
  const extra = {images: {}};
  for (const [l, url] of imgs) extra.images[l.id] = url;
  await setDoc(d, extra);
  if (r.name && $('name')) { $('name').value = r.name; $('name').dispatchEvent(new Event('input')); }
  if (r.hyperborea && window.HB) window.HB.setMaterialOptions(r.hyperborea.material);
  status(`Opened ${r.name || p} from the old generator: its maps are image layers now`, 'ok');
  return true;
}
async function openDialog() {
  const p = await window.native.pickFile({title: 'Open a planet', filters: [{name: 'Planet document', extensions: ['dplanet']}, {name: 'Old generator params', extensions: ['json']}]});
  if (p) await openPath(p);
}
async function saveDialog() {
  const name = ($('name') && $('name').value) || 'Planet';
  const p = await window.native.saveFile({title: 'Save the planet document', defaultPath: name + '.dplanet', filters: [{name: 'Planet document', extensions: ['dplanet']}]});
  if (!p) return;
  try { const r = await api('/api/doc/save', Object.assign({path: p}, payload())); status('✔ Saved ' + r.path, 'ok'); }
  catch (e) { status('✖ ' + e.message, 'err'); }
}

// ---------- document actions ----------
const autoName = () => `${(doc.template || 'Planet').replace(/[^A-Za-z0-9]+/g, '_')}_R${doc.seed}`;
function setName() { if ($('name')) { $('name').value = autoName(); $('name').dispatchEvent(new Event('input')); } }
async function newFromTemplate(name, seed = rseed()) { await setDoc(fromTemplate(name, seed)); setName(); }
function newSeeds() { beforeChange(''); reseed(doc, rseed()); renderAll(); requestCompose(0); setName(); }
async function randomTemplate(skip) {
  const pool = TEMPLATE_NAMES.filter(n => n !== 'Blank' && !(skip && skip(n)));
  await newFromTemplate(pool[Math.floor(Math.random() * pool.length)]);
}
function selected() { return doc && doc.layers.find(l => l.id === selId) || null; }
// ---------- the hierarchy ----------
// A layer's children (layer.parent = its id) change only it: the composer draws the parent alone, runs the children
// on it, then mixes the result in by the parent's opacity and masks. In doc.layers (bottom to top) a parent sits
// right above its children, as K.flattenTree orders them; the list shows them indented under it.
const byId = id => doc.layers.find(l => l.id === id) || null;
function normalize() {
  for (const l of doc.layers) if (l.parent != null && !byId(l.parent)) delete l.parent;
  doc.layers = K.flattenTree(K.layerTree(doc.layers));
  for (const l of doc.layers) if (l.parent != null && !byId(l.parent)) delete l.parent;   // dropped from a loop
}
// the layer and everything under it, as they sit in doc.layers (contiguous once normalized)
function subtree(l) { const out = new Set([l]); let grew = true;
  while (grew) { grew = false; for (const x of doc.layers) if (!out.has(x) && x.parent != null && [...out].some(o => o.id === x.parent)) { out.add(x); grew = true; } }
  return doc.layers.filter(x => out.has(x)); }
const depthOf = l => { let d = 0; for (let p = l.parent != null ? byId(l.parent) : null; p && d < 32; p = p.parent != null ? byId(p.parent) : null) d++; return d; };
const siblingsOf = l => doc.layers.filter(x => (x.parent ?? null) === (l.parent ?? null));
// after a change to the order: recompose from the first layer that moved
function reordered(before) {
  normalize();
  let i = 0; while (i < before.length && i < doc.layers.length && before[i] === doc.layers[i]) i++;
  renderAll(); requestCompose(i);
}
// move l (with its children) to sit right above `above` (null: the bottom of its siblings), as a child of parent
function place(l, parent, above) {
  const sub = subtree(l), before = doc.layers.slice();
  if (parent) l.parent = parent.id; else delete l.parent;
  doc.layers = doc.layers.filter(x => !sub.includes(x));
  const at = above ? doc.layers.indexOf(above) + 1 : parent ? doc.layers.indexOf(subtree(parent)[0]) : 0;
  doc.layers.splice(at, 0, ...sub);
  reordered(before);
}
// the selected layer becomes the top child of the layer below it (Ctrl+Alt+G, as a clipping mask in Photoshop)
function makeChild() {
  const s = selected(); if (!s) return;
  const sib = siblingsOf(s), i = sib.indexOf(s);
  if (i <= 0) { status('No layer below this one (at its level) to make it a child of'); return; }
  const target = sib[i - 1];
  beforeChange('');
  const kids = doc.layers.filter(x => x.parent === target.id);
  place(s, target, kids.length ? kids[kids.length - 1] : null);
  status(`"${s.name}" now changes only "${target.name}"`);
}
// the selected layer leaves its parent and sits right above it
function release() {
  const s = selected(); if (!s || s.parent == null) return;
  const p = byId(s.parent); if (!p) return;
  beforeChange('');
  place(s, p.parent != null ? byId(p.parent) : null, p);
}
function addLayer(type) {
  beforeChange('');
  const l = makeLayer(type);
  if (type === 'noise') l.name = 'Noise';
  const s = selected();
  if (s && s.parent != null) l.parent = s.parent;   // a sibling right above the selected layer
  const i = s ? layerIndex(s.id) + 1 : doc.layers.length;
  doc.layers.splice(i, 0, l);
  normalize();
  selId = l.id; onMask = false;
  renderAll(); requestCompose(layerIndex(l.id));
  if (type === 'image') pickImage(l);
}
function addClouds() {   // on top of everything
  beforeChange('');
  const l = clouds(-0.3); l.params.seed = rseed();
  doc.layers.push(l); normalize();
  selId = l.id; onMask = false;
  renderAll(); requestCompose(layerIndex(l.id));
}
const onlyClouds = l => K.onlyClouds(l);
const cloudParent = l => { const p = l && l.parent != null ? byId(l.parent) : null; return p && onlyClouds(p) ? p : null; };
// an image as the clouds: the top child of the selected cloud layer (else of the top one), or a layer of its own
async function addCloudImage() {
  const r = await chooseImage(); if (!r) return false;
  const s = selected(), t = (s && onlyClouds(s) && s) || cloudParent(s) || doc.layers.slice().reverse().find(l => l.visible && onlyClouds(l));
  beforeChange('');
  const l = makeLayer('image', t ? {} : {channels: CH('k'), params: {cloudsFromImage: true}});
  l.name = r.name.replace(/\.[^.]+$/, ''); l.params.file = r.name;
  if (t) l.parent = t.id;
  doc.layers.splice(t ? layerIndex(t.id) : doc.layers.length, 0, l); normalize();
  selId = l.id; onMask = false;
  await setLayerImage(l, r.data);
  renderAll(); requestCompose(0);
  return true;
}
function dupLayer() {   // the layer with its children
  const s = selected(); if (!s) return;
  beforeChange('');
  const sub = subtree(s), ids = new Map(sub.map(x => [x.id, uid()]));
  const copies = sub.map(x => {
    const l = clone(x); l.id = ids.get(x.id);
    if (l.parent != null && ids.has(l.parent)) l.parent = ids.get(l.parent);
    const r = comp.res.get(x.id);
    if (r) for (const k of ['pa', 'pb', 'pc', 'pd', 'mask']) if (r[k]) comp.r(l)[k] = comp.copyTex(r[k]);
    if (images.has(x.id)) setLayerImage(l, images.get(x.id)).then(() => requestCompose(layerIndex(l.id)));
    return l;
  });
  const top = copies[copies.length - 1]; top.name = s.name + ' copy';
  doc.layers.splice(layerIndex(s.id) + 1, 0, ...copies);
  normalize();
  selId = top.id;
  renderAll(); requestCompose(layerIndex(copies[0].id));
}
function delLayer() {   // the layer with its children
  const s = selected(); if (!s) return;
  beforeChange('');
  const sub = subtree(s), i = doc.layers.indexOf(sub[0]);
  doc.layers = doc.layers.filter(x => !sub.includes(x));   // their pixels stay (undo brings the layers back)
  selId = doc.layers.length ? doc.layers[Math.min(i, doc.layers.length - 1)].id : null;
  renderAll(); requestCompose(Math.max(0, i - 1));
}
function moveLayer(d) {   // past the next layer at the same level (with their children)
  const s = selected(); if (!s) return;
  const sib = siblingsOf(s), i = sib.indexOf(s), j = i + d;
  if (j < 0 || j >= sib.length) return;
  beforeChange('');
  const parent = s.parent != null ? byId(s.parent) : null;
  if (d > 0) place(s, parent, sib[j]);
  else place(s, parent, j > 0 ? sib[j - 1] : null);
}
async function chooseImage() {   // {name, data (a data URL)}, or null
  const p = await window.native.pickFile({title: 'Image for the layer', filters: [{name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'tga']}]});
  if (!p) return null;
  try { return await api('/api/doc/image', {path: p}); } catch (e) { status('✖ ' + e.message, 'err'); return null; }
}
async function pickImage(l) {
  const r = await chooseImage(); if (!r) return;
  try {
    beforeChange('');
    const cur = doc.layers.find(x => x.id === l.id) || l;
    cur.params.file = r.name;
    if (cur.name === 'Image') cur.name = r.name.replace(/\.[^.]+$/, '');
    await setLayerImage(cur, r.data);
    renderAll(); requestCompose(layerIndex(cur.id));
  } catch (e) { status('✖ ' + e.message, 'err'); }
}

// ---------- the panel ----------
function buildPanel() {
  $('left').innerHTML = `
  <section>
    <h2>Document <span class="stat" id="docInfo"></span></h2>
    <div class="row" style="grid-template-columns:64px 1fr auto"><label>Template</label><select id="tplSel">${TEMPLATE_NAMES.map(n => `<option>${esc(n)}</option>`).join('')}</select>
      <button id="tplNew" title="Start a new document from this template">New</button></div>
    <div class="btns full" style="margin-top:8px">
      <button class="primary big" id="rnd" title="New seeds for every noise layer (Space)">🎲 New seeds</button>
      <button class="big" id="rndAll" title="A random template with new seeds (Shift+Space)">Random template</button>
    </div>
    <div class="btns full" style="margin-top:6px"><button id="docOpen" title="Open a .dplanet (Ctrl+O)">Open…</button><button id="docSave" title="Save as .dplanet (Ctrl+S)">Save…</button>
      <button id="undoB" title="Undo (Ctrl+Z)">↶</button><button id="redoB" title="Redo (Ctrl+Shift+Z)">↷</button></div>
    <div id="docProps"></div>
  </section>
  <section>
    <h2>Layers</h2>
    <div class="addbar">${Object.entries(TYPES).filter(([, t]) => !t.gen).map(([k, t]) => `<button data-add="${k}" title="Add a ${t.label.toLowerCase()} layer above the selected one">${t.icon} ${t.label}</button>`).join('')}</div>
    <div class="addbar gens"><span class="hint" style="margin:0;align-self:center">Generators</span>${PG ? '<button id="planetNew" class="primary" title="A whole planet from one menu: body, continents, relief, oceans, climate, life, ice and clouds, shaped by Earth\'s data">🌍 Planet…</button>' : ''}${window.CIV ? '<button id="civNew" class="primary" title="Cities, towns, roads, farmland and city lights on the planet, where Earth\'s people build and farm (adds a Civilisation layer and opens its tab)">🏙 Civilisation…</button>' : ''}${Object.entries(TYPES).filter(([, t]) => t.gen && !t.gen.hidden).map(([k, t]) => `<button data-add="${k}" title="${esc(t.gen.hint || '')}">${t.icon} ${t.label}</button>`).join('')}</div>
    <div id="layerList" class="llist"></div>
    <div class="btns full" style="margin-top:6px"><button id="lUp" title="Move up">▲</button><button id="lDown" title="Move down">▼</button>
      <button id="lDup" title="Duplicate, with its children (Ctrl+J)">Duplicate</button><button id="lDel" title="Delete the layer and its children">Delete</button></div>
    <div class="hint" style="margin-top:6px">Drag a layer onto the middle of another to make it its child: it then changes only that layer (a blur or adjustment of it alone). Drag onto a row's top or bottom edge to put it above or below.</div>
  </section>
  <section id="atmoSec"></section>
  <section id="toolSec"></section>
  <section id="props"></section>`;
  $('tplSel').value = 'Terrain';
  $('tplNew').onclick = () => { newFromTemplate($('tplSel').value); };
  $('rnd').onclick = () => newSeeds();
  $('rndAll').onclick = () => randomTemplate();
  $('docOpen').onclick = openDialog; $('docSave').onclick = saveDialog;
  $('undoB').onclick = undo; $('redoB').onclick = redoFn;
  document.querySelectorAll('[data-add]').forEach(b => b.onclick = () => addLayer(b.dataset.add));
  if ($('planetNew')) $('planetNew').onclick = () => window.PLANET_MENU && window.PLANET_MENU.open('new');
  if ($('civNew')) $('civNew').onclick = () => window.CIV.open();
  $('lUp').onclick = () => moveLayer(1); $('lDown').onclick = () => moveLayer(-1);
  $('lDup').onclick = dupLayer; $('lDel').onclick = delLayer;
}
function renderAll() { renderDocProps(); renderList(); renderTools(); renderProps(); syncUndo();
}

// generic controls
function rangeRow(label, val, a, b, s, set, title) {
  const d = document.createElement('div'); d.className = 'row';
  d.innerHTML = `<label title="${esc(title || label)}">${esc(label)}</label><input type="range" min="${a}" max="${b}" step="${s}"><output title="Double-click to type a value"></output>`;
  const i = d.querySelector('input'), o = d.querySelector('output');
  i.value = val; o.textContent = fmt(+val, s);
  i.oninput = () => { o.textContent = fmt(+i.value, s); set(+i.value); };
  o.ondblclick = () => {
    const t = document.createElement('input'); t.type = 'number'; t.step = s; t.value = (+i.value); t.className = 'outedit';
    o.replaceWith(t); t.focus(); t.select();
    const done = ok => { if (ok && t.value !== '' && isFinite(+t.value)) { const v = +t.value; i.value = v; set(v); o.textContent = fmt(v, s); } t.replaceWith(o); };
    t.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    t.onblur = () => done(true);
  };
  return d;
}
// '#3a7bd5', '3a7bd5', '#fff' or 'fff' -> '#3a7bd5' / '#ffffff'; anything else -> null
function normHex(t) {
  let s = String(t).trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) s = s.replace(/./g, '$&$&');
  return /^[0-9a-f]{6}$/.test(s) ? '#' + s : null;
}
// Puts a hex text box beside a colour picker. Typing a full six-digit code applies it at once; a three-digit one on
// Enter or leaving the box. Code that sets the picker's value also updates the box.
function hexPicker(c) {
  const w = document.createElement('span'); w.className = 'hexpick';
  const t = document.createElement('input'); t.type = 'text'; t.className = 'hex'; t.maxLength = 7; t.spellcheck = false;
  t.title = 'Hex colour, e.g. #3a7bd5 or #fff';
  if (c.parentNode) c.parentNode.replaceChild(w, c);
  w.append(c, t);
  const V = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(c, 'value', {configurable: true, get: () => V.get.call(c), set: v => { V.set.call(c, v); t.value = V.get.call(c); t.classList.remove('bad'); }});
  t.value = c.value;
  c.addEventListener('input', () => { t.value = c.value; t.classList.remove('bad'); });
  const apply = h => { if (h !== c.value) { V.set.call(c, h); c.dispatchEvent(new Event('input', {bubbles: true})); } };
  t.oninput = () => {
    const s = t.value.trim().replace(/^#/, ''), h = normHex(s);
    t.classList.toggle('bad', s !== '' && !/^[0-9a-f]{0,6}$/i.test(s));
    if (h && s.length === 6) apply(h);
  };
  const commit = () => { const h = normHex(t.value); if (h) apply(h); t.value = c.value; t.classList.remove('bad'); };
  t.onchange = commit;
  t.onkeydown = e => {
    if (e.key === 'Enter') { commit(); t.blur(); }
    if (e.key === 'Escape') { t.value = c.value; t.classList.remove('bad'); t.blur(); e.stopPropagation(); }
  };
  return w;
}
window.hexPicker = hexPicker;
function colorRow(label, val, set) {
  const d = document.createElement('div'); d.className = 'row'; d.style.gridTemplateColumns = '96px 1fr';
  d.innerHTML = `<label>${esc(label)}</label><input type="color">`;
  const i = d.querySelector('input'); i.value = val || '#000000'; i.oninput = () => set(i.value);
  hexPicker(i);
  return d;
}
function checkRow(label, val, set, title) {
  const d = document.createElement('label'); d.className = 'chk'; d.title = title || '';
  d.innerHTML = `<input type="checkbox"> ${esc(label)}`;
  const i = d.querySelector('input'); i.checked = !!val; i.onchange = () => set(i.checked);
  return d;
}
function selectRow(label, val, opts, set) {
  const d = document.createElement('div'); d.className = 'row'; d.style.gridTemplateColumns = '96px 1fr';
  d.innerHTML = `<label>${esc(label)}</label><select>${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`;
  const i = d.querySelector('select'); i.value = val; i.onchange = () => set(i.value);
  return d;
}
const h3 = t => { const d = document.createElement('h2'); d.style.marginTop = '12px'; d.textContent = t; return d; };
const hint = t => { const d = document.createElement('div'); d.className = 'hint'; d.textContent = t; return d; };
function gradientEditor(stops, set) {   // set(newStops, structural)
  const d = document.createElement('div'); d.className = 'grad';
  const draw = () => {
    const st = stops.slice().sort((a, b) => a.p - b.p);
    d.innerHTML = `<div class="gbar" style="background:linear-gradient(90deg,${st.map(s => `${s.c} ${(s.p * 100).toFixed(1)}%`).join(',')})"></div>`;
    stops.forEach((s, i) => {
      const r = document.createElement('div'); r.className = 'gstop';
      r.innerHTML = `<input type="color"><input type="range" min="0" max="1" step="0.005"><button class="mini" title="Remove the stop">×</button>`;
      const [c, p, x] = r.children;
      c.value = s.c; p.value = s.p;
      c.oninput = () => { s.c = c.value; set(stops); bar(); };
      hexPicker(c);
      p.oninput = () => { s.p = +p.value; set(stops); bar(); };
      x.disabled = stops.length <= 2;
      x.onclick = () => { stops.splice(i, 1); set(stops, true); draw(); };
      d.appendChild(r);
    });
    const add = document.createElement('button'); add.className = 'mini'; add.textContent = '+ stop';
    add.disabled = stops.length >= 8;
    add.onclick = () => { const st2 = stops.slice().sort((a, b) => a.p - b.p); let gi = 0, gp = 0.5;
      for (let i = 0; i + 1 < st2.length; i++) if (st2[i + 1].p - st2[i].p > gi) { gi = st2[i + 1].p - st2[i].p; gp = (st2[i + 1].p + st2[i].p) / 2; }
      stops.push({p: gp, c: '#808080'}); set(stops, true); draw(); };
    d.appendChild(add);
  };
  const bar = () => { const st = stops.slice().sort((a, b) => a.p - b.p); d.querySelector('.gbar').style.background = `linear-gradient(90deg,${st.map(s => `${s.c} ${(s.p * 100).toFixed(1)}%`).join(',')})`; };
  draw();
  return d;
}

function renderDocProps() {
  const host = $('docProps'); if (!host || !doc) return;
  host.innerHTML = '';
  $('docInfo').textContent = `${doc.template || 'custom'} · ${doc.layers.length} layers`;
  if (TEMPLATES[doc.template]) $('tplSel').value = doc.template;
  const ed = (k, fn) => { beforeChange('doc.' + k); fn(); requestCompose(0); };
  host.appendChild(colorRow('Base colour', doc.base.color, v => ed('base', () => { doc.base.color = v; })));
  host.appendChild(rangeRow('Base height', doc.base.height, 0, 1, 0.005, v => ed('bh', () => { doc.base.height = v; }), 'The height under every layer'));
  host.appendChild(rangeRow('Relief', doc.bump, 0, 4, 0.05, v => ed('bump', () => { doc.bump = v; }), 'How strongly height shows in the normal map'));
  host.appendChild(rangeRow('Cavity AO', doc.ao, 0, 2, 0.05, v => ed('ao', () => { doc.ao = v; }), 'Hollows darken the ORM map\'s AO'));
  host.appendChild(selectRow('Paint res', String(doc.paintSize), [['1024', '1024 × 512'], ['2048', '2048 × 1024'], ['4096', '4096 × 2048']], v => {
    doc.paintSize = +v; comp.setPaintSize(+v); clearHist(); requestCompose(0); status(`Paint layers and masks resampled to ${v} × ${v / 2} (undo history cleared)`);
  }));
}

function renderList() {
  const host = $('layerList'); if (!host || !doc) return;
  host.innerHTML = doc.layers.slice().reverse().map(l => {
    const t = TYPES[l.type], sel = l.id === selId;
    const dp = depthOf(l), kids = doc.layers.filter(x => x.parent === l.id).length;
    return `<div class="lrow${sel ? ' on' : ''}${l.visible ? '' : ' hid'}${dp ? ' child' : ''}" data-id="${esc(l.id)}" draggable="true" style="padding-left:${6 + dp * 16}px"
      title="${dp ? 'A child: changes only its parent. ' : ''}${kids ? kids + (kids > 1 ? ' children' : ' child') + ' change only this layer. ' : ''}Drag onto the middle of a layer to make it its child, onto an edge to put it above or below">
      <input type="checkbox" class="eye" title="Show" ${l.visible ? 'checked' : ''}>
      <span class="lic" title="${esc(t.label)}">${t.icon}</span>
      <span class="lnm" title="Double-click to rename">${dp ? '<span class="lch">↳</span>' : ''}${esc(l.name)}${kids ? ` <span class="lkids">▾${kids}</span>` : ''}${genOf(l) && genOf(l).planet ? ' <span class="lpl">🌍</span>' : ''}</span>
      ${l.mask.paint ? `<span class="lmk${sel && (onMask || (l.type !== 'paint' && !guideOf(l))) ? ' on' : ''}" title="Painted mask${l.type === 'paint' || guideOf(l) ? ': click to paint on it' : ''}">◧</span>` : '<span></span>'}
      <span class="lop">${l.blend !== 'normal' ? esc(l.blend) + ' ' : ''}${Math.round(l.opacity * 100)}%</span></div>`;
  }).join('') || '<div class="hint">No layers: add one above.</div>';
  host.querySelectorAll('.lrow').forEach(el => {
    const id = el.dataset.id;
    el.onclick = e => {
      if (e.target.classList.contains('eye')) return;
      if (e.target.classList.contains('lmk')) { const l = doc.layers.find(x => x.id === id); selId = id; onMask = l.type === 'paint' || guideOf(l) ? !onMask : true; renderAll(); return; }
      if (selId !== id) { selId = id; onMask = false; renderAll(); }
    };
    el.querySelector('.eye').onchange = e => { const l = doc.layers.find(x => x.id === id); beforeChange(''); l.visible = e.target.checked; el.classList.toggle('hid', !l.visible); requestCompose(layerIndex(id)); };
    el.querySelector('.lnm').ondblclick = () => {
      const l = doc.layers.find(x => x.id === id), sp = el.querySelector('.lnm');
      const t = document.createElement('input'); t.type = 'text'; t.value = l.name; t.className = 'lnmedit';
      sp.replaceWith(t); t.focus(); t.select();
      const done = ok => { if (ok && t.value.trim() && t.value.trim() !== l.name) { beforeChange(''); l.name = t.value.trim(); } renderAll(); };
      t.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
      t.onblur = () => done(true);
    };
    el.ondragstart = e => { e.dataTransfer.setData('text/plain', id); el.classList.add('dragging'); };
    el.ondragend = () => el.classList.remove('dragging');
    // where on the row: its top part puts the layer above it, its bottom part below it (both at its level), the
    // middle makes it the row's child
    const zone = e => { const r = el.getBoundingClientRect(), f = (e.clientY - r.top) / r.height; return f < 0.3 ? 'above' : f > 0.75 ? 'below' : 'in'; };
    const marks = ['dropto', 'dropin', 'dropbelow'];
    el.ondragover = e => { e.preventDefault(); const z = zone(e); el.classList.remove(...marks); el.classList.add(z === 'above' ? 'dropto' : z === 'in' ? 'dropin' : 'dropbelow'); };
    el.ondragleave = () => el.classList.remove(...marks);
    el.ondrop = e => {
      e.preventDefault(); el.classList.remove(...marks);
      const from = e.dataTransfer.getData('text/plain'); if (!from || from === id) return;
      const l = byId(from), t = byId(id); if (!l || !t) return;
      if (subtree(l).includes(t)) { status('A layer can\'t go inside its own children'); return; }
      const z = zone(e), tp = t.parent != null ? byId(t.parent) : null;
      beforeChange('');
      selId = from;
      if (z === 'in') {
        const kids = doc.layers.filter(x => x.parent === t.id && x !== l);
        place(l, t, kids.length ? kids[kids.length - 1] : null);
        status(`"${l.name}" now changes only "${t.name}"`);
      } else if (z === 'above') place(l, tp, t);
      else { const sib = siblingsOf(t).filter(x => x !== l), i = sib.indexOf(t); place(l, tp, i > 0 ? sib[i - 1] : null); }
    };
  });
}

const BLEND_LABELS = {normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', softlight: 'Soft light', hardlight: 'Hard light', dodge: 'Colour dodge',
  burn: 'Colour burn', darken: 'Darken', lighten: 'Lighten', difference: 'Difference', exclusion: 'Exclusion', add: 'Linear dodge (add)', subtract: 'Subtract',
  hue: 'Hue', saturation: 'Saturation', color: 'Colour', luminosity: 'Luminosity', linearlight: 'Linear light'};
const HBLEND_LABELS = {normal: 'Replace', add: 'Add (raise)', subtract: 'Subtract (lower)', multiply: 'Multiply', max: 'Max (only raise)', min: 'Min (only lower)'};
const REGION_OPTS = [['', '—'], ['land', 'Land'], ['mountain', 'Mountain'], ['water', 'Water'], ['deep', 'Deep water'], ['ice', 'Ice'], ['lava', 'Lava']];
const NOISE_OPTS = [['fbm', 'Clouds (fBm)'], ['ridged', 'Ridged (mountains)'], ['billow', 'Billow (puffy)'], ['cells', 'Cells'], ['cellEdges', 'Cell edges (cracks)'],
  ['craters', 'Craters'], ['bands', 'Bands (gas giant)']];
const ADJ_COLOR = [['hsl', 'Hue / saturation'], ['brightnessContrast', 'Brightness / contrast'], ['levels', 'Levels'], ['gradientMap', 'Gradient map'], ['threshold', 'Threshold'],
  ['invert', 'Invert'], ['terrace', 'Posterize']];
const ADJ_HEIGHT = [['brightnessContrast', 'Offset / contrast'], ['levels', 'Levels'], ['threshold', 'Threshold (plateaus)'], ['invert', 'Invert'], ['terrace', 'Terraces']];
const NOOCT = P => ['cells', 'cellEdges', 'craters'].includes(P.kind);
const guideOf = l => { const g = genOf(l); return !!(g && g.guide); };   // the brush paints the generator's guide (its 'pa' raster)

// type parameters: [key, label, kind, ...] with conditions; ch: shown when the layer changes that map
function specs(l) {
  const P = l.params, R = (k, lb, a, b, s, o = {}) => Object.assign({k, l: lb, t: 'r', a, b, s}, o);
  const C = (k, lb, o = {}) => Object.assign({k, l: lb, t: 'c'}, o), B = (k, lb, o = {}) => Object.assign({k, l: lb, t: 'b'}, o);
  const S = (k, lb, opts, o = {}) => Object.assign({k, l: lb, t: 's', opts}, o), GR = (k, lb, o = {}) => Object.assign({k, l: lb, t: 'g'}, o);
  if (l.type === 'fill') return [C('color', 'Colour', {ch: 'color'}), R('height', 'Height', 0, 1.5, 0.005, {ch: 'height'}), R('rough', 'Roughness', 0, 1, 0.01, {ch: 'rough'}),
    R('metal', 'Metallic', 0, 1, 0.01, {ch: 'rough'}), C('emissive', 'Emissive', {ch: 'emissive'}), R('emissiveStrength', 'Glow', 0, 8, 0.05, {ch: 'emissive'}),
    R('clouds', 'Clouds', 0, 1, 0.01, {ch: 'clouds'})];
  if (l.type === 'noise') return [S('kind', 'Pattern', NOISE_OPTS, {re: 1}), {k: 'seed', l: 'Seed', t: 'seed'}, R('scale', 'Scale', 0.2, 40, 0.05),
    R('octaves', 'Octaves', 1, 14, 1, {hide: NOOCT}), R('lacunarity', 'Lacunarity', 1.5, 3, 0.01, {hide: NOOCT}), R('gain', 'Gain', 0.2, 0.85, 0.01, {hide: NOOCT}),
    R('warp', 'Warp', 0, 3, 0.01), R('stretch', 'Stretch N–S', 0.2, 8, 0.05),
    R('bands', 'Bands', 1, 40, 0.1, {show: P => P.kind === 'bands'}), R('turbulence', 'Turbulence', 0, 4, 0.01, {show: P => P.kind === 'bands'}),
    R('density', 'Density', 0, 1, 0.01, {show: P => P.kind === 'craters'}), R('depth', 'Depth', 0, 1.5, 0.01, {show: P => P.kind === 'craters'}), R('rim', 'Rim', 0, 1, 0.01, {show: P => P.kind === 'craters'}),
    R('contrast', 'Contrast', 0.1, 12, 0.05), R('bias', 'Bias', -4, 4, 0.01), B('invert', 'Invert'), B('alphaFromValue', 'Value is coverage (see-through where low)'),
    GR('gradient', 'Colour by value', {ch: 'color'}), R('heightLow', 'Height at 0', -1, 1.5, 0.005, {ch: 'height'}), R('heightHigh', 'Height at 1', -1, 1.5, 0.005, {ch: 'height'}),
    R('roughLow', 'Rough at 0', 0, 1, 0.01, {ch: 'rough'}), R('roughHigh', 'Rough at 1', 0, 1, 0.01, {ch: 'rough'}), R('metal', 'Metallic', 0, 1, 0.01, {ch: 'rough'}),
    C('emissive', 'Emissive', {ch: 'emissive'}), R('emissiveStrength', 'Glow', 0, 8, 0.05, {ch: 'emissive'}), B('emissiveByValue', 'Glow by value', {ch: 'emissive'})];
  if (l.type === 'image') return [{t: 'img'}, S('mapping', 'Mapping', [['equirect', 'Wrapped (equirectangular)'], ['triplanar', 'Tiled from 3 sides']], {re: 1}),
    R('tile', 'Tiling', 0.1, 20, 0.05), R('tileY', 'Tiling N–S', 0.1, 20, 0.05, {show: P => P.mapping !== 'triplanar'}),
    R('offsetX', 'Offset E–W', 0, 1, 0.001), R('seam', 'Blend E–W seam', 0, 0.4, 0.005, {show: P => P.mapping !== 'triplanar', title: 'For an image whose left and right edges don\'t match: fades this share of its width across the wrap. 0 = off'}), R('offsetY', 'Offset N–S', -1, 1, 0.001), R('sharpness', 'Blend sharpness', 1, 16, 0.5, {show: P => P.mapping === 'triplanar'}),
    B('heightFromImage', 'Height from brightness', {ch: 'height', re: 1}), R('heightLow', 'Height at black', -1, 1.5, 0.005, {ch: 'height', show: P => P.heightFromImage}),
    R('heightHigh', 'Height at white', -1, 1.5, 0.005, {ch: 'height', show: P => P.heightFromImage}), R('height', 'Height', 0, 1.5, 0.005, {ch: 'height', show: P => !P.heightFromImage}),
    R('rough', 'Roughness', 0, 1, 0.01, {ch: 'rough'}), R('metal', 'Metallic', 0, 1, 0.01, {ch: 'rough'}),
    B('emissiveFromImage', 'Emissive from the image', {ch: 'emissive'}), C('emissive', 'Emissive tint', {ch: 'emissive'}), R('emissiveStrength', 'Glow', 0, 8, 0.05, {ch: 'emissive'}),
    B('cloudsFromImage', 'Clouds from the image (brightness and colour)', {ch: 'clouds'}), R('clouds', 'Clouds', 0, 1, 0.01, {ch: 'clouds'})];
  if (l.type === 'adjust') {
    const hgt = P.target === 'height', is = (...k) => P => k.includes(P.kind);
    return [S('target', 'Adjusts', [['color', 'Colour'], ['height', 'Height']], {re: 1, set: (L2, v) => { L2.channels = CH(v === 'height' ? 'h' : 'c');
        if (v === 'height' && !ADJ_HEIGHT.some(o => o[0] === L2.params.kind)) L2.params.kind = 'levels'; }}),
      S('kind', 'Kind', hgt ? ADJ_HEIGHT : ADJ_COLOR, {re: 1}),
      R('hue', 'Hue', -180, 180, 1, {show: is('hsl')}), R('saturation', 'Saturation', 0, 3, 0.01, {show: is('hsl')}), R('lightness', 'Lightness', -1, 1, 0.01, {show: is('hsl')}),
      R('brightness', hgt ? 'Offset' : 'Brightness', -1, 1, 0.005, {show: is('brightnessContrast')}), R('contrast', 'Contrast', 0, 4, 0.01, {show: is('brightnessContrast')}),
      R('inBlack', 'In black', -0.5, 1.5, 0.005, {show: is('levels')}), R('inWhite', 'In white', -0.5, 1.5, 0.005, {show: is('levels')}), R('gamma', 'Gamma', 0.1, 5, 0.01, {show: is('levels')}),
      R('outBlack', 'Out black', -0.5, 1.5, 0.005, {show: is('levels')}), R('outWhite', 'Out white', -0.5, 1.5, 0.005, {show: is('levels')}),
      S('source', 'By', [['luminance', 'Brightness'], ['height', 'Height']], {re: 1, show: is('gradientMap')}),
      R('heightMin', 'Height from', -1, 1.5, 0.005, {show: P => P.kind === 'gradientMap' && P.source === 'height'}), R('heightMax', 'Height to', -1, 1.5, 0.005, {show: P => P.kind === 'gradientMap' && P.source === 'height'}),
      GR('gradient', 'Gradient', {show: is('gradientMap')}),
      R('level', 'Level', 0, 1, 0.005, {show: is('threshold')}), R('high', 'Above', -1, 1.5, 0.005, {show: P => hgt && P.kind === 'threshold'}), R('low', 'Below', -1, 1.5, 0.005, {show: P => hgt && P.kind === 'threshold'}),
      R('low', 'Around low', -1, 1.5, 0.005, {show: P => hgt && P.kind === 'invert'}), R('high', 'Around high', -1, 1.5, 0.005, {show: P => hgt && P.kind === 'invert'}),
      R('steps', hgt ? 'Steps' : 'Levels', 2, 64, 1, {show: is('terrace')}), R('smooth', 'Smoothness', 0, 1, 0.01, {show: P => hgt && P.kind === 'terrace'})];
  }
  if (l.type === 'filter') return [R('radius', 'Radius (°)', 0.05, 20, 0.05)];
  const g = genOf(l);
  if (g) return g.specs({R, B, C, GR, S: (k, lb, opts, o) => S(k, lb, opts, o), T: t => ({t: 'h', l: t}), N: t => ({t: 'n', l: t})}, l);
  return [];
}

function renderProps() {
  const host = $('props'); if (!host) return;
  host.innerHTML = '';
  const l = selected();
  if (!l) { host.innerHTML = '<h2>Layer</h2><div class="hint">Select a layer.</div>'; return; }
  const i = () => layerIndex(l.id);
  const ed = (key, fn, re) => { beforeChange(l.id + '.' + key); fn(); requestCompose(i()); if (re) { renderProps(); renderList(); } else renderListRow(l); };
  const head = document.createElement('h2'); head.innerHTML = `<span>${TYPES[l.type].icon} ${esc(TYPES[l.type].label)} layer</span>`; host.appendChild(head);
  const nm = document.createElement('div'); nm.className = 'row'; nm.style.gridTemplateColumns = '96px 1fr';
  nm.innerHTML = '<label>Name</label><input type="text">'; const ni = nm.querySelector('input'); ni.value = l.name;
  ni.onchange = () => ed('name', () => { l.name = ni.value.trim() || l.name; }, true); host.appendChild(nm);
  const ch = l.channels;
  if (ch.color || ch.emissive) host.appendChild(selectRow('Blend', l.blend, K.BLENDS.map(b => [b, BLEND_LABELS[b] || b]), v => ed('blend', () => { l.blend = v; }, false)));
  host.appendChild(rangeRow('Opacity', l.opacity, 0, 1, 0.01, v => ed('opacity', () => { l.opacity = v; })));
  if (ch.height && l.type !== 'paint') host.appendChild(selectRow('Height blend', l.heightBlend, K.HBLENDS.map(b => [b, HBLEND_LABELS[b]]), v => ed('hblend', () => { l.heightBlend = v; })));
  // which maps the layer changes
  const chs = document.createElement('div'); chs.className = 'chans';
  for (const [k, lb] of [['color', 'Colour'], ['height', 'Height'], ['rough', 'Rough/metal'], ['emissive', 'Emissive'], ['clouds', 'Clouds']]) {
    const b = document.createElement('button'); b.textContent = lb; b.className = ch[k] ? 'on' : '';
    b.title = `This layer ${ch[k] ? 'changes' : 'leaves'} the ${lb.toLowerCase()} map`;
    b.onclick = () => ed('ch', () => { ch[k] = !ch[k]; }, true);
    chs.appendChild(b);
  }
  host.appendChild(chs);
  const cp = cloudParent(l);
  if (cp && (ch.color || ch.clouds)) host.appendChild(hint(`Inside "${cp.name}", which draws only clouds, so this changes the clouds: bright is full cloud, black is clear sky, and colours tint them.${l.type === 'image' ? ' Lower the opacity or change the blend to mix it with that layer\'s own clouds.' : ''}`));
  else if (cp) host.appendChild(hint(`"${cp.name}" draws only clouds: turn on Colour or Clouds above for this to change them.`));
  host.appendChild(selectRow('Region', l.region || '', genOf(l) ? [['auto', 'From the generator'], ...REGION_OPTS] : REGION_OPTS, v => ed('region', () => { l.region = v; }))).title = 'Where the layer covers the planet, Provinces counts it as this (water and lava split provinces from land)';
  // the type's settings
  const P = l.params;
  for (const s of specs(l)) {
    if (s.ch && !ch[s.ch]) continue;
    if (s.show && !s.show(P)) continue;
    if (s.hide && s.hide(P)) continue;
    const set = (v, re) => ed(s.k, () => { P[s.k] = v; if (s.set) s.set(l, v); }, re || s.re);
    if (s.t === 'h') host.appendChild(h3(s.l));
    else if (s.t === 'n') host.appendChild(hint(s.l));
    else if (s.t === 'btn') { const b = document.createElement('div'); b.className = 'btns full'; b.innerHTML = `<button class="primary big">${esc(s.l)}</button>`; b.firstChild.onclick = () => s.fn(l); host.appendChild(b); }
    else if (s.t === 'r') host.appendChild(rangeRow(s.l, P[s.k] ?? 0, s.a, s.b, s.s, v => set(v), s.title));
    else if (s.t === 'c') host.appendChild(colorRow(s.l, P[s.k], v => set(v)));
    else if (s.t === 'b') host.appendChild(checkRow(s.l, P[s.k], v => set(v, true)));
    else if (s.t === 's') host.appendChild(selectRow(s.l, P[s.k], s.opts, v => set(v, true)));
    else if (s.t === 'g') { host.appendChild(h3(s.l)); host.appendChild(gradientEditor(P[s.k] = P[s.k] || GRAY(), (st) => ed(s.k, () => { P[s.k] = st; }))); }
    else if (s.t === 'seed') {
      const d = document.createElement('div'); d.className = 'row'; d.style.gridTemplateColumns = '96px 1fr auto';
      d.innerHTML = '<label>Seed</label><input type="number"><button title="New seed">⟳</button>';
      const [, inp, b] = d.children; inp.value = P.seed;
      inp.onchange = () => set(Math.floor(+inp.value) || 0);
      b.onclick = () => { const v = rseed(); inp.value = v; set(v); };
      host.appendChild(d);
    } else if (s.t === 'img') {
      const d = document.createElement('div'); d.className = 'row'; d.style.gridTemplateColumns = '96px 1fr auto';
      d.innerHTML = `<label>Image</label><span class="path">${esc(P.file || (images.has(l.id) ? '(image)' : 'none'))}</span><button>Load…</button>`;
      d.querySelector('button').onclick = () => pickImage(l);
      host.appendChild(d);
    }
  }
  if (l.type === 'paint') {
    host.appendChild(hint('Paint with the brush (B) on the 3D planet or a flat map: colour, height, roughness, emissive and clouds, as the brush\'s channels say. Height paints add to what\'s below.'));
    const b = document.createElement('div'); b.className = 'btns'; b.innerHTML = '<button>Clear the paint</button>';
    b.firstChild.onclick = () => clearPaint(l, ['pa', 'pb', 'pc', 'pd']);
    host.appendChild(b);
  }
  if (l.type === 'filter') host.appendChild(hint('Blurs everything below it, across the seam and around the poles. Mask it to blur only some places (coasts, for instance).'));
  if (genOf(l)) host.appendChild(hint(genOf(l).hint || ''));
  if (guideOf(l)) {
    const b = document.createElement('div'); b.className = 'btns';
    b.innerHTML = `<button class="mini${onMask ? '' : ' on'}" data-g="guide" title="The brush paints where land and sea are">Paint the land guide</button>` +
      (l.mask.paint ? `<button class="mini${onMask ? ' on' : ''}" data-g="mask" title="The brush paints the layer's mask">Paint the mask</button>` : '') +
      '<button class="mini" data-g="clear" title="Give the whole planet back to the generator">Clear the guide</button>';
    b.querySelector('[data-g=guide]').onclick = () => { onMask = false; renderAll(); };
    const gm = b.querySelector('[data-g=mask]'); if (gm) gm.onclick = () => { onMask = true; renderAll(); };
    b.querySelector('[data-g=clear]').onclick = () => clearPaint(l, ['pa']);
    host.appendChild(b);
  }
  // mask
  host.appendChild(h3('Mask'));
  const mk = l.mask;
  const mrow = document.createElement('div'); mrow.className = 'btns';
  mrow.innerHTML = `<label class="chk" style="margin:0"><input type="checkbox" ${mk.paint ? 'checked' : ''}> Painted mask</label>` +
    (mk.paint ? `${l.type === 'paint' ? `<button class="mini${onMask ? ' on' : ''}" data-m="edit" title="The brush paints on the mask instead of the layer">Paint on mask</button>` : ''}<button class="mini" data-m="clear" title="Show the whole layer again">Clear</button>` : '') +
    `<label class="chk" style="margin:0"><input type="checkbox" data-m="inv" ${mk.invert ? 'checked' : ''}> Invert</label>`;
  mrow.querySelector('input').onchange = e => ed('mpaint', () => { mk.paint = e.target.checked; if (mk.paint) comp.maskTex(l, true); if (!mk.paint) onMask = false; }, true);
  mrow.querySelector('[data-m=inv]').onchange = e => ed('minv', () => { mk.invert = e.target.checked; });
  const me = mrow.querySelector('[data-m=edit]'); if (me) me.onclick = () => { onMask = !onMask; renderAll(); };
  const mc = mrow.querySelector('[data-m=clear]'); if (mc) mc.onclick = () => clearPaint(l, ['mask']);
  host.appendChild(mrow);
  if (mk.paint) host.appendChild(hint(l.type === 'paint' ? 'Black hides, white shows. With "Paint on mask" on, the brush hides and the eraser shows (X swaps).' : 'The brush paints on this mask: it hides the layer, the eraser shows it again (X swaps).'));
  const win = (key, label, a, b, s, extra) => {
    const w = mk[key];
    host.appendChild(checkRow(label, w.on, v => ed('m' + key, () => { w.on = v; }, true)));
    if (!w.on) return;
    host.appendChild(rangeRow('From', w.min, a, b, s, v => ed('m' + key + 'min', () => { w.min = v; })));
    host.appendChild(rangeRow('To', w.max, a, b, s, v => ed('m' + key + 'max', () => { w.max = v; })));
    host.appendChild(rangeRow('Softness', w.soft, 0, (b - a) / 8, s, v => ed('m' + key + 'soft', () => { w.soft = v; })));
    if (extra) extra();
  };
  win('height', 'By height (of what\'s below)', -0.5, 1.5, 0.005);
  win('slope', 'By slope', 0, 6, 0.01);
  win('lat', 'By latitude (°)', -90, 95, 0.5, () => host.appendChild(checkRow('North and south apart (negative = south)', mk.latSigned, v => ed('mlats', () => { mk.latSigned = v; }))));
  if (mk.height.on || mk.slope.on || mk.lat.on) {
    host.appendChild(checkRow('Break up the edges with noise', mk.edge, v => ed('medge', () => { mk.edge = v; }, true)));
    if (mk.edge) {
      host.appendChild(rangeRow('Edge noise', mk.edgeAmount, 0, 2, 0.01, v => ed('mea', () => { mk.edgeAmount = v; })));
      host.appendChild(rangeRow('Edge scale', mk.edgeScale, 0.5, 40, 0.1, v => ed('mes', () => { mk.edgeScale = v; })));
    }
  }
}
function renderListRow(l) {   // opacity / blend in the list, without rebuilding it
  const el = document.querySelector(`.lrow[data-id="${CSS.escape(l.id)}"] .lop`);
  if (el) el.textContent = `${l.blend !== 'normal' ? l.blend + ' ' : ''}${Math.round(l.opacity * 100)}%`;
}
function clearPaint(l, keys) {
  const st = comp.beginStroke(l, keys.filter(k => k === 'mask' ? comp.maskTex(l) : comp.paintTex(l, k)));
  for (const k of st.keys) {
    const t = k === 'mask' ? comp.maskTex(l) : comp.paintTex(l, k);
    comp.use(comp.prog('clear1', CLEAR1)); comp.u4f('v', k === 'mask' ? [1, 1, 1, 1] : [0, 0, 0, 0]);
    comp.draw([t], t.w, t.h, {fullW: t.w, fullH: t.h, offY: 0});
  }
  st.y0 = 0; st.y1 = comp.ph;
  const e = comp.endStroke();
  if (e) pushHist({kind: 'px', layer: l.id, entry: e});
  requestCompose(layerIndex(l.id));
}
const CLEAR1 = '#version 300 es\nprecision highp float; uniform vec4 v; uniform vec2 full, off, tgt; out vec4 o; void main(){ o = v; }';

// ---------- brushes ----------
const brush = {tool: 'move', size: 3, hardness: 0.5, flow: 0.6, texture: 0, textureScale: 40, color: '#c08850', height: 0.05, heightAmount: 0.02,
  rough: 0.8, metal: 0, emissive: '#ff6a00', emissiveStrength: 1, clouds: 1, maskHide: true, lower: false, guideSea: false,
  channels: {color: true, height: false, rough: false, emissive: false, clouds: false}};
try { Object.assign(brush, JSON.parse(localStorage.getItem('prBrush') || '{}'), {tool: 'move'}); } catch (e) { /* defaults */ }
const saveBrush = () => { try { localStorage.setItem('prBrush', JSON.stringify(brush)); } catch (e) { /* no storage */ } };
const TOOLS = [['move', 'V', '✥', 'Rotate / pan (also: right-drag)'], ['brush', 'B', '✎', 'Brush'], ['eraser', 'E', '⌫', 'Eraser'], ['smudge', 'S', '☝', 'Smudge'],
  ['sculpt', 'O', '⛰', 'Sculpt: raise height (Alt: lower)']];
function setTool(t) { brush.tool = t; renderTools(); if (window.toolChanged) window.toolChanged(t); }
function renderTools() {
  const host = $('toolSec'); if (!host) return;
  const l = selected(), tgt = targetInfo(l);
  host.innerHTML = `<h2>Tools <span class="stat">${esc(tgt.text)}</span></h2>
    <div class="toolbar">${TOOLS.map(([k, key, ic, tt]) => `<button data-tool="${k}" class="${brush.tool === k ? 'on' : ''}" title="${esc(tt)} (${key})">${ic}<kbd>${key}</kbd></button>`).join('')}</div>`;
  host.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  if (brush.tool === 'move') { host.appendChild(hint('Left-drag turns the planet (pans a flat map). Pick a brush to paint; right-drag always turns.')); return; }
  const set = (k, v) => { brush[k] = v; saveBrush(); };
  host.appendChild(rangeRow('Size (°)', brush.size, 0.1, 45, 0.1, v => set('size', v), 'Brush radius in degrees of arc ([ and ])'));
  host.appendChild(rangeRow('Hardness', brush.hardness, 0, 1, 0.01, v => set('hardness', v), 'Shift+[ and Shift+]'));
  host.appendChild(rangeRow('Flow', brush.flow, 0.01, 1, 0.01, v => set('flow', v)));
  host.appendChild(rangeRow('Texture', brush.texture, 0, 1, 0.01, v => set('texture', v), 'Breaks the brush up with noise'));
  if (brush.texture > 0) host.appendChild(rangeRow('Texture scale', brush.textureScale, 2, 200, 1, v => set('textureScale', v)));
  if (tgt.guide) {
    if (brush.tool === 'brush') host.appendChild(selectRow('Paints', brush.guideSea ? 'sea' : 'land', [['land', 'Land (raises continents)'], ['sea', 'Sea (sinks to the seabed)']], v => { set('guideSea', v === 'sea'); }));
    host.appendChild(hint(brush.tool === 'eraser' ? 'Erases the guide: the generator decides there again.' : brush.tool === 'smudge' ? 'Drags the guide along.' : 'X or Alt swaps land and sea. Soft edges make gentle coasts; the coastline keeps the generator\'s detail.'));
    return;
  }
  if (tgt.mask) {
    if (brush.tool !== 'smudge') host.appendChild(selectRow('Brush', brush.maskHide ? 'hide' : 'show', [['hide', 'Hides the layer (black)'], ['show', 'Shows the layer (white)']],
      v => { set('maskHide', v === 'hide'); }));
    return;
  }
  if (brush.tool === 'sculpt') { host.appendChild(rangeRow('Strength', brush.heightAmount, 0.001, 0.2, 0.001, v => set('heightAmount', v))); host.appendChild(hint('Raises the height (Alt: lowers). It goes in the normal map, and height masks above see it.')); return; }
  if (brush.tool === 'smudge') { host.appendChild(hint('Drags what\'s under the brush along: on the channels ticked below.')); }
  const c = brush.channels;
  const chRow = (k, label, ctl) => { const r = checkRow(label, c[k], v => { c[k] = v; saveBrush(); renderTools(); }); host.appendChild(r); if (c[k] && ctl && brush.tool === 'brush') ctl(); };
  chRow('color', 'Colour', () => host.appendChild(colorRow('Colour', brush.color, v => set('color', v))));
  chRow('height', 'Height', () => host.appendChild(rangeRow('Height', brush.height, -0.5, 0.5, 0.005, v => set('height', v), 'Height added to what\'s below')));
  chRow('rough', 'Roughness / metallic', () => { host.appendChild(rangeRow('Roughness', brush.rough, 0, 1, 0.01, v => set('rough', v))); host.appendChild(rangeRow('Metallic', brush.metal, 0, 1, 0.01, v => set('metal', v))); });
  chRow('emissive', 'Emissive', () => { host.appendChild(colorRow('Emissive', brush.emissive, v => set('emissive', v))); host.appendChild(rangeRow('Glow', brush.emissiveStrength, 0, 8, 0.05, v => set('emissiveStrength', v))); });
  chRow('clouds', 'Clouds', () => host.appendChild(rangeRow('Clouds', brush.clouds, 0, 1, 0.01, v => set('clouds', v))));
  if (brush.tool === 'brush') host.appendChild(hint('Alt+click picks the colour under the cursor.'));
}
// what the brush would paint on
function targetInfo(l) {
  if (!l) return {text: 'no layer', ok: false};
  if (brush.tool === 'sculpt' && l.type !== 'paint') return {text: '→ a new paint layer', ok: true, newPaint: true};
  if (l.type === 'paint' && !onMask) return {text: `→ ${l.name}`, ok: true};
  if (guideOf(l) && !onMask) return {text: `→ land guide of ${l.name}`, ok: true, guide: true};
  return {text: `→ mask of ${l.name}`, ok: true, mask: true};
}
const isBrushTool = () => brush.tool !== 'move';

let stroke = null;   // {layer, keys, last: [x,y,z], b}
const sph = uv => { const lon = uv[0] * 2 * Math.PI, lat = (0.5 - uv[1]) * Math.PI; return [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function slerp(a, b, t) {
  const d = clampv(dot(a, b), -1, 1), w = Math.acos(d);
  if (w < 1e-6) return b.slice();
  const s = Math.sin(w), ka = Math.sin((1 - t) * w) / s, kb = Math.sin(t * w) / s;
  return norm([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]);
}
// pointer down on the planet (uv) with the left button: true if the editor took it
function pointerDown(uv, e) {
  if (!isBrushTool() || !uv || !doc) return false;
  let l = selected();
  if (!l) return false;
  const tgt = targetInfo(l);
  if (brush.tool === 'brush' && e.altKey && !tgt.guide) { pickColor(uv); return true; }
  if (tgt.newPaint) {
    beforeChange('');
    const nl = makeLayer('paint', {name: 'Sculpt'});
    if (l.parent != null) nl.parent = l.parent;
    doc.layers.splice(layerIndex(l.id) + 1, 0, nl); normalize(); selId = nl.id; onMask = false; l = nl;
    renderAll(); status('Added a paint layer "Sculpt" for the height');
  } else if (tgt.mask && !l.mask.paint) { beforeChange(''); l.mask.paint = true; comp.maskTex(l, true); renderAll(); }
  const t = targetInfo(l);
  let keys, b = Object.assign({}, brush, {channels: Object.assign({}, brush.channels)});
  if (t.guide) { keys = ['pa']; b.mode = brush.tool === 'eraser' ? 'erase' : brush.tool === 'smudge' ? 'smudge' : 'paint'; b.color = (brush.guideSea !== !!e.altKey) ? '#000000' : '#ffffff'; }
  else if (t.mask) { keys = ['mask']; b.mode = brush.tool === 'smudge' ? 'smudge' : 'paint'; b.maskHide = brush.tool === 'eraser' ? !brush.maskHide : brush.maskHide; }
  else if (brush.tool === 'sculpt') { keys = ['pb']; b.mode = (e.altKey || brush.lower) ? 'lower' : 'raise'; b.channels = {height: true, rough: false}; }
  else {
    const c = brush.channels; keys = [];
    if (c.color) keys.push('pa'); if (c.height || c.rough) keys.push('pb'); if (c.emissive) keys.push('pc'); if (c.clouds) keys.push('pd');
    if (!keys.length) { status('Tick a channel for the brush (Colour, Height, ...)', 'err'); return true; }
    b.mode = brush.tool === 'eraser' ? 'erase' : brush.tool === 'smudge' ? 'smudge' : 'paint';
    b.height = brush.height;
  }
  const pr = e.pointerType === 'pen' ? clampv(e.pressure || 0.5, 0.05, 1) : 1;
  comp.beginStroke(l, keys);
  const p = sph(uv);
  stroke = {layer: l, keys, last: p, b, pr};
  comp.dabs([{p, s: pr}], b);
  requestCompose(layerIndex(l.id));
  return true;
}
function pointerMove(uv, e) {
  if (!stroke || !uv) return;
  const p = sph(uv), pr = e.pointerType === 'pen' ? clampv(e.pressure || 0.5, 0.05, 1) : 1;
  const rad = Math.max(0.0005, stroke.b.size * Math.PI / 180), step = Math.max(rad * (stroke.b.mode === 'smudge' ? 0.12 : 0.22), 0.0003);
  const ang = Math.acos(clampv(dot(stroke.last, p), -1, 1));
  if (ang < step) return;
  const n = Math.min(400, Math.floor(ang / step)), dabs = [];
  let prev = stroke.last;
  for (let i = 1; i <= n; i++) { const q = slerp(stroke.last, p, (i * step) / ang); dabs.push({p: q, q: prev, s: stroke.pr + (pr - stroke.pr) * i / n}); prev = q; }
  stroke.last = prev; stroke.pr = pr;
  comp.dabs(dabs, stroke.b);
  requestCompose(layerIndex(stroke.layer.id));
}
function pointerUp() {
  if (!stroke) return;
  const e = comp.endStroke(), l = stroke.layer;
  stroke = null;
  if (e) pushHist({kind: 'px', layer: l.id, entry: e});
  requestCompose(layerIndex(l.id));
}
function pickColor(uv) {
  if (!comp.finals) return;
  const x = clampv(Math.floor(uv[0] * comp.docW), 0, comp.docW - 1), y = clampv(Math.floor(uv[1] * comp.docH), 0, comp.docH - 1);
  const px = comp.readRGBA(comp.finals.base, x, y, 1, 1);
  brush.color = '#' + [0, 1, 2].map(i => px[i].toString(16).padStart(2, '0')).join('');
  brush.channels.color = true; saveBrush(); renderTools();
}

function keydown(e) {
  if (e.target.matches('input[type=text],input[type=number],select,textarea')) return false;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'z') { e.shiftKey ? redoFn() : undo(); return true; }
  if (mod && k === 'y') { redoFn(); return true; }
  if (mod && k === 's') { saveDialog(); return true; }
  if (mod && k === 'o') { openDialog(); return true; }
  if (mod && k === 'j') { dupLayer(); return true; }
  if (mod && e.altKey && k === 'g') { const s = selected(); if (s && s.parent != null) release(); else makeChild(); return true; }
  if (mod || e.altKey) return false;
  const t = TOOLS.find(x => x[1].toLowerCase() === k);
  if (t) { setTool(t[0]); return true; }
  if (k === 'x') { if (targetInfo(selected()).guide) brush.guideSea = !brush.guideSea; else brush.maskHide = !brush.maskHide; saveBrush(); renderTools(); return true; }
  if (e.key === '[' || e.key === ']') {
    const up = e.key === ']';
    if (e.shiftKey || e.code === 'BracketLeft' && e.shiftKey) brush.hardness = clampv(brush.hardness + (up ? 0.1 : -0.1), 0, 1);
    else brush.size = clampv(brush.size * (up ? 1.15 : 1 / 1.15), 0.1, 45);
    saveBrush(); renderTools(); return true;
  }
  if (e.key === '{' || e.key === '}') { brush.hardness = clampv(brush.hardness + (e.key === '}' ? 0.1 : -0.1), 0, 1); saveBrush(); renderTools(); return true; }
  return false;
}

// ---------- exports: the maps at export size, staged in the main process ----------
async function stage(W, normalGL) {
  flush();
  await api('/api/stage', {begin: {W, H: W / 2}});
  const sends = [];
  comp.syncPlanet = true;   // planet erosion worked out now, not in its worker
  let st;
  try { st = comp.renderMaps(doc, W, {normalGL: !!normalGL}, (key, y0, rows, rgb) => sends.push(api('/api/stage', {key, y0, rows, rgb}))); } finally { comp.syncPlanet = false; }
  await Promise.all(sends);
  const flags = {hasEmissive: st.emissiveMax > 2, hasClouds: st.cloudsMax > 2};
  await api('/api/stage', {flags});
  requestCompose(0);   // renderMaps used the GL state
  return flags;
}

window.LAYERS = {
  attach(gl) { comp = new window.Composer(gl); return comp; },
  get composer() { return comp; },
  get doc() { return doc; },
  setPreviewSize(w) { if (!comp) return; comp.setDocSize(w, w / 2); requestCompose(0); },
  init() { buildPanel(); return newFromTemplate('Terrain', 1234); },
  flush, finals: () => comp && comp.finals, regions: (w, seaIce) => (comp && comp.acc ? comp.regions(w, w / 2, seaIce) : null),
  template: () => (doc && doc.template) || '', autoName: () => autoName(), TEMPLATES: TEMPLATE_NAMES,
  newFromTemplate, newSeeds, randomTemplate, payload, stage, openPath, openFolder, openLegacy, openDialog, saveDialog,
  pointerDown, pointerMove, pointerUp, isBrushTool, get brush() { return brush; }, get painting() { return !!stroke; }, keydown, setTool,
  undo, redo: redoFn, addLayer, addClouds, addCloudImage, selectLayer: id => { selId = id; onMask = false; renderAll(); }, refresh: renderAll,
  planet: {get doc() { return doc; }, beforeChange, requestCompose, renderAll, undo, makeLayer, planetDoc, newPlanetId, layerIndex, rseed,
    select: id => { selId = id; onMask = false; renderAll(); }, setName,
    rows: {rangeRow, colorRow, checkRow, selectRow, gradientEditor, hint, h3}, setDocKeep: d => { beforeChange(''); doc.layers = d.layers; doc.planets = d.planets; doc.template = d.template;
      doc.base = d.base; selId = d.layers.length ? d.layers[0].id : null; onMask = false; renderAll(); requestCompose(0); }},
  _debug: {get hist() { return hist.length; }, get redo() { return redo.length; }, selected, makeLayer, beforeChange, requestCompose},
};
})();

// The Planet menu: what the 🌍 Planet… button opens. One panel with every setting of a planet (body, continents,
// relief, seabed, oceans, atmosphere, climate, life, ice, surface) over the layer editor, the 3D view beside it
// updating as the settings move. "New" makes a document that is the planet (Cancel brings the old one back);
// "Edit" (the planet layers' Edit planet… button) changes an existing planet (Cancel puts its settings back).
(function () {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const M = window.PLANET_MODEL;
const API = () => window.LAYERS.planet;

// ---------- the settings, by tab: [key, label, kind, ...] ----------
// R range (min, max, step, title), B check, S select, C colour, G gradient, H heading, N note
const R = (k, l, a, b, s, title, o = {}) => Object.assign({k, l, t: 'r', a, b, s, title}, o);
const B = (k, l, title, o = {}) => Object.assign({k, l, t: 'b', title}, o);
const S = (k, l, opts, o = {}) => Object.assign({k, l, t: 's', opts}, o);
const C = (k, l, o = {}) => Object.assign({k, l, t: 'c'}, o);
const GR = (k, l, o = {}) => Object.assign({k, l, t: 'g'}, o);
const H = l => ({t: 'h', l}), N = l => ({t: 'n', l});
const wet = P => P.fluid !== 'none';
const TABS = [
  ['Body', [
    H('The world'),
    R('radiusKm', 'Radius (km)', 200, 20000, 1, 'The planet\'s radius. Sets the scale of Earth\'s relief detail (GEBCO patches are 237 km across)'),
    R('tilt', 'Axial tilt (°)', 0, 90, 0.1, 'Earth 23.4. Sets the seasons and how much the poles get: past about 54° they get more sun than the equator'),
    R('dayHours', 'Day (hours)', 2, 500, 0.1, 'The rotation period. Faster spin, more circulation cells (bands of wind, rain and cloud)'),
    R('cells', 'Circulation cells', 0, 7, 1, '0: from the day length (Earth: 3 per hemisphere: Hadley, Ferrel, polar)'),
    H('Its star'),
    R('starLight', 'Starlight (× Earth)', 0, 4, 0.01, 'Light the planet gets, relative to Earth. Venus 1.9, Mars 0.43'),
    R('albedo', 'Albedo', 0, 0.9, 0.01, 'The share of light it reflects (Earth 0.3)'),
    H('Relief and tectonics'),
    R('peakKm', 'Highest peak (km)', 0.5, 30, 0.1, 'What elevation 1 is, in km: the lapse rate cools the land by height (Earth 8.8, Mars 21)'),
    R('tectonics', 'Tectonic activity', 0, 2, 0.01, 'Scales collision belts, ranges, rifts, ridges, trenches and plate motion. 0: a dead world'),
  ]],
  ['Continents', [
    R('landFraction', 'Land', 0, 1, 0.01, 'The share of the sphere above the datum (Earth 0.29). 1: no ocean basins'),
    R('continentScale', 'Size', 0.3, 6, 0.05, 'Higher: more, smaller continents'),
    R('continentWarp', 'Warp', 0, 3, 0.01, 'How twisted the continents\' shapes are'),
    R('coastRoughness', 'Coastline', 0, 2, 0.01, 'How broken up the coasts are'),
    H('Plates'),
    R('plates', 'Plates', 1, 24, 1, 'Earth has 7 major and many minor plates'),
    R('plateInfluence', 'Plate crust', 0, 2, 0.01, 'How much the plates (continental or oceanic) decide where land is'),
    R('plateWarp', 'Plate edges', 0, 1, 0.01, 'How irregular the boundaries are'),
    R('plateSpeed', 'Plate motion', 0, 2, 0.01, 'How strongly boundaries close (mountains, trenches) or open (rifts, ridges)'),
    R('guideStrength', 'Guide reach', 0.05, 1.5, 0.01, 'How far the painted land guide pushes'),
    N('Paint where land and sea go: select the Terrain layer, then the brush (B) paints land, Alt or X paints sea.'),
  ]],
  ['Relief', [
    H('Land'),
    R('datum', 'Datum height', 0, 1, 0.005, 'The height-map value at the continents\' edge'),
    R('landRelief', 'Land relief', 0, 1, 0.005, 'Height-map units from the datum to the highest peak'),
    R('lowlands', 'Interior rise', 0, 0.6, 0.005), R('uplift', 'Rise distance', 0.02, 1.5, 0.01, 'How far inland the interior reaches its height'),
    R('hills', 'Hills', 0, 2, 0.01), R('hillScale', 'Hill scale', 2, 40, 0.1),
    R('mountains', 'Collision belts', 0, 2, 0.01, 'Mountains where plates close'), R('mountainWidth', 'Belt width (°)', 0.5, 15, 0.1),
    R('ranges', 'Interior ranges', 0, 2, 0.01), R('rangeChains', 'Ranges as chains', 0, 1, 0.01, '0: blobs; 1: long chains, as Earth\'s ranges run'), R('rifts', 'Rift valleys', 0, 2, 0.01, 'Valleys where plates open on land'),
    R('plateaus', 'Plateaus', 0, 1, 0.01, 'Terraces the land into steps'), R('plateauSteps', 'Steps', 1, 24, 1, '', {show: P => P.plateaus > 0}),
    R('mountainShare', 'Mountain ground (share of land)', 0, 0.8, 0.01, 'How much of the land is mountains: collision belts, then interior ranges until the share is met. Earth: 25% of ice-free land (GMBA Mountain Inventory). Mountain ground takes Earth\'s mountain heights, the rest its lowland heights, and Provinces counts it as mountain'),
    R('erosion', 'Erosion', 0, 1, 0.01, 'Rivers carve the land: valleys along every drainage path, deepest where the most water runs, and lakes drain as their rims wear down. The heights keep their distribution and the coastline stays. Worked out on the icosahedral grid (about 0.7 s, in the background)'),
    H('Earth\'s data'),
    R('hypsometry', 'Earth hypsometry', 0, 1, 0.01, 'Reshapes the heights so the land and seabed cover the same shares of each height as Earth\'s (GEBCO): mostly low land, a few high peaks, wide abyssal plains'),
    R('earthDetail', 'Earth detail', 0, 2, 0.01, 'Real relief from GEBCO (16 mountain regions of the North Atlantic), strongest in high ground'),
    R('detailScale', 'Detail scale', 0.1, 8, 0.05, '1: true to the radius. Higher: bigger features (visible at smaller texture sizes)'),
    H('Impacts'),
    R('craters', 'Craters', 0, 2, 0.01, 'For airless or young worlds'), R('craterScale', 'Crater scale', 1, 20, 0.1, '', {show: P => P.craters > 0}),
    R('craterDepth', 'Crater depth', 0, 1.5, 0.01, '', {show: P => P.craters > 0}),
  ]],
  ['Seabed', [
    R('seaDepth', 'Sea depth', 0, 1, 0.005, 'Height-map units from the datum down to the deepest trench'),
    R('shelfWidth', 'Shelf width', 0, 0.6, 0.005, 'GEBCO: Earth\'s shelf breaks about 60–80 km out at about 200 m'),
    R('shelfDepth', 'Shelf depth', 0, 0.5, 0.005, 'Elevation below the datum at the shelf break'),
    R('slopeWidth', 'Slope width', 0.005, 0.6, 0.005), R('abyssDepth', 'Abyssal plain', 0, 1, 0.005),
    R('abyssHills', 'Abyssal hills', 0, 2, 0.01), R('ridges', 'Mid-ocean ridges', 0, 2, 0.01), R('trenches', 'Trenches', 0, 2, 0.01), R('seamounts', 'Seamounts', 0, 2, 0.01),
  ]],
  ['Oceans', [
    S('fluid', 'Fills', [['none', 'Nothing (dry world)'], ['liquid', 'Liquid (water, seas)'], ['ice', 'Ice (frozen seas)'], ['lava', 'Lava']]),
    R('fluidLevel', 'Level', -1, 1, 0.005, '0 floods the basins exactly; below leaves dry shelves; above drowns the coasts', {show: wet}),
    B('flatten', 'Flat surface (height map)', '', {show: wet}),
    R('deepAt', 'Deep water from', 0, 1, 0.005, 'Depth (elevation units) where Provinces\' region becomes deep water', {show: P => P.fluid === 'liquid'}),
    GR('fluidGradient', 'Colour (shallow → deep)', {show: wet}),
    R('fluidRough', 'Roughness', 0, 1, 0.01, '', {show: wet}),
    R('rivers', 'Rivers and lakes', 0, 30, 0.1, 'Rivers drawn this many times as wide as Earth\'s would be for their flow (the Amazon 3.6 km, a pixel at 8192), and lakes where the land holds water. 0: none', {show: P => P.fluid === 'liquid'}),
    C('fluidEmissive', 'Glow colour', {show: P => P.fluid === 'lava'}), R('fluidGlow', 'Glow', 0, 8, 0.05, '', {show: P => P.fluid === 'lava'}),
  ]],
  ['Atmosphere', [
    R('pressure', 'Pressure (bar)', 0, 10, 0.001, 'Earth 1, Mars 0.006, Venus 92 (type it). Thick air carries heat to the poles; with none there are no clouds'),
    R('greenhouse', 'Greenhouse (K)', 0, 500, 0.5, 'Warming over the bare radiative balance (Earth 33 K, Venus about 500)'),
    R('heatTransport', 'Heat transport', 0.2, 3, 0.01, 'Higher: oceans and air even out the equator and poles more'),
    H('Clouds'),
    R('cloudCover', 'Cover', 0, 1, 0.01, 'Scales the cloud the climate makes (wet belts, storm tracks; clear subtropics)'),
    R('cloudScale', 'Scale', 0.5, 12, 0.05), R('cloudStretch', 'Banding', 0.5, 8, 0.05, 'Stretches the clouds along the parallels (fast rotators are banded)'),
    R('cloudSwirl', 'Swirl', 0, 3, 0.01), R('cloudSharp', 'Sharpness', 0.2, 4, 0.01),
  ]],
  ['Climate', [
    R('tempOffset', 'Temperature offset (°C)', -80, 120, 0.5, 'Added everywhere'),
    R('moisture', 'Moisture', 0, 2, 0.01, 'Scales the humidity WorldClim gives each place (coastal and interior, by latitude)'),
    R('rainShadow', 'Rain shadow', 0, 2, 0.01, 'How dry the land is downwind of mountains'),
    R('regional', 'Regional wet and dry', 0, 2, 0.01, 'Broad wet and dry regions that cut across the latitude bands (Earth: the Sahara beside the monsoon coasts)'),
    R('humiditySpread', 'Wet and dry regions', 0, 1.5, 0.01, 'How far the land runs from desert to rainforest at one latitude. 1: Earth\'s spread (WorldClim), around the planet\'s own humidity; 0: the climate model alone'),
    R('seasonality', 'Seasonality', 0, 3, 0.01, 'Scales the seasonal range (with the tilt): it decides where ice lasts the summer'),
    R('lapse', 'Lapse rate (°C/km)', -12, 0, 0.05, 'Cooling with height. TerraMesh\'s patches against WorldClim give Earth about -4.1'),
    N('The climate: temperature from the starlight, greenhouse and tilt (fitted to WorldClim\'s land temperatures), humidity from WorldClim by latitude, the circulation cells, how much fluid is upwind, and rain shadows.'),
  ]],
  ['Life', [
    B('life', 'Vegetation', 'Off: bare ground and snow only (TerraMesh\'s bare-ground colours)'),
    R('vegDensity', 'Density', 0, 2, 0.01, 'Scales forest, wetland and grassland against bare ground', {show: P => P.life !== false}),
    R('vegHue', 'Hue shift (°)', -180, 180, 1, 'Alien plants: turns the vegetation\'s hue', {show: P => P.life !== false}),
    R('vegSat', 'Saturation', 0, 2, 0.01, '', {show: P => P.life !== false}), R('vegBright', 'Brightness', -0.5, 0.5, 0.01, '', {show: P => P.life !== false}),
    R('patchiness', 'Patchiness', 0, 1.5, 0.01, 'How much each cover clumps (forest patches, clearings)'),
    R('realism', 'Earth\'s colours', 0, 1, 0.01, 'Pulls the colour toward the mean Sentinel-2 colour of Earth\'s land in the same climate'),
    R('vivid', 'Vividness', 0, 3, 0.01, 'Saturation of the land\'s colours. 1: Sentinel-2\'s true surface reflectance (dull, hazeless); satellite true-colour images stretch it'),
    R('brightness', 'Brightness', -0.5, 1, 0.01, 'Brightens the land\'s colours'),
  ]],
  ['Ice', [
    B('polarIce', 'Ice caps and glaciers', 'Where it stays cold enough for ice to last the summer'),
    R('iceLine', 'Ice line (°C)', -60, 20, 0.5, 'Ice lasts where the temperature between the year\'s mean and its summer stays below this (Earth: about -3 gives Greenland and Antarctica)', {show: P => P.polarIce !== false}),
    B('seaIce', 'Sea ice', 'On a liquid ocean where the year\'s mean is below the threshold', {show: P => P.fluid === 'liquid'}),
    R('seaIceT', 'Sea ice below (°C)', -40, 10, 0.5, '', {show: P => P.fluid === 'liquid' && P.seaIce !== false}),
    C('iceColor', 'Colour'), R('iceRough', 'Roughness', 0, 1, 0.01), R('iceEdge', 'Ragged edges', 0, 2, 0.01),
  ]],
  ['Civilisation', [
    {t: 'btn', l: '🏙 Add a civilisation to this planet', fn: () => window.CIV && window.CIV.open(st.id), show: () => !hasCiv()},
    N('Cities, towns, roads and farmland where Earth\'s people build and farm: Esri land cover (TerraMesh) by climate, height, mountains and distance from the coast.'),
    S('civPreset', 'Development', Object.keys(M.CIV_PRESETS).map(n => [n, n]), {apply: (P, v) => Object.assign(P, M.civPreset(v))}),
    H('How much'),
    R('civBuilt', 'Built-up land', 0, 1, 0.001, 'The share of land covered by cities and towns. Earth 3.4% (Esri land cover at 10 m). Each place gets Earth\'s spread of built share; past what that gives, all the land fills in: an ecumenopolis'),
    R('civFarm', 'Farmland', 0, 1, 0.005, 'The share of land in crops. Earth 12%. Crops go where Earth\'s grow (by climate, height and mountains) and near people'),
    H('Cities'),
    R('civCities', 'Cities', 0, 800, 1, 'How many cities, biggest first'),
    R('civZipf', 'Size inequality', 0.3, 2, 0.01, 'City sizes fall as rank to the power of minus this (Zipf). Earth about 1: the second city half the first'),
    R('civCitySize', 'City size', 0.2, 4, 0.01, 'How far each city spreads'),
    R('civCluster', 'Best land only', 0, 4, 0.01, 'How strongly cities crowd onto the most suitable land. 0: anywhere on land'),
    R('civTowns', 'Towns', 0, 3, 0.01, 'Small towns spread thin over good land, between the cities'),
    H('Where'),
    R('civClimate', 'Earth\'s climate preference', 0, 1, 0.01, '1: built and farmed where Earth\'s are, by temperature and humidity (TerraMesh with WorldClim). 0: any land alike, as an alien species might'),
    R('civCoast', 'Coasts', 0, 3, 0.01, 'How strongly people gather on coasts. 1: Earth\'s (1.4 times the built share near the sea, 0.8 times 800 km inland, after the climate)'),
    R('civRivers', 'On rivers', 0, 1, 0.01, 'The share of cities built on a river (with Rivers and lakes on): on the bigger rivers, more at confluences and mouths. Earth: over half its people live within 3 km of a river or lake (Kummu et al. 2011)'),
    H('Roads'),
    R('civRoads', 'Roads', 0, 3, 0.01, 'Roads between neighbouring cities over land'),
    R('civRoadReach', 'Road reach (°)', 1, 40, 0.5, 'The longest road', {show: P => P.civRoads > 0}),
    H('Arcologies'),
    R('civRings', 'Ring cities', 0, 1, 0.01, 'The share of cities built as concentric rings of light, with smaller circles beside them'),
    R('civRingSize', 'Ring size', 0.3, 4, 0.01, '', {show: P => P.civRings > 0}),
    R('civRingGaps', 'Ring gaps', 0, 1, 0.01, 'How broken the rings are into arcs', {show: P => P.civRings > 0}),
    H('Lights'),
    R('civGlow', 'Light', 0, 4, 0.01, 'How bright the lights are. The exported material shows emissive by day too, so keep it dim for a clean day side'),
    C('civLight', 'Light colour'), C('civLight2', 'Second light colour'), R('civWhite', 'Second colour share', 0, 1, 0.01),
    R('civHalo', 'Glow around cities', 0, 2, 0.01), R('civRoadLight', 'Road lights', 0, 2, 0.01),
    H('Look'),
    R('civScale', 'Street scale', 0.25, 4, 0.01, 'The size of the city fabric\'s pattern. Higher: finer'),
    R('civDark', 'Darken built land', 0, 0.9, 0.01, 'Darker city fabric by day (an ecumenopolis is dark)'),
    R('civFarmVivid', 'Field colours', 0, 3, 0.01, 'How much the fields\' colours vary'),
  ]],
  ['Surface', [
    GR('gradient', 'Rock (by elevation)'), GR('basinGradient', 'Dry basins (by depth)'),
    R('soilRock', 'Soil from rock colour', 0, 1, 0.01, '0: bare ground in TerraMesh\'s colours (Earth\'s deserts and tundra); 1: in the rock gradient\'s (Mars, moons)'),
    R('soilHue', 'Soil hue (°)', -180, 180, 1, 'Turns the bare ground\'s colour (Mars: red)'), R('soilSat', 'Soil saturation', 0, 3, 0.01),
    R('soilBright', 'Soil brightness', -0.5, 0.5, 0.01), R('landRough', 'Land roughness', 0, 1, 0.01), R('basinRough', 'Basin roughness', 0, 1, 0.01),
  ]],
];
const VIEW_OPTS = [['result', 'Result'], ['elevation', 'Elevation'], ['continents', 'Continents'], ['plates', 'Plates'], ['temperature', 'Temperature'], ['humidity', 'Humidity'], ['cover', 'Land cover'], ['civ', 'Civilisation'], ['rivers', 'Rivers'], ['rainfall', 'Rainfall']];
// settings that show or hide others: the tab is drawn again when they change
const STRUCT = new Set(['plateaus', 'craters', 'civRoads', 'civRings']);

// ---------- state ----------
let st = null;   // {mode, id, before (edit: settings), tab, added (edit: a layer the opening added, which Cancel takes away)}
const planet = () => st && API().doc && API().doc.planets && API().doc.planets[st.id];
const hasCiv = () => !!st && API().doc.layers.some(l => l.type === 'planetCiv' && l.params && l.params.planet === st.id);
const firstIndex = () => { const d = API().doc; return Math.max(0, d.layers.findIndex(l => l.params && l.params.planet === st.id)); };
function changed(key, structural) {
  API().requestCompose(firstIndex());
  if (structural) renderBody();
  scheduleStats();
}
function set(key, v, structural) {
  const P = planet(); if (!P) return;
  API().beforeChange('planet.' + st.id + '.' + key);
  P[key] = v;
  changed(key, structural);
}

// ---------- opening and closing ----------
function open(mode, id, opt = {}) {
  const A = API();
  if (!A) return;
  close(false);
  let docBefore = null;
  if (mode === 'new') {
    docBefore = clone({layers: A.doc.layers, planets: A.doc.planets || {}, template: A.doc.template, base: A.doc.base});
    const seed = A.rseed(), d = A.planetDoc('Earth-like', seed);
    A.setDocKeep(d);   // one undo step: Cancel goes back to the document before
    id = Object.keys(d.planets)[0];
    A.setName();
  } else if (!A.doc.planets || !A.doc.planets[id]) return;
  st = {mode, id, before: clone(A.doc.planets[id]), docBefore, tab: opt.tab || 'Body', added: opt.added || null};
  build();
  scheduleStats();
}
function close(apply) {
  if (!st) return;
  const A = API();
  if (apply === 'cancel') {
    if (st.mode === 'new') A.setDocKeep(st.docBefore);
    else {
      A.beforeChange(''); A.doc.planets[st.id] = st.before;
      if (st.added) A.doc.layers = A.doc.layers.filter(l => l.id !== st.added);
      A.requestCompose(0); A.renderAll();
    }
  } else if (st.mode === 'new' || apply) A.renderAll();
  const P = planet(); if (P && P.view !== 'result' && apply !== 'cancel') { P.view = 'result'; A.requestCompose(firstIndex()); }
  st = null;
  const el = $('planetMenu'); if (el) el.remove();
}

// ---------- the panel ----------
function build() {
  const el = document.createElement('div'); el.id = 'planetMenu';
  el.innerHTML = `
    <div class="pmHead"><h2>🌍 ${st.mode === 'new' ? 'New planet' : 'Planet'}</h2><span class="stat" id="pmPreset"></span><div class="sp"></div><button class="mini" id="pmX" title="Close (keeps the settings)">✕</button></div>
    <div class="pmTop">
      <div class="row" style="grid-template-columns:64px 1fr auto"><label>Preset</label><select id="pmPresetSel">${M.PRESET_NAMES.map(n => `<option>${esc(n)}</option>`).join('')}</select><button id="pmApply" title="Every setting from the preset (keeps the seed)">Apply</button></div>
      <div class="row" style="grid-template-columns:64px 1fr auto auto"><label>Seed</label><input type="number" id="pmSeed"><button id="pmSeedNew" title="A new seed: new continents, same settings">🎲</button>
        <button id="pmRandom" class="primary" title="A new seed and a shuffle of the shape settings (land, plates, mountains, tilt, moisture, clouds)">Randomize</button></div>
      <div class="pmMap"><img id="pmMapImg" alt=""><select id="pmView" title="What the planet shows while you work">${VIEW_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
      <div class="pmStats" id="pmStats">…</div>
    </div>
    <div class="pmTabs" id="pmTabs">${TABS.map(([t]) => `<button data-tab="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <div class="pmBody" id="pmBody"></div>
    <div class="pmFoot"><div class="hint" style="margin:0">${st.mode === 'new' ? 'The planet replaces the document\'s layers (Cancel brings them back).' : 'Changes show as you make them; Ctrl+Z undoes each.'}</div><div class="sp"></div>
      <button id="pmCancel">Cancel</button><button class="primary" id="pmOk">${st.mode === 'new' ? 'Create planet' : 'Done'}</button></div>`;
  document.body.appendChild(el);
  const P = planet();
  $('pmPresetSel').value = M.PRESETS[P.preset] ? P.preset : 'Earth-like';
  $('pmApply').onclick = () => {
    const A = API(), cur = planet(), n = $('pmPresetSel').value;
    A.beforeChange(''); A.doc.planets[st.id] = Object.assign(M.fromPreset(n, cur.seed), {view: cur.view});
    if (st.mode === 'new') { A.doc.template = 'Planet: ' + n; A.setName(); }
    changed('', true); refreshTop();
  };
  $('pmSeed').onchange = () => { set('seed', Math.floor(+$('pmSeed').value) || 0); };
  $('pmSeedNew').onclick = () => { set('seed', API().rseed()); refreshTop(); };
  $('pmRandom').onclick = () => {
    const A = API(), cur = planet();
    A.beforeChange(''); A.doc.planets[st.id] = M.randomize(cur);
    changed('', true); refreshTop();
  };
  $('pmView').onchange = () => set('view', $('pmView').value);
  $('pmTabs').querySelectorAll('button').forEach(b => b.onclick = () => { st.tab = b.dataset.tab; renderBody(); });
  $('pmX').onclick = () => close(true);
  $('pmCancel').onclick = () => close('cancel');
  $('pmOk').onclick = () => close(true);
  refreshTop(); renderBody();
}
function refreshTop() {
  const P = planet(); if (!P) return;
  $('pmSeed').value = P.seed; $('pmView').value = P.view || 'result';
  $('pmPreset').textContent = P.preset || '';
}
function renderBody() {
  const host = $('pmBody'); if (!host || !st) return;
  const P = planet(), rows = API().rows;
  host.innerHTML = '';
  $('pmTabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === st.tab));
  const tab = TABS.find(t => t[0] === st.tab) || TABS[0];
  for (const s of tab[1]) {
    if (s.show && !s.show(P)) continue;
    if (s.t === 'h') host.appendChild(rows.h3(s.l));
    else if (s.t === 'n') host.appendChild(rows.hint(s.l));
    else if (s.t === 'btn') { const b = document.createElement('button'); b.className = 'primary'; b.style.margin = '6px 0'; b.textContent = s.l; b.onclick = () => s.fn(); host.appendChild(b); }
    else if (s.t === 's' && s.apply) host.appendChild(rows.selectRow(s.l, P[s.k], s.opts, v => { API().beforeChange(''); s.apply(planet(), v); changed(s.k, true); }));
    else if (s.t === 'r') host.appendChild(rows.rangeRow(s.l, P[s.k] ?? 0, s.a, s.b, s.s, v => set(s.k, v, STRUCT.has(s.k)), s.title));
    else if (s.t === 'b') { const r = rows.checkRow(s.l, P[s.k] !== false, v => set(s.k, v, true), s.title); host.appendChild(r); }
    else if (s.t === 's') host.appendChild(rows.selectRow(s.l, P[s.k], s.opts, v => set(s.k, v, true)));
    else if (s.t === 'c') host.appendChild(rows.colorRow(s.l, P[s.k], v => set(s.k, v)));
    else if (s.t === 'g') { host.appendChild(rows.h3(s.l)); host.appendChild(rows.gradientEditor(P[s.k] = P[s.k] || [{p: 0, c: '#000000'}, {p: 1, c: '#ffffff'}], st2 => set(s.k, st2))); }
  }
}

// ---------- the map and the numbers ----------
let statT = null;
function scheduleStats() { clearTimeout(statT); statT = setTimeout(showStats, 350); }
function showStats() {
  if (!st || !$('pmStats')) return;
  const comp = window.LAYERS.composer, doc = API().doc;
  if (!comp || !comp.planetFields || !comp.planetFields.get(st.id)) { scheduleStats(); return; }
  const s = window.PLANET_GPU.stats(comp, doc, st.id);
  if (!s) return;
  const pc = v => Math.round(v * 100) + '%', dc = v => (v >= 0 ? '' : '−') + Math.abs(v).toFixed(1) + ' °C';
  const cv = hasCiv() && window.CIV ? window.CIV.stats(comp, st.id) : null, p1 = v => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%';
  $('pmStats').innerHTML = `<b>${pc(s.land)}</b> land · <b>${pc(s.ice)}</b> ice · mean <b>${dc(s.meanT)}</b> (land ${dc(s.landT)}) · land humidity <b>${pc(s.landRH)}</b> · land rain <b>${Math.round(s.landRain || 0)} mm</b> · mountains <b>${pc(s.mountains || 0)}</b> of land · ${s.cells} cell${s.cells > 1 ? 's' : ''} per hemisphere` +
    (cv ? ` · built <b>${p1(cv.built)}</b> and farmed <b>${p1(cv.farm)}</b> of land · <b>${cv.cities}</b> cities, ${cv.roads} roads${cv.rings ? `, ${cv.rings} rings` : ''}` : '');
  $('pmStats').title = `Global mean from the radiative balance and greenhouse: ${dc(s.tg)}. Areas are of the sphere.`;
}
// the composite's thumbnail, whenever it settles
const prevAnalysed = window.planetAnalysed;
window.planetAnalysed = info => {
  if (prevAnalysed) prevAnalysed(info);
  if (st && $('pmMapImg')) { $('pmMapImg').src = info.thumbs.base; scheduleStats(); }
};
document.addEventListener('keydown', e => { if (st && e.key === 'Escape' && !e.target.matches('input,select,textarea')) { close(true); e.preventDefault(); } }, true);

function showTab(t) { if (!st) return; st.tab = t; renderBody(); }
window.PLANET_MENU = {open, close, showTab, get state() { return st; }, TABS};
})();

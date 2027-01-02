// The Hyperborea tab: the project, its generated planets and planet types (left), and exporting the current
// planet with its material, planet type and theme weights (right).
(function () {
'use strict';
const $ = id => document.getElementById(id);
const api = (p, b) => window.native.api(p, b).then(r => { if (r && r.__error) { const e = new Error(r.__error); e.code = r.__code; throw e; } return r; });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const base = p => String(p || '').split('/').pop();
const LS = {get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }};

let INFO = null;          // /api/hb/info
let openType = '';        // the type expanded in the left list
const thumbs = new Map(); // folder -> data URL

// ---------- material options ----------
const MAT_DEFAULTS = {haze: true, atmosphere: 0.6, atmoAuto: true, atmoColor: [0.45, 0.65, 1.0], atmoHeight: 0.5, glow: 1, clouds: true, cloudOpacity: 0.9, cloudSpeed: 0.002, cloudColor: [0.88, 0.88, 0.88], cloudTint: true};
let MAT = Object.assign({}, MAT_DEFAULTS, JSON.parse(LS.get('hbMat') || '{}'));
const saveMat = () => { LS.set('hbMat', JSON.stringify(MAT)); window.dispatchEvent(new Event('hbmat')); }; // the preview recompiles
// The atmosphere's part of them belongs to the document (doc.atmosphere): saved with it, undone with it, and edited in the
// Atmosphere section under the layers. A new document starts with the settings in use.
const ATMO_KEYS = ['haze', 'atmosphere', 'atmoAuto', 'atmoColor', 'atmoHeight', 'clouds', 'cloudOpacity', 'cloudSpeed', 'cloudColor', 'cloudTint'];
const atmosphere = () => JSON.parse(JSON.stringify(Object.fromEntries(ATMO_KEYS.map(k => [k, MAT[k]]))));
function stampDoc() { const d = window.LAYERS && window.LAYERS.doc; if (d) d.atmosphere = atmosphere(); }
function setAtmo(o, key) {   // an edit: one undo step (a slider's drag is one)
  if (window.LAYERS && window.LAYERS.doc) window.LAYERS.planet.beforeChange(key ? 'atmo.' + key : '');
  Object.assign(MAT, o); stampDoc(); saveMat();
}
const lin2hex = c => '#' + c.map(v => Math.round(255 * Math.pow(Math.max(0, Math.min(1, v)), 1 / 2.2)).toString(16).padStart(2, '0')).join('');
const hex2lin = h => [1, 3, 5].map(i => Math.pow(parseInt(h.substr(i, 2), 16) / 255, 2.2));

function log(t, cls) {
  const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = t;
  $('hbLog').prepend(d);
  if (window.logLine && cls !== 'quiet') window.logLine(t, cls);
}

// ---------- layout ----------
const HAZE_ROWS = `    <div class="row"><label title="How thick the glowing haze round the planet is (0 = none). A planet from the Planet menu scales it by its Pressure: none on an airless one">Amount</label><input type="range" min="0" max="2" step="0.01" id="hbAtmo"><output id="hbAtmoV"></output></div>
    <div class="row" style="grid-template-columns:96px 1fr auto"><label>Colour</label><input type="color" id="hbAtmoCol"><label class="chk" style="margin:0" title="Take the colour from the planet's palette, as the preview does"><input type="checkbox" id="hbAtmoAuto">auto</label></div>
    <div class="row"><label title="How far the haze reaches above the ground">Height</label><input type="range" min="0.05" max="1" step="0.01" id="hbHaze"><output id="hbHazeV"></output></div>`;
const CLOUD_ROWS = `    <div class="row" style="grid-template-columns:96px 1fr auto"><label title="The clouds' colour in full light; the star's own colour tints it">Colour</label><input type="color" id="hbClCol"><button class="mini" id="hbClColReset" title="Back to white clouds">Reset</button></div>
    <div class="row"><label>Opacity</label><input type="range" min="0" max="1" step="0.01" id="hbClOp"><output id="hbClOpV"></output></div>
    <div class="row"><label title="Turns round the planet per second">Rotation</label><input type="range" min="-0.02" max="0.02" step="0.0005" id="hbClSp"><output id="hbClSpV"></output></div>`;
function build() {
  $('hbLeft').innerHTML = `
  <section>
    <h2>Project</h2>
    <div class="path" id="hbPath">…</div>
    <div class="stat" id="hbCounts" style="margin-top:4px"></div>
    <div class="btns" style="margin-top:8px"><button id="hbPick">Change…</button><button id="hbOpen">Open folder</button><button id="hbReload" title="Read the project again">Reload</button></div>
  </section>
  <section>
    <h2>Generated planets</h2>
    <div class="hblist" id="hbGen"></div>
    <div class="hint">Click one to open it in the layer editor (its .dplanet). Planets from the old generator open as image layers.</div>
  </section>
  <section>
    <h2>Planet types</h2>
    <div class="hblist" id="hbTypes"></div>
    <div class="hint">Click a type to change its material or how often it spawns in each theme.</div>
  </section>`;

  $('hbRight').innerHTML = `
  <section>
    <h2>Planet <span class="stat" id="hbTpl"></span></h2>
    <div class="btns full"><button class="primary" id="hbRnd" title="New seeds for every noise layer (Space)">🎲 New seeds</button><button id="hbRndAll" title="A random template (Shift+Space)">Random template</button></div>
    <div class="hint">The layers are edited on the Textures tab.</div>
  </section>
  <section>
    <h2>Export to Hyperborea</h2>
    <div class="row" style="grid-template-columns:70px 1fr"><label>Name</label><input type="text" id="hbName"></div>
    <div class="row" style="grid-template-columns:70px 1fr"><label>Size</label>
      <select id="hbRes"><option value="1024">1024 × 512</option><option value="2048" selected>2048 × 1024</option><option value="4096">4096 × 2048</option><option value="8192">8192 × 4096</option></select></div>
    <div class="hint path" id="hbWhere"></div>
  </section>
  <section>
    <h2>Material</h2>
    <div class="row" id="hbGlowRow"><label title="Emissive x EmissiveGlow (lava)">Emissive glow</label><input type="range" min="0" max="8" step="0.05" id="hbGlow"><output id="hbGlowV"></output></div>
    <div class="btns full"><button id="hbAtmoEdit" title="Haze and clouds: the Atmosphere section, under the layers on the Textures tab">☁ Edit the atmosphere…</button></div>
    <div class="hint">Two materials: the ground (basecolor, ORM, normal, emissive for lava), and <b>&lt;Name&gt;_Atmosphere</b>, the haze with the clouds in it, which the game draws on a slightly larger sphere. With no haze and no clouds there is only the ground.</div>
  </section>
  <section>
    <h2>Planet type</h2>
    <select id="hbMode">
      <option value="none">Leave planet types alone</option>
      <option value="assign">Give an existing type this material</option>
      <option value="create">Create a new planet type</option>
    </select>
    <div id="hbAssign" class="hidden" style="margin-top:8px">
      <select id="hbAssignType"></select>
      <div class="hint" id="hbAssignHint"></div>
    </div>
    <div id="hbCreate" class="hidden" style="margin-top:8px">
      <div class="row" style="grid-template-columns:70px 1fr"><label>Name</label><input type="text" id="hbTName" placeholder="e.g. Ocean World"></div>
      <div class="row" style="grid-template-columns:70px 1fr"><label>File</label><input type="text" id="hbTFile" placeholder="(from the name)_Type.hbdata"></div>
      <div class="row" style="grid-template-columns:70px 1fr"><label>Copy from</label><select id="hbTTpl"></select></div>
      <textarea id="hbTDesc" placeholder="Description shown in the game"></textarea>
      <div class="row" style="grid-template-columns:70px 1fr 1fr"><label>Scale</label><input type="number" id="hbTSMin" step="0.1" min="0.05" title="smallest"><input type="number" id="hbTSMax" step="0.1" min="0.05" title="largest"></div>
      <div class="row" style="grid-template-columns:70px 1fr"><label>Hazard</label><input type="number" id="hbTHaz" step="1"></div>
      <label class="chk"><input type="checkbox" id="hbTMoon"> Can be a moon</label>
      <div class="hint">Traits, resources, provinces and mesh come from the type it's copied from.</div>
    </div>
    <div id="hbSetWrap" class="hidden">
      <div class="row" style="grid-template-columns:70px 1fr" title="The terrain the type's provinces roll from: made on the Terrain tab"><label>Terrain set</label><select id="hbSet"></select></div>
    </div>
    <div id="hbThemesWrap" class="hidden" style="margin-top:8px">
      <h2 style="margin:6px 0">Spawns in themes (weight)</h2>
      <div class="themes" id="hbThemes"></div>
    </div>
  </section>
  <section>
    <div class="btns full"><button class="primary big" id="hbExport">Export to Hyperborea</button></div>
    <div class="hint">Data files it changes are copied to Saved/PlanetStudio/backups first. The Hyperborea editor keeps textures it has loaded: after re-exporting a name it already showed, restart the editor (or export under a new name).</div>
    <div id="hbLog" class="plog" style="max-height:220px"></div>
  </section>`;

  $('atmoSec').innerHTML = `
    <h2 id="atmoHead" style="cursor:pointer" title="Show or hide this section"><span><span id="atmoFold">▾</span> Atmosphere</span><span class="stat" id="atmoState"></span></h2>
    <div id="atmoBody">
    <label class="chk" title="The glowing air round the planet"><input type="checkbox" id="hbHazeOn"> <b>Haze</b></label>
    <div class="hbhz">
${HAZE_ROWS}
    <div class="hint" id="atmoAir"></div>
    </div>
    <label class="chk" id="hbCloudsRow" title="The Clouds map, turning round the planet inside the haze"><input type="checkbox" id="hbClouds"> <b>Clouds</b></label>
    <div class="hbcl">
${CLOUD_ROWS}
    <label class="chk" title="An image's (or a fill's, noise's or paint's) own colours, inside the cloud layer, tint the clouds; Colour above multiplies them. Off: only their brightness counts"><input type="checkbox" id="hbClTint"> Colours from the image</label>
    <div class="hint">Drawn by: <span id="atmoCloudLayers"></span></div>
    </div>
    <div class="btns full" id="atmoAddRow"><button id="atmoAdd" title="Add a noise layer that draws clouds only">+ Add clouds</button></div>
    <div class="btns full"><button id="atmoImage" title="Load a picture as the clouds: bright is cloud, black is clear sky, and its colours tint them. It goes inside the cloud layer">▣ Use an image…</button></div>
    <div class="surflbl" style="margin-top:10px">Test it (preview only)</div>
    <div class="btns" id="atmoViews">
      <button class="mini" data-view="day" title="The star behind the camera: the haze's colour and thickness">Day</button>
      <button class="mini" data-view="dusk" title="The star to the side: the haze reddens along the day/night line">Day/night line</button>
      <button class="mini" data-view="back" title="The star mostly behind the planet: a thin lit crescent, the haze glowing along its edge">Backlit</button>
    </div>
    <label class="chk" id="atmoFastRow" title="They turn once in 500 s at 0.002: too slow to see. Exports keep Cloud rotation as it is"><input type="checkbox" id="atmoFast"> Clouds 50× faster</label>
    </div>`;
  const fold = on => { $('atmoBody').classList.toggle('hidden', on); $('atmoFold').textContent = on ? '▸' : '▾'; LS.set('atmoFold', on ? '1' : '0'); };
  fold(LS.get('atmoFold') === '1');
  $('atmoHead').onclick = () => fold(!$('atmoBody').classList.contains('hidden'));
  $('hbAtmoEdit').onclick = () => { fold(false); window.setMode('tex'); $('atmoSec').scrollIntoView({block: 'nearest'}); };
  $('atmoViews').querySelectorAll('[data-view]').forEach(b => b.onclick = () => window.previewView(b.dataset.view));
  $('atmoFast').onchange = () => window.previewCloudRate($('atmoFast').checked ? 50 : 1);
  $('atmoAdd').onclick = () => { window.LAYERS.addClouds(); setMaterialOption('clouds', true, true); };
  $('atmoImage').onclick = async () => { if (await window.LAYERS.addCloudImage()) setMaterialOption('clouds', true, true); };
  $('hbHazeOn').onchange = () => { setAtmo({haze: $('hbHazeOn').checked}); syncMat(); };

  const slider = (id, key, fmt) => {
    const inp = $(id), out = $(id + 'V');
    const show = () => { out.textContent = fmt(+inp.value); };
    inp.value = MAT[key]; show();
    inp.oninput = () => { show(); if (ATMO_KEYS.includes(key)) setAtmo({[key]: +inp.value}, key); else { MAT[key] = +inp.value; saveMat(); } syncState(); };
  };
  slider('hbAtmo', 'atmosphere', v => v.toFixed(2));
  slider('hbHaze', 'atmoHeight', v => v.toFixed(2));
  slider('hbGlow', 'glow', v => v.toFixed(2));
  slider('hbClOp', 'cloudOpacity', v => v.toFixed(2));
  slider('hbClSp', 'cloudSpeed', v => v.toFixed(4));
  hexPicker($('hbAtmoCol'));
  $('hbAtmoAuto').onchange = () => { setAtmo({atmoAuto: $('hbAtmoAuto').checked}); syncControls(); };
  $('hbAtmoCol').oninput = () => { setAtmo({atmoColor: hex2lin($('hbAtmoCol').value), atmoAuto: false}, 'atmoColor'); $('hbAtmoAuto').checked = false; };
  hexPicker($('hbClCol'));
  $('hbClCol').oninput = () => setAtmo({cloudColor: hex2lin($('hbClCol').value)}, 'cloudColor');
  $('hbClTint').onchange = () => setAtmo({cloudTint: $('hbClTint').checked});
  $('hbClColReset').onclick = () => { setAtmo({cloudColor: MAT_DEFAULTS.cloudColor.slice()}); syncControls(); };
  $('hbClouds').onchange = () => { setAtmo({clouds: $('hbClouds').checked}); syncMat(); };
  syncControls();

  $('hbName').oninput = () => { $('name').value = $('hbName').value; whereHint(); };
  $('name').addEventListener('input', () => { $('hbName').value = $('name').value; whereHint(); });
  $('hbRes').value = LS.get('hbRes') || '2048';
  $('hbRes').onchange = () => LS.set('hbRes', $('hbRes').value);
  $('hbMode').value = LS.get('hbMode') || 'none';
  $('hbMode').onchange = () => { LS.set('hbMode', $('hbMode').value); syncType(); };
  $('hbAssignType').onchange = () => { LS.set('hbAssignType', $('hbAssignType').value); syncType(); };
  $('hbSet').onchange = () => window.TERRAIN.setPlanetSet($('hbSet').value);
  for (const e of ['terrains', 'terrainset']) window.addEventListener(e, syncSet);
  $('hbTTpl').onchange = () => fillFromTemplate();
  $('hbTName').oninput = () => { $('hbTFile').placeholder = ($('hbTName').value.replace(/[^A-Za-z0-9_\- ]+/g, '').trim().replace(/ /g, '_') || '(from the name)') + '_Type.hbdata'; };

  $('hbRnd').onclick = () => $('rnd').click();
  $('hbRndAll').onclick = () => $('rndAll').click();
  $('hbPick').onclick = pickProject;
  $('hbOpen').onclick = () => api('/api/hb/open', {});
  $('hbReload').onclick = () => refresh();
  $('hbExport').onclick = () => exportCurrent();
  $('hbQuick').onclick = () => exportCurrent();
}

function syncMat() {
  const mi = window.getMapsInfo ? window.getMapsInfo() : {hasEmissive: false, hasClouds: false};
  $('hbGlowRow').classList.toggle('hidden', !mi.hasEmissive);
  $('hbCloudsRow').classList.toggle('hidden', !mi.hasClouds);
  document.querySelectorAll('.hbcl').forEach(r => r.classList.toggle('hidden', !mi.hasClouds || !MAT.clouds));
  document.querySelectorAll('.hbhz').forEach(r => r.classList.toggle('hidden', !MAT.haze));
  $('atmoAddRow').classList.toggle('hidden', mi.hasClouds);
  $('atmoFastRow').classList.toggle('hidden', !mi.hasClouds || !MAT.clouds);
  const d = window.LAYERS.doc, from = d ? d.layers.filter(l => l.visible && l.channels && l.channels.clouds && !['paint', 'adjust', 'filter'].includes(l.type)) : [];
  $('atmoCloudLayers').innerHTML = from.map(l => `<button class="mini" data-l="${esc(l.id)}" title="Select this layer: its settings shape the clouds">${esc(l.name)}</button>`).join(' ') || 'paint';
  $('atmoCloudLayers').querySelectorAll('[data-l]').forEach(b => b.onclick = () => { window.LAYERS.selectLayer(b.dataset.l); $('props').scrollIntoView({block: 'start'}); });
  syncState();
  if (MAT.atmoAuto && window.getAtmoColor) $('hbAtmoCol').value = lin2hex(window.getAtmoColor());
}
// what the planet's atmosphere is now, in the section's heading, and the air its haze gets
function syncState() {
  if (!$('atmoState')) return;
  const mi = window.getMapsInfo ? window.getMapsInfo() : {}, air = airOf(), haze = MAT.haze && MAT.atmosphere * air > 0, cl = mi.hasClouds && MAT.clouds;
  $('atmoState').textContent = haze && cl ? 'haze + clouds' : haze ? 'haze' : cl ? 'clouds' : 'none';
  $('atmoAir').textContent = air === 0 ? 'This planet has no air (Pressure 0 in the Planet menu), so it has no haze.' : air !== 1 ? `The planet's Pressure (Planet menu) scales the haze: × ${air.toFixed(2)}.` : '';
}
// the controls from MAT, without counting as an edit
function syncControls() {
  if (!$('hbAtmo')) return;
  for (const [id, k, n] of [['hbAtmo', 'atmosphere', 2], ['hbHaze', 'atmoHeight', 2], ['hbGlow', 'glow', 2], ['hbClOp', 'cloudOpacity', 2], ['hbClSp', 'cloudSpeed', 4]]) { $(id).value = MAT[k]; $(id + 'V').textContent = (+MAT[k]).toFixed(n); }
  $('hbHazeOn').checked = MAT.haze; $('hbAtmoAuto').checked = MAT.atmoAuto; $('hbAtmoCol').value = lin2hex(MAT.atmoColor); $('hbClouds').checked = MAT.clouds; $('hbClCol').value = lin2hex(MAT.cloudColor); $('hbClTint').checked = MAT.cloudTint;
  syncMat();
}
// a document's atmosphere (opened, or an undo step's); a document without one takes the settings in use
function useAtmosphere(a) {
  if (a) { const all = Object.assign({}, MAT_DEFAULTS, a); Object.assign(MAT, JSON.parse(JSON.stringify(Object.fromEntries(ATMO_KEYS.map(k => [k, all[k]]))))); saveMat(); }
  stampDoc(); syncControls();
}
// keep: part of the edit before it, not an undo step of its own
function setMaterialOption(k, v, keep) {
  if (ATMO_KEYS.includes(k) && !keep) setAtmo({[k]: v}); else { MAT[k] = v; stampDoc(); saveMat(); }
  syncControls();
}
// How much air the planet has for its haze: from the Planet menu's Pressure (Earth 1, Mars about a sixth, none on an
// airless one); 1 for a document made without the Planet generator.
function airOf() {
  const d = window.LAYERS && window.LAYERS.doc, l = d && d.planets && d.layers.find(x => x.params && x.params.planet && d.planets[x.params.planet]);
  return l ? +Math.min(1.6, Math.pow(Math.max(0, d.planets[l.params.planet].pressure ?? 1), 0.35)).toFixed(3) : 1;
}
function materialOptions() {
  const o = Object.assign({}, MAT, {air: airOf()});
  if (o.atmoAuto && window.getAtmoColor) o.atmoColor = window.getAtmoColor();
  return o;
}

function whereHint() {
  const n = safe($('hbName').value) || '…';
  $('hbWhere').innerHTML = INFO && INFO.ok
    ? `→ <b>${esc(INFO.dirs.textures)}/${esc(n)}/</b><br>→ <b>${esc(INFO.dirs.materials)}/${esc(n)}.hbmat</b>` +
      (INFO.generated.some(g => g.name === n) ? '<br><span class="warn">Exists: exporting replaces it.</span>' : '')
    : 'No project.';
}
const safe = n => String(n || '').replace(/[^A-Za-z0-9_\- ]+/g, '').trim().replace(/ /g, '_');

// ---------- project ----------
async function refresh(quiet) {
  try { INFO = await api('/api/hb/info', {}); }
  catch (e) { INFO = null; if (!quiet) log('✖ ' + e.message, 'err'); }
  if (!quiet && window.TERRAIN) window.TERRAIN.refresh(); // (the project may be another one)
  if (window.reloadLevels) window.reloadLevels(); // the preview's lighting comes from the project's levels
  render();
}
async function pickProject() {
  const p = await window.native.pickFolder({title: 'Hyperborea project folder (the one with the .hbproject)', defaultPath: INFO && INFO.project || undefined});
  if (!p) return;
  try { INFO = await api('/api/hb/setProject', {path: p}); log('Project: ' + INFO.project, 'ok'); await refresh(); }
  catch (e) { log('✖ ' + e.message, 'err'); }
}

function render() {
  const ok = INFO && INFO.ok;
  $('hbPath').textContent = ok ? INFO.project + (INFO.projectFile ? '  (' + INFO.projectFile + ')' : '') : 'No Hyperborea project found. Click Change… and pick the project folder.';
  $('hbCounts').textContent = ok ? `${INFO.types.length} types · ${INFO.themes.length} themes · ${INFO.generated.length} generated` : '';
  $('hbState').textContent = ok ? '● ' + (INFO.projectFile || 'project') : '● no project';
  $('hbState').style.color = ok ? 'var(--ok)' : 'var(--err)';
  $('hbQuickPath').textContent = ok ? INFO.project : 'Pick the project on the Hyperborea tab.';
  $('hbQuick').disabled = $('hbExport').disabled = !ok;
  if (!ok) { $('hbGen').innerHTML = ''; $('hbTypes').innerHTML = ''; whereHint(); return; }

  // generated planets
  $('hbGen').innerHTML = INFO.generated.map(g => `
    <div class="hbgen" data-folder="${esc(g.folder)}" title="${esc(g.folder)}">
      ${thumbs.get(g.folder) ? `<img src="${thumbs.get(g.folder)}">` : '<div class="ph"></div>'}
      <div><div class="nm">${esc(g.name)}${g.doc ? '' : ' <span class="badge" title="Made by the old generator: opens as image layers">old</span>'}</div>
      <div class="sub">${g.usedBy.length ? 'used by ' + g.usedBy.map(t => esc(base(t).replace(/\.hbdata$/, ''))).join(', ') : (g.material ? 'material, no type' : 'textures only')}</div></div>
    </div>`).join('') || '<div class="hint">None yet.</div>';
  $('hbGen').querySelectorAll('.hbgen').forEach(el => el.onclick = () => loadGenerated(el.dataset.folder));
  loadThumbs();

  // types
  const typeOpts = INFO.types.map(t => `<option value="${esc(t.rel)}">${esc(t.name)}${t.generated ? ' ★' : ''}</option>`).join('');
  const keepA = LS.get('hbAssignType') || $('hbAssignType').value, keepT = $('hbTTpl').value;
  $('hbAssignType').innerHTML = typeOpts; $('hbTTpl').innerHTML = typeOpts;
  if (INFO.types.some(t => t.rel === keepA)) $('hbAssignType').value = keepA;
  const tpl = INFO.types.some(t => t.rel === keepT) ? keepT : (INFO.types.find(t => /Terrain_Type/.test(t.rel)) || INFO.types[0] || {}).rel;
  if (tpl) { $('hbTTpl').value = tpl; if (!keepT) fillFromTemplate(); }
  renderTypes();
  syncType();
  syncMat();
  whereHint();
}

async function loadThumbs() {
  for (const g of INFO.generated) {
    if (thumbs.has(g.folder)) continue;
    thumbs.set(g.folder, '');
    try {
      const r = await api('/api/hb/thumb', {folder: g.folder});
      if (r.data) { thumbs.set(g.folder, r.data); const el = document.querySelector(`.hbgen[data-folder="${CSS.escape(g.folder)}"] .ph`); if (el) el.outerHTML = `<img src="${r.data}">`; }
    } catch (e) { /* no thumbnail */ }
  }
}

async function loadGenerated(folder) {
  const g = INFO.generated.find(x => x.folder === folder);
  if (!g) return;
  document.querySelectorAll('.hbgen').forEach(el => el.classList.toggle('on', el.dataset.folder === folder));
  try {
    if (g.doc) {
      const d = await window.LAYERS.openFolder(folder);
      const h = d.export && d.export.hyperborea;
      if (h && h.size) $('hbRes').value = String(h.size);
    } else await window.LAYERS.openLegacy(null, folder);
    $('name').value = g.name; $('hbName').value = g.name;
    whereHint();
    log('Opened ' + g.name, 'quiet');
  } catch (e) { log('✖ ' + e.message, 'err'); }
}

function setMaterialOptions(m) {
  if (!m) return;
  MAT = Object.assign({}, MAT_DEFAULTS, m);
  stampDoc(); saveMat();
  syncControls();
}

// themes a type is in: theme rel -> summed weight
function weightsOf(typeRel) {
  const w = {};
  for (const th of INFO.themes) { const s = th.planets.filter(p => p.type === typeRel).reduce((a, p) => a + p.weight, 0); if (s > 0) w[th.rel] = s; }
  return w;
}
function themesHTML(prefix, weights) {
  return INFO.themes.map(th => {
    const on = weights[th.rel] > 0;
    return `<div class="th"><input type="checkbox" data-th="${esc(th.rel)}" id="${prefix}${esc(th.name)}" ${on ? 'checked' : ''}>
      <label for="${prefix}${esc(th.name)}" title="${esc(th.rel)}">${esc(th.name)}</label>
      <input type="number" step="0.1" min="0" value="${on ? +weights[th.rel].toFixed(3) : 1}" data-w="${esc(th.rel)}"></div>`;
  }).join('') || '<div class="hint">No themes in the project.</div>';
}
// changes between what the checkboxes say and `before`
function themeChanges(host, before) {
  const out = [];
  host.querySelectorAll('[data-th]').forEach(cb => {
    const rel = cb.dataset.th, w = +host.querySelector(`[data-w="${CSS.escape(rel)}"]`).value || 0;
    const want = cb.checked && w > 0 ? w : null, had = before[rel] > 0 ? before[rel] : null;
    if (want !== had && !(want && had && Math.abs(want - had) < 1e-6)) out.push({theme: rel, weight: want});
  });
  return out;
}

// the planet's own terrain set, as on the Terrain tab
function syncSet() {
  const mode = $('hbMode').value;
  $('hbSetWrap').classList.toggle('hidden', mode === 'none');
  $('hbSet').innerHTML = window.TERRAIN.setOptions(window.TERRAIN.planetSet(), mode === 'create' ? 'As the type it\'s copied from' : 'Leave the type\'s own');
  $('hbSet').value = window.TERRAIN.planetSet();
}
function syncType() {
  syncSet();
  if (!INFO || !INFO.ok) return;
  const mode = $('hbMode').value;
  $('hbAssign').classList.toggle('hidden', mode !== 'assign');
  $('hbCreate').classList.toggle('hidden', mode !== 'create');
  $('hbThemesWrap').classList.toggle('hidden', mode === 'none');
  if (mode === 'assign') {
    const t = INFO.types.find(x => x.rel === $('hbAssignType').value);
    $('hbAssignHint').innerHTML = t ? `Now: ${esc(t.material || '(none)')}` : '';
    $('hbThemes').innerHTML = themesHTML('hbA_', t ? weightsOf(t.rel) : {});
  } else if (mode === 'create') {
    if (!$('hbThemes').dataset.create) $('hbThemes').innerHTML = themesHTML('hbC_', {});
  }
  $('hbThemes').dataset.create = mode === 'create' ? '1' : '';
}
function fillFromTemplate() {
  const t = INFO && INFO.types.find(x => x.rel === $('hbTTpl').value);
  if (!t) return;
  $('hbTSMin').value = t.scaleMin; $('hbTSMax').value = t.scaleMax; $('hbTHaz').value = t.hazard; $('hbTMoon').checked = t.canBeMoon;
  if (!$('hbTDesc').value) $('hbTDesc').placeholder = t.describe || 'Description shown in the game';
}

// ---------- the type manager (left) ----------
function renderTypes() {
  const mats = INFO.materials;
  $('hbTypes').innerHTML = INFO.types.map(t => `
    <div class="trow ${openType === t.rel ? 'on' : ''}" data-rel="${esc(t.rel)}">
      <div>${esc(t.name)}${t.generated ? ' <span class="badge">made here</span>' : ''}${t.error ? ' <span class="badge warn">unreadable</span>' : ''}</div>
      <div class="sub" title="${esc(t.material)}">${esc(base(t.material) || '(no material)')} · ${Object.keys(weightsOf(t.rel)).length} theme(s)</div>
    </div>
    ${openType === t.rel ? `<div class="tedit">
      <div class="row" style="grid-template-columns:60px 1fr"><label>Material</label><select data-mat>
        ${mats.map(m => `<option value="${esc(m.rel)}" ${m.rel === t.material ? 'selected' : ''}>${m.generated ? '★ ' : ''}${esc(m.rel.replace('ue/Material/Planet_Material/', ''))}</option>`).join('')}
        ${mats.some(m => m.rel === t.material) ? '' : `<option value="${esc(t.material)}" selected>${esc(t.material || '(none)')}</option>`}
      </select></div>
      <div class="themes" data-themes>${themesHTML('hbT_', weightsOf(t.rel))}</div>
      <div class="btns" style="margin-top:6px"><button class="primary" data-save>Save</button><button data-file>Show file</button></div>
    </div>` : ''}`).join('');
  $('hbTypes').querySelectorAll('.trow').forEach(el => el.onclick = () => { openType = openType === el.dataset.rel ? '' : el.dataset.rel; renderTypes(); });
  const ed = $('hbTypes').querySelector('.tedit');
  if (ed) {
    const t = INFO.types.find(x => x.rel === openType);
    ed.querySelector('[data-file]').onclick = () => api('/api/hb/open', {rel: t.rel.replace(/\/[^/]+$/, '')});
    ed.querySelector('[data-save]').onclick = async () => {
      try {
        const mat = ed.querySelector('[data-mat]').value;
        const parts = [];
        if (mat && mat !== t.material) { await api('/api/hb/setTypeMaterial', {type: t.rel, material: mat}); parts.push('material ' + base(mat)); }
        const ch = themeChanges(ed.querySelector('[data-themes]'), weightsOf(t.rel));
        if (ch.length) { await api('/api/hb/setThemes', {type: t.rel, themes: ch}); parts.push(ch.length + ' theme(s)'); }
        log(parts.length ? `✔ ${t.name}: ${parts.join(', ')}` : `${t.name}: nothing changed`, parts.length ? 'ok' : '');
        await refresh(true);
      } catch (e) { log('✖ ' + e.message, 'err'); }
    };
  }
}

// ---------- export ----------
function typeRequest(batch) {
  const mode = batch ? 'none' : $('hbMode').value;
  if (mode === 'assign') {
    const rel = $('hbAssignType').value;
    return {mode, type: rel, terrainSet: window.TERRAIN.planetSet(), themes: themeChanges($('hbThemes'), weightsOf(rel))};
  }
  if (mode === 'create') {
    return {mode, terrainSet: window.TERRAIN.planetSet(), name: $('hbTName').value.trim(), file: $('hbTFile').value.trim(), template: $('hbTTpl').value,
      describe: $('hbTDesc').value.trim() || null, scaleMin: $('hbTSMin').value, scaleMax: $('hbTSMax').value,
      hazard: $('hbTHaz').value, canBeMoon: $('hbTMoon').checked, themes: themeChanges($('hbThemes'), {})};
  }
  return {mode: 'none'};
}

// returns the result, or null if cancelled / failed
async function exportPlanet(name, opt = {}) {
  if (!INFO || !INFO.ok) { log('✖ No Hyperborea project: pick one on the Hyperborea tab.', 'err'); return null; }
  const type = typeRequest(opt.batch);
  if (type.mode === 'create' && !type.name) { log('✖ The new planet type needs a name.', 'err'); return null; }
  const W = +$('hbRes').value;
  await window.stageMaps(W);   // the layers at export size, DirectX normals
  const req = {staged: true, doc: window.LAYERS.payload(), biome: window.LAYERS.template(), name, width: W, material: materialOptions(), type, overwrite: !!opt.batch};
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await api('/api/hb/export', req);
      const bits = [`textures ${Object.keys(r.textures).length}`];
      if (r.material) bits.push(base(r.material));
      if (r.atmosphere) bits.push(base(r.atmosphere));
      if (r.type) bits.push((type.mode === 'create' ? 'new type ' : 'type ') + base(r.type.rel));
      if (r.terrainSet) bits.push('terrain set ' + window.TERRAIN.setName(r.terrainSet));
      if (r.themes && r.themes.length) bits.push(r.themes.length + ' theme(s)');
      log(`✔ ${r.name}: ${bits.join(' · ')}  (${(r.ms / 1000).toFixed(1)} s)` + (r.replaced ? '\n  replaced an earlier export: restart the Hyperborea editor to see the new textures' : ''), 'ok');
      return r;
    } catch (e) {
      if (e.code === 'EXISTS') {
        const what = /Planet_Types/.test(e.message) ? 'planet type' : 'generated planet';
        const b = await window.native.confirm({type: 'warning', message: `${e.message.replace(/ already exists$/, '')} already exists.`, detail: `Replace the ${what}?` + (what === 'planet type' ? ' (A copy goes to Saved/PlanetRandomizer/backups.)' : ''), buttons: ['Replace', 'Cancel']});
        if (b !== 0) { log('Cancelled.', ''); return null; }
        if (what === 'planet type') { req.type = Object.assign({}, req.type, {overwrite: true}); req.overwrite = true; }
        else req.overwrite = true;
        continue;
      }
      log('✖ ' + e.message, 'err');
      return null;
    }
  }
  return null;
}

async function exportCurrent() {
  const btns = [$('hbExport'), $('hbQuick')];
  btns.forEach(b => { b.disabled = true; b.dataset.t = b.textContent; b.textContent = 'Exporting…'; });
  try {
    const r = await exportPlanet($('name').value);
    if (r) { await refresh(true); window.TERRAIN.refresh(); if (r.type && $('hbMode').value === 'create') { $('hbMode').value = 'assign'; LS.set('hbMode', 'assign'); $('hbAssignType').value = r.type.rel; LS.set('hbAssignType', r.type.rel); syncType(); } }
  } finally { btns.forEach(b => { b.disabled = !(INFO && INFO.ok); b.textContent = b.dataset.t; }); }
}

// a file from the command line or a second launch: a .dplanet, or an old generator's _params.json
function openParamsText(text, p) { window.LAYERS.openPath(p); }

window.HB = {
  init() { build(); $('hbName').value = $('name').value; refresh(); },
  shown() { $('hbName').value = $('name').value; syncMat(); whereHint(); },
  planetChanged() { if ($('hbGlowRow')) { syncMat(); $('hbTpl').textContent = window.getBiome() || 'custom'; if (document.activeElement !== $('hbName')) { $('hbName').value = $('name').value; whereHint(); } } },
  exportPlanet, setMaterialOptions, materialOptions, airOf,
  setMaterialOption, useAtmosphere, openParamsText, refresh,
  _debug: {get info() { return INFO; }, typeRequest, materialOptions},
};
})();

// The Terrain tab: the project's terrain types (what a province can be) and terrain sets (which of them a planet has, by
// weight), and which set each planet type rolls its provinces from. The files are written by terrain.js.
// The planet being made can have a set of its own (doc.terrainSet, a set's path): the Provinces tab gives its provinces
// terrain from it, and Export to Hyperborea gives it to the planet type.
(function () {
'use strict';
const $ = id => document.getElementById(id);
const api = (p, b) => window.native.api(p, b || {}).then(r => { if (r && r.__error) { const e = new Error(r.__error); e.code = r.__code; throw e; } return r; });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const clone = o => JSON.parse(JSON.stringify(o)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const WORDS = {DeepOcean: 'Deep ocean', Snow: 'Snow and ice', Marsh: 'Wetland', Desert: 'Bare ground', Plains: 'Grassland', Forests: 'Forest', Mountain: 'Mountains', Lava: 'Lava seas', Anywhere: 'Anywhere on land'};
const WET = ['Lake', 'Ocean', 'DeepOcean', 'Lava'];

// The weights of the design note "Tile Terrain Types", section 3, by planet class.
const CLASSES = {
  Terran: {Plains: 8, Ocean: 8, Forests: 7, Hills: 6, Mountain: 4, DeepOcean: 4, Lake: 2, Marsh: 2, Desert: 1},
  Jungle: {Jungle: 16, Marsh: 6, Forests: 5, Ocean: 5, Hills: 4, Lake: 3, DeepOcean: 2, Mountain: 1},
  Arid: {Desert: 14, Hills: 9, Mountain: 8, Plains: 6, Ocean: 3, Lake: 1, Subterranean: 1},
  Tundra: {Plains: 12, Hills: 8, Mountain: 7, Forests: 5, Ocean: 4, Lake: 3, Marsh: 3},
  Archipelago: {Ocean: 16, DeepOcean: 10, Jungle: 6, Hills: 4, Marsh: 3, Plains: 3},
  Barren: {Desert: 16, Mountain: 10, Hills: 10, Subterranean: 6},
  Cryovolcanic: {Mountain: 14, Hills: 10, Plains: 10, Subterranean: 8},
  Desert: {Desert: 24, Hills: 8, Mountain: 6, Subterranean: 4},
  Frozen: {Plains: 14, Mountain: 10, Hills: 8, Subterranean: 6, Ocean: 4},
  'Rocky-Unstable': {Mountain: 14, Hills: 12, Desert: 8, Subterranean: 8},
  Volcanic: {Mountain: 16, Hills: 10, Desert: 8, Subterranean: 8},
  Water: {DeepOcean: 22, Ocean: 14, Hills: 3, Plains: 3},
  Glassed: {Plains: 18, Desert: 10, Subterranean: 8, Hills: 6},
  Gouged: {Subterranean: 14, Mountain: 10, Hills: 10, Desert: 8},
  Scorched: {Desert: 20, Mountain: 10, Hills: 6, Subterranean: 6},
  Shattered: {Mountain: 14, Hills: 10, Subterranean: 10, Desert: 8},
  'Virus Bombed': {Forests: 10, Plains: 10, Marsh: 6, Hills: 6, Ocean: 6, Jungle: 4},
};

let INFO = {ok: false, terrains: [], sets: [], types: [], goods: [], icons: [], grounds: [], groundColors: {}};
let sel = '';                 // the path of the type or set in the editor
const drafts = new Map();     // path -> its unsaved edit; kept while another is looked at
const moves = new Map();      // planet type -> the set picked for it, until Apply
const icons = new Map();      // path -> data URL

const terrainOf = rel => INFO.terrains.find(t => t.rel === rel), setOf = rel => INFO.sets.find(s => s.rel === rel);
const savedType = t => ({fields: t.fields, ground: t.ground, color: t.color});
const weightsOf = s => Object.fromEntries(s.entries.map(e => [e.terrain, e.weight]));
const cleanWeights = w => Object.fromEntries(Object.entries(w).filter(([, v]) => v > 0).sort(([a], [b]) => (a < b ? -1 : 1)));
const draftOf = rel => drafts.get(rel) || clone(terrainOf(rel) ? savedType(terrainOf(rel)) : weightsOf(setOf(rel)));
const isDirty = rel => { const d = drafts.get(rel); if (!d) return false; const t = terrainOf(rel), s = setOf(rel); return t ? !same(d, savedType(t)) : !!s && !same(cleanWeights(d), cleanWeights(weightsOf(s))); };

function log(t, cls) { const d = document.createElement('div'); d.className = cls || ''; d.textContent = t; $('tlog').prepend(d); }
const fail = e => log('✖ ' + e.message, 'err');

// ---------- the planet being made ----------
const planetSet = () => { const d = window.LAYERS && window.LAYERS.doc, r = d && d.terrainSet; return r && setOf(r) ? r : ''; };
function setPlanetSet(rel) {
  const d = window.LAYERS.doc; if ((d.terrainSet || '') === rel) return;
  window.LAYERS.planet.beforeChange('');
  if (rel) d.terrainSet = rel; else delete d.terrainSet;
  docChanged();
}
const setOptions = (cur, none) => (none == null ? '' : `<option value="">${esc(none)}</option>`) + INFO.sets.filter(s => !s.error).map(s => `<option value="${esc(s.rel)}" ${s.rel === cur ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
let shownSet = null;
function docChanged() {   // another document, an undo, or another set for this one
  const now = planetSet(); if (now === shownSet) return;
  shownSet = now; if ($('tplanet')) $('tplanet').value = now;
  if (sel) renderHead();
  window.dispatchEvent(new Event('terrainset'));
}

// ---------- layout ----------
function build() {
  $('terrLeft').innerHTML = `
  <section>
    <h2>Terrain sets <button class="mini" id="tnewSet">+ New set</button></h2>
    <div id="tnewSetBox" class="tedit hidden">
      <div class="row two"><label>Name</label><input type="text" id="tsName" placeholder="e.g. Ice World"></div>
      <div class="row two"><label>Start from</label><select id="tsFrom"></select></div>
      <div class="btns"><button class="primary" id="tsMake">Create</button><button id="tsCancel">Cancel</button></div>
    </div>
    <div id="tsets"></div>
    <div class="hint">A set is the mix of terrain a planet's provinces have.</div>
  </section>
  <section>
    <h2>Terrain types <button class="mini" id="tnewType">+ New type</button></h2>
    <div id="tnewTypeBox" class="tedit hidden">
      <div class="row two"><label>Name</label><input type="text" id="ttName" placeholder="e.g. Ice"></div>
      <div class="row two"><label>Copy from</label><select id="ttFrom"></select></div>
      <div class="btns"><button class="primary" id="ttMake">Create</button><button id="ttCancel">Cancel</button></div>
    </div>
    <div id="ttypes"></div>
  </section>`;
  $('terrRight').innerHTML = `
  <section>
    <h2>This planet</h2>
    <div class="row two"><label>Terrain set</label><select id="tplanet"></select></div>
    <div class="hint">The Provinces tab gives this planet's provinces terrain from the set, by the ground under them. Export to Hyperborea gives the set to the planet type it makes or changes. Saved with the planet.</div>
  </section>
  <section>
    <h2>Planet types in the game</h2>
    <div id="tassign"></div>
    <div class="btns full" style="margin-top:8px"><button class="primary" id="tapply" disabled>Apply</button></div>
    <div class="hint">Which set each planet type rolls its provinces' terrain from when the game generates a planet. Changes are written when you press Apply.</div>
  </section>
  <section><h2>Log</h2><div id="tlog" class="plog" style="max-height:220px"></div>
    <div class="hint">Files it changes are copied to Saved/PlanetStudio/backups first.</div></section>`;
  const box = (btn, el, name) => { $(btn).onclick = () => { $(el).classList.toggle('hidden'); if (!$(el).classList.contains('hidden')) $(name).focus(); }; };
  box('tnewSet', 'tnewSetBox', 'tsName'); box('tnewType', 'tnewTypeBox', 'ttName');
  $('tsCancel').onclick = () => $('tnewSetBox').classList.add('hidden'); $('ttCancel').onclick = () => $('tnewTypeBox').classList.add('hidden');
  $('tsMake').onclick = makeSet; $('ttMake').onclick = makeType;
  $('tsName').onkeydown = e => { if (e.key === 'Enter') makeSet(); }; $('ttName').onkeydown = e => { if (e.key === 'Enter') makeType(); };
  $('tplanet').onchange = e => setPlanetSet(e.target.value);
  $('tapply').onclick = applyMoves;
}

async function refresh() {
  try { INFO = await api('/api/terrain/info'); } catch (e) { INFO = Object.assign({}, INFO, {ok: false, terrains: [], sets: [], types: []}); fail(e); }
  for (const rel of [...drafts.keys()]) if (!terrainOf(rel) && !setOf(rel)) drafts.delete(rel);
  for (const [t, s] of [...moves]) if (!INFO.types.some(x => x.rel === t) || !setOf(s)) moves.delete(t);
  if (!terrainOf(sel) && !setOf(sel)) sel = (INFO.sets.find(s => !s.error) || INFO.terrains[0] || {}).rel || '';
  render();
  shownSet = planetSet();
  window.dispatchEvent(new Event('terrains'));
}
function render() {
  for (const id of ['tnewSet', 'tnewType']) $(id).disabled = !INFO.ok;
  const keep = id => $(id).value, f = keep('tsFrom'), c = keep('ttFrom');
  $('tsFrom').innerHTML = `<optgroup label="Design note weights">${Object.keys(CLASSES).map(k => `<option value="class:${esc(k)}">${esc(k)}</option>`).join('')}</optgroup><optgroup label="A copy of">${setOptions('')}</optgroup>`;
  $('ttFrom').innerHTML = INFO.terrains.filter(t => !t.error).map(t => `<option value="${esc(t.rel)}">${esc(t.name)}</option>`).join('');
  if (f) $('tsFrom').value = f; if (c) $('ttFrom').value = c; else { const p = INFO.terrains.find(t => t.id === 'Plains'); if (p) $('ttFrom').value = p.rel; }
  $('tplanet').innerHTML = setOptions(planetSet(), 'None (all terrain types)'); $('tplanet').value = planetSet();
  renderLists(); renderAssign(); renderMain();
}
function renderLists() {
  const users = rel => INFO.types.filter(t => t.set === rel).length;
  $('tsets').innerHTML = INFO.sets.map(s => `<div class="trow ${s.rel === sel ? 'on' : ''}" data-rel="${esc(s.rel)}"><div>${esc(s.name)}${isDirty(s.rel) ? ' <span class="badge warn">not saved</span>' : ''}${s.error ? ' <span class="badge warn">unreadable</span>' : ''}</div>
    <div class="tbar">${bar(draftOf(s.rel))}</div><div class="sub">${users(s.rel)} planet type(s)</div></div>`).join('') || `<div class="hint">${INFO.ok ? 'None yet.' : 'No Hyperborea project: pick one on the Hyperborea tab.'}</div>`;
  $('ttypes').innerHTML = INFO.terrains.map(t => `<div class="trow tt1 ${t.rel === sel ? 'on' : ''}" data-rel="${esc(t.rel)}"><span class="tsw" style="background:${esc((drafts.get(t.rel) || t).color)}"></span><span>${esc(t.name)}${isDirty(t.rel) ? ' <span class="badge warn">not saved</span>' : ''}${t.error ? ' <span class="badge warn">unreadable</span>' : ''}</span></div>`).join('');
  for (const id of ['tsets', 'ttypes']) $(id).querySelectorAll('.trow').forEach(el => el.onclick = () => { sel = el.dataset.rel; renderLists(); renderMain(); });
}
// a set's weights as shares: [{rel, t, w, share}], biggest first
function shares(w) {
  const on = Object.entries(w).filter(([, v]) => v > 0), sum = on.reduce((a, [, v]) => a + v, 0) || 1;
  return on.map(([rel, v]) => ({rel, t: terrainOf(rel), w: v, share: v / sum})).sort((a, b) => b.share - a.share);
}
const fileId = rel => rel.split('/').pop().replace(/^DA_Terrain_|\.hbdata$/g, '');
const bar = w => shares(w).map(s => `<i style="flex:${s.share};background:${esc(s.t ? s.t.color : '#d0564e')}" title="${esc(s.t ? s.t.name : fileId(s.rel))} ${(s.share * 100).toFixed(0)}%"></i>`).join('');

// ---------- planet types ----------
function renderAssign() {
  $('tassign').innerHTML = INFO.types.map(t => {
    const cur = moves.get(t.rel) || t.set, known = setOf(cur);
    return `<div class="row two" data-type="${esc(t.rel)}"><label title="${esc(t.rel)}" ${moves.has(t.rel) ? 'class="warn"' : ''}>${esc(t.name)}</label><select ${t.provinces > 0 ? '' : 'disabled title="No provinces"'}>${known ? '' : `<option value="" selected>${t.set ? 'missing: ' + esc(fileId(t.set)) : '(none)'}</option>`}${setOptions(cur)}</select></div>`;
  }).join('') || '<div class="hint">None.</div>';
  $('tassign').querySelectorAll('[data-type] select').forEach(s => s.onchange = () => {
    const rel = s.closest('[data-type]').dataset.type, t = INFO.types.find(x => x.rel === rel);
    if (!s.value || s.value === t.set) moves.delete(rel); else moves.set(rel, s.value);
    s.previousElementSibling.classList.toggle('warn', moves.has(rel)); syncApply();
  });
  syncApply();
}
function syncApply() { $('tapply').disabled = !moves.size; $('tapply').textContent = moves.size ? `Apply ${moves.size} change${moves.size > 1 ? 's' : ''}` : 'Apply'; }
async function applyMoves() {
  try {
    const r = await api('/api/terrain/assign', {changes: [...moves].map(([type, set]) => ({type, set}))});
    for (const d of r.done) log(`✔ ${d.type.split('/').pop().replace(/_Type\.hbdata$/, '')} uses ${setOf(d.set).name}` + (d.made ? `\n  new province profile ${d.profile.split('/').pop()}` : ''), 'ok');
    moves.clear();
  } catch (e) { fail(e); }
  await refresh();
}

// ---------- making new ones ----------
async function makeSet() {
  const name = $('tsName').value.trim(), from = $('tsFrom').value; if (!name) { $('tsName').focus(); return; }
  let entries;
  if (from.startsWith('class:')) {
    const w = CLASSES[from.slice(6)];
    entries = Object.entries(w).map(([id, weight]) => ({terrain: (INFO.terrains.find(t => fileId(t.rel) === id) || {}).rel, weight})).filter(e => e.terrain);
    if (entries.length < Object.keys(w).length) log(`${Object.keys(w).length - entries.length} terrain(s) of ${from.slice(6)} aren't in the project and were left out`, 'err');
  } else entries = Object.entries(draftOf(from)).map(([terrain, weight]) => ({terrain, weight})).filter(e => terrainOf(e.terrain));
  try { const r = await api('/api/terrain/saveSet', {name, entries}); sel = r.rel; $('tsName').value = ''; $('tnewSetBox').classList.add('hidden'); log('✔ New set ' + name, 'ok'); await refresh(); } catch (e) { fail(e); }
}
async function makeType() {
  const name = $('ttName').value.trim(); if (!name) { $('ttName').focus(); return; }
  try { const r = await api('/api/terrain/saveType', {name, from: $('ttFrom').value}); sel = r.rel; $('ttName').value = ''; $('tnewTypeBox').classList.add('hidden'); log('✔ New terrain type ' + name, 'ok'); await refresh(); } catch (e) { fail(e); }
}

// ---------- the editor ----------
function renderHead() {
  const t = terrainOf(sel), s = setOf(sel); if (!$('thead') || !(t || s)) return;
  const dirty = isDirty(sel), bad = (t || s).error;
  $('thead').innerHTML = `<h2>${esc((t || s).name)}</h2><span class="stat">${t ? 'terrain type' : 'terrain set'}${dirty ? ' · <span class="warn">not saved</span>' : ''}</span><span class="sp"></span>
    ${s && !bad ? `<button id="tuse" ${planetSet() === sel ? 'disabled' : ''}>${planetSet() === sel ? 'Used on this planet' : 'Use on this planet'}</button>` : ''}
    <button id="tdel">Delete…</button><button id="trevert" ${dirty ? '' : 'disabled'}>Revert</button><button class="primary" id="tsave" ${dirty ? '' : 'disabled'}>Save</button>`;
  if ($('tuse')) $('tuse').onclick = () => setPlanetSet(sel);
  $('trevert').onclick = () => { drafts.delete(sel); renderLists(); renderMain(); };
  $('tsave').onclick = save;
  $('tdel').onclick = async () => {
    const rel = sel, name = (t || s).name;
    if (await window.native.confirm({type: 'warning', message: `Delete ${name}?`, detail: 'A copy goes to Saved/PlanetStudio/backups.', buttons: ['Delete', 'Cancel']}) !== 0) return;
    try { await api('/api/terrain/remove', {rel}); drafts.delete(rel); log('✔ Deleted ' + name, 'ok'); await refresh(); } catch (e) { fail(e); }
  };
}
async function save() {
  const rel = sel, d = draftOf(rel), t = terrainOf(rel);
  try {
    if (t) await api('/api/terrain/saveType', Object.assign({rel}, d));
    else await api('/api/terrain/saveSet', {rel, entries: Object.entries(d).map(([terrain, weight]) => ({terrain, weight}))});
    drafts.delete(rel); log(`✔ Saved ${(t ? d.fields : setOf(rel)).Name || (t || setOf(rel)).name}`, 'ok');
    await refresh();
  } catch (e) { fail(e); }
}
function edited(d) { drafts.set(sel, d); if (!isDirty(sel)) drafts.delete(sel); renderHead(); renderLists(); }

function renderMain() {
  const m = $('terrMain'), t = terrainOf(sel), s = setOf(sel);
  if (!t && !s) { m.innerHTML = `<div class="hint">${INFO.ok ? 'Make a terrain set or type on the left.' : 'No Hyperborea project: pick one on the Hyperborea tab.'}</div>`; return; }
  m.innerHTML = '<div id="thead"></div><div id="tbody"></div>';
  renderHead();
  if ((t || s).error) $('tbody').innerHTML = `<div class="warn">This file can't be read: ${esc((t || s).error)}</div>`;
  else if (t) renderType(); else renderSet();
}

function renderSet() {
  const d = draftOf(sel), rows = INFO.terrains.filter(t => !t.error).sort((a, b) => (d[b.rel] > 0) - (d[a.rel] > 0) || (d[b.rel] || 0) - (d[a.rel] || 0));
  const lost = Object.keys(d).filter(r => !terrainOf(r));
  $('tbody').innerHTML = `<div class="tbar wide" id="tsbar"></div><div class="hint" id="tsstat"></div>
    ${lost.map(r => `<div class="warn">${esc(fileId(r))} isn't in the project any more. <button class="mini" data-lost="${esc(r)}">Take it out</button></div>`).join('')}
    <div class="tset">${rows.map(t => `<div class="tw" data-t="${esc(t.rel)}"><span class="tsw" style="background:${esc(t.color)}"></span><span class="nm">${esc(t.name)}</span><span class="dim">${esc(WORDS[t.ground] || t.ground)}</span>
      <input type="range" min="0" max="${Math.max(30, Math.ceil(d[t.rel] || 0))}" step="0.5" value="${d[t.rel] || 0}"><input type="number" min="0" step="0.5" value="${d[t.rel] || 0}"><output></output></div>`).join('')}</div>
    <div class="hint">A terrain's share is its weight over the sum of them all; 0 leaves it out. The game rolls each province from these shares. On the planet made here the ground decides first: a mountain province takes the set's mountain terrain, and a terrain found "Anywhere on land" is scattered by its share.</div>`;
  const show = () => {
    const list = shares(d), at = Object.fromEntries(list.map(x => [x.rel, x.share])), pct = f => (list.reduce((a, x) => a + (x.t && f(x.t) ? x.share : 0), 0) * 100).toFixed(0);
    $('tsbar').innerHTML = bar(d);
    $('tsstat').textContent = list.length ? `Buildable ${pct(t => t.fields.Buildable)}% · passable ${pct(t => t.fields.Passable)}% · water ${pct(t => WET.includes(t.ground))}% · ${list.reduce((a, x) => a + (x.t ? x.share * x.t.fields.BaseCapacity : 0), 0).toFixed(0)} people a province on average` : 'Nothing in this set yet: give a terrain a weight.';
    $('tbody').querySelectorAll('.tw').forEach(r => { const v = at[r.dataset.t]; r.classList.toggle('off', !v); r.querySelector('output').textContent = v ? (v * 100).toFixed(1) + '%' : '—'; });
  };
  $('tbody').querySelectorAll('.tw').forEach(r => { const [a, b] = r.querySelectorAll('input'); const on = (v, other) => { other.value = v; const n = Math.max(0, +v || 0); if (n > 0) d[r.dataset.t] = n; else delete d[r.dataset.t]; show(); edited(d); }; a.oninput = () => on(a.value, b); b.oninput = () => on(b.value, a); });
  $('tbody').querySelectorAll('[data-lost]').forEach(b => b.onclick = () => { delete d[b.dataset.lost]; edited(d); renderSet(); });
  show();
}

function renderType() {
  const d = draftOf(sel), F = d.fields, t = terrainOf(sel);
  const num = (k, label, tip, step = 1) => `<div class="row two" title="${esc(tip)}"><label>${label}</label><input type="number" min="0" step="${step}" data-n="${k}" value="${esc(F[k])}"></div>`;
  const chk = (k, label, tip) => `<label class="chk" title="${esc(tip)}"><input type="checkbox" data-b="${k}" ${F[k] ? 'checked' : ''}> ${label}</label>`;
  const inSets = INFO.sets.filter(s => s.entries.some(e => e.terrain === sel && e.weight > 0)).map(s => s.name);
  $('tbody').innerHTML = `<div class="tcols"><div>
    <h3>Look</h3>
    <div class="row two"><label>Name</label><input type="text" data-s="Name" value="${esc(F.Name)}"></div>
    <div class="row two"><label>Description</label><textarea data-s="Description">${esc(F.Description)}</textarea></div>
    <div class="row two"><label>Picture</label><div><img id="ticon" alt=""><div class="pathrow"><select id="ticonSel"></select><button id="ticonAdd" title="A PNG; one from outside the project is copied into it">Add…</button></div></div></div>
    <div class="row two"><label title="On the Provinces tab and in the sets here">Map colour</label><input type="color" id="tcol" value="${esc(d.color)}"></div>
    <div class="row two" title="Where the Provinces tab puts it on a planet whose set has it"><label>Found on</label><select id="tground">${INFO.grounds.map(g => `<option value="${g}" ${g === d.ground ? 'selected' : ''}>${esc(WORDS[g] || g)}</option>`).join('')}</select></div>
    <h3>Building and people</h3>
    ${chk('Buildable', 'Buildings can be placed on it', 'Buildable')}
    ${num('BaseCapacity', 'People', 'The people a province holds in comfort at hazard 0')}
    <div class="row two" title="Separated by commas. A building that requires terrain tags needs all of them here"><label>Building tags</label><input type="text" id="ttags" value="${esc(F.BuildingTags.join(', '))}"></div>
    ${chk('BlocksPAIContiguity', 'Breaks up connected urban area', 'BlocksPAIContiguity')}
    <h3>Ground combat</h3>
    ${chk('Passable', 'Ground units can cross it', 'Passable')}
    ${num('CombatWidth', 'Combat width', 'How much of an army can fight at once')}
    ${num('MaxEntrenchment', 'Entrenchment', 'The most a defender can dig in')}
  </div><div>
    <h3>Raw goods</h3>
    <div id="tgoods"></div>
    <div class="btns"><select id="tgoodAdd" style="flex:1"></select></div>
    ${num('OtherGoods', 'Any other good', 'The weight of every raw good not listed above', 0.05)}
    ${num('RgoLevelFactor', 'Gathering level', 'Scales the highest level of resource gathering', 0.05)}
    ${chk('RgoLocked', 'No gathering until a technology opens it', 'RgoLocked')}
    <div class="hint">A good's chance is its weight here × the planet's resource profile × its traits.</div>
    <div class="hint">In sets: ${esc(inSets.join(', ') || 'none')}</div>
    <div class="hint path">${esc(t.rel)}<br>Id ${esc(t.id)} (buildings and saves refer to it, so it stays)</div>
  </div></div>`;
  const b = $('tbody'), up = () => edited(d);
  b.querySelectorAll('[data-s]').forEach(e => e.oninput = () => { F[e.dataset.s] = e.value; up(); });
  b.querySelectorAll('[data-n]').forEach(e => e.oninput = () => { F[e.dataset.n] = e.value === '' ? '' : +e.value; up(); });
  b.querySelectorAll('[data-b]').forEach(e => e.onchange = () => { F[e.dataset.b] = e.checked; up(); });
  $('ttags').oninput = e => { F.BuildingTags = e.target.value.split(',').map(s => s.trim()).filter(Boolean); up(); };
  $('tground').onchange = e => { d.ground = e.target.value; up(); };
  window.hexPicker($('tcol')); $('tcol').oninput = () => { d.color = $('tcol').value; up(); };
  const iconList = () => { const all = [...new Set([F.Icon, ...INFO.icons])].filter(Boolean); $('ticonSel').innerHTML = '<option value="">(none)</option>' + all.map(p => `<option value="${esc(p)}" ${p === F.Icon ? 'selected' : ''}>${esc(p.split('/').pop())}</option>`).join(''); showIcon(F.Icon); };
  $('ticonSel').onchange = e => { F.Icon = e.target.value; showIcon(F.Icon); up(); };
  $('ticonAdd').onclick = async () => {
    const was = sel, p = await window.native.pickFile({title: 'A picture for this terrain', filters: [{name: 'PNG', extensions: ['png']}]}); if (!p) return;
    try { const r = await api('/api/terrain/addIcon', {path: p}); if (!INFO.icons.includes(r.rel)) INFO.icons.push(r.rel); if (sel !== was) return; F.Icon = r.rel; iconList(); up(); } catch (e) { fail(e); }
  };
  iconList();
  const goods = () => {
    const name = r => (INFO.goods.find(g => g.rel === r) || {name: fileIdGood(r)}).name;
    $('tgoods').innerHTML = F.Goods.map((g, i) => `<div class="tg" data-i="${i}"><span>${esc(name(g.Resource))}</span><input type="number" min="0" step="0.1" value="${esc(g.Weight)}"><button class="mini" title="Take it out">✕</button></div>`).join('') || '<div class="hint">None listed: every good the planet has is as likely.</div>';
    $('tgoodAdd').innerHTML = '<option value="">+ Add a raw good…</option>' + INFO.goods.filter(g => !F.Goods.some(x => x.Resource === g.rel)).map(g => `<option value="${esc(g.rel)}">${esc(g.name)}</option>`).join('');
    $('tgoods').querySelectorAll('.tg').forEach(r => { const i = +r.dataset.i; r.querySelector('input').oninput = e => { F.Goods[i].Weight = e.target.value === '' ? '' : +e.target.value; up(); }; r.querySelector('button').onclick = () => { F.Goods.splice(i, 1); goods(); up(); }; });
  };
  $('tgoodAdd').onchange = e => { if (e.target.value) { F.Goods.push({Resource: e.target.value, Weight: 1}); goods(); up(); } };
  goods();
}
const fileIdGood = r => r.split('/').pop().replace(/^DA_Resource_|\.hbdata$/g, '');
async function showIcon(rel) {
  const img = $('ticon'); img.dataset.rel = rel; img.classList.toggle('hidden', !rel); img.removeAttribute('src'); if (!rel) return;
  try { if (!icons.has(rel)) icons.set(rel, (await api('/api/terrain/icon', {rel})).data); } catch (e) { icons.set(rel, ''); }
  if (img.dataset.rel === rel && icons.get(rel)) img.src = icons.get(rel); else if (img.dataset.rel === rel) img.classList.add('hidden');
}

window.TERRAIN = {
  init() { build(); return refresh(); },
  setActive(on) { this.active = on; if (on) docChanged(); },
  active: false, refresh, docChanged, planetSet, setPlanetSet, setOptions,
  get info() { return INFO; },
  setName: rel => (setOf(rel) || {}).name || '',
  // colony files name a terrain by its old Unreal path
  gamePath: rel => { const n = rel.split('/').pop().replace(/\.hbdata$/, ''); return `/Game/Colony_Management/Terrain/${n}.${n}`; },
};
})();
document.addEventListener('keydown', e => {
  if (!window.TERRAIN.active || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
  e.preventDefault(); if ($('tsave') && !$('tsave').disabled) $('tsave').click();
});

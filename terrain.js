// Terrain types and terrain sets of the Hyperborea project (main process), for the Terrain tab.
//
// What the game reads (Source/Derelict_Empires/Colony/TerrainType.h, Galaxy/ProvinceProfile.h):
//   a terrain type  data/Colony_Management/Terrain/DA_Terrain_<Id>.hbdata (DE::TerrainType)
//   a terrain set   data/Colony_Management/Terrain/DA_TileTerrainSet_<Name>.hbdata (DE::TerrainTypeSet): terrains by Weight
//   a planet type names a province profile (DE::PlanetProvinceProfile), and the profile names the set its provinces roll
//   their terrain from. Planet types share profiles, so giving one type another set never edits a profile: the type
//   moves to one that is the same but for its set, made if there is none.
// Two things only this tool uses, the ground a terrain is found on and its map colour, have no place in those files
// (the editor would drop them): they are in Config/PlanetStudio_Terrain.json in the project.
// Files are edited in place, text only, after a backup, as in hyperborea.js.
"use strict";
const fs = require("fs");
const path = require("path");
const hb = require("./hyperborea");
const { jsonStr, jsonFloat, setField, matchClose, splitData, readData, writeText, listFiles, walk, exists, absAsset, assetsOf, toRel, backup } = hb;

const TERRAIN_DIR = "data/Colony_Management/Terrain";
const GOODS_DIR = "data/Colony_Management/Resources";
const PROFILES_DIR = "data/Procedural_Generation/planets/DataAssets/Provinces";
const ICON_DIR = "ue/Ui/Uis/Colony/Provinces/Terrain_Images";
const SIDE_FILE = "Config/PlanetStudio_Terrain.json";
const TERRAIN = "DE::TerrainType", SET = "DE::TerrainTypeSet", PROFILE = "DE::PlanetProvinceProfile", PLANET = "DE::PlanetType";

// The grounds the Provinces tab can tell apart on a planet. "Anywhere" is scattered over the land by its weight.
const GROUNDS = ["Plains", "Forests", "Jungle", "Marsh", "Desert", "Hills", "Mountain", "Snow", "Lava", "Lake", "Ocean", "DeepOcean", "Anywhere"];
const COLORS = { Plains: "#9bb04f", Forests: "#3f7d3a", Jungle: "#1f5b33", Marsh: "#5f7f6b", Desert: "#d9b26a", Hills: "#a08a5a", Mountain: "#8b8580", Lake: "#5fa8d8",
  Ocean: "#2f6fb0", DeepOcean: "#173a6b", Subterranean: "#6a4f7a", Slum: "#8a6a55", Urban: "#b8b8c4", Industrial: "#c07840", Ruin: "#6b5f58" };
const GROUND_COLORS = Object.assign({}, COLORS, { Snow: "#dfeaf2", Lava: "#e2521d", Anywhere: "#8c7a9c" });

// field -> kind, in the struct's order
const FIELDS = { Name: "str", Description: "str", Icon: "str", Buildable: "bool", BlocksPAIContiguity: "bool", BuildingTags: "tags", Passable: "bool",
  CombatWidth: "int", MaxEntrenchment: "int", BaseCapacity: "int", RgoLevelFactor: "float", RgoLocked: "bool", Goods: "goods", OtherGoods: "float" };
const DEFAULTS = { Name: "", Description: "", Icon: "", Buildable: true, BlocksPAIContiguity: false, BuildingTags: [], Passable: true,
  CombatWidth: 80, MaxEntrenchment: 80, BaseCapacity: 0, RgoLevelFactor: 1, RgoLocked: false, Goods: [], OtherGoods: 0.1 };

const stem = (rel) => path.posix.basename(rel).replace(/\.hbdata$/i, "");
const dataFiles = (dir, sub) => listFiles(path.join(assetsOf(dir), sub), ".hbdata").map((f) => `${sub}/${f}`);
function need(dir, rel, want, what) {
  const abs = absAsset(dir, rel);
  if (!exists(abs)) throw new Error(`No ${what} ${rel}`);
  const text = fs.readFileSync(abs, "utf8"), d = splitData(text);
  if (d.type !== want) throw new Error(`${rel} is not a ${what}`);
  return { abs, text, d };
}

// ---------- the tool's own notes ----------
function readSide(dir) {
  const p = path.join(dir, SIDE_FILE);
  if (!exists(p)) return {};
  let j;
  try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { throw new Error(`${SIDE_FILE} can't be read: ${e.message}`); }
  return (j && j.terrains) || {};
}
function writeSide(dir, terrains) {
  const sorted = Object.fromEntries(Object.entries(terrains).sort(([a], [b]) => a.localeCompare(b)));
  writeText(path.join(dir, SIDE_FILE), JSON.stringify({ note: "Planet Studio: the ground each terrain type is found on, and its map colour. The game doesn't read this.", terrains: sorted }, null, 2) + "\n");
}

// ---------- reading ----------
function readTerrains(dir, side = readSide(dir)) {
  const out = [];
  for (const rel of dataFiles(dir, TERRAIN_DIR)) {
    if (!/^DA_Terrain_/.test(stem(rel))) continue;
    const id = stem(rel).replace(/^DA_Terrain_/, ""), s = side[rel] || {};
    const t = { rel, id, name: id, ground: GROUNDS.includes(s.ground) ? s.ground : GROUNDS.includes(id) ? id : "Anywhere", fields: Object.assign({}, DEFAULTS) };
    t.color = /^#[0-9a-f]{6}$/i.test(s.color || "") ? s.color : COLORS[id] || GROUND_COLORS[t.ground];
    try {
      const d = readData(absAsset(dir, rel));
      if (d.type !== TERRAIN) throw new Error(`not a ${TERRAIN} (${d.type})`);
      for (const k of Object.keys(FIELDS)) if (d.json[k] != null) t.fields[k] = d.json[k];
      t.name = t.fields.Name || id; t.id = d.json.Id || id;
    } catch (e) { t.error = e.message; }
    out.push(t);
  }
  return out;
}
function readSets(dir) {
  const out = [];
  for (const rel of dataFiles(dir, TERRAIN_DIR)) {
    let d;
    try { d = readData(absAsset(dir, rel)); } catch (e) { if (/^DA_TileTerrainSet_/.test(stem(rel))) out.push({ rel, name: setName(rel), entries: [], error: e.message }); continue; }
    if (d.type !== SET) continue;
    const w = new Map();   // a terrain listed twice counts with both weights
    for (const e of d.json.Terrains || []) if (e && e.Terrain) w.set(e.Terrain, (w.get(e.Terrain) || 0) + Math.max(0, +(e.Weight ?? 1) || 0));
    out.push({ rel, name: setName(rel), entries: [...w].map(([terrain, weight]) => ({ terrain, weight: +weight.toFixed(5) })) });
  }
  return out;
}
const setName = (rel) => stem(rel).replace(/^DA_TileTerrainSet_/, "").replace(/_/g, " ");
function readProfiles(dir) {
  const out = {};
  for (const rel of dataFiles(dir, PROFILES_DIR)) {
    try { const d = readData(absAsset(dir, rel)); if (d.type === PROFILE) out[rel] = d.json; } catch (e) { /* not a usable profile */ }
  }
  return out;
}
function readPlanetTypes(dir) {
  const profiles = readProfiles(dir);
  return hb.readTypes(dir).filter((t) => !t.error && !t.old).map((t) => {
    const p = profiles[t.profile];
    return { rel: t.rel, name: t.name, profile: t.profile, set: (p && p.TerrainSet) || "", provinces: p ? p.ProvinceCount ?? 48 : 0 };
  });
}
function info(dir) {
  if (!dir) return { ok: false, terrains: [], sets: [], types: [], goods: [], icons: [], grounds: GROUNDS, groundColors: GROUND_COLORS };
  const goods = [];
  for (const rel of dataFiles(dir, GOODS_DIR)) {
    try { const d = readData(absAsset(dir, rel)); if (d.json.Stage === "Raw") goods.push({ rel, name: d.json.Name || stem(rel) }); } catch (e) { /* skip */ }
  }
  const icons = walk(path.join(assetsOf(dir), ICON_DIR), (n) => /\.png$/i.test(n)).map((p) => toRel(assetsOf(dir), p));
  return { ok: true, terrains: readTerrains(dir), sets: readSets(dir), types: readPlanetTypes(dir), goods, icons, grounds: GROUNDS, groundColors: GROUND_COLORS, sideFile: SIDE_FILE };
}

// ---------- writing ----------
// A field's value as the editor writes it, checked.
function literal(k, v) {
  const num = (x, what) => { const n = +x; if (x === "" || x == null || !Number.isFinite(n) || n < 0) throw new Error(`${what} must be a number, 0 or more`); return n; };
  switch (FIELDS[k]) {
    case "str": return jsonStr(v == null ? "" : v);
    case "bool": return v ? "true" : "false";
    case "int": return String(Math.round(num(v, k)));
    case "float": return jsonFloat(num(v, k));
    case "tags": { const t = (v || []).map((s) => String(s).trim()).filter(Boolean); return t.length ? "[\n" + t.map((s) => "    " + jsonStr(s)).join(",\n") + "\n  ]" : "[]"; }
    case "goods": return weightList("Resource", (v || []).map((g) => [g.Resource, num(g.Weight, "A good's weight")]));
  }
  throw new Error("no such field: " + k);
}
const weightList = (key, list) => (list.length
  ? "[\n" + list.map(([rel, w]) => `    {\n      ${jsonStr(key)}: ${jsonStr(rel)},\n      "Weight": ${jsonFloat(w)}\n    }`).join(",\n") + "\n  ]" : "[]");
// sets a top-level field, scalar or array, in the file's text; one the file leaves out goes in first
function put(text, key, lit) {
  const d = splitData(text), nl = /\r\n/.test(text) ? "\r\n" : "\n";
  lit = lit.replace(/\n/g, nl);
  if (!(key in d.json)) {
    const b = text.indexOf("{", d.bodyStart);
    return text.slice(0, b + 1) + `${nl}  ${jsonStr(key)}: ${lit}` + (Object.keys(d.json).length ? "," : "") + text.slice(b + 1);
  }
  if (!Array.isArray(d.json[key])) return setField(text, key, lit, d.bodyStart);
  const m = new RegExp(`"${key}"\\s*:\\s*\\[`, "g"); m.lastIndex = d.bodyStart;
  const at = m.exec(text); if (!at) throw new Error(`no "${key}" in the file`);
  const open = at.index + at[0].length - 1;
  return text.slice(0, open) + lit + text.slice(matchClose(text, open) + 1);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function taken(rel) { const e = new Error(`${rel} already exists`); e.code = "EXISTS"; return e; }
function fileName(name, what) {
  const n = String(name || "").replace(/[^A-Za-z0-9_\- ]+/g, "").trim().replace(/ /g, "_");
  if (!n) throw new Error(`The new ${what} needs a name with letters or digits`);
  return n;
}
// (Windows' file names ignore case, and so must this)
const clash = (dir, rel) => dataFiles(dir, path.posix.dirname(rel)).some((r) => r.toLowerCase() === rel.toLowerCase());

// r: { rel (an existing type) or name + from (a new one, copied from that type), fields: {...}, ground, color }
function saveType(dir, r) {
  const fields = Object.assign({}, r.fields || {});
  if ("Name" in fields && !String(fields.Name).trim()) throw new Error("A terrain type needs a name");
  const goods = fields.Goods || [];
  for (const g of goods) absAsset(dir, g.Resource);
  if (new Set(goods.map((g) => g.Resource)).size !== goods.length) throw new Error("The same good is listed twice");
  if (r.ground && !GROUNDS.includes(r.ground)) throw new Error("No such ground: " + r.ground);
  if (r.color && !/^#[0-9a-f]{6}$/i.test(r.color)) throw new Error("Not a colour: " + r.color);
  const side = readSide(dir);   // a file that can't be read stops this before anything is written
  let rel = r.rel, text;
  if (rel) text = need(dir, rel, TERRAIN, "terrain type").text;
  else {
    const id = fileName(r.name, "terrain type").replace(/_/g, "");   // ids are like "DeepOcean"
    if (!id) throw new Error("The new terrain type needs a name with letters or digits");
    rel = `${TERRAIN_DIR}/DA_Terrain_${id}.hbdata`;
    if (clash(dir, rel)) throw taken(rel);
    const src = r.from ? need(dir, r.from, TERRAIN, "terrain type") : null;
    const body = src ? src.text.slice(src.text.search(/^type\s*=/m)) : `type = ${TERRAIN}\n{\n` + Object.keys(FIELDS).map((k) => `  "${k}": ${literal(k, DEFAULTS[k])}`).join(",\n") + "\n}\n";
    text = "# Hyperborea data asset (TerrainType), made by the Derelict Empires Planet Studio. Edit it there, in the editor or by hand.\n" + body;
    text = put(text, "Id", jsonStr(id));
    if (!("Name" in fields)) fields.Name = String(r.name).trim();
    const from = r.from && readTerrains(dir, side).find((t) => t.rel === r.from);
    if (from && !r.ground) r = Object.assign({}, r, { ground: from.ground });
  }
  const before = text, json = splitData(text).json;
  for (const k of Object.keys(FIELDS)) {
    if (!(k in fields)) continue;
    const lit = literal(k, fields[k]), v = JSON.parse(lit);
    if (!same(v, k in json ? json[k] : DEFAULTS[k])) text = put(text, k, lit);
  }
  splitData(text);   // still valid
  const abs = absAsset(dir, rel), changed = !r.rel || text !== before;
  if (changed) { backup(dir, abs); writeText(abs, text); }
  if (r.ground || r.color) {
    const s = Object.assign({}, side[rel], r.ground ? { ground: r.ground } : {}, r.color ? { color: r.color.toLowerCase() } : {});
    if (!same(s, side[rel])) { side[rel] = s; writeSide(dir, side); }
  }
  return { rel, changed };
}

// r: { rel (an existing set) or name (a new one), entries: [{ terrain, weight }] }
function saveSet(dir, r) {
  const list = (r.entries || []).map((e) => [e.terrain, +e.weight]);
  for (const [t, w] of list) {
    if (!Number.isFinite(w) || w < 0) throw new Error(`The weight of ${stem(t)} must be a number, 0 or more`);
    if (w > 0) need(dir, t, TERRAIN, "terrain type");
  }
  const on = list.filter(([, w]) => w > 0);
  if (!on.length) throw new Error("A terrain set needs at least one terrain with a weight above 0");
  if (new Set(on.map(([t]) => t)).size !== on.length) throw new Error("The same terrain is listed twice");
  let rel = r.rel, text;
  if (rel) text = need(dir, rel, SET, "terrain set").text;
  else {
    rel = `${TERRAIN_DIR}/DA_TileTerrainSet_${fileName(r.name, "terrain set")}.hbdata`;
    if (clash(dir, rel)) throw taken(rel);
    text = `# Hyperborea data asset (TerrainTypeSet), made by the Derelict Empires Planet Studio. Edit it there, in the editor or by hand.\ntype = ${SET}\n{\n  "Terrains": []\n}\n`;
  }
  text = put(text, "Terrains", weightList("Terrain", on));
  splitData(text);
  const abs = absAsset(dir, rel);
  backup(dir, abs); writeText(abs, text);
  return { rel };
}

// Everything that would be written is checked first, so a bad row changes nothing.
function checkAssign(dir, changes) {
  for (const c of changes || []) {
    need(dir, c.set, SET, "terrain set");
    if (c.type) {
      const t = need(dir, c.type, PLANET, "planet type");
      if (!t.d.json.ProvinceProfile) throw new Error(`${t.d.json.Name || c.type} has no province profile, so it has no provinces to give terrain`);
      need(dir, t.d.json.ProvinceProfile, PROFILE, "province profile");
    }
  }
}
// changes: [{ type (a planet type), set }]
function assign(dir, changes) {
  checkAssign(dir, changes);
  const done = [];
  for (const c of changes || []) {
    const t = need(dir, c.type, PLANET, "planet type"), cur = t.d.json.ProvinceProfile, p = need(dir, cur, PROFILE, "province profile");
    if (p.d.json.TerrainSet === c.set) continue;
    const want = Object.assign({}, p.d.json, { TerrainSet: c.set }), key = (j) => JSON.stringify(Object.entries(j).sort(([a], [b]) => (a < b ? -1 : 1)));
    const hit = Object.entries(readProfiles(dir)).find(([, j]) => key(j) === key(want));
    let profile = hit && hit[0], made = false;
    if (!profile) {
      const base = `${PROFILES_DIR}/Provinces_${stem(c.set).replace(/^DA_TileTerrainSet_/, "")}`;
      for (let n = 1; !profile || clash(dir, profile); n++) profile = `${base}${n > 1 ? "_" + n : ""}.hbdata`;
      const text = "# Hyperborea data asset (PlanetProvinceProfile), made by the Derelict Empires Planet Studio from " + path.posix.basename(cur) + ".\n" + p.text.slice(p.text.search(/^type\s*=/m));
      writeText(absAsset(dir, profile), put(text, "TerrainSet", jsonStr(c.set)));
      made = true;
    }
    backup(dir, t.abs);
    writeText(t.abs, put(t.text, "ProvinceProfile", jsonStr(profile)));
    done.push({ type: c.type, set: c.set, profile, made });
  }
  return done;
}

// What refers to a terrain or set: data files, colony files and levels, by its path or by UE's name for it.
function usedBy(dir, rel) {
  const name = stem(rel).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), re = new RegExp(`(^|[^A-Za-z0-9_-])${name}(?![A-Za-z0-9_-])`);
  const content = path.join(dir, "Content"), self = absAsset(dir, rel);
  const files = walk(path.join(assetsOf(dir), "data"), (n) => /\.(hbdata|hbtable|json)$/i.test(n)).concat(listFiles(content, ".flecs").map((f) => path.join(content, f)));
  return files.filter((f) => f !== self && re.test(fs.readFileSync(f, "utf8").replace(/^[ \t]*#.*$/gm, ""))).map((f) => toRel(content, f).replace(/^assets\//, ""));
}
function remove(dir, rel) {
  if (path.posix.dirname(String(rel)) !== TERRAIN_DIR) throw new Error("Not a terrain file: " + rel);
  const type = readData(absAsset(dir, rel)).type;
  if (type !== TERRAIN && type !== SET) throw new Error("Not a terrain file: " + rel);
  const by = usedBy(dir, rel);
  if (by.length) throw new Error(`${stem(rel)} is still used by ${by.slice(0, 4).map((f) => path.posix.basename(f)).join(", ")}${by.length > 4 ? ` and ${by.length - 4} more` : ""}`);
  const abs = absAsset(dir, rel), side = readSide(dir);
  for (const f of [abs, abs + ".hbid"]) if (exists(f)) { backup(dir, f); fs.unlinkSync(f); }
  if (side[rel]) { delete side[rel]; writeSide(dir, side); }
  return { rel };
}

// A picture for a terrain: one already in the project by its path, another copied in beside the others.
function addIcon(dir, file) {
  const assets = assetsOf(dir), abs = path.resolve(String(file || ""));
  if (!/\.png$/i.test(abs) || !exists(abs)) throw new Error("Pick a PNG picture");
  if (abs.startsWith(assets + path.sep)) return { rel: toRel(assets, abs) };
  const name = fileName(path.basename(abs).replace(/\.png$/i, ""), "picture"), buf = fs.readFileSync(abs);
  for (let n = 1; ; n++) {
    const rel = `${ICON_DIR}/${name}${n > 1 ? "_" + n : ""}.png`, to = absAsset(dir, rel);
    if (exists(to)) { if (fs.readFileSync(to).equals(buf)) return { rel }; continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, buf);
    return { rel };
  }
}

module.exports = { TERRAIN_DIR, PROFILES_DIR, SIDE_FILE, GROUNDS, info, readTerrains, readSets, saveType, saveSet, checkAssign, assign, usedBy, remove, addIcon };

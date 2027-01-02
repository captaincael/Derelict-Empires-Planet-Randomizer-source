// The Hyperborea project side (main process): find the project, list its planet types, themes and generated
// planets, and write planets into it.
//
// What the game reads (Source/Derelict_Empires/Galaxy/SystemGen.cpp, PlanetData.h):
//   a planet type   data/Procedural_Generation/planets/DataAssets/Planet_Types/<Name>_Type.hbdata
//                   (DE::PlanetType; its Material is the planet's look)
//   a theme         data/Procedural_Generation/Themes/<Theme>.hbdata (DE::SectorTheme): which planet types spawn
//                   in a sector, Planets[] by Weight
// (Files from before the game owned these types, DEData::PlanetTypeAsset {PlanetType: {TypeName, PlanetMaterial,
// ScaleRange, ...}} and DEData::SectorTheme_DataAsset {Allowed_Planets}, are still listed but never written: the
// game no longer reads them.)
//   a material      .hbmat, a node graph (Hyperborea's src/MaterialGraph.cpp; the planet master as converted by
//                   Tools/ConvertUEData/make_body_materials.py)
// Asset references are paths relative to Content/assets.
//
// Generated planets go to Textures/Planet_Textures/Generated/<Name>/ (textures + <Name>.dplanet, the layer
// document; older ones have the old generator's _params.json) and
// ue/Material/Planet_Material/Generated/<Name>.hbmat, with the haze and clouds in <Name>_Atmosphere.hbmat beside it
// (the game draws that one on a second, larger sphere). Existing data files are edited in place, text only (the
// rest of the file, number formatting included, stays as it was); a copy of each goes to
// Saved/PlanetStudio/backups/<time>/ first, outside Content so the editor never takes it for an asset.
// New files get their .hbid when the Hyperborea editor next scans the project; .hbid files are never touched.
"use strict";
const fs = require("fs");
const path = require("path");
const { stamp } = require("./colony");

const TYPES_DIR = "data/Procedural_Generation/planets/DataAssets/Planet_Types";
const THEMES_DIR = "data/Procedural_Generation/Themes";
const TEX_DIR = "Textures/Planet_Textures/Generated";
const MAT_DIR = "ue/Material/Planet_Material/Generated";
const PLANET_MAT_ROOT = "ue/Material/Planet_Material";
const COLONY_DIR = "data/colony_import";
const PLANET_TYPE = "DE::PlanetType", THEME_TYPE = "DE::SectorTheme";
const OLD_PLANET_TYPE = "DEData::PlanetTypeAsset", OLD_THEME_TYPE = "DEData::SectorTheme_DataAsset";
function needType(d, want, rel, what) {
  if (d.type === want) return;
  const old = d.type === OLD_PLANET_TYPE || d.type === OLD_THEME_TYPE;
  throw new Error(rel + (old ? ` is in the old UE format (${d.type}); the game reads ${want} now` : ` is not a ${what}`));
}
const TERRAIN_DIR = "data/Colony_Management/Terrain";

// ---------- the project ----------
function projectFileIn(dir) {
  try { return fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(".hbproject")) || null; } catch (e) { return null; }
}
// The project folder for a path: the folder itself, its parent (Content picked), or a .hbproject's folder.
function resolveProject(p) {
  if (!p) return null;
  let dir = p;
  try { if (fs.statSync(p).isFile()) dir = path.dirname(p); } catch (e) { return null; }
  for (const d of [dir, path.dirname(dir), path.dirname(path.dirname(dir))]) {
    if (projectFileIn(d) && fs.existsSync(path.join(d, "Content", "assets"))) return d;
  }
  return null;
}
// A project near the tool: <Derelict Empires>/Derelict_Empires_Hyperborea/*/ (the tool lives in
// <Derelict Empires>/Tools/<folder>[/resources/app]).
function guessProject(fromDir) {
  let d = fromDir;
  for (let i = 0; i < 8; i++) {
    const hb = path.join(d, "Derelict_Empires_Hyperborea");
    if (fs.existsSync(hb)) for (const sub of fs.readdirSync(hb)) { const r = resolveProject(path.join(hb, sub)); if (r) return r; }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

const assetsOf = (dir) => path.join(dir, "Content", "assets");
const toRel = (base, abs) => path.relative(base, abs).split(path.sep).join("/");
function absAsset(dir, rel) {
  const assets = assetsOf(dir);
  const clean = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = path.resolve(assets, clean);
  if (!clean || !abs.startsWith(assets + path.sep)) throw new Error("Not a path in Content/assets: " + rel);
  return abs;
}
const exists = (p) => { try { fs.accessSync(p); return true; } catch (e) { return false; } };

// ---------- data files: "# comments", "type = X", then JSON ----------
// The editor also writes comments after the JSON (the asset IDs of what it refers to). A line that starts with # is
// always a comment: a JSON string can't hold a line break. Reading skips them; writing changes fields in the text itself,
// so they stay.
function splitData(text) {
  const m = /^type\s*=\s*(\S+)\s*$/m.exec(text);
  if (!m) throw new Error("not a Hyperborea data file (no type = line)");
  const bodyStart = m.index + m[0].length;
  return { head: text.slice(0, m.index), type: m[1], json: JSON.parse(text.slice(bodyStart).replace(/^[ \t]*#.*$/gm, "")), bodyStart };
}
function readData(abs) { return splitData(fs.readFileSync(abs, "utf8")); }

// A JSON string/number literal as written into a data file. Whole floats keep a ".0", like the converter's files.
const jsonStr = (s) => JSON.stringify(String(s));
const jsonFloat = (v) => { const n = +v; if (!Number.isFinite(n)) throw new Error("not a number: " + v); return Number.isInteger(n) ? n.toFixed(1) : String(n); };
const jsonInt = (v) => String(Math.round(+v) || 0);

// Replaces the value of "key" inside the object that starts at the index of `scope` in the text.
function setField(text, key, literal, scopeStart = 0) {
  const re = new RegExp(`("${key}"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?|true|false|null)`, "g");
  re.lastIndex = scopeStart;
  const m = re.exec(text);
  if (!m) throw new Error(`no "${key}" in the file`);
  return text.slice(0, m.index) + m[1] + literal + text.slice(m.index + m[0].length);
}

let backupDir = null;
function backup(dir, abs) {
  if (!exists(abs)) return null;
  if (!backupDir || backupDir.project !== dir) backupDir = { project: dir, path: path.join(dir, "Saved", "PlanetStudio", "backups", stamp()) };
  const to = path.join(backupDir.path, path.relative(assetsOf(dir), abs));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (!exists(to)) fs.copyFileSync(abs, to); // the first copy this session is the one to go back to
  return to;
}
function writeText(abs, text) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = abs + ".tmp";
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, abs);
}

function listFiles(dir, ext) {
  try { return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).sort((a, b) => a.localeCompare(b)); } catch (e) { return []; }
}
function walk(dir, test, out = [], depth = 0) {
  if (depth > 8) return out;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, test, out, depth + 1); else if (test(e.name)) out.push(p);
  }
  return out;
}

// ---------- reading the project ----------
function readTypes(dir) {
  const assets = assetsOf(dir), tdir = path.join(assets, TYPES_DIR);
  const out = [];
  for (const f of listFiles(tdir, ".hbdata")) {
    const abs = path.join(tdir, f), rel = toRel(assets, abs);
    try {
      const d = readData(abs);
      const j = d.json || {}, o = j.PlanetType; // o: the old UE format
      const t = o ? { Name: o.TypeName, Description: o.Type_Describe, Material: o.PlanetMaterial, Mesh: o.PlanetMesh, CanBeMoon: o.bCanBeMoon,
        ScaleMin: o.ScaleRange ? o.ScaleRange.X : 1, ScaleMax: o.ScaleRange ? o.ScaleRange.Y : 1, BaseHazard: o.HazardRatingBase } : j;
      out.push({ rel, file: f, name: t.Name || f.replace(/_Type\.hbdata$/i, ""), describe: t.Description || "", material: t.Material || "",
        mesh: t.Mesh || "", profile: t.ProvinceProfile || "", canBeMoon: !!t.CanBeMoon, scaleMin: t.ScaleMin ?? 1, scaleMax: t.ScaleMax ?? 1,
        hazard: t.BaseHazard ?? 100, generated: /Planet (Randomizer|Studio)/.test(d.head), old: !!o });
    } catch (e) { out.push({ rel, file: f, name: f, error: e.message }); }
  }
  return out;
}
function readThemes(dir) {
  const assets = assetsOf(dir), tdir = path.join(assets, THEMES_DIR);
  return listFiles(tdir, ".hbdata").map((f) => {
    const abs = path.join(tdir, f), rel = toRel(assets, abs);
    try {
      const d = readData(abs);
      const planets = ((d.json && (d.json.Planets || d.json.Allowed_Planets)) || []).map((e) => ({ type: e.PlanetType || "", weight: +e.Weight || 0 }));
      return { rel, name: f.replace(/\.hbdata$/i, ""), planets };
    } catch (e) { return { rel, name: f, planets: [], error: e.message }; }
  });
}
function readMaterials(dir) {
  const assets = assetsOf(dir);
  return walk(path.join(assets, PLANET_MAT_ROOT), (n) => n.toLowerCase().endsWith(".hbmat") && !n.endsWith(ATMO_SUFFIX + ".hbmat")).map((abs) => {
    const rel = toRel(assets, abs);
    return { rel, name: path.basename(abs, ".hbmat"), generated: rel.startsWith(MAT_DIR + "/") };
  }).sort((a, b) => a.rel.localeCompare(b.rel));
}
function readGenerated(dir, types) {
  const assets = assetsOf(dir), gdir = path.join(assets, TEX_DIR);
  let ents = [];
  try { ents = fs.readdirSync(gdir, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch (e) { return []; }
  return ents.map((e) => {
    const name = e.name, folder = path.join(gdir, name);
    const files = fs.readdirSync(folder).filter((f) => !f.endsWith(".hbid"));
    const matRel = `${MAT_DIR}/${name}.hbmat`;
    const hasMat = exists(path.join(assets, matRel));
    let params = null, mtime = 0;
    const pj = path.join(folder, name + "_params.json");
    if (exists(pj)) { try { params = JSON.parse(fs.readFileSync(pj, "utf8")); mtime = fs.statSync(pj).mtimeMs; } catch (err) { params = null; } }
    const dp = path.join(folder, name + ".dplanet"), doc = exists(dp);
    if (doc) { try { mtime = Math.max(mtime, fs.statSync(dp).mtimeMs); } catch (err) { /* gone */ } }
    if (!mtime) { try { mtime = fs.statSync(folder).mtimeMs; } catch (err) { /* gone */ } }
    return { name, folder: toRel(assets, folder), files, material: hasMat ? matRel : "", params, doc, mtime,
      biome: params && params.biome || "", usedBy: hasMat ? types.filter((t) => t.material === matRel).map((t) => t.rel) : [] };
  }).sort((a, b) => b.mtime - a.mtime);
}
function terrainList(dir) {
  const out = [];
  if (dir) {
    for (const f of listFiles(path.join(assetsOf(dir), TERRAIN_DIR), ".hbdata")) {
      if (!/^DA_Terrain_/.test(f)) continue;
      const base = f.replace(/\.hbdata$/i, "");
      out.push(`/Game/Colony_Management/Terrain/${base}.${base}`); // colony import files keep UE's paths
    }
  }
  if (!out.length) for (const t of ["DeepOcean", "Desert", "Forests", "Hills", "Industrial", "Jungle", "Lake", "Marsh", "Mountain", "Ocean", "Plains", "Ruin", "Slum", "Subterranean", "Urban"]) {
    out.push(`/Game/Colony_Management/Terrain/DA_Terrain_${t}.DA_Terrain_${t}`);
  }
  return out.sort();
}

function info(dir) {
  if (!dir) return { project: "", ok: false };
  const types = readTypes(dir);
  return { project: dir, ok: true, projectFile: projectFileIn(dir), types, themes: readThemes(dir), materials: readMaterials(dir),
    generated: readGenerated(dir, types), dirs: { textures: TEX_DIR, materials: MAT_DIR, types: TYPES_DIR, themes: THEMES_DIR } };
}

// ---------- names ----------
const badName = /[^A-Za-z0-9_\- ]+/g; // the Go exporter's rule
function safeName(name, fallback) {
  let n = String(name || "").replace(badName, "").trim();
  if (!n) n = fallback;
  return n.replace(/ /g, "_");
}

// ---------- the material ----------
const MAT_HEADER = (comment, { blend = "Opaque", unlit = false, color = "1 1 1" } = {}) => `# Hyperborea material (Material Editor). Plain text: edit it by hand if you like.
# ${comment}
# Written by the Derelict Empires Planet Studio (the planet master's graph, as Tools/ConvertUEData/make_body_materials.py writes it).
color ${color}
opacity 1
roughness 0.5
metalness 0
emissive 0 0 0 1
normalStrength 1
blend ${blend}
alphaCutoff 0.5
twoSided false
unlit ${unlit}
graph
`;
const v4 = (c, a = 1) => `${(+c[0]).toFixed(4)} ${(+c[1]).toFixed(4)} ${(+c[2]).toFixed(4)} ${a}`;

// tex: { basecolor, ORM, normal, Emissive?, Clouds? } (paths relative to Content/assets)
// opt: { glow, clouds, cloudOpacity, cloudSpeed } here. The haze and the clouds themselves are atmosphereText's; that
// shell only adds light, so the ground goes dark where they cover it (their shadow), drifting with them.
function materialText(name, tex, opt) {
  const o = opt || {};
  const lines = [];
  const node = (id, type, x, y, params) => lines.push(`node ${id} ${type} ${x.toFixed(1)} ${y.toFixed(1)}` + (params ? " " + params : ""));
  const link = (a, ap, b, bp) => lines.push(`link ${a} ${ap} ${b} ${bp}`);
  node(1, "Output", 1200, 0);
  node(2, "TextureSample", 0, -300, `SamplerType "Color" Texture "${tex.basecolor}"`);
  node(3, "TextureSample", 0, 0, `SamplerType "Linear" Texture "${tex.ORM}"`);
  node(4, "TextureSample", 0, 300, `SamplerType "Normal" Texture "${tex.normal}"`);
  // the planet master's rim parameters, at UE's defaults (0: no rim): the haze is the atmosphere shell's
  node(5, "VectorParameter", 300, -650, `Default "0 0 0 0" Name "AtmosphereInnerColor"`);
  node(6, "VectorParameter", 300, -500, `Default "0 0 0 0" Name "AtmosphereOuterColor"`);
  node(7, "Fresnel", 300, -350, `Exponent "5" BaseReflect "0.01"`);
  node(8, "Lerp", 600, -450);
  link(5, 0, 8, 0); link(6, 0, 8, 1); link(7, 0, 8, 2);
  let emissiveOut = [8, 0];
  if (tex.Emissive) { // lava glow: Emissive x EmissiveGlow, added to the rim
    node(9, "TextureSample", 0, 600, `SamplerType "Color" Texture "${tex.Emissive}"`);
    node(10, "ScalarParameter", 300, 750, `Name "EmissiveGlow" Default "${(+o.glow >= 0 ? +o.glow : 1).toFixed(3)}"`);
    node(11, "Multiply", 600, 650);
    node(12, "Add", 900, -100);
    link(9, 0, 11, 0); link(10, 0, 11, 1);
    link(8, 0, 12, 0); link(11, 0, 12, 1);
    emissiveOut = [12, 0];
  }
  let baseOut = [2, 0];
  if (tex.Clouds && o.clouds) {
    node(13, "Panner", -300, -800, `SpeedX "${(+o.cloudSpeed || 0).toFixed(5)}" SpeedY "0"`);
    node(14, "TextureSample", 0, -800, `SamplerType "Linear" Texture "${tex.Clouds}"`);
    node(15, "ScalarParameter", 0, -950, `Name "CloudOpacity" Default "${(+o.cloudOpacity >= 0 ? +o.cloudOpacity : 0.9).toFixed(3)}"`);
    node(16, "Multiply", 300, -850);
    node(17, "OneMinus", 600, -850);
    node(18, "Multiply", 900, -300);
    node(20, "Max", 150, -800); node(21, "Max", 225, -800);   // how much cloud: the largest channel of the coloured map
    link(14, 1, 20, 0); link(14, 2, 20, 1); link(20, 0, 21, 0); link(14, 3, 21, 1);
    link(13, 0, 14, 0); link(21, 0, 16, 0); link(15, 0, 16, 1); link(16, 0, 17, 0);
    link(2, 0, 18, 0); link(17, 0, 18, 1);
    baseOut = [18, 0];
    if (tex.Emissive) { node(19, "Multiply", 900, 100); link(emissiveOut[0], emissiveOut[1], 19, 0); link(17, 0, 19, 1); emissiveOut = [19, 0]; }
  }
  link(baseOut[0], baseOut[1], 1, 0);   // Base Color
  link(3, 3, 1, 1);                     // Metallic <- ORM.B
  link(3, 2, 1, 2);                     // Roughness <- ORM.G
  link(emissiveOut[0], emissiveOut[1], 1, 3);
  link(4, 0, 1, 6);                     // Normal
  return MAT_HEADER(`Generated planet ${name}: basecolor, ORM (G roughness, B metallic) and normal` +
    (tex.Emissive ? ", emissive x EmissiveGlow" : "") + (tex.Clouds && o.clouds ? ", dark under the clouds" : "") +
    (hasAtmosphere(tex, o) ? `. Its haze and clouds: ${name}${ATMO_SUFFIX}.hbmat` : "") + ".") + lines.join("\n") + "\nendgraph\n";
}

// ---------- the atmosphere: haze and clouds on one shell round the planet ----------
// After UE's BP_Planet / M_Atmosphere (Space_Scene): a second sphere a little larger than the planet, unlit and additive, whose
// haze is as thick as the air the view ray passes through (so it glows at the limb and fades to nothing at the
// shell's edge), with the clouds drifting inside it. Unlit, so the star's direction comes in as a parameter, as UE's
// "Light Vector" does: the game sets LightVector (its star) and SunVector (the level's sun): xyz towards the light,
// w its power. Galaxy.cpp's kAtmosphereShell must be this scale: the graph works out the ground from it.
const ATMO_SHELL = 1.05;
const ATMO_SUFFIX = "_Atmosphere";
const hazeOf = (opt) => (opt || {}).haze === false ? 0 : Math.max(0, +(opt || {}).atmosphere || 0) * Math.max(0, +((opt || {}).air ?? 1) || 0);
const hasAtmosphere = (tex, opt) => hazeOf(opt) > 0 || !!(tex.Clouds && (opt || {}).clouds);

// opt: { haze (false: none), atmosphere (0..: how thick), air (x that: the planet's own air, 0 for an airless one), atmoHeight (0..1 of the shell), atmoColor [r,g,b] 0..1 linear,
//        clouds (bool), cloudOpacity, cloudSpeed, cloudColor (x the map's own colours), cloudTint (false: only the map's amounts) }
function atmosphereText(name, tex, opt) {
  const o = opt || {};
  const nodes = [], links = [];
  let last = 1;
  nodes.push(`node 1 Output 2400.0 0.0`);
  // a node with its inputs: a number becomes a Constant, [id, pin] or an id a link; returns the id
  const add = (type, params, ...inputs) => {
    const src = inputs.map((v) => (v && typeof v === "object" && "k" in v ? add("Constant", `R "${v.k}"`) : v));
    const id = ++last;
    nodes.push(`node ${id} ${type} ${(((id - 2) % 12) * 200 - 200).toFixed(1)} ${(Math.floor((id - 2) / 12) * 180 - 900).toFixed(1)}` + (params ? " " + params : ""));
    src.forEach((v, pin) => { if (v != null) links.push(`link ${Array.isArray(v) ? v.join(" ") : v + " 0"} ${id} ${pin}`); });
    return id;
  };
  const k = (v) => ({ k: (+v).toFixed(5) });
  const mul = (a, b) => add("Multiply", "", a, b), plus = (a, b) => add("Add", "", a, b), minus = (a, b) => add("Subtract", "", a, b);
  const sat = (a) => add("Saturate", "", a), sqrt = (a) => add("Power", "", a, k(0.5)), inv = (a) => add("OneMinus", "", a);
  const smooth = (lo, hi, v) => add("SmoothStep", "", k(lo), k(hi), v);
  const colour = (c) => add("Constant3Vector", `RGB "${c.map((v) => (+v).toFixed(4)).join(" ")}"`);

  // The view ray through the shell (radius 1; the ground's is g): how far from the centre it passes, how much of it
  // is in the air (it stops at the ground), and how thin the air is where it passes lowest.
  const g = 1 / ATMO_SHELL, g2 = g * g, limb = Math.sqrt(1 - g2);
  const N = add("PixelNormalWS"), V = add("CameraVector");
  const mu = sat(add("Dot", "", N, V));
  const b2 = inv(mul(mu, mu));                                             // the ray's closest distance, squared
  const space = add("Step", "", k(g2), b2);                                // 1 where the ray misses the ground
  const chord = minus(mul(mu, plus(k(1), space)), sqrt(add("Max", "", minus(k(g2), b2), k(0))));
  const height = Math.min(1, Math.max(0.05, +(o.atmoHeight ?? 0.5)));
  const low = mul(add("Max", "", minus(sqrt(b2), k(g)), k(0)), k(-2 / (height * (1 - g))));
  const air = mul(add("Power", "", mul(chord, k(1 / limb)), k(1.6)), add("Power", "", k(Math.E), low));
  const strength = add("ScalarParameter", `Name "HazeDensity" Default "${hazeOf(o).toFixed(3)}"`);
  const haze = inv(add("Power", "", k(Math.E), mul(mul(air, strength), k(-1))));  // 1 - exp(-air)

  // The lights: haze reddens at the terminator and carries on a little past it, and flares towards the light.
  const ac = o.atmoColor || [0.45, 0.65, 1.0];
  const day = colour(ac), dusk = colour([1.0, 0.42, 0.18].map((c, i) => c * 0.75 + ac[i] * 0.25));
  const lights = [["LightVector", "0.55 0.25 0.8 5"], ["SunVector", "0 1 0 0"]].map(([n, d], i) => {
    const L = add("VectorParameter", `Name "${n}" Default "${d}"`);
    const power = mul([L, 4], add("Constant3Vector", `RGB "${i ? "0.3183 0.3024 0.2706" : "0.3183 0.2928 0.2546"}"`)); // light colour / pi
    const ndl = add("Dot", "", N, [L, 0]), vdl = add("Dot", "", V, [L, 0]);
    const phase = mul(plus(mul(vdl, vdl), k(1)), k(0.75));
    const flare = plus(mul(add("Power", "", sat(mul(vdl, k(-1))), k(25)), k(4)), k(1));
    const tint = add("Lerp", "", dusk, day, smooth(-0.05, 0.28, ndl));
    return { haze: mul(mul(tint, power), mul(smooth(-0.22, 0.3, ndl), mul(phase, flare))), cloud: mul(power, sat(ndl)) };
  });
  const hazeLight = plus(lights[0].haze, lights[1].haze);
  let light = mul(hazeLight, haze);

  // The clouds, under the haze: they lie low, so they end just above the ground's edge, and turn round the planet.
  if (tex.Clouds && o.clouds) {
    const pan = add("Panner", `SpeedX "${(+o.cloudSpeed || 0).toFixed(5)}" SpeedY "0"`);
    const map = add("TextureSample", `SamplerType "Linear" Texture "${tex.Clouds}"`, pan);
    const amount = add("ScalarParameter", `Name "CloudOpacity" Default "${(+o.cloudOpacity >= 0 ? +o.cloudOpacity : 0.9).toFixed(3)}"`);
    const low2 = inv(smooth(g2, g2 + (1 - g2) * 0.15, b2));
    // the map is the clouds' colour x their amount (its largest channel)
    const cover = o.cloudTint === false ? add("Max", "", add("Max", "", [map, 1], [map, 2]), [map, 3]) : [map, 0];
    const cloud = mul(mul(cover, amount), low2);
    const seen = mul(cloud, inv(haze));                                    // what the haze in front lets through
    const lit = mul(colour(o.cloudColor || [0.88, 0.88, 0.88]), plus(lights[0].cloud, lights[1].cloud));
    light = plus(light, mul(lit, seen));
  }
  // Additive, as M_Atmosphere is (the engine doesn't pass a graph's Opacity on to a Transparent material's blending)
  links.push(`link ${light} 0 1 3`);                                       // Emissive
  return MAT_HEADER(`Atmosphere of generated planet ${name}: haze` + (tex.Clouds && o.clouds ? " and drifting clouds" : "") +
    `, for a sphere ${ATMO_SHELL} x the planet's.`, { blend: "Additive", unlit: true, color: "0 0 0" }) + nodes.concat(links).join("\n") + "\nendgraph\n";
}

// ---------- levels: the lighting the preview renders with ----------
// A level's Environment, PostProcessSettings and Sky lines (flecs script: `  Name: {key: value, ...}`), from
// Content/*.flecs. Only levels with an Environment are listed: those are the ones that light anything.
function parseFlecsObject(body) {
  const o = {};
  const re = /(\w+)\s*:\s*("(?:[^"\\]|\\.)*"|[^,}]+)/g;
  let m;
  while ((m = re.exec(body))) {
    const raw = m[2].trim();
    o[m[1]] = raw.startsWith('"') ? JSON.parse(raw) : raw === "true" ? true : raw === "false" ? false : isFinite(+raw) ? +raw : raw;
  }
  return o;
}
function readLevels(dir) {
  const content = path.join(dir, "Content");
  let files = [];
  try { files = fs.readdirSync(content).filter((f) => f.toLowerCase().endsWith(".flecs")); } catch (e) { return []; }
  const out = [];
  for (const f of files.sort()) {
    let text;
    try { text = fs.readFileSync(path.join(content, f), "utf8"); } catch (e) { continue; }
    const grab = (name) => { const m = new RegExp("^\\s*" + name + "\\s*:\\s*\\{([^\\n]*)\\}\\s*$", "m").exec(text); return m ? parseFlecsObject(m[1]) : null; };
    const env = grab("Environment");
    if (!env) continue;
    out.push({ name: f.replace(/\.flecs$/i, ""), env, post: grab("PostProcessSettings"), sky: grab("Sky") });
  }
  return out;
}

// The star's point light as the game sets it (Source/<module>/Galaxy/Galaxy.cpp: light.r/g/b, light.power), so the
// preview follows the game's code; null when the project has no such source.
function readStarLight(dir) {
  let src;
  try {
    const mod = fs.readdirSync(path.join(dir, "Source")).find((d) => exists(path.join(dir, "Source", d, "Galaxy", "Galaxy.cpp")));
    if (!mod) return null;
    src = fs.readFileSync(path.join(dir, "Source", mod, "Galaxy", "Galaxy.cpp"), "utf8");
  } catch (e) { return null; }
  const i = src.indexOf("PointLight light;");
  if (i < 0) return null;
  const block = src.slice(i, i + 1500);
  const f = (k) => { const m = new RegExp("light\\." + k + "\\s*=\\s*([0-9.]+)f?\\s*;").exec(block); return m ? +m[1] : null; };
  const power = f("power"), r = f("r"), g = f("g"), b = f("b");
  return power == null ? null : { power, color: [r ?? 1, g ?? 1, b ?? 1] };
}

// ---------- writing ----------
// files: { basecolor, normal, ORM, Emissive?, Clouds? } -> absolute paths already written in texDir
function writeMaterial(dir, name, texRels, opt) {
  const rel = `${MAT_DIR}/${name}.hbmat`, abs = absAsset(dir, rel);
  const existed = exists(abs);
  if (existed) backup(dir, abs);
  writeText(abs, materialText(name, texRels, opt));
  // its atmosphere beside it; one left from an earlier export of this name goes when this planet has none
  const airRel = `${MAT_DIR}/${name}${ATMO_SUFFIX}.hbmat`, airAbs = absAsset(dir, airRel), air = hasAtmosphere(texRels, opt);
  if (exists(airAbs)) backup(dir, airAbs);
  if (air) writeText(airAbs, atmosphereText(name, texRels, opt));
  else for (const f of [airAbs, airAbs + ".hbid"]) if (exists(f)) fs.unlinkSync(f);
  return { rel, existed, atmosphere: air ? airRel : "" };
}

function setTypeMaterial(dir, typeRel, materialRel) {
  const abs = absAsset(dir, typeRel);
  const text = fs.readFileSync(abs, "utf8");
  const d = splitData(text);
  needType(d, PLANET_TYPE, typeRel, "planet type");
  if (!exists(absAsset(dir, materialRel))) throw new Error("No material " + materialRel);
  const b = backup(dir, abs);
  writeText(abs, setField(text, "Material", jsonStr(materialRel), d.bodyStart));
  return { rel: typeRel, backup: b };
}

// t: { name, file?, describe, template (type rel), material, scaleMin, scaleMax, hazard, canBeMoon, overwrite }
// The file a new type gets: <Name>_Type.hbdata (from the file name given, else the type name).
function typeFileFor(t) {
  const stem = safeName(String(t.file || "").replace(/\.hbdata$/i, "") || t.name, "Planet");
  return stem + (/_Type$/i.test(stem) ? "" : "_Type") + ".hbdata";
}
function checkNewType(dir, t) {
  if (!String(t.name || "").trim()) throw new Error("The new planet type needs a name");
  const rel = `${TYPES_DIR}/${typeFileFor(t)}`;
  if (exists(absAsset(dir, rel)) && !t.overwrite) { const e = new Error(`${rel} already exists`); e.code = "EXISTS"; e.rel = rel; throw e; }
  return rel;
}

function createType(dir, t) {
  const name = String(t.name || "").trim();
  const rel = checkNewType(dir, t), file = typeFileFor(t), abs = absAsset(dir, rel);
  const tplRel = t.template || `${TYPES_DIR}/Terrain_Type.hbdata`;
  const tplText = fs.readFileSync(absAsset(dir, tplRel), "utf8");
  const tpl = splitData(tplText);
  needType(tpl, PLANET_TYPE, tplRel, "planet type");
  if (t.material && !exists(absAsset(dir, t.material))) throw new Error("No material " + t.material);
  let body = tplText.slice(tplText.search(/^type\s*=/m));
  const at = body.search(/\{/);
  const set = (k, lit) => { body = setField(body, k, lit, at); };
  set("Name", jsonStr(name));
  if (t.describe != null) set("Description", jsonStr(t.describe));
  if (t.material) set("Material", jsonStr(t.material));
  if (t.canBeMoon != null) set("CanBeMoon", t.canBeMoon ? "true" : "false");
  if (t.hazard != null && t.hazard !== "") set("BaseHazard", jsonInt(t.hazard));
  if (t.scaleMin != null && t.scaleMax != null && t.scaleMin !== "" && t.scaleMax !== "") {
    set("ScaleMin", jsonFloat(Math.min(+t.scaleMin, +t.scaleMax)));
    set("ScaleMax", jsonFloat(Math.max(+t.scaleMin, +t.scaleMax)));
  }
  splitData(body); // still valid
  const head = `# Hyperborea data asset (PlanetType), made by the Derelict Empires Planet Studio from ${path.basename(tplRel)}.\n` +
    "# Edit it in the editor or by hand.\n";
  if (exists(abs)) backup(dir, abs);
  writeText(abs, head + body);
  return { rel, file };
}

// Sets a planet type's Weight in themes: changes [{ theme (rel), weight (number, or null/0 to take it out) }].
// A type listed more than once in a theme becomes one entry.
function setThemeWeights(dir, typeRel, changes) {
  const done = [];
  for (const c of changes || []) {
    const abs = absAsset(dir, c.theme);
    const text = fs.readFileSync(abs, "utf8");
    const d = splitData(text);
    needType(d, THEME_TYPE, c.theme, "theme");
    const json = d.json;
    const list = Array.isArray(json.Planets) ? json.Planets : [];
    const others = [], mine = [];
    list.forEach((e, i) => (e && e.PlanetType === typeRel ? mine : others).push(i));
    const want = c.weight == null || +c.weight <= 0 ? null : +c.weight;
    if (!mine.length && want == null) continue;
    // rewrite only the Planets array, re-emitting the entries that aren't ours from their own text
    const key = text.indexOf('"Planets"', d.bodyStart);
    const entriesText = [];
    let arrStart = -1, arrEnd = -1, indent = "    ";
    if (key >= 0) {
      arrStart = text.indexOf("[", key);
      arrEnd = matchClose(text, arrStart);
      const inner = text.slice(arrStart + 1, arrEnd);
      const spans = topLevelSpans(inner);
      const firstLine = /\n([ \t]*)\{/.exec(inner);
      if (firstLine) indent = firstLine[1];
      spans.forEach((s, i) => { if (!mine.includes(i)) entriesText.push(inner.slice(s[0], s[1])); });
    }
    const outer = indent.length >= 2 ? indent.slice(2) : "";
    if (want != null) {
      entriesText.push(`{\n${indent}  "PlanetType": ${jsonStr(typeRel)},\n${indent}  "Weight": ${jsonFloat(want)}\n${indent}}`);
    }
    const arr = entriesText.length ? "[\n" + entriesText.map((e) => indent + e).join(",\n") + "\n" + outer + "]" : "[]";
    let out;
    if (key >= 0) out = text.slice(0, arrStart) + arr + text.slice(arrEnd + 1);
    else {
      const brace = text.indexOf("{", d.bodyStart);
      out = text.slice(0, brace + 1) + `\n  "Planets": ${arr},` + text.slice(brace + 1);
    }
    splitData(out); // still valid
    backup(dir, abs);
    writeText(abs, out);
    done.push({ theme: c.theme, weight: want });
  }
  return done;
}
function matchClose(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++; continue; }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") { if (--depth === 0) return i; }
  }
  throw new Error("unbalanced JSON");
}
function topLevelSpans(inner) {
  const spans = [];
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === "{" || c === "[") { const e = matchClose(inner, i); spans.push([i, e + 1]); i = e; }
    else if (c === '"') { let j = i + 1; for (; j < inner.length && inner[j] !== '"'; j++) if (inner[j] === "\\") j++; spans.push([i, j + 1]); i = j; }
    else if (/[-\d tfn]/.test(c) && !/\s/.test(c)) { const m = /^[^,\]\s]+/.exec(inner.slice(i)); spans.push([i, i + m[0].length]); i += m[0].length - 1; }
  }
  return spans;
}

module.exports = {
  TYPES_DIR, THEMES_DIR, TEX_DIR, MAT_DIR, COLONY_DIR,
  resolveProject, guessProject, assetsOf, absAsset, toRel, info, readTypes, readThemes, readGenerated, terrainList,
  safeName, materialText, atmosphereText, hasAtmosphere, ATMO_SHELL, ATMO_SUFFIX, readLevels, readStarLight, parseFlecsObject, writeMaterial, setTypeMaterial, createType, checkNewType, typeFileFor, setThemeWeights, splitData, backup, exists,
  readData, setField, matchClose, writeText, listFiles, walk, jsonStr, jsonFloat, // terrain.js
};

// The Hyperborea export, against a scratch copy of the project's planet types, themes and planet materials
// (the real project is only read). Checks the files the game and editor will read.
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Pool } = require("../engine/pool");
const { createApi } = require("../api");
const hb = require("../hyperborea");
const images = require("../engine/images");
const pr = require("../app/presets.json");

const REAL = path.resolve(__dirname, "../../../Derelict_Empires_Hyperborea/Derelict_Empires");
const preset = (n, seed, x) => Object.assign(JSON.parse(JSON.stringify(pr.defaults)), JSON.parse(JSON.stringify(pr.presets[n])), { seed }, x || {});
let n = 0;
const ok = (m) => { n++; console.log("ok  " + m); };

function copyDir(from, to, filter = () => true) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b, filter); else if (filter(e.name)) fs.copyFileSync(a, b);
  }
}
// what the engine's MaterialGraphIO::parseLine accepts, and the links it needs
function parseMat(text) {
  const nodes = new Map(), links = [];
  let inGraph = false;
  for (const line of text.split(/\r?\n/)) {
    const t = line.match(/"[^"]*"|\S+/g) || [];
    if (!t.length || t[0].startsWith("#")) continue;
    if (t[0] === "graph") { inGraph = true; continue; }
    if (t[0] === "endgraph") { inGraph = false; continue; }
    if (!inGraph) continue;
    if (t[0] === "node") {
      assert.ok(t.length >= 5 && (t.length - 5) % 2 === 0, "node line: " + line);
      const params = {};
      for (let i = 5; i + 1 < t.length; i += 2) params[t[i]] = t[i + 1].replace(/^"|"$/g, "");
      nodes.set(+t[1], { type: t[2], params });
    } else if (t[0] === "link") links.push(t.slice(1, 5).map(Number));
  }
  for (const [a, , b] of links) assert.ok(nodes.has(a) && nodes.has(b), "link to a missing node");
  return { nodes, links };
}

(async () => {
  if (!fs.existsSync(REAL)) { console.log("skipped: no Hyperborea project at " + REAL); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr-hb-"));
  const proj = path.join(root, "Proj");
  const A = path.join(proj, "Content", "assets");
  fs.mkdirSync(A, { recursive: true });
  fs.writeFileSync(path.join(proj, "Proj.hbproject"), "name Proj\n");
  const realA = path.join(REAL, "Content", "assets");
  copyDir(path.join(realA, hb.TYPES_DIR), path.join(A, hb.TYPES_DIR));
  copyDir(path.join(realA, hb.THEMES_DIR), path.join(A, hb.THEMES_DIR));
  copyDir(path.join(realA, "ue/Material/Planet_Material"), path.join(A, "ue/Material/Planet_Material"), (f) => f.endsWith(".hbmat"));
  copyDir(path.join(realA, "data/Colony_Management/Terrain"), path.join(A, "data/Colony_Management/Terrain"), (f) => f.endsWith(".hbdata"));
  const realBefore = fs.readFileSync(path.join(realA, hb.TYPES_DIR, "Terrain_Type.hbdata"), "utf8");

  const settings = { project: proj };
  const pool = new Pool(4);
  const api = createApi({ pool, settings, saveSettings: () => {}, appDir: path.join(__dirname, ".."), openPath: () => {} });
  try {
    // info
    const info = await api.call("/api/hb/info");
    assert.ok(info.ok && info.types.length >= 10 && info.themes.length >= 1);
    assert.deepStrictEqual([...info.types, ...info.themes].filter((t) => t.error).map((t) => t.rel + ": " + t.error), [], "every type and theme is read");
    const terrain = info.types.find((t) => t.file === "Terrain_Type.hbdata");
    assert.ok(terrain && terrain.name === "Terrain" && terrain.material === /"Material": "([^"]*)"/.exec(realBefore)[1]);
    ok(`info: ${info.types.length} types, ${info.themes.length} themes, ${info.materials.length} planet materials`);
    const pinfo = await api.call("/api/prov/info");
    assert.ok(pinfo.terrains.includes("/Game/Colony_Management/Terrain/DA_Terrain_Forests.DA_Terrain_Forests"));
    ok("province terrains come from the project");

    // 1) a lava planet into a new type, in a theme
    const theme = info.themes.find((t) => t.name === "ThemeTest") || info.themes[0];
    const r1 = await api.call("/api/hb/export", {
      params: preset("Lava Ocean", 4242), biome: "Lava Ocean", name: "Test Lava", width: 1024,
      material: { atmosphere: 0.5, atmoColor: [1, 0.4, 0.1], atmoHeight: 0.4, glow: 2, clouds: true },
      type: { mode: "create", name: "Molten World", describe: "Seas of fire.", template: `${hb.TYPES_DIR}/Volcanic_Type.hbdata`, scaleMin: 0.8, scaleMax: 1.5, hazard: 140, canBeMoon: false, themes: [{ theme: theme.rel, weight: 0.75 }] },
    });
    assert.strictEqual(r1.name, "Test_Lava");
    for (const k of ["basecolor", "normal", "ORM", "Emissive"]) assert.ok(r1.textures[k], "has " + k);
    const tga = images.decodeTGA(fs.readFileSync(path.join(A, r1.textures.basecolor)));
    assert.strictEqual(tga.W, 1024); assert.strictEqual(tga.H, 512);
    const pj = JSON.parse(fs.readFileSync(path.join(A, hb.TEX_DIR, "Test_Lava", "Test_Lava_params.json"), "utf8"));
    assert.strictEqual(pj.seed, 4242); assert.strictEqual(pj.biome, "Lava Ocean"); assert.strictEqual(pj.hyperborea.material.glow, 2);
    // the material
    const mat = parseMat(fs.readFileSync(path.join(A, r1.material), "utf8"));
    const types = [...mat.nodes.values()].map((x) => x.type);
    for (const t of ["Output", "TextureSample", "VectorParameter", "Fresnel", "Lerp", "ScalarParameter", "Multiply", "Add"]) assert.ok(types.includes(t), "material has " + t);
    for (const x of mat.nodes.values()) if (x.type === "TextureSample") assert.ok(fs.existsSync(path.join(A, x.params.Texture)), "texture exists: " + x.params.Texture);
    const intoOut = mat.links.filter((l) => l[2] === 1).map((l) => l[3]).sort();
    assert.deepStrictEqual(intoOut, [0, 1, 2, 3, 6], "Base, Metallic, Roughness, Emissive, Normal wired");
    const glow = [...mat.nodes.values()].find((x) => x.params.Name === "EmissiveGlow");
    assert.strictEqual(+glow.params.Default, 2);
    // its atmosphere: haze, no clouds (a lava planet has none)
    assert.strictEqual(r1.atmosphere, r1.material.replace(".hbmat", "_Atmosphere.hbmat"));
    const air = parseMat(fs.readFileSync(path.join(A, r1.atmosphere), "utf8"));
    assert.ok(![...air.nodes.values()].some((x) => x.type === "TextureSample") && [...air.nodes.values()].some((x) => x.params.Name === "LightVector"));
    assert.ok(!(await api.call("/api/hb/info")).materials.some((m) => m.rel === r1.atmosphere), "the atmosphere isn't offered as a planet's material");
    // the new type
    const typeAbs = path.join(A, r1.type.rel);
    const td = hb.splitData(fs.readFileSync(typeAbs, "utf8"));
    assert.strictEqual(td.type, "DE::PlanetType");
    const pt = td.json;
    assert.strictEqual(pt.Name, "Molten World"); assert.strictEqual(pt.Description, "Seas of fire.");
    assert.strictEqual(pt.Material, r1.material); assert.strictEqual(pt.CanBeMoon, false);
    assert.strictEqual(pt.BaseHazard, 140); assert.strictEqual(pt.ScaleMin, 0.8); assert.strictEqual(pt.ScaleMax, 1.5);
    const volc = hb.splitData(fs.readFileSync(path.join(A, hb.TYPES_DIR, "Volcanic_Type.hbdata"), "utf8")).json;
    // the rest comes from the template
    for (const k of ["TraitSet", "ResourceProfile", "ProvinceProfile", "Mesh"]) assert.strictEqual(pt[k], volc[k], k);
    assert.strictEqual(path.basename(typeAbs), "Molten_World_Type.hbdata");
    // the theme
    const thAfter = hb.splitData(fs.readFileSync(path.join(A, theme.rel), "utf8")).json;
    const mine = thAfter.Planets.filter((e) => e.PlanetType === r1.type.rel);
    assert.strictEqual(mine.length, 1); assert.strictEqual(mine[0].Weight, 0.75);
    assert.strictEqual(thAfter.Planets.length, theme.planets.length + 1, "other entries kept");
    assert.deepStrictEqual(Object.keys(thAfter), Object.keys(hb.splitData(fs.readFileSync(path.join(realA, theme.rel), "utf8")).json), "theme keys kept");
    ok("export + new planet type (copied from Volcanic) + theme weight");

    // 2) the same name again: refused without overwrite; the type too
    await assert.rejects(api.call("/api/hb/export", { params: preset("Terrain", 1), name: "Test Lava", width: 1024 }), (e) => e.code === "EXISTS");
    await assert.rejects(api.call("/api/hb/export", { params: preset("Terrain", 1), name: "Other", width: 1024, type: { mode: "create", name: "Molten World" } }), (e) => e.code === "EXISTS");
    assert.ok(!fs.existsSync(path.join(A, hb.TEX_DIR, "Other")), "the type check runs before any texture is written");
    ok("existing planet / type: refused until confirmed, before generating");

    // 3) re-export as a planet without lava: the stale Emissive (and its .hbid) go, the material stops using it
    fs.writeFileSync(path.join(A, r1.textures.Emissive + ".hbid"), "id 1\n");
    const r2 = await api.call("/api/hb/export", { params: preset("Terrain", 5), name: "Test Lava", width: 1024, overwrite: true, material: { clouds: true, cloudOpacity: 0.5, cloudSpeed: 0.003 } });
    assert.ok(r2.replaced && !r2.textures.Emissive && r2.textures.Clouds);
    assert.ok(!fs.existsSync(path.join(A, r1.textures.Emissive)) && !fs.existsSync(path.join(A, r1.textures.Emissive + ".hbid")));
    const m2 = parseMat(fs.readFileSync(path.join(A, r2.material), "utf8"));
    const t2 = [...m2.nodes.values()];
    assert.ok(!t2.some((x) => x.params.Name === "EmissiveGlow"));
    assert.ok(t2.some((x) => x.type === "Panner" && +x.params.SpeedX === 0.003) && t2.some((x) => x.params.Name === "CloudOpacity"));
    const air2 = [...parseMat(fs.readFileSync(path.join(A, r2.atmosphere), "utf8")).nodes.values()];
    const pan = (l) => l.find((x) => x.type === "Panner").params.SpeedX;
    assert.strictEqual(pan(air2), pan(t2), "the clouds and their shade drift together");
    // no haze, no clouds: the atmosphere left from the last export goes
    fs.writeFileSync(path.join(A, r2.atmosphere + ".hbid"), "id 2\n");
    const r2b = await api.call("/api/hb/export", { params: preset("Terrain", 5), name: "Test Lava", width: 1024, overwrite: true, material: { atmosphere: 0, clouds: false } });
    assert.ok(!r2b.atmosphere && !fs.existsSync(path.join(A, r2.atmosphere)) && !fs.existsSync(path.join(A, r2.atmosphere + ".hbid")));
    ok("re-export: stale maps and atmosphere removed, materials follow (clouds drift, no emissive)");

    // 4) give an existing type the material; set its theme weight; take it out again
    const r3 = await api.call("/api/hb/export", { params: preset("Desert", 8), name: "Dune", width: 1024,
      type: { mode: "assign", type: `${hb.TYPES_DIR}/Desert_Type.hbdata`, themes: [{ theme: theme.rel, weight: 2.5 }] } });
    const desertTxt = fs.readFileSync(path.join(A, hb.TYPES_DIR, "Desert_Type.hbdata"), "utf8");
    assert.strictEqual(hb.splitData(desertTxt).json.Material, r3.material);
    const desertReal = fs.readFileSync(path.join(realA, hb.TYPES_DIR, "Desert_Type.hbdata"), "utf8");
    assert.strictEqual(desertTxt.replace(/"Material": "[^"]*"/, ""), desertReal.replace(/"Material": "[^"]*"/, ""), "only Material changed");
    let th = hb.splitData(fs.readFileSync(path.join(A, theme.rel), "utf8")).json;
    assert.deepStrictEqual(th.Planets.filter((e) => e.PlanetType.endsWith("Desert_Type.hbdata")).map((e) => e.Weight), [2.5]);
    await api.call("/api/hb/setThemes", { type: `${hb.TYPES_DIR}/Desert_Type.hbdata`, themes: [{ theme: theme.rel, weight: null }] });
    th = hb.splitData(fs.readFileSync(path.join(A, theme.rel), "utf8")).json;
    assert.ok(!th.Planets.some((e) => e.PlanetType.endsWith("Desert_Type.hbdata")));
    const backups = path.join(proj, "Saved", "PlanetStudio", "backups");
    const bk = fs.readdirSync(backups);
    assert.ok(bk.length >= 1);
    const bkDesert = path.join(backups, bk[0], hb.TYPES_DIR.split("/").join(path.sep), "Desert_Type.hbdata");
    assert.strictEqual(fs.readFileSync(bkDesert, "utf8"), desertReal, "backup is the original");
    ok("existing type gets the material (one field changed), theme weight set and removed, backups taken");

    // 5) the library
    const info2 = await api.call("/api/hb/info");
    const g = info2.generated.find((x) => x.name === "Test_Lava");
    assert.ok(g && g.params && g.material && g.usedBy.includes(r1.type.rel));
    const th2 = await api.call("/api/hb/thumb", { folder: g.folder });
    assert.ok(th2.data.startsWith("data:image/png;base64,"));
    assert.ok(info2.types.find((t) => t.rel === r1.type.rel).generated);
    ok("library: generated planets, which types use them, thumbnails");

    // 6) files the editor saved, with its asset IDs in comments after the JSON: read, and the comments kept when written
    const ids = '\n# ---- Asset IDs (moved or renamed assets are found again by these; written by Hyperborea) ----\n# asset 6d0dcf3b8ae4ea09 "data/Some {Folder}/A.hbdata"\n';
    const withIds = (rel, nl) => { const f = path.join(A, rel), t = (fs.readFileSync(f, "utf8").split("\n# ---- Asset IDs")[0].trimEnd() + "\n" + ids).replace(/\r?\n/g, nl); fs.writeFileSync(f, t); return t; };
    for (const nl of ["\n", "\r\n"]) {
      const tail = ids.replace(/\n/g, nl), rel = `${hb.TYPES_DIR}/Water_Type.hbdata`, before = withIds(rel, nl), themeBefore = withIds(theme.rel, nl), read = (r) => fs.readFileSync(path.join(A, r), "utf8");
      assert.ok(!(await api.call("/api/hb/info")).types.find((t) => t.rel === rel).error);
      hb.setTypeMaterial(proj, rel, r3.material);
      assert.strictEqual(hb.splitData(read(rel)).json.Material, r3.material);
      assert.strictEqual(read(rel).replace(/"Material": "[^"]*"/, ""), before.replace(/"Material": "[^"]*"/, ""), "only Material changed");
      const made = hb.createType(proj, { name: "From Water", template: rel, material: r3.material, hazard: 7, overwrite: true });
      assert.strictEqual(hb.splitData(read(made.rel)).json.BaseHazard, 7); assert.ok(read(made.rel).endsWith(tail));
      hb.setThemeWeights(proj, made.rel, [{ theme: theme.rel, weight: 3 }]);
      assert.ok(hb.splitData(read(theme.rel)).json.Planets.some((e) => e.PlanetType === made.rel && e.Weight === 3) && read(theme.rel).endsWith(tail));
      hb.setThemeWeights(proj, made.rel, [{ theme: theme.rel, weight: null }]);
      assert.deepStrictEqual(hb.splitData(read(theme.rel)).json, hb.splitData(themeBefore).json);
    }
    assert.throws(() => hb.splitData('type = X\n{ "a": 1 }\nstray'), "anything else after the JSON is still an error");
    ok("the editor's asset ID comments: read, and kept when a type or theme is written");

    // the real project was only read
    assert.strictEqual(fs.readFileSync(path.join(realA, hb.TYPES_DIR, "Terrain_Type.hbdata"), "utf8"), realBefore);
    assert.ok(!fs.existsSync(path.join(realA, hb.TEX_DIR, "Test_Lava")));
  } finally {
    pool.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\nhyperborea: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });

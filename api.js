// Everything the window asks for, by the Go server's endpoint names (so the UI kept its calls), plus the
// Hyperborea ones. Plain Node: main.js wires it to IPC, the tests call it directly.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { normalizeParams } = require("./engine/gen");
const images = require("./engine/images");
const colony = require("./colony");
const hb = require("./hyperborea");
const ue = require("./ue");

// params.json in the Go struct's field order (Go's json.MarshalIndent), plus this app's extras at the end
const PARAM_ORDER = ["seed", "style", "scale", "octaves", "warp", "ridged", "detail", "water", "liquid", "lavaCrust", "lavaFlow", "lavaGlow",
  "shoreGlow", "iceCap", "iceRagged", "snowLine", "craters", "craterSize", "lava", "lavaScale", "bands", "turbulence", "storms", "colorVar",
  "land", "shallow", "deep", "ice", "lavaCol", "hue", "sat", "bright", "normalStrength", "normalOpenGL", "bake", "normalBlur", "microNormal",
  "aoStrength", "roughLand", "roughWater", "roughIce", "roughVar", "contrast", "erosion", "climate", "slopeRock", "relief", "hillshade",
  "clouds", "cloudScale", "cloudSwirl"];
function paramsJSON(params, extra) {
  const p = normalizeParams(params), o = {};
  for (const k of PARAM_ORDER) o[k] = p[k];
  Object.assign(o, extra || {});
  return JSON.stringify(o, null, 2);
}

const copyOut = (a) => (a ? new Uint8Array(a) : null); // off the shared memory, for IPC

function createApi({ pool, settings, saveSettings, appDir, openPath, log = () => {} }) {
  const presetsPath = path.join(appDir, "app", "presets.json");

  function defaultOutDir() {
    if (settings.outDir) return settings.outDir;
    // the Go exe's folder was Cellestial Bodies/planet: keep writing to its textures/Generated if it's there
    let d = appDir;
    for (let i = 0; i < 8; i++) {
      const t = path.join(d, "Cellestial Bodies", "planet", "textures");
      if (hb.exists(t)) return path.join(t, "Generated");
      const up = path.dirname(d); if (up === d) break; d = up;
    }
    return path.join(os.homedir(), "Documents", "Derelict Empires Planets");
  }
  function project() {
    const p = hb.resolveProject(settings.project);
    if (p) return p;
    const g = hb.guessProject(appDir);
    if (g) { settings.project = g; saveSettings(); }
    return g;
  }

  // Generates at W x W/2 and writes the maps into dir/<name>_<map>.<ext>; returns what it wrote.
  async function exportTo(dir, name, params, W, format, { forceEmissive = false, extra = null, clouds = true } = {}) {
    const t0 = Date.now();
    fs.mkdirSync(dir, { recursive: true });
    const m = await pool.generate(params, W, W / 2);
    const ext = format === "png" ? ".png" : ".tga";
    const maps = [["basecolor", m.base], ["normal", m.normal], ["ORM", m.orm]];
    if (m.hasClouds && clouds) maps.push(["Clouds", m.clouds]);
    if (m.hasEmissive || forceEmissive) maps.push(["Emissive", m.emissive]);
    const files = {};
    for (const [suffix, buf] of maps) {
      const f = `${name}_${suffix}${ext}`;
      (ext === ".png" ? images.writePNG : images.writeTGA)(path.join(dir, f), m.W, m.H, buf);
      files[suffix] = f;
    }
    fs.writeFileSync(path.join(dir, `${name}_params.json`), paramsJSON(params, extra));
    log(`Exported ${dir} (${m.W}x${m.H}) in ${Date.now() - t0} ms`);
    return { dir, name, files, ms: Date.now() - t0, hasEmissive: m.hasEmissive, hasClouds: m.hasClouds, W: m.W, H: m.H };
  }
  const sizeOf = (w) => ([1024, 2048, 4096, 8192].includes(+w) ? +w : 2048);
  const nameOf = (n, params) => hb.safeName(n, `Planet_${normalizeParams(params).seed}`);

  // the generic export (Export textures, Batch, Send to UE5): <Folder>/<Name>/
  async function doExport(req, forceEmissive) {
    const name = nameOf(req.name, req.params);
    const outDir = String(req.outDir || "").trim() || defaultOutDir();
    const r = await exportTo(path.join(outDir, name), name, req.params, sizeOf(req.width), req.format, { forceEmissive, extra: req.extra });
    return { dir: r.dir, name, files: Object.values(r.files), map: r.files, ms: r.ms };
  }

  // ---- Hyperborea ----
  async function hbExport(req) {
    const dir = project();
    if (!dir) throw new Error("No Hyperborea project: pick one in the Hyperborea tab");
    const name = nameOf(req.name, req.params);
    const assets = hb.assetsOf(dir);
    const t = req.type || {};
    // what would stop the type step: found before spending seconds on the textures
    if (t.mode === "create") hb.checkNewType(dir, t);
    if (t.mode === "assign" && !(t.type && hb.exists(hb.absAsset(dir, t.type)))) throw new Error("No planet type " + (t.type || "chosen"));
    const texRel = `${hb.TEX_DIR}/${name}`, texAbs = hb.absAsset(dir, texRel);
    const replaced = hb.exists(texAbs);
    if (replaced && !req.overwrite) { const e = new Error(`${texRel} already exists`); e.code = "EXISTS"; throw e; }
    const mat = req.material || {};
    const params = Object.assign({}, req.params, { normalOpenGL: false }); // Hyperborea, like Unreal: DirectX normals
    const r = await exportTo(texAbs, name, params, sizeOf(req.width), "tga", {
      extra: { biome: req.biome || "", hyperborea: { material: mat, size: sizeOf(req.width) } },
      clouds: true,
    });
    // remove maps a previous export of this name had and this one doesn't (e.g. lava gone): the material
    // must not point at a stale file
    for (const f of fs.readdirSync(texAbs)) {
      const known = Object.values(r.files).concat([`${name}_params.json`]);
      if (/\.(tga|png)$/i.test(f) && f.startsWith(name + "_") && !known.includes(f)) {
        fs.unlinkSync(path.join(texAbs, f));
        if (hb.exists(path.join(texAbs, f + ".hbid"))) fs.unlinkSync(path.join(texAbs, f + ".hbid")); // its asset id goes with it
      }
    }
    const texRels = {};
    for (const [k, f] of Object.entries(r.files)) texRels[k] = `${texRel}/${f}`;
    const out = { name, ms: r.ms, textures: texRels, replaced, hasEmissive: r.hasEmissive, hasClouds: r.hasClouds };
    if (req.makeMaterial !== false) out.material = hb.writeMaterial(dir, name, texRels, mat).rel;
    if (t.mode === "assign" && t.type && out.material) out.type = hb.setTypeMaterial(dir, t.type, out.material);
    if (t.mode === "create" && out.material) out.type = hb.createType(dir, Object.assign({}, t, { material: out.material }));
    if (out.type && t.themes && t.themes.length) out.themes = hb.setThemeWeights(dir, out.type.rel, t.themes);
    log(`Hyperborea: ${name} -> ${toRelSafe(assets, texAbs)}` + (out.material ? `, ${out.material}` : "") + (out.type ? `, ${out.type.rel}` : ""));
    return out;
  }
  const toRelSafe = (a, b) => hb.toRel(a, b);

  const thumbCache = new Map();
  function hbThumb(req) {
    const dir = project();
    if (!dir) throw new Error("no project");
    const folder = hb.absAsset(dir, req.folder);
    const name = path.basename(folder);
    const cand = [`${name}_basecolor.tga`, `${name}_basecolor.png`].map((f) => path.join(folder, f)).find(hb.exists);
    if (!cand) return { data: "" };
    const st = fs.statSync(cand), key = cand + "|" + st.mtimeMs;
    if (thumbCache.has(key)) return { data: thumbCache.get(key) };
    let W, H, rgba;
    if (cand.endsWith(".tga")) ({ W, H, rgba } = images.decodeTGA(fs.readFileSync(cand)));
    else return { data: "" }; // PNG thumbnails: the window can load the file itself
    const s = images.downscaleRGBA(W, H, rgba, 256);
    const data = "data:image/png;base64," + images.pngBuffer(s.W, s.H, s.rgb, 1).toString("base64");
    thumbCache.set(key, data);
    return { data };
  }

  const routes = {
    "/api/presets": () => JSON.parse(fs.readFileSync(presetsPath, "utf8")),
    "/api/info": () => ({ outDir: defaultOutDir(), cpus: pool.n, version: settings.version || "" }),
    "/api/setOutDir": (r) => { settings.outDir = String(r.dir || ""); saveSettings(); return { outDir: defaultOutDir() }; },

    "/api/generate": async (req) => {
      let W = +req.width;
      if (!(W >= 128 && W <= 2048)) W = 1024;
      const t0 = Date.now();
      const m = await pool.generate(req.params, W, W / 2);
      return { W: m.W, H: m.H, base: copyOut(m.base), normal: copyOut(m.normal), orm: copyOut(m.orm), emissive: copyOut(m.emissive),
        clouds: copyOut(m.clouds), hasEmissive: m.hasEmissive, hasClouds: m.hasClouds, ms: Date.now() - t0 };
    },
    "/api/export": (req) => doExport(req, false),
    "/api/open": (r) => { fs.mkdirSync(r.Dir, { recursive: true }); openPath(r.Dir); return {}; },

    "/api/ue/status": async (r) => {
      try { return { ok: true, info: await ue.uePython(+r.Port, ue.STATUS_PY) }; } catch (e) { return { ok: false, error: e.message }; }
    },
    "/api/ue/send": async (req) => {
      req.params = Object.assign({}, req.params, { normalOpenGL: false }); // Unreal = DirectX
      const ex = await doExport(req, true);
      const files = {};
      for (const k of ["basecolor", "normal", "ORM", "Emissive"]) if (ex.map[k]) files[k] = path.join(ex.dir, ex.map[k]);
      const t0 = Date.now();
      let out;
      try {
        out = await ue.uePython(+req.port, ue.importCode(files, { dest: String(req.dest || "").replace(/\/+$/, "") + "/" + ex.name, name: ex.name, master: req.master, apply: !!req.apply }));
      } catch (e) { throw new Error("Unreal: " + e.message); }
      return { dir: ex.dir, ue: out, ms: Date.now() - t0 };
    },

    // ---- provinces (colony import files of the Hyperborea project) ----
    "/api/prov/info": () => {
      const dir = project();
      const col = dir ? path.join(hb.assetsOf(dir), hb.COLONY_DIR) : "";
      return { project: dir || "", colonyDir: col && hb.exists(col) ? col : "", terrains: hb.terrainList(dir) };
    },
    "/api/prov/mask": async (req) => {
      let W = +req.width;
      if (!(W >= 128 && W <= 4096)) W = 512;
      const m = await pool.generate(req.params, W, W / 2);
      return { w: m.W, h: m.H, cls: Buffer.from(m.cls).toString("base64") };
    },
    "/api/prov/list": (r) => {
      let files = [];
      try { files = fs.readdirSync(r.Dir).filter((f) => f.toLowerCase().endsWith(".json")).map((f) => path.join(r.Dir, f)); } catch (e) { /* none */ }
      return { files };
    },
    "/api/prov/load": (r) => colony.loadProvinces(r.Path),
    "/api/prov/save": (r) => colony.saveProvinces(r.path, r.mode, r.data || {}),
    "/api/prov/png": (r) => {
      const b = Buffer.from(String(r.data).slice(String(r.data).indexOf(",") + 1), "base64");
      fs.mkdirSync(path.dirname(r.path), { recursive: true });
      fs.writeFileSync(r.path, b);
      return { path: r.path };
    },
    "/api/prov/image": (r) => {
      const p = String(r.Path || "").trim().replace(/^"|"$/g, "");
      if (/\.tga$/i.test(p)) {
        const { W, H, rgba } = images.decodeTGA(fs.readFileSync(p));
        const s = images.downscaleRGBA(W, H, rgba, 2048);
        return { data: "data:image/png;base64," + images.pngBuffer(s.W, s.H, s.rgb, 1).toString("base64") };
      }
      const mime = /\.jpe?g$/i.test(p) ? "image/jpeg" : "image/png"; // the window scales it
      return { data: `data:${mime};base64,` + fs.readFileSync(p).toString("base64") };
    },

    // ---- Hyperborea ----
    "/api/hb/info": () => Object.assign(hb.info(project()), { settingsProject: settings.project || "" }),
    "/api/hb/setProject": (r) => {
      const p = hb.resolveProject(r.path);
      if (!p) throw new Error("Not a Hyperborea project (no .hbproject with Content/assets): " + r.path);
      settings.project = p; saveSettings();
      return hb.info(p);
    },
    "/api/hb/export": (r) => hbExport(r),
    "/api/hb/setTypeMaterial": (r) => hb.setTypeMaterial(project(), r.type, r.material),
    "/api/hb/createType": (r) => hb.createType(project(), r),
    "/api/hb/setThemes": (r) => hb.setThemeWeights(project(), r.type, r.themes),
    "/api/hb/thumb": (r) => hbThumb(r),
    // the preview: the project's levels (their lighting) and the .hbmat an export of this planet would write
    "/api/hb/levels": () => { const dir = project(); return { levels: dir ? hb.readLevels(dir) : [], star: dir ? hb.readStarLight(dir) : null }; },
    "/api/hb/materialText": (r) => {
      const name = nameOf(r.name, r.params || {});
      const texRel = `${hb.TEX_DIR}/${name}`;
      const tex = { basecolor: `${texRel}/${name}_basecolor.tga`, normal: `${texRel}/${name}_normal.tga`, ORM: `${texRel}/${name}_ORM.tga` };
      if (r.emissive) tex.Emissive = `${texRel}/${name}_Emissive.tga`;
      if (r.clouds) tex.Clouds = `${texRel}/${name}_Clouds.tga`;
      return { text: hb.materialText(name, tex, r.material || {}), tex };
    },
    "/api/hb/open": (r) => { const dir = project(); openPath(r.rel ? hb.absAsset(dir, r.rel) : dir); return {}; },
  };

  async function call(route, body) {
    const fn = routes[route];
    if (!fn) throw new Error("no such call: " + route);
    return fn(body || {});
  }
  return { call, routes, project, defaultOutDir, hbExport, exportTo };
}

module.exports = { createApi, paramsJSON };

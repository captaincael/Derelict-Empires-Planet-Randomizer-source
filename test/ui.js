// Drives the real app with Playwright (borrowed from the Research Designer's node_modules): the layer editor
// (templates, seeds, layers, undo, painting on the 3D planet and the flat map, masks, .dplanet save and open),
// exports, Provinces, and an export to Hyperborea with a new planet type. It runs on its own profile and a scratch
// copy of the project's planet types, themes, materials and levels, so neither the user's settings nor the project change.
//   node test/ui.js [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
const hb = require("../hyperborea");
const images = require("../engine/images");

const REAL = path.resolve(__dirname, "../../../Derelict_Empires_Hyperborea/Derelict_Empires");
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pr-ui-"));
fs.mkdirSync(out, { recursive: true });

function copyDir(from, to, filter = () => true) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b, filter); else if (filter(e.name)) fs.copyFileSync(a, b);
  }
}
const check = (ok, what) => { if (!ok) throw new Error(what); console.log("ok:", what); };

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr-uiproj-"));
  const proj = path.join(root, "Proj"), A = path.join(proj, "Content", "assets"), realA = path.join(REAL, "Content", "assets");
  fs.mkdirSync(A, { recursive: true });
  fs.writeFileSync(path.join(proj, "Proj.hbproject"), "name Proj\n");
  copyDir(path.join(realA, hb.TYPES_DIR), path.join(A, hb.TYPES_DIR));
  copyDir(path.join(realA, hb.THEMES_DIR), path.join(A, hb.THEMES_DIR));
  copyDir(path.join(realA, "ue/Material/Planet_Material"), path.join(A, "ue/Material/Planet_Material"), (f) => f.endsWith(".hbmat"));
  copyDir(path.join(realA, hb.COLONY_DIR), path.join(A, hb.COLONY_DIR));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pr-profile-"));
  fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ project: proj, outDir: path.join(root, "out") }));

  const app = await pw._electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, "..")], env: Object.assign({}, process.env, { PR_USER_DATA: profile }) });
  const page = await app.firstWindow();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.setViewportSize({ width: 1680, height: 960 });
  const shot = async (n) => { await page.waitForTimeout(700); await page.screenshot({ path: path.join(out, n + ".png") }); console.log("shot", n); };
  const settle = () => page.waitForTimeout(400);
  // a planet's erosion comes from a worker, and changes the maps when it lands
  const eroded = async () => { await page.waitForFunction(() => Object.entries(window.LAYERS.doc.planets).every(([id, p]) => { const F = (window.LAYERS.composer.planetFields || new Map()).get(id); return !(p.erosion > 0) || (F && F.ero); }), null, { timeout: 40000 }); await settle(); };
  // a map of the composite at uv (bytes as stored: basecolor sRGB)
  const px = (uv, map = "base") => page.evaluate(([uv, map]) => {
    const c = window.LAYERS.composer; window.LAYERS.flush();
    const x = Math.floor(uv[0] * c.docW), y = Math.floor(uv[1] * c.docH);
    return Array.from(c.readRGBA(c.finals[map], x, y, 1, 1)).slice(0, 3);
  }, [uv, map]);
  const nLayers = () => page.evaluate(() => window.LAYERS.doc.layers.length);
  const at = (x, y) => page.evaluate(([x, y]) => window.pick3D({ clientX: x, clientY: y }), [x, y]);
  const drag = async (x0, y0, x1, y1, steps = 12) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up(); await settle(); };
  const magenta = (c) => c[0] > 200 && c[1] < 60 && c[2] > 200;
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps.base, null, { timeout: 30000 });
    const box = await page.locator("#gl").boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await eroded();
    await shot("01-start");
    check((await page.evaluate(() => window.LAYERS.template())) === "Planet: Earth-like" && (await nLayers()) === 5, "starts on the Earth-like planet");

    // templates and seeds
    check((await page.evaluate(() => window.LAYERS.TEMPLATES)).every((n) => n === "Blank" || n.startsWith("Planet: ")), "the templates are the planet presets and Blank");
    await page.selectOption("#tplSel", "Planet: Lava world");
    await page.click("#tplNew");
    await page.waitForFunction(() => window.LAYERS.template() === "Planet: Lava world");
    await page.waitForFunction(() => window.getMapsInfo().hasEmissive, null, { timeout: 10000 });
    check(true, "the lava world has emissive lava");
    await shot("02-lava-world");
    const seed0 = await page.evaluate(() => window.LAYERS.doc.seed);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press("Space");
    const seed1 = await page.evaluate(() => window.LAYERS.doc.seed);
    check(seed1 !== seed0 && (await page.inputValue("#name")) === `Planet_Lava_world_R${seed1}`, "Space gives new seeds and a new name");
    await page.keyboard.press("Control+z");
    check((await page.evaluate(() => window.LAYERS.doc.seed)) === seed0, "undo brings the seeds back");
    await page.keyboard.press("Control+Shift+z");
    check((await page.evaluate(() => window.LAYERS.doc.seed)) === seed1, "redo");

    // layers: add, the properties panel, undo
    await page.selectOption("#tplSel", "Planet: Earth-like"); await page.click("#tplNew");
    await page.waitForFunction(() => window.LAYERS.template() === "Planet: Earth-like");
    await eroded();
    const n0 = await nLayers();
    await page.click('[data-add="noise"]');
    check((await nLayers()) === n0 + 1 && (await page.evaluate(() => window.LAYERS._debug.selected().type)) === "noise", "add a noise layer above the selection");
    await page.click('#props .chans button:has-text("Height")');
    check(await page.evaluate(() => window.LAYERS._debug.selected().channels.height), "channel toggle");
    await page.selectOption("#props select >> nth=0", "multiply");
    check((await page.evaluate(() => window.LAYERS._debug.selected().blend)) === "multiply", "blend mode");
    await shot("03-noise-layer-props");
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
    check((await nLayers()) === n0, "three undos remove the layer again");
    await page.click("#lDup"); check((await nLayers()) === n0 + 1, "duplicate");
    await page.click("#lDel"); check((await nLayers()) === n0, "delete");

    // painting on the 3D planet: a paint layer, a magenta stroke, undo and redo
    await page.click('[data-add="paint"]');
    await page.evaluate(() => { const b = window.LAYERS.brush; Object.assign(b, { size: 6, hardness: 0.8, flow: 1, texture: 0, color: "#ff00ff" });
      b.channels = { color: true, height: false, rough: false, emissive: false, clouds: false }; window.LAYERS.setTool("brush"); });
    await page.click("#spin");   // spin off
    await drag(cx - 60, cy, cx + 60, cy);
    const uv3 = await at(cx, cy);
    let c = await px(uv3);
    check(magenta(c), "a brush stroke on the 3D planet paints the basecolor " + c);
    await shot("04-painted-3d");
    await page.keyboard.press("Control+z"); await settle();
    c = await px(uv3);
    check(!magenta(c), "undo removes the stroke " + c);
    await page.keyboard.press("Control+y"); await settle();
    c = await px(uv3);
    check(magenta(c), "redo puts it back " + c);
    // sculpt raises the height there: the normal map changes
    const pts = [[cx - 12, cy - 12], [cx, cy], [cx + 12, cy + 12]];
    const nBefore = []; for (const [x, y] of pts) nBefore.push((await px(await at(x, y), "normal")).join());
    await page.keyboard.press("o");
    await page.evaluate(() => Object.assign(window.LAYERS.brush, { size: 3, heightAmount: 0.2, flow: 1 }));
    await drag(cx - 20, cy - 20, cx + 20, cy + 20);
    const nAfter = []; for (const [x, y] of pts) nAfter.push((await px(await at(x, y), "normal")).join());
    check(nAfter.some((v, i) => v !== nBefore[i]), "sculpting changes the normal map");

    // painting on the flat map
    await page.click('#viewbar [data-map="base"]');
    await page.keyboard.press("b");
    await page.evaluate(() => { window.LAYERS.brush.color = "#00ff00"; window.LAYERS.brush.size = 4; });
    await drag(cx - 200, cy + 80, cx - 120, cy + 80);
    const uvf = await page.evaluate(([x, y]) => window.pickFlat({ clientX: x, clientY: y }), [cx - 160, cy + 80]);
    c = await px(uvf);
    check(c[1] > 200 && c[0] < 60 && c[2] < 60, "a stroke on the flat map paints there " + c);
    await shot("05-painted-flat");
    await page.click("#v3d");

    // a mask on a cloud layer (the planet's own clouds off): the brush hides the clouds where it paints
    await page.evaluate(() => { const L = window.LAYERS; L.doc.layers.find(l => l.type === "planetClouds").visible = false; L.addClouds(); const cl = L._debug.selected(); cl.params.bias = 0.6; L.selectLayer(cl.id); L.setTool("brush");
      Object.assign(L.brush, { maskHide: true, size: 12 }); L._debug.requestCompose(0); });
    await settle();
    const uvc = await at(cx, cy + 40);
    const before = (await px(uvc, "clouds"))[0];
    await drag(cx - 30, cy + 40, cx + 30, cy + 40);
    const after = (await px(uvc, "clouds"))[0];
    check(before > 150 && after < 40 && (await page.evaluate(() => window.LAYERS._debug.selected().mask.paint)), `painting on a layer's mask hides it (clouds ${before} -> ${after})`);
    await shot("06-mask");

    // save the document and open it again: the paint and the mask come back
    const docPath = path.join(root, "UITest.dplanet");
    await page.evaluate((p) => window.api("/api/doc/save", Object.assign({ path: p }, window.LAYERS.payload())), docPath);
    check(fs.existsSync(docPath), "saved a .dplanet");
    const saved = await nLayers();
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Desert"));
    await page.evaluate((p) => window.LAYERS.openPath(p), docPath);
    await settle();
    check((await nLayers()) === saved, "opened it with every layer");
    c = await px(uv3);
    check(magenta(c), "the painted pixels came back " + c);
    check((await px(uvc, "clouds"))[0] < 40, "the painted mask came back");
    check((await page.inputValue("#name")) === "UITest", "the name comes from the file");

    // export textures
    await page.fill("#name", "UITest_Plain");
    await page.click("#export");
    await page.waitForFunction(() => /UITest_Plain/.test(document.querySelector("#log").textContent), null, { timeout: 60000 });
    const plain = path.join(root, "out", "UITest_Plain");
    const files = fs.readdirSync(plain);
    console.log("plain export:", files.join(", "));
    check(["UITest_Plain_basecolor.tga", "UITest_Plain_normal.tga", "UITest_Plain_ORM.tga", "UITest_Plain_Clouds.tga", "UITest_Plain.dplanet"].every((f) => files.includes(f)), "export writes the maps and the document");
    const tga = images.decodeTGA(fs.readFileSync(path.join(plain, "UITest_Plain_basecolor.tga")));
    check(tga.W === 2048 && tga.H === 1024, "at the export size");
    const ex = Math.floor(uv3[0] * 2048), ey = Math.floor(uv3[1] * 1024), o = (ey * 2048 + ex) * 4;
    check(magenta([tga.rgba[o], tga.rgba[o + 1], tga.rgba[o + 2]]), "the exported basecolor has the paint where the preview does");

    // Provinces: land and sea from the layers' regions
    const reg = await page.evaluate(() => { const r = window.getRegions(256); const h = [0, 0, 0, 0, 0, 0, 0]; r.forEach(v => h[v]++); return h; });
    check(reg[0] > 1000 && reg[2] + reg[3] > 1000 && reg[4] + reg[6] > 100, "regions: land, water and ice " + reg);
    await page.click("#tabProv");
    await page.waitForTimeout(2500);
    await shot("07-provinces");

    // Hyperborea: a volcanic planet with a new planet type
    await page.click("#tabHb");
    await page.waitForFunction(() => document.querySelectorAll("#hbTypes .trow").length > 5);
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Lava world", 77));
    await page.waitForFunction(() => window.getMapsInfo().hasEmissive, null, { timeout: 10000 });
    await page.fill("#hbName", "UITest Volcano");
    await page.selectOption("#hbMode", "create");
    await page.fill("#hbTName", "Cinder World");
    await page.fill("#hbTDesc", "Made by the UI test.");
    await page.check('#hbThemes [data-th$="ThemeTest.hbdata"]');
    await shot("08-hyperborea-before");
    await page.click("#hbExport");
    await page.waitForFunction(() => /✔ UITest_Volcano|✖/.test(document.querySelector("#hbLog").textContent), null, { timeout: 90000 });
    const logText = await page.textContent("#hbLog");
    console.log("hb log:", logText.trim().split("\n")[0]);
    if (/✖/.test(logText)) throw new Error("export failed: " + logText);
    const gen = path.join(A, hb.TEX_DIR, "UITest_Volcano");
    check(["UITest_Volcano_Emissive.tga", "UITest_Volcano.dplanet"].every((f) => fs.existsSync(path.join(gen, f))), "the Hyperborea export has the emissive map and the document");
    const mat = fs.readFileSync(path.join(A, "ue/Material/Planet_Material/Generated/UITest_Volcano.hbmat"), "utf8");
    check(/EmissiveGlow/.test(mat), "the material glows");
    const t = hb.splitData(fs.readFileSync(path.join(A, hb.TYPES_DIR, "Cinder_World_Type.hbdata"), "utf8")).json;
    check(t.Material === "ue/Material/Planet_Material/Generated/UITest_Volcano.hbmat", "the new type uses it");
    const th = hb.splitData(fs.readFileSync(path.join(A, hb.THEMES_DIR, "ThemeTest.hbdata"), "utf8")).json;
    check(th.Planets.some((e) => e.PlanetType.endsWith("Cinder_World_Type.hbdata")), "and spawns in the theme");
    await page.waitForFunction(() => document.querySelector("#hbGen img"), null, { timeout: 15000 });
    await shot("09-hyperborea-after");
    await page.click('#hbTypes .trow:has-text("Cinder World")');
    await shot("10-type-editor");

    // the library opens it as layers again
    await page.evaluate(() => window.LAYERS.newFromTemplate("Blank"));
    await page.click('.hbgen:has-text("UITest_Volcano")');
    await page.waitForFunction(() => window.LAYERS.template() === "Planet: Lava world", null, { timeout: 15000 });
    check((await page.evaluate(() => window.LAYERS.doc.seed)) === 77, "the library opens the planet's document");

    // an old generator's _params.json opens as image layers
    const legacy = path.join(root, "Old_R5_params.json");
    fs.writeFileSync(legacy, JSON.stringify({ seed: 5, biome: "Arid", water: 0.3, clouds: 0.5 }));
    await page.evaluate((p) => window.LAYERS.openPath(p), legacy);
    await settle();
    const types = await page.evaluate(() => window.LAYERS.doc.layers.map(l => l.type).join(","));
    check(/image/.test(types) && (await page.inputValue("#name")) === "Old_R5", "an old _params.json opens as image layers: " + types);
    const lc = await px([0.3, 0.5]);
    check(lc[0] + lc[1] + lc[2] > 60, "and shows the old planet's colours " + lc);
    await page.click("#tabTex");
    await shot("11-legacy");
  } catch (e) {
    try { await page.screenshot({ path: path.join(out, "failed.png") }); } catch (x) { /* closed */ }
    console.log(errors.join("\n"));
    throw e;
  } finally {
    await app.close();
  }
  if (errors.length) { console.log(errors.join("\n")); process.exitCode = 1; }
  else console.log("no console errors");
  fs.rmSync(root, { recursive: true, force: true });
  console.log("screenshots in", out);
})().catch((e) => { console.error(e); process.exit(1); });

// Drives the real app with Playwright (borrowed from the Research Designer's node_modules): every tab, a
// randomize, an export to Hyperborea with a new planet type. It runs on its own profile and a scratch copy of
// the project's planet types, themes and materials, so neither the user's settings nor the project change.
//   node test/ui.js [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
const hb = require("../hyperborea");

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
  try {
    await page.waitForFunction(() => window.maps && window.maps.base && window.maps.base.startsWith("blob:"), null, { timeout: 30000 });
    console.log("first preview:", await page.textContent("#timing"));
    await shot("01-textures");

    await page.keyboard.press("Space");
    await page.waitForTimeout(400);
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on"), null, { timeout: 30000 });
    // the surface toggle: No water / Lava / Water, kept through Randomize, cleared by Reset
    const surf = () => page.evaluate(() => ({ water: window.getParams().water, liquid: window.getParams().liquid, on: document.querySelector('#left .surfseg .on')?.dataset.surf }));
    await page.click('#left .surfseg [data-surf="dry"]');
    let s = await surf(); if (s.water !== 0 || s.on !== "dry") throw new Error("No water: " + JSON.stringify(s));
    await page.click('#left .surfseg [data-surf="lava"]');
    s = await surf(); if (s.liquid !== "lava" || !(s.water > 0.05) || s.on !== "lava") throw new Error("Lava: " + JSON.stringify(s));
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on") && window.getMapsInfo().hasEmissive, null, { timeout: 30000 });
    await shot("01b-lava-toggle");
    for (let i = 0; i < 3; i++) { await page.click("#rnd"); s = await surf(); if (s.liquid !== "lava" || !(s.water > 0.05)) throw new Error("Randomize dropped lava: " + JSON.stringify(s)); }
    await page.click('#left .surfseg [data-surf="ice"]');
    s = await page.evaluate(() => ({ iceCap: window.getParams().iceCap, liquid: window.getParams().liquid, water: window.getParams().water, on: document.querySelector('#left .surfseg .on')?.dataset.surf }));
    if (s.on !== "ice" || !(s.iceCap >= 0.7) || s.liquid !== "water" || !(s.water > 0.05)) throw new Error("Ice: " + JSON.stringify(s));
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on"), null, { timeout: 30000 });
    await page.waitForTimeout(400);
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on"), null, { timeout: 30000 });
    await shot("01c-ice-toggle");
    for (let i = 0; i < 3; i++) { await page.click("#rnd"); const c = await page.evaluate(() => window.getParams().iceCap); if (!(c >= 0.7)) throw new Error("Randomize dropped the ice world: " + c); }
    // Gas giant: the Gas Giant biome on the same seed; back to a rocky pick restores the planet from before
    const seedBefore = await page.evaluate(() => window.getParams().seed);
    await page.click('#left .surfseg [data-surf="gas"]');
    s = await page.evaluate(() => ({ style: window.getParams().style, seed: window.getParams().seed, biome: window.getBiome(), on: document.querySelector('#left .surfseg .on')?.dataset.surf }));
    if (s.style !== "gas" || s.biome !== "Gas Giant" || s.seed !== seedBefore || s.on !== "gas") throw new Error("Gas giant: " + JSON.stringify(s));
    await page.waitForTimeout(300);
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on"), null, { timeout: 30000 });
    await shot("01d-gas-toggle");
    await page.click("#rndAll");
    if ((await page.evaluate(() => window.getBiome())) !== "Gas Giant") throw new Error("Random biome left the gas giant");
    await page.click('#left .surfseg [data-surf="ice"]');
    s = await page.evaluate(() => ({ style: window.getParams().style, biome: window.getBiome(), iceCap: window.getParams().iceCap }));
    if (s.style === "gas" || s.biome !== "Terrain" || !(s.iceCap >= 0.7)) throw new Error("Back from gas: " + JSON.stringify(s));
    await page.click('#left .surfseg [data-surf="water"]');
    if (!((await page.evaluate(() => window.getParams().iceCap)) < 0.7)) throw new Error("Water didn't thaw the ice world");
    s = await surf(); if (s.liquid !== "water" || !(s.water > 0.05) || s.on !== "water") throw new Error("Water: " + JSON.stringify(s));
    await page.click("#resetPreset");
    s = await surf(); if (s.on !== "water" || await page.textContent("#left .surfhint")) throw new Error("Reset didn't clear the pick");
    console.log("surface toggle ok");
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on"), null, { timeout: 30000 });
    await page.click('[data-map="normal"]');
    await shot("02-normal-map");
    await page.click("#v3d");

    // export textures to a folder
    await page.fill("#name", "UITest_Plain");
    await page.click("#export");
    await page.waitForFunction(() => /UITest_Plain/.test(document.querySelector("#log").textContent), null, { timeout: 60000 });
    const plain = path.join(root, "out", "UITest_Plain");
    if (!fs.existsSync(path.join(plain, "UITest_Plain_basecolor.tga"))) throw new Error("plain export missing");
    console.log("plain export:", fs.readdirSync(plain).join(", "));

    await page.click("#tabProv");
    await page.waitForTimeout(2500);
    await shot("03-provinces");

    await page.click("#tabHb");
    await page.waitForFunction(() => document.querySelectorAll("#hbTypes .trow").length > 5);
    await page.selectOption("#hbBiome", "Volcanic");
    await page.waitForTimeout(300);
    await page.waitForFunction(() => !document.querySelector("#busy").classList.contains("on"), null, { timeout: 30000 });
    await page.fill("#hbName", "UITest Volcano");
    await page.selectOption("#hbMode", "create");
    await page.fill("#hbTName", "Cinder World");
    await page.fill("#hbTDesc", "Made by the UI test.");
    await page.check('#hbThemes [data-th$="ThemeTest.hbdata"]');
    await shot("04-hyperborea-before");
    await page.click("#hbExport");
    await page.waitForFunction(() => /✔ UITest_Volcano|✖/.test(document.querySelector("#hbLog").textContent), null, { timeout: 90000 });
    const logText = await page.textContent("#hbLog");
    console.log("hb log:", logText.trim().split("\n")[0]);
    if (/✖/.test(logText)) throw new Error("export failed: " + logText);
    const typeFile = path.join(A, hb.TYPES_DIR, "Cinder_World_Type.hbdata");
    const t = hb.splitData(fs.readFileSync(typeFile, "utf8")).json.PlanetType;
    if (t.PlanetMaterial !== "ue/Material/Planet_Material/Generated/UITest_Volcano.hbmat") throw new Error("type material: " + t.PlanetMaterial);
    const th = hb.splitData(fs.readFileSync(path.join(A, hb.THEMES_DIR, "ThemeTest.hbdata"), "utf8")).json;
    if (!th.Allowed_Planets.some((e) => e.PlanetType.endsWith("Cinder_World_Type.hbdata"))) throw new Error("theme not updated");
    await page.waitForFunction(() => document.querySelector("#hbGen img"), null, { timeout: 15000 });
    await shot("05-hyperborea-after");

    // the type manager: open the new type
    await page.click('#hbTypes .trow:has-text("Cinder World")');
    await shot("06-type-editor");

    // load the generated planet back from the library
    await page.selectOption("#hbBiome", "Terrain");
    await page.waitForTimeout(300);
    await page.click('.hbgen:has-text("UITest_Volcano")');
    const biome = await page.evaluate(() => window.getBiome());
    if (biome !== "Volcanic") throw new Error("library load didn't restore the biome: " + biome);
    console.log("library load restored biome", biome);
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

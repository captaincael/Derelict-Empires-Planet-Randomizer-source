// The Terrain tab in the real app (Playwright, as test/ui.js): a new type and set, the set on the planet being made,
// its provinces, undo, save and open, planet types, and an export. Scratch project and profile.
//   node test/terrain-ui.js [folder for screenshots]     (PR_EXE=<the built exe> tests that instead of the source)
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
const hb = require("../hyperborea"), terrain = require("../terrain");
const REAL = path.resolve(__dirname, "../../../Derelict_Empires_Hyperborea/Derelict_Empires");
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pr-terrui-"));
fs.mkdirSync(out, { recursive: true });
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1) + " s";
const check = (ok, what) => { if (!ok) throw new Error(what); console.log("ok:", what, "(" + at() + ")"); };
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr-terrproj-")), proj = path.join(root, "Proj"), A = path.join(proj, "Content", "assets"), realA = path.join(REAL, "Content", "assets");
  fs.mkdirSync(A, { recursive: true });
  fs.writeFileSync(path.join(proj, "Proj.hbproject"), "name Proj\n");
  for (const d of [hb.TYPES_DIR, hb.THEMES_DIR, terrain.PROFILES_DIR, terrain.TERRAIN_DIR, "data/Colony_Management/Resources", "ue/Ui/Uis/Colony/Provinces/Terrain_Images"]) fs.cpSync(path.join(realA, d), path.join(A, d), { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pr-profile-"));
  fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ project: proj, outDir: path.join(root, "out") }));
  const app = await pw._electron.launch({ executablePath: process.env.PR_EXE || require("electron"), args: process.env.PR_EXE ? [] : [path.join(__dirname, "..")], env: Object.assign({}, process.env, { PR_USER_DATA: profile }) });
  const page = await app.firstWindow(), errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1680, height: 960 });
  const shot = async (n) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, n + ".png") }); };
  const json = (rel) => hb.splitData(fs.readFileSync(path.join(A, rel), "utf8")).json;
  const logged = (t) => page.waitForFunction((t) => document.querySelector("#tlog").textContent.includes(t), t, { timeout: 10000 });
  const mix = () => page.evaluate(() => { const o = {}; for (const p of PROV._debug.getState().provinces) if (p) { const k = p.terrain.split("DA_Terrain_").pop(); o[k] = (o[k] || 0) + 1; } return o; });
  // the erosion has landed (it comes from a worker and moves the layout), and the terrain is the same for 1.5 s
  const settled = async () => { await page.waitForFunction(() => Object.entries(LAYERS.doc.planets).every(([id, p]) => { const F = (LAYERS.composer.planetFields || new Map()).get(id); return !(p.erosion > 0) || (F && F.ero); }), null, { timeout: 30000 });
    let last = "", k = 0; for (let i = 0; i < 80 && k < 6; i++) { const m = await page.evaluate(() => JSON.stringify([PROV._debug.idle(), PROV._debug.getState().provinces.map((p) => p && p.terrain)])); k = m === last && m.startsWith("[null") ? k + 1 : 0; last = m; await page.waitForTimeout(300); } };
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps.base && window.TERRAIN && TERRAIN.info.ok, null, { timeout: 30000 });
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Snowball", 7));
    await page.click("#tabProv"); await settled();
    const before = await mix(); console.log(at(), "no set:", JSON.stringify(before));
    await page.click("#tabTerr");
    check(await page.evaluate(() => document.querySelectorAll("#ttypes .trow").length === TERRAIN.info.terrains.length && document.querySelectorAll("#tsets .trow").length === TERRAIN.info.sets.length), "the lists show the project's terrain");

    // a type
    await page.click("#tnewType"); await page.fill("#ttName", "Ice"); await page.click("#ttMake"); await logged("New terrain type Ice");
    await page.selectOption("#tground", "Snow");
    await page.fill('[data-n="BaseCapacity"]', "150");
    await page.fill("#terrMain .hexpick .hex", "#d8ecff");
    await page.selectOption("#tgoodAdd", { label: "Water" });
    await shot("1-type");
    // another is looked at, and the edit is still there
    await page.click('#ttypes .trow:has-text("Hills")'); await page.click('#ttypes .trow:has-text("Ice")');
    check((await page.inputValue('[data-n="BaseCapacity"]')) === "150" && (await page.inputValue("#tground")) === "Snow", "an unsaved edit is kept");
    await page.click("#tsave"); await logged("Saved Ice");
    const ice = json(`${terrain.TERRAIN_DIR}/DA_Terrain_Ice.hbdata`);
    check(ice.BaseCapacity === 150 && ice.Goods.some((g) => /Water/.test(g.Resource)), "the type is saved");

    // a set
    await page.click("#tnewSet"); await page.fill("#tsName", "Ice World"); await page.selectOption("#tsFrom", "class:Frozen"); await page.click("#tsMake"); await logged("New set Ice World");
    const row = (t) => page.locator(`.tw:has(.nm:text-is("${t}"))`);
    await row("Ice").locator("input[type=number]").fill("20"); await row("Plains").locator("input[type=number]").fill("0");
    await shot("2-set");
    await page.keyboard.press("Control+s"); await logged("Saved Ice World");
    const setRel = `${terrain.TERRAIN_DIR}/DA_TileTerrainSet_Ice_World.hbdata`, names = json(setRel).Terrains.map((e) => e.Terrain.split("DA_Terrain_").pop().replace(".hbdata", ""));
    check(names.includes("Ice") && !names.includes("Plains") && names.includes("Subterranean"), "the set is saved: " + names);

    // on the planet
    const seed = await page.evaluate(() => LAYERS.doc.seed);
    await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press("Space");
    check((await page.evaluate(() => LAYERS.doc.seed)) === seed, "the planet's shortcuts are off on this tab");
    await page.click("#tuse");
    check((await page.evaluate(() => LAYERS.doc.terrainSet)) === setRel, "the planet has the set");
    await page.click("#tabProv"); await settled();
    const mine = await mix(); console.log(at(), "with the set:", JSON.stringify(mine));
    check(mine.Ice > 3 && Object.keys(mine).every((k) => names.includes(k)), "its provinces are the set's terrains, ice on the snow");
    await page.check("#pByT"); await shot("3-provinces");
    await page.evaluate(() => LAYERS.planet.undo()); await settled();
    check(JSON.stringify(await mix()) === JSON.stringify(before), "undo: the terrain as it was without a set");
    await page.selectOption("#pgSet", setRel); await settled();
    check(JSON.stringify(await mix()) === JSON.stringify(mine), "chosen again on the Provinces tab: the same terrain again");

    // planet types
    await page.click("#tabTerr");
    await page.selectOption(`#tassign [data-type$="Frozen_Type.hbdata"] select`, setRel);
    await page.click("#tapply"); await logged("Frozen uses Ice World");
    const prof = json(`${hb.TYPES_DIR}/Frozen_Type.hbdata`).ProvinceProfile;
    check(json(prof).TerrainSet === setRel && json(`${hb.TYPES_DIR}/Arid_Type.hbdata`).ProvinceProfile !== prof, "Frozen rolls from it, others don't");

    // the export gives it to a new planet type
    await page.click("#tabHb");
    await page.selectOption("#hbMode", "create"); await page.fill("#hbName", "TerrTest"); await page.fill("#hbTName", "Glacier World");
    check((await page.inputValue("#hbSet")) === setRel, "the export has the planet's set");
    await page.selectOption("#hbRes", "1024"); await page.locator("#hbSet").scrollIntoViewIfNeeded(); await shot("4-export");
    await page.click("#hbExport");
    await page.waitForFunction(() => /✔ TerrTest|✖/.test(document.querySelector("#hbLog").textContent), null, { timeout: 90000 });
    const lt = await page.textContent("#hbLog"); if (/✖/.test(lt)) throw new Error(lt);
    check(json(json(`${hb.TYPES_DIR}/Glacier_World_Type.hbdata`).ProvinceProfile).TerrainSet === setRel, "the new planet type rolls from it");

    // and the planet's document keeps it
    await page.evaluate(() => window.LAYERS.newFromTemplate("Blank"));
    check((await page.evaluate(() => TERRAIN.planetSet())) === "", "a new planet has none");
    await page.click('.hbgen:has-text("TerrTest")');
    await page.waitForFunction((r) => TERRAIN.planetSet() === r, setRel, { timeout: 15000 });
    check(true, "opened again, the planet has its set");
    await page.click("#tabTerr"); await shot("5-end");
  } catch (e) { try { await page.screenshot({ path: path.join(out, "failed.png") }); } catch (x) { /* closed */ } console.log(errors.join("\n")); throw e; }
  finally { await app.close(); }
  if (errors.length) { console.log(errors.join("\n")); process.exitCode = 1; } else console.log("no console errors");
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
  console.log("screenshots in", out);
})().catch((e) => { console.error(e); process.exit(1); });

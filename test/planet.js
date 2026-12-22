// The Planet generator in the real app (Playwright, as test/ui.js): the 🌍 Planet… button opens the menu and makes a
// planet; the Earth preset gives Earth's land share, polar ice, temperature falling with latitude and height, dry
// subtropics; the menu's settings and presets change the planet; Cancel brings the old document back; a planet saves
// and opens again; an old Topobathy document opens as a planet.
//   node test/planet.js [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }

const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pr-planet-"));
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const check = (ok, what) => { if (!ok) { fails++; console.log("FAIL:", what); } else console.log("ok:", what); };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pr-profile-"));
  fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ outDir: path.join(profile, "out") }));
  const app = await pw._electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, "..")], env: Object.assign({}, process.env, { PR_USER_DATA: profile }) });
  const page = await app.firstWindow();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.setViewportSize({ width: 1680, height: 960 });
  const shot = async (n) => { await page.waitForTimeout(900); await page.screenshot({ path: path.join(out, n + ".png") }); console.log("shot", n); };
  const settle = () => page.waitForTimeout(600);
  const pid = () => page.evaluate(() => Object.keys(window.LAYERS.doc.planets || {})[0]);
  // the planet's numbers (the menu's), and its climate field by latitude
  const stats = () => page.evaluate(() => { window.LAYERS.flush(); const d = window.LAYERS.doc, id = Object.keys(d.planets)[0]; return window.PLANET_GPU.stats(window.LAYERS.composer, d, id); });
  const zonal = () => page.evaluate(() => {
    window.LAYERS.flush();
    const c = window.LAYERS.composer, d = window.LAYERS.doc, id = Object.keys(d.planets)[0], F = c.planetFields.get(id);
    const W = 256, H = 128, C = c.readFloat(F.C, 0, 0, W, H), E = c.readFloat(F.E, 0, 0, 512, 256), P = d.planets[id];
    const band = (a, b) => { let t = 0, n = 0, rh = 0, m = 0;
      for (let y = 0; y < H; y++) { const lat = Math.abs(90 - (y + 0.5) / H * 180); if (lat < a || lat >= b) continue;
        for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, e = E[((y * 2) * 512 + x * 2) * 4]; t += C[i]; n++; if (e > (P.fluidLevel || 0)) { rh += C[i + 1]; m++; } } }
      return { T: t / n, rh: m ? rh / m : null }; };
    return { eq: band(0, 10), sub: band(18, 32), mid: band(45, 60), pole: band(75, 90) };
  });
  const regions = () => page.evaluate(() => {
    window.LAYERS.flush();
    const w = 256, h = 128, r = window.LAYERS.regions(w), rows = [];
    for (let y = 0; y < h; y++) { const s = [0, 0, 0, 0, 0, 0]; for (let x = 0; x < w; x++) s[r[y * w + x]]++; rows.push(s.map((v) => v / w)); }
    return rows;
  });
  const setP = (o) => page.evaluate((o) => { const A = window.LAYERS.planet, id = window.PLANET_MENU.state ? window.PLANET_MENU.state.id : Object.keys(A.doc.planets)[0];
    A.beforeChange(""); Object.assign(A.doc.planets[id], o); A.requestCompose(0); }, o);
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps && window.maps.base, null, { timeout: 30000 });
    check(!!(await page.evaluate(() => window.EARTH_PRIORS && window.EARTH_PRIORS.cover.samples)), "the Earth priors are loaded");
    check((await page.evaluate(() => window.LAYERS.TEMPLATES)).includes("Planet: Earth-like"), "the presets are templates");
    check(await page.isVisible("#planetNew"), "the Generators row has the Planet button");

    // ---- the first planet after startup: made from a template, it must composite as a recompose does (textures made
    // during its first draw once swapped out an input the layer had bound: white land until something recomposed) ----
    const landCol = () => page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], F = c.planetFields.get(id);
      const E = c.readFloat(F.E, 0, 0, 512, 256), W = c.docW, H = c.docH, A = c.readFloat(c.acc[0], 0, 0, W, H); let s = [0, 0, 0], n = 0;
      for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) if (E[(Math.floor(y / H * 256) * 512 + Math.floor(x / W * 512)) * 4] > 0.02) { const j = (y * W + x) * 4; s[0] += A[j]; s[1] += A[j + 1]; s[2] += A[j + 2]; n++; }
      return s.map((v) => v / n); });
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Earth-like", 4242));
    const c1 = await landCol();
    await page.evaluate(() => window.LAYERS._debug.requestCompose(0));
    const c2 = await landCol();
    check(Math.max(...c1.map((v, i) => Math.abs(v - c2[i]))) < 0.01, `the first planet composites as a recompose does: land ${c1.map((v) => v.toFixed(3))} / ${c2.map((v) => v.toFixed(3))}`);
    check(!(await page.isVisible('[data-add="topobathy"]')), "Topobathy is folded into the Planet generator");
    const before = await page.evaluate(() => window.LAYERS.doc.layers.map((l) => l.type).join(","));

    // ---- the button opens the menu and makes a planet ----
    await page.click("#planetNew");
    await settle();
    check(await page.isVisible("#planetMenu"), "the menu opens");
    const types = await page.evaluate(() => window.LAYERS.doc.layers.map((l) => l.type));
    check(types.join(",") === "planetTerrain,planetCover,planetOcean,planetIce,planetClouds", "one press makes the planet's layers: " + types.join(", "));
    check((await page.$$("#pmTabs button")).length >= 10, "the menu has its tabs");
    await setP({ seed: 4242 });
    await settle(); await page.evaluate(() => window.LAYERS.flush()); await page.waitForTimeout(800);
    await shot("01-earthlike-menu");
    let s = await stats();
    check(Math.abs(s.land - 0.29) < 0.05, `Earth's land share (29%): ${(s.land * 100).toFixed(1)}%`);
    check(s.ice > 0.02 && s.ice < 0.2, `some ice: ${(s.ice * 100).toFixed(1)}%`);
    check(s.meanT > 5 && s.meanT < 25, `a mean temperature like Earth's: ${s.meanT.toFixed(1)} C`);
    let z = await zonal();
    check(z.eq.T > z.mid.T + 10 && z.mid.T > z.pole.T + 10, `temperature falls with latitude: ${z.eq.T.toFixed(1)}, ${z.mid.T.toFixed(1)}, ${z.pole.T.toFixed(1)}`);
    // Earth's land at 15-35 degrees runs from desert to forest (WorldClim: about a third below RH 0.35, a fifth above 0.65)
    const spread = await page.evaluate(() => { const c = window.LAYERS.composer, d = window.LAYERS.doc, id = Object.keys(d.planets)[0], F = c.planetFields.get(id), P = d.planets[id];
      const C = c.readFloat(F.C, 0, 0, 256, 128), E = c.readFloat(F.E, 0, 0, 512, 256); let n = 0, dry = 0, wet = 0;
      for (let y = 0; y < 128; y++) { const lat = Math.abs(90 - (y + 0.5) * 180 / 128); if (lat < 15 || lat > 35) continue;
        for (let x = 0; x < 256; x++) { if (E[((y * 2) * 512 + x * 2) * 4] < (P.fluidLevel ?? 0)) continue; const rh = C[(y * 256 + x) * 4 + 1]; n++; if (rh < 0.35) dry++; if (rh > 0.65) wet++; } }
      return {dry: dry / n, wet: wet / n}; });
    check(spread.dry > 0.12 && spread.wet > 0.08, `deserts and forests at 15-35 degrees: ${(spread.dry * 100).toFixed(0)}% of land below RH 0.35, ${(spread.wet * 100).toFixed(0)}% above 0.65`);
    check(z.sub.rh < z.eq.rh - 0.05 && z.sub.rh < z.mid.rh - 0.05, `the subtropics are drier (land humidity): eq ${z.eq.rh.toFixed(2)}, 18-32 ${z.sub.rh.toFixed(2)}, 45-60 ${z.mid.rh.toFixed(2)}`);
    let rows = await regions();
    const polar = rows.slice(0, 6).reduce((a, r) => a + r[4], 0) / 6, eqIce = rows.slice(58, 70).reduce((a, r) => a + r[4], 0) / 12;
    check(polar > 0.5 && eqIce < 0.01, `ice at the poles (${(polar * 100).toFixed(0)}% of the top rows), none at the equator`);
    const lapse = await page.evaluate(() => { const d = window.LAYERS.doc, P = d.planets[Object.keys(d.planets)[0]]; return P.lapse; });
    check(lapse < -3 && lapse > -7, "the lapse rate comes from the data: " + lapse);

    // ---- mountains (GMBA): a quarter of the land is mountain ground, and it's high ----
    const relief = () => page.evaluate(() => {
      window.LAYERS.flush();
      const c = window.LAYERS.composer, d = window.LAYERS.doc, id = Object.keys(d.planets)[0], P = d.planets[id], F = c.planetFields.get(id);
      const E = c.readFloat(F.E, 0, 0, 512, 256), lo = [], mt = [];
      for (let y = 0; y < 256; y++) { const w = Math.cos(((y + 0.5) / 256 - 0.5) * Math.PI); for (let x = 0; x < 512; x++) { const i = (y * 512 + x) * 4; if (E[i] > 0) (E[i + 3] > 0.5 ? mt : lo).push([E[i] * P.peakKm * 1000, w]); } }
      const q = (a, p) => { a.sort((u, v) => u[0] - v[0]); let t = 0; for (const v of a) t += v[1]; let acc = 0; for (const v of a) { acc += v[1]; if (acc >= p * t) return v[0]; } return 0; };
      return {target: P.mountainShare, lowMed: q(lo, 0.5), mtnMed: q(mt, 0.5), mtn90: q(mt, 0.9), all90: q(lo.concat(mt), 0.9), n: mt.length};
    });
    s = await stats(); let rf = await relief();
    check(Math.abs(s.mountains - rf.target) < 0.06, `mountain ground is Earth's share of the land (GMBA ${(rf.target * 100).toFixed(0)}%): ${(s.mountains * 100).toFixed(1)}%`);
    check(rf.mtnMed > 2 * rf.lowMed && rf.mtn90 > 1800, `mountains stand above the lowlands: median ${rf.mtnMed.toFixed(0)} m against ${rf.lowMed.toFixed(0)} m, 90% ${rf.mtn90.toFixed(0)} m`);
    check(rf.all90 > 1000, `90% of the land below ${rf.all90.toFixed(0)} m (Earth's ice-free land, GEBCO + GMBA: 1279 m)`);
    rows = await regions();
    const mreg = rows.reduce((a, r) => a + r[1], 0) / rows.length;
    check(mreg > 0.03, `Provinces gets mountain regions: ${(mreg * 100).toFixed(1)}% of the map`);
    await setP({ mountainShare: 0.5 }); s = await stats();
    check(Math.abs(s.mountains - 0.5) < 0.08, `a mountain share of 50% holds: ${(s.mountains * 100).toFixed(1)}%`);
    await shot("01b-mountains-50");
    await setP({ mountainShare: rf.target });

    // ---- the menu's settings ----
    await page.click('#pmTabs button[data-tab="Body"]');
    await setP({ tilt: 70 });
    z = await zonal();
    check(z.pole.T > z.eq.T - 15, `a 70° tilt evens out the equator and the poles: eq ${z.eq.T.toFixed(1)}, pole ${z.pole.T.toFixed(1)}`);
    await shot("02-tilt70");
    await setP({ tilt: 23.44, landFraction: 0.6 });
    s = await stats();
    check(Math.abs(s.land - 0.6) < 0.06, `60% land: ${(s.land * 100).toFixed(1)}%`);
    await setP({ landFraction: 0.29, view: "temperature" }); await shot("03-view-temperature");
    await setP({ view: "humidity" }); await shot("04-view-humidity");
    await setP({ view: "cover" }); await shot("05-view-cover");
    await setP({ view: "result" });
    for (const tab of ["Continents", "Relief", "Seabed", "Oceans", "Atmosphere", "Climate", "Life", "Ice", "Surface"]) {
      await page.click(`#pmTabs button[data-tab="${tab}"]`);
      const n = await page.$$eval("#pmBody .row, #pmBody .chk, #pmBody .grad", (e) => e.length);
      if (n < 2) check(false, "the " + tab + " tab has settings");
    }
    check(true, "every tab has settings");
    // a preset through the menu
    await page.selectOption("#pmPresetSel", "Mars-like"); await page.click("#pmApply"); await settle();
    rows = await regions();
    const water = rows.reduce((a, r) => a + r[2] + r[3], 0);
    check(water === 0, "Mars-like has no water");
    await shot("06-mars");
    for (const [n, f] of [["Ocean world", "07-ocean"], ["Desert", "08-desert"], ["Snowball", "09-snowball"], ["Lava world", "10-lava"], ["Airless moon", "11-moon"], ["Jungle", "12-jungle"], ["Alien (violet)", "13-alien"]]) {
      await page.selectOption("#pmPresetSel", n); await page.click("#pmApply"); await settle(); await shot(f);
      if (n === "Airless moon") check((await page.evaluate(() => window.HB.materialOptions().air)) === 0, "an airless moon has no haze");
    }
    s = await stats();
    await page.click("#pmRandom"); await settle();
    const seed2 = await page.evaluate(() => { const d = window.LAYERS.doc; return d.planets[Object.keys(d.planets)[0]].seed; });
    check(seed2 !== 4242, "Randomize gives a new seed");

    // ---- Cancel brings the old document back ----
    await page.click("#pmCancel"); await settle();
    check(!(await page.isVisible("#planetMenu")), "Cancel closes the menu");
    check((await page.evaluate(() => window.LAYERS.doc.layers.map((l) => l.type).join(","))) === before, "Cancel brings the old document back");

    // ---- Create, edit from the layer, save, open ----
    await page.click("#planetNew"); await settle();
    await page.click("#pmOk"); await settle();
    check(!(await page.isVisible("#planetMenu")), "Create planet closes the menu");
    await page.evaluate(() => window.LAYERS.selectLayer(window.LAYERS.doc.layers[1].id));
    await page.click("text=Edit planet…"); await settle();
    check(await page.isVisible("#planetMenu"), "a planet layer's Edit planet… opens the menu");
    await page.click('#pmTabs button[data-tab="Atmosphere"]');
    await setP({ cloudCover: 0.9 });
    await page.click("#pmOk"); await settle();
    const file = path.join(profile, "planet.dplanet");
    await page.evaluate((p) => window.api("/api/doc/save", Object.assign({ path: p }, window.LAYERS.payload())), file);
    await page.evaluate(() => window.LAYERS.newFromTemplate("Terrain", 1)); await settle();
    await page.evaluate((p) => window.LAYERS.openPath(p), file); await settle();
    const re = await page.evaluate(() => { const d = window.LAYERS.doc; return { n: Object.keys(d.planets || {}).length, cc: d.planets[Object.keys(d.planets)[0]].cloudCover, types: d.layers.map((l) => l.type) }; });
    check(re.n === 1 && re.cc === 0.9 && re.types[0] === "planetTerrain", "the planet saves and opens again");

    // ---- exports at 4096 render in strips: the planet's fields don't care which strip ----
    const ex = await page.evaluate(() => {
      const c = window.LAYERS.composer, d = window.LAYERS.doc, W = 4096, H = 2048, rows = new Map();
      c.renderMaps(d, W, {}, (key, y0, n, rgb) => { if (key !== "base") return; for (let r = 0; r < n; r++) { let s = 0; for (let x = 0; x < W; x += 16) s += rgb[(r * W + x) * 3] + rgb[(r * W + x) * 3 + 1] + rgb[(r * W + x) * 3 + 2]; rows.set(y0 + r, s / (W / 16) / 3); } });
      window.LAYERS._debug.requestCompose(0);
      // the biggest jump between neighbouring rows, against the typical one: a strip seam would stand out
      let big = 0, tot = 0; for (let y = 1; y < H; y++) { const dlt = Math.abs(rows.get(y) - rows.get(y - 1)); big = Math.max(big, dlt); tot += dlt; }
      return {n: rows.size, big, avg: tot / (H - 1), mid: rows.get(H / 2)};
    });
    check(ex.n === 2048 && ex.mid > 5, `a 4096 export renders every row (${ex.n})`);
    check(ex.big < 25, `no seams between the strips (largest row-to-row change ${ex.big.toFixed(1)}, typical ${ex.avg.toFixed(2)})`);

    // ---- an old Topobathy document opens as a planet ----
    const old = path.join(profile, "old.dplanet");
    await page.evaluate(async (p) => {
      const L = window.LAYERS, l = L._debug.makeLayer("topobathy", { name: "Topobathy" });
      l.params.landFraction = 0.5;
      const doc = { format: "dplanet", version: 1, template: "", seed: 1, base: { color: "#3d6230", height: 0.5, rough: 0.8, metal: 0, region: "land" }, bump: 1, ao: 0.6, paintSize: 2048, layers: [l] };
      await window.api("/api/doc/save", { path: p, doc, images: {}, rasters: {} });
    }, old);
    await page.evaluate((p) => window.LAYERS.openPath(p), old); await settle();
    const mig = await page.evaluate(() => { const d = window.LAYERS.doc; return { types: d.layers.map((l) => l.type), lf: Object.values(d.planets)[0].landFraction }; });
    check(mig.types.join(",") === "planetTerrain,planetOcean" && mig.lf === 0.5, "a Topobathy layer opens as the planet's Terrain + Ocean: " + mig.types.join(", "));
    s = await stats();
    check(Math.abs(s.land - 0.5) < 0.06, `and keeps its land share: ${(s.land * 100).toFixed(1)}%`);
    await shot("14-migrated");

    check(errors.length === 0, "no errors in the window" + (errors.length ? ": " + errors.slice(0, 5).join(" | ") : ""));
  } catch (e) { fails++; console.log("FAIL:", e.message); if (errors.length) console.log(errors.slice(0, 8).join("\n")); try { await shot("zz-failure"); } catch (e2) { /* closed */ } }
  await app.close();
  console.log(fails ? `${fails} failed` : "all passed", "· screenshots in", out);
  process.exit(fails ? 1 : 0);
})();

// The planet's elevation on the icosahedral grid (PLANET_GPU.cells), in the real app (Playwright, as test/planet.js):
// the cells agree with the Terrain's 512 x 256 elevation map, keep the land and mountain shares, are cached until an
// elevation setting changes, and follow the painted land guide.
//   node test/cells.js
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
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
  const setP = (o) => page.evaluate((o) => { const L = window.LAYERS, P = Object.values(L.doc.planets)[0]; L._debug.beforeChange(""); Object.assign(P, o); L._debug.requestCompose(0); L.refresh(); }, o);
  // the cells, compared with the elevation map: e at each cell's uv (bilinear, wrapping east-west), the shares by area
  const measure = (n) => page.evaluate((n) => {
    const L = window.LAYERS; L.flush();
    const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], G = window.PLANET_GPU, t0 = performance.now();
    const cl = G.cells(c, d, id, n), ms = performance.now() - t0, again = G.cells(c, d, id, n) === cl;
    const F = c.planetFields.get(id), E = c.readFloat(F.E, 0, 0, G.EW, G.EH), P = d.planets[id], fe = G.fluidE(P), g = cl.grid;
    const at = (u, v, ch) => { const x = u * G.EW - 0.5, y = Math.max(0, Math.min(G.EH - 1.001, v * G.EH - 0.5)), x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      const p = (xx, yy) => E[(yy * G.EW + ((xx % G.EW) + G.EW) % G.EW) * 4 + ch];
      return (p(x0, y0) * (1 - fx) + p(x0 + 1, y0) * fx) * (1 - fy) + (p(x0, y0 + 1) * (1 - fx) + p(x0 + 1, y0 + 1) * fx) * fy; };
    const diffs = []; let finite = true, tot = 0, land = 0, mtn = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, nn = 0;
    for (let k = 0; k < g.N; k++) {
      const e = cl.E[k * 4], a = g.area[k];
      if (![0, 1, 2, 3].every((j) => isFinite(cl.E[k * 4 + j]))) finite = false;
      tot += a; if (e >= fe) { land += a; if (e > 0 && cl.E[k * 4 + 3] > 0.5) mtn += a; }
      const [u, v] = g.uv(k);
      if (v > 0.02 && v < 0.98) { const m = at(u, v, 0); diffs.push(Math.abs(e - m)); sx += e; sy += m; sxx += e * e; syy += m * m; sxy += e * m; nn++; }
    }
    diffs.sort((a, b) => a - b);
    const r = (nn * sxy - sx * sy) / Math.sqrt((nn * sxx - sx * sx) * (nn * syy - sy * sy));
    const st = G.stats(c, d, id);
    return { N: g.N, ms, again, finite, med: diffs[diffs.length >> 1], p95: diffs[Math.floor(diffs.length * 0.95)], r, land: land / tot, mtn: land ? mtn / land : 0,
      mapLand: st.land, mapMtn: st.mountains, sum: Array.from(cl.E.subarray(0, 4000)).reduce((s, v) => s + v, 0) };
  }, n);
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps && window.maps.base, null, { timeout: 30000 });
    check(await page.evaluate(() => !!window.ICOGRID && typeof window.PLANET_GPU.cells === "function"), "the grid and the cell elevation are loaded");
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Earth-like", 4242));
    await page.evaluate(() => { window.LAYERS.doc.layers.forEach((l) => { if (l.type === "planetIce") l.visible = false; }); });
    await setP({ erosion: 0 });   // new planets come eroded: start from the land as the elevation makes it

    const a = await measure(128);
    console.log(`    n=128: ${a.N} cells in ${a.ms.toFixed(0)} ms; |cell - map| median ${a.med.toExponential(2)}, 95% ${a.p95.toExponential(2)}, r ${a.r.toFixed(5)}`);
    check(a.N === 163842 && a.finite, "163,842 cells, every value finite");
    check(a.r > 0.995 && a.med < 0.01, `the cells agree with the elevation map (r ${a.r.toFixed(4)}, median difference ${a.med.toFixed(4)})`);
    check(Math.abs(a.land - a.mapLand) < 0.01, `the land share holds: cells ${(a.land * 100).toFixed(2)}%, map ${(a.mapLand * 100).toFixed(2)}%`);
    check(Math.abs(a.mtn - a.mapMtn) < 0.02, `the mountain share holds: cells ${(a.mtn * 100).toFixed(2)}%, map ${(a.mapMtn * 100).toFixed(2)}%`);
    check(a.again, "a second call comes from the cache");

    const small = await measure(32);
    check(small.N === 10242 && Math.abs(small.land - a.land) < 0.03, `a coarse grid (n=32) gives about the same land: ${(small.land * 100).toFixed(1)}%`);

    // the cache follows the elevation's settings, not the colours
    await setP({ vegHue: 30 });
    const b = await measure(128);
    check(b.sum === a.sum, "a colour setting leaves the cells as they were");
    const seed0 = await page.evaluate(() => Object.values(window.LAYERS.doc.planets)[0].seed);
    await setP({ seed: seed0 + 1 });
    const s2 = await measure(128);
    console.log(`    after a new seed: ${s2.ms.toFixed(0)} ms (the planet's fields and the cells; the shader already compiled)`);
    check(s2.sum !== a.sum && Math.abs(s2.land - s2.mapLand) < 0.01, `a new seed gives new cells, with the land share kept (${(s2.land * 100).toFixed(2)}%)`);
    await setP({ seed: seed0 });
    const back = await measure(128);
    check(back.sum === a.sum, "the same seed gives the same cells");

    // ---- drainage: every land cell reaches the sea; lakes and the biggest basins, by share of the land ----
    const dr = await page.evaluate(() => {
      const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], t0 = performance.now();
      const D = window.PLANET_GPU.drainage(c, d, id, 128), ms = performance.now() - t0, g = D.cells.grid;
      let land = 0, lake = 0, lost = 0; const basins = new Map();
      for (let k = 0; k < g.N; k++) { if (D.outlet[k]) continue; land += g.area[k]; if (D.level[k] - D.h[k] > 0.0005) lake += g.area[k]; if (!D.outlet[D.basin[k]]) lost++; basins.set(D.basin[k], (basins.get(D.basin[k]) || 0) + g.area[k]); }
      const top = [...basins.values()].sort((a, b) => b - a).slice(0, 5).map((a) => a / land);
      // rivers by the cells upstream at their mouths (Earth: about 100 rivers drain more than 100,000 km², 0.07% of the sphere)
      const mean = 4 * Math.PI / g.N; let mouths = 0;
      for (let k = 0; k < g.N; k++) if (!D.outlet[k] && D.recv[k] >= 0 && D.outlet[D.recv[k]] && D.flow[k] > 0.0007 * 4 * Math.PI) mouths++;
      return { ms, lost, lake: lake / land, top, mouths, again: window.PLANET_GPU.drainage(c, d, id, 128) === D };
    });
    console.log(`    drainage in ${dr.ms.toFixed(0)} ms; lakes ${(dr.lake * 100).toFixed(1)}% of the land; biggest basins ${dr.top.map((v) => (v * 100).toFixed(1) + "%").join(", ")}; ${dr.mouths} rivers over 0.07% of the sphere`);
    check(dr.lost === 0, "every land cell drains to the sea");
    check(dr.again, "the drainage is cached with the cells");
    check(dr.lake < 0.2, `lakes cover ${(dr.lake * 100).toFixed(1)}% of the land`);
    // the Rivers view
    await setP({ view: "rivers" });
    const blue = await page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, W = c.docW, H = c.docH, A = c.readFloat(c.acc[0], 0, 0, W, H); let b = 0, n = 0;
      for (let i = 0; i < W * H; i += 7) { n++; const r = A[i * 4], g = A[i * 4 + 1], bl = A[i * 4 + 2]; if (bl > 0.6 && bl > r + 0.3) b++; } return b / n; });
    check(blue > 0.003 && blue < 0.2, `the Rivers view draws rivers and lakes on ${(blue * 100).toFixed(2)}% of the map`);
    const shotDir = process.argv[2];
    const mapShot = async (name) => {
      if (!shotDir) return;
      fs.mkdirSync(shotDir, { recursive: true });
      const png = await page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, W = c.docW, H = c.docH, A = c.readFloat(c.acc[0], 0, 0, W, H);
        const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const x = cv.getContext("2d"), im = x.createImageData(W, H);
        for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) { const s = ((H - 1 - y) * W + i) * 4, o = (y * W + i) * 4; for (let ch = 0; ch < 3; ch++) im.data[o + ch] = Math.round(Math.pow(Math.min(1, Math.max(0, A[s + ch])), 1 / 2.2) * 255); im.data[o + 3] = 255; }
        x.putImageData(im, 0, 0); return cv.toDataURL("image/png"); });
      fs.writeFileSync(path.join(shotDir, name + ".png"), Buffer.from(png.slice(png.indexOf(",") + 1), "base64"));
    };
    await mapShot("rivers-uneroded");
    await setP({ view: "result" });

    // ---- rainfall: Earth's land rainfall by climate (WorldClim), on the cells and in the menu's numbers ----
    const rn = await page.evaluate(() => {
      const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], G = window.PLANET_GPU;
      const D = G.drainage(c, d, id), g = D.cells.grid, st = G.stats(c, d, id);
      const band = (a, b) => { let s = 0, w = 0; for (let k = 0; k < g.N; k++) { if (D.outlet[k]) continue; const la = Math.abs(Math.asin(g.pos[k * 3 + 1]) * 180 / Math.PI); if (la >= a && la < b) { s += D.rain[k] * g.area[k]; w += g.area[k]; } } return w ? s / w : null; };
      let land = 0, rl = 0;
      for (let k = 0; k < g.N; k++) if (!D.outlet[k]) { land += g.area[k]; rl += D.rain[k] * g.area[k]; }
      // rain-weighted flow: the sum of all water equals the sum of rain x area
      let tot = 0, atOut = 0; for (let k = 0; k < g.N; k++) { tot += D.w[k] * g.area[k]; if (D.outlet[k]) atOut += D.flow[k]; }
      // runoff (Budyko): the share of the rain that runs off, by area
      const ratio = (a, b) => { let r = 0, p = 0; for (let k = 0; k < g.N; k++) { if (D.outlet[k]) continue; const la = Math.abs(Math.asin(g.pos[k * 3 + 1]) * 180 / Math.PI); if (la >= a && la < b) { r += D.runoff[k] * g.area[k]; p += D.rain[k] * g.area[k]; } } return p ? r / p : 0; };
      return { menu: st.landRain, cells: rl / land, tropics: band(0, 10), subtropics: band(18, 32), mid: band(40, 60), polar: band(65, 90), tot, atOut,
        run: { all: ratio(0, 90), tropics: ratio(0, 10), subtropics: ratio(18, 32), desert: (() => { let r = 0, p = 0; for (let k = 0; k < g.N; k++) if (!D.outlet[k] && D.rain[k] > 0 && D.rain[k] < 250) { r += D.runoff[k] * g.area[k]; p += D.rain[k] * g.area[k]; } return p ? r / p : 0; })() } };
    });
    console.log(`    rainfall: land ${rn.menu.toFixed(0)} mm (menu), ${rn.cells.toFixed(0)} mm (cells); tropics ${rn.tropics.toFixed(0)}, subtropics ${rn.subtropics.toFixed(0)}, 40-60° ${rn.mid.toFixed(0)}, polar ${rn.polar.toFixed(0)} mm`);
    check(rn.menu > 450 && rn.menu < 1200 && Math.abs(rn.cells - rn.menu) < 0.25 * rn.menu, `the Earth-like planet's land rainfall is Earth-like (Earth: 802 mm): ${rn.menu.toFixed(0)} mm`);
    // Earth's land: 0-10° about 1800 mm, 18-32° about 520, 40-60° about 550, polar about 300
    check(rn.tropics > rn.subtropics * 2 && rn.polar < rn.tropics / 2 && rn.mid > rn.subtropics * 0.7, "wet tropics, dry subtropics, mid-latitudes about as wet as the subtropics, dry poles");
    check(Math.abs(rn.atOut - rn.tot) < 1e-6 * rn.tot, "all the runoff reaches the sea");
    console.log(`    runoff: ${(rn.run.all * 100).toFixed(0)}% of the land's rain (Earth: about 35%); tropics ${(rn.run.tropics * 100).toFixed(0)}%, subtropics ${(rn.run.subtropics * 100).toFixed(0)}%, deserts (under 250 mm) ${(rn.run.desert * 100).toFixed(1)}%`);
    check(rn.run.all > 0.2 && rn.run.all < 0.5 && rn.run.tropics > 0.25 && rn.run.subtropics < rn.run.tropics && rn.run.desert < 0.05, "the rain that runs off: Earth-like overall, almost none in deserts");
    await setP({ view: "rainfall" });
    const rv = await page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, W = c.docW, H = c.docH, A = c.readFloat(c.acc[0], 0, 0, W, H); let tan = 0, green = 0, n = 0;
      for (let i = 0; i < W * H; i += 5) { n++; const r = A[i * 4], g = A[i * 4 + 1], b = A[i * 4 + 2]; if (r > 0.7 && g > 0.55 && b < 0.6) tan++; if (g > r + 0.1 && g > b) green++; } return { tan: tan / n, green: green / n }; });
    check(rv.tan > 0.003 && rv.green > 0.01, `the Rainfall view shows deserts (${(rv.tan * 100).toFixed(1)}%) and wet land (${(rv.green * 100).toFixed(1)}%)`);
    await mapShot("rainfall");
    await setP({ view: "result" });

    // ---- erosion: worked out in the worker, then the planet is redrawn with it ----
    const waitEro = () => page.waitForFunction(() => { window.LAYERS.flush(); return !window.PLANET_GPU.erosionPending(); }, null, { timeout: 30000, polling: 100 });
    const elev = () => page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], F = c.planetFields.get(id);
      const E = c.readFloat(F.E, 0, 0, window.PLANET_GPU.EW, window.PLANET_GPU.EH); let s = 0; for (let i = 0; i < E.length; i += 4) s += E[i]; return { s, st: window.PLANET_GPU.stats(c, d, id), E: Array.from(E.filter((_, i) => i % 4 === 0)) }; });
    const before = await elev();
    await setP({ erosion: 0.6 });   // not the default 0.5, which the worker already did when the planet was made
    const pendingAtOnce = await page.evaluate(() => { window.LAYERS.flush(); return window.PLANET_GPU.erosionPending(); });
    check(pendingAtOnce, "the erosion is worked out in the background");
    const t0 = Date.now(); await waitEro(); const waited = Date.now() - t0;
    const er = await page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], F = c.planetFields.get(id);
      if (!F.ero) return null;
      // the worker's result is the window's own
      const g = F.ero.cl.grid, h = new Float64Array(g.N); for (let k = 0; k < g.N; k++) h[k] = F.ero.cl.E[k * 4];
      const r = window.EROSION.erode(g, h, { sea: F.ero.sea, strength: d.planets[id].erosion, rain: F.ero.cl.rain.w });
      let same = true; for (let k = 0; k < g.N; k++) if (r.delta[k] !== F.ero.delta[k]) { same = false; break; }
      let lo = 0; for (let k = 0; k < g.N; k++) lo = Math.min(lo, F.ero.delta[k]);
      const D = window.PLANET_GPU.drainage(c, d, id); let land = 0, lake = 0, lost = 0;
      for (let k = 0; k < g.N; k++) { if (D.outlet[k]) continue; land += g.area[k]; if (D.level[k] - D.h[k] > 0.0005) lake += g.area[k]; if (!D.outlet[D.basin[k]]) lost++; }
      return { same, lo, lake: lake / land, lost }; });
    check(!!er, `the erosion arrived after ${waited} ms`);
    const after = await elev();
    let lowered = 0, n = 0; for (let i = 0; i < after.E.length; i++) if (before.E[i] > 0.02) { n++; if (after.E[i] < before.E[i] - 0.01) lowered++; }
    console.log(`    erosion 0.6: deepest cut ${er.lo.toFixed(3)}; ${(lowered / n * 100).toFixed(1)}% of the land lowered by more than 0.01; lakes ${(dr.lake * 100).toFixed(1)}% -> ${(er.lake * 100).toFixed(1)}% of the land`);
    check(er.same, "the worker's erosion is the same as the window's");
    check(lowered / n > 0.05, "the erosion lowers the land's valleys");
    check(Math.abs(after.st.land - before.st.land) < 0.002, `the land share holds: ${(before.st.land * 100).toFixed(2)}% -> ${(after.st.land * 100).toFixed(2)}%`);
    check(Math.abs(after.st.mountains - before.st.mountains) < 0.01, `the mountain share holds: ${(before.st.mountains * 100).toFixed(2)}% -> ${(after.st.mountains * 100).toFixed(2)}%`);
    check(er.lost === 0 && er.lake < dr.lake * 0.6, `every cell still reaches the sea, and the lakes drain: ${(er.lake * 100).toFixed(1)}% of the land`);
    await setP({ view: "rivers" }); await mapShot("rivers-eroded");
    await setP({ view: "elevation" }); await mapShot("elevation-eroded");
    await setP({ view: "result" }); await mapShot("result-eroded");

    // ---- rivers and lakes in the Ocean layer: water colour and roughness on the land, the sea untouched ----
    const water = (riv) => page.evaluate((riv) => { const L = window.LAYERS, P = Object.values(L.doc.planets)[0]; L._debug.beforeChange(""); P.rivers = riv; L._debug.requestCompose(0); L.flush();
      const c = L.composer, W = c.docW, H = c.docH; return { W, H, col: Array.from(c.readFloat(c.acc[0], 0, 0, W, H)), reg: Array.from(L.regions(256)) }; }, riv);
    const w0 = await water(0), w1 = await water(15);
    await mapShot("result-rivers");
    let landPx = 0, changed = 0, seaChanged = 0, seaPx = 0;
    for (let i = 0; i < w0.W * w0.H; i++) {
      const d = Math.abs(w0.col[i * 4] - w1.col[i * 4]) + Math.abs(w0.col[i * 4 + 1] - w1.col[i * 4 + 1]) + Math.abs(w0.col[i * 4 + 2] - w1.col[i * 4 + 2]);
      const sea = w0.col[i * 4 + 2] > w0.col[i * 4] + 0.02 && w0.col[i * 4 + 2] > w0.col[i * 4 + 1];   // the sea's blues, without rivers
      if (sea) { seaPx++; if (d > 0.02) seaChanged++; } else { landPx++; if (d > 0.02) changed++; }
    }
    const lakeReg = w1.reg.filter((v, i) => v === 2 && w0.reg[i] !== 2).length;
    const rd = await page.evaluate(() => { const L = window.LAYERS, c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], r = window.PLANET_GPU.riverData(c, d, id), R = d.planets[id].radiusKm ?? 6371;
      const D = window.PLANET_GPU.drainage(c, d, id), g = D.cells.grid; let hw = 0; for (let k = 0; k < g.N; k++) hw = Math.max(hw, r.hw[k]);
      // the lakes that dry back: where evaporation beats the inflow, i.e. drier than the lakes that stay full
      let dryRun = 0, dryN = 0, fullRun = 0, fullN = 0;
      for (let k = 0; k < g.N; k++) { if (D.outlet[k] || !(D.level[k] > D.h[k] + 1e-9)) continue; const full = r.level[k] >= D.level[k] - 1e-9;
        if (full) { fullRun += D.runoff[k]; fullN++; } else { dryRun += D.runoff[k]; dryN++; } }
      return { widest: hw * 2 * R, lakes: r.lakes, terminal: r.terminal, dry: r.dry, share: r.lakeShare, dryRun: dryN ? dryRun / dryN : 0, fullRun: fullN ? fullRun / fullN : 0 }; });
    console.log(`    rivers: ${(changed / landPx * 100).toFixed(1)}% of the land's pixels; widest ${rd.widest.toFixed(1)} km (the Amazon: 3.6 km); lakes ${(rd.share * 100).toFixed(2)}% of the land (Earth: about 1.8%), ${rd.terminal} of ${rd.lakes} terminal (${rd.dry} dry); runoff at the lakes kept ${rd.fullRun.toFixed(0)} mm, dried ${rd.dryRun.toFixed(0)} mm`);
    check(changed / landPx > 0.003 && changed / landPx < 0.15 && seaChanged < seaPx * 0.002, `rivers and lakes on ${(changed / landPx * 100).toFixed(1)}% of the land; the sea untouched but at river mouths (${seaChanged} of ${seaPx} pixels)`);
    check(rd.widest > 0.5 && rd.widest < 15, `the widest river is a real river's width: ${rd.widest.toFixed(1)} km`);
    check(rd.share > 0.001 && rd.share < 0.03 && rd.terminal > 0 && rd.dryRun < rd.fullRun, "lakes as Earth has them: a few % of the land at most, the dry ones where little runs off");
    check(lakeReg > 0, `lakes are water for Provinces (${lakeReg} cells of the region map)`);
    // an export doesn't wait for the worker: a new strength, at once
    const sync = await page.evaluate(() => { const L = window.LAYERS, c = L.composer, d = L.doc, P = Object.values(d.planets)[0];
      L._debug.beforeChange(""); P.erosion = 0.8; L._debug.requestCompose(0); L.flush();
      const F0 = c.planetFields.get(Object.keys(d.planets)[0]), before = !!F0.ero;
      c.syncPlanet = true; const F = window.PLANET_GPU.fields(c, d, window.PLANET_GPU.terrainOf(d, Object.keys(d.planets)[0])); c.syncPlanet = false;
      return { before, after: !!F.ero }; });
    check(!sync.before && sync.after, "an export works the erosion out at once");
    // a dry world has no rain and no rivers
    await setP({ fluid: "none" });
    const dry = await page.evaluate(() => { const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], G = window.PLANET_GPU;
      const D = G.drainage(c, d, id); let m = 0; for (let k = 0; k < D.cells.grid.N; k++) m = Math.max(m, D.flow[k]); return { rain: G.stats(c, d, id).landRain, flow: m }; });
    check(dry.rain === 0 && dry.flow === 0, "a world without water has no rain and no rivers");
    await setP({ fluid: "liquid" });
    await waitEro();
    // back to none: the planet is exactly as it was
    await setP({ erosion: 0 });
    const none = await elev();
    check(none.s === before.s, "Erosion 0 gives the planet exactly as before");

    // the land guide: paint land in open ocean, and the cells there rise
    const seaUV = await page.evaluate(() => { window.LAYERS.flush();
      const w = 256, h = 128, r = window.LAYERS.regions(w);
      for (let y = 40; y < 88; y++) for (let x = 0; x < w; x++) {
        let ok = true;
        for (let dy = -10; dy <= 10 && ok; dy++) for (let dx = -10; dx <= 10 && ok; dx++) { const yy = y + dy, xx = (x + dx + w) % w; if (r[yy * w + xx] !== 3) ok = false; }
        if (ok) return [(x + 0.5) / w, (y + 0.5) / h];
      }
      return null;
    });
    check(!!seaUV, "found open ocean at " + seaUV);
    const cellAt = (uv) => page.evaluate((uv) => {
      const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], cl = window.PLANET_GPU.cells(c, d, id, 128);
      const lo = uv[0] * 2 * Math.PI, la = (0.5 - uv[1]) * Math.PI, k = cl.grid.nearest(Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo));
      return cl.E[k * 4];
    }, uv);
    const e0 = await cellAt(seaUV);
    // the brush paints the guide when the Terrain layer is selected
    await page.evaluate(() => { const L = window.LAYERS; L.selectLayer(L.doc.layers.find((l) => l.type === "planetTerrain").id); });
    await page.evaluate(() => { window.LAYERS.setTool("brush"); const b = window.LAYERS.brush; b.size = 6; b.hardness = 0.6; b.flow = 1; b.guideSea = false; });
    await page.evaluate((uv) => { const L = window.LAYERS; L.pointerDown(uv, { altKey: false, pointerType: "mouse" }); L.pointerMove([uv[0] + 0.004, uv[1]], { pointerType: "mouse" }); L.pointerUp(); }, seaUV);
    const e1 = await cellAt(seaUV);
    check(e0 < 0 && e1 > 0, `the land guide raises the cells: ${e0.toFixed(3)} -> ${e1.toFixed(3)}`);
    await page.evaluate(() => window.LAYERS.undo());
    const e2 = await cellAt(seaUV);
    check(Math.abs(e2 - e0) < 1e-6, "undo puts them back");

    check(errors.length === 0, "no errors in the window" + (errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""));
  } catch (e) { fails++; console.log("FAIL:", e.stack || e.message); }
  await app.close();
  console.log(fails ? `${fails} failed` : "all passed");
  process.exit(fails ? 1 : 0);
})();

// Provinces on a generated planet, in the real app (Playwright, as test/planet.js): each province is land or water, the
// number asked for holds, ice over the sea is sea, terrain types are what is drawn there (mountains, forest, desert), a
// new planet or climate brings a new layout or terrain, and an edited one is kept.
//   node test/provinces.js [template] [seed] [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
const tpl = process.argv[2] || "Planet: Tundra", seed = +(process.argv[3] || 386340438), out = process.argv[4];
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
  // the layout has stopped changing: the same for 1.5 s with nothing generating (the erosion comes from a worker)
  const settled = () => page.evaluate(async () => {
    let last = "", since = performance.now(); const t0 = since;
    while (performance.now() - t0 < 40000) {
      const F = Object.keys(window.LAYERS.doc.planets).map((id) => (window.LAYERS.composer.planetFields || new Map()).get(id)), P = Object.values(window.LAYERS.doc.planets);
      const eroding = P.some((p, k) => p.erosion > 0 && !(F[k] && F[k].ero));
      const S = PROV._debug.getState(); let h = 0; for (let i = 0; i < S.county.length; i++) h = (h * 31 + S.county[i]) | 0;
      const key = h + "/" + S.counties.length;
      if (key !== last || eroding || PROV._debug.idle()) { last = key; since = performance.now(); }
      if (performance.now() - since > 1500) return true;
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  });
  const measure = () => page.evaluate(() => {
    const L = window.LAYERS, { W, H, county, counties, provinces } = PROV._debug.getState(), r = L.regions(W, true), wat = (v) => v === 2 || v === 3 || v === 5 || v === 6;
    let tot = 0, sea = 0, iced = 0, wrong = 0; const pa = {}, pw = {};
    for (let i = 0; i < W * H; i++) { const a = Math.cos((0.5 - ((i / W | 0) + 0.5) / H) * Math.PI), p = counties[county[i]].prov; tot += a; pa[p] = (pa[p] || 0) + a;
      if (wat(r[i])) { sea += a; pw[p] = (pw[p] || 0) + a; if (r[i] === 6) iced += a; } }
    let water = 0, mixed = 0, named = 0; const n = Object.keys(pa).length;
    for (const p in pa) { const f = (pw[p] || 0) / pa[p]; if (f > 0.5) water++; wrong += Math.min(f, 1 - f) * pa[p]; if (f > 0.25 && f < 0.75) mixed++;
      if (/Ocean|Lake|Lava/.test(provinces[p].terrain) === f > 0.5) named++; }
    const v = PROV._debug.validate(), nc = {}; counties.forEach((c) => { if (c) nc[c.prov] = (nc[c.prov] || 0) + 1; });
    const per = (wet) => { const k = Object.keys(pa).filter((p) => (pw[p] || 0) / pa[p] > 0.5 === wet && !/Lake/.test(provinces[p].terrain)); return k.length ? k.reduce((s, p) => s + nc[p], 0) / k.length : 0; };
    return { n, water, land: n - water, perLand: per(false), perWater: per(true), mixed, named, counties: v.nC, sea: sea / tot, iced: iced / tot, wrong: wrong / tot, issues: v.issues.map((i) => i.msg), errs: v.issues.filter((i) => i.lvl === "err").length, lakes: provinces.filter((p) => p && /Lake/.test(p.terrain)).length };
  });
  const good = (m, what) => {
    console.log("   ", what, JSON.stringify(m));
    check(m.n === 35, `${what}: ${m.n} provinces of the 35 asked for (${m.land} land, ${m.water} water, ${m.lakes} lakes)`);
    check(m.wrong < 0.02 && m.mixed === 0, `${what}: ${(m.wrong * 100).toFixed(2)}% of the surface on the wrong side of the coast`);
    const w = m.sea / 1.75;   // WATER_SIZE in provinces.js
    check(Math.abs(m.water / m.n - w / (w + 1 - m.sea)) < 0.15, `${what}: water provinces go by the sea's share, each 1.75 x a land one (${(m.sea * 100).toFixed(0)}%, ${(m.iced * 100).toFixed(0)}% under ice)`);
    if (m.sea > 0.2 && m.sea < 0.9) check(m.perWater > m.perLand * 1.15, `${what}: ocean provinces are bigger (${m.perWater.toFixed(1)} cells each, land ${m.perLand.toFixed(1)})`);
    check(m.named === m.n && m.errs === 0, `${what}: terrain types match, each province in one piece ${m.issues}`);
  };
  const shot = async (n) => { if (out) { fs.mkdirSync(out, { recursive: true }); await page.screenshot({ path: path.join(out, tpl.replace(/\W+/g, "") + "-" + n + ".png") }); } };
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps && window.maps.base, null, { timeout: 30000 });
    // the layout is made on the opening planet first, then the planet changes under it
    await page.click("#tabProv");
    await settled();
    await page.evaluate(([t, s]) => window.LAYERS.newFromTemplate(t, s), [tpl, seed]);
    check(await settled(), "the layout settles");
    good(await measure(), "a new planet");
    await shot("followed");
    await page.evaluate(() => { document.getElementById("pgSeed").value = 5; return PROV._debug.generate(); });
    good(await measure(), "Generate");
    await shot("generated");
    // border detail: longer borders than straight ones, the same for the same seed, each county in one piece; drawn as smooth lines
    const br = await page.evaluate(async () => {
      const D = PROV._debug, e = document.getElementById("pgDetail"), was = e.value, run = async (v) => { e.value = v; await D.generate(); const { W, H, county } = D.getState(), reg = window.LAYERS.regions(W, true); let len = 0, h = 0;
        const wat = (k) => k === 2 || k === 3 || k === 5 || k === 6;
        for (let y = 40; y < H - 40; y++) for (let x = 0; x < W; x++) { const i = y * W + x, r = y * W + (x + 1) % W; h = (h * 31 + county[i]) | 0; for (const j of [r, i + W]) if (county[i] !== county[j] && wat(reg[i]) === wat(reg[j])) len++; }
        return { len, h, n: D.validate().nC, errs: D.validate().issues.filter((k) => k.lvl === "err").length }; };
      const flat = await run(0), full = await run(1), a = await run(was), b = await run(was);
      const cv = PROV.overlayCanvas, c = document.createElement("canvas"); c.width = cv.width; c.height = 64; const x = c.getContext("2d"); x.drawImage(cv, 0, -cv.height / 2); const p = x.getImageData(0, 0, c.width, 64).data;
      let dark = 0, drawn = 0; for (let i = 0; i < p.length; i += 4) { if (p[i + 3] > 40) drawn++; if (p[i + 3] > 200 && p[i] + p[i + 1] + p[i + 2] < 90) dark++; }
      return { flat, full, a, b, w: cv.width, dark: dark / (p.length / 4), drawn: drawn / (p.length / 4) };
    });
    console.log("    borders:", JSON.stringify(br));
    check(br.a.len > br.flat.len * 1.1 && br.full.len > br.a.len, `border detail makes ragged borders (${br.flat.len} straight, ${br.a.len} by default, ${br.full.len} at 1)`);
    check(br.a.h === br.b.h && !br.flat.errs && !br.full.errs && !br.a.errs, "the same seed gives the same counties, each in one piece");
    check(br.w === 4096 && br.drawn > 0.99 && br.dark > 0.001 && br.dark < 0.1, `the overlay draws thin lines (${(br.dark * 100).toFixed(1)}% of it)`);
    // terrain types against the maps: mountains from the regions, green and bare ground from the basecolor's own pixels
    const types = () => page.evaluate(() => {
      const L = window.LAYERS, c = L.composer, { W, H, county, counties, provinces } = PROV._debug.getState(); L.flush();
      const r = L.regions(W, true), g = window.getGround(), px = c.thumb("base", W, H), S = {}; let both = 0, either = 0;
      for (let i = 0; i < W * H; i++) { const a = Math.cos((0.5 - ((i / W | 0) + 0.5) / H) * Math.PI), p = counties[county[i]].prov;
        if (r[i] > 1 && r[i] !== 4) continue;
        const gi = Math.floor(((i / W | 0) + 0.5) / H * g.H) * g.W + Math.floor((i % W + 0.5) / W * g.W), m = r[i] === 1;
        if (r[i] < 2) { if (m && g.mtn[gi] > 0.5) both += a; if (m || g.mtn[gi] > 0.5) either += a; }
        const s = S[p] = S[p] || { a: 0, m: 0, green: 0 }; s.a += a; if (m || g.mtn[gi] > 0.5) s.m += a; s.green += (px[i * 4 + 1] - px[i * 4]) * a; }
      return { align: both / either, provs: provinces.filter((p) => p && S[p.id] && !/Ocean|Lake|Lava/.test(p.terrain)).map((p) => ({ t: p.terrain.split("DA_Terrain_").pop(), m: S[p.id].m / S[p.id].a, green: S[p.id].green / S[p.id].a })) }; });
    const ty = await types(), kinds = {}; ty.provs.forEach((p) => { kinds[p.t] = (kinds[p.t] || 0) + 1; });
    console.log("    land:", JSON.stringify(kinds), "ground against map", ty.align.toFixed(3));
    check(ty.align > 0.75, `the ground read for provinces lies where the map draws it (${(ty.align * 100).toFixed(0)}% overlap)`);
    check(ty.provs.every((p) => p.t === "Mountain" ? p.m > 0.33 : p.t === "Hills" ? p.m > 0.23 && p.m < 0.37 : p.m < 0.27), "Mountain provinces are on mountains, Hills on some, the rest on few");
    const mean = (re) => { const v = ty.provs.filter((p) => re.test(p.t)); return v.length ? v.reduce((s, p) => s + p.green, 0) / v.length : null; }, gF = mean(/Forest|Jungle/), gD = mean(/Desert/), gO = mean(/Plains|Desert/);
    if (gF !== null && gO !== null) check(gF > gO, `forest provinces are drawn greener than open ones (${gF.toFixed(1)} against ${gO.toFixed(1)})`);
    if (gD !== null) check(gD < 0, `desert provinces are drawn brown (${gD.toFixed(1)})`);
    // a drier climate on the same coastline: the terrain types follow, the borders stay
    const state = () => page.evaluate(() => { const S = PROV._debug.getState(); let h = 0; for (const v of S.county) h = (h * 31 + v) | 0; return { h, desert: S.provinces.filter((p) => p && /Desert/.test(p.terrain)).length, t: S.provinces.map((p) => p && p.terrain).join() }; });
    const c0 = await state();
    await page.evaluate(() => { const L = window.LAYERS, P = Object.values(L.doc.planets)[0]; L._debug.beforeChange(""); P.moisture = 0.25; P.tempOffset = (P.tempOffset || 0) + 12; P.seaIce = P.polarIce = false; L._debug.requestCompose(0); });
    await page.waitForFunction((t) => PROV._debug.getState().provinces.map((p) => p && p.terrain).join() !== t, c0.t, { timeout: 20000 }).catch(() => {});
    await settled();
    const c1 = await state();
    check(c1.desert > c0.desert || (c0.desert > 5 && c1.desert >= c0.desert), `a hot dry climate turns provinces to desert (${c0.desert} -> ${c1.desert})`);
    // an edit is kept when the planet changes
    const sum = () => page.evaluate(() => PROV._debug.getState().counties.map((c) => c ? c.prov : -1).join());
    await page.evaluate(() => { const p = PROV._debug.getState().provinces.filter(Boolean); PROV._debug.mergeProvinceInto(p[1].id, p[0].id); });
    const s0 = await sum();
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Earth-like", 99));
    await settled();
    check((await sum()) === s0, "an edited layout is kept when the planet changes");
    // oceans have no counties in the saved file, keep their provinces, and open again as they were
    const ex = await page.evaluate(async () => {
      await PROV._debug.generate();   // the merge above can leave a province in two pieces
      const D = PROV._debug, look = () => { const d = D.buildExport().data, f = d.provinceField, oc = new Set(f.provinces.filter((p) => /Ocean$/.test(p.terrainType)).map((p) => p.provinceIndex)), own = {};
        f.counties.forEach((c) => { own[c.owningProvinceIndex] = (own[c.owningProvinceIndex] || 0) + 1; });
        let bad = 0, none = 0; d.countyOfPixel.forEach((c, i) => { const r = d.regionOfPixel[i]; if (r < 0) none++; if (oc.has(r) ? c !== -1 : !(c >= 0 && f.counties[c].countyIndex === c && f.counties[c].owningProvinceIndex === r)) bad++; });
        return { d, oceans: oc.size, n: f.provinces.length, counties: f.counties.length, inOcean: f.counties.filter((c) => oc.has(c.owningProvinceIndex)).length, bare: f.provinces.filter((p) => !oc.has(p.provinceIndex) && !own[p.provinceIndex]).length, bad, none }; };
      const a = look(); document.getElementById("pgOceanC").click(); const on = look(); document.getElementById("pgOceanC").click();
      D.loadFromColony(JSON.parse(JSON.stringify(a.d))); const b = look(), errs = D.validate().issues.filter((i) => i.lvl === "err").map((i) => i.msg);
      const same = ["regionOfPixel", "countyOfPixel"].every((k) => a.d[k].join() === b.d[k].join()) && JSON.stringify(a.d.provinceField.provinces.map((p) => [p.terrainType, p.neighborProvinceIndices])) === JSON.stringify(b.d.provinceField.provinces.map((p) => [p.terrainType, p.neighborProvinceIndices]));
      const file = JSON.stringify(a.d), regionSame = a.d.regionOfPixel.join() === on.d.regionOfPixel.join(); for (const o of [a, on, b]) delete o.d;
      return { a, on, b, errs, same, regionSame, file };
    });
    console.log("    export:", JSON.stringify(ex.a), "with ocean counties:", JSON.stringify(ex.on));
    check(ex.a.oceans > 0 && ex.a.inOcean === 0 && ex.a.bad === 0 && ex.a.none === 0 && ex.a.bare === 0, `the saved file has ${ex.a.oceans} ocean provinces without counties, every pixel in a province, counties in all the others`);
    check(ex.on.inOcean > ex.on.oceans && ex.regionSame, "Counties in oceans saves them, on the same provinces");
    check(ex.same && ex.errs.length === 0, "the file opens again as it was " + ex.errs);
    if (out) fs.writeFileSync(path.join(out, "export.json"), JSON.stringify(Object.assign({ schemaVersion: 1 }, JSON.parse(ex.file))));
  } finally { await app.close(); }
  if (errors.length) { console.log(errors.join("\n")); fails++; }
  process.exitCode = fails ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });

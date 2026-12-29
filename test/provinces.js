// Provinces on a generated planet, in the real app (Playwright, as test/planet.js): each province is land or water, the
// number asked for holds, ice over the sea is sea, a new planet brings a new layout and an edited one is kept.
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
    const v = PROV._debug.validate();
    return { n, water, land: n - water, mixed, named, counties: v.nC, sea: sea / tot, iced: iced / tot, wrong: wrong / tot, issues: v.issues.map((i) => i.msg), errs: v.issues.filter((i) => i.lvl === "err").length, lakes: provinces.filter((p) => p && /Lake/.test(p.terrain)).length };
  });
  const good = (m, what) => {
    console.log("   ", what, JSON.stringify(m));
    check(m.n === 35, `${what}: ${m.n} provinces of the 35 asked for (${m.land} land, ${m.water} water, ${m.lakes} lakes)`);
    check(m.wrong < 0.02 && m.mixed === 0, `${what}: ${(m.wrong * 100).toFixed(2)}% of the surface on the wrong side of the coast`);
    check(Math.abs(m.water / m.n - m.sea) < 0.15, `${what}: water provinces go by the sea's share (${(m.sea * 100).toFixed(0)}%, ${(m.iced * 100).toFixed(0)}% under ice)`);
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
    // an edit is kept when the planet changes
    const sum = () => page.evaluate(() => PROV._debug.getState().counties.map((c) => c ? c.prov : -1).join());
    await page.evaluate(() => { const p = PROV._debug.getState().provinces.filter(Boolean); PROV._debug.mergeProvinceInto(p[1].id, p[0].id); });
    const s0 = await sum();
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Earth-like", 99));
    await settled();
    check((await sum()) === s0, "an edited layout is kept when the planet changes");
  } finally { await app.close(); }
  if (errors.length) { console.log(errors.join("\n")); fails++; }
  process.exitCode = fails ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });

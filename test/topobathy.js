// The Topobathy elevation in the real app (Playwright, as test/ui.js), as the Planet generator's Terrain and Ocean
// layers now carry it: the land fraction holds, a dry world has no water, the fluid fills the basins, the land guide
// paints land into the sea, regions come from it, and it saves and opens again. (test/planet.js: the rest of the planet.)
//   node test/topobathy.js [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }

const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pr-topo-"));
fs.mkdirSync(out, { recursive: true });
const check = (ok, what) => { if (!ok) throw new Error(what); console.log("ok:", what); };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pr-profile-"));
  fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ outDir: path.join(profile, "out") }));
  const app = await pw._electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, "..")], env: Object.assign({}, process.env, { PR_USER_DATA: profile }) });
  const page = await app.firstWindow();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.setViewportSize({ width: 1680, height: 960 });
  const shot = async (n) => { await page.waitForTimeout(700); await page.screenshot({ path: path.join(out, n + ".png") }); console.log("shot", n); };
  const settle = () => page.waitForTimeout(500);
  // the region map's shares (area-weighted): land, mountain, water, deep, ice, lava
  const shares = () => page.evaluate(() => {
    window.LAYERS.flush();
    const w = 256, h = 128, r = window.LAYERS.regions(w), s = [0, 0, 0, 0, 0, 0]; let t = 0;
    for (let y = 0; y < h; y++) { const k = Math.cos(((y + 0.5) / h - 0.5) * Math.PI); for (let x = 0; x < w; x++) { s[r[y * w + x]] += k; t += k; } }
    return s.map((v) => v / t);
  });
  const setP = (o) => page.evaluate((o) => {
    const L = window.LAYERS, P = Object.values(L.doc.planets)[0];
    L._debug.beforeChange(""); Object.assign(P, o); L._debug.requestCompose(0); L.refresh();
  }, o);
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps && window.maps.base, null, { timeout: 30000 });
    check((await page.evaluate(() => window.LAYERS.TEMPLATES)).includes("Planet: Earth-like"), "the generator's templates are listed");
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Earth-like", 4242));
    // the elevation alone: the ice layer's region would cover the poles
    await page.evaluate(() => { const L = window.LAYERS; L.doc.layers.forEach((l) => { if (l.type === "planetIce") l.visible = false; }); });
    await setP({ landFraction: 0.35 });
    await settle();
    check(await page.isVisible("#planetNew"), "the Generators row has the Planet generator");
    await page.evaluate(() => window.LAYERS.selectLayer(window.LAYERS.doc.layers[0].id));
    await shot("01-earthlike");
    let s = await shares();
    const land = s[0] + s[1], wet = s[2] + s[3];
    check(Math.abs(land - 0.35) < 0.06, `the land fraction holds (35%): ${(land * 100).toFixed(1)}% land, ${(wet * 100).toFixed(1)}% water`);
    check(s[3] > 0.1 && s[2] > 0.01, "the sea has shallows and deep water");

    await setP({ landFraction: 0.7 });
    s = await shares();
    check(Math.abs(s[0] + s[1] - 0.7) < 0.06, "70% land: " + ((s[0] + s[1]) * 100).toFixed(1) + "%");

    await setP({ landFraction: 0.35, fluid: "none" });
    s = await shares();
    check(s[2] + s[3] + s[5] === 0, "a dry world has no water (ice is the polar caps layer): " + s.map((v) => v.toFixed(3)));
    await shot("02-dry");

    await setP({ fluid: "liquid", fluidLevel: -0.4 });
    s = await shares();
    check(s[2] + s[3] > 0.05 && s[2] + s[3] < 0.6, "a low fluid level leaves dry shelves: " + ((s[2] + s[3]) * 100).toFixed(1) + "% water");
    await setP({ fluid: "lava", fluidLevel: 0 });
    s = await shares();
    check(s[5] > 0.4, "lava fills the basins as lava: " + (s[5] * 100).toFixed(1) + "%");
    await setP({ fluid: "liquid" });

    for (const v of ["elevation", "continents", "plates"]) { await setP({ view: v }); await shot("03-view-" + v); }
    await setP({ view: "result" });

    // the land guide: paint land in the middle of a sea (on the flat map's uv via the brush API)
    const seaUV = await page.evaluate(() => {
      const w = 256, h = 128, r = window.LAYERS.regions(w);
      // a deep-water pixel far from land
      for (let y = 40; y < 88; y++) for (let x = 0; x < w; x++) {
        let ok = true;
        for (let dy = -10; dy <= 10 && ok; dy++) for (let dx = -10; dx <= 10 && ok; dx++) { const yy = y + dy, xx = (x + dx + w) % w; if (r[yy * w + xx] !== 3) ok = false; }
        if (ok) return [(x + 0.5) / w, (y + 0.5) / h];
      }
      return null;
    });
    check(!!seaUV, "found open ocean at " + seaUV);
    const regAt = (uv) => page.evaluate((uv) => { window.LAYERS.flush(); const r = window.LAYERS.regions(256); return r[Math.floor(uv[1] * 128) * 256 + Math.floor(uv[0] * 256)]; }, uv);
    await page.evaluate(() => { window.LAYERS.setTool("brush"); const b = window.LAYERS.brush; b.size = 6; b.hardness = 0.6; b.flow = 1; b.guideSea = false; });
    await page.evaluate((uv) => { const L = window.LAYERS; L.pointerDown(uv, { altKey: false, pointerType: "mouse" }); L.pointerMove([uv[0] + 0.004, uv[1]], { pointerType: "mouse" }); L.pointerUp(); }, seaUV);
    const r1 = await regAt(seaUV);
    check(r1 === 0 || r1 === 1, "the guide raised land in the open ocean (region " + r1 + ")");
    await shot("04-guide");
    await page.evaluate(() => window.LAYERS.undo());
    check((await regAt(seaUV)) === 3, "undo takes the island away");
    await page.evaluate(() => window.LAYERS.redo());
    check((await regAt(seaUV)) <= 1, "redo brings it back");

    // the plates' crust and closing speed have no jumps (they cut cliffs through land and coast where three plates meet)
    const jumps = await page.evaluate(() => {
      const c = window.LAYERS.composer, K = window.ComposerConst, T = window.GENERATORS.topobathy.parts, P0 = Object.values(window.LAYERS.doc.planets)[0], W = 1024, H = 512, out = [];
      const t = c.tex(W, H, "rgba32f", null, { nearest: true });
      for (const [seed, plates] of [[1234, 12], [7, 12], [99, 24], [21, 5], [3, 2]]) {
        const P = Object.assign({}, P0, { seed, plates }), st = T.thresholds(c, P);
        c.use(c.prog("test:jumps", K.HEAD + K.NOISE + T.LIB + T.ELEV + `out vec4 o; void main() { vec3 P = sphereP( mapUV() ), a = normalize( cross( P, vec3( 0.31, 0.9, 0.2 ) ) ), b = cross( P, a ); Plates p = plates( P ); float m = 0.0, n = 0.0;
          for( int i = 0; i < 4 + uLoop0; ++i ) { Plates q = plates( normalize( P + ( i < 2 ? a : b ) * ( i % 2 == 0 ? 8e-4 : -8e-4 ) ) ); m = max( m, abs( p.crust - q.crust ) ); n = max( n, abs( p.conv - q.conv ) * exp( -p.bd * p.bd / 0.01 ) ); }
          o = vec4( m, n, 0.0, 1.0 ); }`));
        T.elevUniforms(c, P, st, null); c.draw([t], W, H, { fullW: W, fullH: H, offY: 0 });
        const f = c.readFloat(t, 0, 0, W, H); let m = 0, bad = 0; for (let i = 0; i < f.length; i += 4) { const v = Math.max(f[i], f[i + 1]); if (!(v < 0.05)) bad++; m = Math.max(m, v); }
        out.push({ seed, plates, bad, max: +m.toFixed(3) });
      }
      c.free(t); window.LAYERS._debug.requestCompose(0); return out;
    });
    check(jumps.every((j) => j.bad === 0), "no jumps where plates meet: " + JSON.stringify(jumps));

    // save and open again: the guide raster and the settings come back
    const file = path.join(profile, "Topo.dplanet");
    await page.evaluate(async (file) => { const p = window.LAYERS.payload(); await window.native.api("/api/doc/save", Object.assign({ path: file }, p)); }, file);
    await page.evaluate(() => window.LAYERS.newFromTemplate("Blank"));
    await page.evaluate((file) => window.LAYERS.openPath(file), file);
    await settle();
    check((await regAt(seaUV)) <= 1, "the saved document opens with its land guide");
    check((await page.evaluate(() => Object.values(window.LAYERS.doc.planets)[0].landFraction)) === 0.35, "and its settings");

    for (const t of ["Planet: Ocean world", "Planet: Mars-like", "Planet: Lava world"]) {
      await page.evaluate((t) => window.LAYERS.newFromTemplate(t, 777), t);
      await settle();
      await shot("05-" + t.split(" ")[1].toLowerCase());
    }
    s = await shares();
    check(s[5] > 0.2, "the lava world has lava: " + (s[5] * 100).toFixed(1) + "%");
  } catch (e) {
    try { await page.screenshot({ path: path.join(out, "failed.png") }); } catch (x) { /* closed */ }
    console.log(errors.join("\n"));
    throw e;
  } finally {
    await app.close();
  }
  if (errors.length) { console.log(errors.join("\n")); process.exitCode = 1; }
  else console.log("no console errors");
  fs.rmSync(profile, { recursive: true, force: true });
  console.log("screenshots in", out);
})().catch((e) => { console.error(e); process.exit(1); });

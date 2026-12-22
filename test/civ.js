// The Civilisation generator in the real app (Playwright, as test/planet.js): the 🏙 Civilisation… button makes a
// planet with a Civilisation layer when there's none, or adds the layer to the planet there is (Cancel takes it away);
// Earth today builds and farms Earth's shares of land (Esri land cover in TerraMesh: 3.4% and 12.2%) and puts the
// built land where it's warm and wet enough rather than at the poles; the presets give an ecumenopolis, ring cities and
// nothing; lights reach the emissive map; the layer saves with the document.
//   node test/civ.js [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }

const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pr-civ-"));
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
  const types = () => page.evaluate(() => window.LAYERS.doc.layers.map((l) => l.type).join(","));
  const civ = () => page.evaluate(() => { window.LAYERS.flush(); const d = window.LAYERS.doc; return window.CIV.stats(window.LAYERS.composer, Object.keys(d.planets)[0]); });
  const preset = async (n) => { await page.selectOption("#pmBody select", n); await page.waitForTimeout(300); return civ(); };
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps.base, null, { timeout: 30000 });

    // no planet: the button makes one, with a civilisation, and opens its tab
    await page.click("#civNew");
    await page.waitForFunction(() => window.PLANET_MENU.state && window.PLANET_MENU.state.tab === "Civilisation", null, { timeout: 60000 });
    check((await types()) === "planetTerrain,planetCover,planetOcean,planetIce,planetCiv,planetClouds", "no planet: a new one with a Civilisation layer under the clouds");
    await page.evaluate(() => { const d = window.LAYERS.doc; d.planets[Object.keys(d.planets)[0]].seed = 4242; window.LAYERS.planet.requestCompose(0); });
    let s = await civ();
    check(Math.abs(s.built - 0.0343) < 0.002 && Math.abs(s.farm - 0.122) < 0.005 && s.cities > 100 && s.roads > 50,
      `Earth today: ${(s.built * 100).toFixed(2)}% of land built, ${(s.farm * 100).toFixed(1)}% farmed, ${s.cities} cities, ${s.roads} roads (Earth 3.4%, 12.2%)`);
    // built land follows Earth's climate: little where it's frozen
    const zon = await page.evaluate(() => {
      const c = window.LAYERS.composer, d = window.LAYERS.doc, Z = c.civFields.get(Object.keys(d.planets)[0]);
      const W = 1024, H = 512, D = c.readFloat(Z.D, 0, 0, W, H), F = c.planetFields.get(Object.keys(d.planets)[0]), C = c.readFloat(F.C, 0, 0, 256, 128);
      let cold = 0, nc = 0, mild = 0, nm = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const T = C[((y >> 2) * 256 + (x >> 2)) * 4], b = D[(y * W + x) * 4];
        if (T < -10) { cold += b; nc++; } else if (T > 5 && T < 25) { mild += b; nm++; } }
      return { cold: nc ? cold / nc : 0, mild: nm ? mild / nm : 0 }; });
    check(zon.mild > zon.cold * 20, `built where it's mild (mean share ${zon.mild.toFixed(4)}), hardly where it's frozen (${zon.cold.toFixed(5)})`);
    const em = await page.evaluate(() => { const c = window.LAYERS.composer, W = c.docW, H = c.docH, px = c.readRGBA(c.finals.emissive, 0, 0, W, H); let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 20) n++; return n / (W * H); });
    check(em > 0.001, `the lights reach the emissive map (${(em * 100).toFixed(2)}% of it lit)`);
    await shot("civ-earth");

    // cities on rivers: once the erosion is in, the rivers are drawn and a share of the cities sits on them
    await page.waitForFunction(() => { window.LAYERS.flush(); return !window.PLANET_GPU.erosionPending(); }, null, { timeout: 30000, polling: 100 });
    const rv = await page.evaluate(() => {
      const L = window.LAYERS; L.flush(); const c = L.composer, d = L.doc, id = Object.keys(d.planets)[0], P = d.planets[id], G = window.PLANET_GPU, K = window.ComposerConst;
      const F = c.planetFields.get(id), Z = c.civFields.get(id), RG = G.riverGeom(c, d, id, F);
      const near = Z.cities.map((q) => RG.dist(q.p).d * RG.R), on = Z.cities.filter((q) => q.river);
      const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
      // the shader's own river at the cities, and its warp at random points against the CPU's (riverWarp)
      const pts = on.map((q) => q.p); let s = 7; const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
      while (pts.length < 2048) { const z = rnd() * 2 - 1, a = rnd() * 2 * Math.PI, r = Math.sqrt(1 - z * z); pts.push([r * Math.cos(a), z, r * Math.sin(a)]); }
      const W = 64, H = 32, data = new Float32Array(W * H * 4); pts.forEach((p, i) => data.set([p[0], p[1], p[2], 1], i * 4));
      const src = c.tex(W, H, 'rgba32f', data, { nearest: true }), dst = c.tex(W, H, 'rgba32f', null, { nearest: true });
      c.use(c.prog('test:rivers', K.HEAD + K.NOISE + G.RIVERS + `
uniform sampler2D uPts; out vec4 o;
void main() { vec3 P = normalize( texelFetch( uPts, ivec2( gl_FragCoord.xy ), 0 ).xyz ); float s = 1.2 / float( uIcoN ); vec3 q = P / s + uRivSeed;
  vec3 Pw = normalize( P + 0.6 * s * vec3( rivFbm( q ), rivFbm( q + vec3( 3.7, 1.1, 5.9 ) ), rivFbm( q + vec3( 8.2, 6.4, 2.6 ) ) ) );
  o = vec4( ( Pw - P ) * 1000.0, riverWater( P, 1e-7 ) ); }`));
      G.riverUniforms(c, P, id, F); c.sampler('uPts', src);
      c.draw([dst], W, H, { fullW: W, fullH: H, offY: 0 });
      const out = c.readFloat(dst, 0, 0, W, H); c.free(src); c.free(dst);
      const rs = { u: K.seedOf(P.seed ?? 1) }; { const v = K.seedOf((P.seed ?? 1) + 311); rs.off = [(v & 1023) / 10.24, ((v >>> 10) & 1023) / 10.24, ((v >>> 20) & 1023) / 10.24]; }
      let warpErr = 0, inRiver = 0;
      pts.forEach((p, i) => { const w = G.riverWarp(p, rs, 128); for (let j = 0; j < 3; j++) warpErr = Math.max(warpErr, Math.abs((w[j] - p[j]) * 1000 - out[i * 4 + j]) / 1000 * RG.R);
        if (i < on.length && out[i * 4 + 3] > 0.5) inRiver++; });
      return { cities: Z.cities.length, onRiver: on.length, onMed: med(on.map((q) => RG.dist(q.p).d * RG.R)), offMed: med(Z.cities.filter((q) => !q.river).map((q) => RG.dist(q.p).d * RG.R)),
        within3: near.filter((v) => v < 3).length / near.length, warpErr, inRiver, big: Z.cities.slice(0, 10).filter((q) => q.river).length };
    });
    console.log(`    ${rv.onRiver} of ${rv.cities} cities on rivers (median ${(rv.onMed * 1000).toFixed(0)} m from the drawn centre line; the others ${rv.offMed.toFixed(0)} km); ${(rv.within3 * 100).toFixed(0)}% of cities within 3 km of a river; ${rv.big} of the 10 biggest; CPU warp vs shader ${(rv.warpErr * 1000).toFixed(1)} m`);
    check(rv.onRiver > rv.cities * 0.35 && rv.onRiver < rv.cities * 0.65, `On rivers 0.5: about half the cities on a river (${rv.onRiver} of ${rv.cities})`);
    check(rv.warpErr < 0.05 && rv.inRiver === rv.onRiver, `the river cities sit in the river the shader draws (${rv.inRiver} of ${rv.onRiver}; the CPU's warp within ${(rv.warpErr * 1000).toFixed(1)} m of the shader's)`);
    check(rv.within3 > 0.4, `${(rv.within3 * 100).toFixed(0)}% of cities within 3 km of a river (Earth: over half its people, of any river or lake)`);
    const r0 = await page.evaluate(() => { const L = window.LAYERS, d = L.doc, id = Object.keys(d.planets)[0]; d.planets[id].civRivers = 0; L.planet.requestCompose(0); L.flush(); const s = window.CIV.stats(L.composer, id); d.planets[id].civRivers = 0.5; L.planet.requestCompose(0); return s; });
    check(r0.riverCities === 0 && r0.cities === rv.cities, "On rivers 0: the cities placed as before rivers");

    s = await preset("Ecumenopolis");
    check(s.built > 0.95 && s.farm < 0.01, `Ecumenopolis: ${(s.built * 100).toFixed(1)}% of land built`);
    await shot("civ-ecumenopolis");
    s = await preset("Arcology world");
    check(s.rings >= 10, `Arcology world: ${s.rings} ring cities`);
    s = await preset("None");
    check(s.built === 0 && s.farm === 0 && s.cities === 0, "None: nothing built or farmed");
    await preset("Earth today");
    await page.click("#pmOk");

    // a planet without one: the button adds the layer, Cancel takes it away
    await page.evaluate(() => { const d = window.LAYERS.doc; d.layers = d.layers.filter((l) => l.type !== "planetCiv"); window.LAYERS.planet.renderAll(); });
    const before = await types();
    await page.click("#civNew");
    await page.waitForFunction(() => window.PLANET_MENU.state && window.PLANET_MENU.state.tab === "Civilisation");
    check((await types()).includes("planetCiv"), "an existing planet: the button adds the layer");
    await page.click("#pmCancel");
    check((await types()) === before, "Cancel takes the added layer away");

    // it saves with the document
    await page.click("#civNew"); await page.waitForFunction(() => window.PLANET_MENU.state); await page.click("#pmOk");
    const saved = await page.evaluate(() => JSON.stringify(window.LAYERS.payload().doc));
    check(saved.includes("planetCiv") && saved.includes("civBuilt"), "the layer and its settings save with the document");
  } catch (e) { fails++; console.log("FAIL:", e.stack); }
  check(errors.length === 0, errors.length ? errors.slice(0, 4).join(" | ") : "no errors in the window");
  await app.close();
  console.log(fails ? `${fails} failed` : `all passed · screenshots in ${out}`);
  process.exit(fails ? 1 : 0);
})();

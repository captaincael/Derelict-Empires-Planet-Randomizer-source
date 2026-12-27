// The Atmosphere section in the real app (Playwright, as test/ui.js): it switches the haze and the clouds in the preview,
// its settings are undone and saved with the document, + Add clouds draws clouds, and the test views place the star.
//   node test/atmosphere.js [folder for screenshots]
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
const docfile = require("../docfile");
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pr-atmo-"));
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const check = (ok, what) => { if (!ok) { fails++; console.log("FAIL:", what); } else console.log("ok:", what); };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pr-profile-"));
  fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ project: path.join(profile, "none"), outDir: path.join(profile, "out") }));
  const app = await pw._electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, "..")], env: Object.assign({}, process.env, { PR_USER_DATA: profile }) });
  const page = await app.firstWindow(), errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.setViewportSize({ width: 1680, height: 960 });
  // the 3D view's pixels, as mean light in the ring just outside the ground (haze) and on the disc
  const look = async (name) => {
    await page.waitForTimeout(900);
    const box = await page.locator("#gl").boundingBox();
    const png = await page.screenshot({ clip: box, path: name ? path.join(out, name + ".png") : undefined });
    return page.evaluate(async ([b64, w, h]) => {
      const im = new Image(); im.src = "data:image/png;base64," + b64; await im.decode();
      const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"); x.drawImage(im, 0, 0, w, h);
      const d = x.getImageData(0, 0, w, h).data, R = 0.82 * h / 2, s = { ring: [0, 0], disc: [0, 0], left: [0, 0], right: [0, 0] };
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const r = Math.hypot(i - w / 2, j - h / 2) / R, k = (j * w + i) * 4, v = d[k] + d[k + 1] + d[k + 2];
        const add = (n) => { s[n][0] += v; s[n][1]++; };
        if (r > 1.004 && r < 1.02) add("ring");
        if (r < 0.95) { add("disc"); add(i < w / 2 ? "left" : "right"); }
      }
      let red = 0, blue = 0; for (let j = h / 4 | 0; j < h * 3 / 4; j++) for (let i = w / 4 | 0; i < w * 3 / 4; i++) { const k = (j * w + i) * 4; red += d[k]; blue += d[k + 2]; }
      return Object.assign(Object.fromEntries(Object.entries(s).map(([n, [t, c]]) => [n, t / c / 3])), { redness: red / blue });
    }, [png.toString("base64"), Math.round(box.width), Math.round(box.height)]);
  };
  const atmo = () => page.evaluate(() => window.LAYERS.doc.atmosphere);
  // (composing here, on a timer: a window under another one gets no animation frames)
  const clouds = (want) => page.waitForFunction((w) => { window.LAYERS.flush(); return window.getMapsInfo().hasClouds === w; }, want, { timeout: 15000, polling: 250 });
  const slide = (id, v) => page.evaluate(([id, v]) => { const e = document.getElementById(id); e.value = v; e.oninput(); }, [id, v]);
  const undo = () => page.evaluate(() => window.LAYERS.undo());
  try {
    await page.waitForFunction(() => window.LAYERS && window.LAYERS.finals() && window.maps.base && document.getElementById("hbHazeOn"), null, { timeout: 45000 });
    await clouds(true);
    await page.uncheck("#pvSun"); await page.click("#spin");
    check(await page.isVisible("#left #atmoSec #hbAtmo") && (await page.locator("#hbRight #hbAtmo").count()) === 0, "the settings are in their own section under the layers");
    check((await page.textContent("#atmoState")) === "haze + clouds", "its heading says what there is");

    // the test views, on both switches
    await slide("hbAtmo", 1.2);
    await page.click("[data-view=day]"); const day = await look("01-day");
    await page.uncheck("#hbHazeOn"); const noHaze = await look("02-no-haze");
    check(day.ring > noHaze.ring + 5, `the haze glows round the planet and its switch takes it away (${noHaze.ring.toFixed(1)} -> ${day.ring.toFixed(1)})`);
    check(!(await page.isVisible("#hbAtmo")) && (await atmo()).atmosphere === 1.2, "off keeps its amount for later");
    await page.uncheck("#hbClouds"); const bare = await look("03-ground");
    check(Math.abs(bare.disc - noHaze.disc) > 1 && (await page.textContent("#atmoState")) === "none", "the clouds' switch takes them away");
    await undo(); await undo();
    check((await atmo()).haze && (await atmo()).clouds && await page.isChecked("#hbHazeOn") && await page.isChecked("#hbClouds"), "undo switches both on again");
    await page.click("[data-view=dusk]"); const dusk = await look("04-dusk");
    check(dusk.right > dusk.left * 2, `day/night line: lit from the side (${dusk.left.toFixed(1)}, ${dusk.right.toFixed(1)})`);
    await page.click("[data-view=back]"); const back = await look("05-backlit");
    check(back.ring > back.disc, `backlit: the haze outshines the ground (${back.ring.toFixed(1)}, ${back.disc.toFixed(1)})`);

    // the clouds' colour
    await page.click("[data-view=day]"); await page.uncheck("#hbHazeOn"); const white = await look();
    await page.evaluate(() => { const e = document.getElementById("hbClCol"); e.value = "#e0402a"; e.oninput(); });
    const red = await look("08-red-clouds");
    check(red.redness > white.redness * 1.2, `the clouds take the colour picked (red to blue ${white.redness.toFixed(2)} -> ${red.redness.toFixed(2)})`);
    await undo();
    check((await atmo()).cloudColor[0] === 0.88 && (await atmo()).cloudColor[2] === 0.88, "undo brings the white back");
    await page.evaluate(() => { const e = document.getElementById("hbClCol"); e.value = "#e0402a"; e.oninput(); });
    await page.check("#hbHazeOn");

    // faster clouds only in the preview
    await page.check("#atmoFast"); await page.waitForTimeout(3000); await look("06-fast-clouds");
    check((await atmo()).cloudSpeed === 0.002, "the faster clouds don't change Cloud rotation");

    // saved with the document, and a drag is one undo step
    const n0 = await page.evaluate(() => window.LAYERS._debug.hist);
    await page.waitForTimeout(1000);
    for (const v of [0.6, 0.7, 0.8]) await slide("hbHaze", v);
    check((await page.evaluate(() => window.LAYERS._debug.hist)) === n0 + 1, "a slider's drag is one undo step");
    const file = path.join(profile, "a.dplanet");
    await page.evaluate((p) => window.native.api("/api/doc/save", Object.assign({ path: p }, window.LAYERS.payload())), file);
    check(docfile.load(file).doc.atmosphere.atmoHeight === 0.8 && docfile.load(file).doc.atmosphere.cloudColor[2] < 0.1, "the .dplanet has the settings");
    await slide("hbHaze", 0.2); await page.uncheck("#hbHazeOn"); await page.click("#hbClColReset");
    check((await atmo()).cloudColor[2] === 0.88, "Reset makes the clouds white");
    await page.evaluate((p) => window.LAYERS.openPath(p), file);
    check((await atmo()).atmoHeight === 0.8 && (await page.inputValue("#hbHaze")) === "0.8" && (await page.inputValue("#hbClCol")) === "#e0402a" && await page.isChecked("#hbHazeOn"), "opening it brings them back");
    // an older document keeps the settings its export recorded
    const old = docfile.load(file); delete old.doc.atmosphere; old.doc.export = { hyperborea: { material: { atmosphere: 0.33, clouds: false } } };
    const oldFile = path.join(profile, "old.dplanet"); docfile.save(oldFile, old);
    await page.evaluate((p) => window.LAYERS.openPath(p), oldFile);
    check((await atmo()).atmosphere === 0.33 && (await atmo()).haze && !(await atmo()).clouds, "an older document takes its export's settings");

    // clouds for a planet without any
    await page.evaluate(() => { const d = window.LAYERS.doc; d.layers = d.layers.filter((l) => l.name !== "Clouds"); window.LAYERS.refresh(); window.LAYERS.planet.requestCompose(0); });
    await clouds(false);
    await page.click("#atmoAdd"); await clouds(true); await page.waitForTimeout(300);
    check((await atmo()).clouds && /Clouds/.test(await page.textContent("#atmoCloudLayers")), "+ Add clouds draws clouds and names the layer");
    await page.click("#atmoCloudLayers button");
    check((await page.evaluate(() => window.LAYERS._debug.selected().name)) === "Clouds", "its button selects the layer");

    // an image inside the cloud layer: white on the west half, black on the east
    const img = path.join(profile, "halves.png");
    fs.writeFileSync(img, Buffer.from((await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 256; c.height = 128; const x = c.getContext("2d");
      x.fillStyle = "#000"; x.fillRect(0, 0, 256, 128); x.fillStyle = "#fff"; x.fillRect(0, 0, 128, 128); return c.toDataURL("image/png"); })).split(",")[1], "base64"));
    const pick = (p) => app.evaluate(({ dialog }, p) => { const r = p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }; dialog.showOpenDialog = async () => r; dialog.showOpenDialogSync = () => p ? [p] : undefined; }, p);
    const cl = () => page.evaluate(() => { const L = window.LAYERS, c = L.composer; L.planet.requestCompose(0); L.flush(); const at = (u, m = "clouds") => c.readRGBA(c.finals[m], Math.floor(u * c.docW), c.docH >> 1, 1, 1);
      return { west: at(0.25)[0], east: at(0.75)[0], ground: Array.from(at(0.25, "base")).join() }; });
    const layers = () => page.evaluate(() => window.LAYERS.doc.layers.length);
    const ground = (await cl()).ground, n1 = await layers();
    await pick(null); await page.click("#atmoImage"); await page.waitForTimeout(400);
    check((await layers()) === n1, "cancelling the picture adds nothing");
    await pick(img); await page.click("#atmoImage"); await page.waitForFunction((n) => window.LAYERS.doc.layers.length === n, n1 + 1, { timeout: 8000, polling: 200 }); await page.waitForTimeout(400);
    let v = await cl();
    check((await page.evaluate(() => { const s = window.LAYERS._debug.selected(), p = window.LAYERS.doc.layers.find((l) => l.id === s.parent); return s.type === "image" && p && p.name === "Clouds"; })), "Use an image… puts it inside the cloud layer");
    check(v.west > 250 && v.east < 5 && v.ground === ground, `its brightness is the clouds, and the ground keeps its colours (${v.west}, ${v.east})`);
    await page.evaluate(() => window.LAYERS._debug.selected().channels.clouds = true); v = await cl();
    check(v.west > 250 && v.east < 5, "with its Clouds channel on too");
    await page.evaluate(() => { const s = window.LAYERS._debug.selected(); s.channels.clouds = false; s.opacity = 0.5; }); v = await cl();
    check(v.west > 120 && v.east < 135 && v.west > v.east + 60, `at half opacity it mixes with the layer's own clouds (${v.west}, ${v.east})`);
    // other kinds of children, over it and under it
    const child = (type, over, of) => page.evaluate(([type, over, of]) => { const L = window.LAYERS, D = L._debug, s = D.selected(); s.opacity = 1; const l = D.makeLayer(type, over); l.parent = of === "image" ? s.id : s.parent;
      const d = L.doc.layers; d.splice(d.indexOf(s) + (of === "image" ? 0 : 1), 0, l); window.__kid = l.id; }, [type, over, of]);
    const drop = () => page.evaluate(() => { const L = window.LAYERS; L.doc.layers = L.doc.layers.filter((l) => l.id !== window.__kid); });
    for (const of of ["clouds", "image"]) { await child("adjust", { params: { kind: "invert" } }, of); v = await cl(); check(v.west < 5 && v.east > 250, `an invert inside the ${of} turns them round (${v.west}, ${v.east})`); await drop(); }
    await child("fill", { params: { color: "#808080" }, blend: "multiply" }, "clouds"); v = await cl(); check(Math.abs(v.west - 128) < 6 && v.east < 5, `a grey fill multiplies them (${v.west}, ${v.east})`); await drop();
    await child("filter", { params: { radius: 20 } }, "clouds"); v = await page.evaluate(() => { const L = window.LAYERS, c = L.composer; L.planet.requestCompose(0); L.flush(); return c.readRGBA(c.finals.clouds, c.docW >> 1, c.docH >> 1, 1, 1)[0]; });
    check(v > 90 && v < 165, `a blur softens their edge (${v})`); await drop();
    await cl(); await page.screenshot({ path: path.join(out, "09-image-clouds.png") });
    const f2 = path.join(profile, "img.dplanet");
    await page.evaluate((p) => window.native.api("/api/doc/save", Object.assign({ path: p }, window.LAYERS.payload())), f2);
    await page.evaluate((p) => window.LAYERS.openPath(p), f2); v = await cl();
    check(v.west > 250 && v.east < 5, "it saves and opens again");
    // a picture's colours: orange on the west half, blue on the east
    const img2 = path.join(profile, "colours.png");
    fs.writeFileSync(img2, Buffer.from((await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 256; c.height = 128; const x = c.getContext("2d");
      x.fillStyle = "#0000ff"; x.fillRect(0, 0, 256, 128); x.fillStyle = "#ff8000"; x.fillRect(0, 0, 128, 128); return c.toDataURL("image/png"); })).split(",")[1], "base64"));
    const rgb = () => page.evaluate(() => { const L = window.LAYERS, c = L.composer; L.planet.requestCompose(0); L.flush(); return [0.25, 0.75].map((u) => Array.from(c.readRGBA(c.finals.clouds, Math.floor(u * c.docW), c.docH >> 1, 1, 1)).slice(0, 3)); });
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 3), orange = [255, 56, 0], blue = [0, 0, 255];
    await page.evaluate(() => window.LAYERS.selectLayer(window.LAYERS.doc.layers.find((l) => l.type === "image").id));
    await page.evaluate(() => { const b = [...document.querySelectorAll("#props button")].find((x) => x.textContent === "Load…"); window.__load = b; });
    await pick(img2); await page.evaluate(() => window.__load.click()); await page.waitForTimeout(700);
    let c2 = await rgb();
    check(near(c2[0], orange) && near(c2[1], blue), "the picture's colours are in the clouds " + JSON.stringify(c2));
    const strips = await page.evaluate(() => { const L = window.LAYERS, got = []; const st = L.composer.renderMaps(L.doc, 1024, {}, (k, y0, rows, rgb) => { if (k === "clouds" && y0 <= 256 && 256 < y0 + rows) for (const u of [256, 768]) got.push(Array.from(rgb.slice(((256 - y0) * 1024 + u) * 3, ((256 - y0) * 1024 + u) * 3 + 3))); });
      L.planet.requestCompose(0); return { got, max: st.cloudsMax }; });
    check(near(strips.got[0], orange) && near(strips.got[1], blue) && strips.max > 250, "and in the exported map");
    await page.uncheck("#hbHazeOn"); const tinted = await look("10-coloured-clouds");
    await page.uncheck("#hbClTint"); const plain = await look("11-without-colours");
    check(Math.abs(Math.log(tinted.redness)) > Math.abs(Math.log(plain.redness)) + 0.3, `the planet shows them; Colours from the image off shows white ones (${tinted.redness.toFixed(2)}, ${plain.redness.toFixed(2)})`);
    await page.check("#hbClTint"); await page.check("#hbHazeOn");
    await child("adjust", { params: { kind: "hsl", saturation: 0 } }, "image"); c2 = await rgb(); check(c2.flat().every((x, i, a) => Math.abs(x - a[i - i % 3]) <= 2), "a desaturating child makes them grey"); await drop();
    await child("filter", { params: { radius: 3 } }, "clouds"); c2 = await rgb(); check(near(c2[0], orange) && near(c2[1], blue), "a blur keeps their colours " + JSON.stringify(c2)); await drop();

    // the planet generator's clouds take one too
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Earth-like", 3)); await cl(); await pick(img);
    const n2 = await layers(); await page.click("#atmoImage"); await page.waitForFunction((n) => window.LAYERS.doc.layers.length === n, n2 + 1, { timeout: 8000, polling: 200 }); await page.waitForTimeout(400);
    v = await cl(); check(v.west > 250 && v.east < 5, `inside a generated planet's clouds too (${v.west}, ${v.east})`);

    // from the Hyperborea tab; the section folds
    await page.click("#tabHb"); await page.click("#hbAtmoEdit");
    check(await page.isVisible("#atmoBody"), "the Hyperborea tab leads to the section");
    await page.screenshot({ path: path.join(out, "07-window.png") });
    await page.click("#atmoHead"); check(!(await page.isVisible("#atmoBody")), "the section folds");
    await page.evaluate(() => window.LAYERS.newFromTemplate("Planet: Airless moon", 3)); await clouds(false); await page.waitForTimeout(300);
    const moon = [await page.textContent("#atmoAir"), await page.textContent("#atmoState")];
    check(/no air/.test(moon[0]) && moon[1] === "none", "an airless moon says why it has no haze");
    check((await page.textContent("#pvErr")) === "", "the preview compiled every time");
  } catch (e) { fails++; console.log("FAIL:", e.stack); }
  check(errors.length === 0, "no errors in the window" + (errors.length ? ": " + errors.slice(0, 5).join(" | ") : ""));
  await app.close();
  console.log(fails ? `${fails} FAILED` : `all passed · screenshots in ${out}`);
  process.exit(fails ? 1 : 0);
})();

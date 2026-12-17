// Engine checks that need no Go exe: threads vs one thread, the RNG port, the file writers, the colony JSON
// round trip. (Pixel parity with the Go build: test/parity.js.)
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { generateSync } = require("../engine/gen");
const { Pool } = require("../engine/pool");
const { GoRand } = require("../engine/gorand");
const images = require("../engine/images");
const colony = require("../colony");
const { paramsJSON } = require("../api");
const pr = require("../app/presets.json");

const preset = (n, seed, x) => Object.assign(JSON.parse(JSON.stringify(pr.defaults)), JSON.parse(JSON.stringify(pr.presets[n])), { seed }, x || {});
let n = 0;
const ok = (msg) => { n++; console.log("ok  " + msg); };

(async () => {
  // Go's math/rand: rand.New(rand.NewSource(1)) is well known
  const r = new GoRand(1);
  assert.strictEqual(r.int63().toString(), "5577006791947779410");
  assert.strictEqual(r.int63().toString(), "8674665223082153551");
  assert.strictEqual(new GoRand(1).float64(), 0.6046602879796196);
  assert.deepStrictEqual(new GoRand(42).perm(5).length, 5);
  ok("GoRand matches Go's math/rand");

  // threads give exactly the single-threaded result
  const pool = new Pool(4);
  for (const name of ["Terrain", "Gas Giant", "Lava Ocean"]) {
    const p = preset(name, 77);
    const a = await generateSync(p, 256, 128), b = await pool.generate(p, 256, 128);
    for (const k of ["base", "normal", "orm", "emissive", "cls"]) assert.ok(Buffer.from(a[k]).equals(Buffer.from(b[k])), name + " " + k);
    assert.strictEqual(a.hasEmissive, b.hasEmissive);
  }
  // queued generations don't mix
  const [x, y] = await Promise.all([pool.generate(preset("Desert", 1), 256, 128), pool.generate(preset("Frozen", 2), 256, 128)]);
  const xs = await generateSync(preset("Desert", 1), 256, 128), ys = await generateSync(preset("Frozen", 2), 256, 128);
  assert.ok(Buffer.from(x.base).equals(Buffer.from(xs.base)) && Buffer.from(y.base).equals(Buffer.from(ys.base)));
  pool.close();
  ok("worker pool = single thread, and queued jobs stay apart");

  // TGA: 18-byte header, bottom-left origin, BGR, TGA 2.0 footer (the Go writer's bytes)
  const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]); // 2x2: row0 R G, row1 B (10,20,30)
  const t = images.tgaBuffer(2, 2, rgb);
  assert.strictEqual(t.length, 18 + 12 + 26);
  assert.deepStrictEqual([...t.subarray(0, 18)], [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0]);
  assert.deepStrictEqual([...t.subarray(18, 24)], [255, 0, 0, 30, 20, 10]); // bottom row first, BGR
  assert.strictEqual(t.subarray(t.length - 18).toString("latin1"), "TRUEVISION-XFILE.\0");
  const back = images.decodeTGA(t);
  assert.deepStrictEqual([...back.rgba.subarray(0, 4)], [255, 0, 0, 255]);
  ok("TGA writer/reader");

  // PNG: decodes back to the same pixels
  const big = (await generateSync(preset("Jungle", 5), 128, 64)).base;
  const png = images.pngBuffer(128, 64, big);
  let o = 8; const idat = []; while (o < png.length) { const len = png.readUInt32BE(o), ty = png.toString("ascii", o + 4, o + 8); if (ty === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len)); assert.strictEqual(png.readUInt32BE(o + 8 + len), images.crc32(png.subarray(o + 4, o + 8 + len))); o += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = 128 * 3;
  const px = Buffer.alloc(64 * stride);
  for (let yy = 0; yy < 64; yy++) for (let i = 0; i < stride; i++) px[yy * stride + i] = (raw[yy * (stride + 1) + 1 + i] + (yy ? px[(yy - 1) * stride + i] : 0)) & 255;
  assert.ok(px.equals(Buffer.from(big)));
  ok("PNG writer (CRCs, Up filter)");

  // params.json: Go field order, extras after
  const pj = JSON.parse(paramsJSON(preset("Terrain", 9), { biome: "Terrain" }));
  const keys = Object.keys(pj);
  assert.deepStrictEqual(keys.slice(0, 3), ["seed", "style", "scale"]);
  assert.strictEqual(keys[keys.length - 1], "biome");
  ok("params.json layout");

  // colony JSON: raw values kept, order kept, Go's indentation; a real colony file round trips
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pr-colony-"));
  const f = path.join(tmp, "c.json");
  fs.writeFileSync(f, '/* note */\n{"schemaVersion":1,"a":{"x":1.0,"y":[1,2,{}],"z":[]},"provinceField":{"w":2},"tail":"t"}');
  const res = colony.saveProvinces(f, "merge", { provinceField: { w: 3 }, countyOfPixel: [0, 1] });
  const txt = fs.readFileSync(f, "utf8");
  assert.ok(txt.startsWith("/* note */\r\n{\r\n"));
  assert.ok(txt.includes('    "a": {\r\n        "x": 1.0,'), "number text kept, Go indent");
  assert.ok(txt.includes('"y": [\r\n            1,'));
  assert.ok(txt.includes('{}') && txt.includes('"z": []'));
  assert.deepStrictEqual(colony.readColony(f).keys.map((k) => k.k), ["schemaVersion", "a", "provinceField", "tail", "countyOfPixel"]);
  assert.ok(fs.existsSync(res.backup));
  const real = path.resolve(__dirname, "../../../Derelict_Empires_Hyperborea/Derelict_Empires/Content/assets/data/colony_import/Colony_Import_Batou.json");
  if (fs.existsSync(real)) {
    const copy = path.join(tmp, "batou.json");
    fs.copyFileSync(real, copy);
    const before = colony.loadProvinces(copy), all = colony.readColony(copy);
    colony.saveProvinces(copy, "merge", { provinceField: before.provinceField });
    const after = colony.readColony(copy);
    assert.deepStrictEqual(after.keys.map((k) => k.k), all.keys.map((k) => k.k));
    for (let i = 0; i < all.keys.length; i++) assert.deepStrictEqual(JSON.parse(after.keys[i].raw), JSON.parse(all.keys[i].raw), all.keys[i].k);
    ok("colony JSON (and a copy of Colony_Import_Batou.json) round trips");
  } else ok("colony JSON");
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(`\nengine: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });

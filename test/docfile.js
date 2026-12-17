// The layer document format (.dplanet): the document, painted rasters (8-bit and half-float) and images survive a
// save and a load byte for byte; malformed input is refused.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const docfile = require("../docfile");

const doc = { format: "dplanet", version: 1, template: "Terrain", seed: 42, layers: [
  { id: "a", type: "paint", name: "Paint", params: {} },
  { id: "b", type: "image", name: "Img", params: { file: "x.png" } },
] };
const w = 64, h = 32;
const pa = new Uint8Array(w * h * 4).map((_, i) => (i * 37) & 255);
const pb = new Uint8Array(w * h * 8).map((_, i) => (i * 11) & 255);   // rgba16f: 8 bytes a texel
const data = { doc, images: { b: "data:image/png;base64,AAAA", gone: "data:x" }, rasters: { a: { pa: { w, h, fmt: "rgba8", bytes: pa }, pb: { w, h, fmt: "rgba16f", bytes: pb } }, gone: { pa: { w, h, fmt: "rgba8", bytes: pa } } } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-doc-"));
const f = path.join(dir, "sub", "T.dplanet");
docfile.save(f, data);
const back = docfile.load(f);
assert.deepStrictEqual(back.doc, doc);
assert.deepStrictEqual(Object.keys(back.images), ["b"], "images of layers that aren't in the document are dropped");
assert.deepStrictEqual(Object.keys(back.rasters), ["a"]);
assert.ok(Buffer.from(back.rasters.a.pa.bytes).equals(Buffer.from(pa)), "8-bit raster");
assert.ok(Buffer.from(back.rasters.a.pb.bytes).equals(Buffer.from(pb)), "half-float raster");
assert.strictEqual(back.rasters.a.pb.fmt, "rgba16f");
assert.ok(!fs.existsSync(f + ".tmp"), "written through a temp file");
assert.throws(() => docfile.encode({ doc, rasters: { a: { pa: { w, h, fmt: "rgba8", bytes: pa.slice(1) } } } }), /bytes, expected/);
assert.throws(() => docfile.decode(JSON.stringify({ format: "other", doc })), /not a \.dplanet/);
assert.throws(() => docfile.encode({ doc: {} }), /not a layer document/);
fs.rmSync(dir, { recursive: true, force: true });
console.log("docfile: 8 checks passed");

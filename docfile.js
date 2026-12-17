// The layer document on disk: <Name>.dplanet, JSON. The layers' settings as they are; painted rasters
// (paint layers, layer masks) deflated and base64'd; imported images as the data URLs they came in as.
//   {format: "dplanet", version: 1, doc: {...}, images: {layerId: dataURL}, rasters: {layerId: {key: {w, h, fmt, z}}}}
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const FORMAT = "dplanet";

function encode({ doc, images = {}, rasters = {} }) {
  if (!doc || !Array.isArray(doc.layers)) throw new Error("not a layer document");
  const out = { format: FORMAT, version: 1, doc, images: {}, rasters: {} };
  const ids = new Set(doc.layers.map((l) => String(l.id)));
  for (const [id, url] of Object.entries(images)) if (ids.has(String(id)) && url) out.images[id] = String(url);
  for (const [id, keys] of Object.entries(rasters)) {
    if (!ids.has(String(id))) continue;
    out.rasters[id] = {};
    for (const [k, r] of Object.entries(keys || {})) {
      const bytes = Buffer.from(r.bytes.buffer ? new Uint8Array(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength) : r.bytes);
      const want = r.w * r.h * 4 * (r.fmt === "rgba16f" ? 2 : 1);
      if (bytes.length !== want) throw new Error(`layer ${id} ${k}: ${bytes.length} bytes, expected ${want}`);
      out.rasters[id][k] = { w: r.w, h: r.h, fmt: r.fmt, z: zlib.deflateSync(bytes, { level: 6 }).toString("base64") };
    }
  }
  return JSON.stringify(out);
}
function decode(text) {
  const j = JSON.parse(text);
  if (!j || j.format !== FORMAT || !j.doc) throw new Error("not a .dplanet document");
  const rasters = {};
  for (const [id, keys] of Object.entries(j.rasters || {})) {
    rasters[id] = {};
    for (const [k, r] of Object.entries(keys)) rasters[id][k] = { w: r.w, h: r.h, fmt: r.fmt, bytes: new Uint8Array(zlib.inflateSync(Buffer.from(r.z, "base64"))) };
  }
  return { doc: j.doc, images: j.images || {}, rasters };
}
function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, encode(data));
  fs.renameSync(tmp, file);
  return file;
}
const load = (file) => decode(fs.readFileSync(file, "utf8"));

module.exports = { encode, decode, save, load, FORMAT };

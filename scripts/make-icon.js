// Renders the app icon with the generator itself: a lit Terrain planet with an atmosphere rim.
//   node scripts/make-icon.js  ->  icon.png (256) and icon.ico (256, 64, 48, 32, 16; PNG entries)
"use strict";
const fs = require("fs");
const path = require("path");
const { generateSync } = require("../engine/gen");
const { pngBuffer } = require("../engine/images");
const pr = require("../app/presets.json");

function render(S, m) {
  const out = Buffer.alloc(S * S * 4), L = [-0.55, 0.45, 0.7], ll = Math.hypot(...L);
  const R = S * 0.42, c = S / 2, ss = 3;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const u = (x + (sx + 0.5) / ss - c) / R, v = -(y + (sy + 0.5) / ss - c) / R, d2 = u * u + v * v;
      if (d2 < 1) {
        const z = Math.sqrt(1 - d2);
        const lon = Math.atan2(z, u) + 2.2, lat = Math.asin(v);
        const tx = Math.floor((((lon / (2 * Math.PI)) % 1 + 1) % 1) * m.W), ty = Math.min(m.H - 1, Math.floor((0.5 - lat / Math.PI) * m.H));
        const i = (ty * m.W + tx) * 3;
        const ndl = Math.max(0, (u * L[0] + v * L[1] + z * L[2]) / ll);
        const lit = 0.06 + 1.15 * ndl, rim = Math.pow(1 - z, 3) * 0.9;
        r += Math.min(255, m.base[i] * lit + 90 * rim); g += Math.min(255, m.base[i + 1] * lit + 150 * rim); b += Math.min(255, m.base[i + 2] * lit + 255 * rim); a += 255;
      } else if (d2 < 1.06 * 1.06) { // thin glow outside the limb
        const t = 1 - (Math.sqrt(d2) - 1) / 0.06, ndl = Math.max(0, (u * L[0] + v * L[1]) / ll / Math.sqrt(d2));
        const k = t * t * (0.25 + 0.75 * ndl);
        r += 110; g += 170; b += 255; a += 255 * k;
      }
    }
    const n = ss * ss, o = (y * S + x) * 4;
    out[o + 3] = Math.round(a / n);
    const w = a > 0 ? 255 / a : 0; // un-premultiply
    out[o] = Math.round(r * w); out[o + 1] = Math.round(g * w); out[o + 2] = Math.round(b * w);
  }
  return out;
}
function rgbaPng(S, rgba) { // pngBuffer writes RGB; build an RGBA one here
  const zlib = require("zlib"), { crc32 } = require("../engine/images");
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let y = 0; y < S; y++) rgba.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(S, 0); ih.writeUInt32BE(S, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
(async () => {
  const p = Object.assign(JSON.parse(JSON.stringify(pr.defaults)), pr.presets.Terrain, { seed: 1234 });
  const m = await generateSync(p, 1024, 512);
  const sizes = [256, 64, 48, 32, 16], pngs = sizes.map((s) => rgbaPng(s, render(s, m)));
  const root = path.join(__dirname, "..");
  fs.writeFileSync(path.join(root, "icon.png"), pngs[0]);
  const hdr = Buffer.alloc(6); hdr.writeUInt16LE(0, 0); hdr.writeUInt16LE(1, 2); hdr.writeUInt16LE(sizes.length, 4);
  let off = 6 + 16 * sizes.length; const dir = [];
  sizes.forEach((s, i) => { const e = Buffer.alloc(16); e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(off, 12); off += pngs[i].length; dir.push(e); });
  fs.writeFileSync(path.join(root, "icon.ico"), Buffer.concat([hdr, ...dir, ...pngs]));
  console.log("wrote icon.png, icon.ico");
})();

// Image files: 24-bit TGA (as the Go randomizer wrote them: uncompressed, bottom-left origin, BGR, TGA 2.0
// footer), 8-bit RGB PNG, and a TGA reader for province backgrounds.
"use strict";
const fs = require("fs");
const zlib = require("zlib");

function tgaBuffer(W, H, rgb) {
  const hdr = Buffer.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, W & 255, W >> 8, H & 255, H >> 8, 24, 0]);
  const body = Buffer.alloc(W * H * 3);
  for (let y = H - 1, o = 0; y >= 0; y--) { // bottom-left origin, BGR (matches the existing textures)
    const s = y * W * 3;
    for (let x = 0; x < W; x++, o += 3) {
      body[o] = rgb[s + x * 3 + 2]; body[o + 1] = rgb[s + x * 3 + 1]; body[o + 2] = rgb[s + x * 3];
    }
  }
  const footer = Buffer.concat([Buffer.alloc(8), Buffer.from("TRUEVISION-XFILE.\0", "latin1")]);
  return Buffer.concat([hdr, body, footer]);
}
function writeTGA(file, W, H, rgb) { fs.writeFileSync(file, tgaBuffer(W, H, rgb)); }

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// 8-bit RGB PNG (Up filter on every row: cheap, and compresses height-like maps well)
function pngBuffer(W, H, rgb, level = 6) {
  const stride = W * 3, raw = Buffer.alloc((stride + 1) * H);
  for (let y = 0; y < H; y++) {
    const o = y * (stride + 1), s = y * stride;
    raw[o] = y ? 2 : 0;
    if (!y) for (let i = 0; i < stride; i++) raw[o + 1 + i] = rgb[s + i];
    else for (let i = 0; i < stride; i++) raw[o + 1 + i] = (rgb[s + i] - rgb[s - stride + i]) & 255;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level })), chunk("IEND", Buffer.alloc(0))]);
}
function writePNG(file, W, H, rgb) { fs.writeFileSync(file, pngBuffer(W, H, rgb)); }

// TGA (types 2 and 10, 24/32 bpp) -> { W, H, rgba }
function decodeTGA(b) {
  if (b.length < 18) throw new Error("tga too short");
  const idLen = b[0], cmapType = b[1], typ = b[2];
  const W = b[12] | (b[13] << 8), H = b[14] | (b[15] << 8), bpp = b[16], desc = b[17];
  if (cmapType !== 0 || (typ !== 2 && typ !== 10) || (bpp !== 24 && bpp !== 32)) throw new Error(`unsupported TGA (type ${typ}, ${bpp} bpp)`);
  const bp = bpp / 8, data = b.subarray(18 + idLen), px = Buffer.alloc(W * H * bp);
  if (typ === 2) {
    if (data.length < px.length) throw new Error("tga truncated");
    data.copy(px, 0, 0, px.length);
  } else {
    let o = 0, k = 0;
    while (o < px.length && k < data.length) {
      const hdr = data[k++], n = (hdr & 0x7f) + 1;
      if (hdr & 0x80) { for (let j = 0; j < n && o < px.length; j++) { data.copy(px, o, k, k + bp); o += bp; } k += bp; }
      else { data.copy(px, o, k, k + n * bp); o += n * bp; k += n * bp; }
    }
  }
  const rgba = Buffer.alloc(W * H * 4), top = (desc & 0x20) !== 0;
  for (let y = 0; y < H; y++) {
    const sy = top ? y : H - 1 - y;
    for (let x = 0; x < W; x++) {
      const s = (sy * W + x) * bp, d = (y * W + x) * 4;
      rgba[d] = px[s + 2]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s]; rgba[d + 3] = 255;
    }
  }
  return { W, H, rgba };
}

// box-filter an RGBA image down by powers of two until it's at most maxW wide -> RGB
function downscaleRGBA(W, H, rgba, maxW) {
  let f = 1;
  while (W / f > maxW) f *= 2;
  const ow = Math.floor(W / f), oh = Math.floor(H / f), out = Buffer.alloc(ow * oh * 3);
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) {
      const o = ((y * f + dy) * W + x * f + dx) * 4; r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2];
    }
    const d = (y * ow + x) * 3, n = f * f;
    out[d] = Math.floor(r / n); out[d + 1] = Math.floor(g / n); out[d + 2] = Math.floor(b / n);
  }
  return { W: ow, H: oh, rgb: out };
}

module.exports = { tgaBuffer, writeTGA, pngBuffer, writePNG, decodeTGA, downscaleRGBA, crc32 };

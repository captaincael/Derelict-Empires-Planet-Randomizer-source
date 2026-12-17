// Parity with the Go randomizer: starts PlanetTextureRandomizer_v5.exe (the last Go build, source in
// Cellestial Bodies/planet/PlanetTextureRandomizer_src) with a PATH that has no rundll32, so it can't open a
// browser, asks it for maps over its local API and compares them with this port's, byte for byte.
//   node test/parity.js [path to the exe]
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
const { Pool } = require("../engine/pool");
const pr = require("../app/presets.json");

const EXE = process.argv[2] || path.resolve(__dirname, "../../../Cellestial Bodies/planet/PlanetTextureRandomizer_v5.exe");

function decodePNG(dataUrl) {
  const b = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  let o = 8, W = 0, H = 0, ct = 0; const idat = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o), type = b.toString("ascii", o + 4, o + 8), d = b.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") { W = d.readUInt32BE(0); H = d.readUInt32BE(4); ct = d[9]; if (d[8] !== 8) throw new Error("bit depth"); }
    else if (type === "IDAT") idat.push(d);
    o += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 0 ? 1 : 0;
  if (!bpp) throw new Error("colour type " + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = W * bpp, px = Buffer.alloc(H * stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = px.subarray(y * stride, (y + 1) * stride), up = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, u = up ? up[i] : 0, c = up && i >= bpp ? up[i - bpp] : 0;
      let v = src[i];
      if (f === 1) v += a; else if (f === 2) v += u; else if (f === 3) v += (a + u) >> 1;
      else if (f === 4) { const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      row[i] = v & 255;
    }
  }
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = px[i * bpp + (bpp === 1 ? 0 : c)];
  return { W, H, rgb };
}

function startExe() {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PATH: path.dirname(EXE), Path: path.dirname(EXE) };
    const child = spawn(EXE, [], { env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    const t = setTimeout(() => reject(new Error("the exe printed no URL")), 15000);
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/UI:\s*(http:\/\/[^/\s]+)\/#(\w+)/);
      if (m) { clearTimeout(t); resolve({ child, base: m[1], token: m[2] }); }
    });
    child.on("error", reject);
  });
}

const preset = (name, seed, extra) => Object.assign(JSON.parse(JSON.stringify(pr.defaults)), JSON.parse(JSON.stringify(pr.presets[name])), { seed }, extra || {});

const CASES = [
  ...Object.keys(pr.presets).map((n) => [n, preset(n, 1234)]),
  ["Terrain seed 7 + hue/contrast/hillshade", preset("Terrain", 7, { hue: 63, sat: 1.3, contrast: 1.4, hillshade: 0.8, bake: 0.6, normalBlur: 0 })],
  ["Volcanic lava sea", preset("Volcanic", 999, { liquid: "lava", water: 0.45, lavaCrust: 0.5 })],
  ["Barren craters, OpenGL normals", preset("Barren", 424242, { craters: 0.9, craterSize: 11, normalOpenGL: true })],
  ["Gas Giant 20 storms", preset("Gas Giant", 31337, { storms: 20, turbulence: 2.5 })],
  ["Frozen negative seed", preset("Frozen", -55, { iceCap: 0.9 })],
  ["Water clouds", preset("Water", 2026, { clouds: 0.8, cloudSwirl: 1.8 })],
];

(async () => {
  if (!fs.existsSync(EXE)) { console.log("skipped: no " + EXE); return; }
  const { child, base, token } = await startExe();
  const api = async (p, body) => {
    const r = await fetch(base + p, { method: "POST", headers: { "X-Token": token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(p + ": " + (await r.text()));
    return r.json();
  };
  const pool = new Pool();
  let worst = 0, failed = 0;
  try {
    for (const W of [512, 1024]) {
      for (const [name, params] of CASES) {
        const go = await api("/api/generate", { params, width: W });
        const mask = await api("/api/prov/mask", { params, width: W });
        const js = await pool.generate(params, W, W / 2);
        const maps = [["base", go.base, js.base], ["normal", go.normal, js.normal], ["orm", go.orm, js.orm], ["emissive", go.emissive, js.emissive]];
        if (go.clouds || js.clouds) maps.push(["clouds", go.clouds, js.clouds]);
        const parts = [];
        let caseWorst = 0;
        for (const [k, url, mine] of maps) {
          if (!url || !mine) { parts.push(k + " missing on one side"); caseWorst = 999; continue; }
          const g = decodePNG(url).rgb;
          let diff = 0, maxd = 0;
          for (let i = 0; i < g.length; i++) { const d = Math.abs(g[i] - mine[i]); if (d) { diff++; if (d > maxd) maxd = d; } }
          if (diff) parts.push(`${k}: ${diff} bytes differ (${(100 * diff / g.length).toFixed(4)}%), max ${maxd}`);
          caseWorst = Math.max(caseWorst, diff / g.length);
        }
        const gcls = Buffer.from(mask.cls, "base64");
        let cd = 0; for (let i = 0; i < gcls.length; i++) if (gcls[i] !== js.cls[i]) cd++;
        if (cd) parts.push(`class: ${cd} pixels differ`);
        if (go.hasEmissive !== js.hasEmissive) parts.push(`hasEmissive go ${go.hasEmissive} js ${js.hasEmissive}`);
        worst = Math.max(worst, caseWorst);
        const ok = caseWorst < 1e-4 && cd / gcls.length < 1e-4 && go.hasEmissive === js.hasEmissive;
        if (!ok) failed++;
        console.log(`${ok ? "ok  " : "FAIL"} ${W}  ${name}${parts.length ? "\n       " + parts.join("\n       ") : "  (identical)"}`);
      }
    }
  } finally {
    pool.close();
    child.kill();
  }
  console.log(failed ? `${failed} case(s) differ by more than 0.01%` : "parity: all cases within 0.01% of the Go build");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// The planet generator: a port of the Go randomizer's gen.go (v5), split into row stages so worker threads can
// run them in parallel the way Go's goroutines did (pool.js). Every stage only writes its own rows, so the
// result doesn't depend on how rows are shared out.
//
// Float32 fields are Float32Arrays: storing rounds like Go's float32(), and Math.fround() stands in for Go's
// float32 arithmetic (a-b, sums in the box blur) and float32 constants (mtn > 0.35).
"use strict";
const { GoRand } = require("./gorand");
const { Noise, craters } = require("./noise");

const PI = Math.PI;
const F035 = Math.fround(0.35);

// ---------- params ----------
const NUM_KEYS = ["scale", "warp", "ridged", "detail", "water", "lavaCrust", "lavaFlow", "lavaGlow", "shoreGlow", "iceCap",
  "iceRagged", "snowLine", "craters", "craterSize", "lava", "lavaScale", "bands", "turbulence", "colorVar", "hue", "sat",
  "bright", "normalStrength", "bake", "normalBlur", "microNormal", "aoStrength", "roughLand", "roughWater", "roughIce",
  "roughVar", "contrast", "erosion", "climate", "slopeRock", "relief", "hillshade", "clouds", "cloudScale", "cloudSwirl"];
const COLOR_KEYS = ["shallow", "deep", "ice", "lavaCol"];

// What Go's json.Unmarshal into Params would give: missing fields are zero values, ints are whole.
function normalizeParams(src) {
  const s = src || {};
  const p = {};
  p.seed = Number.isFinite(+s.seed) ? Math.trunc(+s.seed) : 0;
  p.style = typeof s.style === "string" ? s.style : "";
  p.liquid = typeof s.liquid === "string" ? s.liquid : "";
  p.octaves = Number.isFinite(+s.octaves) ? Math.trunc(+s.octaves) : 0;
  p.storms = Number.isFinite(+s.storms) ? Math.trunc(+s.storms) : 0;
  p.normalOpenGL = !!s.normalOpenGL;
  for (const k of NUM_KEYS) p[k] = Number.isFinite(+s[k]) ? +s[k] : 0;
  const rgb = (c) => [0, 1, 2].map((i) => (Array.isArray(c) && Number.isFinite(+c[i]) ? +c[i] : 0));
  p.land = [0, 1, 2, 3, 4].map((i) => rgb(Array.isArray(s.land) ? s.land[i] : null));
  for (const k of COLOR_KEYS) p[k] = rgb(s[k]);
  return p;
}

// ---------- helpers (gen.go) ----------
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
function smooth(a, b, x) {
  if (a === b) return x < a ? 0 : 1;
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
function gradient(st, t) {
  t = clamp(t, 0, 1) * 4;
  const i = Math.trunc(t);
  if (i >= 4) return st[4];
  return mix(st[i], st[i + 1], t - i);
}
const goMod = (x, y) => x % y; // math.Mod: same sign rules as JS %

// hue rotation (deg), saturation and brightness multipliers
function adjustColor(c, hue, sat, bright) {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
  const mx = Math.max(r, Math.max(g, b));
  const mn = Math.min(r, Math.min(g, b));
  let l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) { h = (g - b) / d; if (g < b) h += 6; }
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  h = goMod(h + hue / 360 + 10, 1);
  s = clamp(s * sat, 0, 1);
  l = clamp(l * bright, 0, 1);
  const hue2 = (p, q, t) => {
    t = goMod(t + 1, 1);
    if (t < 1.0 / 6) return p + (q - p) * 6 * t;
    if (t < 0.5) return q;
    if (t < 2.0 / 3) return p + (q - p) * (2.0 / 3 - t) * 6;
    return p;
  };
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2(p, q, h + 1.0 / 3) * 255, hue2(p, q, h) * 255, hue2(p, q, h - 1.0 / 3) * 255];
}

function rotateAxis(px, py, pz, ax, ay, az, a, out) {
  const c = Math.cos(a), s = Math.sin(a);
  const dot = px * ax + py * ay + pz * az;
  const cx = ay * pz - az * py;
  const cy = az * px - ax * pz;
  const cz = ax * py - ay * px;
  out[0] = px * c + cx * s + ax * dot * (1 - c);
  out[1] = py * c + cy * s + ay * dot * (1 - c);
  out[2] = pz * c + cz * s + az * dot * (1 - c);
}

// darkens steep terrain (non-directional), with an optional hillshade lit from the north-west
function reliefFactor(p, sl, gx, gy) {
  let f = 1 - p.relief * clamp(sl * 0.12, 0, 0.45);
  if (p.hillshade > 0) {
    const k = 0.35;
    const nx = -gx * k, ny = -gy * k, nz = 1.0;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const lx = -0.6, ly = -0.6, lz = 0.53; // from the west and north (y points south)
    const d = (nx * lx + ny * ly + nz * lz) / l / lz;
    f *= 1 + p.hillshade * clamp(d - 1, -0.7, 0.5);
  }
  return f;
}

const LAVA_HOT = [255, 222, 140];

// a molten sea: drifting cooled crust plates with glowing cracks, open hot flows, a bright band along the shore
function lavaSurface(p, n, off, lat, cLon, sLon, dd, d) {
  const cl = Math.cos(lat);
  const px = cl * cLon, py = Math.sin(lat), pz = cl * sLon;
  const fs = p.lavaFlow;
  let qx = px * fs + off[0], qy = py * fs * 1.3 + off[1];
  const qz = pz * fs + off[2];
  const wx = n.fbm(qx * 0.7 + 3, qy * 0.7, qz * 0.7, 3, 2, 0.5);
  const wy = n.fbm(qx * 0.7, qy * 0.7 + 7, qz * 0.7, 3, 2, 0.5);
  qx = qx + wx * 0.9; qy = qy + wy * 0.5;
  const cover = 0.5 + 0.5 * n.fbm(qx, qy, qz, 5, 2, 0.5);
  let crust = smooth(1 - p.lavaCrust - 0.07, 1 - p.lavaCrust + 0.07, cover);
  const shore = Math.exp(-dd * 22);
  crust *= 1 - 0.75 * shore * p.shoreGlow;
  crust = clamp(crust, 0, 1);
  const ck = 1 - Math.abs(n.noise3(qx * 4 + 11, qy * 4, qz * 4) * 1.5);
  const ck2 = 1 - Math.abs(n.noise3(qx * 10 + 31, qy * 10, qz * 10) * 1.5);
  const crack = Math.max(smooth(0.86, 0.97, ck), 0.6 * smooth(0.9, 0.985, ck2));
  const heat = clamp(0.4 + 0.5 * n.fbm(qx * 2 + 50, qy * 2, qz * 2, 4, 2, 0.5) + 0.35 * shore, 0, 1);
  const streak = 0.5 + 0.5 * n.fbm(qx * 2.2 + wx * 2.5 + 70, qy * 7, qz * 2.2, 5, 2, 0.55);
  const skin = smooth(0.58, 0.8, 0.5 + 0.5 * n.fbm(qx * 3.5 + wy * 2 + 90, qy * 9, qz * 3.5, 4, 2, 0.5)) * 0.75 * (1 - shore);
  let molten = mix(scale(p.lavaCol, 0.5), p.lavaCol, streak);
  molten = mix(molten, LAVA_HOT, heat * heat * 0.6);
  const crustCol = scale(mix(p.land[0], [28, 22, 20], 0.65), 0.85 + 0.25 * d);
  const melt = mix(molten, scale(crustCol, 1.3), skin);
  let col = mix(melt, crustCol, crust * (1 - crack * 0.85));
  const rim = smooth(0.2, 0.5, crust) * smooth(0.85, 0.5, crust);
  const glow = (1 - crust) * (1 - skin * 0.85) + crust * crack * 0.85 + crust * 0.025 + rim * 0.6;
  let em = scale(mix(molten, LAVA_HOT, rim * 0.5), clamp(glow, 0, 1.2) * p.lavaGlow);
  const sb = clamp(shore * p.shoreGlow * (1 - crust * 0.4), 0, 1);
  if (sb > 0) {
    em = mix(em, scale(LAVA_HOT, p.lavaGlow), sb * 0.8);
    col = mix(col, LAVA_HOT, sb * 0.5);
  }
  const e = crust * (0.014 + 0.006 * d) * (1 - crack);
  const rough = 0.35 + 0.5 * crust;
  return { col, em, e, rough };
}

// ---------- setup ----------
// Everything Generate derives before its first pass: deterministic, so each worker makes its own copy.
function prepare(params, W, H) {
  const p = normalizeParams(params);
  if (p.octaves < 1) p.octaves = 6;
  if (p.sat === 0) p.sat = 1;
  if (p.bright === 0) p.bright = 1;
  if (p.contrast === 0) p.contrast = 1;
  const lavaSea = p.liquid === "lava";
  if (lavaSea) {
    if (p.lavaFlow === 0) p.lavaFlow = 3;
    if (p.lavaGlow === 0) p.lavaGlow = 1;
  }
  if (p.roughLand === 0 && p.roughWater === 0 && p.roughIce === 0) { // old params files
    p.roughLand = 0.6; p.roughWater = 0.15; p.roughIce = 0.68; p.roughVar = 0.3; p.aoStrength = 0.7;
  }
  const adj = (c) => adjustColor(c, p.hue, p.sat, p.bright);
  for (let i = 0; i < 5; i++) p.land[i] = adj(p.land[i]);
  p.shallow = adj(p.shallow); p.deep = adj(p.deep); p.ice = adj(p.ice);

  const rng = new GoRand(p.seed);
  const S = p.seed;
  const nz = { H: new Noise(S), W: new Noise(S + 101), V: new Noise(S + 202), D: new Noise(S + 303), I: new Noise(S + 404),
    L: new Noise(S + 505), C: new Noise(S + 606), M: new Noise(S + 707), O: new Noise(S + 808) };
  const off = [rng.float64() * 100, rng.float64() * 100, rng.float64() * 100];

  const gas = p.style === "gas";
  const storms = [];
  if (gas) {
    for (let i = 0; i < p.storms; i++) {
      const lat = (rng.float64() * 2 - 1) * 1.1;
      const lon = rng.float64() * 2 * PI;
      const r = 0.06 + rng.float64() * rng.float64() * 0.3;
      const dir = lat < 0 ? -1 : 1.0;
      storms.push({ x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.sin(lon), r, str: dir * (2 + rng.float64() * 3) });
    }
  }
  const cycl = [];
  if (p.clouds > 0) {
    const cr = new GoRand(S + 77);
    const n = 3 + Math.trunc(p.clouds * 8);
    for (let i = 0; i < n; i++) {
      let lat = (0.35 + cr.float64() * 0.6) * (PI / 2);
      if (cr.intn(2) === 0) lat = -lat;
      const lon = cr.float64() * 2 * PI;
      const dir = lat < 0 ? -1 : 1.0;
      cycl.push({ x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.sin(lon),
        r: 0.08 + cr.float64() * 0.14, str: dir * p.cloudSwirl * (3 + cr.float64() * 4) });
    }
  }
  const cosLon = new Float64Array(W), sinLon = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    const lon = (x + 0.5) / W * 2 * PI;
    cosLon[x] = Math.cos(lon); sinLon[x] = Math.sin(lon);
  }
  const hasClouds = p.clouds > 0 && !gas;
  return { p, W, H, N: W * H, gas, lavaSea, nz, off, storms, cycl, cosLon, sinLon, hasClouds };
}

const latOf = (y, H) => PI / 2 - (y + 0.5) / H * PI;

// The buffers each generation needs: [name, kind] with kind f32 (N floats), u8x3 (N*3 bytes) or u8 (N bytes).
function bufferPlan(ctx) {
  const list = [["hgt", "f32"], ["vari", "f32"], ["det", "f32"], ["ice", "f32"], ["lav", "f32"], ["mid", "f32"], ["mtn", "f32"],
    ["hn", "f32"], ["ao0", "f32"], ["rough", "f32"], ["iceM", "f32"], ["slope", "f32"], ["gxA", "f32"], ["gyA", "f32"],
    ["blurTmp", "f32"], ["blurA", "f32"], ["blurB", "f32"],
    ["base", "u8x3"], ["normal", "u8x3"], ["orm", "u8x3"], ["emissive", "u8x3"], ["cls", "u8"], ["emRow", "u8h"]];
  if (ctx.hasClouds) list.push(["cloud", "f32"], ["clouds", "u8x3"]);
  return list;
}

// ---------- stages: each runs rows [y0, y1) ----------
const stages = {
  // pass 1: raw fields
  p1(ctx, B, y0, y1) {
    const { p, W, H, gas, nz, off, storms, cycl, cosLon, sinLon } = ctx;
    const { hgt, vari, det, ice, lav, mid, mtn, cloud } = B;
    const nH = nz.H, nW = nz.W, nV = nz.V, nD = nz.D, nI = nz.I, nL = nz.L, nC = nz.C, nM = nz.M;
    const q = [0, 0, 0];
    for (let y = y0; y < y1; y++) {
      const lat = latOf(y, H);
      const cl = Math.cos(lat), sl = Math.sin(lat);
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const px = cl * cosLon[x], py = sl, pz = cl * sinLon[x];
        const d = nD.fbm(px * 90 + off[0], py * 90 + off[1], pz * 90 + off[2], 5, 2.1, 0.55);
        det[i] = d;
        if (gas) {
          let qx = px, qy = py, qz = pz, core = 0.0;
          for (const s of storms) {
            const dot = qx * s.x + qy * s.y + qz * s.z;
            const ang = Math.acos(clamp(dot, -1, 1));
            if (ang < s.r) {
              const t = 1 - ang / s.r;
              rotateAxis(qx, qy, qz, s.x, s.y, s.z, s.str * t * t, q);
              qx = q[0]; qy = q[1]; qz = q[2];
              core = Math.max(core, smooth(0.35, 0.9, t));
            }
          }
          const yy = qy + p.turbulence * 0.2 * nW.fbm(qx * 4 + off[0], qy * 10 + off[1], qz * 4 + off[2], 5, 2.1, 0.55);
          const band = 0.5 + 0.5 * nH.fbm(0.37 + off[0], yy * p.bands * 0.5, 0.71 + off[2], 4, 2.2, 0.55);
          const streak = nV.fbm(qx * 5 + off[1], qy * 40 + off[2], qz * 5 + off[0], 4, 2, 0.5);
          hgt[i] = band + streak * 0.12 * p.detail;
          lav[i] = core;
        } else {
          let qx = px * p.scale + off[0], qy = py * p.scale + off[1], qz = pz * p.scale + off[2];
          if (p.warp > 0) {
            // low-frequency, low-octave warp: bends coastlines without "wrinkle" swirls
            const ws = 0.45;
            const wx = nW.fbm(qx * ws + 5.2, qy * ws + 1.3, qz * ws, 2, 2, 0.5);
            const wy = nW.fbm(qx * ws + 1.7, qy * ws + 9.2, qz * ws + 2.8, 2, 2, 0.5);
            const wz = nW.fbm(qx * ws + 8.3, qy * ws + 2.8, qz * ws + 4.1, 2, 2, 0.5);
            qx = qx + p.warp * 0.9 * wx; qy = qy + p.warp * 0.9 * wy; qz = qz + p.warp * 0.9 * wz;
          }
          const cont = nH.fbm(qx, qy, qz, 3, 2, 0.5); // continental shapes
          const ter = nH.erosionFBM(qx * 2.1 + 31, qy * 2.1, qz * 2.1, px, py, pz, p.octaves, p.erosion * 3);
          let h = cont * 0.62 + ter * 0.42;
          if (p.ridged > 0) { // long mountain chains with eroded detail, mostly inland
            const land = smooth(-0.15, 0.35, cont);
            const mx = qx * 0.75 + 40, my = qy * 0.75, mz = qz * 0.75;
            const wv = nM.fbm(mx * 1.5, my * 1.5, mz * 1.5, 2, 2, 0.5) * 0.35;
            const line = 1 - Math.abs(nM.fbm(mx + wv, my - wv, mz, 3, 2, 0.45));
            const chain = smooth(0.62, 0.95, line) * (0.3 + 0.7 * land);
            if (chain > 0) {
              const dt = nM.erosionFBM(qx * 5 + 7, qy * 5, qz * 5, px, py, pz, p.octaves, 2.5);
              h += p.ridged * chain * (0.55 + 0.6 * dt);
              mtn[i] = chain * Math.min(1, p.ridged * 1.6);
            }
          }
          if (p.craters > 0) {
            const cs = p.craterSize;
            h += 1.1 * craters(px * cs, py * cs, pz * cs, p.seed, p.craters);
            h += 0.5 * craters(px * cs * 2.7 + 50, py * cs * 2.7, pz * cs * 2.7, p.seed + 7, p.craters);
            h += 0.22 * craters(px * cs * 7 + 90, py * cs * 7, pz * cs * 7, p.seed + 13, p.craters);
          }
          hgt[i] = h;
          {
            const vs = p.scale * 1.1;
            const vx = px * vs + off[1], vy = py * vs + off[2], vz = pz * vs + off[0];
            const ww = nV.fbm(vx * 0.7 + 3, vy * 0.7, vz * 0.7, 2, 2, 0.5) * 0.6;
            vari[i] = nV.fbm(vx + ww, vy - ww, vz + ww, 6, 2.1, 0.55);
          }
          mid[i] = nD.fbm(px * p.scale * 7 + off[2], py * p.scale * 7 + off[0], pz * p.scale * 7 + off[1], 4, 2, 0.5);
          if (p.lava > 0) {
            const ls = p.lavaScale;
            const lx = px * ls + off[2], ly = py * ls + off[0], lz = pz * ls + off[1];
            const wx = nL.fbm(lx + 3, ly, lz, 3, 2, 0.5) * 0.35;
            const wy = nL.fbm(lx, ly + 7, lz, 3, 2, 0.5) * 0.35;
            const c1 = 1 - Math.abs(nL.noise3(lx + wx, ly + wy, lz));
            const c2 = 1 - Math.abs(nL.noise3(lx * 2.6 + wy + 40, ly * 2.6 + wx, lz * 2.6));
            const c3 = 1 - Math.abs(nL.noise3(lx * 6.1 + wx * 2 + 80, ly * 6.1 + wy * 2, lz * 6.1));
            const w = 0.012 + 0.05 * p.lava;
            let m = Math.max(smooth(1 - w, 1 - w * 0.25, c1), 0.85 * smooth(1 - w * 0.8, 1 - w * 0.2, c2));
            m = Math.max(m, 0.35 * smooth(1 - w * 0.45, 1 - w * 0.1, c3));
            lav[i] = m;
          }
        }
        if (p.clouds > 0 && !gas) {
          let cx = px, cy = py, cz = pz;
          for (const s of cycl) {
            const dot = cx * s.x + cy * s.y + cz * s.z;
            const ang = Math.acos(clamp(dot, -1, 1));
            if (ang < s.r) {
              const t = 1 - ang / s.r;
              rotateAxis(cx, cy, cz, s.x, s.y, s.z, s.str * t * t, q);
              cx = q[0]; cy = q[1]; cz = q[2];
            }
          }
          const cs = p.cloudScale;
          const qx = cx * cs + off[1], qy = cy * cs * 2.4 + off[2], qz = cz * cs + off[0]; // stretched east-west
          const wx = nC.fbm(qx * 0.6 + 9, qy * 0.6, qz * 0.6, 3, 2, 0.5);
          const wy = nC.fbm(qx * 0.6, qy * 0.6 + 4, qz * 0.6, 3, 2, 0.5);
          const nv = nC.fbm(qx + wx * p.cloudSwirl * 1.2, qy + wy * p.cloudSwirl * 0.5, qz, 7, 2.1, 0.58);
          const al = Math.abs(lat) / (PI / 2);
          const band = 0.18 * Math.exp(-al * al / 0.006) - 0.22 * Math.exp(-(al - 0.3) * (al - 0.3) / 0.01) + 0.14 * Math.exp(-(al - 0.62) * (al - 0.62) / 0.015);
          const v = 0.5 + 0.5 * nv + band * p.climate;
          let c = smooth(1 - p.clouds - 0.05, 1 - p.clouds + 0.38, v);
          c = c * c * (1.6 - 0.6 * c);
          const fine = nC.fbm(px * cs * 6 + off[0], py * cs * 9, pz * cs * 6, 4, 2, 0.5);
          cloud[i] = clamp(c * (0.82 + 0.2 * fine), 0, 1);
        }
        if (p.iceCap > 0) {
          const iceN = nI.fbm(px * 3.5 + off[0], py * 3.5 + off[1], pz * 3.5 + off[2], 6, 2.1, 0.55);
          ice[i] = Math.abs(lat) / (PI / 2) + iceN * p.iceRagged * 0.2;
        }
      }
    }
  },

  // separable box blur, wraps horizontally, clamps vertically: horizontal half (src -> tmp)
  blurH(ctx, B, y0, y1, a) {
    const { W } = ctx, src = B[a.src], tmp = B[a.tmp], rad = a.rad, inv = a.inv;
    for (let y = y0; y < y1; y++) {
      const row = y * W;
      let sum = 0;
      for (let k = -rad; k <= rad; k++) sum = Math.fround(sum + src[row + (((k % W) + W) % W)]);
      for (let x = 0; x < W; x++) {
        tmp[row + x] = Math.fround(sum * inv);
        sum = Math.fround(sum + Math.fround(src[row + (x + rad + 1) % W] - src[row + (((x - rad) % W) + W) % W]));
      }
    }
  },
  // vertical half (tmp -> dst)
  blurV(ctx, B, y0, y1, a) {
    const { W, H } = ctx, tmp = B[a.tmp], out = B[a.dst], rad = a.rad, inv = a.inv;
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < W; x++) {
        let s = 0;
        for (let k = -rad; k <= rad; k++) {
          let yy = y + k;
          if (yy < 0) yy = 0;
          if (yy >= H) yy = H - 1;
          s = Math.fround(s + tmp[yy * W + x]);
        }
        out[y * W + x] = Math.fround(s * inv);
      }
    }
  },
  copy(ctx, B, y0, y1, a) {
    const { W } = ctx;
    B[a.dst].set(B[a.src].subarray(y0 * W, y1 * W), y0 * W);
  },

  // slope field from the blurred height (hs), and the raw height's gradient
  slope(ctx, B, y0, y1, a) {
    const { W, H } = ctx, hs = B[a.hs], { hgt, slope, gxA, gyA } = B;
    for (let y = y0; y < y1; y++) {
      const lat = latOf(y, H);
      const cl = Math.max(Math.cos(lat), 0.1);
      const yu = Math.max(y - 1, 0), yd = Math.min(y + 1, H - 1);
      for (let x = 0; x < W; x++) {
        const dx = Math.fround(hs[y * W + (x + 1) % W] - hs[y * W + (x - 1 + W) % W]) / (cl * 2);
        const dy = Math.fround(hs[yd * W + x] - hs[yu * W + x]) / 2;
        slope[y * W + x] = Math.sqrt(dx * dx + dy * dy);
        gxA[y * W + x] = Math.fround(hgt[y * W + (x + 1) % W] - hgt[y * W + (x - 1 + W) % W]) / (cl * 2);
        gyA[y * W + x] = Math.fround(hgt[yd * W + x] - hgt[yu * W + x]) / 2;
      }
    }
  },
  scaleSlope(ctx, B, y0, y1, a) {
    const { W } = ctx, { slope, gxA, gyA } = B, f = a.p90f;
    for (let i = y0 * W; i < y1 * W; i++) { slope[i] = slope[i] / f; gxA[i] = gxA[i] / f; gyA[i] = gyA[i] / f; }
  },

  // pass 3: colour
  p3(ctx, B, y0, y1, a) {
    const { p, W, H, gas, lavaSea, nz, off, cosLon, sinLon } = ctx;
    const { hgt, vari, det, ice, lav, mid, mtn, hn, ao0, rough, iceM, slope, gxA, gyA, base, emissive, cls, emRow } = B;
    const { sea, top, lo } = a;
    const iceT = 1 - p.iceCap;
    const pivot = p.land[2];
    const put = (buf, i, c) => {
      buf[i * 3] = clamp(c[0], 0, 255);
      buf[i * 3 + 1] = clamp(c[1], 0, 255);
      buf[i * 3 + 2] = clamp(c[2], 0, 255);
    };
    for (let y = y0; y < y1; y++) {
      let localEm = false;
      const lat = latOf(y, H);
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const h = hgt[i];
        const d = det[i];
        let col, e = 0, r = 0, ao = 0, em = [0, 0, 0], cl = 0;
        if (gas) {
          let t = (h - lo) / (top - lo);
          t = clamp(t + vari[i] * p.colorVar * 0.3, 0, 1);
          col = gradient(p.land, t);
          const core = lav[i];
          if (core > 0) col = mix(col, scale(gradient(p.land, 0.05), 0.85), core * 0.7);
          col = scale(col, 1 + d * p.detail * 0.06);
          e = t * 0.12;
          r = p.roughLand; ao = 0.9;
        } else if (h < sea) {
          const dd = (sea - h) / (sea - lo + 1e-9);
          cl = 2;
          if (dd > 0.4) cl = 3;
          if (lavaSea) {
            cl = 5;
            const ls = lavaSurface(p, nz.O, off, lat, cosLon[x], sinLon[x], dd, d);
            col = ls.col; em = ls.em; e = ls.e; r = ls.rough;
            ao = 0.7;
          } else {
            col = mix(p.shallow, p.deep, 1 - Math.exp(-dd * 7));
            col = scale(col, 1 + d * p.detail * 0.05);
            e = 0;
            r = p.roughWater; ao = 0.66;
          }
        } else {
          e = clamp((h - sea) / (top - sea), 0, 1);
          if (mtn[i] > F035 || e > 0.8) cl = 1;
          // climate-driven colour: moisture + latitude bands, then rock on steep slopes
          const al = Math.abs(lat) / (PI / 2);
          let M = 0.5 + vari[i] * p.colorVar * 1.1;
          M += p.climate * (0.22 * Math.exp(-al * al / 0.015) - 0.32 * Math.exp(-(al - 0.3) * (al - 0.3) / 0.012) + 0.08 * Math.exp(-(al - 0.58) * (al - 0.58) / 0.02));
          M = clamp(M + mid[i] * 0.12, 0, 1);
          const g = clamp((1 - M) * 0.9 + e * 0.3 - 0.1, 0, 1);
          col = gradient(p.land, g);
          if (p.slopeRock > 0) {
            const rk = clamp(smooth(0.8, 2.2, slope[i]) + mtn[i] * 0.6, 0, 1) * p.slopeRock;
            let rc = mix(p.land[3], p.land[4], 0.4);
            const lum = (rc[0] + rc[1] + rc[2]) / 3;
            rc = scale(mix(rc, [lum, lum, lum], 0.35), 0.82);
            col = mix(col, rc, rk);
          }
          col = scale(col, 1 + mid[i] * p.detail * 0.14 + d * p.detail * 0.12);
          col = scale(col, reliefFactor(p, slope[i], gxA[i], gyA[i]));
          r = p.roughLand + (d * 0.3 + vari[i] * 0.2) * p.roughVar; ao = 0.68;
          e += d * p.microNormal * 0.012;
          if (p.snowLine < 1) {
            const sv = e + mtn[i] * 0.1 + d * 0.12 + mid[i] * 0.08 + slope[i] * 0.02;
            let s = smooth(p.snowLine, p.snowLine + 0.07, sv);
            s *= 1 - 0.6 * smooth(1.0, 3.0, slope[i]); // steep faces shed snow
            col = mix(col, scale(p.ice, 0.9 + 0.12 * d), s);
            r = r + (p.roughIce - r) * s;
          }
          if (lavaSea && p.water > 0) {
            const sg = Math.exp(-e * 90) * p.shoreGlow;
            if (sg > 0.01) {
              col = mix(col, scale(p.land[0], 0.45), clamp(sg * 1.2, 0, 0.8)); // scorched shoreline
              em = scale(LAVA_HOT, clamp(sg * 0.55, 0, 1) * p.lavaGlow);
            }
          }
          const lm = lav[i];
          if (lm > 0) {
            col = mix(col, p.lavaCol, lm);
            em = mix(em, scale(p.lavaCol, lm), lm);
            r = r + (0.4 - r) * lm;
            e -= lm * 0.04;
          }
        }
        if (p.iceCap > 0) {
          const im = smooth(iceT - 0.003, iceT + 0.003, ice[i]);
          if (im > 0) {
            col = mix(col, scale(p.ice, 0.93 + 0.09 * d + 0.06 * vari[i]), im);
            e = e * (1 - im) + (Math.max(e, 0) + 0.04 + d * p.microNormal * 0.006) * im;
            iceM[i] = im;
            r = r + (p.roughIce - r) * im;
            ao = ao + (0.8 - ao) * im;
            if (im > 0.5) cl = 4;
            em = scale(em, 1 - im);
          }
        }
        if (em[0] > 1 || em[1] > 1 || em[2] > 1) localEm = true;
        if (p.contrast !== 1) {
          col = col.slice();
          for (let c = 0; c < 3; c++) col[c] = pivot[c] + (col[c] - pivot[c]) * p.contrast;
        }
        cls[i] = cl;
        put(base, i, col);
        put(emissive, i, em);
        hn[i] = e;
        ao0[i] = ao;
        rough[i] = clamp(r, 0, 1);
      }
      emRow[y] = localEm ? 1 : 0;
    }
  },

  clouds(ctx, B, y0, y1) {
    const { W } = ctx, { cloud, clouds } = B;
    for (let i = y0 * W; i < y1 * W; i++) {
      const v = clamp(cloud[i] * 255 + 0.5, 0, 255);
      clouds[i * 3] = v; clouds[i * 3 + 1] = v; clouds[i * 3 + 2] = v;
    }
  },

  // pass 5: normals + ORM (+ baked shading into the base colour)
  p5(ctx, B, y0, y1, a) {
    const { p, W, H } = ctx, { hn, ao0, rough, iceM, base, normal, orm } = B;
    const hnN = B[a.hnN], blur = B[a.blur];
    const S = p.normalStrength * W * 0.03;
    for (let y = y0; y < y1; y++) {
      const lat = latOf(y, H);
      const cl = Math.max(Math.cos(lat), 0.08);
      let yu = y - 1, yd = y + 1;
      if (yu < 0) yu = 0;
      if (yd >= H) yd = H - 1;
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const xl = (x - 1 + W) % W, xr = (x + 1) % W;
        const dx = Math.fround(hnN[y * W + xr] - hnN[y * W + xl]) * 0.5 / cl;
        const dy = Math.fround(hnN[yd * W + x] - hnN[yu * W + x]) * 0.5; // +y = south (down)
        const nx = -dx * S;
        let ny = -dy * S; // DirectX: green points down the texture
        if (p.normalOpenGL) ny = -ny;
        const nzv = 1.0;
        const l = Math.sqrt(nx * nx + ny * ny + nzv * nzv);
        normal[i * 3] = clamp((nx / l * 0.5 + 0.5) * 255 + 0.5, 0, 255);
        normal[i * 3 + 1] = clamp((ny / l * 0.5 + 0.5) * 255 + 0.5, 0, 255);
        normal[i * 3 + 2] = clamp((nzv / l * 0.5 + 0.5) * 255 + 0.5, 0, 255);
        const cav = Math.fround(hn[i] - blur[i]);
        const ao = ao0[i] * (1 + clamp(cav * 8 * p.aoStrength, -0.6, 0.25));
        orm[i * 3] = clamp(ao * 255, 0, 255);
        orm[i * 3 + 1] = clamp(rough[i] * 255, 0, 255);
        orm[i * 3 + 2] = 0;
        if (p.bake > 0) {
          const f = 1 + clamp(cav * 6 * Math.max(p.aoStrength, 0.3), -0.45, 0.25) * p.bake * (1 - 0.8 * iceM[i]);
          for (let c = 0; c < 3; c++) base[i * 3 + c] = clamp(base[i * 3 + c] * f, 0, 255);
        }
      }
    }
  },
};

// ---------- the coordinator ----------
// run(stage, args) runs a stage over all rows (in parallel or not) and resolves when it's done; B holds the
// buffers (the same memory the workers see).
async function generateWith(params, W, H, alloc, run) {
  const ctx = prepare(params, W, H);
  const { p, N, gas } = ctx;
  const B = alloc(bufferPlan(ctx));

  await run("p1");

  // pass 2: sea level & elevation range (area-weighted histogram)
  const hgt = B.hgt;
  let hmin = Infinity, hmax = -Infinity;
  for (let i = 0; i < N; i++) { const v = hgt[i]; hmin = Math.min(hmin, v); hmax = Math.max(hmax, v); }
  const bins = 4096;
  const hist = new Float64Array(bins);
  let tot = 0;
  for (let y = 0; y < H; y++) {
    const w = Math.cos(PI / 2 - (y + 0.5) / H * PI);
    for (let x = 0; x < W; x++) {
      const b = Math.trunc((hgt[y * W + x] - hmin) / (hmax - hmin + 1e-9) * (bins - 1));
      hist[b] += w;
      tot += w;
    }
  }
  const quant = (q) => {
    let acc = 0;
    for (let b = 0; b < bins; b++) {
      acc += hist[b];
      if (acc >= q * tot) return hmin + (b + 0.5) / bins * (hmax - hmin);
    }
    return hmax;
  };
  let sea = hmin - 1e-6;
  if (!gas && p.water > 0) sea = quant(clamp(p.water, 0, 1));
  let top = quant(0.997);
  if (top <= sea) top = sea + 1e-3;
  const lo = quant(0.003);

  const boxBlur = async (src, dst, rad) => {
    if (rad < 1) return run("copy", { src, dst });
    if (rad > Math.trunc(W / 2) - 1) rad = Math.trunc(W / 2) - 1;
    const inv = Math.fround(1 / Math.fround(2 * rad + 1));
    await run("blurH", { src, tmp: "blurTmp", rad, inv });
    await run("blurV", { tmp: "blurTmp", dst, rad, inv });
  };

  // slope field, normalised by its 90th percentile so it's scale independent
  if (!gas) {
    await boxBlur("hgt", "blurA", Math.trunc(Math.max(1, W / 512 * 2)));
    await run("slope", { hs: "blurA" });
    const slope = B.slope;
    const smp = [];
    const start = Math.trunc(H / 8) * W;
    for (let i = start; i < N - start; i += 16) if (hgt[i] >= sea) smp.push(slope[i]);
    if (smp.length > 10) {
      const s = Float64Array.from(smp).sort();
      const p90 = s[Math.trunc(s.length * 9 / 10)] + 1e-9;
      await run("scaleSlope", { p90f: Math.fround(p90) });
    }
  }

  await run("p3", { sea, top, lo });
  let hasEmissive = false;
  for (let y = 0; y < H; y++) if (B.emRow[y]) { hasEmissive = true; break; }
  if (ctx.hasClouds) await run("clouds");

  // pass 4: blur for cavity AO, optional softened height for normals
  await boxBlur("hn", "blurA", Math.trunc(Math.max(1, W / 512 * 3)));
  let hnN = "hn";
  const br = Math.round(p.normalBlur * W / 512 * 6);
  if (br > 0) {
    await boxBlur("hn", "blurB", br);
    await boxBlur("blurB", "blurB", br);
    hnN = "blurB";
  }

  await run("p5", { hnN, blur: "blurA" });
  return {
    W, H, hasEmissive, hasClouds: ctx.hasClouds,
    base: B.base, normal: B.normal, orm: B.orm, emissive: B.emissive, clouds: ctx.hasClouds ? B.clouds : null, cls: B.cls,
  };
}

function allocBuffers(plan, N, H, shared) {
  const B = {};
  const mk = (bytes) => (shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
  for (const [name, kind] of plan) {
    if (kind === "f32") B[name] = new Float32Array(mk(N * 4));
    else if (kind === "u8x3") B[name] = new Uint8Array(mk(N * 3));
    else if (kind === "u8") B[name] = new Uint8Array(mk(N));
    else if (kind === "u8h") B[name] = new Uint8Array(mk(H));
  }
  return B;
}

// Single-threaded: the same stages, run in this thread (tests, small jobs).
function generateSync(params, W, H) {
  let B, ctx;
  return generateWith(params, W, H,
    (plan) => { ctx = prepare(params, W, H); B = allocBuffers(plan, W * H, H, false); return B; },
    async (stage, args) => { stages[stage](ctx, B, 0, H, args || {}); });
}

module.exports = { prepare, stages, bufferPlan, generateWith, allocBuffers, generateSync, normalizeParams, adjustColor };

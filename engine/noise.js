// Seeded 3D gradient noise, fractal sums and the crater field: a line-for-line port of the Go randomizer's
// noise.go. Operation order is kept as written there, so results match bit for bit (up to the last-ulp
// differences between Go's and V8's sin/cos/exp/pow).
"use strict";
const { GoRand } = require("./gorand");

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

function grad(h, x, y, z) {
  switch (h & 15) {
    case 0: return x + y;
    case 1: return -x + y;
    case 2: return x - y;
    case 3: return -x - y;
    case 4: return x + z;
    case 5: return -x + z;
    case 6: return x - z;
    case 7: return -x - z;
    case 8: return y + z;
    case 9: return -y + z;
    case 10: return y - z;
    case 11: return -y - z;
    case 12: return y + x;
    case 13: return -y + z;
    case 14: return y - x;
    default: return -y - z;
  }
}

// gradTab rows, flattened: [gx, gy, gz] * 16
const GRAD = new Float64Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0,
  1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
  0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1,
  1, 1, 0, 0, -1, 1, -1, 1, 0, 0, -1, -1,
]);

class Noise {
  constructor(seed) {
    const p = new GoRand(seed).perm(256);
    this.perm = new Int32Array(512);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
    // each perm entry's gradient, so a corner is one lookup: gx[k] = GRAD[(perm[k] & 15) * 3], ...
    this.gx = new Float64Array(512); this.gy = new Float64Array(512); this.gz = new Float64Array(512);
    for (let i = 0; i < 512; i++) { const g = (this.perm[i] & 15) * 3; this.gx[i] = GRAD[g]; this.gy[i] = GRAD[g + 1]; this.gz[i] = GRAD[g + 2]; }
    this.d = new Float64Array(3); // Noise3D's derivative (reused; read it before the next call)
  }

  // roughly [-1,1]. grad(h, x, y, z) as a table: GRAD[g]*x + GRAD[g+1]*y + GRAD[g+2]*z gives exactly Go's switch
  // (times +-1 or 0 is exact, and adding a zero changes nothing), and V8 inlines it.
  noise3(x, y, z) {
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    const X = fx & 255, Y = fy & 255, Z = fz & 255;
    x -= fx; y -= fy; z -= fz;
    const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10), w = z * z * z * (z * (z * 6 - 15) + 10);
    const p = this.perm, gx = this.gx, gy = this.gy, gz = this.gz;
    const A = p[X] + Y, AA = p[A] + Z, AB = p[A + 1] + Z;
    const B = p[X + 1] + Y, BA = p[B] + Z, BB = p[B + 1] + Z;
    const x1 = x - 1, y1 = y - 1, z1 = z - 1;
    const n000 = gx[AA] * x + gy[AA] * y + gz[AA] * z;
    const n100 = gx[BA] * x1 + gy[BA] * y + gz[BA] * z;
    const n010 = gx[AB] * x + gy[AB] * y1 + gz[AB] * z;
    const n110 = gx[BB] * x1 + gy[BB] * y1 + gz[BB] * z;
    const n001 = gx[AA + 1] * x + gy[AA + 1] * y + gz[AA + 1] * z1;
    const n101 = gx[BA + 1] * x1 + gy[BA + 1] * y + gz[BA + 1] * z1;
    const n011 = gx[AB + 1] * x + gy[AB + 1] * y1 + gz[AB + 1] * z1;
    const n111 = gx[BB + 1] * x1 + gy[BB + 1] * y1 + gz[BB + 1] * z1;
    const a0 = n000 + (n100 - n000) * u, a1 = n010 + (n110 - n010) * u;
    const b0 = n001 + (n101 - n001) * u, b1 = n011 + (n111 - n011) * u;
    const c0 = a0 + (a1 - a0) * v, c1 = b0 + (b1 - b0) * v;
    return c0 + (c1 - c0) * w;
  }

  // fractal sum normalised to roughly [-1,1]
  fbm(x, y, z, oct, lac, gain) {
    let sum = 0, amp = 1, norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += amp * this.noise3(x, y, z);
      norm += amp;
      amp *= gain;
      x = x * lac + 17.3; y = y * lac - 9.1; z = z * lac + 3.7;
    }
    return sum / norm * 1.6;
  }

  // sharp ridges, [0,1]
  ridged(x, y, z, oct, lac, gain) {
    let sum = 0, amp = 1, norm = 0, prev = 1;
    for (let i = 0; i < oct; i++) {
      let v = 1 - Math.abs(this.noise3(x, y, z) * 1.4);
      if (v < 0) v = 0;
      v *= v;
      sum += v * amp * prev;
      norm += amp;
      prev = v;
      amp *= gain;
      x = x * lac + 5.1; y = y * lac + 11.7; z = z * lac - 2.3;
    }
    return sum / norm;
  }

  // gradient noise; its analytic derivative is left in this.d
  noise3D(x, y, z) {
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    const X = fx & 255, Y = fy & 255, Z = fz & 255;
    x -= fx; y -= fy; z -= fz;
    const u = fade(x), v = fade(y), w = fade(z);
    const du = 30 * x * x * (x * (x - 2) + 1);
    const dv = 30 * y * y * (y * (y - 2) + 1);
    const dw = 30 * z * z * (z * (z - 2) + 1);
    const p = this.perm;
    const p0 = p[X] + Y, p1 = p[X + 1] + Y;
    const q00 = p[p0] + Z, q10 = p[p1] + Z, q01 = p[p0 + 1] + Z, q11 = p[p1 + 1] + Z;
    const a = (p[q00] & 15) * 3, b = (p[q10] & 15) * 3, c = (p[q01] & 15) * 3, d = (p[q11] & 15) * 3;
    const e = (p[q00 + 1] & 15) * 3, f = (p[q10 + 1] & 15) * 3, g = (p[q01 + 1] & 15) * 3, hh = (p[q11 + 1] & 15) * 3;
    const G = GRAD;
    const va = G[a] * x + G[a + 1] * y + G[a + 2] * z;
    const vb = G[b] * (x - 1) + G[b + 1] * y + G[b + 2] * z;
    const vc = G[c] * x + G[c + 1] * (y - 1) + G[c + 2] * z;
    const vd = G[d] * (x - 1) + G[d + 1] * (y - 1) + G[d + 2] * z;
    const ve = G[e] * x + G[e + 1] * y + G[e + 2] * (z - 1);
    const vf = G[f] * (x - 1) + G[f + 1] * y + G[f + 2] * (z - 1);
    const vg = G[g] * x + G[g + 1] * (y - 1) + G[g + 2] * (z - 1);
    const vh = G[hh] * (x - 1) + G[hh + 1] * (y - 1) + G[hh + 2] * (z - 1);
    const k1 = vb - va;
    const k2 = vc - va;
    const k3 = ve - va;
    const k4 = va - vb - vc + vd;
    const k5 = va - vc - ve + vg;
    const k6 = va - vb - ve + vf;
    const k7 = -va + vb + vc - vd + ve - vf - vg + vh;
    const val = va + u * k1 + v * k2 + w * k3 + u * v * k4 + v * w * k5 + w * u * k6 + u * v * w * k7;
    const out = this.d;
    for (let i = 0; i < 3; i++) {
      out[i] = G[a + i] + u * (G[b + i] - G[a + i]) + v * (G[c + i] - G[a + i]) + w * (G[e + i] - G[a + i]) +
        u * v * (G[a + i] - G[b + i] - G[c + i] + G[d + i]) + v * w * (G[a + i] - G[c + i] - G[e + i] + G[g + i]) +
        w * u * (G[a + i] - G[b + i] - G[e + i] + G[f + i]) +
        u * v * w * (-G[a + i] + G[b + i] + G[c + i] - G[d + i] + G[e + i] - G[f + i] - G[g + i] + G[hh + i]);
    }
    out[0] += du * (k1 + k4 * v + k6 * w + k7 * v * w);
    out[1] += dv * (k2 + k5 * w + k4 * u + k7 * w * u);
    out[2] += dw * (k3 + k6 * u + k5 * v + k7 * u * v);
    return val;
  }

  // fractal noise where accumulated slope suppresses finer octaves (after Inigo Quilez); (nx,ny,nz) is the
  // sphere normal, to drop the radial part of the derivative
  erosionFBM(x, y, z, nx, ny, nz, oct, erosion) {
    let sum = 0, amp = 1, norm = 0, ds0 = 0, ds1 = 0, ds2 = 0;
    const d = this.d;
    for (let i = 0; i < oct; i++) {
      const v = this.noise3D(x, y, z);
      const r = d[0] * nx + d[1] * ny + d[2] * nz;
      ds0 += d[0] - r * nx;
      ds1 += d[1] - r * ny;
      ds2 += d[2] - r * nz;
      sum += amp * v / (1 + erosion * (ds0 * ds0 + ds1 * ds1 + ds2 * ds2));
      norm += amp;
      amp *= 0.5;
      x = x * 2.03 + 13.1; y = y * 2.03 - 7.7; z = z * 2.03 + 3.3;
    }
    return sum / norm * 1.8;
  }
}

// ---- hash3: Go's uint64 hash, in 32-bit halves ----------------------------------------------------------------
// 64-bit product modulo 2^64 of (ah:al) * (bh:bl); result in MUL[0] (hi), MUL[1] (lo)
const MUL = new Uint32Array(2);
function mul64(ah, al, bh, bl) {
  const a0 = al & 0xffff, a1 = al >>> 16, b0 = bl & 0xffff, b1 = bl >>> 16;
  const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  MUL[1] = ((mid & 0xffff) << 16) | (p00 & 0xffff);
  MUL[0] = p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16) + Math.imul(ah, bl) + Math.imul(al, bh);
}
const C1 = [0x9E3779B9, 0x7F4A7C15], C2 = [0xBF58476D, 0x1CE4E5B9], C3 = [0x94D049BB, 0x133111EB], C4 = [0xD6E8FEB8, 0x6659FD93];
const C5 = [0x7FB5D329, 0x728EA185], C6 = [0x81DADEF4, 0xBC2DD44D];
const H = new Uint32Array(2); // hash3's result: H[0] hi, H[1] lo

// seed's term, (hi, lo) of uint64(seed) * C1, cached by seed
const seedTerms = new Map();
function seedTerm(seed) {
  let t = seedTerms.get(seed);
  if (!t) {
    const s = BigInt.asUintN(64, BigInt(seed));
    mul64(Number(s >> 32n), Number(s & 0xffffffffn), C1[0], C1[1]);
    t = [MUL[0], MUL[1]];
    seedTerms.set(seed, t);
  }
  return t;
}
function hash3(x, y, z, st) {
  let hi = st[0], lo = st[1];
  mul64(x < 0 ? 0xffffffff : 0, x >>> 0, C2[0], C2[1]); hi ^= MUL[0]; lo ^= MUL[1];
  mul64(y < 0 ? 0xffffffff : 0, y >>> 0, C3[0], C3[1]); hi ^= MUL[0]; lo ^= MUL[1];
  mul64(z < 0 ? 0xffffffff : 0, z >>> 0, C4[0], C4[1]); hi ^= MUL[0]; lo ^= MUL[1];
  hi >>>= 0; lo >>>= 0;
  lo = (lo ^ ((lo >>> 31) | (hi << 1))) >>> 0; hi = (hi ^ (hi >>> 31)) >>> 0;          // h ^= h >> 31
  mul64(hi, lo, C5[0], C5[1]); hi = MUL[0]; lo = MUL[1];
  lo = (lo ^ ((lo >>> 27) | (hi << 5))) >>> 0; hi = (hi ^ (hi >>> 27)) >>> 0;          // h ^= h >> 27
  mul64(hi, lo, C6[0], C6[1]); hi = MUL[0]; lo = MUL[1];
  lo = (lo ^ (hi >>> 1)) >>> 0;                                                         // h ^= h >> 33
  H[0] = hi; H[1] = lo;
}
// hf(h, k) = ((h >> (k*10)) & 1023) / 1023, k = 0..4
function hfAll(out) {
  const hi = H[0], lo = H[1];
  out[0] = (lo & 1023) / 1023;
  out[1] = ((lo >>> 10) & 1023) / 1023;
  out[2] = ((lo >>> 20) & 1023) / 1023;
  out[3] = (((lo >>> 30) | (hi << 2)) & 1023) / 1023;
  out[4] = ((hi >>> 8) & 1023) / 1023;
}

// a height offset from a 3D cellular crater field; density in [0,1] = the chance a cell holds a crater
const HF = new Float64Array(5);
function craters(x, y, z, seed, density) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const st = seedTerm(seed);
  let total = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cx = ix + dx, cy = iy + dy, cz = iz + dz;
        hash3(cx, cy, cz, st);
        hfAll(HF);
        if (HF[0] > density) continue;
        const px = cx + HF[1], py = cy + HF[2], pz = cz + HF[3];
        const r = 0.25 + 0.55 * HF[4] * HF[4];
        const ddx = x - px, ddy = y - py, ddz = z - pz;
        const d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) / r;
        if (d >= 1.6) continue;
        let c;
        if (d < 1) {
          c = d * d - 1;                       // bowl
          c = c * 0.9 + 0.25 * Math.pow(d, 6); // rim rise
        } else {
          const t = (d - 1) / 0.6;
          c = 0.25 * (1 - t) * (1 - t);        // ejecta rim falloff
        }
        total += c * r;
      }
    }
  }
  return total;
}

module.exports = { Noise, craters, hash3For: (x, y, z, seed) => { hash3(x, y, z, seedTerm(seed)); return (BigInt(H[0]) << 32n) | BigInt(H[1]); } };

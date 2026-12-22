// The Earth priors the Planet generator ships with (app/data/earth-priors.js, made by scripts/planetdata from
// WorldClim, GEBCO and TerraMesh): every table is there, the right size, in range, and says what Earth says
// (warm equator, dry subtropics, forest where it's warm and wet, desert where it's hot and dry). And the planet
// model's climate curves from them: Earth's tilt gives Earth's equator-to-pole fall; a big tilt flattens it.
//   node test/priors.js
"use strict";
const path = require("path"), fs = require("fs");
let fails = 0;
const check = (ok, what) => { if (!ok) { fails++; console.log("FAIL:", what); } else console.log("ok:", what); };
global.window = {};
require(path.join(__dirname, "../app/data/earth-priors.js"));
const E = window.EARTH_PRIORS;
check(E && E.version === 1, "earth-priors.js loads");
const C = E.climate, R = E.relief, V = E.cover;
const finite = (a) => a.every((v) => v === null || Number.isFinite(v));
check(C.lat.length === 90 && C.tmean.length === 90 && C.rh.length === 90 && finite(C.tmean) && finite(C.rh), "the zonal climate: 90 bins of 2 degrees");
const at = (arr, lat) => arr[C.lat.findIndex((v) => Math.abs(v - lat) < 0.6)];
check(at(C.tmean, 1) > 22 && at(C.tmean, 61) < 5, `warm equator (${at(C.tmean, 1)} C), cold 60N (${at(C.tmean, 61)} C)`);
check(at(C.rhInterior, 25) < at(C.rhInterior, 5) - 0.2, `dry subtropical interiors (RH ${at(C.rhInterior, 25)} vs ${at(C.rhInterior, 5)})`);
check(C.lapse < -3 && C.lapse > -7.5, "a lapse rate like Earth's: " + C.lapse + " C/km");
check(R.hypsoLand.length === 101 && R.hypsoSea.length === 101 && R.hypsoLand.every((v, i) => i === 0 || v >= R.hypsoLand[i - 1]), "the hypsometry: 101 rising quantiles each");
check(R.seaMean > 3000 && R.seaMean < 4500 && R.landMean > 200 && R.landMean < 1200, `mean depth ${R.seaMean} m, mean land height ${R.landMean} m`);
check(R.shelfDepth[0] < 100 && R.shelfDepth[R.shelfDepth.length - 1] > 4000, "the shelf profile: shallow at the coast, abyssal far out");
check(R.gainLand > 0.4 && R.gainLand < 1 && R.gainSea > 0.4 && R.gainSea < 1, `fBm gains from the spectra: land ${R.gainLand}, sea ${R.gainSea}`);
const n = V.t[2] * V.h[2];
check(V.frac.length === n * 5 && V.ndvi.length === n && V.rgb.length === n * 3 && V.coverRgb.length === V.t[2] * 5 * 3, "the cover table's sizes");
check(V.frac.every((v) => v >= 0 && v <= 1) && V.rgb.every((v) => v >= 0 && v <= 1), "shares and colours in 0..1");
let sumOk = true; for (let i = 0; i < n; i++) { const s = V.frac.slice(i * 5, i * 5 + 5).reduce((a, b) => a + b, 0); if (Math.abs(s - 1) > 0.05) sumOk = false; }
check(sumOk, "each climate's shares sum to 1");
check(V.samples > 20000, V.samples + " TerraMesh patches behind it");
// rainfall (precipitation.py): Earth's land mean, a table on the cover's axes, wet where it's warm and humid
const Rn = C.rain;
check(Rn && Rn.table.length === Rn.t[2] * Rn.h[2] && Rn.table.every((v) => v > 0 && v < 12000), "the rainfall table: " + (Rn ? Rn.table.length : 0) + " climates, in mm a year");
check(Rn.landMeanNoAntarctica > 700 && Rn.landMeanNoAntarctica < 900, `Earth's land rainfall: ${Rn.landMeanNoAntarctica} mm a year (outside Antarctica)`);
const rAt = (t, h) => Rn.table[Math.min(Rn.t[2] - 1, Math.floor((t - Rn.t[0]) / (Rn.t[1] - Rn.t[0]) * Rn.t[2])) * Rn.h[2] + Math.min(Rn.h[2] - 1, Math.floor((h - Rn.h[0]) / (Rn.h[1] - Rn.h[0]) * Rn.h[2]))];
check(rAt(26, 0.85) > 1500 && rAt(26, 0.3) < 300, `warm and humid is wet (${rAt(26, 0.85)} mm), warm and dry is desert (${rAt(26, 0.3)} mm)`);
check(rAt(-15, 0.75) < 400, `cold is dry (${rAt(-15, 0.75)} mm)`);
const zr = (lat) => Rn.zonal[Rn.lat.findIndex((v) => Math.abs(v - lat) < 0.6)];
check(zr(1) > 1500 && zr(21) < 700 && zr(-29) < 700, `the wet equator (${zr(1)} mm), dry subtropics (${zr(21)}, ${zr(-29)} mm)`);
check(Rn.r2log > 0.5, "the table explains Earth's own rainfall (log R² " + Rn.r2log + ")");
const cell = (T, h) => { const ti = Math.min(V.t[2] - 1, Math.floor((T - V.t[0]) / (V.t[1] - V.t[0]) * V.t[2])), hi = Math.min(V.h[2] - 1, Math.floor((h - V.h[0]) / (V.h[1] - V.h[0]) * V.h[2])); return V.frac.slice((ti * V.h[2] + hi) * 5, (ti * V.h[2] + hi) * 5 + 5); };
check(cell(25, 0.85)[0] > 0.5, "warm and wet is forest: " + cell(25, 0.85).map((v) => v.toFixed(2)));
check(cell(27, 0.25)[3] > 0.3, "hot and dry is bare: " + cell(27, 0.25).map((v) => v.toFixed(2)));
check(cell(-15, 0.85)[4] > 0.2, "cold and wet has snow: " + cell(-15, 0.85).map((v) => v.toFixed(2)));
const Mt = E.mountains;
check(Mt && Mt.share > 0.2 && Mt.share < 0.3, "GMBA: mountains are about a quarter of ice-free land: " + (Mt && Mt.share));
check(Mt.hypsoMountain[50] > 2 * Mt.hypsoLowland[50] && Mt.hypsoMountain[100] > 8000, `mountain ground stands above the lowlands: median ${Mt.hypsoMountain[50]} m against ${Mt.hypsoLowland[50]} m, top ${Mt.hypsoMountain[100]} m`);
check(R.hypsoLand[90] > R.hypsoLandNorthAtlantic[90] * 1.4, `the world's land is higher than the North Atlantic window's: 90% below ${R.hypsoLand[90]} m against ${R.hypsoLandNorthAtlantic[90]} m`);
check(Mt.ranges > 5000 && Mt.rangeElongPct[2] > 1.5, Mt.ranges + " ranges, median elongation " + Mt.rangeElongPct[2]);
check(fs.statSync(path.join(__dirname, "../app/data/earth-detail.png")).size > 100000, "the GEBCO detail atlas is there");
// the model's curves
require(path.join(__dirname, "../app/generators/planet-model.js"));
const M = window.PLANET_MODEL;
const cur = (p) => { const c = M.curves(Object.assign(M.defaults(), p)); return (lat) => c.A[(90 + lat) * 4]; };
const earth = cur({}), tilted = cur({tilt: 70}), mars = cur(M.PRESETS["Mars-like"]);
check(earth(0) - earth(80) > 30 && earth(0) - earth(80) < 60, `Earth: equator ${earth(0).toFixed(1)} C, 80 degrees ${earth(80).toFixed(1)} C`);
check(Math.abs(tilted(0) - tilted(80)) < 15, `a 70 degree tilt: equator ${tilted(0).toFixed(1)} C, 80 degrees ${tilted(80).toFixed(1)} C`);
check(M.globalT(M.fromPreset("Mars-like")) < -40, "Mars-like is cold: " + M.globalT(M.fromPreset("Mars-like")).toFixed(1) + " C");
check(M.cellsOf({dayHours: 24}) === 3 && M.cellsOf({dayHours: 6}) > 3 && M.cellsOf({dayHours: 2400}) === 1, "circulation cells from the day length");
console.log(fails ? `${fails} failed` : "all passed");
process.exit(fails ? 1 : 0);

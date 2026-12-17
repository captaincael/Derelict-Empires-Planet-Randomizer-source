"""Joins the distilled data into the Earth priors the Planet generator ships with: app/data/earth-priors.js
(window.EARTH_PRIORS).

  climate:  zonal land temperature, seasonal range, humidity (coastal and interior), wind; the lapse rate fitted from
            the TerraMesh patches' DEM against WorldClim
  relief:   the world's land hypsometry (mountains.py), GEBCO's sea hypsometry, spectral gains, the shelf profile, the exemplar atlas's scale
  mountains: GMBA: the share of land in mountains, mountain and lowland hypsometry, the ranges' sizes and relief
  cover:    a 16 x 16 table over (mean annual temperature, relative humidity): the share of each land cover
            (trees, wetland, grassland, bare, snow), NDVI, and the mean colour of the land (Sentinel-2, linear
            reflectance -> sRGB); and each cover's colour by temperature. Empty cells are filled from their
            neighbours so every climate a planet can have has an answer.
"""
import os, json, numpy as np
from common import OUT, APP_DATA, log, r

T0, T1, NT = -24.0, 32.0, 16     # mean annual temperature, C
H0, H1, NH = 0.2, 1.0, 16        # relative humidity
# TerraMesh classes -> the generator's covers
COVERS = ['trees', 'wetland', 'grass', 'bare', 'snow']
MAP = {2: 0, 3: 1, 4: 2, 9: 2, 5: 3, 6: 3, 7: 4}   # crops and rangeland -> grass; built and bare -> bare

def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)

def fill(a, valid, iters=400):
    """Fill cells that aren't valid from their neighbours (diffusion), along the first two axes."""
    a = a.copy(); v = valid.astype(np.float64)
    a[~valid] = 0
    for _ in range(iters):
        s = np.zeros_like(a); n = np.zeros(v.shape)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ss = np.roll(np.roll(a * v.reshape(v.shape + (1,) * (a.ndim - 2)), dy, 0), dx, 1)
            nn = np.roll(np.roll(v, dy, 0), dx, 1)
            # no wrap: the rolled-in edge (hottest next to coldest, wettest next to driest) gives nothing
            if dy == 1: ss[0] = 0; nn[0] = 0
            if dy == -1: ss[-1] = 0; nn[-1] = 0
            if dx == 1: ss[:, 0] = 0; nn[:, 0] = 0
            if dx == -1: ss[:, -1] = 0; nn[:, -1] = 0
            s += ss; n += nn
        new = s / np.maximum(n, 1e-9).reshape(n.shape + (1,) * (a.ndim - 2))
        upd = (~valid) & (n > 0)
        a[upd] = new[upd]
        v = np.where(upd, 1.0, v)
        if v.min() > 0: break
    return a

def main():
    C = np.load(os.path.join(OUT, 'climate_annual.npz'))
    S = np.load(os.path.join(OUT, 'terramesh_samples.npz'))
    cs = json.load(open(os.path.join(OUT, 'climate_stats.json')))
    # the spread of land humidity within each 5 degree band of |latitude| (both hemispheres): 21 quantiles. Earth's land
    # runs from desert to rainforest at one latitude (the Sahara and India's monsoon coasts); the generator gives its
    # planets this spread around their own median
    la_ = 90 - (np.arange(C['rh'].shape[0]) + 0.5) / 12
    rhQ = []
    for b in range(0, 90, 5):
        rows = (np.abs(la_) >= b) & (np.abs(la_) < b + 5)
        v = C['rh'][rows]; v = v[np.isfinite(v)]
        rhQ.append(r(np.quantile(v, np.linspace(0, 1, 21)), 3) if v.size > 500 else None)
    gs = json.load(open(os.path.join(OUT, 'gebco_stats.json')))
    ms = json.load(open(os.path.join(OUT, 'mountain_stats.json')))   # mountains.py: GMBA, the world's land hypsometry
    lat, lon = S['lat'], S['lon']
    ok = np.isfinite(lat) & np.isfinite(lon)
    row = np.clip(((90 - lat) * 12).astype(int), 0, 2159); col = np.clip(((lon + 180) * 12).astype(int), 0, 4319)
    row[~ok] = 0; col[~ok] = 0
    tm = np.where(ok, C['tmean'][row, col], np.nan); rh = np.where(ok, np.clip(C['rh'][row, col], 0, 1), np.nan)
    tr = np.where(ok, C['trange'][row, col], np.nan)
    good = ok & np.isfinite(tm) & np.isfinite(rh)
    log('patches', len(lat), 'with climate', int(good.sum()))

    # ---- lapse rate: temperature against the patch's height, after the latitude's mean ----
    latc = np.array(cs['latBins'][:-1]) + 1
    zon = np.interp(lat, latc, np.nan_to_num(np.array(cs['tmean'], dtype=float), nan=np.nanmean([v for v in cs['tmean'] if v is not None])))
    dem = S['dem']
    m = good & np.isfinite(dem) & (dem > -50)
    A = np.vstack([dem[m] / 1000, np.ones(m.sum())]).T
    lapse = float(np.linalg.lstsq(A, tm[m] - zon[m], rcond=None)[0][0])
    log('lapse rate C/km', lapse)

    # ---- the cover table ----
    ti = np.clip(((tm - T0) / (T1 - T0) * NT).astype(int), 0, NT - 1); hi = np.clip(((rh - H0) / (H1 - H0) * NH).astype(int), 0, NH - 1)
    frac = np.nan_to_num(S['frac'])
    cov = np.zeros((len(lat), 5))
    for c, k in MAP.items(): cov[:, k] += frac[:, c]
    land = cov.sum(1)
    use = good & (land > 0.5)          # mostly land, not mostly water or cloud
    cov = cov / np.maximum(land, 1e-6)[:, None]
    F = np.zeros((NT, NH, 5)); N = np.zeros((NT, NH)); ND = np.zeros((NT, NH)); NDn = np.zeros((NT, NH))
    RGB = np.zeros((NT, NH, 3)); RGBn = np.zeros((NT, NH))
    ndvi, rgbl = S['ndvi'], S['rgbLand']
    for i in np.where(use)[0]:
        a, b = ti[i], hi[i]
        F[a, b] += cov[i]; N[a, b] += 1
        if np.isfinite(ndvi[i]): ND[a, b] += ndvi[i]; NDn[a, b] += 1
        if np.all(np.isfinite(rgbl[i])): RGB[a, b] += rgbl[i]; RGBn[a, b] += 1
    valid = N >= 8
    F = F / np.maximum(N, 1)[..., None]; ND = ND / np.maximum(NDn, 1); RGB = RGB / np.maximum(RGBn, 1)[..., None]
    log('cover cells with data', int(valid.sum()), 'of', NT * NH)
    F = fill(F, valid); ND = fill(ND[..., None], NDn >= 8)[..., 0]; RGB = fill(RGB, RGBn >= 8)
    # each cover's colour by temperature (all humidities), weighted by its pixel count
    rgbC, rgbN = S['rgbC'], np.nan_to_num(S['rgbN'])
    CC = np.zeros((NT, 5, 3)); CN = np.zeros((NT, 5))
    for i in np.where(good)[0]:
        for c, k in MAP.items():
            if rgbN[i, c] > 0 and np.all(np.isfinite(rgbC[i, c])):
                CC[ti[i], k] += rgbC[i, c] * rgbN[i, c]; CN[ti[i], k] += rgbN[i, c]
    CC = CC / np.maximum(CN, 1)[..., None]
    for k in range(5):   # fill along temperature
        v = CN[:, k] > 1e5
        if v.any():
            idx = np.arange(NT)
            for ch in range(3): CC[:, k, ch] = np.interp(idx, idx[v], CC[v, k, ch])
    # and by temperature and humidity: wet savanna is green, dry steppe tan. Each cell leans on its temperature's
    # colour (CC) where it has few pixels (K0 of them count as much as the cell's own)
    K0 = 2e5
    CH2 = np.zeros((NT, NH, 5, 3)); CN2 = np.zeros((NT, NH, 5))
    for i in np.where(good)[0]:
        for c, k in MAP.items():
            if rgbN[i, c] > 0 and np.all(np.isfinite(rgbC[i, c])):
                CH2[ti[i], hi[i], k] += rgbC[i, c] * rgbN[i, c]; CN2[ti[i], hi[i], k] += rgbN[i, c]
    CH2 = (CH2 + CC[:, None] * K0) / (CN2 + K0)[..., None]
    # bare share by slope: steep land is rock
    sl = S['slope']; sb = [0, 2, 5, 10, 15, 20, 30, 90]; bare_by_slope = []
    for j in range(len(sb) - 1):
        mm = use & (sl >= sb[j]) & (sl < sb[j + 1])
        bare_by_slope.append(float(cov[mm, 3].mean()) if mm.sum() > 30 else None)

    lc = np.array(cs['latBins'][:-1]) + 1
    P = {
        'version': 1,
        'sources': ['WorldClim 2.1 (5\', 1970-2000)', 'GEBCO 2026 grid (North Atlantic window)', 'TerraMesh val (MajorTom: Sentinel-2 L2A, Esri LULC, NDVI, COP-DEM)'],
        'climate': {
            'lat': lc.tolist(), 'tmean': cs['tmean'], 'tmeanCoastal': cs['tmeanCoastal'], 'tmeanInterior': cs['tmeanInterior'],
            'trange': cs['trange'], 'trangeCoastal': cs['trangeCoastal'], 'trangeInterior': cs['trangeInterior'],
            'rh': cs['rh'], 'rhCoastal': cs['rhCoastal'], 'rhInterior': cs['rhInterior'], 'wind': cs['wind'], 'srad': cs['srad'],
            'distBins': cs['distBins'], 'belts': cs['belts'], 'rhByDist': cs['rhByDist'], 'trangeByDist': cs['trangeByDist'],
            'landTmeanGlobal': cs['landTmeanGlobal'], 'lapse': r(lapse, 3), 'rhQ': rhQ, 'rhQBins': 5,
        },
        'relief': dict({k: gs[k] for k in ['landFraction', 'hypsoSea', 'seaMean', 'shelfDistKm', 'shelfDepth', 'betaLand', 'betaSea',
                                            'gainLand', 'gainSea', 'slopePct', 'exemplarKmPerPx', 'exemplarAmpM']},
                       # land: the world's (GEBCO's lowlands + GMBA's ranges), not the North Atlantic window's
                       hypsoLand=ms['hypsoLand'], landMean=ms['landMean'], hypsoLandNorthAtlantic=gs['hypsoLand']),
        'mountains': {k: ms[k] for k in ['share', 'shareLat', 'shareLatBins', 'hypsoMountain', 'hypsoLowland', 'inRange',
                                         'rangeAreaPct', 'rangeElongPct', 'reliefPct', 'peakPct', 'ranges']},
        'cover': {
            'covers': COVERS, 't': [T0, T1, NT], 'h': [H0, H1, NH], 'samples': int(use.sum()),
            'frac': r(F.reshape(-1), 3),            # [t][h][cover]
            'ndvi': r(ND.reshape(-1), 3),            # [t][h]
            'rgb': r(srgb(RGB).reshape(-1), 3),       # [t][h][rgb], sRGB
            'coverRgb': r(srgb(CC).reshape(-1), 3),   # [t][cover][rgb], sRGB
            'coverRgbTH': r(srgb(CH2).reshape(-1), 3),   # [t][h][cover][rgb], sRGB
            'valid': valid.astype(int).reshape(-1).tolist(),
            'bareBySlope': {'bins': sb, 'bare': r(bare_by_slope, 3)},
        },
    }
    os.makedirs(APP_DATA, exist_ok=True)
    with open(os.path.join(APP_DATA, 'earth-priors.js'), 'w', encoding='utf-8') as f:
        f.write('// Generated by scripts/planetdata/build_priors.py from WorldClim, GEBCO and TerraMesh: Earth statistics for the Planet generator.\n')
        f.write('window.EARTH_PRIORS = ' + json.dumps(P, separators=(',', ':')) + ';\n')
    log('wrote earth-priors.js', os.path.getsize(os.path.join(APP_DATA, 'earth-priors.js')), 'bytes')
    # a picture of the table, for checking
    from PIL import Image
    img = (np.clip(srgb(RGB), 0, 1) * 255).astype(np.uint8)[::-1]   # hot at the top
    Image.fromarray(np.kron(img, np.ones((16, 16, 1), np.uint8)), 'RGB').save(os.path.join(OUT, 'cover_rgb.png'))

if __name__ == '__main__':
    main()

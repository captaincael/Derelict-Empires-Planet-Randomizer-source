"""WorldClim 2.1 precipitation (5 arc-minute, monthly) -> Earth's land rainfall by climate, for the Planet generator.

The generator models each place's mean annual temperature and relative humidity (worldclim.py, build_priors.py), not
its rainfall. This joins WorldClim's annual precipitation with the same temperature and humidity grids
(out/climate_annual.npz) and keeps:
  - table:   the area-weighted median annual rainfall (mm) of land in each cell of the cover table's 16 x 16 axes
             (mean annual temperature -24..32 C x relative humidity 0.2..1.0); cells with no land are filled from
             their neighbours
  - zonal:   land rainfall by 2 degree latitude bins (mean), and the land's mean, Antarctica in and out
  - check:   how well the table predicts Earth's own rainfall (log-space R^2, and the zonal means it gives)
Writes out/precip_stats.json and merges it into app/data/earth-priors.js as climate.rain (build_priors.py carries it
through a full rebuild).

Run after worldclim.py. Needs Climate/wc2.1_5m_prec/ in PLANET_DATA (geodata.ucdavis.edu, WorldClim 2.1 base).
"""
import os, json, numpy as np
from PIL import Image
from common import DATA, OUT, APP_DATA, log, save_json, r

W, H = 4320, 2160
T0, T1, NT = -24.0, 32.0, 16
H0, H1, NH = 0.2, 1.0, 16

def wmedian(v, w):
    o = np.argsort(v); v, w = v[o], w[o]; c = np.cumsum(w)
    return float(v[np.searchsorted(c, c[-1] / 2)])

def main():
    P = np.zeros((H, W), np.float64)
    for m in range(1, 13):
        a = np.asarray(Image.open(os.path.join(DATA, 'Climate', 'wc2.1_5m_prec', f'wc2.1_5m_prec_{m:02d}.tif')), dtype=np.float32)
        assert a.shape == (H, W)
        P += np.where(a < -1000, np.nan, a)   # no data: -32768 (int16), not -3.4e38 as in tmax etc.
        log('month', m)
    C = np.load(os.path.join(OUT, 'climate_annual.npz'))
    tm, rh = C['tmean'].astype(np.float64), C['rh'].astype(np.float64)
    land = np.isfinite(P) & np.isfinite(tm) & np.isfinite(rh)
    log('land cells', int(land.sum()), 'precip-only', int((np.isfinite(P) & ~np.isfinite(tm)).sum()))
    lat = 90 - (np.arange(H) + 0.5) / 12
    wgt = np.cos(np.radians(lat))[:, None].repeat(W, 1)
    p, t, h, w, la = P[land], tm[land], rh[land], wgt[land], lat[:, None].repeat(W, 1)[land]

    # the table: median rainfall in each (temperature, humidity) cell
    ti = np.clip(((t - T0) / (T1 - T0) * NT).astype(int), 0, NT - 1); hi = np.clip(((h - H0) / (H1 - H0) * NH).astype(int), 0, NH - 1)
    tab = np.zeros((NT, NH)); n = np.zeros((NT, NH))
    cell = ti * NH + hi
    for k in range(NT * NH):
        sel = cell == k
        n.flat[k] = w[sel].sum()
        if sel.sum() >= 30: tab.flat[k] = wmedian(p[sel], w[sel])
    valid = n > 0
    valid &= tab > 0
    log('table cells with data', int(valid.sum()), 'of', NT * NH)
    from build_priors import fill
    tab = fill(tab[:, :, None], valid)[:, :, 0]

    # how well the table predicts Earth's own rainfall: bilinear in the table, as the generator reads it
    def predict(t, h):
        x = np.clip((h - H0) / (H1 - H0) * NH - 0.5, 0, NH - 1); y = np.clip((t - T0) / (T1 - T0) * NT - 0.5, 0, NT - 1)
        x0, y0 = np.minimum(x.astype(int), NH - 2), np.minimum(y.astype(int), NT - 2); fx, fy = x - x0, y - y0
        return (tab[y0, x0] * (1 - fx) + tab[y0, x0 + 1] * fx) * (1 - fy) + (tab[y0 + 1, x0] * (1 - fx) + tab[y0 + 1, x0 + 1] * fx) * fy
    pr = predict(t, h)
    lp, lq = np.log10(np.maximum(p, 1)), np.log10(np.maximum(pr, 1))
    r2 = 1 - np.sum(w * (lp - lq) ** 2) / np.sum(w * (lp - np.average(lp, weights=w)) ** 2)
    bins = np.arange(-90, 91, 2)
    def zonal(v):
        out = []
        for i in range(len(bins) - 1):
            s = (la >= bins[i]) & (la < bins[i + 1])
            out.append(float(np.average(v[s], weights=w[s])) if s.sum() > 20 else None)
        return out
    noant = la > -60
    st = {
        't': [T0, T1, NT], 'h': [H0, H1, NH],
        'table': r(tab.flatten().tolist(), 0),            # mm a year, index t * NH + h
        'lat': (bins[:-1] + 1).tolist(), 'zonal': r(zonal(p), 0), 'zonalFromTable': r(zonal(pr), 0),
        'landMean': r(float(np.average(p, weights=w)), 0), 'landMeanNoAntarctica': r(float(np.average(p[noant], weights=w[noant])), 0),
        'r2log': r(float(r2), 3),
        # the spread of rainfall over the land (area-weighted quantiles, Antarctica out): 0, 5, .., 100 %
        'quantiles': r([float(np.interp(q, np.cumsum(w[noant][np.argsort(p[noant])]) / w[noant].sum(), np.sort(p[noant]))) for q in np.linspace(0, 1, 21)], 0),
    }
    log('land mean', st['landMean'], 'mm (no Antarctica', st['landMeanNoAntarctica'], '); table R2 (log)', st['r2log'])
    save_json(os.path.join(OUT, 'precip_stats.json'), st)
    merge(st)

def merge(st):
    """climate.rain in app/data/earth-priors.js, the rest kept as it is"""
    path = os.path.join(APP_DATA, 'earth-priors.js')
    txt = open(path, encoding='utf-8').read()
    head, body = txt.split('window.EARTH_PRIORS = ', 1)
    pri = json.loads(body.strip().rstrip(';'))
    pri['climate']['rain'] = st
    if 'WorldClim 2.1 precipitation (5\', 1970-2000)' not in pri['sources']:
        pri['sources'].append('WorldClim 2.1 precipitation (5\', 1970-2000)')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(head + 'window.EARTH_PRIORS = ' + json.dumps(pri, separators=(',', ':')) + ';\n')
    log('merged climate.rain into', path)

if __name__ == '__main__':
    main()

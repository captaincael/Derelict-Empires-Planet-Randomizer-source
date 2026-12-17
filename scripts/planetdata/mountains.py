"""GMBA Mountain Inventory v2.0 (6,717 ranges, each with its area and its lowest and highest elevation) -> Earth's
mountains, and a global land hypsometry that has them.

The GEBCO download covers only the North Atlantic, whose land is mostly lowland: no Himalaya, Tibet, Andes or
Rockies. GMBA covers the whole world. Joined on WorldClim's 5' land grid:
  - where mountains are: the share of ice-free land in mountain ranges, overall and by latitude
  - the ranges: sizes, elongation (perimeter against area), relief (high - low), peak heights
  - inside a range, how the land is spread between its low and its high point: measured on GEBCO's own ranges
    (the North Atlantic's mountains in GMBA's outlines), as u = (z - low) / (high - low)
  - the global land hypsometry: GEBCO's lowlands (outside GMBA's ranges) for the land that isn't mountains, and for
    every range in the world its area spread from its low to its high point by that shape
-> out/mountain_stats.json (build_priors.py puts it in the priors and uses its hypsometry for land)

  python mountains.py     (after worldclim.py; reads GEBCO directly)
"""
import os, numpy as np
import shapefile
from PIL import Image, ImageDraw
from scipy.io import netcdf_file
from common import DATA, OUT, log, save_json, r

GMBA = os.path.join(DATA, 'mountain', 'GMBA_Inventory_v2.0_standard_basic (1)', 'GMBA_Inventory_v2.0_standard_basic.shp')
G = os.path.join(DATA, 'GEBCO', 'elevation')
W, H = 4320, 2160          # WorldClim's 5' grid: row 0 at 90N, column 0 at 180W

def rasterize(sf):
    """Every range's polygon onto the 5' grid: an id per cell (0 = none; ranges are leaves, they don't overlap)."""
    img = Image.new('I', (W, H), 0)
    dr = ImageDraw.Draw(img)
    recs = []
    for i, sr in enumerate(sf.iterShapeRecords()):
        rec, shp = sr.record.as_dict(), sr.shape
        recs.append(rec)
        pts = np.asarray(shp.points, dtype=np.float64)
        if len(pts) == 0: continue
        parts = list(shp.parts) + [len(pts)]
        for a, b in zip(parts[:-1], parts[1:]):
            ring = pts[a:b]
            if len(ring) < 3: continue
            # shapefile rings: outer rings clockwise, holes counter-clockwise (signed area < 0 is clockwise)
            x, y = ring[:, 0], ring[:, 1]
            area2 = np.sum(x[:-1] * y[1:] - x[1:] * y[:-1])
            px = (x + 180) * 12; py = (90 - y) * 12
            dr.polygon(list(zip(px.tolist(), py.tolist())), fill=(i + 1) if area2 < 0 else 0)
    return np.asarray(img, dtype=np.int32), recs

def main():
    sf = shapefile.Reader(GMBA, encoding='utf-8')
    ids, recs = rasterize(sf)
    n = len(recs)
    low = np.array([float(r_['Elev_Low'] or 0) for r_ in recs]); high = np.array([float(r_['Elev_High'] or 0) for r_ in recs])
    area = np.array([float(r_['Area'] or 0) for r_ in recs]); per = np.array([float(r_['Perimeter'] or 0) for r_ in recs])
    log('ranges', n, 'rasterised cells', int((ids > 0).sum()))

    lat = 90 - (np.arange(H) + 0.5) / 12
    cw = np.cos(np.radians(lat))[:, None].repeat(W, 1)
    C = np.load(os.path.join(OUT, 'climate_annual.npz'))
    land = np.isfinite(C['tmean'])
    icefree = land & ~(C['twarm'] < 0) & (lat[:, None].repeat(W, 1) > -60)   # ice sheets: no month above freezing
    mtn = icefree & (ids > 0)
    share = float((cw * mtn).sum() / (cw * icefree).sum())
    log('mountain share of ice-free land', round(share, 4))
    bins = np.arange(-60, 91, 10); byLat = []
    for a, b in zip(bins[:-1], bins[1:]):
        rows = (lat >= a) & (lat < b)
        L = (cw[rows] * icefree[rows]).sum()
        byLat.append(float((cw[rows] * mtn[rows]).sum() / L) if L > 0 else None)

    # ---- GEBCO's ranges: the land's spread between each range's low and high point ----
    f = netcdf_file(os.path.join(G, 'gebco_2026_n90.0_s-20.0_w-75.0_e0.0.nc'), 'r', mmap=True)
    glat = f.variables['lat'].data.copy(); glon = f.variables['lon'].data.copy(); Z = f.variables['elevation'].data
    fb = netcdf_file(os.path.join(G, 'gebco_2026_sub_ice_n90.0_s-20.0_w-75.0_e0.0.nc'), 'r', mmap=True); ZB = fb.variables['elevation'].data
    s = 20                                                   # 15" -> 5'
    z = np.asarray(Z[::s, ::s], dtype=np.float32); zb = np.asarray(ZB[::s, ::s], dtype=np.float32)
    gla, glo = glat[::s], glon[::s]
    rr = np.clip(((90 - gla) * 12).astype(int), 0, H - 1); cc = np.clip(((glo + 180) * 12).astype(int), 0, W - 1)
    gid = ids[rr[:, None], cc[None, :]]
    gw = np.cos(np.radians(gla))[:, None].repeat(len(glo), 1)
    gland = (z > 0) & ((z - zb) <= 50)
    inr = gland & (gid > 0)
    k = gid[inr] - 1
    span = np.maximum(high[k] - low[k], 1)
    u = np.clip((z[inr] - low[k]) / span, 0, 1)
    ok = (high[k] - low[k]) > 300                            # ranges with real relief
    qs = np.linspace(0, 1, 101)
    def wq(v, w, q):
        o = np.argsort(v); v, w = v[o], w[o]; c = np.cumsum(w); c /= c[-1]
        return np.interp(q, c, v)
    uq = wq(u[ok], gw[inr][ok], qs)
    log('in-range shape u at 10/50/90%:', r(uq[[10, 50, 90]].tolist(), 3), 'from', int(ok.sum()), 'GEBCO cells')
    lowland = gland & (gid == 0)
    hypLow = wq(z[lowland], gw[lowland], qs)
    hypAllNA = wq(z[gland], gw[gland], qs)
    naShare = float(gw[inr].sum() / gw[gland].sum())
    log('North Atlantic: mountain share', round(naShare, 3), 'lowland median', round(float(hypLow[50])), 'm')

    # ---- the world's mountain land: each range's ice-free area on the grid, spread low -> high by uq ----
    cellA = (cw * mtn)
    wr = np.bincount(ids[mtn], weights=cellA[mtn], minlength=n + 1)[1:]     # each range's weight
    sel = (wr > 0) & (high > low)
    vals, wts = [], []
    for j in np.nonzero(sel)[0]:
        vals.append(low[j] + uq * (high[j] - low[j])); wts.append(np.full(101, wr[j] / 101))
    mv, mw = np.concatenate(vals), np.concatenate(wts)
    hypMtn = wq(mv, mw, qs)
    # the world's land: lowland (GEBCO's, outside ranges) with weight 1 - share, mountains with weight share
    lv = hypLow; lw = np.full(101, (1 - share) / 101)
    hypLand = wq(np.concatenate([lv, mv]), np.concatenate([lw, mw / mw.sum() * share]), qs)
    mean = float((1 - share) * hypLow.mean() + share * np.average(mv, weights=mw))
    log('global land hypsometry p50/p90/p95/p99:', r(hypLand[[50, 90, 95, 99]].tolist(), 0), 'mean', round(mean), '(North Atlantic alone:', r(hypAllNA[[50, 90, 95, 99]].tolist(), 0), ')')

    # ---- the ranges themselves ----
    big = sel & (area > 500)
    elong = per[big] / (2 * np.sqrt(np.pi * area[big]))     # 1 = a disc; long belts are higher
    st = {
        'source': 'GMBA Mountain Inventory v2.0 standard basic; GEBCO 2026 North Atlantic for the in-range shape and the lowlands',
        'share': r(share, 4), 'shareLat': [r(v, 3) if v is not None else None for v in byLat], 'shareLatBins': bins.tolist(),
        'shareNorthAtlantic': r(naShare, 4),
        'hypsoLand': r(hypLand, 1), 'hypsoMountain': r(hypMtn, 1), 'hypsoLowland': r(hypLow, 1), 'landMean': r(mean, 1),
        'inRange': r(uq, 4),
        'rangeAreaPct': r(np.percentile(area[big], [10, 25, 50, 75, 90, 99]), 0),
        'rangeElongPct': r(np.percentile(elong, [10, 25, 50, 75, 90]), 2),
        'reliefPct': r(np.percentile((high - low)[sel], [10, 25, 50, 75, 90, 99]), 0),
        'peakPct': r(np.percentile(high[sel], [10, 25, 50, 75, 90, 99, 100]), 0),
        'ranges': int(sel.sum()),
    }
    save_json(os.path.join(OUT, 'mountain_stats.json'), st)
    log('saved mountain_stats.json; ranges', st['ranges'], 'relief', st['reliefPct'], 'peaks', st['peakPct'])

if __name__ == '__main__':
    main()

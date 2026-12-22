"""WorldClim 2.1 (5 arc-minute, global, monthly) -> annual climate grids and zonal statistics.

The grids are kept for the TerraMesh join (out/climate_annual.npz). The statistics feed the generator's climate model
(out/climate_stats.json):
  - mean annual temperature of land by latitude, and by distance inland
  - seasonal range (warmest - coldest month) by latitude and distance inland
  - relative humidity (vapour pressure / saturation) by latitude and distance inland (rainfall: precipitation.py,
    from the separate prec download; humidity is the moisture the generator models)
  - solar radiation and wind by latitude
"""
import os, numpy as np
from PIL import Image
from scipy import ndimage
from common import DATA, OUT, log, esat_kpa, save_json, r

CLIM = os.path.join(DATA, 'Climate')
W, H = 4320, 2160
NODATA = -1e30

def month(var, m):
    p = os.path.join(CLIM, f'wc2.1_5m_{var}', f'wc2.1_5m_{var}_{m:02d}.tif')
    a = np.asarray(Image.open(p), dtype=np.float32)
    assert a.shape == (H, W), (p, a.shape)
    return np.where(a < NODATA, np.nan, a)

def coast_distance_km(land):
    """Distance (km) from each cell to the nearest cell of the other kind (land -> sea for land cells, and the
    reverse for sea cells). Band by band, with the band's own east-west spacing; longitude wraps."""
    pad = W // 8
    out = np.zeros((H, W), np.float32)
    dy = 6371.0 * np.pi / H
    for b0 in range(0, H, 60):   # 5 degree bands
        b1 = min(H, b0 + 60)
        lat = 90 - (b0 + b1) / 2 / 12
        dx = max(dy * np.cos(np.radians(lat)), 0.5)
        r0, r1 = max(0, b0 - 600), min(H, b1 + 600)   # +-50 degrees of rows around the band
        sub = land[r0:r1]
        sub = np.concatenate([sub[:, -pad:], sub, sub[:, :pad]], axis=1)
        d_land = ndimage.distance_transform_edt(sub, sampling=(dy, dx))    # land cells: to the nearest sea
        d_sea = ndimage.distance_transform_edt(~sub, sampling=(dy, dx))    # sea cells: to the nearest land
        d = np.where(sub, d_land, -d_sea)[:, pad:pad + W]
        out[b0:b1] = d[b0 - r0:b1 - r0]
    return out   # + inland, - out to sea

def main():
    lat = 90 - (np.arange(H) + 0.5) / 12
    tmean = np.zeros((H, W), np.float64); tlo = np.full((H, W), np.inf); thi = np.full((H, W), -np.inf)
    rh = np.zeros((H, W), np.float64); srad = np.zeros((H, W), np.float64); wind = np.zeros((H, W), np.float64)
    twarm = np.full((H, W), -np.inf); tcold = np.full((H, W), np.inf)
    for m in range(1, 13):
        tx, tn = month('tmax', m), month('tmin', m)
        ta = (tx + tn) / 2
        tmean += ta; tlo = np.fmin(tlo, ta); thi = np.fmax(thi, ta)
        twarm = np.fmax(twarm, tx); tcold = np.fmin(tcold, tn)
        v = month('vapr', m)
        rh += np.clip(v / esat_kpa(ta), 0, 1.2)
        srad += month('srad', m); wind += month('wind', m)
        log('month', m)
    tmean /= 12; rh /= 12; srad /= 12; wind /= 12
    trange = thi - tlo
    land = np.isfinite(tmean)
    log('land cells', int(land.sum()))
    dist = coast_distance_km(land)
    np.savez_compressed(os.path.join(OUT, 'climate_annual.npz'), tmean=tmean.astype(np.float32), trange=trange.astype(np.float32),
                        twarm=twarm.astype(np.float32), tcold=tcold.astype(np.float32), rh=rh.astype(np.float32),
                        srad=srad.astype(np.float32), wind=wind.astype(np.float32), dist=dist)
    log('saved climate_annual.npz')

    # ---- zonal statistics (land, area-weighted by cell = cos(lat) is the same along a row: plain means) ----
    bins = np.arange(-90, 91, 2)
    def zonal(a, mask=None):
        m = land if mask is None else (land & mask)
        res = []
        for i in range(len(bins) - 1):
            rows = (lat >= bins[i]) & (lat < bins[i + 1])
            v = a[rows][m[rows]]
            res.append(float(np.nanmean(v)) if v.size > 20 else None)
        return res
    coastal, interior = dist < 300, dist > 800
    # by distance inland (km), in latitude belts
    dbins = [0, 50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000]
    belts = [(-90, -60), (-60, -40), (-40, -20), (-20, 0), (0, 20), (20, 40), (40, 60), (60, 90)]
    def by_dist(a):
        out = []
        for (l0, l1) in belts:
            rows = (lat >= l0) & (lat < l1)
            aa, dd, mm = a[rows], dist[rows], land[rows]
            row = []
            for j in range(len(dbins) - 1):
                sel = mm & (dd >= dbins[j]) & (dd < dbins[j + 1])
                row.append(float(np.nanmean(aa[sel])) if sel.sum() > 50 else None)
            out.append(row)
        return out
    # the lapse rate needs elevation: terramesh.py fits it from the patches' DEM
    st = {
        'latBins': bins.tolist(),
        'tmean': r(zonal(tmean), 2), 'tmeanCoastal': r(zonal(tmean, coastal), 2), 'tmeanInterior': r(zonal(tmean, interior), 2),
        'trange': r(zonal(trange), 2), 'trangeCoastal': r(zonal(trange, coastal), 2), 'trangeInterior': r(zonal(trange, interior), 2),
        'rh': r(zonal(rh), 3), 'rhCoastal': r(zonal(rh, coastal), 3), 'rhInterior': r(zonal(rh, interior), 3),
        'srad': r(zonal(srad), 0), 'wind': r(zonal(wind), 2),
        'distBins': dbins, 'belts': belts, 'rhByDist': r(by_dist(rh), 3), 'trangeByDist': r(by_dist(trange), 2), 'tmeanByDist': r(by_dist(tmean), 2),
        'landTmeanGlobal': r(float(np.nansum(tmean[land] * np.cos(np.radians(lat))[:, None].repeat(W, 1)[land]) / np.sum(np.cos(np.radians(lat))[:, None].repeat(W, 1)[land])), 2),
    }
    save_json(os.path.join(OUT, 'climate_stats.json'), st)
    log('saved climate_stats.json')

if __name__ == '__main__':
    main()

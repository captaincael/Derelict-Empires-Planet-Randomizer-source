"""GEBCO 2026 (15 arc-second; the download covers 20S-90N, 75W-0, the North Atlantic) -> relief statistics and
detail exemplars.

out/gebco_stats.json:
  - hypsometry: elevation of land (ice sheets left out) and depth of the sea at each area percentile
  - the relief's power spectrum slope (beta) on land and on the seabed -> the fBm gain per octave the generator uses
  - the seabed's profile away from the coast (median depth by distance): the shelf, the break, the slope, the plain
  - land slope percentiles
app/data/earth-detail.png: 16 mountain patches (4 x 4 atlas, 256 px each, about 0.9 km/px), high-passed, 0.5 = level.
"""
import os, numpy as np
from scipy.io import netcdf_file
from scipy import ndimage
from PIL import Image
from common import DATA, OUT, APP_DATA, log, save_json, r

G = os.path.join(DATA, 'GEBCO', 'elevation')

def open_grid(name):
    f = netcdf_file(os.path.join(G, name), 'r', mmap=True)
    return f, f.variables['lat'].data.copy(), f.variables['lon'].data.copy(), f.variables['elevation'].data

def main():
    f, lat, lon, Z = open_grid('gebco_2026_n90.0_s-20.0_w-75.0_e0.0.nc')
    f2, _, _, ZB = open_grid('gebco_2026_sub_ice_n90.0_s-20.0_w-75.0_e0.0.nc')
    H, W = Z.shape
    log('grid', H, W, 'lat', lat[0], lat[-1])
    # ---- a 1/4 subsample (1 arc-minute) for the area statistics ----
    s = 4
    z = np.asarray(Z[::s, ::s], dtype=np.float32); zb = np.asarray(ZB[::s, ::s], dtype=np.float32)
    la = lat[::s]
    wrow = np.cos(np.radians(la)).astype(np.float64)
    wgt = np.repeat(wrow[:, None], z.shape[1], axis=1)
    ice = (z - zb) > 50
    land = (z > 0) & ~ice
    sea = z < 0
    def wq(v, w, qs):
        o = np.argsort(v); v, w = v[o], w[o]; c = np.cumsum(w); c /= c[-1]
        return np.interp(qs, c, v)
    qs = np.linspace(0, 1, 101)
    hyp_land = wq(z[land], wgt[land], qs)      # m, low -> high
    hyp_sea = wq(-z[sea], wgt[sea], qs)        # depth m, shallow -> deep
    land_frac = float(wgt[z > 0].sum() / wgt.sum())
    log('hypsometry done; land fraction of the window', land_frac)

    # ---- the seabed away from the coast: median depth by distance (km), on a 1/16 grid ----
    s2 = 16
    zc = np.asarray(Z[::s2, ::s2], dtype=np.float32)
    dy = 6371.0 * np.radians(15 / 3600 * s2)
    mid = np.radians(np.mean(lat))
    dist = ndimage.distance_transform_edt(zc < 0, sampling=(dy, dy * np.cos(mid)))
    dbins = np.array([0, 10, 20, 40, 60, 80, 100, 150, 200, 250, 300, 400, 500, 700, 1000])
    prof = []
    for i in range(len(dbins) - 1):
        m = (zc < 0) & (dist >= dbins[i]) & (dist < dbins[i + 1])
        prof.append(float(np.median(-zc[m])) if m.sum() > 50 else None)
    log('shelf profile', prof)

    # ---- spectra and slopes on 512 x 512 windows (15", below 65 degrees) ----
    rng = np.random.default_rng(7)
    N = 512
    betas = {'land': [], 'sea': []}
    slopes = []
    exemplars = []
    for t in range(500):
        y = rng.integers(0, H - N); x = rng.integers(0, W - N)
        la0 = lat[y + N // 2]
        if abs(la0) > 65: continue
        win = np.asarray(Z[y:y + N, x:x + N], dtype=np.float32)
        winb = np.asarray(ZB[y:y + N, x:x + N], dtype=np.float32)
        if ((win - winb) > 50).mean() > 0.01: continue   # ice sheets
        fl = (win > 0).mean()
        kind = 'land' if fl > 0.97 else 'sea' if fl < 0.001 and win.max() < -200 else None
        if not kind: continue
        dx = 6371000.0 * np.radians(15 / 3600) * np.cos(np.radians(la0)); dyy = 6371000.0 * np.radians(15 / 3600)
        # spectrum: detrended, windowed, radially averaged; slope over 2-60 km wavelengths
        a = win - ndimage.uniform_filter(win, 3)[::1, ::1].mean()
        yy, xx = np.mgrid[0:N, 0:N]
        A = np.polyfit(xx.ravel(), (win - win.mean()).ravel(), 1)
        a = win - win.mean()
        hann = np.outer(np.hanning(N), np.hanning(N))
        P = np.abs(np.fft.fftshift(np.fft.fft2(a * hann))) ** 2
        ky = np.fft.fftshift(np.fft.fftfreq(N, dyy)); kx = np.fft.fftshift(np.fft.fftfreq(N, dx))
        K = np.sqrt(ky[:, None] ** 2 + kx[None, :] ** 2)
        sel = (K > 1 / 60000) & (K < 1 / 2000)
        if sel.sum() < 100: continue
        b = np.polyfit(np.log(K[sel]), np.log(P[sel] + 1e-9), 1)[0]
        betas[kind].append(-b)
        if kind == 'land':
            gy, gx = np.gradient(win, dyy, dx)
            slopes.append(np.degrees(np.arctan(np.hypot(gx, gy))).ravel()[::7])
            relief = float(np.percentile(win, 98) - np.percentile(win, 2))
            exemplars.append((relief, y, x))
    log('windows: land', len(betas['land']), 'sea', len(betas['sea']))
    beta_land = float(np.median(betas['land'])); beta_sea = float(np.median(betas['sea']))
    # 2D surface: P(k) ~ k^-beta, beta = 2H + 2; fBm with lacunarity 2 has gain 2^-H
    gain = lambda beta: 2 ** (-max(0.05, min(0.95, (beta - 2) / 2)))
    sl = np.concatenate(slopes) if slopes else np.zeros(1)

    # ---- exemplars: the 16 most rugged land windows, apart from each other ----
    exemplars.sort(reverse=True)
    picked = []
    for rel, y, x in exemplars:
        if all(abs(y - py) > N or abs(x - px) > N for _, py, px in picked): picked.append((rel, y, x))
        if len(picked) == 16: break
    atlas = np.zeros((1024, 1024), np.uint8)
    amps = []
    for i, (rel, y, x) in enumerate(picked):
        win = np.asarray(Z[y:y + N, x:x + N], dtype=np.float32)
        win = win.reshape(256, 2, 256, 2).mean(axis=(1, 3))         # 2x down: about 0.9 km/px
        hp = win - ndimage.gaussian_filter(win, 24, mode='mirror')  # the detail, without the window's broad shape
        amp = float(np.percentile(np.abs(hp), 99)) or 1.0
        amps.append(amp)
        t = np.clip(0.5 + 0.5 * hp / amp, 0, 1)
        atlas[(i // 4) * 256:(i // 4 + 1) * 256, (i % 4) * 256:(i % 4 + 1) * 256] = (t * 255 + 0.5).astype(np.uint8)
    os.makedirs(APP_DATA, exist_ok=True)
    Image.fromarray(atlas, 'L').save(os.path.join(APP_DATA, 'earth-detail.png'), optimize=True)
    log('exemplars', len(picked), 'amplitudes (m, 99th pct)', [round(a) for a in amps])

    st = {
        'region': 'North Atlantic window (20S-90N, 75W-0), GEBCO 2026 15"',
        'landFraction': r(land_frac, 4),
        'hypsoLand': r(hyp_land, 1), 'hypsoSea': r(hyp_sea, 1),
        'landMean': r(float((z[land] * wgt[land]).sum() / wgt[land].sum()), 1),
        'seaMean': r(float((-z[sea] * wgt[sea]).sum() / wgt[sea].sum()), 1),
        'shelfDistKm': dbins.tolist(), 'shelfDepth': r(prof, 1),
        'betaLand': r(beta_land, 3), 'betaSea': r(beta_sea, 3), 'gainLand': r(gain(beta_land), 3), 'gainSea': r(gain(beta_sea), 3),
        'slopePct': r(np.percentile(sl, [10, 25, 50, 75, 90, 95, 99]), 2),
        'exemplarKmPerPx': r(6371.0 * np.radians(30 / 3600), 3), 'exemplarAmpM': r(amps, 0),
    }
    save_json(os.path.join(OUT, 'gebco_stats.json'), st)
    log('saved gebco_stats.json', st['betaLand'], st['betaSea'], st['landMean'], st['seaMean'])

if __name__ == '__main__':
    main()

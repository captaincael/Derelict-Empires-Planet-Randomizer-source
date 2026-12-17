"""TerraMesh (val split: MajorTom patches, 264 x 264 px at 10 m) -> one row per patch: where it is, what covers it
and what each cover looks like.

Per patch: centre lat/lon, the share of each Esri land-cover class, NDVI (all, and per class), the DEM's mean, spread
and slope, and the Sentinel-2 L2A colour (B04, B03, B02 surface reflectance, cloud-free pixels) of each class.
-> out/terramesh_samples.npz.  build_priors.py joins it with the WorldClim grids.

  python terramesh.py [workers=12] [first shard=1] [last shard=90]
"""
import os, io, sys, json, tarfile, zipfile, numpy as np
from multiprocessing import Pool
from common import DATA, OUT, log

TM = os.path.join(DATA, 'TerraMesh', 'val')
NC = 10   # Esri classes as TerraMesh numbers them: 0 no data, 1 water, 2 trees, 3 flooded veg, 4 crops, 5 built, 6 bare, 7 snow/ice, 8 clouds, 9 rangeland

def zarr_arrays(raw, names):
    import numcodecs
    b = numcodecs.Blosc()
    z = zipfile.ZipFile(io.BytesIO(raw))
    nl = set(z.namelist()); out = {}
    for n in names:
        if n + '/.zarray' not in nl: continue
        meta = json.loads(z.read(n + '/.zarray'))
        ch = sorted(x for x in nl if x.startswith(n + '/') and not x.split('/')[-1].startswith('.'))
        if meta['shape'] and len(ch) != 1: return None   # one chunk per array in this dataset
        d = z.read(ch[0]); d = b.decode(d) if meta['compressor'] else d
        a = np.frombuffer(d, dtype=np.dtype(meta['dtype']))
        out[n] = a.reshape(meta['shape']) if meta['shape'] else a[0]
    return out

def read_tar(mod, shard, names):
    p = os.path.join(TM, mod, f'majortom_shard_{shard:06d}.tar')
    res = {}
    with tarfile.open(p, 'r') as t:
        for m in t:
            if not m.isfile() or not m.name.endswith('.zarr.zip'): continue
            res[m.name] = zarr_arrays(t.extractfile(m).read(), names)
    return res

def shard_rows(shard):
    try:
        lulc = read_tar('LULC', shard, ['bands', 'center_lat', 'center_lon'])
        ndvi = read_tar('NDVI', shard, ['bands'])
        dem = read_tar('DEM', shard, ['bands'])
        s2 = read_tar('S2L2A', shard, ['bands', 'cloud_mask'])
    except Exception as e:
        return shard, None, str(e)
    rows = []
    for name, L in lulc.items():
        if not L or 'bands' not in L: continue
        cls = L['bands'].reshape(-1, L['bands'].shape[-1])[-264:] if L['bands'].ndim else None
        cls = L['bands'][0, 0] if L['bands'].ndim == 4 else L['bands'][0]
        cls = cls.astype(np.int64)
        if cls.shape != (264, 264): continue
        n = cls.size
        frac = np.bincount(cls.ravel(), minlength=NC)[:NC] / n
        row = {'lat': float(L['center_lat']), 'lon': float(L['center_lon']), 'frac': frac}
        nd = ndvi.get(name)
        if nd and 'bands' in nd:
            v = nd['bands'][0, 0].astype(np.float32)
            ok = np.isfinite(v)
            row['ndvi'] = float(v[ok].mean()) if ok.any() else np.nan
            row['ndviC'] = np.array([float(v[ok & (cls == c)].mean()) if (ok & (cls == c)).sum() > 50 else np.nan for c in range(NC)])
        de = dem.get(name)
        if de and 'bands' in de:
            h = de['bands'][0, 0].astype(np.float32)
            gy, gx = np.gradient(h, 10.0)
            row['dem'] = float(h.mean()); row['demStd'] = float(h.std()); row['slope'] = float(np.degrees(np.arctan(np.hypot(gx, gy))).mean())
        s = s2.get(name)
        if s and 'bands' in s:
            b = s['bands'][0].astype(np.float32)   # 12 bands
            rgb = np.stack([b[3], b[2], b[1]], -1) / 10000.0   # B04 B03 B02
            clear = np.ones(cls.shape, bool)
            if 'cloud_mask' in s:
                cm = s['cloud_mask'][0]
                clear = (cm <= 2)   # land, water, snow
            col = np.full((NC, 3), np.nan, np.float32); cnt = np.zeros(NC)
            for c in range(NC):
                m = clear & (cls == c)
                k = m.sum()
                if k > 100: col[c] = np.median(rgb[m], axis=0); cnt[c] = k
            row['rgbC'] = col; row['rgbN'] = cnt
            m = clear & (cls != 1) & (cls != 8) & (cls != 0)
            row['rgbLand'] = np.median(rgb[m], axis=0) if m.sum() > 500 else np.full(3, np.nan)
            row['clear'] = float(clear.mean())
        rows.append(row)
    return shard, rows, None

def main():
    workers = int(sys.argv[1]) if len(sys.argv) > 1 else 12
    a = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    z = int(sys.argv[3]) if len(sys.argv) > 3 else 90
    shards = [s for s in range(a, z + 1) if os.path.exists(os.path.join(TM, 'S2L2A', f'majortom_shard_{s:06d}.tar'))]
    allrows = []
    with Pool(workers) as pool:
        for shard, rows, err in pool.imap_unordered(shard_rows, shards):
            if err: log('shard', shard, 'failed:', err); continue
            allrows += rows
            log('shard', shard, len(rows), 'patches; total', len(allrows))
    n = len(allrows)
    def col(k, shape):
        out = np.full((n,) + shape, np.nan, np.float32)
        for i, r in enumerate(allrows):
            if k in r: out[i] = r[k]
        return out
    np.savez_compressed(os.path.join(OUT, 'terramesh_samples.npz'), lat=col('lat', ()), lon=col('lon', ()), frac=col('frac', (NC,)),
                        ndvi=col('ndvi', ()), ndviC=col('ndviC', (NC,)), dem=col('dem', ()), demStd=col('demStd', ()), slope=col('slope', ()),
                        rgbC=col('rgbC', (NC, 3)), rgbN=col('rgbN', (NC,)), rgbLand=col('rgbLand', (3,)), clear=col('clear', ()))
    log('saved terramesh_samples.npz with', n, 'patches')

if __name__ == '__main__':
    main()

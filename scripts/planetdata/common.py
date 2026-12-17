"""Shared paths and helpers for the planet-data distillation (scripts/planetdata/*.py).

The raw data (about 74 GB) lives outside the tool, in DerelictEmpires-PlanetaryData. These scripts turn it into a few
MB of Earth statistics ("priors") that the Planet generator reads: app/data/earth-priors.js and app/data/earth-detail.png.
Intermediate results go to scripts/planetdata/out/ (not shipped: the packager ignores /scripts).

Run them in order (see README.md):  worldclim.py -> gebco.py -> terramesh.py -> build_priors.py
"""
import os, sys, json
import numpy as np

DATA = os.environ.get('PLANET_DATA', r'C:/Users/caele/DerelictEmpires-PlanetaryData')
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
APP_DATA = os.path.normpath(os.path.join(HERE, '..', '..', 'app', 'data'))
os.makedirs(OUT, exist_ok=True)

def log(*a):
    print(*a, flush=True)

def esat_kpa(t_c):
    """Saturation vapour pressure over water (kPa), Tetens / Murray; t in degrees C."""
    t = np.asarray(t_c, dtype=np.float64)
    return np.where(t >= 0, 0.61078 * np.exp(17.27 * t / (t + 237.3)), 0.61078 * np.exp(21.875 * t / (t + 265.5)))

def save_json(path, obj):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, separators=(',', ':'))

def r(x, n=4):
    """Rounded floats (lists too) for compact JSON."""
    if isinstance(x, (list, tuple, np.ndarray)):
        return [r(v, n) for v in (x.tolist() if isinstance(x, np.ndarray) else x)]
    if x is None or (isinstance(x, float) and not np.isfinite(x)):
        return None
    return round(float(x), n)

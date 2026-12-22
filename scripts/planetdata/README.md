# Planet data: Earth priors for the Planet generator

These scripts turn about 74 GB of Earth data into the small statistics, or "priors", that the Planet generator reads:

- `app/data/earth-priors.js` (`window.EARTH_PRIORS`, about 25 KB)
- `app/data/earth-detail.png` (16 GEBCO relief patches)

Both outputs are checked in. The scripts only need to run again when the data, or the way it's distilled, changes. The app never reads the raw data, and the packager leaves `/scripts` out of the build.

## The data

The data lives outside the tool, in `PLANET_DATA` (default `C:/Users/caele/DerelictEmpires-PlanetaryData`):

| Folder | What | Used for |
|---|---|---|
| `Climate/wc2.1_5m_<var>/` | WorldClim 2.1, 5 arc-minute, monthly `tmax`, `tmin`, `vapr`, `srad`, `wind` (GeoTIFF) | Temperature by latitude and distance inland, seasonal range, relative humidity (vapr / saturation), the lapse rate |
| `Climate/wc2.1_5m_prec/` | WorldClim 2.1, 5 arc-minute, monthly precipitation (`wc2.1_5m_prec.zip` from geodata.ucdavis.edu, WorldClim 2.1 base). No data is −32768, not −3.4e38 as in the other variables | Rainfall by climate (`precipitation.py`) |
| `GEBCO/elevation/` | GEBCO 2026, 15 arc-second, netCDF3 (read with `scipy.io.netcdf_file`, not h5py) | Hypsometry, the relief's spectral slope, the continental shelf's profile, the detail patches |
| `TerraMesh/val/` | TerraMesh val split, 81 tar shards of blosc zarr v2 (LULC, NDVI, DEM, S2L2A) | Which land cover goes with which climate, and what colour it is |
| `mountain/GMBA_Inventory_v2.0_standard_basic (1)/` | GMBA Mountain Inventory v2.0, standard basic: 6,717 range outlines, each with its area and lowest and highest elevation (shapefile) | Where mountains are and how high: the mountain share of land, the world's land hypsometry, the ranges' sizes and shapes |
| `mountain/color_etopo1_ice_low.jpg` | ETOPO1 shaded-relief picture (1200 × 600, colours and hillshade) | Not used: it holds colours, not heights |
| `Soil/` | Empty | Not used |

Known limits:
- The GEBCO download covers only 20S–90N, 75W–0 (the North Atlantic). Its hypsometry stands in for Earth's.
- TerraMesh's val split has 81 shards, not 90. That gives 80,384 patches, and the 74,926 of them that fall on WorldClim land are used.

## Running

You need Python 3 with numpy, scipy, h5py, numcodecs, pyshp and Pillow. Run the scripts from this folder, in this order:

```
python worldclim.py           # -> out/climate_annual.npz (grids), out/climate_stats.json
python gebco.py               # -> out/gebco_stats.json, app/data/earth-detail.png
python mountains.py           # -> out/mountain_stats.json (after worldclim.py)
python precipitation.py       # -> out/precip_stats.json, merged into app/data/earth-priors.js as climate.rain (after worldclim.py)
python terramesh.py [workers] [first] [last]   # -> out/terramesh_samples.npz (the slow one; workers default to 12)
python build_priors.py        # -> app/data/earth-priors.js, out/cover_rgb.png (the cover table as an image, to look at)
```

- `common.py` holds the paths and helpers.
- Intermediate results go to `out/`, which git ignores (the grids are about 90 MB).
- `terramesh.py` reads the shards in place with Python's `tarfile`, so nothing is extracted. If you extract them by hand on Windows, use `tar --force-local`, or tar reads `C:` as a remote host.

## What's in the priors

- **climate:**
  - Land temperature in 2° latitude bins, with the seasonal range.
  - Humidity near coasts and in interiors.
  - Solar radiation and wind.
  - Temperature against distance inland.
  - The spread of land humidity in each 5° band (`rhQ`, 21 quantiles). The generator gives each planet Earth's spread around its own median.
  - The lapse rate: −4.07 °C/km, fitted from TerraMesh's DEM against WorldClim.
  - Rainfall (`rain`, from `precipitation.py`): the land's median annual rainfall on the cover table's 16 × 16 temperature × humidity axes (249 of 256 climates have land; the rest are filled from neighbours). Also the land's mean (802 mm outside Antarctica), rainfall by 2° of latitude, and its quantiles. The table explains 69% of the variance of Earth's own rainfall in log terms. It follows the zonal pattern except for the wet west coasts around 49°S (Patagonia and New Zealand), which get their rain from mountains.
  - `precipitation.py` merges into the existing `earth-priors.js`, so it runs without the TerraMesh samples; `build_priors.py` carries `out/precip_stats.json` through a full rebuild.
- **relief:**
  - Land hypsometry for the whole world (`mountains.py`): GEBCO's lowlands outside GMBA's ranges, plus every GMBA range's area spread from its low point to its high point. That spread follows how GEBCO's own ranges fill theirs. The North Atlantic window's curve is kept as `hypsoLandNorthAtlantic`.
  - Sea hypsometry at 101 quantiles.
  - Mean height and mean depth.
  - fBm gains from the power spectrum (land 0.76, sea 0.52).
  - The shelf's depth by distance from the coast (the break at about 200 m).
  - Slope percentiles.
  - The detail atlas's scale.
- **mountains:** GMBA.
  - Mountains are 25.4% of ice-free land, also given by latitude.
  - Separate mountain and lowland hypsometry (median 955 m against 242 m).
  - Range areas, elongation (median 2.5 times a circle's perimeter), relief and peak heights.
- **cover:** a 16 × 16 table over mean annual temperature (−24..32 °C) and relative humidity (0.2..1.0). For each climate it holds:
  - the share of each cover (trees, wetland, grass, bare, snow), with Esri crops and rangeland counted as grass, and built-up land as bare;
  - NDVI and the land's mean Sentinel-2 colour.
  It also holds each cover's colour by temperature, and by temperature and humidity (`coverRgbTH`). Where a cell has few pixels, it leans on its temperature's colour. Climates with no samples (65 of 256 cells) are filled from their neighbours.

- **civ:** Esri built-up land and crops from TerraMesh, for the Civilisation generator.
  - Earth's shares of land: built 3.43%, crops 12.2%.
  - Both by climate, on the cover table's 16 × 16 axes, then by height and by distance from the coast (as factors left over after the climate), and in mountains (GMBA: built 0.84, crops 0.57 times the lowland share).
  - The built share's quantiles over land, so the generator gives each place Earth's spread of built share.
  - Built-up land's and cropland's Sentinel-2 colours by climate.

`node test/priors.js` (part of `npm test`) checks that the priors load and still say what Earth says. For example: warm and wet is forest, hot and dry is bare, the subtropical interiors are dry, and the lapse rate is plausible.

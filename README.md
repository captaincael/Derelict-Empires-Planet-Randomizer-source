# Derelict Empires Planet Studio 6.1 (Electron)

Until 6.0 it was the Derelict Empires Planet Randomizer. It began as the Go Planet Texture Randomizer (v5, source in `Cellestial Bodies/planet/PlanetTextureRandomizer_src`), remade as a desktop app.
It no longer needs a console window or a browser.
It adds **Export to Hyperborea**.

Run `Tools/Derelict-Empires-Planet-Studio-6.0-win64/Derelict Empires Planet Studio.exe`, or start it from the Hyperborea editor: `HyBrazil/planet-randomizer.hybrazil.json` passes `--project`.
A `.dplanet` or an old `_params.json` on the command line is opened.

## Layers (the Textures tab)
A planet is a stack of layers, as in Photoshop. The stack is composited on the GPU (`app/composer.js`, WebGL2) into the maps every export writes, so what you see is what's exported.

- **Templates:** **Planet: <preset>** for each of the Planet generator's presets (Earth-like opens at the start), plus Blank. **New seeds** (Space) reseeds every noise layer and planet; **Random template** (Shift+Space) picks one.
- **Layer types:**
  - **Fill:** one value.
  - **Noise:** fBm, ridged, billow, cells, cell edges, craters or gas bands. It is computed on the sphere, so there's no seam and no pinching at the poles. It has warp, stretch, contrast and bias, colour by value (a gradient), and height and roughness by value.
  - **Image:** wrapped (equirectangular) or tiled from three sides. Height, emissive or clouds can come from its brightness. **Blend E–W seam** fades the image's right edge into its left, for an image whose edges don't match.
  - **Paint:** brushes.
  - **Adjustment:** hue/saturation, brightness/contrast, levels, gradient map (by brightness or height), threshold, invert, posterize/terraces. It works on colour or on height.
  - **Blur:** blurs what's below it, across the seam.
- **Children:** a layer can be the child of another (drag it onto the middle of the other layer's row; dragging onto a row's top or bottom edge puts it above or below that row, at its level, which also takes it out of a parent; Ctrl+Alt+G makes the selected layer a child of the one below it, or takes it out). Children change only their parent: a child blur blurs just the parent, a child adjustment recolours just the parent, and a child noise or paint layer is clipped to the parent. The parent is drawn alone at full strength, its children run on that bottom to top, and the result is mixed in by the parent's opacity, masks and blend modes. A blur weighs by the parent's coverage, so transparent parts don't bleed in. Inside a layer that draws only clouds, children work on the clouds as a picture: an image's, fill's, noise's or paint's brightness (its largest channel) is how much cloud there is and its colour tints them, and adjustments, blurs and blend modes change the clouds. Children can have children. Moving, duplicating or deleting a parent takes its children along.
  - **Generators** (their own row): layer types that build a whole part of the planet from a few settings. See below.
- **Every layer** has these settings:
  - Visibility and opacity.
  - Blend mode: 19 Photoshop modes for colour, and replace/add/subtract/multiply/max/min for height.
  - Which maps it changes: colour, height, rough/metal, emissive, clouds.
  - A **Region**: land, mountain, water, deep water, ice or lava. This is what Provinces uses to tell sea from land.
- **Masks:**
  - A painted mask: the brush hides, the eraser shows, and X swaps them.
  - Automatic masks from what's below the layer: by height, by slope and by latitude, with their edges broken up by noise. Seas are fills masked by height below a sea level, and polar ice is a fill masked by latitude.
- **Height:** it drives the normal map (Relief) and the ORM's cavity AO.
- **Brushes:** Brush (B), Eraser (E), Smudge (S) and Sculpt (O, which raises height; Alt lowers it).
  - They paint on the 3D planet or on any flat map, round on the sphere, with size, hardness, flow and texture. [ and ] change the size.
  - On a paint layer the brush paints the ticked channels (colour, height, roughness/metallic, emissive, clouds). On any other layer it paints the layer's mask.
  - Alt+click picks a colour. Right-drag turns the planet; on a flat map it pans, and the wheel zooms.
- **Undo:** Ctrl+Z / Ctrl+Shift+Z cover strokes and every setting.
- **Documents:** `.dplanet` is JSON. Painted rasters are stored deflated, and images are kept as they came in. Ctrl+S saves, Ctrl+O opens. Every export writes `<Name>.dplanet` beside the maps, so a planet in the project's library opens again as layers.
- **Old planets:** an old generator's `_params.json`, or a generated planet in the project without a `.dplanet`, opens as image layers (basecolor, emissive, clouds) with a paint layer on top.

## Generators
Each generator is a module in `app/generators/` that registers a layer type (its GLSL, its uniforms, its panel) in `window.GENERATORS`. The compositor and the layer editor pick them up, so a new generator is a new file and a `<script>` line.

### Planet: a whole world from one menu
**🌍 Planet…** in the Generators row opens a menu: a preset (Earth-like, Ocean world, Archipelago, Jungle, Desert, Tundra, Snowball, Mars-like, Airless moon, Lava world, Alien), a seed, **Randomize** (the preset, jittered), a live map with views (result, elevation, continents, plates, temperature, humidity, land cover) and its numbers (land, ice, mean temperature, land humidity, circulation cells), and ten tabs of settings: Body, Continents, Relief, Seabed, Oceans, Atmosphere, Climate, Life, Ice, Surface. **Create planet** replaces the document's layers with the planet's (Cancel brings them back); afterwards each planet layer's **Edit planet…** opens the menu on it again.

One press makes five layers that share one set of settings (`doc.planets[id]`): **Terrain** (elevation, rock, the land guide), **Cover** (land cover), **Ocean**, **Ice** and **Clouds**. They stay ordinary layers: masks, opacity, painting over them, more layers on top.

How it's built, on the GPU, from Earth's data (`scripts/planetdata/`, distilled into `app/data/earth-priors.js` and `app/data/earth-detail.png`):
- **Elevation:** the Topobathy model below, then **hypsometry**: this planet's elevation quantiles mapped onto Earth's. Sea depths come from GEBCO. Land heights come from GEBCO's lowlands plus GMBA's 6,717 mountain ranges.
  - **Mountain ground** (Relief tab) is a share of the land, 25% by default as on Earth per GMBA. The collision belts come first; then interior ranges, laid out as chains, until the share is met.
  - Mountain ground takes Earth's mountain heights and the GEBCO detail at full strength, and shows bare rock. The rest of the land takes lowland heights. Provinces counts mountain ground as mountain.
  - Detail comes from 16 GEBCO patches (0.9 km/px). Craters are optional.
- **Climate:** annual sunlight by latitude for the tilt; a global temperature from the star's light, albedo and greenhouse; the equator-to-pole contrast from pressure and heat transport, fitted to WorldClim; circulation cells from the day length (Earth's 3; fast spinners more, slow ones 1) mapping each latitude to Earth's; humidity from WorldClim's coastal and interior profiles by distance to the sea and upwind fetch, minus rain shadows, plus broad regional wet and dry lands; then, latitude by latitude, Earth's spread of land humidity (WorldClim: at 20–30° land runs from RH 0.2 to 0.8) around the planet's own median (**Wet and dry regions**); lapse rate −4.1 °C/km (WorldClim on Earth's land).
- **Cover:** TerraMesh (80,384 Sentinel-2 patches with Esri land cover and NDVI) as a table over temperature × humidity: shares of trees, wetland, grass, bare and snow, each with its Sentinel-2 colour by temperature and humidity (wet savanna olive, dry steppe tan); vividness, hue and patchiness on top. **Soil from rock colour** makes bare ground the rock's (Mars, moons) instead of Earth's.
- **Ice** where it's cold enough and there is water to make it; **sea ice** from the sea's temperature; **clouds** in the circulation's bands.

The data scripts run once, offline (Python 3 with numpy, scipy, h5py, numcodecs, Pillow; data in `PLANET_DATA`, default `C:\Users\caele\DerelictEmpires-PlanetaryData`): `worldclim.py`, `gebco.py`, `terramesh.py [workers]` (the slow one), then `build_priors.py`. Their outputs are checked in.

Documents with a Topobathy layer open as a planet (Terrain + Ocean, the guide kept; hypsometry, detail and chains off and the old fixed range gate, so it looks as it did).

### Civilisation: cities, roads, farmland and lights
**🏙 Civilisation…** in the Generators row adds a Civilisation layer to the planet (under its clouds) and opens the Planet menu on the **Civilisation** tab; with no planet yet it starts a new one with a civilisation. Cancel takes the added layer away again. The tab's **Development** preset sets everything at once: None, Frontier, Earth today, Dense, Ecumenopolis, Arcology world.

- **Where:** built and farmed land follows Earth's (Esri 10 m land cover from TerraMesh): by temperature and humidity, by height, less in mountains (GMBA), and more near coasts. **Earth's climate preference** at 0 treats all land alike, for alien builders.
- **How much:** **Built-up land** and **Farmland** are shares of the land, and the generator hits them exactly (Earth today: 3.4% and 12.2%). Past what Earth's spread gives, built land fills everything in, which makes an ecumenopolis.
- **Cities:** a Zipf-sized set (**Cities**, **Size inequality**, **City size**, **Best land only**), plus thin **Towns** in between. **Roads** join neighbouring cities over land, up to **Road reach**.
- **On rivers** (0.5 for new planets; a saved planet without it has 0, so its cities stay where they were): the share of cities built on the planet's drawn rivers (with **Rivers and lakes** on). Sites are weighted by the land's suitability and the river's size, three times at confluences and mouths, and only rivers at least 300 m wide at Earth's widths count. Each city sits on the river exactly where it is drawn: `PLANET_GPU.riverGeom` mirrors the shader's meander noise in 32-bit integer arithmetic. On the Earth-like preset 77 of 160 cities are on rivers, a median 56 m from the centre line, and 53% of cities are within 3 km of a river (Kummu et al. 2011: over half of Earth's people live within 3 km of a river or lake). The city fabric stops at the banks, so rivers and lakes run through cities.
- **Arcologies:** **Ring cities** turns a share of the cities into concentric rings of light, with **Ring size** and **Ring gaps** (arcs).
- **Lights:** these are emissive and always on (dim by default, because the exported material glows by day too). Two colours, a glow around cities, and road lights; the brightest parts are the city centres. **Street scale**, **Darken built land** and **Field colours** set the daytime look.
- The menu's map has a **Civilisation** view, and its numbers show the built and farmed shares, cities, roads and rings.

### Topobathy (the Planet's terrain)
The elevation model, no longer its own button. It builds the surface's elevation above and below a datum (the continents' edge), on the sphere:

- **Continents:** the **Land** share of the sphere's area holds exactly: the threshold is measured on the GPU each time a continent setting changes. Size, warp and coastline, plus **plates** (2–24 Voronoi cells with irregular edges, continental or oceanic crust, each turning about its own axis) that pull land onto continental crust.
- **Land guide:** with the layer selected the brush paints a guide: land (white) or sea (black), X or Alt swaps, the eraser gives the place back to the generator. The coastline keeps the generator's detail. It is saved in the `.dplanet` and undone like paint. The layer's mask can still be painted ("Paint the mask").
- **Topography:** an interior that rises inland, hills, **collision belts** (mountains where plates close), interior ranges, **rift valleys** (where plates open), plateaus (terraces).
- **Bathymetry:** continental shelf (width, depth at the break), slope, abyssal plain with abyssal hills, **mid-ocean ridges** (where plates open), **trenches** (where they close), seamounts (they can break the surface as islands).
- **Fluid:** nothing (a dry world: the ocean basins are dry lowland basins with their own colour), liquid (water and deep water), ice (frozen seas) or lava (glows). Its **level** is separate from the datum: below it leaves dry shelves and basins (partial seas), above it drowns the coasts. The height map can stay the seabed or be flattened to the surface.
- **Height map:** datum + elevation × land relief above, datum − depth × sea depth below.
- **Colour:** land by elevation, dry basins by depth, the fluid from shallow to deep (three gradients); roughness for each.
- **Region:** "From the generator": land, mountain (above the mountain line), water, deep water, ice or lava, so Provinces splits land from sea by what it made.
- **Show:** the result, elevation in grey (the fluid's shoreline in yellow), continents (land / sea) or plates and their boundaries (red closing, blue opening, yellow sliding).

Templates: **Planet: <preset>** for each preset.

### The icosahedral grid, drainage, erosion, rivers and lakes
`app/icogrid.js` divides the sphere into 10 n² + 2 cells for work that runs on cells rather than map pixels. Each icosahedron face is cut into n² triangles and the points are projected onto the sphere. 12 cells have 5 neighbours, every other cell has 6, and each cell's area is its Voronoi area. The largest cell is about twice the smallest; on the 512 × 256 map a polar pixel is a hundredth the size of an equatorial one. At n = 128 there are 163,842 cells about 0.55° apart, built in about 0.3 s.
Any point on the sphere falls exactly in one lattice triangle, whose weights interpolate a field over the cells. The GLSL from `glsl()` (`icoLocate`, `icoSample`) does the same arithmetic, so a field worked out on the cells can be drawn at any export size with no seam.
`PLANET_GPU.cells(composer, doc, planetId, n = 128)` works out the Terrain's elevation at every cell: the same shader code as the elevation map, run at each cell's centre, so there's no resampling and no squeeze at the poles. It returns the grid and 4 floats per cell, as in the map: elevation after the hypsometry, continentality, elevation before it, mountain ground. It follows the land guide and keeps the land and mountain shares. Earth detail and craters are left out because they are finer than the cells. The result is cached with the planet's fields, so it is redone only when an elevation setting or the guide changes. At n = 128 that takes about 25 ms, plus about 1 s to compile the shader the first time.

**Drainage** (`app/drainage.js`, plain JS): where water goes on the cells, by published methods.
- **Fill:** Priority-Flood with ε (Barnes, Lehman & Mulla 2014). Depressions fill to their spill height as lakes, and every cell gets a way down to the sea.
- **Receivers:** each cell drains to its steepest neighbour.
- **Flow:** a stack ordered from the outlets upstream (Braun & Willett 2013) adds up each cell's area × its water.
`PLANET_GPU.drainage(composer, doc, planetId)` runs it on the planet's cells, with the sea as the outlet (on a dry world, the basins below the datum). Each cell's water is its area × its runoff (see Rainfall). It takes about 60 ms at n = 128 and is cached with the cells. On the Earth-like preset every land cell reaches the sea, lakes cover about 9% of the land (filled depressions in uneroded terrain; erosion and the lakes' water balance shrink them), and the biggest basin drains about 5% of the land (the Amazon: 4.7% of Earth's).
**Erosion** (`app/erosion.js`; the **Erosion** setting in the Relief tab: 0.5 for new planets; a saved planet without it stays at 0, so it looks as it did): stream-power incision, solved implicitly down each drainage path (Braun & Willett 2013), for 16 rounds, draining the land again each round.
- The sea's level is the base level, so the coastline stays.
- Lakes aren't cut, but their rims are, so lakes drain.
- Afterwards the eroded land is put back on its own height distribution by rank, so the Earth hypsometry, the land share and the mountain share hold, and rivers still run downhill.
- The result is a height change per cell. It is added to the land wherever the elevation is drawn (the planet's fields and the Terrain layer, at any export size), so pixel detail and the coastline stay.
- It runs in a Web Worker (`app/erosion-worker.js`, about 1 s at n = 128). The planet shows without erosion until the result arrives. Exports work it out at once.
- At 0.6 on the Earth-like preset, lakes fall from 9% of the land to 3.5%. Deserts barely erode, as little runs off there.
- It is drawn smoothly (`icoSmooth` in `icogrid.js`): each cell's change is carried along its own gradient (least squares over its neighbours) to the pixel, and the three corners' estimates are blended by their squared weights. The slope jump at the cell triangles' edges is about 1% of a straight-line blend's, so the normal map shows no facets at export sizes.
- Known limit: valleys turn in 60° steps, because water moves from cell to neighbouring cell.
**Rainfall:** each place gets Earth's land rainfall for its climate: WorldClim's median annual precipitation at its mean temperature (lapsed to its height) and relative humidity (`climate.rain` in the priors, from `scripts/planetdata/precipitation.py`).
- Only liquid water runs off: an ice world gets a quarter, and a dry, lava or airless world gets none (no rivers, no fluvial erosion).
- What runs off is what evaporation leaves, by Budyko's curve from the ratio of potential evaporation to rain. Potential evaporation is about 1800 mm a year at 25 °C and 300 at 0 °C, and more in dry air. On the Earth-like preset 36% of the land's rain runs off (Earth: about 35%): 41% in the wet tropics, 2% in deserts under 250 mm.
- Drainage and erosion weigh water by runoff, as a share of Earth's mean (35% of 802 mm), so wet regions carry the big rivers and deserts have few.
- On the Earth-like preset the land averages about 700 mm: about 1500 mm within 10° of the equator, 490 mm in the subtropics, 410 mm near the poles.
- The climate it comes from is worked out before erosion (erosion needs the rain; it moves no coast), and the elevation is drawn again with the erosion.
- The **Rainfall** view shows it (desert tan under 250 mm, green from about 500, blue-green over 2000), and the menu's numbers give the land's mean.
**Rivers** in the Planet menu's view list shows the drainage: land in grey by height, channels where more than about 30 cells drain through, and lakes in pale blue.

**Rivers and lakes on the planet** (`riverData` in `planet-gpu.js`; **Rivers and lakes** in the Oceans tab, on liquid worlds): the Ocean layer draws them with the sea's water colour and roughness, so they show in the colour and roughness maps over the land cover, and under the ice.
- **Width** comes from the discharge (the runoff from the cells upstream) by Leopold & Maddock's hydraulic geometry, about 8 m × √(Q in m³/s): the Amazon 3.6 km, the Mississippi 1 km. The setting multiplies it: Earth's real widths are a pixel or less even on an 8192 map. New planets use 15; 0 turns rivers and lakes off, and a saved planet without the setting has none, so it looks as it did. Rivers thinner than a pixel fade rather than break up.
- **Course:** each river runs from a cell's centre to its receiver's, with its three biggest tributaries drawn at each cell. A noise about a cell across bends the course, so rivers meander instead of running in 60° steps.
- **Lakes:** a depression fills to its spill height only if the runoff into it outweighs what its surface evaporates. Otherwise it is a terminal lake (the Caspian, the Dead Sea) covering only the share of its floor the inflow keeps wet, from the lowest up, and the rivers below it carry none of that water; a dry one is a bare salt flat. The shore is where the land's detail meets the lake's level, so it follows the relief; lakes are flat on the height map, like the sea, and water (region 2) for Provinces.
- On the Earth-like preset (Erosion 0.6) lakes cover 0.5% of the land (Earth: about 1.8%), and 129 of 158 lakes are terminal. The widest river is 1.8 km.
- Nothing is drawn while the erosion is still being worked out: the land before it holds far more water in its hollows. Exports work both out at once. Rivers add about 5–10% to an export's time.

## What's the same
- **Export, Send to UE5, Batch:** they work as before. Batch now uses new seeds, or a random template, for each planet.
- **Provinces tab:** land and sea come from the layers' regions, and every province is on one side of the coast: the number you ask for is shared out over the continents, seas, lakes and islands by area, with water provinces 1.75 times the size of land ones. County and province borders are ragged: counties are a fractal jittered Voronoi partition on the sphere (after boristhebrave.com; **Border detail** 0 is straight, 1 the article's), drawn as thin smooth lines on the flat map and the globe. Ocean and DeepOcean provinces have no counties: saved files leave them out and give those pixels county -1 (their province stays), which Hyperborea accepts; Counties is the number for a whole surface, so land gets its share of it. The old Unreal project rebuilds a colony's provinces from their counties' centres and would lose the oceans: turn on "Counties in oceans" before saving a file for it. Ice over water counts as water; a frozen-solid sea counts as land. Lakes and islands under "Min lake/isle %" of the surface join what surrounds them. Terrain types come from the ground under each province: Mountain over 35% mountain ground and Hills over 25%, else Marsh, Forests, Jungle, Desert or Plains by the land cover drawn there (snow is Plains; planets made of plain layers go by the template's name). A layout you haven't edited is made again when the planet's coastline or mountains change, and its terrain follows the climate; an edited or loaded one is kept. Colony files come from the project's `data/colony_import`, and the terrain list from `data/Colony_Management/Terrain`.
- **The old generator:** it stays in `engine/` with its parity test (`test/parity.js`, byte-identical with the Go v5 exe). It is used only to open old `_params.json` files.

## Terrain types and sets (the Terrain tab)
The tab edits the game's own files, in the project's `data/Colony_Management/Terrain/`:

- **Terrain types** (`DA_Terrain_<Id>`, `DE::TerrainType`): name, description, picture, whether it can be built on or crossed, people, building tags, combat width, entrenchment, raw goods. **+ New type** copies one. The Id is fixed once made, because buildings and colony files refer to it.
- **Terrain sets** (`DA_TileTerrainSet_<Name>`, `DE::TerrainTypeSet`): which terrains a planet has, by weight. **+ New set** starts from the weights of a planet class in the design note "Tile Terrain Types", or from a copy of a set.
- **This planet: Terrain set** is saved in the `.dplanet` (`doc.terrainSet`). The Provinces tab then gives provinces the set's terrains by the ground under them: each type has a **Found on** ground (snow and ice, mountains, wetland, ...), the nearest ground stands in for one the set has nothing for, several on one ground go by weight, and "Anywhere on land" ones are scattered by their share. If the set has no water terrain, seas stay Ocean. With no set, terrain is assigned as before. **Colour by terrain** on the Provinces tab shows it. Export to Hyperborea gives the set to the planet type it creates or changes.
- **Planet types in the game:** which set each planet type's provinces roll from. A planet type gets its set through its province profile, which types share, so a shared profile is never edited: the type moves to a profile that differs only in its set, made if there is none (`Provinces_<Set>`).
- **Found on** and the map colour aren't the game's: they're in the project's `Config/PlanetStudio_Terrain.json`.
- Deleting is refused while a data file, colony file or level still uses the type or set. Changed and deleted files are backed up first, as for exports.

## The 3D preview: the Hyperborea engine's render
The 3D view draws the planet as the engine does in a galaxy level. `app/engine-render.js` ports each part from the engine's source.

- **Material:** the `.hbmat` that Export to Hyperborea would write, with the lava glow set on the Hyperborea tab, and its `_Atmosphere.hbmat` (haze and clouds) on a shell round it. Each is compiled to GLSL like `MaterialGraph.cpp` compiles graphs to HLSL, with the same helper functions.
- **Lighting:** Ogre-Next 3.0 PBS with the Default BRDF (GGX, height-correlated Smith, normalised Disney diffuse). Normal maps go in the PBS normal slot (DirectX), and emissive is added after lighting.
- **Lights:** the star's point light (read from `Galaxy.cpp`: now power 3.5, colour 1 0.92 0.8). Its strength depends on where the planet sits in the orbit bounds (Ogre's radius attenuation). The level's Environment sun is on top of that.
- **Ambient:** the Space sky's ambient (the Milky Way, nearly black), or the hemisphere ambient for levels without a Sky.
- **Sky:** the Space sky's stars behind the planet.
- **Post-processing:** the level's PostProcessSettings: exposure, saturation, contrast, tint, ACES, then sRGB.

The level comes from the project's `Content/*.flecs`. If there is no project, the galaxy levels' values are used. The star's bearing and elevation and the orbit position are preview controls. Dragging moves the camera, and the lights stay fixed in the world.

Not shown: bloom (0 in the galaxy levels), screen-space AO and shadows.

## The Atmosphere section
**Atmosphere**, under the layers on the Textures tab, sets the shell round the planet (`<Name>_Atmosphere.hbmat`): **Haze** (amount, colour, height) and **Clouds** (colour, opacity, rotation), each with its own switch. The clouds' shapes are layers: "Drawn by" selects the ones that draw them, **+ Add clouds** makes one if there are none, and **Use an image…** loads a picture as the clouds (bright is cloud, black is clear sky, and its colours tint them unless **Colours from the image** is off), inside the cloud layer. `_Clouds` holds the clouds' colour (linear) × their amount, so white clouds are the grey map they always were. The settings belong to the document (`doc.atmosphere`): saved in the `.dplanet`, and undone with Ctrl+Z.

To test it, in the preview only:
- **Day**, **Day/night line** and **Backlit** put the star behind the camera, to the side, and mostly behind the planet (a thin crescent).
- **Clouds 50× faster** makes their turning visible: at 0.002 they turn once in 500 s.
- **Level sun** (Preview section) off leaves only the star, as in a level without a sun.

## Export to Hyperborea (H, or the Hyperborea tab)
Every export writes these files into the project (`Content/assets/...`):

- `Textures/Planet_Textures/Generated/<Name>/`: `_basecolor`, `_normal` (DirectX), `_ORM`, plus `_Emissive` for lava and `_Clouds` for clouds. All are 24-bit TGA. There is also `<Name>.dplanet`, the layer document, which also records the template and the material options.
- `ue/Material/Planet_Material/Generated/<Name>.hbmat`: the ground: the planet master's graph (basecolor, ORM.G roughness, ORM.B metallic, normal). It also adds Emissive × `EmissiveGlow` for lava, and goes dark where the clouds cover it.
- `ue/Material/Planet_Material/Generated/<Name>_Atmosphere.hbmat`, if the planet has haze or clouds: both on one shell, after `M_Atmosphere` in UE's Space_Scene. The haze is as thick as the air the view ray passes through, so it glows at the limb and fades to nothing above it; it reddens at the terminator. A generated planet's Pressure scales it, so an airless one has none. The clouds, if any, turn round the planet inside it (`CloudOpacity`, a Panner). It is unlit and additive, so the game sets `LightVector` (the star) and `SunVector` (the level's sun). The game draws it on a second sphere, 1.05 × the planet (`ATMO_SHELL` here, `kAtmosphereShell` in `Galaxy.cpp`: keep them the same). Planets exported before this have no such file and look as they did.

Optionally, the planet type step can do one of these:
- **Give an existing type this material:** only the type's `Material` line changes (`DE::PlanetType`; files still in the old UE format are listed but not written).
- **Create a new planet type:** writes `<Name>_Type.hbdata`, copied from a type you pick, which supplies traits, resources, provinces and mesh. You set the name, description, scale range, hazard and whether it can be a moon.

You can also set the type's **weight in each theme** (the theme's `Planets`).

The left side of the Hyperborea tab lists:
- **Generated planets** in the project. Click one to open it in the layer editor.
- **Planet types**. Click one to change its material or its theme weights.

Safety:
- Before it changes an existing data file, the app copies it to `Saved/PlanetStudio/backups/<time>/` (`Saved/PlanetRandomizer/` before the rename). That folder is outside `Content`, so the editor never picks the copies up as assets.
- Edits change only the text they need to. Number formatting and every other entry are kept.
- An existing planet name or type file is replaced only after you confirm.
- The editor writes the `.hbid` files for new assets the next time it scans.
- The Hyperborea editor caches textures it has already loaded. After re-exporting a name it showed, restart the editor or use a new name.

## Speed
On Windows the window uses ANGLE's OpenGL backend (`PR_ANGLE=default` for D3D11): D3D11 took about 40 s to compile the planet's shaders, OpenGL about 3 s.

The layers composite on the GPU, so editing is immediate at preview size. Exports render in strips: 2048 takes about 0.2 s, 4096 about 0.8 s and 8192 about 3 s, plus writing the files.

## Build and test
```
npm install
npm start                # run from source
npm test                 # old engine, Hyperborea export (scratch copy of the project), material compiler, .dplanet format
node test/parity.js      # pixel parity with Cellestial Bodies/planet/PlanetTextureRandomizer_v5.exe (no browser opens)
node test/civ.js [dir]        # the Civilisation generator: the button, Earth's built and farmed shares, by climate, cities on rivers (in the shader's river, the CPU's noise against the GPU's, 0 = as before), the presets, Cancel, save
node test/terrain.js     # (in npm test) terrain types and sets: unchanged saves write the same bytes, new ones, sets for planet types, deleting
node test/terrain-ui.js [dir] # the Terrain tab: a new type and set, on the planet, its provinces, undo, planet types, export, save/open
node test/planet.js [dir]     # the Planet menu: one press, the climate (Earth-like numbers), tilt, presets, Randomize, Cancel, save/open, strip exports, Topobathy migration
node test/topobathy.js [dir]  # the planet's elevation: land share, dry worlds, fluids, the land guide, undo, save/open
node test/priors.js      # (in npm test) the Earth priors and the climate curves
node test/icogrid.js     # (in npm test) the icosahedral grid: cells, neighbours, areas, placing points, sampling
node test/icogrid-gpu.js # the grid's GLSL against the JS, in a hidden Electron window
node test/cells.js [dir] # the planet's elevation on the grid (agrees with the map, shares, cache, seed, land guide), its drainage, rainfall and runoff, the Rivers and Rainfall views, erosion (worker, shares kept, exports, 0 = unchanged), rivers and lakes in the result (land only, widths, lakes' water balance, Provinces' water)
node test/drainage.js    # (in npm test) drainage: every cell reaches an outlet, lakes fill to their spill height, water is kept
node test/erosion.js     # (in npm test) erosion: valleys, lakes drain, coast and height distribution kept, coarse and fine grids alike
node test/provinces.js [template] [seed] [dir]  # Provinces: each on one side of the coast, the number asked for, sea ice as water, terrain types against the maps, following a new planet and climate, edits kept
node test/ui.js [dir]    # drives the app with Playwright (borrowed from the Research Designer): layers, painting, masks, undo, save/open, exports; scratch project + profile
npm run build-win        # then copy dist/...-win32-x64 over Tools/Derelict-Empires-Planet-Studio-6.0-win64
npm run release          # build-win, zipped: dist/Derelict-Empires-Planet-Studio-<version>-win64.zip
npm run release -- --publish --notes notes.md   # and published on GitHub, where the Tool Manager installs it from: bump the version in package.json, commit and push first
node scripts/make-icon.js  # re-render icon.png / icon.ico with the generator
```

## Layout
- `engine/`
  - `gorand.js`: Go's math/rand
  - `noise.js`, `gen.js`: the generator, in row stages
  - `pool.js`, `worker.js`: worker threads
  - `images.js`: TGA and PNG
- `api.js`: every call the window makes, under the Go server's old endpoint names; exports write the maps the window rendered (`/api/stage`)
- `docfile.js`: the `.dplanet` format
- `hyperborea.js`: the project side
- `terrain.js`: the project's terrain types and sets
- `colony.js`: colony JSON
- `ue.js`: the UE5 link
- `main.js`, `preload.js`: Electron
- `app/`: the window.
  - `composer.js`: the GPU layer compositor and brushes.
  - `layers-ui.js`: the layer editor (templates, panels, painting, undo, documents).
  - `generators/`: generator layer types: `topobathy.js` (elevation), `planet-model.js` (settings, presets, climate curves), `planet-gpu.js` (the planet's fields and layers).
  - `planet-menu.js`: the Planet menu.
  - `icogrid.js`: the icosahedral grid (cells, neighbours, areas, point lookup; the same lookup in GLSL).
  - `drainage.js`: depression filling, flow directions and flow on the grid.
  - `erosion.js`, `erosion-worker.js`: stream-power erosion on the grid, and the worker that runs it.
  - `data/`: the Earth priors and the GEBCO detail atlas.
  - `engine-render.js`: the engine's render (graph compiler, PBS, sky, tone mapping).
  - `hyperborea-ui.js`: the Hyperborea tab.
  - `terrain-ui.js`: the Terrain tab.
  - `provinces.js`: from the Go version.

# Derelict Empires Planet Randomizer 6.0 (Electron)

This is the Go Planet Texture Randomizer (v5, source in `Cellestial Bodies/planet/PlanetTextureRandomizer_src`) as a desktop app.
It no longer needs a console window or a browser.
It adds **Export to Hyperborea**.

Run `Tools/Derelict-Empires-Planet-Randomizer-6.0-win64/Derelict Empires Planet Randomizer.exe`, or start it from the Hyperborea editor: `HyBrazil/planet-randomizer.hybrazil.json` passes `--project`.
A `_params.json` on the command line is opened.

## What's the same
- **Textures tab:** biomes, sliders, Export, Batch, Send to UE5 (the Claireon MCP link) and the keyboard shortcuts all work as before. The 3D preview is now the engine's render (below).
- **Provinces tab:** works as before. Colony files come from the project's `data/colony_import`. The terrain list comes from `data/Colony_Management/Terrain`.
- **Same pixels:** the generator is a line-by-line JavaScript port. `test/parity.js` asks the v5 exe for 38 planets (every preset plus edge cases, at 512 and 1024) and compares them. Every byte of basecolor, normal, ORM, emissive, clouds and the province class map is identical. Seeds and old `_params.json` files make the same planets.

## The 3D preview: the Hyperborea engine's render
The 3D view draws the planet as the engine does in a galaxy level. `app/engine-render.js` ports each part from the engine's source.

- **Material:** the `.hbmat` that Export to Hyperborea would write, with the rim, lava glow and clouds set on the Hyperborea tab. It is compiled to GLSL like `MaterialGraph.cpp` compiles graphs to HLSL, with the same helper functions.
- **Lighting:** Ogre-Next 3.0 PBS with the Default BRDF (GGX, height-correlated Smith, normalised Disney diffuse). Normal maps go in the PBS normal slot (DirectX), and emissive is added after lighting.
- **Lights:** the star's point light (`Galaxy.cpp`: power 15, colour 1 0.92 0.8). Its strength depends on where the planet sits in the orbit bounds (Ogre's radius attenuation). The level's Environment sun is on top of that.
- **Ambient:** the Space sky's ambient (the Milky Way, nearly black), or the hemisphere ambient for levels without a Sky.
- **Sky:** the Space sky's stars behind the planet.
- **Post-processing:** the level's PostProcessSettings: exposure, saturation, contrast, tint, ACES, then sRGB.

The level comes from the project's `Content/*.flecs`. If there is no project, the galaxy levels' values are used. The star's bearing and elevation and the orbit position are preview controls. Dragging moves the camera, and the lights stay fixed in the world.

Not shown: bloom (0 in the galaxy levels), screen-space AO and shadows.

## Export to Hyperborea (H, or the Hyperborea tab)
Every export writes these files into the project (`Content/assets/...`):

- `Textures/Planet_Textures/Generated/<Name>/`: `_basecolor`, `_normal` (DirectX), `_ORM`, plus `_Emissive` for lava and `_Clouds` for clouds. All are 24-bit TGA. There is also a `_params.json`, which also records the biome and the material options.
- `ue/Material/Planet_Material/Generated/<Name>.hbmat`: the planet master's graph (basecolor, ORM.G roughness, ORM.B metallic, normal, AtmosphereInner/OuterColor rim). It also adds Emissive × `EmissiveGlow` for lava, and the cloud map lerped over the ground through a Panner (`CloudOpacity`).

Optionally, the planet type step can do one of these:
- **Give an existing type this material:** only the type's `PlanetMaterial` line changes.
- **Create a new planet type:** writes `<Name>_Type.hbdata`, copied from a type you pick, which supplies traits, resources, provinces and mesh. You set the name, description, scale range, hazard and whether it can be a moon.

You can also set the type's **weight in each theme** (`Allowed_Planets`).

The left side of the Hyperborea tab lists:
- **Generated planets** in the project. Click one to load it back into the editor.
- **Planet types**. Click one to change its material or its theme weights.

Safety:
- Before it changes an existing data file, the app copies it to `Saved/PlanetRandomizer/backups/<time>/`. That folder is outside `Content`, so the editor never picks the copies up as assets.
- Edits change only the text they need to. Number formatting and every other entry are kept.
- An existing planet name or type file is replaced only after you confirm.
- The editor writes the `.hbid` files for new assets the next time it scans.
- The Hyperborea editor caches textures it has already loaded. After re-exporting a name it showed, restart the editor or use a new name.

## Speed
Generation runs on one worker thread per CPU, with shared memory. On 16 threads:

| Size | Time |
|---|---|
| 1024 × 512 preview | ~0.5 s |
| 2048 export | ~2 s |
| 4096 export | ~8 s |
| 8192 export | ~30 s |

## Build and test
```
npm install
npm start                # run from source
npm test                 # engine + Hyperborea export (scratch copy of the project, never the project itself)
node test/parity.js      # pixel parity with Cellestial Bodies/planet/PlanetTextureRandomizer_v5.exe (no browser opens)
node test/ui.js [dir]    # drives the app with Playwright (borrowed from the Research Designer); scratch project + profile
npm run build-win        # then copy dist/...-win32-x64 over Tools/Derelict-Empires-Planet-Randomizer-6.0-win64
node scripts/make-icon.js  # re-render icon.png / icon.ico with the generator
```

## Layout
- `engine/`
  - `gorand.js`: Go's math/rand
  - `noise.js`, `gen.js`: the generator, in row stages
  - `pool.js`, `worker.js`: worker threads
  - `images.js`: TGA and PNG
- `api.js`: every call the window makes, under the Go server's old endpoint names
- `hyperborea.js`: the project side
- `colony.js`: colony JSON
- `ue.js`: the UE5 link
- `main.js`, `preload.js`: Electron
- `app/`: the window. `index.html` and `provinces.js` come from the Go version; `hyperborea-ui.js` is the new tab; `engine-render.js` is the engine's render (graph compiler, PBS, sky, tone mapping).

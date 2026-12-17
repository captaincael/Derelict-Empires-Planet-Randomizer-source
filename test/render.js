// The engine preview's material compiler: every planet material in the project compiles, the generated ones too,
// and a level's lighting reads. Read-only on the project.
const assert = require("assert"), fs = require("fs"), path = require("path");
global.window = {};
require("../app/engine-render.js");
const E = window.EngineRender, hb = require("../hyperborea.js");
const PROJ = hb.guessProject ? hb.guessProject(__dirname) : null;
let checks = 0;

// generated materials: every combination of lava and clouds
const tex = { basecolor: "T/X/X_basecolor.tga", normal: "T/X/X_normal.tga", ORM: "T/X/X_ORM.tga" };
for (const em of [false, true]) for (const cl of [false, true]) {
  const t = Object.assign({}, tex, em ? { Emissive: "T/X/X_Emissive.tga" } : {}, cl ? { Clouds: "T/X/X_Clouds.tga" } : {});
  const c = E.compileGraph(E.parseHbmat(hb.materialText("X", t, { atmosphere: 0.6, clouds: true, glow: 2 })));
  assert(c.ok, c.error);
  assert.strictEqual(c.normal, "slot");
  assert.strictEqual(/hbSampE/.test(c.body), em);
  assert.strictEqual(/hbSampC/.test(c.body), cl);
  assert(E.fragmentShader(c).includes("hbBase = "));
}
checks++;

// the compiler's rules: casts, loops, missing inputs
const g = (nodes, links) => ({ color: [1, 1, 1], emissive: [0, 0, 0], opacity: 1, roughness: 0.5, metalness: 0, graph: { nodes, links } });
let c = E.compileGraph(g([{ id: 1, type: "Output", params: {} }, { id: 2, type: "Constant", params: { R: "0.25" } }], [{ fromNode: 2, fromPin: 0, toNode: 1, toPin: 0 }]));
assert(c.ok && c.body.includes("hbBase = (vec3( 0.25 ))"), c.body);
c = E.compileGraph(g([{ id: 1, type: "Output", params: {} }, { id: 2, type: "Add", params: {} }, { id: 3, type: "Add", params: {} }],
  [{ fromNode: 2, fromPin: 0, toNode: 1, toPin: 0 }, { fromNode: 3, fromPin: 0, toNode: 2, toPin: 0 }, { fromNode: 2, fromPin: 0, toNode: 3, toPin: 0 }]));
assert(!c.ok && /loop/.test(c.error), c.error);
c = E.compileGraph(g([{ id: 1, type: "Output", params: {} }, { id: 2, type: "Dot", params: {} }], [{ fromNode: 2, fromPin: 0, toNode: 1, toPin: 2 }]));
assert(!c.ok && /connect/.test(c.error), c.error);
checks++;

// star light: Ogre's setAttenuationBasedOnRadius with the Forward+ fade
assert(Math.abs(E.starAtten(0) - 2) < 1e-9);
assert(Math.abs(E.starAtten(1) - 1 / (0.5 + 0.5 * 4 / 9) * (1 - (2 / 3) / 32.2594)) < 1e-3);
checks++;

if (PROJ) {
  const dir = path.join(hb.assetsOf(PROJ), "ue", "Material", "Planet_Material");
  let n = 0;
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith(".hbmat")) {
    const r = E.compileGraph(E.parseHbmat(fs.readFileSync(p, "utf8")));
    assert(r.ok, f + ": " + r.error); n++; } } };
  walk(dir);
  const levels = hb.readLevels(PROJ);
  assert(levels.length > 0, "no levels with an Environment");
  const L = E.lighting(levels.find((l) => l.sky) || levels[0]);
  assert(L.sun.every(isFinite) && L.sunTo.every(isFinite));
  console.log(`render: ${n} project planet materials compile; ${levels.length} levels`);
  checks++;
}
console.log(`render: ${checks} checks passed`);

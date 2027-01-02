// Terrain types and sets, against a scratch copy of the project's files (the real project is only read).
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const hb = require("../hyperborea");
const terrain = require("../terrain");

const REAL = path.resolve(__dirname, "../../../Derelict_Empires_Hyperborea/Derelict_Empires");
let n = 0;
const ok = (m) => { n++; console.log("ok  " + m); };
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) { const a = path.join(from, e.name), b = path.join(to, e.name); if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b); }
}

if (!fs.existsSync(REAL)) { console.log("skipped: no Hyperborea project at " + REAL); process.exit(0); }
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr-terr-"));
try {
  const proj = path.join(root, "Proj"), A = path.join(proj, "Content", "assets"), realA = path.join(REAL, "Content", "assets");
  fs.mkdirSync(A, { recursive: true });
  fs.writeFileSync(path.join(proj, "Proj.hbproject"), "name Proj\n");
  for (const d of [terrain.TERRAIN_DIR, "data/Colony_Management/Resources", terrain.PROFILES_DIR, hb.TYPES_DIR]) copyDir(path.join(realA, d), path.join(A, d));
  const read = (rel) => fs.readFileSync(path.join(A, rel), "utf8"), json = (rel) => hb.splitData(read(rel)).json;
  const T = (id) => `${terrain.TERRAIN_DIR}/DA_Terrain_${id}.hbdata`, P = (id) => `${hb.TYPES_DIR}/${id}_Type.hbdata`;

  const i0 = terrain.info(proj);
  assert.ok(i0.ok && i0.terrains.length >= 15 && i0.sets.length >= 1 && i0.types.length >= 20 && i0.goods.length >= 10);
  assert.deepStrictEqual([...i0.terrains, ...i0.sets].filter((t) => t.error), []);
  const std = i0.sets.find((s) => /_Standard/.test(s.rel)), frozen = i0.types.find((t) => t.rel === P("Frozen"));
  assert.ok(frozen.set && i0.sets.some((s) => s.rel === frozen.set));
  ok(`read: ${i0.terrains.length} types, ${i0.sets.length} set(s), ${i0.types.length} planet types, ${i0.goods.length} raw goods`);

  // saved with nothing changed: every file stays byte for byte as the editor wrote it
  for (const t of i0.terrains) { const b = read(t.rel), r = terrain.saveType(proj, { rel: t.rel, fields: t.fields }); assert.ok(!r.changed && read(t.rel) === b, t.rel); }
  const stdText = read(std.rel);
  terrain.saveSet(proj, { rel: std.rel, entries: std.entries });
  assert.strictEqual(read(std.rel), stdText);
  ok("an unchanged save writes the same bytes");

  // one field changed: nothing else in the file is
  const plains = read(T("Plains"));
  terrain.saveType(proj, { rel: T("Plains"), fields: Object.assign({}, i0.terrains.find((t) => t.id === "Plains").fields, { CombatWidth: 95 }) });
  assert.strictEqual(read(T("Plains")), plains.replace('"CombatWidth": 90', '"CombatWidth": 95'));
  ok("an edit changes only its field");

  // a new type: copied, edited, its ground and colour beside the project, not in the game's file
  const made = terrain.saveType(proj, { name: "Ice Sheet", from: T("Plains") });
  assert.strictEqual(made.rel, T("IceSheet"));
  const ore = "data/Colony_Management/Resources/DA_Resource_Water.hbdata";
  terrain.saveType(proj, { rel: made.rel, ground: "Snow", color: "#DDEEFF", fields: { Description: 'Glacier — "blue" ice\nand $& firn', Buildable: false, RgoLevelFactor: 0.5, BuildingTags: ["cold", "flat"], Goods: [{ Resource: ore, Weight: 2 }] } });
  const ice = json(made.rel);
  assert.deepStrictEqual(Object.keys(ice), Object.keys(json(T("Plains"))), "the game's fields, in its order");
  assert.ok(ice.Id === "IceSheet" && ice.Name === "Ice Sheet" && ice.Description === 'Glacier — "blue" ice\nand $& firn' && ice.Buildable === false && ice.CombatWidth === 95);
  assert.deepStrictEqual([ice.Goods, ice.BuildingTags], [[{ Resource: ore, Weight: 2 }], ["cold", "flat"]]);
  const t1 = terrain.info(proj).terrains.find((t) => t.rel === made.rel);
  assert.ok(t1.ground === "Snow" && t1.color === "#ddeeff" && fs.existsSync(path.join(proj, terrain.SIDE_FILE)));
  assert.throws(() => terrain.saveType(proj, { name: "icesheet" }), (e) => e.code === "EXISTS");
  for (const bad of [{ CombatWidth: -1 }, { OtherGoods: "" }, { Name: " " }]) assert.throws(() => terrain.saveType(proj, { rel: made.rel, fields: bad }));
  ok("new type: copied, edited, refused when it exists or a value is bad");

  // a new set, for planet types that share one profile: that profile isn't touched, and both move to the same new one
  const set = terrain.saveSet(proj, { name: "Ice World", entries: [{ terrain: made.rel, weight: 14 }, { terrain: T("Mountain"), weight: 10 }, { terrain: T("Hills"), weight: 0 }] }).rel;
  assert.deepStrictEqual(json(set).Terrains, [{ Terrain: made.rel, Weight: 14 }, { Terrain: T("Mountain"), Weight: 10 }]);
  assert.throws(() => terrain.saveSet(proj, { rel: set, entries: [] }));
  const shared = read(frozen.profile), frozenText = read(P("Frozen"));
  const d1 = terrain.assign(proj, [{ type: P("Frozen"), set }, { type: P("Tundra"), set }]);
  assert.ok(d1[0].made && !d1[1].made && d1[0].profile === d1[1].profile);
  assert.strictEqual(read(frozen.profile), shared);
  assert.strictEqual(read(P("Frozen")), frozenText.replace(`"ProvinceProfile": "${frozen.profile}"`, `"ProvinceProfile": "${d1[0].profile}"`));
  assert.deepStrictEqual(json(d1[0].profile), Object.assign(json(frozen.profile), { TerrainSet: set }));
  const i1 = terrain.info(proj);
  assert.deepStrictEqual(i1.types.filter((t) => t.set === set).map((t) => t.rel), [P("Frozen"), P("Tundra")]);
  assert.strictEqual(terrain.assign(proj, [{ type: P("Frozen"), set }]).length, 0, "again: nothing to do");
  assert.strictEqual(terrain.assign(proj, [{ type: P("Tundra"), set: frozen.set }])[0].profile, frozen.profile, "back: the shared profile again");
  const arid = read(P("Arid"));
  assert.throws(() => terrain.assign(proj, [{ type: P("Arid"), set }, { type: P("Nope"), set }]));
  assert.strictEqual(read(P("Arid")), arid, "a bad row: none of them is written");
  ok("sets for planet types, without touching the others");

  // deleting: refused while used
  assert.throws(() => terrain.remove(proj, made.rel), /still used by DA_TileTerrainSet_Ice_World/);
  assert.throws(() => terrain.remove(proj, set), /still used by Provinces_Ice_World/);
  assert.throws(() => terrain.remove(proj, P("Arid")));
  const spare = terrain.saveSet(proj, { name: "Spare", entries: [{ terrain: T("Hills"), weight: 1 }] }).rel;
  fs.writeFileSync(path.join(A, spare + ".hbid"), "id 1\n");
  terrain.remove(proj, spare);
  assert.ok(!fs.existsSync(path.join(A, spare)) && !fs.existsSync(path.join(A, spare + ".hbid")));
  const bk = path.join(proj, "Saved", "PlanetStudio", "backups"), b0 = path.join(bk, fs.readdirSync(bk)[0]);
  assert.strictEqual(fs.readFileSync(path.join(b0, T("Plains")), "utf8"), plains);
  assert.ok(fs.existsSync(path.join(b0, spare)));
  ok("delete: refused while used; backups taken");

  // the editor's line ends and its asset ID comments stay
  const crlf = (plains.trimEnd() + "\n\n# ---- Asset IDs ----\n# asset 6d0dcf3b8ae4ea09 \"a/B.hbdata\"\n").replace(/\n/g, "\r\n");
  fs.writeFileSync(path.join(A, T("Plains")), crlf);
  terrain.saveType(proj, { rel: T("Plains"), fields: { Goods: [] } });
  const after = read(T("Plains"));
  assert.ok(!/[^\r]\n/.test(after) && after.endsWith('"a/B.hbdata"\r\n') && hb.splitData(after).json.Goods.length === 0);
  ok("line ends and asset ID comments kept");

  const png = path.join(root, "My Ice.png"); fs.writeFileSync(png, "x");
  const ic = terrain.addIcon(proj, png).rel;
  assert.ok(/Terrain_Images\/My_Ice\.png$/.test(ic) && terrain.addIcon(proj, png).rel === ic && terrain.addIcon(proj, path.join(A, ic)).rel === ic);
  ok("pictures are copied in once");
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(`\nterrain: ${n} checks passed`);

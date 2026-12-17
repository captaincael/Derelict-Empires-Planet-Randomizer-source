// Talks to the MCP server running inside the Unreal Editor (Streamable HTTP, JSON-RPC): a port of the Go
// randomizer's ue.go. "Send to UE5" exports, then has the editor import the textures and make MI_<Name>.
"use strict";

const pyStr = (s) => JSON.stringify(String(s));

async function mcpCall(port, sid, id, method, params) {
  let resp;
  try {
    resp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
  } catch (e) {
    throw new Error(`Unreal Editor not reachable on port ${port} (is the editor open with the MCP plugin running?)`);
  }
  const raw = await resp.text();
  sid = resp.headers.get("Mcp-Session-Id") || sid;
  if (resp.status >= 300) throw new Error(`HTTP ${resp.status}: ${raw.trim()}`);
  let txt = raw.trim();
  if (txt.startsWith("event:") || txt.startsWith("data:")) { // SSE framing
    let last = "";
    for (const ln of txt.split("\n")) if (ln.startsWith("data:")) last = ln.slice(5).trim();
    txt = last;
  }
  let out;
  try { out = JSON.parse(txt); } catch (e) { throw new Error("bad response from Unreal: " + txt.slice(0, 200)); }
  if (out.error) throw new Error(typeof out.error === "string" ? out.error : JSON.stringify(out.error));
  return { out, sid };
}

// runs Python in the editor and returns what it printed
async function uePython(port, code) {
  if (!(port > 0)) port = 51285;
  const { sid } = await mcpCall(port, "", 1, "initialize", {
    protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "planet-texture-randomizer", version: "6" } });
  const { out } = await mcpCall(port, sid, 2, "tools/call", { name: "python_execute", arguments: { code, quiet: true } });
  const r = out.result || {};
  const text = (r.content || []).map((c) => (c && typeof c.text === "string" ? c.text : "")).join("");
  if (r.isError) throw new Error(text);
  const st = /<execute-result status="([^"]+)"/.exec(text);
  if (st && st[1] !== "success") throw new Error(text);
  const logs = /<logs>\s*([\s\S]*?)\s*<\/logs>/.exec(text);
  if (logs) return logs[1].replace(/\r/g, "").trim();
  return text.trim();
}

const STATUS_PY = `import unreal
print(unreal.Paths.get_base_filename(unreal.Paths.get_project_file_path()) + "  |  UE " + unreal.SystemLibrary.get_engine_version().split("-")[0])`;

const IMPORT_PY = `
import unreal, json
files = json.loads(FILES_JSON)
cfg = json.loads(CFG_JSON)
dest = cfg["dest"]
tools = unreal.AssetToolsHelpers.get_asset_tools()
eal = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary
keys = [k for k in ["basecolor", "normal", "ORM", "Emissive"] if k in files]
tasks = []
for k in keys:
    t = unreal.AssetImportTask()
    t.set_editor_property("filename", files[k])
    t.set_editor_property("destination_path", dest)
    t.set_editor_property("replace_existing", True)
    t.set_editor_property("automated", True)
    t.set_editor_property("save", False)
    tasks.append(t)
tools.import_asset_tasks(tasks)
tex = {}
for k, t in zip(keys, tasks):
    paths = t.get_editor_property("imported_object_paths")
    if not paths:
        raise RuntimeError("Import failed for " + files[k])
    a = unreal.load_asset(paths[0])
    if k == "normal":
        a.set_editor_property("srgb", False)
        a.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
    elif k == "ORM":
        a.set_editor_property("srgb", False)
        a.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_MASKS)
    else:
        a.set_editor_property("srgb", True)
    eal.save_loaded_asset(a, False)
    tex[k] = a
mi_name = "MI_" + cfg["name"]
mi_path = dest + "/" + mi_name
if eal.does_asset_exist(mi_path):
    mi = unreal.load_asset(mi_path)
else:
    mi = tools.create_asset(mi_name, dest, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
master = unreal.load_asset(cfg["master"])
if master is None:
    raise RuntimeError("Master material not found: " + cfg["master"])
mel.set_material_instance_parent(mi, master)
for param, k in [("Color", "basecolor"), ("Normals", "normal"), ("ORM", "ORM"), ("Emissive", "Emissive")]:
    if k in tex:
        mel.set_material_instance_texture_parameter_value(mi, param, tex[k])
mel.update_material_instance(mi)
eal.save_loaded_asset(mi, False)
applied = []
if cfg.get("apply"):
    for actor in unreal.EditorLevelLibrary.get_selected_level_actors():
        n = 0
        for c in actor.get_components_by_class(unreal.MeshComponent):
            c.set_material(0, mi)
            n += 1
        if n:
            applied.append(actor.get_actor_label())
print(json.dumps({"mi": mi.get_path_name().split(".")[0], "applied": applied}))
`;

function importCode(files, cfg) {
  return "FILES_JSON = " + pyStr(JSON.stringify(files)) + "\nCFG_JSON = " + pyStr(JSON.stringify(cfg)) + "\n" + IMPORT_PY;
}

module.exports = { uePython, STATUS_PY, importCode };

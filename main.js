// Electron main process: Derelict Empires Planet Randomizer.
// The generator runs on worker threads here (engine/pool.js); the window asks for everything through one IPC
// call, by the old Go server's endpoint names (api.js).
//   --project "<Hyperborea project folder>"   (the Hyperborea editor's HyBrazil entry passes ${project})
//   a _params.json on the command line is opened
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const { Pool } = require("./engine/pool");
const { createApi } = require("./api");

// Tests run with their own profile so they never touch the user's.
if (process.env.PR_USER_DATA) app.setPath("userData", process.env.PR_USER_DATA);

const argv = process.argv.slice(app.isPackaged ? 1 : 2);
const argProject = (() => { const i = argv.indexOf("--project"); return i >= 0 ? argv[i + 1] : null; })();
const argParams = argv.find((a) => /\.json$/i.test(a) && fs.existsSync(a)) || null;

const settingsFile = path.join(app.getPath("userData"), "settings.json");
let settings = {};
try { settings = JSON.parse(fs.readFileSync(settingsFile, "utf8")); } catch (e) { settings = {}; }
if (argProject) settings.project = argProject;
settings.version = app.getVersion();
const saveSettings = () => { try { fs.mkdirSync(path.dirname(settingsFile), { recursive: true }); fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch (e) { /* read-only profile */ } };

const pool = new Pool();
const api = createApi({ pool, settings, saveSettings, appDir: __dirname, openPath: (p) => shell.openPath(p), log: (m) => console.log(m) });

let win;
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on("second-instance", (_e, args) => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const f = args.slice(1).find((a) => /\.json$/i.test(a) && fs.existsSync(a));
  if (f) win.webContents.send("openParams", { path: f, text: fs.readFileSync(f, "utf8") });
});

ipcMain.handle("api", async (_e, route, body) => {
  try { return await api.call(route, body); }
  catch (err) { return { __error: err.message, __code: err.code || "" }; }
});
ipcMain.handle("pickFolder", async (_e, o = {}) => {
  const r = await dialog.showOpenDialog(win, { title: o.title || "Choose a folder", defaultPath: o.defaultPath || undefined, properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("pickFile", async (_e, o = {}) => {
  const r = await dialog.showOpenDialog(win, { title: o.title || "Open", defaultPath: o.defaultPath || undefined, filters: o.filters || [], properties: ["openFile"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("saveFile", async (_e, o = {}) => {
  const r = await dialog.showSaveDialog(win, { title: o.title || "Save", defaultPath: o.defaultPath || undefined, filters: o.filters || [] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle("readText", (_e, p) => { try { return { path: p, text: fs.readFileSync(p, "utf8") }; } catch (err) { return { __error: err.message }; } });
ipcMain.handle("confirm", (_e, o) => dialog.showMessageBoxSync(win, { type: o.type || "question", buttons: o.buttons || ["OK", "Cancel"], defaultId: 0, cancelId: (o.buttons || ["OK", "Cancel"]).length - 1, title: o.title || "Planet Randomizer", message: o.message, detail: o.detail || "" }));
ipcMain.handle("argParams", () => (argParams ? { path: argParams, text: fs.readFileSync(argParams, "utf8") } : null));

function create() {
  win = new BrowserWindow({
    width: 1680, height: 1000, minWidth: 1180, minHeight: 700,
    backgroundColor: "#0c0e12", title: "Derelict Empires Planet Randomizer",
    icon: path.join(__dirname, "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Window", submenu: [{ role: "reload", accelerator: "F5" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "quit" }] },
  ]));
  win.loadFile(path.join(__dirname, "app", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
}

app.whenReady().then(() => { if (gotLock) create(); });
app.on("window-all-closed", () => { pool.close(); app.quit(); });

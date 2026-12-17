// The window's only door to the main process.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("native", {
  api: (route, body) => ipcRenderer.invoke("api", route, body),
  pickFolder: (o) => ipcRenderer.invoke("pickFolder", o),
  pickFile: (o) => ipcRenderer.invoke("pickFile", o),
  saveFile: (o) => ipcRenderer.invoke("saveFile", o),
  readText: (p) => ipcRenderer.invoke("readText", p),
  confirm: (o) => ipcRenderer.invoke("confirm", o),
  argParams: () => ipcRenderer.invoke("argParams"),
  onOpenParams: (fn) => ipcRenderer.on("openParams", (_e, d) => fn(d)),
});

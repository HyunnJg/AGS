const { contextBridge, ipcRenderer } = require("electron");

// The main process adds the real credential only to the workbench's own requests.
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("agsDesktop", {
    restore: () => ipcRenderer.sendSync("ags:restore"),
    save: state => ipcRenderer.sendSync("ags:save", state),
  });
}

const { contextBridge, ipcRenderer } = require("electron");

// The main process adds the real credential only to the workbench's own requests.
if (process.isMainFrame) {
  // One write during a real click (including keyboard activation) on an AGS copy button.
  let copyClick;
  window.addEventListener("click", event => {
    if (event.isTrusted && event.target.closest?.("button[data-ags-copy]")) copyClick = event;
  }, true);
  contextBridge.exposeInMainWorld("agsDesktop", {
    copyText: text => {
      if (!copyClick?.eventPhase) return false;
      copyClick = undefined;
      return ipcRenderer.invoke("ags:copy-text", text);
    },
    restore: () => ipcRenderer.sendSync("ags:restore"),
    save: state => ipcRenderer.sendSync("ags:save", state),
  });
}

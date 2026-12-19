const { contextBridge, ipcRenderer, webUtils } = require("electron");

// The main process adds the real credential only to the workbench's own requests.
if (process.isMainFrame) {
  // One write during a real click (including keyboard activation) on an AGS copy button.
  let copyClick;
  window.addEventListener("click", event => {
    if (event.isTrusted && event.target.closest?.("button[data-ags-copy]")) copyClick = event;
    const action = event.target.closest?.("button[data-ags-backup]:enabled")?.dataset.agsBackup;
    if (event.isTrusted && (action === "export" || action === "restore" || action === "reopen")) {
      ipcRenderer.send("ags:workspace-backup", action);
    }
  }, true);
  // The palette keeps keyboard focus on its search input, not on the selected option.
  window.addEventListener("keydown", event => {
    if (event.isTrusted && event.key === "Enter" && !event.repeat && !event.isComposing && event.keyCode !== 229 &&
        event.target.matches?.('.command-palette input[role="combobox"][data-ags-backup="reopen"]:enabled')) {
      ipcRenderer.send("ags:workspace-backup", "reopen");
    }
  }, true);
  // Only the real, single-item drop currently being dispatched to the composer.
  let drop;
  window.addEventListener("drop", event => {
    if (event.isTrusted && event.dataTransfer?.files.length === 1 && event.target.closest?.(".composer form")) {
      drop = event;
      setTimeout(() => { if (drop === event) drop = undefined; }, 0);
    }
  }, true);
  contextBridge.exposeInMainWorld("agsDesktop", {
    droppedPath: () => {
      if (!drop?.eventPhase) return "";
      const file = drop.dataTransfer.files[0];
      drop = undefined;
      return file ? webUtils.getPathForFile(file) : "";
    },
    copyText: text => {
      if (!copyClick?.eventPhase) return false;
      copyClick = undefined;
      return ipcRenderer.invoke("ags:copy-text", text);
    },
    restore: () => ipcRenderer.sendSync("ags:restore"),
    save: state => ipcRenderer.sendSync("ags:save", state),
  });
}

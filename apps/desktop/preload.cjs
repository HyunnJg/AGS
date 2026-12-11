const { contextBridge } = require("electron");

// The main process adds the real credential only to the workbench's own requests.
contextBridge.exposeInMainWorld("agsDesktop", true);

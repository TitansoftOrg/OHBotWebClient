// The tab strip's only way to the main process: the tabs and the address bar's state in, the user's clicks and
// typed addresses out (value: a tab's new place, or the typed text).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tabs", {
    onChange: callback => ipcRenderer.on("ohwc-tabs", (event, state) => callback(state)),
    onFocusAddress: callback => ipcRenderer.on("ohwc-address", () => callback()),
    send: (action, id, value) => ipcRenderer.send("ohwc-tabs", { action, id, value })
});

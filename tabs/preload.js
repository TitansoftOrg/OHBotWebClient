// The tab strip's only way to the main process: the tabs and the address bar's state in, the bookmarks bar in, the
// texts in the browser's language in, the user's clicks and typed addresses out (value: a tab's new place, the typed
// text, how a bookmark opens, or the bookmarks that don't fit on the bar).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tabs", {
    onChange: callback => ipcRenderer.on("ohwc-tabs", (event, state) => callback(state)),
    onBookmarks: callback => ipcRenderer.on("ohwc-bookmarks", (event, data) => callback(data)),
    onTexts: callback => ipcRenderer.on("ohwc-texts", (event, message) => callback(message)),
    onFocusAddress: callback => ipcRenderer.on("ohwc-address", () => callback()),
    send: (action, id, value) => ipcRenderer.send("ohwc-tabs", { action, id, value })
});

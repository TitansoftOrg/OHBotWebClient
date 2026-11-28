// The find box's only way to the main process: what to look for out (value: { text, forward, next }), the matches
// and the texts in the browser's language in.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("finder", {
    onOpen: callback => ipcRenderer.on("ohwc-find-open", (event, text) => callback(text)),
    onResult: callback => ipcRenderer.on("ohwc-find-result", (event, result) => callback(result)),
    onTexts: callback => ipcRenderer.on("ohwc-find-texts", (event, message) => callback(message)),
    send: (action, value) => ipcRenderer.send("ohwc-find", { action, value })
});

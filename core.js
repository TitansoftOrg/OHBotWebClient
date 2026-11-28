const { app, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const settings = require("electron-settings");
const defaultSettings = require("./defaultSettings.json");
const i18n = require("./i18n");

class Core {
    constructor(launch) {
        return (async () => {
            this.app = app;
            this.ppapi_flash_path = null;

            // Every game account gets its own profile - window places, cache, Flash's local storage - so two
            // accounts can be open side by side without sharing anything.
            if (launch && launch.profile) {
                this.app.setPath("userData", path.join(this.app.getPath("appData"), "OH Bot Web Client", "profiles", launch.profile));
            }

            this.ppapi();

            this.settings();

            if (!settings.getSync().Settings.HardwareAcceleration) {
                this.app.disableHardwareAcceleration();
            }

            // The browser language picked from the logo's menu, for Chromium's own texts; only before it starts.
            i18n.applyToChromium();

            Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: "File", submenu: [{ role: "reload" }, { role: "close" }] }]));

            await this.app.whenReady();

            // https://github.com/advisories/GHSA-3p22-ghq8-v749
            this.app.on("web-contents-created", (event, webContents) => {
                webContents.on("select-bluetooth-device", (event, devices, callback) => {
                    event.preventDefault();
                    callback("");
                });
            });

            return this;
        })();
    }

    // The package ships its platform's Flash plugin (resources/flash): the Windows dll, or since 2026-11-22 the
    // Linux .so in the AppImage. A source checkout keeps it in ./flash.
    ppapi() {
        const plugin = { win32: "pepflashplayer.dll", linux: "libpepflashplayer.so" }[process.platform];
        if (!plugin) {
            return;
        }

        this.ppapi_flash_path = path.join(this.app.getAppPath(), "../flash/" + plugin);
        if (!fs.existsSync(this.ppapi_flash_path)) {
            this.ppapi_flash_path = path.join(this.app.getAppPath(), "./flash/" + plugin);
        }

        this.app.commandLine.appendSwitch("ppapi-flash-path", this.ppapi_flash_path);
    }

    settings() {
        settings.configure({
            atomicSave: true,
            fileName: "settings.json",
            prettify: true
        });

        if (!settings.getSync().check) {
            settings.setSync(defaultSettings);
        } else {
            let backup = settings.getSync();

            const isObject = x => Object(x) === x;

            const merge = (left = {}, right = {}) =>
                Object.entries(right)
                .reduce((acc, [k, v]) =>
                    isObject(v) && isObject(left[k]) ? { ...acc, [k]: merge(left[k], v) } : { ...acc, [k]: v }, left
                );

            settings.setSync(merge(defaultSettings, backup));
        }
    }
}

module.exports = Core;

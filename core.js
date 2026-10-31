const { app, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const settings = require("electron-settings");
const defaultSettings = require("./defaultSettings.json");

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

    // The setup ships the Windows Flash plugin only (resources/flash); a source checkout keeps it in ./flash.
    ppapi() {
        if (process.platform !== "win32") {
            return;
        }

        this.ppapi_flash_path = path.join(this.app.getAppPath(), "../flash/pepflashplayer.dll");
        if (!fs.existsSync(this.ppapi_flash_path)) {
            this.ppapi_flash_path = path.join(this.app.getAppPath(), "./flash/pepflashplayer.dll");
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

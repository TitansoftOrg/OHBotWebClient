const { nativeTheme, shell } = require("electron");
const settings = require("electron-settings");
const contextmenu = require("electron-context-menu");
const { LANGUAGES } = require("./gameLanguage");

// The right-click menu of one tab. Everything acts on that tab's page; full screen on the window around it.
// The client opens links in a tab of its own (actions.openTab), keeps the game's language (actions.gameLanguage,
// actions.setGameLanguage) and owns the developer tools (actions.inspect, actions.toggleDevTools), so the keys and
// the menu do the same thing.
function contextMenu(view, window, actions) {
    const icon = name => `${__dirname}/contextMenu/${name}${nativeTheme.shouldUseDarkColors ? "" : "_dark"}.png`;
    const page = view.webContents;

    contextmenu({
        window: view,
        shouldShowMenu: (event, params) => params.pageURL.split(":")[0] !== "file",
        prepend: (defaultActions, params) => [{
                label: "Open link in new tab",
                visible: isWebLink(params.linkURL),
                click: () => actions.openTab(params.linkURL)
            },
            {
                label: "Open link in system browser",
                visible: isWebLink(params.linkURL),
                click: () => shell.openExternal(params.linkURL)
            },
            { type: "separator", visible: isWebLink(params.linkURL) },
            {
                label: "Back",
                icon: icon("back"),
                enabled: page.canGoBack(),
                click: () => page.goBack()
            },
            {
                label: "Forward",
                icon: icon("forward"),
                enabled: page.canGoForward(),
                click: () => page.goForward()
            },
            {
                label: "Refresh",
                accelerator: "CmdOrCtrl+F5",
                icon: icon("refresh"),
                click: () => page.reload()
            },
            {
                label: "Full Screen",
                accelerator: "F11",
                icon: icon("fullscreen"),
                visible: !window.isFullScreen(),
                click: () => window.setFullScreen(true)
            },
            {
                label: "Full Screen",
                accelerator: "F11",
                icon: icon("fullscreen_exit"),
                visible: window.isFullScreen(),
                click: () => window.setFullScreen(false)
            },
            { type: "separator" },
            {
                label: "Normal zoom",
                accelerator: "CmdOrCtrl+num0",
                icon: icon("resetZoom"),
                click: () => page.zoomLevel = 0
            },
            {
                label: "Zoom In",
                accelerator: "CmdOrCtrl+numadd",
                icon: icon("zoomIn"),
                click: () => page.zoomLevel += 0.5
            },
            {
                label: "Zoom Out",
                accelerator: "CmdOrCtrl+numsub",
                icon: icon("zoomOut"),
                click: () => page.zoomLevel -= 0.5
            }
        ],
        append: (defaultActions, params) => [
            { type: "separator" },
            {
                label: "Game language",
                submenu: LANGUAGES.map(language => ({
                    label: language.name,
                    type: "radio",
                    checked: language.code === actions.gameLanguage(),
                    click: () => actions.setGameLanguage(language.code)
                }))
            },
            { type: "separator" },
            {
                label: "Inspect",
                accelerator: "CmdOrCtrl+Shift+I",
                click: () => actions.inspect(params.x, params.y)
            },
            {
                label: "Developer Tools",
                accelerator: "F12",
                click: () => actions.toggleDevTools()
            }
        ],
        showSelectAll: true,
        showLookUpSelection: false,
        showCopyImage: true,
        showCopyImageAddress: true,
        showSaveImage: false,
        showSaveImageAs: true,
        showSaveLinkAs: false,
        showServices: false,
        showSearchWithGoogle: false,
        showInspectElement: false
    });
}

function isWebLink(link) {
    return typeof link === "string" && /^https?:\/\//i.test(link);
}

// The window opens where and as large as it was last left.
function settingsWindow(window, type) {
    if (settings.getSync()[type].max) {
        window.maximize();
    }

    window.on("maximize", () => {
        let backup = settings.getSync();
        backup[type].max = true;
        settings.setSync(backup);
    });

    window.on("unmaximize", () => {
        let backup = settings.getSync();
        backup[type].max = false;
        settings.setSync(backup);
    });

    window.on("resize", () => {
        let backup = settings.getSync();
        let size = window.getSize();
        backup[type].width = size[0];
        backup[type].height = size[1];

        settings.setSync(backup);
    });

    window.on("move", (data) => {
        let backup = settings.getSync();
        let pos = data.sender.getBounds();
        backup[type].x = pos.x;
        backup[type].y = pos.y;

        settings.setSync(backup);
    });
}

module.exports = {
    contextMenu,
    settingsWindow
};

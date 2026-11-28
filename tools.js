const { clipboard, dialog, Menu, shell } = require("electron");
const settings = require("electron-settings");
const { LANGUAGES } = require("./gameLanguage");

// How much of the picked text the "Search Google for" line shows, as Chrome cuts it.
const SEARCH_LABEL_LENGTH = 32;

// The right-click menu of one tab, built for what was clicked, as in Chrome: picked text (copy, search Google, go to
// the address it is), a link (new tab, system browser, save, copy its address), an image or a video, a text field
// (spelling, undo, cut, paste) and the page itself (back, forward, reload, save, print, zoom, game language, page
// source). Inspect closes every one. Everything acts on that tab's page; full screen on the window around it. The
// client opens links in a tab of its own (actions.openTab), keeps the game's language (actions.gameLanguage,
// actions.setGameLanguage), owns the developer tools (actions.inspect), so the keys and the menu do the same thing, and
// gives the texts in the browser's language (actions.texts, i18n.js), asked for on every click as it can change.
function contextMenu(view, window, actions) {
    const page = view.webContents;

    page.on("context-menu", (event, params) => {
        const t = actions.texts();
        // The browser's own pages, and Flash, which shows its own menu.
        if (params.pageURL.split(":")[0] === "file" || params.mediaType === "plugin") {
            return;
        }

        const sections = params.isEditable
            ? [editSection(page, params, t), searchSection(params, actions, t)]
            : [linkSection(page, params, actions, t), mediaSection(page, params, actions, t), selectionSection(page, params, actions, t)];
        if (sections.every(section => section.length === 0)) {
            sections.push(...pageSections(page, window, params, actions, t));
        }

        sections.push([{ label: t("inspect"), accelerator: "CmdOrCtrl+Shift+I", click: () => actions.inspect(params.x, params.y) }]);

        const template = [];
        for (const section of sections.filter(s => s.some(item => item.visible !== false))) {
            if (template.length > 0) {
                template.push({ type: "separator" });
            }

            template.push(...section);
        }

        if (!window.isDestroyed()) {
            Menu.buildFromTemplate(template).popup({ window });
        }
    });
}

function linkSection(page, params, actions, t) {
    const link = params.linkURL;
    if (!isWebLink(link)) {
        return [];
    }

    return [
        { label: t("openLinkInNewTab"), click: () => actions.openTab(link) },
        { label: t("openLinkInSystemBrowser"), click: () => shell.openExternal(link) },
        { type: "separator" },
        { label: t("saveLinkAs"), click: () => page.downloadURL(link) },
        { label: t("copyLinkAddress"), click: () => clipboard.writeText(link) }
    ];
}

// An image, a video or a sound under the pointer (one inside a link gets both menus, as in Chrome).
function mediaSection(page, params, actions, t) {
    const source = params.srcURL;
    const kind = { image: "Image", video: "Video", audio: "Audio" }[params.mediaType];
    if (!kind || !source) {
        return [];
    }

    const items = [
        { label: t(`open${kind}InNewTab`), visible: isWebLink(source), click: () => actions.openTab(source) },
        { label: t(`save${kind}As`), click: () => page.downloadURL(source) }
    ];
    if (kind === "Image") {
        items.push({ label: t("copyImage"), click: () => page.copyImageAt(params.x, params.y) });
    }

    items.push({ label: t(`copy${kind}Address`), visible: !source.startsWith("data:"), click: () => clipboard.writeText(source) });
    return items;
}

function selectionSection(page, params, actions, t) {
    if (!params.selectionText.trim()) {
        return [];
    }

    return [
        { label: t("copy"), accelerator: "CmdOrCtrl+C", click: () => page.copy() },
        ...searchSection(params, actions, t),
        { label: t("print"), click: () => page.print() }
    ];
}

// Picked text: a Google search for it in a new tab, and the address it is, when it is one.
function searchSection(params, actions, t) {
    const text = params.selectionText.trim();
    if (!text) {
        return [];
    }

    const items = [{
        label: t("searchGoogle", menuText(shorten(text))),
        click: () => actions.openTab(`https://www.google.com/search?q=${encodeURIComponent(text)}`)
    }];
    const address = addressIn(text);
    if (address) {
        items.push({ label: t("goTo", menuText(shorten(address))), click: () => actions.openTab(address) });
    }

    return items;
}

// A text field: the spelling suggestions first, then what Chrome offers there; each one only when it can be done.
function editSection(page, params, t) {
    const flags = params.editFlags || {};
    const items = [];
    const word = params.misspelledWord;
    if (word) {
        const suggestions = (params.dictionarySuggestions || []).slice(0, 5);
        for (const suggestion of suggestions) {
            items.push({ label: menuText(suggestion), click: () => page.replaceMisspelling(suggestion) });
        }

        if (suggestions.length === 0) {
            items.push({ label: t("noSpellingSuggestions"), enabled: false });
        }

        items.push({ label: t("addToDictionary"), click: () => page.session.addWordToSpellCheckerDictionary(word) });
        items.push({ type: "separator" });
    }

    items.push(
        { label: t("undo"), accelerator: "CmdOrCtrl+Z", enabled: !!flags.canUndo, click: () => page.undo() },
        { label: t("redo"), accelerator: "CmdOrCtrl+Shift+Z", enabled: !!flags.canRedo, click: () => page.redo() },
        { type: "separator" },
        { label: t("cut"), accelerator: "CmdOrCtrl+X", enabled: !!flags.canCut, click: () => page.cut() },
        { label: t("copy"), accelerator: "CmdOrCtrl+C", enabled: !!flags.canCopy, click: () => page.copy() },
        { label: t("paste"), accelerator: "CmdOrCtrl+V", enabled: !!flags.canPaste, click: () => page.paste() },
        { label: t("pastePlainText"), accelerator: "CmdOrCtrl+Shift+V", enabled: !!flags.canPaste, click: () => page.pasteAndMatchStyle() },
        { label: t("delete"), enabled: !!flags.canDelete, click: () => page.delete() },
        { type: "separator" },
        { label: t("selectAll"), accelerator: "CmdOrCtrl+A", enabled: flags.canSelectAll !== false, click: () => page.selectAll() }
    );
    return items;
}

// A click on nothing in particular: the page's own menu.
function pageSections(page, window, params, actions, t) {
    return [
        [
            { label: t("back"), accelerator: "Alt+Left", enabled: page.canGoBack(), click: () => page.goBack() },
            { label: t("forward"), accelerator: "Alt+Right", enabled: page.canGoForward(), click: () => page.goForward() },
            { label: t("reload"), accelerator: "CmdOrCtrl+F5", click: () => page.reload() }
        ],
        [
            { label: t("saveAs"), click: () => savePage(page, window, t) },
            { label: t("print"), click: () => page.print() },
            { label: t("selectAll"), click: () => page.selectAll() }
        ],
        [
            {
                label: window.isFullScreen() ? t("exitFullScreen") : t("fullScreen"),
                accelerator: "F11",
                click: () => window.setFullScreen(!window.isFullScreen())
            },
            { label: t("zoomIn"), accelerator: "CmdOrCtrl+Plus", click: () => page.zoomLevel += 0.5 },
            { label: t("zoomOut"), accelerator: "CmdOrCtrl+-", click: () => page.zoomLevel -= 0.5 },
            { label: t("resetZoom"), accelerator: "CmdOrCtrl+num0", enabled: page.zoomLevel !== 0, click: () => page.zoomLevel = 0 }
        ],
        [
            {
                label: t("gameLanguage"),
                submenu: LANGUAGES.map(language => ({
                    label: language.name,
                    type: "radio",
                    checked: language.code === actions.gameLanguage(),
                    click: () => actions.setGameLanguage(language.code)
                }))
            }
        ],
        [
            { label: t("viewPageSource"), visible: isWebLink(params.pageURL), click: () => actions.openTab(`view-source:${params.pageURL}`) }
        ]
    ];
}

// "Save as": the whole page with its files, under the name the user picks.
async function savePage(page, window, t) {
    const name = (page.getTitle() || "").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 100) || "page";
    const choice = await dialog.showSaveDialog(window, {
        defaultPath: `${name}.html`,
        filters: [{ name: t("webPageComplete"), extensions: ["html", "htm"] }]
    });
    if (choice.canceled || !choice.filePath || page.isDestroyed()) {
        return;
    }

    try {
        await page.savePage(choice.filePath, "HTMLComplete");
    } catch (err) {
        dialog.showErrorBox("OH Bot Web Client", t("saveFailed", err.message));
    }
}

function isWebLink(link) {
    return typeof link === "string" && /^https?:\/\//i.test(link);
}

// The picked text as an address, as Chrome offers "Go to": a web link, or a bare host such as "darkorbit.com/x".
function addressIn(text) {
    if (/\s/.test(text) || text.length > 2048) {
        return null;
    }

    const candidate = /^https?:\/\//i.test(text) ? text
        : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(text) ? `https://${text}`
        : null;
    try {
        return candidate ? new URL(candidate).toString() : null;
    } catch (err) {
        return null;
    }
}

function shorten(text) {
    const flat = text.replace(/\s+/g, " ");
    return flat.length > SEARCH_LABEL_LENGTH ? `${flat.slice(0, SEARCH_LABEL_LENGTH)}…` : flat;
}

// A menu label takes "&" as the mark of its shortcut letter; doubled, it shows as itself.
function menuText(text) {
    return text.replace(/&/g, "&&");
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

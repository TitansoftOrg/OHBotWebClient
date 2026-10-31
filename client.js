const { app, BrowserView, BrowserWindow, dialog, ipcMain, Menu, session, shell } = require("electron");
const path = require("path");
const settings = require("electron-settings");

const gameLanguage = require("./gameLanguage");
const startSocksBridge = require("./socksBridge");
const tools = require("./tools");
const getUserAgent = require("./useragent");

const TITLE = "OH Bot Web Client";

// A wrong proxy password makes Chromium ask again and again; past this many tries the request fails instead.
const MAX_PROXY_LOGINS = 3;

// The tab strip and the address bar over the pages (tabs/bar.html). In full screen the page gets the whole window.
const BAR_HEIGHT = 68;

// What a new tab opens.
const BLANK = "about:blank";

// What every page but the game's sites gets, and those too with the address bar's BP switch off: a current Chrome.
// Not the engine's own version: Chromium 87 (Flash ends with Electron 11) gets Google's old basic page and is turned
// away by many sites.
const CHROME_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

// The game's own sites (the site, the client's files, the board), which get the BigPoint client's agent.
const BIGPOINT_DOMAINS = ["darkorbit.com", "bpsecure.com", "bigpoint.com", "bigpoint.net"];

class Client {
    constructor(core, launch) {
        return (async () => {
            this.core = core;
            this.launch = launch;
            this.tabs = [];
            this.active = null;
            this.nextTabId = 1;

            if (launch && launch.error) {
                dialog.showErrorBox(TITLE, launch.error);
                app.quit();
                return this;
            }

            // Opened by the bot: an in-memory session, so the bot's session id never reaches the disk and nothing
            // of it is left behind when the browser closes. Opened by hand: the normal, kept session.
            this.session = launch ? session.fromPartition(`ohwc-${process.pid}`) : session.defaultSession;

            if (launch && launch.proxy) {
                try {
                    await this.useProxy(launch.proxy);
                } catch (err) {
                    // Never on without it: the site would see the user's own address.
                    dialog.showErrorBox(TITLE, `The proxy can't be used: ${err.message}`);
                    app.quit();
                    return this;
                }
            }

            // The site serves the game page to the official client's agent, so its own sites get it while the
            // address bar's switch is on (every start is); every other site gets a normal Chrome's. Chosen per
            // request: one page loads from both kinds of site.
            this.useragent = await getUserAgent(this.session);
            this.bigpointAgent = true;
            this.session.setUserAgent(CHROME_AGENT);
            this.session.webRequest.onBeforeSendHeaders((details, callback) => {
                const requestHeaders = details.requestHeaders;
                requestHeaders["User-Agent"] = this.agentFor(details.url);
                callback({ requestHeaders });
            });

            if (launch) {
                await this.session.cookies.set({ url: this.origin(), name: "dosid", value: launch.dosid, secure: true });
            }

            app.on("window-all-closed", () => app.quit());

            this.createWindow();

            // The account's start page on the cookie, where the official client lands after its login (29.10.2026
            // capture). The server's root ("/?dosid=") is its logged-out home page whatever the session, so the
            // browser looked logged out there; a session the site refuses here comes back with a loginError.
            // It opens in the game language last picked here, else in the system's (English when the game hasn't it).
            const saved = settings.getSync().Settings.GameLanguage;
            this.language = gameLanguage.isKnown(saved) ? saved : gameLanguage.fromLocale(app.getLocale());
            const start = launch ? `${this.origin()}/indexInternal.es?action=internalStart` : "https://www.darkorbit.com/";
            this.openTab(gameLanguage.withLanguage(start, this.language));

            return this;
        })();
    }

    origin() {
        return `https://${this.launch.server}.darkorbit.com`;
    }

    // Everything the pages load goes out through the bot's proxy, so the site sees one address for both. Chromium
    // can't log in to a SOCKS5 proxy, so one with a username is reached through a bridge on the loopback
    // (socksBridge.js) that logs in for it.
    async useProxy(proxy) {
        if (proxy.type === "socks5" && proxy.username) {
            const port = await startSocksBridge(proxy);
            await this.session.setProxy({ proxyRules: `socks5://127.0.0.1:${port}` });
            return;
        }

        await this.session.setProxy({ proxyRules: `${proxy.type}://${proxy.host}:${proxy.port}` });

        let tries = 0;
        app.on("login", (event, webContents, details, authInfo, callback) => {
            if (!authInfo.isProxy || !proxy.username || tries >= MAX_PROXY_LOGINS) {
                return;
            }

            tries++;
            event.preventDefault();
            callback(proxy.username, proxy.password || "");
        });
    }

    // One window: the tab strip is the window's own page, every site page is a BrowserView under it.
    createWindow() {
        const place = settings.getSync().client;
        this.window = new BrowserWindow({
            width: place.width,
            height: place.height,
            x: place.x,
            y: place.y,
            title: TITLE,
            backgroundColor: "#060a12",
            webPreferences: {
                preload: path.join(__dirname, "tabs", "preload.js"),
                partition: "ohwc-bar",
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                devTools: false
            }
        });

        this.window.setMenuBarVisibility(false);
        this.window.loadFile(path.join(__dirname, "tabs", "bar.html"));
        tools.settingsWindow(this.window, "client");

        for (const name of ["resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
            this.window.on(name, () => this.layout());
        }

        // The page title must not replace the window's.
        this.window.on("page-title-updated", event => event.preventDefault());

        // Clicking the strip focuses it; the tab keys still work there.
        this.window.webContents.on("before-input-event", (event, input) => this.onKey(event, input));

        ipcMain.on("ohwc-tabs", (event, message) => {
            if (this.window.isDestroyed() || event.sender.id !== this.window.webContents.id || !message) {
                return;
            }

            const tab = this.tabs.find(t => t.id === message.id);
            if (message.action === "ready") {
                this.sendTabs();
            } else if (message.action === "select" && tab) {
                this.select(tab);
            } else if (message.action === "close" && tab) {
                this.closeTab(tab);
            } else if (message.action === "move" && tab && Number.isInteger(message.value)) {
                this.moveTab(tab, message.value);
            } else if (message.action === "menu" && tab) {
                this.tabMenu(tab);
            } else if (["back", "forward", "reload", "stop"].includes(message.action)) {
                this.navigate(message.action);
            } else if (message.action === "go" && typeof message.value === "string" && message.value.length <= 8192) {
                this.go(message.value);
            } else if (message.action === "agent") {
                this.setBigpointAgent(!this.bigpointAgent);
            } else if (message.action === "new") {
                this.newTab();
            }
        });
    }

    openTab(url) {
        const view = new BrowserView({
            webPreferences: {
                preload: `${__dirname}/inject/main.js`,
                session: this.session,
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                plugins: true,
                devTools: true
            }
        });
        view.setBackgroundColor("#000000");

        const tab = { id: this.nextTabId++, view, title: "", url, loading: true };
        this.tabs.push(tab);

        const contents = view.webContents;
        contents.setBackgroundThrottling(settings.getSync().Settings.BackgroundThrottling);

        // WebRTC could reveal the real address past the proxy.
        if (this.launch && this.launch.proxy) {
            contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
        }

        tools.contextMenu(view, this.window, {
            openTab: link => this.openLinkInTab(link),
            gameLanguage: () => this.language,
            setGameLanguage: code => this.setGameLanguage(code, contents),
            inspect: (x, y) => inspect(contents, x, y),
            toggleDevTools: () => toggleDevTools(contents)
        });

        contents.on("page-title-updated", (event, title) => {
            tab.title = title;
            this.sendTabs();
        });
        contents.on("did-start-loading", () => {
            tab.loading = true;
            this.sendTabs();
        });
        contents.on("did-stop-loading", () => {
            tab.loading = false;
            this.sendTabs();
        });
        contents.on("did-navigate", (event, link) => {
            tab.url = link;
            this.checkSession(link);
            this.sendTabs();
        });
        // An empty tab is dark like the rest of the browser, not white.
        contents.on("dom-ready", () => {
            if (isBlank(contents.getURL())) {
                contents.insertCSS("html { background: #060a12; }");
            }
        });
        contents.on("did-navigate-in-page", (event, link, isMainFrame) => {
            if (isMainFrame) {
                tab.url = link;
                this.sendTabs();
            }
        });
        contents.on("before-input-event", (event, input) => this.onKey(event, input));

        // The page's own scripts read the agent too (navigator.userAgent), so the tab takes the one its next page's
        // site gets.
        contents.on("did-start-navigation", (event, link, isInPlace, isMainFrame) => {
            if (isMainFrame && !isInPlace) {
                contents.setUserAgent(this.agentFor(link));
            }
        });

        contents.on("new-window", (event, link) => {
            event.preventDefault();
            this.route(link, tab);
        });

        // Logging out on the site would end the bot's game session too: the browser closes instead.
        contents.on("will-navigate", (event, link) => {
            if (this.launch && isLogout(link)) {
                event.preventDefault();
                this.window.close();
            }
        });

        // A crashed page comes back by itself. Not by restarting the program: the launch request is gone by then.
        contents.on("render-process-gone", (event, detailed) => {
            if (detailed.reason === "crashed" && !contents.isDestroyed()) {
                contents.reload();
            }
        });

        contents.setUserAgent(this.agentFor(url));
        contents.loadURL(url);
        this.select(tab);
        return tab;
    }

    // The site's links open the way the official client opens them: the game, the board, the shop and the
    // settings pages in a tab of their own, anything off DarkOrbit in the system browser. Every tab shares the
    // session (the dosid) and the proxy.
    route(link, from) {
        let target;
        try {
            target = new URL(link);
        } catch (err) {
            return;
        }

        const host = target.host.split(".");
        const action = target.search.split("&")[0];
        if (host[1] === "darkorbit") {
            if (isLogout(link)) {
                this.window.close();
            } else if (action === "?action=internalMapRevolution") {
                // One game per browser: a second one would be a second connection on the same account.
                const game = this.tabs.find(t => isGame(t.url));
                game ? this.select(game) : this.openTab(link);
            } else if (host[0].search("board") !== -1 || action === "?action=portal.redirectToBoard"
                || action === "?action=internalPaymentProxy" || target.pathname.split("/")[1] === "p") {
                this.openTab(link);
            } else {
                from.view.webContents.loadURL(link);
            }
        } else if (host[1] === "bpsecure") {
            this.openTab(link);
        } else if (target.protocol === "https:" || target.protocol === "http:") {
            shell.openExternal(link);
        }
    }

    // "Open link in new tab": any web link, but still one game and no logout, as for the site's own links.
    openLinkInTab(link) {
        if (isLogout(link)) {
            return;
        }

        const game = isGame(link) && this.tabs.find(t => isGame(t.url));
        game ? this.select(game) : this.openTab(link);
    }

    // The game's language from the right-click menu: kept for the next start, and the page it was picked on is loaded
    // again with "lang" in its address.
    setGameLanguage(code, contents) {
        if (!gameLanguage.isKnown(code)) {
            return;
        }

        this.language = code;
        const backup = settings.getSync();
        backup.Settings.GameLanguage = code;
        settings.setSync(backup);

        if (!contents.isDestroyed() && contents.getURL()) {
            contents.loadURL(gameLanguage.withLanguage(contents.getURL(), code));
        }
    }

    // The strip's + and Ctrl+T: an empty tab with the address bar ready to type in, as in Chrome.
    newTab() {
        this.openTab(BLANK);
        this.focusAddress();
    }

    // The address bar's back, forward, reload and stop, on the tab being looked at.
    navigate(action) {
        const contents = this.active && this.active.view.webContents;
        if (!contents || contents.isDestroyed()) {
            return;
        }

        if (action === "back" && contents.canGoBack()) {
            contents.goBack();
        } else if (action === "forward" && contents.canGoForward()) {
            contents.goForward();
        } else if (action === "reload") {
            contents.reload();
        } else if (action === "stop") {
            contents.stop();
        }
    }

    // An address typed into the bar opens in the tab being looked at; anything that isn't one is searched for. The
    // rules of the site's own links still hold: no logout (it would end the bot's session) and one game.
    go(text) {
        const link = addressOf(text);
        if (!link || !this.active || (this.launch && isLogout(link))) {
            return;
        }

        const game = isGame(link) && this.tabs.find(t => t !== this.active && isGame(t.url));
        if (game) {
            this.select(game);
            return;
        }

        const contents = this.active.view.webContents;
        contents.loadURL(link);
        contents.focus();
    }

    // The switch at the end of the address bar: whether the game's sites get the BigPoint client's agent. Every
    // request from now on gets the new one; the pages already open keep the one their scripts read until they are
    // loaded again.
    setBigpointAgent(on) {
        this.bigpointAgent = on;
        for (const tab of this.tabs) {
            if (!tab.view.webContents.isDestroyed()) {
                tab.view.webContents.setUserAgent(this.agentFor(tab.url));
            }
        }

        this.sendTabs();
    }

    agentFor(link) {
        return this.bigpointAgent && isBigpoint(link) ? this.useragent : CHROME_AGENT;
    }

    // A tab dragged along the strip lands at this place among the tabs.
    moveTab(tab, index) {
        const from = this.tabs.indexOf(tab);
        const to = Math.max(0, Math.min(index, this.tabs.length - 1));
        if (from < 0 || from === to) {
            this.sendTabs();
            return;
        }

        this.tabs.splice(from, 1);
        this.tabs.splice(to, 0, tab);
        this.sendTabs();
    }

    // Right click on a tab in the strip.
    tabMenu(tab) {
        if (this.window.isDestroyed()) {
            return;
        }

        const contents = tab.view.webContents;
        Menu.buildFromTemplate([
            { label: "Reload", accelerator: "CmdOrCtrl+F5", click: () => contents.reload() },
            // A copy of the game would be a second connection on the same account.
            { label: "Duplicate", enabled: !isGame(tab.url), click: () => this.openTab(contents.getURL() || tab.url) },
            { type: "separator" },
            { label: "Close tab", accelerator: "CmdOrCtrl+W", click: () => this.closeTab(tab) },
            {
                label: "Close other tabs",
                enabled: this.tabs.length > 1,
                click: () => this.tabs.filter(t => t !== tab).forEach(t => this.closeTab(t))
            }
        ]).popup({ window: this.window });
    }

    // The site sends a session it doesn't take back to its home page with a loginError; say so once, so it
    // isn't mistaken for the browser forgetting the login.
    checkSession(link) {
        if (!this.launch || this.sessionWarned) {
            return;
        }

        let code;
        try {
            code = new URL(link).searchParams.get("loginError");
        } catch (err) {
            return;
        }

        if (code) {
            this.sessionWarned = true;
            dialog.showMessageBox(this.window, {
                type: "warning",
                title: TITLE,
                message: `The site did not accept the bot's session (loginError=${code}).`,
                detail: "Log the bot in again, then open the browser from the bot once more."
            });
        }
    }

    select(tab) {
        if (this.window.isDestroyed()) {
            return;
        }

        this.active = tab;
        this.window.setBrowserView(tab.view);
        this.layout();
        tab.view.webContents.focus();
        this.sendTabs();
    }

    closeTab(tab) {
        const index = this.tabs.indexOf(tab);
        if (index < 0) {
            return;
        }

        this.tabs.splice(index, 1);
        if (this.tabs.length === 0) {
            this.window.close();
            return;
        }

        if (tab === this.active) {
            this.select(this.tabs[Math.min(index, this.tabs.length - 1)]);
        } else {
            this.sendTabs();
        }

        if (typeof tab.view.destroy === "function") {
            tab.view.destroy();
        } else if (!tab.view.webContents.isDestroyed()) {
            tab.view.webContents.destroy();
        }
    }

    layout() {
        if (!this.active || this.window.isDestroyed()) {
            return;
        }

        const [width, height] = this.window.getContentSize();
        const top = this.window.isFullScreen() ? 0 : BAR_HEIGHT;
        this.active.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    }

    sendTabs() {
        if (this.window.isDestroyed()) {
            return;
        }

        const contents = this.active && this.active.view.webContents;
        const page = contents && !contents.isDestroyed() ? contents : null;
        this.window.webContents.send("ohwc-tabs", {
            tabs: this.tabs.map(tab => ({
                id: tab.id,
                title: isBlank(tab.url) ? "New tab" : tab.title || hostOf(tab.url),
                loading: tab.loading,
                active: tab === this.active
            })),
            nav: page && {
                url: isBlank(this.active.url) ? "" : page.getURL() || this.active.url,
                canGoBack: page.canGoBack(),
                canGoForward: page.canGoForward(),
                loading: this.active.loading
            },
            bigpointAgent: this.bigpointAgent
        });
    }

    // Ctrl+L, Alt+D and F6 go to the address bar, as in Chrome.
    focusAddress() {
        if (this.window.isDestroyed()) {
            return;
        }

        this.window.webContents.focus();
        this.window.webContents.send("ohwc-address");
    }

    // Keys work on the tab being looked at, wherever the focus is.
    onKey(event, input) {
        if (input.type !== "keyDown" || !this.active) {
            return;
        }

        const contents = this.active.view.webContents;
        if (input.control && input.code === "F5") {
            contents.reload();
        } else if (input.control && input.code === "Numpad0") {
            contents.zoomLevel = 0;
        } else if (input.control && input.key === "+") {
            contents.zoomLevel += 0.5;
        } else if (input.control && input.key === "-") {
            contents.zoomLevel -= 0.5;
        } else if (input.control && input.code === "KeyT") {
            this.newTab();
        } else if (input.control && input.code === "KeyW") {
            this.closeTab(this.active);
        } else if (input.control && input.code === "Tab") {
            const step = input.shift ? this.tabs.length - 1 : 1;
            this.select(this.tabs[(this.tabs.indexOf(this.active) + step) % this.tabs.length]);
        } else if (input.code === "F11") {
            this.window.setFullScreen(!this.window.isFullScreen());
        } else if (input.code === "F12" || (input.control && input.shift && input.code === "KeyI")) {
            toggleDevTools(contents);
        } else if (input.alt && input.code === "ArrowLeft") {
            this.navigate("back");
        } else if (input.alt && input.code === "ArrowRight") {
            this.navigate("forward");
        } else if ((input.control && input.code === "KeyL") || (input.alt && input.code === "KeyD") || input.code === "F6") {
            this.focusAddress();
        } else {
            return;
        }

        event.preventDefault();
    }
}

function isBlank(link) {
    return link === BLANK;
}

function isLogout(link) {
    try {
        const target = new URL(link);
        return target.host.split(".")[1] === "darkorbit" && target.search.split("&")[0] === "?action=externalLogout";
    } catch (err) {
        return false;
    }
}

function isBigpoint(link) {
    try {
        const host = new URL(link).hostname;
        return BIGPOINT_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`));
    } catch (err) {
        return false;
    }
}

function isGame(link) {
    try {
        return new URL(link).search.split("&")[0] === "?action=internalMapRevolution";
    } catch (err) {
        return false;
    }
}

// A tab is a BrowserView, which has no room of its own for docked developer tools: they open in a window.
function toggleDevTools(contents) {
    if (contents.isDevToolsOpened()) {
        contents.closeDevTools();
    } else {
        contents.openDevTools({ mode: "detach" });
    }
}

function inspect(contents, x, y) {
    if (!contents.isDevToolsOpened()) {
        contents.openDevTools({ mode: "detach" });
    }

    contents.inspectElement(x, y);
}

// What was typed into the address bar as a web address: one with its scheme as it is, a bare host ("darkorbit.com",
// "tr5.darkorbit.com/indexInternal.es") on https as Chrome does, anything else as a search.
function addressOf(text) {
    const typed = text.trim();
    if (!typed) {
        return null;
    }

    let candidate = null;
    if (/^https?:\/\//i.test(typed)) {
        candidate = typed;
    } else if (!/\s/.test(typed) && /^(localhost|[^/?#:]+\.[^/?#:]+)(:\d+)?([/?#]|$)/i.test(typed)) {
        candidate = `https://${typed}`;
    }

    if (candidate) {
        try {
            return new URL(candidate).toString();
        } catch (err) {
            return null;
        }
    }

    return `https://www.google.com/search?q=${encodeURIComponent(typed)}`;
}

function hostOf(link) {
    try {
        return new URL(link).host;
    } catch (err) {
        return "";
    }
}

module.exports = Client;

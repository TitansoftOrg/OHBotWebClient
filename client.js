const { app, BrowserView, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, session, shell } = require("electron");
const path = require("path");
const settings = require("electron-settings");

const bookmarks = require("./bookmarks");
const gameLanguage = require("./gameLanguage");
const i18n = require("./i18n");
const startSocksBridge = require("./socksBridge");
const tools = require("./tools");
const getUserAgent = require("./useragent");

const TITLE = "OH Bot Web Client";

// A wrong proxy password makes Chromium ask again and again; past this many tries the request fails instead.
const MAX_PROXY_LOGINS = 3;

// The tab strip and the address bar over the pages (tabs/bar.html), and the bookmarks bar under them while it is shown.
// In full screen the page gets the whole window.
const BAR_HEIGHT = 68;
const BOOKMARKS_HEIGHT = 28;

// Site icons (tabs and bookmarks): fetched by the main process on the page's session, so they go through the bot's
// proxy as the page does, and handed to the strip as data: images. A bigger file is no icon.
const ICON_MAX_BYTES = 512 * 1024;
const ICON_TIMEOUT_MS = 15000;
const ICON_SIZE = 32;
const ICON_CACHE = 300;

// An empty page (one a site opens with window.open, before its address).
const BLANK = "about:blank";

// What the strip's + and Ctrl+T open, as Chrome's new tab page is a Google search. Google answers in the browser's
// language (the Accept-Language set in the constructor).
const NEW_TAB = "https://www.google.com/";

// The find box (tabs/find.html): its size, and how far it stays from the window's right edge, as in Chrome.
const FIND_WIDTH = 380;
const FIND_HEIGHT = 40;
const FIND_MARGIN = 16;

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

            // Find in page: one box for the window, made the first time it is opened, with the text last looked for.
            this.findView = null;
            this.findOpen = false;
            this.findText = "";

            // The bookmarks bar (bookmarks.js) and the site icons fetched this run, by their address.
            this.bookmarks = bookmarks.read();
            this.icons = new Map();
            this.proxyLogin = null;

            // The browser's own language (i18n.js): the one picked from the logo's menu, else the system's.
            this.t = i18n.translator(i18n.current());

            if (launch && launch.error) {
                dialog.showErrorBox(TITLE, this.t(launch.error));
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
                    dialog.showErrorBox(TITLE, this.t("proxyFailed", err.message));
                    app.quit();
                    return this;
                }
            }

            // The site serves the game page to the official client's agent, so its own sites get it while the
            // address bar's switch is on (every start is); every other site gets a normal Chrome's. Chosen per
            // request: one page loads from both kinds of site. The sites are asked for the browser's language, as
            // Chrome asks; a language picked from the logo's menu takes effect on the next request.
            this.useragent = await getUserAgent(this.session);
            this.bigpointAgent = true;
            this.acceptLanguage = i18n.acceptLanguages(this.t.code);
            this.session.setUserAgent(CHROME_AGENT);
            this.session.webRequest.onBeforeSendHeaders((details, callback) => {
                const requestHeaders = details.requestHeaders;
                requestHeaders["User-Agent"] = this.agentFor(details.url);
                requestHeaders["Accept-Language"] = this.acceptLanguage;
                callback({ requestHeaders });
            });

            if (launch) {
                await this.session.cookies.set({ url: this.origin(), name: "dosid", value: launch.dosid, secure: true });
            }

            app.on("window-all-closed", () => app.quit());

            this.createWindow();
            this.fetchBookmarkIcons();

            // The account's start page on the cookie, where the official client lands after its login (29.10.2026
            // capture). The server's root ("/?dosid=") is its logged-out home page whatever the session, so the
            // browser looked logged out there; a session the site refuses here comes back with a loginError.
            // It opens in the game language last picked here, else in the system's (English when the game hasn't it).
            const saved = settings.getSync().Settings.GameLanguage;
            this.language = gameLanguage.isKnown(saved) ? saved : gameLanguage.fromLocale(app.getLocale());
            // A page the bot asked for (the shop's payment page) opens as it came: its own link carries its language.
            if (launch && launch.url) {
                this.openTab(launch.url);
            } else {
                const start = launch ? `${this.origin()}/indexInternal.es?action=internalStart` : "https://www.darkorbit.com/";
                this.openTab(gameLanguage.withLanguage(start, this.language));
            }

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

        // The icon requests (downloadIcon) log in on their own.
        this.proxyLogin = proxy;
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

    // One window: the tab strip is the window's own page, every site page is a BrowserView under it. It has no frame:
    // the strip is its title bar, with the logo at its start and minimize, maximize and close at its end, as in
    // Chrome (tabs/bar.css). The title is still the window's name on the taskbar.
    createWindow() {
        const place = settings.getSync().client;
        this.window = new BrowserWindow({
            width: place.width,
            height: place.height,
            x: place.x,
            y: place.y,
            minWidth: 480,
            minHeight: 320,
            frame: false,
            title: TITLE,
            // The installed exe carries icon.ico itself; run from source (npm start) it is electron.exe, whose
            // Electron icon the taskbar would show. assets/ isn't packed (it is the build's resources folder).
            icon: app.isPackaged ? undefined : path.join(__dirname, "assets", "icon.ico"),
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

        // The strip's maximize button turns into restore.
        for (const name of ["maximize", "unmaximize"]) {
            this.window.on(name, () => this.sendTabs());
        }

        // The page title must not replace the window's.
        this.window.on("page-title-updated", event => event.preventDefault());

        // Another browser (another account's) may have changed the bookmarks meanwhile.
        this.window.on("focus", () => this.reloadBookmarks());

        // Clicking the strip focuses it; the tab keys still work there.
        this.window.webContents.on("before-input-event", (event, input) => this.onKey(event, input));

        ipcMain.on("ohwc-tabs", (event, message) => {
            if (this.window.isDestroyed() || event.sender.id !== this.window.webContents.id || !message) {
                return;
            }

            const tab = this.tabs.find(t => t.id === message.id);
            const bookmarkId = typeof message.id === "string" && message.id.length <= 32 ? message.id : null;
            if (message.action === "ready") {
                this.sendTexts();
                this.sendBookmarks();
                this.sendTabs();
            } else if (message.action === "star") {
                this.toggleStar();
            } else if (message.action === "starMenu" || message.action === "barMenu") {
                this.barMenu();
            } else if (message.action === "openBookmark" && bookmarkId) {
                this.openBookmark(bookmarkId, message.value === "tab");
            } else if (message.action === "bookmarkMenu" && bookmarkId) {
                this.bookmarkMenu(bookmarkId);
            } else if (message.action === "moreBookmarks" && Array.isArray(message.value) && message.value.length <= 500) {
                this.moreBookmarks(message.value.filter(id => typeof id === "string"));
            } else if (message.action === "languageMenu") {
                this.languageMenu();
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
            } else if (message.action === "minimize") {
                this.window.minimize();
            } else if (message.action === "maximize") {
                this.window.isMaximized() ? this.window.unmaximize() : this.window.maximize();
            } else if (message.action === "closeWindow") {
                this.window.close();
            }
        });

        ipcMain.on("ohwc-find", (event, message) => {
            const box = this.findView && this.findView.webContents;
            if (this.window.isDestroyed() || !box || box.isDestroyed() || event.sender.id !== box.id || !message) {
                return;
            }

            const value = message.value || {};
            if (message.action === "ready") {
                this.sendTexts();
                box.send("ohwc-find-open", this.findText);
                if (this.findText) {
                    this.find(this.findText, true, false);
                }
            } else if (message.action === "find" && typeof value.text === "string" && value.text.length <= 1024) {
                this.find(value.text, value.forward !== false, value.next === true);
                // Searching may move the keyboard to the page; the typing goes on in the box.
                box.focus();
            } else if (message.action === "close") {
                this.closeFind();
            }
        });
    }

    // Ctrl+F: the find box over the tab's page, with the last text picked and looked for again.
    openFind() {
        if (this.window.isDestroyed() || !this.active) {
            return;
        }

        const created = !this.findView;
        if (created) {
            this.findView = new BrowserView({
                webPreferences: {
                    preload: path.join(__dirname, "tabs", "findPreload.js"),
                    partition: "ohwc-bar",
                    contextIsolation: true,
                    nodeIntegration: false,
                    enableRemoteModule: false,
                    devTools: false
                }
            });
            this.findView.setBackgroundColor("#0f1a2c");
            this.findView.webContents.on("before-input-event", (event, input) => this.onKey(event, input));
            // Its "ready" asks for the text, so the first opening needs nothing more.
            this.findView.webContents.loadFile(path.join(__dirname, "tabs", "find.html"));
        } else {
            this.findView.webContents.send("ohwc-find-open", this.findText);
        }

        if (!this.findOpen) {
            this.findOpen = true;
            this.window.addBrowserView(this.findView);
            this.layout();
        }

        this.findView.webContents.focus();
        if (!created && this.findText) {
            this.find(this.findText, true, false);
        }
    }

    // Esc or the box's cross: the page keeps the match it was on picked, as in Chrome.
    closeFind(focusPage = true) {
        if (!this.findOpen) {
            return;
        }

        this.findOpen = false;
        if (!this.window.isDestroyed()) {
            this.window.removeBrowserView(this.findView);
        }

        const contents = this.active && this.active.view.webContents;
        if (contents && !contents.isDestroyed()) {
            contents.stopFindInPage("keepSelection");
            if (focusPage) {
                contents.focus();
            }
        }
    }

    // `next`: the same text again, one match on (false: a new text, from its first match). Electron 11's findNext
    // is true for a new search and false for a follow-up.
    find(text, forward, next) {
        const contents = this.active && this.active.view.webContents;
        if (!contents || contents.isDestroyed()) {
            return;
        }

        this.findText = text;
        if (!text) {
            contents.stopFindInPage("clearSelection");
            this.sendFindResult({ ordinal: 0, matches: 0 });
            return;
        }

        contents.findInPage(text, { forward, findNext: !next });
    }

    // F3 and Ctrl+G (with Shift backwards): the next match, the box opened first if it is closed.
    findAgain(forward) {
        if (!this.findOpen) {
            this.openFind();
        }

        if (this.findText) {
            this.find(this.findText, forward, true);
        }
    }

    sendFindResult(result) {
        const box = this.findView && this.findView.webContents;
        if (this.findOpen && box && !box.isDestroyed()) {
            box.send("ohwc-find-result", result);
        }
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

        // icon: the site's icon as a data: image once fetched; iconUrl: the address it is being fetched from.
        const tab = { id: this.nextTabId++, view, title: "", url, loading: true, icon: null, iconUrl: null };
        this.tabs.push(tab);

        const contents = view.webContents;
        contents.setBackgroundThrottling(settings.getSync().Settings.BackgroundThrottling);

        // WebRTC could reveal the real address past the proxy.
        if (this.launch && this.launch.proxy) {
            contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
        }

        tools.contextMenu(view, this.window, {
            texts: () => this.t,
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
            // A page that names no icon has the site's /favicon.ico, as in Chrome.
            if (!tab.iconUrl) {
                this.useIcon(tab, [faviconOf(contents.getURL() || tab.url)]);
            }
            this.sendTabs();
        });
        contents.on("did-navigate", (event, link) => {
            tab.url = link;
            tab.icon = null;
            tab.iconUrl = null;
            this.checkSession(link);
            this.sendTabs();
        });
        contents.on("page-favicon-updated", (event, favicons) => this.useIcon(tab, favicons));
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
        contents.on("found-in-page", (event, result) => {
            if (tab === this.active) {
                this.sendFindResult({ ordinal: result.activeMatchOrdinal || 0, matches: result.matches || 0 });
            }
        });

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

    // The strip's + and Ctrl+T: Google, with the address bar ready to type in, as in Chrome.
    newTab() {
        this.openTab(NEW_TAB);
        this.focusAddress();
    }

    // Right click on the logo at the strip's start: the browser's own language, kept for every account's browser.
    // The strip, the menus and the find box change at once; Chromium's own texts (form messages, error pages) on the
    // next start, as they are set before it starts (core.js).
    languageMenu() {
        if (this.window.isDestroyed()) {
            return;
        }

        const picked = i18n.chosen();
        const system = i18n.systemLanguage();
        Menu.buildFromTemplate([
            { label: this.t("browserLanguage"), enabled: false },
            { type: "separator" },
            {
                label: this.t("systemLanguage", i18n.nameOf(system)),
                type: "radio",
                checked: !picked,
                click: () => this.setLanguage(null)
            },
            { type: "separator" },
            ...i18n.LANGUAGES.map(language => ({
                label: language.name,
                type: "radio",
                checked: language.code === picked,
                click: () => this.setLanguage(language.code)
            }))
        ]).popup({ window: this.window });
    }

    // null: the system's language again.
    setLanguage(code) {
        i18n.choose(code);
        this.t = i18n.translator(i18n.current());
        this.acceptLanguage = i18n.acceptLanguages(this.t.code);
        this.sendTexts();
        this.sendTabs();
    }

    // The texts the strip and the find box show, in the browser's language.
    sendTexts() {
        const message = { code: this.t.code, texts: this.t.table };
        if (!this.window.isDestroyed()) {
            this.window.webContents.send("ohwc-texts", message);
        }

        const box = this.findView && this.findView.webContents;
        if (box && !box.isDestroyed()) {
            box.send("ohwc-find-texts", message);
        }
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
        if (link) {
            this.goTo(link);
        }
    }

    goTo(link) {
        if (!this.active || (this.launch && isLogout(link))) {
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

    // The address of the page being looked at, as a bookmark keeps it (no session in it); null for no web page.
    activeLink() {
        const contents = this.active && this.active.view.webContents;
        if (!contents || contents.isDestroyed() || isBlank(this.active.url)) {
            return null;
        }

        return bookmarks.webLink(contents.getURL() || this.active.url);
    }

    isStarred(link = this.activeLink()) {
        return !!link && this.bookmarks.items.some(item => bookmarks.sameLink(item.url, link));
    }

    // The star in the address bar and Ctrl+D: the page goes to the end of the bookmarks bar, or comes off it if it is
    // already there.
    toggleStar() {
        const link = this.activeLink();
        if (!link) {
            return;
        }

        const tab = this.active;
        const starred = this.isStarred(link);
        this.setBookmarks(bookmarks.update(data => {
            if (starred) {
                data.items = data.items.filter(item => !bookmarks.sameLink(item.url, link));
            } else {
                data.items.push({ id: bookmarks.newId(), title: tab.title || hostOf(link), url: link, icon: tab.icon });
            }
        }));
    }

    // Right click on the bookmarks bar (Ctrl+Shift+B too): hidden, it is shown again from the star's right click.
    toggleBookmarksBar() {
        this.setBookmarks(bookmarks.update(data => data.bar = !data.bar));
    }

    // A click opens the bookmark in the tab being looked at, a middle or Ctrl click in a new one, as in Chrome. Never
    // over the game: leaving its page would end the game.
    openBookmark(id, newTab) {
        const item = this.bookmarks.items.find(b => b.id === id);
        if (!item) {
            return;
        }

        if (newTab || !this.active || isGame(this.active.url)) {
            this.openLinkInTab(item.url);
        } else {
            this.goTo(item.url);
        }
    }

    // What the bar's own right click and the star's offer; a bookmark's menu ends with them too.
    barMenuItems() {
        return [
            {
                label: this.t("bookmarkThisTab"),
                accelerator: "CmdOrCtrl+D",
                enabled: !!this.activeLink() && !this.isStarred(),
                click: () => this.toggleStar()
            },
            {
                label: this.t("showBookmarksBar"),
                type: "checkbox",
                checked: this.bookmarks.bar,
                accelerator: "CmdOrCtrl+Shift+B",
                click: () => this.toggleBookmarksBar()
            }
        ];
    }

    barMenu() {
        if (!this.window.isDestroyed()) {
            Menu.buildFromTemplate(this.barMenuItems()).popup({ window: this.window });
        }
    }

    // Right click on a bookmark.
    bookmarkMenu(id) {
        const item = this.bookmarks.items.find(b => b.id === id);
        if (!item || this.window.isDestroyed()) {
            return;
        }

        Menu.buildFromTemplate([
            { label: this.t("openInNewTab"), click: () => this.openBookmark(id, true) },
            { type: "separator" },
            { label: this.t("delete"), click: () => this.deleteBookmark(id) },
            { type: "separator" },
            ...this.barMenuItems()
        ]).popup({ window: this.window });
    }

    // The bookmarks that don't fit on the bar, under its » at the end.
    moreBookmarks(ids) {
        const items = ids.map(id => this.bookmarks.items.find(b => b.id === id)).filter(Boolean);
        if (!items.length || this.window.isDestroyed()) {
            return;
        }

        Menu.buildFromTemplate(items.map(item => {
            const entry = { label: item.title || hostOf(item.url), click: () => this.openBookmark(item.id, false) };
            const icon = item.icon && nativeImage.createFromDataURL(item.icon);
            if (icon && !icon.isEmpty()) {
                entry.icon = icon.resize({ width: 16, height: 16, quality: "best" });
            }
            return entry;
        })).popup({ window: this.window });
    }

    // Asked first: a deleted bookmark is gone for every profile.
    deleteBookmark(id) {
        const item = this.bookmarks.items.find(b => b.id === id);
        if (!item || this.window.isDestroyed()) {
            return;
        }

        dialog.showMessageBox(this.window, {
            type: "question",
            title: TITLE,
            message: this.t("deleteBookmarkConfirm", item.title || hostOf(item.url)),
            buttons: [this.t("cancel"), this.t("delete")],
            defaultId: 0,
            cancelId: 0,
            noLink: true
        }).then(result => {
            if (result.response === 1) {
                this.setBookmarks(bookmarks.update(data => data.items = data.items.filter(b => b.id !== id)));
            }
        });
    }

    setBookmarks(data) {
        const barChanged = data.bar !== this.bookmarks.bar;
        this.bookmarks = data;
        this.sendBookmarks();
        this.sendTabs();
        if (barChanged) {
            this.layout();
        }
    }

    reloadBookmarks() {
        const data = bookmarks.read();
        if (JSON.stringify(data) !== JSON.stringify(this.bookmarks)) {
            this.setBookmarks(data);
        }
    }

    sendBookmarks() {
        if (!this.window.isDestroyed()) {
            this.window.webContents.send("ohwc-bookmarks", { bar: this.bookmarks.bar, items: this.bookmarks.items });
        }
    }

    // A bookmark without an icon (the first start's) gets its site's /favicon.ico; one whose site names another icon
    // gets that one when the site is visited (fillBookmarkIcons).
    fetchBookmarkIcons() {
        for (const item of this.bookmarks.items.filter(b => !b.icon)) {
            this.fetchIcon(faviconOf(item.url)).then(icon => {
                if (icon) {
                    this.setBookmarks(bookmarks.update(data => {
                        const kept = data.items.find(b => b.id === item.id);
                        if (kept && !kept.icon) {
                            kept.icon = icon;
                        }
                    }));
                }
            });
        }
    }

    // A page's icon is its site's bookmarks' too while they have none ("darkorbit.com" is "www.darkorbit.com").
    fillBookmarkIcons(link, icon) {
        const site = siteOf(link);
        const lacking = b => !b.icon && siteOf(b.url) === site;
        if (site && this.bookmarks.items.some(lacking)) {
            this.setBookmarks(bookmarks.update(data => data.items.filter(lacking).forEach(b => b.icon = icon)));
        }
    }

    // The icon the page names (the first one, as Chrome takes), shown on its tab once it is fetched.
    useIcon(tab, favicons) {
        const link = (favicons || []).find(candidate => typeof candidate === "string"
            && (/^https?:\/\//i.test(candidate) || candidate.startsWith("data:image/")));
        if (!link || link === tab.iconUrl) {
            return;
        }

        tab.iconUrl = link;
        this.fetchIcon(link).then(icon => {
            if (tab.iconUrl !== link || !this.tabs.includes(tab)) {
                return;
            }

            tab.icon = icon;
            this.sendTabs();
            if (icon) {
                this.fillBookmarkIcons(tab.url, icon);
            }
        });
    }

    // One fetch per address for the run; an icon that couldn't be had is null.
    fetchIcon(link) {
        if (!link) {
            return Promise.resolve(null);
        }

        if (!this.icons.has(link)) {
            if (this.icons.size >= ICON_CACHE) {
                this.icons.clear();
            }

            const fetched = link.startsWith("data:")
                ? Promise.resolve(bookmarks.iconOf(link))
                : downloadIcon(link, this.session, this.proxyLogin);
            this.icons.set(link, fetched.catch(() => null));
        }

        return this.icons.get(link);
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
            { label: this.t("reload"), accelerator: "CmdOrCtrl+F5", click: () => contents.reload() },
            // A copy of the game would be a second connection on the same account.
            { label: this.t("duplicate"), enabled: !isGame(tab.url), click: () => this.openTab(contents.getURL() || tab.url) },
            { type: "separator" },
            { label: this.t("closeTab"), accelerator: "CmdOrCtrl+W", click: () => this.closeTab(tab) },
            {
                label: this.t("closeOtherTabs"),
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
                message: this.t("sessionRejected", code),
                detail: this.t("sessionRejectedDetail")
            });
        }
    }

    select(tab) {
        if (this.window.isDestroyed()) {
            return;
        }

        // The box searches the page it was opened on; another tab starts without it, as in Chrome. setBrowserView takes
        // it off the window as well.
        if (tab !== this.active) {
            this.closeFind(false);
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
        const top = this.window.isFullScreen() ? 0 : BAR_HEIGHT + (this.bookmarks.bar ? BOOKMARKS_HEIGHT : 0);
        this.active.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
        if (this.findOpen) {
            const boxWidth = Math.min(FIND_WIDTH, width);
            this.findView.setBounds({ x: Math.max(0, width - boxWidth - FIND_MARGIN), y: top, width: boxWidth, height: FIND_HEIGHT });
        }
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
                title: isBlank(tab.url) ? this.t("newTab") : tab.title || hostOf(tab.url),
                loading: tab.loading,
                icon: tab.icon,
                active: tab === this.active
            })),
            nav: page && {
                url: isBlank(this.active.url) ? "" : page.getURL() || this.active.url,
                canGoBack: page.canGoBack(),
                canGoForward: page.canGoForward(),
                loading: this.active.loading,
                canStar: !!this.activeLink(),
                starred: this.isStarred()
            },
            bigpointAgent: this.bigpointAgent,
            maximized: this.window.isMaximized()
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
        } else if (input.control && input.shift && input.code === "KeyB") {
            this.toggleBookmarksBar();
        } else if (input.control && !input.shift && input.code === "KeyD") {
            this.toggleStar();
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
        } else if (input.control && input.code === "KeyF") {
            this.openFind();
        } else if (input.code === "F3" || (input.control && input.code === "KeyG")) {
            this.findAgain(!input.shift);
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

// The site without its "www.", so a bookmark of "darkorbit.com" takes the icon of "www.darkorbit.com".
function siteOf(link) {
    return hostOf(link).toLowerCase().replace(/^www\./, "");
}

function faviconOf(link) {
    try {
        const target = new URL(link);
        return target.protocol === "https:" || target.protocol === "http:" ? `${target.origin}/favicon.ico` : null;
    } catch (err) {
        return null;
    }
}

// The icon at this address as a data: image, fetched on the page's session (its proxy, as the page's own requests) and
// without its cookies; null when it isn't an image. A proxy that asks for a login gets the bot's, or the request fails.
function downloadIcon(link, pageSession, proxy) {
    return new Promise(resolve => {
        let request;
        try {
            request = net.request({ url: link, session: pageSession, redirect: "follow" });
        } catch (err) {
            resolve(null);
            return;
        }

        let done = false;
        const finish = icon => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                resolve(icon);
            }
        };
        const stop = () => {
            try {
                request.abort();
            } catch (err) {
                // Already over.
            }
            finish(null);
        };
        const timer = setTimeout(stop, ICON_TIMEOUT_MS);

        request.on("login", (authInfo, callback) => {
            if (authInfo.isProxy && proxy && proxy.username) {
                callback(proxy.username, proxy.password || "");
            } else {
                callback();
            }
        });
        request.on("response", response => {
            if (response.statusCode < 200 || response.statusCode >= 300) {
                stop();
                return;
            }

            const type = String([].concat(response.headers["content-type"] || "")[0]);
            const chunks = [];
            let size = 0;
            response.on("data", chunk => {
                size += chunk.length;
                if (size > ICON_MAX_BYTES) {
                    stop();
                } else {
                    chunks.push(chunk);
                }
            });
            response.on("end", () => finish(iconFrom(Buffer.concat(chunks), type)));
            response.on("error", () => finish(null));
        });
        request.on("error", () => finish(null));
        request.end();
    });
}

// PNG and JPEG come out as a small PNG; the kinds Electron's images don't read (ICO, GIF, WebP, SVG) as they came,
// when they are small and are what they say. A page served instead (a 404 page with 200) is no icon.
function iconFrom(buffer, type) {
    if (!buffer.length) {
        return null;
    }

    const image = nativeImage.createFromBuffer(buffer);
    if (!image.isEmpty()) {
        const { width, height } = image.getSize();
        const sized = Math.max(width, height) > ICON_SIZE
            ? image.resize(width >= height ? { width: ICON_SIZE, quality: "best" } : { height: ICON_SIZE, quality: "best" })
            : image;
        return bookmarks.iconOf(sized.toDataURL());
    }

    const head = buffer.slice(0, 12);
    let mime = null;
    if (head.slice(0, 4).toString("hex") === "00000100") {
        mime = "image/x-icon";
    } else if (head.slice(0, 4).toString("latin1") === "GIF8") {
        mime = "image/gif";
    } else if (head.slice(0, 4).toString("latin1") === "RIFF" && head.slice(8, 12).toString("latin1") === "WEBP") {
        mime = "image/webp";
    } else if (/svg/i.test(type) && /<svg[\s>]/i.test(buffer.slice(0, 4096).toString("utf8"))) {
        mime = "image/svg+xml";
    }

    return mime && buffer.length <= 100000 ? bookmarks.iconOf(`data:${mime};base64,${buffer.toString("base64")}`) : null;
}

module.exports = Client;

// Draws the tab list and the address bar the main process sends (client.js sendTabs); clicks go back as
// select/close, a tab dragged along the strip as move, a right click as menu, the address bar's buttons as
// back/forward/reload/stop/agent, a typed address as go, the window's own buttons as minimize/maximize/closeWindow and
// a right click on the logo as languageMenu. The star and the bookmarks bar send star/starMenu, openBookmark,
// bookmarkMenu, barMenu and moreBookmarks. The texts come in the browser's language (client.js sendTexts).
const strip = document.getElementById("tabs");

const SVG = "http://www.w3.org/2000/svg";
const GLOBE = "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1 17.9A8 8 0 0 1 4.2 10.2L9 15v1a2 2 0 0 0 2 2zm6.9-2.5A2 2 0 0 0 16 16h-1v-3a1 1 0 0 0-1-1H8v-2h2a1 1 0 0 0 1-1V7h2a2 2 0 0 0 2-2v-.4a8 8 0 0 1 2.9 12.8z";

// A site's icon (a data: image from client.js), the spinner while its tab loads, a globe when it has none.
function siteIcon(icon, loading) {
    const box = document.createElement("span");
    box.className = "favicon";
    if (loading) {
        box.classList.add("spinner");
    } else if (icon) {
        const image = document.createElement("img");
        image.src = icon;
        image.alt = "";
        image.draggable = false;
        image.addEventListener("error", () => image.replaceWith(globe()));
        box.append(image);
    } else {
        box.append(globe());
    }

    return box;
}

function globe() {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.classList.add("globe");
    const shape = document.createElementNS(SVG, "path");
    shape.setAttribute("d", GLOBE);
    svg.append(shape);
    return svg;
}

// The texts of the browser's language; the English ones in bar.html until they come.
let texts = {};

function text(key) {
    return texts[key] || key;
}

// The keys stay as they are in every language, as in Chrome: "Back (Alt+Left)".
function withKeys(key, keys) {
    return `${text(key)} (${keys})`;
}

// Past this many pixels a press on a tab is a drag, not a click.
const DRAG_START = 5;

// How long a tab takes to slide into its place (bar.css has the same transition).
const SLIDE_MS = 150;

// The press being held on a tab, and the list that came in meanwhile: redrawing would drop the tab being dragged.
// A dropped tab is still sliding into its place while settling.
let press = null;
let pending = null;
let settling = false;

function render(list) {
    if (press || settling) {
        pending = list;
        return;
    }

    strip.classList.remove("reordering");
    strip.replaceChildren();
    for (const tab of list) {
        const item = document.createElement("div");
        item.className = "tab" + (tab.active ? " active" : "") + (tab.loading ? " loading" : "");
        item.title = tab.title;
        item.dataset.id = tab.id;

        const title = document.createElement("span");
        title.className = "title";
        title.textContent = tab.title;

        const close = document.createElement("button");
        close.className = "close";
        close.textContent = "×";
        close.title = withKeys("closeTab", "Ctrl+W");
        close.addEventListener("pointerdown", event => event.stopPropagation());
        close.addEventListener("click", () => window.tabs.send("close", tab.id));

        item.addEventListener("pointerdown", event => startPress(event, item, tab.id));

        // Middle click closes, as in any browser.
        item.addEventListener("auxclick", event => {
            if (event.button === 1) {
                window.tabs.send("close", tab.id);
            }
        });

        item.addEventListener("contextmenu", event => {
            event.preventDefault();
            window.tabs.send("menu", tab.id);
        });

        item.append(siteIcon(tab.icon, tab.loading), title, close);
        strip.append(item);
    }
}

function startPress(event, item, id) {
    // A tab still sliding into place would be measured where it is passing, not where it lands.
    if (event.button !== 0 || settling) {
        return;
    }

    // Shown as picked at once; the main process's list confirms it once the press ends.
    for (const other of strip.children) {
        other.classList.toggle("active", other === item);
    }
    window.tabs.send("select", id);

    // Where every tab stands now: the dragged one moves between these places and the others slide by one.
    const tabs = [...strip.children];
    const from = tabs.indexOf(item);
    item.setPointerCapture(event.pointerId);
    press = {
        item,
        id,
        startX: event.clientX,
        dragging: false,
        tabs,
        lefts: tabs.map(tab => tab.getBoundingClientRect().left),
        from,
        index: from
    };
    item.addEventListener("pointermove", movePress);
    item.addEventListener("pointerup", endPress);
    item.addEventListener("pointercancel", endPress);
}

// As in Chrome: the tab follows the pointer along the strip and the tabs it passes slide over to make room.
function movePress(event) {
    if (!press) {
        return;
    }

    const dx = event.clientX - press.startX;
    if (!press.dragging) {
        if (Math.abs(dx) < DRAG_START) {
            return;
        }

        press.dragging = true;
        press.item.classList.add("lifted", "dragging");
        strip.classList.add("reordering");
    }

    const { item, tabs, lefts, from } = press;
    const last = lefts.length - 1;

    // It stays on the strip, between the first and the last place.
    const offset = Math.min(Math.max(dx, lefts[0] - lefts[from]), lefts[last] - lefts[from]);
    item.style.transform = `translateX(${offset}px)`;

    // Every tab is as wide as the others, so the place is the one nearest to it: it takes a neighbour's place once
    // it is past that neighbour's middle.
    const step = last > 0 ? lefts[1] - lefts[0] : 0;
    if (step > 0) {
        press.index = Math.min(Math.max(Math.round((lefts[from] + offset - lefts[0]) / step), 0), last);
    }

    const index = press.index;
    tabs.forEach((tab, i) => {
        if (tab === item) {
            return;
        }

        const shift = from < i && i <= index ? -step : index <= i && i < from ? step : 0;
        tab.style.transform = shift ? `translateX(${shift}px)` : "";
    });
}

function endPress() {
    if (!press) {
        return;
    }

    const { item, id, dragging, lefts, from, index } = press;
    press = null;
    if (!dragging) {
        flush();
        return;
    }

    // It slides into its place first; the new order is drawn once it is there, so nothing jumps.
    settling = true;
    item.classList.remove("dragging");
    void item.offsetWidth;
    item.style.transform = `translateX(${lefts[index] - lefts[from]}px)`;
    window.tabs.send("move", id, index);

    setTimeout(() => {
        settling = false;
        if (!pending) {
            // The list the move sends hasn't come yet: asked for again, so the strip is never left half moved.
            window.tabs.send("ready");
        }
        flush();
    }, SLIDE_MS);
}

function flush() {
    if (pending) {
        const list = pending;
        pending = null;
        render(list);
    }
}

// The address bar: the tab being looked at, as Chrome shows it.
const backButton = document.getElementById("back");
const forwardButton = document.getElementById("forward");
const reloadButton = document.getElementById("reload");
const url = document.getElementById("url");
const urlView = document.getElementById("urlView");
const agentButton = document.getElementById("agent");
const starButton = document.getElementById("star");

// The active tab's address; the field shows it again whenever it isn't being typed in.
let address = "";
let loading = false;

function showNav(nav, bigpointAgent) {
    const starred = !!(nav && nav.starred);
    starButton.disabled = !nav || !nav.canStar;
    starButton.classList.toggle("on", starred);
    starButton.title = withKeys(starred ? "removeBookmark" : "bookmarkThisTab", "Ctrl+D");

    backButton.disabled = !nav || !nav.canGoBack;
    forwardButton.disabled = !nav || !nav.canGoForward;
    loading = !!(nav && nav.loading);
    reloadButton.classList.toggle("loading", loading);
    reloadButton.title = loading ? text("stopLoading") : withKeys("reload", "Ctrl+F5");

    address = nav ? nav.url : "";
    if (document.activeElement !== url) {
        url.value = address;
    }
    showAddress(address);

    agentButton.classList.toggle("on", bigpointAgent);
    agentButton.setAttribute("aria-pressed", String(bigpointAgent));
    agentButton.title = text(bigpointAgent ? "agentOn" : "agentOff");
}

// The host stands out and the rest is dimmed; https:// is left out, as in Chrome.
function showAddress(link) {
    urlView.replaceChildren();
    let target = null;
    try {
        target = new URL(link);
    } catch (err) {
        target = null;
    }

    if (!target || (target.protocol !== "https:" && target.protocol !== "http:")) {
        urlView.append(link);
        return;
    }

    const host = document.createElement("span");
    host.className = "host";
    host.textContent = target.host;
    const rest = target.pathname + target.search + target.hash;
    urlView.append(target.protocol === "http:" ? "http://" : "", host, rest === "/" ? "" : rest);
}

// The window's own buttons (it has no frame): maximize turns into restore while the window is maximized.
const maximizeButton = document.getElementById("maximize");

function showWindow(maximized) {
    maximizeButton.classList.toggle("maximized", maximized);
    maximizeButton.title = text(maximized ? "restore" : "maximize");
}

// The texts that don't change with the tabs; the others are drawn again with the last state.
let lastState = null;

function showTexts() {
    document.getElementById("newTab").title = withKeys("newTab", "Ctrl+T");
    document.getElementById("minimize").title = text("minimize");
    document.getElementById("closeWindow").title = text("close");
    backButton.title = withKeys("back", "Alt+Left");
    forwardButton.title = withKeys("forward", "Alt+Right");
}

// Right click on the logo: the browser's language (client.js languageMenu).
document.getElementById("logo").addEventListener("contextmenu", event => {
    event.preventDefault();
    window.tabs.send("languageMenu");
});

document.getElementById("minimize").addEventListener("click", () => window.tabs.send("minimize"));
maximizeButton.addEventListener("click", () => window.tabs.send("maximize"));
document.getElementById("closeWindow").addEventListener("click", () => window.tabs.send("closeWindow"));

document.getElementById("newTab").addEventListener("click", () => window.tabs.send("new"));
backButton.addEventListener("click", () => window.tabs.send("back"));
forwardButton.addEventListener("click", () => window.tabs.send("forward"));
reloadButton.addEventListener("click", () => window.tabs.send(loading ? "stop" : "reload"));
agentButton.addEventListener("click", () => window.tabs.send("agent"));
starButton.addEventListener("click", () => window.tabs.send("star"));
// Its right click shows the bookmarks bar again once it is hidden.
starButton.addEventListener("contextmenu", event => {
    event.preventDefault();
    window.tabs.send("starMenu");
});

// The bookmarks bar under the address bar: a click opens the bookmark here, a middle or Ctrl click in a new tab, a
// right click on it or on the bar opens their menus. Those that don't fit go under the » at its end, as in Chrome.
const bookmarkBar = document.getElementById("bookmarks");
const bookmarkList = document.getElementById("bookmarkList");
const moreButton = document.getElementById("moreBookmarks");
let lastBookmarks = null;

function renderBookmarks(data) {
    lastBookmarks = data;
    document.body.classList.toggle("bookmarksBar", !!data.bar);
    bookmarkList.replaceChildren();

    if (!data.items.length) {
        const empty = document.createElement("span");
        empty.className = "empty";
        empty.textContent = text("bookmarksEmpty");
        bookmarkList.append(empty);
    }

    for (const bookmark of data.items) {
        const item = document.createElement("button");
        item.className = "bookmark";
        item.dataset.id = bookmark.id;
        item.title = bookmark.title ? `${bookmark.title}\n${bookmark.url}` : bookmark.url;

        const name = document.createElement("span");
        name.className = "name";
        name.textContent = bookmark.title || hostOf(bookmark.url);
        item.append(siteIcon(bookmark.icon, false), name);

        item.addEventListener("click", event => window.tabs.send("openBookmark", bookmark.id, event.ctrlKey ? "tab" : "here"));
        item.addEventListener("mousedown", event => {
            // The middle button would start the page's auto scroll.
            if (event.button === 1) {
                event.preventDefault();
            }
        });
        item.addEventListener("auxclick", event => {
            if (event.button === 1) {
                window.tabs.send("openBookmark", bookmark.id, "tab");
            }
        });
        item.addEventListener("contextmenu", event => {
            event.preventDefault();
            event.stopPropagation();
            window.tabs.send("bookmarkMenu", bookmark.id);
        });
        bookmarkList.append(item);
    }

    fitBookmarks();
}

function hostOf(link) {
    try {
        return new URL(link).host;
    } catch (err) {
        return link;
    }
}

// The bookmarks past the bar's right edge are hidden and listed under the ».
let overflow = [];

function fitBookmarks() {
    overflow = [];
    const room = bookmarkList.clientWidth;
    for (const item of bookmarkList.querySelectorAll(".bookmark")) {
        const hidden = overflow.length > 0 || item.offsetLeft + item.offsetWidth > room;
        item.classList.toggle("hidden", hidden);
        if (hidden) {
            overflow.push(item.dataset.id);
        }
    }

    moreButton.classList.toggle("hidden", overflow.length === 0);
}

new ResizeObserver(() => fitBookmarks()).observe(bookmarkList);
moreButton.addEventListener("click", () => window.tabs.send("moreBookmarks", null, overflow));
bookmarkBar.addEventListener("contextmenu", event => {
    event.preventDefault();
    window.tabs.send("barMenu");
});
window.tabs.onBookmarks(renderBookmarks);

// A click into the field picks the whole address, as in Chrome; a second click places the caret.
url.addEventListener("mousedown", event => {
    if (document.activeElement !== url) {
        event.preventDefault();
        url.focus();
        url.select();
    }
});
url.addEventListener("blur", () => url.value = address);
url.addEventListener("keydown", event => {
    if (event.key === "Enter") {
        window.tabs.send("go", null, url.value);
        url.blur();
    } else if (event.key === "Escape") {
        url.value = address;
        url.blur();
    }
});

window.tabs.onFocusAddress(() => {
    url.focus();
    url.select();
});

function showState(state) {
    lastState = state;
    render(state.tabs);
    showNav(state.nav, state.bigpointAgent);
    showWindow(state.maximized);
}

window.tabs.onChange(showState);
window.tabs.onTexts(message => {
    texts = message.texts || {};
    document.documentElement.lang = message.code || "en";
    showTexts();
    if (lastState) {
        showState(lastState);
    }
    if (lastBookmarks) {
        renderBookmarks(lastBookmarks);
    }
});
window.tabs.send("ready");

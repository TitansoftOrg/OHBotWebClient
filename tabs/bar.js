// Draws the tab list and the address bar the main process sends (client.js sendTabs); clicks go back as
// select/close, a tab dragged along the strip as move, a right click as menu, the address bar's buttons as
// back/forward/reload/stop/agent and a typed address as go.
const strip = document.getElementById("tabs");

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
        close.title = "Close (Ctrl+W)";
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

        item.append(title, close);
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

// The active tab's address; the field shows it again whenever it isn't being typed in.
let address = "";
let loading = false;

function showNav(nav, bigpointAgent) {
    backButton.disabled = !nav || !nav.canGoBack;
    forwardButton.disabled = !nav || !nav.canGoForward;
    loading = !!(nav && nav.loading);
    reloadButton.classList.toggle("loading", loading);
    reloadButton.title = loading ? "Stop loading" : "Reload (Ctrl+F5)";

    address = nav ? nav.url : "";
    if (document.activeElement !== url) {
        url.value = address;
    }
    showAddress(address);

    agentButton.classList.toggle("on", bigpointAgent);
    agentButton.setAttribute("aria-pressed", String(bigpointAgent));
    agentButton.title = bigpointAgent
        ? "DarkOrbit's sites get the BigPoint client's user agent (on), other sites a normal Chrome's. Click to turn it off; pages take it when they load again."
        : "Every site gets a normal Chrome's user agent (off). Click to give DarkOrbit's sites the BigPoint client's; pages take it when they load again.";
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

document.getElementById("newTab").addEventListener("click", () => window.tabs.send("new"));
backButton.addEventListener("click", () => window.tabs.send("back"));
forwardButton.addEventListener("click", () => window.tabs.send("forward"));
reloadButton.addEventListener("click", () => window.tabs.send(loading ? "stop" : "reload"));
agentButton.addEventListener("click", () => window.tabs.send("agent"));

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

window.tabs.onChange(state => {
    render(state.tabs);
    showNav(state.nav, state.bigpointAgent);
});
window.tabs.send("ready");

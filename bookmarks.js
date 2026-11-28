const { app } = require("electron");
const fs = require("fs");
const path = require("path");

// The bookmarks bar under the address bar (tabs/bar.html), shared by every profile as the language is (i18n.js): one
// list for the browser, not one per account. It starts with these; the user may delete any of them.
const DEFAULTS = [
    { title: "DarkOrbit", url: "https://darkorbit.com/" },
    { title: "DarkOrbit Forum", url: "https://board-en.darkorbit.com/" },
    { title: "Orbit Helper", url: "https://orbithelper.com/" },
    { title: "Orbit Helper Bot", url: "https://bot.orbithelper.com/" },
    { title: "Orbit Helper Forum", url: "https://forum.orbithelper.com/" }
];

// More than this many is a file someone else wrote; the rest is left out.
const MAX_BOOKMARKS = 500;

function file() {
    return path.join(app.getPath("appData"), "OH Bot Web Client", "bookmarks.json");
}

function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// A session in an address ("/?dosid=") must never reach the file: the bot's session is kept in memory only.
const SESSION_PARAMS = /^(dosid|sid|sessionid|reloadtoken)$/i;

// A web address as the URL parser writes it, without a session in it; null for anything else.
function webLink(link) {
    try {
        const target = new URL(link);
        if (target.protocol !== "https:" && target.protocol !== "http:") {
            return null;
        }

        for (const name of [...target.searchParams.keys()]) {
            if (SESSION_PARAMS.test(name)) {
                target.searchParams.delete(name);
            }
        }

        target.username = "";
        target.password = "";
        return target.href;
    } catch (err) {
        return null;
    }
}

// An icon is only ever a data: image (client.js fetchIcon), so the strip loads nothing from the network itself.
function iconOf(icon) {
    return typeof icon === "string" && icon.startsWith("data:image/") && icon.length <= 200000 ? icon : null;
}

// { bar: shown or not, items: [{ id, title, url, icon }] }; the defaults when there is no file yet. Read again before
// every change, so two browsers open at once don't undo each other's.
function read() {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file(), "utf8"));
    } catch (err) {
        // Kept at once, so the ids stay the same from one read to the next.
        const defaults = { bar: true, items: DEFAULTS.map(item => ({ id: newId(), ...item, icon: null })) };
        write(defaults);
        return defaults;
    }

    const items = (Array.isArray(data.items) ? data.items : [])
        .slice(0, MAX_BOOKMARKS)
        .map(item => item && webLink(item.url) && {
            id: typeof item.id === "string" && item.id ? item.id.slice(0, 32) : newId(),
            title: typeof item.title === "string" ? item.title.slice(0, 300) : "",
            url: webLink(item.url),
            icon: iconOf(item.icon)
        })
        .filter(Boolean);
    return { bar: data.bar !== false, items };
}

function write(data) {
    try {
        const target = file();
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, JSON.stringify(data));
    } catch (err) {
        // Not kept: the change still shows for this run.
    }
}

// Reads the list, lets `change` edit it and keeps it; the list as it is now.
function update(change) {
    const data = read();
    change(data);
    write(data);
    return data;
}

// The same page for the star: the address as the URL parser writes it ("https://darkorbit.com" and
// "https://darkorbit.com/" are one).
function sameLink(a, b) {
    const left = webLink(a);
    return !!left && left === webLink(b);
}

module.exports = { read, update, newId, webLink, iconOf, sameLink };

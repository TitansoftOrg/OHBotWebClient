const { app } = require("electron");
const fs = require("fs");
const path = require("path");

// The browser's own language (its tab strip, menus, find box and messages; not the game's, gameLanguage.js): the
// languages Chromium itself ships in this Electron (node_modules/electron/dist/locales), so the page's own texts
// (form messages, error pages) follow along, as in Chrome. Each one's texts are in strings/<code>.json; a text a file
// lacks comes from its base language, then from English.
const LANGUAGES = [
    { code: "am", name: "አማርኛ" },
    { code: "ar", name: "العربية" },
    { code: "bg", name: "Български" },
    { code: "bn", name: "বাংলা" },
    { code: "ca", name: "Català" },
    { code: "cs", name: "Čeština" },
    { code: "da", name: "Dansk" },
    { code: "de", name: "Deutsch" },
    { code: "el", name: "Ελληνικά" },
    { code: "en-GB", name: "English (United Kingdom)" },
    { code: "en-US", name: "English (United States)" },
    { code: "es", name: "Español" },
    { code: "es-419", name: "Español (Latinoamérica)" },
    { code: "et", name: "Eesti" },
    { code: "fa", name: "فارسی" },
    { code: "fi", name: "Suomi" },
    { code: "fil", name: "Filipino" },
    { code: "fr", name: "Français" },
    { code: "gu", name: "ગુજરાતી" },
    { code: "he", name: "עברית" },
    { code: "hi", name: "हिन्दी" },
    { code: "hr", name: "Hrvatski" },
    { code: "hu", name: "Magyar" },
    { code: "id", name: "Indonesia" },
    { code: "it", name: "Italiano" },
    { code: "ja", name: "日本語" },
    { code: "kn", name: "ಕನ್ನಡ" },
    { code: "ko", name: "한국어" },
    { code: "lt", name: "Lietuvių" },
    { code: "lv", name: "Latviešu" },
    { code: "ml", name: "മലയാളം" },
    { code: "mr", name: "मराठी" },
    { code: "ms", name: "Melayu" },
    { code: "nb", name: "Norsk bokmål" },
    { code: "nl", name: "Nederlands" },
    { code: "pl", name: "Polski" },
    { code: "pt-BR", name: "Português (Brasil)" },
    { code: "pt-PT", name: "Português (Portugal)" },
    { code: "ro", name: "Română" },
    { code: "ru", name: "Русский" },
    { code: "sk", name: "Slovenčina" },
    { code: "sl", name: "Slovenščina" },
    { code: "sr", name: "Српски" },
    { code: "sv", name: "Svenska" },
    { code: "sw", name: "Kiswahili" },
    { code: "ta", name: "தமிழ்" },
    { code: "te", name: "తెలుగు" },
    { code: "th", name: "ไทย" },
    { code: "tr", name: "Türkçe" },
    { code: "uk", name: "Українська" },
    { code: "vi", name: "Tiếng Việt" },
    { code: "zh-CN", name: "中文（简体）" },
    { code: "zh-TW", name: "中文（繁體）" }
];

const FALLBACK = "en-US";

// The pick is the browser's, not one account's: every profile (core.js) reads the same file.
function choiceFile() {
    return path.join(app.getPath("appData"), "OH Bot Web Client", "language.json");
}

function isKnown(code) {
    return LANGUAGES.some(language => language.code === code);
}

// { language: the pick, or null for the system's; system: the system's, as last seen without a pick }.
function readChoice() {
    try {
        const data = JSON.parse(fs.readFileSync(choiceFile(), "utf8"));
        return { language: isKnown(data.language) ? data.language : null, system: isKnown(data.system) ? data.system : null };
    } catch (err) {
        return { language: null, system: null };
    }
}

function writeChoice(choice) {
    try {
        const file = choiceFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(choice));
    } catch (err) {
        // Not kept: the browser still shows the language for this run.
    }
}

// The language picked from the logo's menu, or null for the system's.
function chosen() {
    return readChoice().language;
}

// null goes back to the system's language.
function choose(code) {
    writeChoice({ ...readChoice(), language: isKnown(code) ? code : null });
}

// The system's language, after the app is ready. With a pick on the command line Chromium reports the pick, so it is
// the one seen on the last start without one; the first start never has a pick.
function systemLanguage() {
    const choice = readChoice();
    if (choice.language) {
        return choice.system || FALLBACK;
    }

    const system = resolve(app.getLocale());
    if (choice.system !== system) {
        writeChoice({ ...choice, system });
    }

    return system;
}

// The language the browser shows now (after the app is ready).
function current() {
    return chosen() || systemLanguage();
}

function nameOf(code) {
    const language = LANGUAGES.find(l => l.code === code);
    return language ? language.name : code;
}

// Before the app is ready: Chromium takes its language from the command line, so its own texts and the
// Accept-Language the sites read follow the pick from the next start on. Without a pick it uses the system's.
function applyToChromium() {
    const code = chosen();
    if (code) {
        app.commandLine.appendSwitch("lang", code);
    }
}

// The language a locale ("tr-TR", "pt_BR", "zh-Hant-TW", "no") is shown in: itself, its variant, its base, English.
function resolve(locale) {
    const parts = String(locale || "").replace(/_/g, "-").split("-");
    const base = parts[0].toLowerCase();
    const region = (parts[parts.length - 1] || "").toUpperCase();
    const aliases = { no: "nb", nn: "nb", tl: "fil", iw: "he", in: "id", en: "en-US", pt: "pt-BR" };
    const candidates = [
        `${base}-${region}`,
        base === "zh" ? (/HANT|TW|HK|MO/.test(parts.join("-").toUpperCase()) ? "zh-TW" : "zh-CN") : null,
        base === "es" && region && region !== "ES" ? "es-419" : null,
        base,
        aliases[base]
    ];
    return candidates.find(code => code && isKnown(code)) || FALLBACK;
}

const cache = {};

function textsOf(code) {
    if (!(code in cache)) {
        try {
            cache[code] = JSON.parse(fs.readFileSync(path.join(__dirname, "strings", `${code}.json`), "utf8"));
        } catch (err) {
            cache[code] = {};
        }
    }

    return cache[code];
}

// Every text of one language, the missing ones filled from its base language ("es-419" from "es") and from English.
function texts(code) {
    const chain = [FALLBACK, code.split("-")[0], code];
    return Object.assign({}, ...chain.map(textsOf));
}

// One language's texts as a function: t("goTo", address) puts the values in for {0}, {1}...
function translator(code) {
    const table = texts(code);
    const t = (key, ...values) => String(table[key] || key).replace(/\{(\d)\}/g, (all, i) => values[i] !== undefined ? values[i] : all);
    t.code = code;
    t.table = table;
    return t;
}

// The Accept-Language header sites get in that language, as Chrome sends it ("tr" →
// "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"), so they answer in it from the moment it is picked.
function acceptLanguages(code) {
    const regional = { ar: "ar-SA", bn: "bn-BD", cs: "cs-CZ", da: "da-DK", de: "de-DE", el: "el-GR", fa: "fa-IR", fr: "fr-FR", he: "he-IL",
        hi: "hi-IN", it: "it-IT", ja: "ja-JP", ko: "ko-KR", nl: "nl-NL", pl: "pl-PL", ru: "ru-RU", sv: "sv-SE", tr: "tr-TR", uk: "uk-UA" };
    const list = [regional[code] || code, code.split("-")[0], "en-US", "en"];
    return [...new Set(list)].map((tag, i) => i === 0 ? tag : `${tag};q=${(1 - i / 10).toFixed(1)}`).join(",");
}

module.exports = { LANGUAGES, chosen, choose, current, systemLanguage, nameOf, applyToChromium, translator, acceptLanguages };

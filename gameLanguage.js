// The game's own language (not the browser's): the site takes it as a "lang" parameter on any page. The list is the
// site's language picker on its home page (29.10.2026), in its order.
const LANGUAGES = [
    { code: "de", name: "Deutsch" },
    { code: "en", name: "English UK" },
    { code: "fr", name: "Français" },
    { code: "en_US", name: "English US" },
    { code: "es", name: "Español" },
    { code: "sv", name: "Svenska" },
    { code: "ru", name: "Русский" },
    { code: "it", name: "Italiano" },
    { code: "tr", name: "Türkçe" },
    { code: "fi", name: "Suomi" },
    { code: "pl", name: "Polski" },
    { code: "da", name: "Dansk" },
    { code: "pt", name: "Português" },
    { code: "no", name: "Norsk" },
    { code: "cs", name: "Čeština" },
    { code: "sk", name: "Slovenčina" },
    { code: "pt_BR", name: "Português BR" },
    { code: "ro", name: "Română" },
    { code: "el", name: "Ελληνικά" },
    { code: "bg", name: "Български" },
    { code: "hu", name: "Magyar" },
    { code: "es_CO", name: "Español (Colombia)" },
    { code: "es_VE", name: "Español (Venezuela)" },
    { code: "es_CL", name: "Español (Chile)" },
    { code: "es_AR", name: "Español (Argentina)" },
    { code: "es_PE", name: "Español (Perú)" },
    { code: "ja", name: "日本語" }
];

const FALLBACK = "en";

function isKnown(code) {
    return LANGUAGES.some(language => language.code === code);
}

// The system's language when the game has it ("pt-BR" → pt_BR, "tr-TR" → tr, Norwegian Bokmål/Nynorsk → no),
// English otherwise.
function fromLocale(locale) {
    const parts = String(locale || "").split(/[-_]/);
    const base = parts[0].toLowerCase();
    const region = (parts[1] || "").toUpperCase();
    const candidates = [`${base}_${region}`, base === "nb" || base === "nn" ? "no" : base];
    return candidates.find(isKnown) || FALLBACK;
}

// The same page in that language: "lang" set (or replaced) among the address's parameters.
function withLanguage(link, code) {
    try {
        const target = new URL(link);
        target.searchParams.set("lang", code);
        return target.toString();
    } catch (err) {
        return link;
    }
}

module.exports = { LANGUAGES, isKnown, fromLocale, withLanguage };

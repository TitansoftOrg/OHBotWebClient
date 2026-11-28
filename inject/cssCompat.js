// CSS a current Chrome reads and the engine (Chromium 87) drops whole, rebuilt from what it does read:
// - Cascade layers (@layer, Chrome 99): a site built with Tailwind CSS 4 has all of its styles in layers and shows
//   as bare HTML. The layered rules are copied out, in the layers' order, into a <style> just before their sheet,
//   so later sheets and the sheet's own unlayered rules still win over them, as they do over layered rules.
// - Container queries (@container, Chrome 105): Google's results page lays out its columns with them. Every element
//   the CSS makes a container is measured (ResizeObserver) and carries the ids of the conditions its width meets
//   (data-ohwc-cq); the queries' rules are copied with their selectors under "[data-ohwc-cq~=id] ", into a <style>
//   just after their sheet. A query is checked against any container ancestor with its name, not only the nearest.
// - @property: its initial values, which Tailwind's utilities need, become a plain rule.
// Runs in the preload's world, on the page's DOM; only sheets the page itself may read (same origin or CORS) are
// read. :is(), :where(), :has() and nesting can't be rebuilt this way.

const MARK = "data-ohwc-css";
const QUERY_ATTRIBUTE = "data-ohwc-cq";

function skipper(css) {
    const length = css.length;
    // The index after a comment or a string starting at index, or -1.
    return index => {
        const c = css[index];
        if (c === "/" && css[index + 1] === "*") {
            const end = css.indexOf("*/", index + 2);
            return end < 0 ? length : end + 2;
        }

        if (c === "\"" || c === "'") {
            let j = index + 1;
            while (j < length && css[j] !== c) {
                j += css[j] === "\\" ? 2 : 1;
            }

            return j + 1;
        }

        return -1;
    };
}

// The top-level statements of a block of CSS: { prelude, body } with body null for one ending in ";". Strings and
// comments are skipped so a brace in them doesn't count.
function statements(css) {
    const list = [];
    const skip = skipper(css);
    const length = css.length;
    let i = 0;
    let start = 0;
    while (i < length) {
        const skipped = skip(i);
        if (skipped >= 0) {
            i = skipped;
            continue;
        }

        const c = css[i];
        if (c === ";") {
            list.push({ prelude: css.slice(start, i).trim(), body: null });
            start = ++i;
        } else if (c === "{") {
            let depth = 1;
            let j = i + 1;
            while (j < length && depth > 0) {
                const s = skip(j);
                if (s >= 0) {
                    j = s;
                    continue;
                }

                if (css[j] === "{") {
                    depth++;
                } else if (css[j] === "}") {
                    depth--;
                }

                j++;
            }

            list.push({ prelude: css.slice(start, i).trim(), body: css.slice(i + 1, j - 1) });
            start = i = j;
        } else if (c === "}") {
            start = ++i;
        } else {
            i++;
        }
    }

    return list;
}

// Splits at the top-level occurrences of separator (outside brackets, parentheses and strings).
function splitTop(text, separator) {
    const parts = [];
    const skip = skipper(text);
    let depth = 0;
    let start = 0;
    let i = 0;
    while (i < text.length) {
        const skipped = skip(i);
        if (skipped >= 0) {
            i = skipped;
            continue;
        }

        const c = text[i];
        if (c === "(" || c === "[") {
            depth++;
        } else if (c === ")" || c === "]") {
            depth--;
        } else if (depth === 0 && c === separator) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }

        i++;
    }

    parts.push(text.slice(start));
    return parts;
}

function layerNode(name) {
    return { name, children: [], byName: new Map(), own: [] };
}

function childLayer(parent, name) {
    let node = parent.byName.get(name);
    if (!node) {
        node = layerNode(name);
        parent.byName.set(name, node);
        parent.children.push(node);
    }

    return node;
}

// "a.b" under parent: a, then b inside it.
function layerPath(parent, dotted) {
    let node = parent;
    for (const part of dotted.split(".").map(p => p.trim()).filter(Boolean)) {
        node = childLayer(node, part);
    }

    return node;
}

function wrap(text, wrappers) {
    return wrappers.reduceRight((inner, prelude) => `${prelude}{${inner}}`, text);
}

function prefixSelectors(selectors, prefix) {
    return splitTop(selectors, ",").map(s => prefix + s.trim()).join(",");
}

// A length in px; em and rem as 16px, the engine's default font size.
function pixels(text) {
    const m = /^(-?[\d.]+)(px|em|rem)?$/i.exec(text.trim());
    if (!m) {
        return NaN;
    }

    return parseFloat(m[1]) * (m[2] && m[2].toLowerCase() !== "px" ? 16 : 1);
}

const WIDTHS = new Set(["width", "inline-size"]);
const COMPARE = {
    "<": (a, b) => a < b,
    "<=": (a, b) => a <= b,
    ">": (a, b) => a > b,
    ">=": (a, b) => a >= b,
    "=": (a, b) => a === b
};
const FLIP = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=" };

// One "(...)" of a query as a test of the container's width; height and unknown features never match.
function feature(text) {
    const inner = text.trim().replace(/^\(/, "").replace(/\)$/, "").trim();
    if (/^\(/.test(inner) || /^not\s/i.test(inner)) {
        return condition(inner);
    }

    const colon = /^([\w-]+)\s*:\s*(.+)$/.exec(inner);
    if (colon) {
        const name = colon[1].toLowerCase();
        const value = pixels(colon[2]);
        if (Number.isNaN(value)) {
            return () => false;
        }

        if (name === "min-width" || name === "min-inline-size") {
            return width => width >= value;
        }

        if (name === "max-width" || name === "max-inline-size") {
            return width => width <= value;
        }

        if (WIDTHS.has(name)) {
            return width => width === value;
        }

        return () => false;
    }

    // Range syntax: "width > 500px", "500px <= width", "400px < width <= 700px".
    const parts = inner.split(/\s*(<=|>=|<|>|=)\s*/);
    if (parts.length === 3 || parts.length === 5) {
        const tests = [];
        for (let i = 0; i + 2 < parts.length; i += 2) {
            const left = parts[i];
            const op = parts[i + 1];
            const right = parts[i + 2];
            if (WIDTHS.has(left.toLowerCase())) {
                const value = pixels(right);
                tests.push(width => COMPARE[op](width, value));
            } else if (WIDTHS.has(right.toLowerCase())) {
                const value = pixels(left);
                tests.push(width => COMPARE[FLIP[op]](width, value));
            } else {
                return () => false;
            }
        }

        return width => tests.every(test => test(width));
    }

    return () => false;
}

// "not (...)", "(...) and (...)", "(...) or (...)".
function condition(text) {
    const trimmed = text.trim();
    const ors = splitWords(trimmed, "or");
    if (ors.length > 1) {
        const tests = ors.map(condition);
        return width => tests.some(test => test(width));
    }

    const ands = splitWords(trimmed, "and");
    if (ands.length > 1) {
        const tests = ands.map(condition);
        return width => tests.every(test => test(width));
    }

    const not = /^not\s+(.+)$/i.exec(trimmed);
    if (not) {
        const test = condition(not[1]);
        return width => !test(width);
    }

    return feature(trimmed);
}

// Splits at a keyword outside parentheses.
function splitWords(text, word) {
    const parts = [];
    let depth = 0;
    let start = 0;
    const pattern = new RegExp(`^\\s${word}\\s`, "i");
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "(") {
            depth++;
        } else if (c === ")") {
            depth--;
        } else if (depth === 0 && pattern.test(text.slice(i, i + word.length + 2))) {
            parts.push(text.slice(start, i));
            start = i + word.length + 2;
            i = start - 1;
        }
    }

    parts.push(text.slice(start));
    return parts.map(p => p.trim()).filter(Boolean);
}

// "@container srp (min-width: 800px)": the container's name (or null) and the condition's text.
function containerQuery(prelude) {
    const rest = prelude.slice("@container".length).trim();
    const m = /^(?!not\b|and\b|or\b)([a-zA-Z_-][\w-]*)\s*(.*)$/.exec(rest);
    return m ? { name: m[1], text: m[2] } : { name: null, text: rest };
}

// The container names a rule's declarations give ([] for a container without a name), or null when none.
function containerNames(body) {
    let names = null;
    for (const declaration of splitTop(body, ";")) {
        const m = /^\s*(container|container-name|container-type)\s*:\s*(.+?)\s*(!important)?\s*$/i.exec(declaration);
        if (!m) {
            continue;
        }

        const property = m[1].toLowerCase();
        const value = m[2].trim();
        if (value.toLowerCase() === "none" || value.toLowerCase() === "normal") {
            continue;
        }

        names = names || [];
        if (property === "container-name") {
            names.push(...value.split(/\s+/));
        } else if (property === "container") {
            const named = value.split("/")[0].trim();
            if (value.includes("/") && named) {
                names.push(...named.split(/\s+/));
            }
        }
    }

    return names;
}

const GROUP_RULE = /^@(media|supports|document|-moz-document)\b/i;

function ruleText(prelude, body, prefix) {
    if (body === null) {
        return `${prelude};`;
    }

    if (!prefix || /^@/.test(prelude) && !GROUP_RULE.test(prelude)) {
        return `${prelude}{${body}}`;
    }

    if (GROUP_RULE.test(prelude)) {
        return `${prelude}{${statements(body).map(child => ruleText(child.prelude, child.body, prefix)).join("")}}`;
    }

    return `${prefixSelectors(prelude, prefix)}{${body}}`;
}

// Sorts a block's rules: layered ones into the layer tree, those under a container query (prefix: their
// "[data-ohwc-cq~=id] " selectors) into the layer tree or, unlayered, into state.after. wrappers: the
// @media/@supports preludes around the block.
function sort(css, layer, wrappers, prefix, state) {
    for (const { prelude, body } of statements(css)) {
        const at = /^@([\w-]+)/.exec(prelude);
        const name = at ? at[1].toLowerCase() : "";
        if (name === "layer") {
            const names = prelude.slice(6).trim();
            if (body === null) {
                for (const one of names.split(",")) {
                    layerPath(layer, one);
                }
            } else {
                const node = names ? layerPath(layer, names) : childLayer(layer, `\0${state.anonymous++}`);
                sort(body, node, wrappers, prefix, state);
            }

            continue;
        }

        if (name === "container" && body !== null) {
            const query = containerQuery(prelude);
            const id = state.query(query.name, query.text);
            sort(body, layer, wrappers, `${prefix}[${QUERY_ATTRIBUTE}~="${id}"] `, state);
            continue;
        }

        if (name === "property" && body !== null) {
            const value = /(?:^|;)\s*initial-value\s*:([^;]*)/i.exec(body);
            if (value && value[1].trim()) {
                const inherits = /(?:^|;)\s*inherits\s*:\s*true/i.test(body);
                (inherits ? state.inherited : state.defaults).push(`${prelude.slice(9).trim()}:${value[1].trim()}`);
            }

            continue;
        }

        if (body !== null && GROUP_RULE.test(prelude) && /@(layer|container)\b/i.test(body)) {
            sort(body, layer, wrappers.concat(prelude), prefix, state);
            continue;
        }

        // Rules the engine keeps (unlayered, outside a container query) aren't copied.
        if (layer.name !== null || prefix) {
            (layer.name !== null ? layer.own : state.after).push(wrap(ruleText(prelude, body, prefix), wrappers));
        }

        if (body !== null && !at) {
            const names = containerNames(body);
            if (names) {
                for (const selector of splitTop(prelude, ",")) {
                    state.containers.push({ selector: selector.trim(), names });
                }
            }
        }
    }
}

// A layer's sublayers come before its own rules, as they lose to them.
function emit(node, out) {
    for (const child of node.children) {
        emit(child, out);
    }

    if (node.name !== null) {
        out.push(...node.own);
    }
}

// url() addresses are relative to the sheet; the copies sit in the page, so they are made absolute.
function absoluteUrls(css, base) {
    const fix = link => {
        if (!base || /^(data:|[a-z][\w+.-]*:|#)/i.test(link)) {
            return link;
        }

        try {
            return new URL(link, base).href;
        } catch (error) {
            return link;
        }
    };

    return css.replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (whole, quote, link) => `url("${fix(link.trim())}")`);
}

// What a sheet needs added: before (layered rules, @property values), after (container query rules), the queries
// to check ({ id, name, test }) and the containers' selectors; null when it needs nothing. nextId names a query.
function convert(css, base, nextId) {
    if (!/@(layer|property|container)\b|container(-type|-name)?\s*:/i.test(css)) {
        return null;
    }

    let counter = 0;
    const next = nextId || (() => `q${counter++}`);
    const queries = [];
    const state = {
        anonymous: 0, defaults: [], inherited: [], after: [], containers: [],
        query: (name, text) => {
            const id = next();
            queries.push({ id, name, test: condition(text) });
            return id;
        }
    };
    const root = layerNode(null);
    sort(css, root, [], "", state);
    const before = [];
    if (state.inherited.length) {
        before.push(`:root{${state.inherited.join(";")}}`);
    }

    if (state.defaults.length) {
        before.push(`*,::before,::after,::backdrop{${state.defaults.join(";")}}`);
    }

    emit(root, before);
    const result = {
        before: before.length ? absoluteUrls(before.join("\n"), base) : "",
        after: state.after.length ? absoluteUrls(state.after.join("\n"), base) : "",
        queries,
        containers: state.containers
    };
    return result.before || result.after || result.containers.length ? result : null;
}

// Measures the containers and marks each with the ids of the queries its width meets.
function containerWatcher() {
    const queries = [];
    const selectors = new Map();
    const elements = new Map();
    const observer = new ResizeObserver(entries => {
        for (const entry of entries) {
            mark(entry.target, entry.contentRect.width);
        }
    });

    function mark(element, width) {
        const names = elements.get(element);
        if (!names) {
            return;
        }

        const ids = queries.filter(q => (q.name === null || names.has(q.name)) && q.test(width)).map(q => q.id);
        const value = ids.join(" ");
        if ((element.getAttribute(QUERY_ATTRIBUTE) || "") !== value) {
            element.setAttribute(QUERY_ATTRIBUTE, value);
        }
    }

    function adopt(element, names) {
        let known = elements.get(element);
        if (!known) {
            known = new Set();
            elements.set(element, known);
            observer.observe(element);
        }

        names.forEach(name => known.add(name));
    }

    function find(root) {
        for (const [selector, names] of selectors) {
            try {
                if (root.matches && root.matches(selector)) {
                    adopt(root, names);
                }

                root.querySelectorAll(selector).forEach(element => adopt(element, names));
            } catch (error) {
                // A selector the engine can't read (:is, :has...) finds nothing.
            }
        }
    }

    // Measures every container again (a new query may hold for them) and forgets the removed ones.
    function remeasure() {
        for (const element of [...elements.keys()]) {
            observer.unobserve(element);
            if (element.isConnected) {
                observer.observe(element);
            } else {
                elements.delete(element);
            }
        }
    }

    return {
        get used() {
            return selectors.size > 0;
        },
        add(result) {
            queries.push(...result.queries);
            for (const { selector, names } of result.containers) {
                const known = selectors.get(selector) || [];
                selectors.set(selector, known.concat(names));
            }

            if (document.documentElement) {
                find(document.documentElement);
            }

            remeasure();
        },
        find
    };
}

function start() {
    if (typeof window === "undefined" || typeof document === "undefined") {
        return;
    }

    // An engine that reads all of these needs nothing.
    if (window.CSSLayerBlockRule && window.CSSContainerRule) {
        return;
    }

    const seen = new WeakSet();
    const sheets = new Map();
    const watcher = containerWatcher();
    let counter = 0;
    const nextId = () => `q${counter++}`;
    let pending = new Set();
    let scheduled = false;

    function styleElement(css) {
        const style = document.createElement("style");
        style.setAttribute(MARK, "");
        style.textContent = css;
        return style;
    }

    function apply(element, result) {
        if (!result || !element.parentNode) {
            return;
        }

        if (result.before) {
            element.parentNode.insertBefore(styleElement(result.before), element);
        }

        if (result.after) {
            element.parentNode.insertBefore(styleElement(result.after), element.nextSibling);
        }

        if (result.queries.length || result.containers.length) {
            watcher.add(result);
        }
    }

    // Each sheet's text is read and converted once per page; its query ids stay the same for every <link> to it.
    function read(href) {
        if (!sheets.has(href)) {
            sheets.set(href, fetch(href, { credentials: "same-origin", cache: "force-cache" })
                .then(response => (response.ok ? response.text() : ""))
                .then(text => convert(text, href, nextId))
                .catch(() => null));
        }

        return sheets.get(href);
    }

    function look(element) {
        if (seen.has(element) || element.hasAttribute(MARK)) {
            return;
        }

        if (element.localName === "link") {
            const rel = (element.getAttribute("rel") || "").toLowerCase().split(/\s+/);
            if (!rel.includes("stylesheet") || !element.href || !/^https?:/i.test(element.href)) {
                return;
            }

            seen.add(element);
            read(element.href).then(result => apply(element, result));
        } else if (element.localName === "style") {
            const text = element.textContent;
            if (!text) {
                return;
            }

            seen.add(element);
            apply(element, convert(text, document.baseURI, nextId));
        }
    }

    function scan(node) {
        if (node.nodeType !== 1) {
            return;
        }

        if (node.localName === "link" || node.localName === "style") {
            look(node);
        } else if (node.querySelectorAll) {
            node.querySelectorAll("link, style").forEach(look);
        }
    }

    // New elements, or ones whose class changed, may be containers; they are looked at once a frame.
    function later(node) {
        if (!watcher.used || node.nodeType !== 1) {
            return;
        }

        pending.add(node);
        if (!scheduled) {
            scheduled = true;
            requestAnimationFrame(() => {
                scheduled = false;
                const nodes = pending;
                pending = new Set();
                nodes.forEach(n => n.isConnected && watcher.find(n));
            });
        }
    }

    new MutationObserver(records => {
        for (const record of records) {
            if (record.type === "childList") {
                record.addedNodes.forEach(node => {
                    scan(node);
                    later(node);
                });
                // A <style> filled after it was added (its text arrives as a child).
                if (record.target.localName === "style") {
                    look(record.target);
                }
            } else if (record.attributeName === "class") {
                later(record.target);
            } else {
                look(record.target);
            }
        }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "rel", "class"] });

    if (document.documentElement) {
        scan(document.documentElement);
    }
}

module.exports = { start, convert, statements, condition };

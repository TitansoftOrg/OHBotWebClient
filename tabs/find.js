// The find box (client.js openFind): typing searches the tab's page anew, Enter and the arrows go to the next or the
// previous match, Esc and the cross close the box. The main process sends back how many matches there are.
const text = document.getElementById("text");
const count = document.getElementById("count");
const previousButton = document.getElementById("previous");
const nextButton = document.getElementById("next");

function show(result) {
    const any = text.value.length > 0;
    count.textContent = any ? `${result.ordinal}/${result.matches}` : "";
    count.classList.toggle("none", any && result.matches === 0);
    previousButton.disabled = nextButton.disabled = !any || result.matches === 0;
}

function step(forward) {
    if (text.value.length > 0) {
        window.finder.send("find", { text: text.value, forward, next: true });
    }
}

text.addEventListener("input", () => {
    window.finder.send("find", { text: text.value, forward: true, next: false });
});

text.addEventListener("keydown", event => {
    if (event.key === "Enter") {
        event.preventDefault();
        step(!event.shiftKey);
    } else if (event.key === "Escape") {
        event.preventDefault();
        window.finder.send("close");
    }
});

previousButton.addEventListener("click", () => step(false));
nextButton.addEventListener("click", () => step(true));
document.getElementById("close").addEventListener("click", () => window.finder.send("close"));

// Opened again (Ctrl+F): the last text, all of it picked, so typing replaces it.
window.finder.onOpen(last => {
    if (typeof last === "string" && text.value !== last) {
        text.value = last;
    }

    text.focus();
    text.select();
    show({ ordinal: 0, matches: 0 });
});

window.finder.onResult(result => show(result));

// The box in the browser's language; the keys stay as they are, as in Chrome.
window.finder.onTexts(message => {
    const texts = message.texts || {};
    const text = key => texts[key] || key;
    document.documentElement.lang = message.code || "en";
    document.getElementById("text").placeholder = text("findInPage");
    previousButton.title = `${text("previous")} (Shift+Enter)`;
    nextButton.title = `${text("next")} (Enter)`;
    document.getElementById("close").title = `${text("close")} (Esc)`;
});
window.finder.send("ready");

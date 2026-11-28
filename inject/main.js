// The page's loading bar, the functions a current Chrome has and the engine hasn't (polyfills.js) and the CSS it
// can't read, rebuilt (cssCompat.js: cascade layers, container queries, @property); nothing else is injected.
const { webFrame } = require("electron");
const nprogress = require("../libs/nprogress/nprogress");
const nprogressCss = require("../libs/nprogress/nprogressCss.js");
const polyfills = require("./polyfills");
const cssCompat = require("./cssCompat");

// Run in the page's own world: called here, it runs before the page's first script.
webFrame.executeJavaScript(`(${polyfills.toString()})();`);
cssCompat.start();

function injectCss(data) {
    const style = document.createElement("style");
    style.textContent = data;
    document.head.append(style);
}

document.onreadystatechange = () => {
    if (document.readyState === "interactive") {
        injectCss(nprogressCss);
        injectCss("#nprogress .bar {background: #3DD6F5 !important; height: 3px !important;} #nprogress .peg {box-shadow: 0 0 10px #3DD6F5, 0 0 5px #3DD6F5 !important;}");
        nprogress.configure({ showSpinner: false });
        nprogress.start();
    } else {
        setTimeout(() => {
            nprogress.done();
        }, 1000);
    }
};

window.addEventListener("beforeunload", () => {
    nprogress.configure({ showSpinner: false, minimum: 0.01 });
    nprogress.start();
});

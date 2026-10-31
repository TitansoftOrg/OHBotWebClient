// The request Orbit Helper starts this browser with. It travels in the OHWC_LAUNCH environment variable as JSON -
// never on the command line, which other programs can read:
//
//   { "server": "tr5", "dosid": "...", "profile": "123456",
//     "proxy": { "type": "http" | "socks5", "host": "...", "port": 8080, "username": "...", "password": "..." } }
//
// "proxy" is left out to connect directly. Started without a request (from the Start menu), the browser opens
// darkorbit.com for a normal login. A request it can't use comes back as { error }: the browser then says so and
// quits rather than open anything - above all never directly when a proxy was asked for.

const VARIABLE = "OHWC_LAUNCH";

// The site's server tags: tr5, int1, gbl3... The URL is built from it, so nothing else is let through.
const SERVER_TAG = /^[a-z]{2,4}[0-9]{1,3}$/;

// Only digits: it becomes a folder name.
const PROFILE = /^[0-9]{1,12}$/;

function take() {
    const raw = process.env[VARIABLE];
    delete process.env[VARIABLE];
    if (!raw) {
        return null;
    }

    let data;
    try {
        data = JSON.parse(raw);
    } catch (err) {
        return { error: "The launch request could not be read." };
    }

    if (!data || typeof data !== "object" || !SERVER_TAG.test(String(data.server)) || typeof data.dosid !== "string" || !/^[A-Za-z0-9]{8,128}$/.test(data.dosid)) {
        return { error: "The launch request has no valid server or session." };
    }

    const proxy = proxyOf(data.proxy);
    if (data.proxy && !proxy) {
        return { error: "The proxy in the launch request is not valid." };
    }

    return {
        server: data.server,
        dosid: data.dosid,
        profile: PROFILE.test(String(data.profile)) ? String(data.profile) : null,
        proxy
    };
}

function proxyOf(proxy) {
    if (!proxy || typeof proxy !== "object") {
        return null;
    }

    const type = proxy.type === "socks5" ? "socks5" : proxy.type === "http" ? "http" : null;
    const port = Number(proxy.port);
    if (!type || typeof proxy.host !== "string" || !/^[A-Za-z0-9.\-:\[\]]{1,255}$/.test(proxy.host) || !Number.isInteger(port) || port < 1 || port > 65535) {
        return null;
    }

    return {
        type,
        host: proxy.host,
        port,
        username: typeof proxy.username === "string" && proxy.username ? proxy.username : null,
        password: typeof proxy.password === "string" ? proxy.password : null
    };
}

module.exports = { take };

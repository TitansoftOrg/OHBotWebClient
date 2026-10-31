const net = require("net");

// Chromium can't log in to a SOCKS5 proxy (it has no username/password for SOCKS at all), so a SOCKS5 proxy with a
// username is reached through this bridge: a SOCKS5 server on the loopback, without a login, that passes every
// connection on to the real proxy after logging in there (RFC 1929). The CONNECT request goes on as Chromium wrote
// it, so host names are still resolved by the proxy, never here. It lives as long as the browser.

// A connection that hasn't finished its handshake by then is dropped.
const HANDSHAKE_MS = 15000;

const VERSION = 5;
const NO_LOGIN = 0x00;
const USER_PASS = 0x02;
const NO_METHOD = 0xff;
const CONNECT = 0x01;
const GENERAL_FAILURE = 0x01;
const COMMAND_NOT_SUPPORTED = 0x07;

// The bridge's port on 127.0.0.1; rejects when the username or password can't be sent (over 255 bytes).
function startSocksBridge(proxy) {
    const username = Buffer.from(proxy.username || "", "utf8");
    const password = Buffer.from(proxy.password || "", "utf8");
    if (username.length < 1 || username.length > 255 || password.length > 255) {
        return Promise.reject(new Error("The proxy's username or password is too long for SOCKS5."));
    }

    const login = Buffer.concat([Buffer.from([1, username.length]), username, Buffer.from([password.length]), password]);
    const server = net.createServer(client => bridge(client, proxy, login));

    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
}

async function bridge(client, proxy, login) {
    let upstream = null;
    const close = () => {
        client.destroy();
        if (upstream) {
            upstream.destroy();
        }
    };
    const timer = setTimeout(close, HANDSHAKE_MS);
    const fromClient = reader(client);

    try {
        // Chromium's greeting: it only ever offers "no login".
        const greeting = await fromClient.read(2);
        const methods = await fromClient.read(greeting[1]);
        if (greeting[0] !== VERSION || !methods.includes(NO_LOGIN)) {
            client.end(Buffer.from([VERSION, NO_METHOD]));
            return;
        }
        client.write(Buffer.from([VERSION, NO_LOGIN]));

        const request = await readAddressed(fromClient);
        if (request[1] !== CONNECT) {
            client.end(failure(COMMAND_NOT_SUPPORTED));
            return;
        }

        upstream = net.connect(proxy.port, proxy.host);
        const fromProxy = reader(upstream);
        await new Promise((resolve, reject) => {
            upstream.once("connect", resolve);
            upstream.once("error", reject);
        });

        upstream.write(Buffer.from([VERSION, 1, USER_PASS]));
        const chosen = await fromProxy.read(2);
        if (chosen[0] !== VERSION || chosen[1] !== USER_PASS) {
            throw new Error("The proxy doesn't take a username and password.");
        }

        upstream.write(login);
        const status = await fromProxy.read(2);
        if (status[1] !== 0) {
            throw new Error("The proxy refused the username or password.");
        }

        // The proxy's own answer to the request goes back to Chromium as it is, failures included.
        upstream.write(request);
        const reply = await readAddressed(fromProxy);
        client.write(reply);
        if (reply[1] !== 0) {
            client.end();
            upstream.destroy();
            return;
        }

        clearTimeout(timer);
        const fromClientRest = fromClient.release();
        const fromProxyRest = fromProxy.release();
        if (fromProxyRest.length > 0) {
            client.write(fromProxyRest);
        }
        if (fromClientRest.length > 0) {
            upstream.write(fromClientRest);
        }

        client.on("error", close);
        upstream.on("error", close);
        client.on("close", close);
        upstream.on("close", close);
        client.pipe(upstream);
        upstream.pipe(client);
    } catch (err) {
        clearTimeout(timer);
        if (!client.destroyed) {
            client.end(failure(GENERAL_FAILURE));
        }
        if (upstream) {
            upstream.destroy();
        }
    }
}

// A request or a reply: version, command/status, reserved, address type, the address, the port.
async function readAddressed(from) {
    const head = await from.read(4);
    let address;
    if (head[3] === 0x01) {
        address = await from.read(4);
    } else if (head[3] === 0x04) {
        address = await from.read(16);
    } else if (head[3] === 0x03) {
        const length = await from.read(1);
        address = Buffer.concat([length, await from.read(length[0])]);
    } else {
        throw new Error("Unknown SOCKS5 address type.");
    }

    return Buffer.concat([head, address, await from.read(2)]);
}

function failure(code) {
    return Buffer.from([VERSION, code, 0, 0x01, 0, 0, 0, 0, 0, 0]);
}

// Reads a handshake from a socket a set number of bytes at a time; release() hands the socket over to piping along
// with whatever came past the handshake.
function reader(socket) {
    let buffer = Buffer.alloc(0);
    let waiting = null;
    let closed = false;

    const check = () => {
        if (!waiting) {
            return;
        }

        if (buffer.length >= waiting.size) {
            const { size, resolve } = waiting;
            waiting = null;
            const chunk = buffer.subarray(0, size);
            buffer = buffer.subarray(size);
            resolve(chunk);
        } else if (closed) {
            const { reject } = waiting;
            waiting = null;
            reject(new Error("The connection closed during the handshake."));
        }
    };
    const onData = data => {
        buffer = Buffer.concat([buffer, data]);
        check();
    };
    const onClose = () => {
        closed = true;
        check();
    };

    socket.on("data", onData);
    socket.on("end", onClose);
    socket.on("close", onClose);
    socket.on("error", onClose);

    return {
        read: size => new Promise((resolve, reject) => {
            waiting = { size, resolve, reject };
            check();
        }),
        release: () => {
            // Paused first, so nothing arrives between here and the pipe.
            socket.pause();
            socket.off("data", onData);
            socket.off("end", onClose);
            socket.off("close", onClose);
            socket.off("error", onClose);
            const rest = buffer;
            buffer = Buffer.alloc(0);
            return rest;
        }
    };
}

module.exports = startSocksBridge;

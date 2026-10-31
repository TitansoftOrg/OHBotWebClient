// The engine is Chromium 87 (Flash ends with Electron 11), so sites written for a current Chrome call functions it
// hasn't, and their pages stop half drawn (Google's needs structuredClone). This adds the common ones a script can
// add, in the page's own world before its scripts run; nothing the engine already has is replaced. Newer syntax and
// CSS can't be added this way, so some sites still won't work fully.
function polyfills() {
    function define(target, name, value) {
        if (target && !(name in target)) {
            Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
        }
    }

    function at(index) {
        const length = this.length;
        let i = Math.trunc(index) || 0;
        if (i < 0) {
            i += length;
        }

        return i < 0 || i >= length ? undefined : this[i];
    }

    function findLast(predicate, thisArg) {
        for (let i = this.length - 1; i >= 0; i--) {
            if (predicate.call(thisArg, this[i], i, this)) {
                return this[i];
            }
        }

        return undefined;
    }

    function findLastIndex(predicate, thisArg) {
        for (let i = this.length - 1; i >= 0; i--) {
            if (predicate.call(thisArg, this[i], i, this)) {
                return i;
            }
        }

        return -1;
    }

    const TypedArray = Object.getPrototypeOf(Int8Array);
    for (const target of [Array.prototype, String.prototype, TypedArray.prototype]) {
        define(target, "at", at);
    }

    for (const target of [Array.prototype, TypedArray.prototype]) {
        define(target, "findLast", findLast);
        define(target, "findLastIndex", findLastIndex);
    }

    // The copying array methods (Chrome 110).
    define(Array.prototype, "toReversed", function () {
        return Array.from(this).reverse();
    });
    define(Array.prototype, "toSorted", function (compare) {
        return Array.from(this).sort(compare);
    });
    define(Array.prototype, "toSpliced", function (...args) {
        const copy = Array.from(this);
        copy.splice(...args);
        return copy;
    });
    define(Array.prototype, "with", function (index, value) {
        const copy = Array.from(this);
        const i = index < 0 ? copy.length + Math.trunc(index) : Math.trunc(index);
        if (i < 0 || i >= copy.length) {
            throw new RangeError("Invalid index");
        }

        copy[i] = value;
        return copy;
    });

    define(Object, "hasOwn", (object, key) => Object.prototype.hasOwnProperty.call(Object(object), key));

    function groupInto(items, keyOf, add) {
        let index = 0;
        for (const item of items) {
            add(keyOf(item, index++), item);
        }
    }

    define(Object, "groupBy", (items, keyOf) => {
        const groups = Object.create(null);
        groupInto(items, keyOf, (key, item) => (groups[key] = groups[key] || []).push(item));
        return groups;
    });
    define(Map, "groupBy", (items, keyOf) => {
        const groups = new Map();
        groupInto(items, keyOf, (key, item) => {
            if (!groups.has(key)) {
                groups.set(key, []);
            }

            groups.get(key).push(item);
        });
        return groups;
    });

    define(Promise, "withResolvers", function () {
        let resolve;
        let reject;
        const promise = new this((yes, no) => {
            resolve = yes;
            reject = no;
        });
        return { promise, resolve, reject };
    });

    define(Array, "fromAsync", async function (items, mapper, thisArg) {
        const result = [];
        let index = 0;
        if (items[Symbol.asyncIterator]) {
            for await (const item of items) {
                result.push(mapper ? await mapper.call(thisArg, item, index++) : item);
            }
        } else {
            for (const item of Array.from(items)) {
                const value = await item;
                result.push(mapper ? await mapper.call(thisArg, value, index++) : value);
            }
        }

        return result;
    });

    // The set operations (Chrome 122); the other side only needs has() and keys(), as in the standard.
    function keysOf(other) {
        return Array.from(other.keys());
    }

    define(Set.prototype, "union", function (other) {
        const result = new Set(this);
        keysOf(other).forEach(key => result.add(key));
        return result;
    });
    define(Set.prototype, "intersection", function (other) {
        return new Set(Array.from(this).filter(key => other.has(key)));
    });
    define(Set.prototype, "difference", function (other) {
        return new Set(Array.from(this).filter(key => !other.has(key)));
    });
    define(Set.prototype, "symmetricDifference", function (other) {
        const result = new Set(this);
        keysOf(other).forEach(key => this.has(key) ? result.delete(key) : result.add(key));
        return result;
    });
    define(Set.prototype, "isSubsetOf", function (other) {
        return Array.from(this).every(key => other.has(key));
    });
    define(Set.prototype, "isSupersetOf", function (other) {
        return keysOf(other).every(key => this.has(key));
    });
    define(Set.prototype, "isDisjointFrom", function (other) {
        return Array.from(this).every(key => !other.has(key));
    });

    if (window.AbortSignal) {
        define(AbortSignal.prototype, "throwIfAborted", function () {
            if (this.aborted) {
                throw this.reason !== undefined ? this.reason : new DOMException("This operation was aborted", "AbortError");
            }
        });
        define(AbortSignal, "timeout", milliseconds => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(), milliseconds);
            return controller.signal;
        });
        define(AbortSignal, "any", signals => {
            const controller = new AbortController();
            for (const signal of signals) {
                if (signal.aborted) {
                    controller.abort();
                    break;
                }

                signal.addEventListener("abort", () => controller.abort(), { once: true });
            }

            return controller.signal;
        });
    }

    if (window.crypto && crypto.getRandomValues) {
        define(crypto, "randomUUID", () => {
            const bytes = crypto.getRandomValues(new Uint8Array(16));
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
            return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        });
    }

    // structuredClone (Chrome 98): the plain data the standard copies, keeping shared and circular references;
    // functions and DOM nodes can't be copied, as in the real one. Blobs, files and images are kept as they are.
    define(window, "structuredClone", value => {
        const seen = new Map();

        function fail(what) {
            throw new DOMException(`${what} could not be cloned.`, "DataCloneError");
        }

        function copy(item) {
            if (typeof item === "function" || typeof item === "symbol") {
                fail(String(item));
            }

            if (item === null || typeof item !== "object") {
                return item;
            }

            if (seen.has(item)) {
                return seen.get(item);
            }

            let result;
            if (item instanceof Date) {
                result = new Date(item.getTime());
            } else if (item instanceof RegExp) {
                result = new RegExp(item.source, item.flags);
            } else if (item instanceof Boolean || item instanceof Number || item instanceof String) {
                result = Object(item.valueOf());
            } else if (item instanceof ArrayBuffer) {
                result = item.slice(0);
            } else if (ArrayBuffer.isView(item)) {
                const buffer = copy(item.buffer);
                result = item instanceof DataView
                    ? new DataView(buffer, item.byteOffset, item.byteLength)
                    : new item.constructor(buffer, item.byteOffset, item.length);
            } else if ((window.Blob && item instanceof Blob) || (window.ImageData && item instanceof ImageData)
                || (window.ImageBitmap && item instanceof ImageBitmap)) {
                result = item;
            } else if (window.Node && item instanceof Node) {
                fail(Object.prototype.toString.call(item));
            } else if (item instanceof Map) {
                result = new Map();
                seen.set(item, result);
                item.forEach((entry, key) => result.set(copy(key), copy(entry)));
                return result;
            } else if (item instanceof Set) {
                result = new Set();
                seen.set(item, result);
                item.forEach(entry => result.add(copy(entry)));
                return result;
            } else if (item instanceof Error) {
                const errors = { EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
                result = new (errors[item.name] || Error)(item.message);
                seen.set(item, result);
                if (item.stack !== undefined) {
                    result.stack = item.stack;
                }

                return result;
            } else {
                result = Array.isArray(item) ? new Array(item.length) : {};
                seen.set(item, result);
                for (const key of Object.keys(item)) {
                    result[key] = copy(item[key]);
                }

                return result;
            }

            seen.set(item, result);
            return result;
        }

        return copy(value);
    });
}

module.exports = polyfills;

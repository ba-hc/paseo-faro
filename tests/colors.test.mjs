import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { alpha, channels, isLight } = await import(pathToFileURL(root + "/client/tokens.ts").href);

// 1. Theme colours in every form a theme may use.
assert.deepEqual(channels("#7C5CFF"), [124, 92, 255]);
assert.deepEqual(channels("#abc"), [170, 187, 204]);
assert.deepEqual(channels("#7C5CFF80"), [124, 92, 255], "8-digit hex drops its alpha");
assert.deepEqual(channels("rgb(10, 20, 30)"), [10, 20, 30]);
assert.deepEqual(channels("rgba(10,20,30,0.5)"), [10, 20, 30]);
assert.equal(channels("var(--accent)"), null);
assert.equal(channels("#12345"), null);
console.log("ok: channels");

// 2. alpha() keeps a colour it can't read, and makes the rest translucent.
assert.equal(alpha("#7C5CFF", 0.2), "rgba(124, 92, 255, 0.2)");
assert.equal(alpha("rgb(1, 2, 3)", 0.5), "rgba(1, 2, 3, 0.5)");
assert.equal(alpha("transparent", 0.5), "transparent");
console.log("ok: alpha");

// 3. Light or dark, whatever the notation.
assert.equal(isLight("#FFFFFF"), true);
assert.equal(isLight("#fff"), true);
assert.equal(isLight("rgb(18, 18, 22)"), false);
assert.equal(isLight("not a colour"), false);
console.log("ok: isLight");

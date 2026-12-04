import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

// Every literal passed to t() on Faro's screens has its Spanish: a new string can't ship in English only.
const dicts = await Promise.all(["common", "home", "inbox", "mission", "panel", "settings", "timeline", "lab", "radar", "safety", "memory", "track", "harvest", "taint", "why", "ship", "coverage", "profile", "ripple", "problems", "affected", "boot", "fragile", "size", "data", "breaking", "house", "bench", "twice", "envs", "stack"].map((f) => load(`/client/i18n/${f}.ts`)));
const ES = Object.assign({}, ...dicts.flatMap((m) => Object.values(m)));

// The daemon's pack is the same table: a map that exists but is not merged would ship nowhere.
const { sourceStrings } = await load("/client/i18n/pack.ts");
assert.deepEqual(sourceStrings(), ES, "the pack merges every Spanish map");

async function sources(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "i18n") out.push(...(await sources(full)));
    } else if (/\.tsx?$/.test(entry.name) && entry.name !== "i18n.ts") out.push(full);
  }
  return out;
}

const files = await sources(join(root, "client"));
const CALL = /\bt\(\s*"((?:[^"\\]|\\.)*)"/g;
const missing = new Map();
let seen = 0;
for (const file of files) {
  const text = await readFile(file, "utf8");
  for (const m of text.matchAll(CALL)) {
    const key = JSON.parse(`"${m[1]}"`);
    seen++;
    if (!(key in ES)) missing.set(key, file.slice(root.length + 1).replace(/\\/g, "/"));
  }
}
assert.ok(seen > 300, `found ${seen} t() calls`);
assert.deepEqual(
  [...missing].map(([key, file]) => `${file}: ${key}`),
  [],
  "every t() string has a Spanish entry",
);

// Placeholders survive translation: a {name} in English is a {name} in Spanish.
for (const [en, es] of Object.entries(ES)) {
  const want = (en.match(/\{\w+\}/g) ?? []).sort();
  const got = (es.match(/\{\w+\}/g) ?? []).sort();
  assert.deepEqual(got, want, `placeholders of "${en}"`);
}
console.log(`i18n: ${seen} strings, all translated`);

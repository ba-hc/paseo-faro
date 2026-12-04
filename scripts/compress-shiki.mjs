// Packs the Shiki grammars Faro uses into one gzipped file for the server bundle.
//
// Why: the fourteen grammars and two themes are ~600 KB of JSON source. esbuild used to carry them
// as modules, so server/faro.bundle.js paid for every character. Gzipped and base64'd into a single
// define (scripts/build.mjs), the same data costs about a fifth of that at run time.
//
//   node scripts/compress-shiki.mjs   writes server/shiki-pack.gz
//
// server/syntax.ts reads the same pack beside its source in tests, or from the define in a bundle.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The exact themes server/syntax.ts highlights with. */
export const SHIKI_THEMES = ["@shikijs/themes/github-dark-default", "@shikijs/themes/github-light-default"];

/** The exact grammars server/syntax.ts tokenizes. */
export const SHIKI_LANGS = [
  "@shikijs/langs/tsx",
  "@shikijs/langs/json",
  "@shikijs/langs/jsonc",
  "@shikijs/langs/css",
  "@shikijs/langs/scss",
  "@shikijs/langs/python",
  "@shikijs/langs/go",
  "@shikijs/langs/rust",
  "@shikijs/langs/shellscript",
  "@shikijs/langs/yaml",
  "@shikijs/langs/toml",
  "@shikijs/langs/sql",
  "@shikijs/langs/markdown",
  "@shikijs/langs/docker",
];

/** The pack as it travels into the bundle: JSON, gzipped, then base64 for an esbuild define. */
export function compressShikiBuffer() {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const themes = SHIKI_THEMES.map((id) => require(id).default);
  const langs = SHIKI_LANGS.map((id) => require(id).default);
  /* eslint-enable @typescript-eslint/no-require-imports */
  const json = Buffer.from(JSON.stringify({ themes, langs }), "utf8");
  const buffer = gzipSync(json, { level: 9 });
  buffer[9] = 3; // gzip OS byte: pin to Unix so the bundle is byte-identical on every host
  return { rawBytes: json.length, gzBytes: buffer.length, base64: buffer.toString("base64"), buffer };
}

/** Writes server/shiki-pack.gz under rootDir; returns the pack and where it went. */
export function compressShikiToFile(rootDir = root) {
  const path = join(rootDir, "server", "shiki-pack.gz");
  const pack = compressShikiBuffer();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, pack.buffer);
  return { ...pack, path };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pack = compressShikiToFile(root);
  const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
  console.log(`server/shiki-pack.gz: ${kb(pack.gzBytes)} (raw ${kb(pack.rawBytes)}, base64 ${kb(pack.base64.length)})`);
  console.log(`saves ${kb(pack.rawBytes - pack.gzBytes)} raw→gzip, ${kb(pack.rawBytes - pack.base64.length)} raw→base64`);
}

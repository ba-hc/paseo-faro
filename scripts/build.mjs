// Builds client/faro.bundle.js and server/faro.bundle.js from client/main.tsx and server/main.ts.
//
// Why: Paseo compiles a plugin from source every time the daemon starts or reloads it, and it checks
// every import of every file through esbuild and TypeScript on the way. With Faro's ~600 files that took
// 27 s on Windows (9 s in 1.11). A prebuilt bundle per side is one file with a handful of imports, so the
// same check takes about a second. It also carries Shiki and uFuzzy, so an install needs no npm at all.
//
//   npm run build           build both bundles
//   npm run build -- --watch  rebuild on every change (then `paseo plugin reload faro`)
//
// tests/bundle.test.mjs fails when a committed bundle doesn't match the source.
import { build, buildSync, context } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compressShikiBuffer } from "./compress-shiki.mjs";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

/** What the host gives a plugin; never bundled. Paseo keeps the same list external. */
const SDK = ["@getpaseo/plugin", "@getpaseo/plugin/*"];

/** The raw loader's one export becomes a stub in the bundle, so no `@shikijs/langs/*` or themes are carried. */
const RAW_STUB = 'export function loadRawGrammars() { throw new Error("raw shiki omitted from bundle"); }';

/** The map merge is only for a daemon run from source; the bundle has the same table gzipped and base64'd. */
const ES_MAPS_STUB = 'export function sourceStrings() { throw new Error("Spanish maps omitted from bundle: the i18n pack define is missing"); }';

let packedShiki;
let packedEs;

/**
 * The Spanish table as the daemon carries it: server/i18n-pack.ts merged, gzipped, then base64.
 * Building that module once here and once in the daemon means the payload and its version hash
 * are byte-for-byte the same whether the server runs from source or from faro.bundle.js.
 */
export function compressEsPack() {
  if (packedEs) return packedEs;
  const result = buildSync({
    absWorkingDir: root,
    stdin: {
      contents: 'import { esPackBuffer } from "./server/i18n-pack"; export default esPackBuffer();',
      resolveDir: root,
      sourcefile: "i18n-pack-entry.ts",
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "node20",
    logLevel: "silent",
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(module, module.exports, require);
  const buffer = module.exports.default;
  if (!Buffer.isBuffer(buffer)) throw new Error("The Spanish interface pack did not build.");
  return (packedEs = { gzBytes: buffer.length, base64: buffer.toString("base64") });
}

/** Shared by build.mjs and bundle-report.mjs: the gzipped grammars as a define, plus the core wasm when present. */
export function bundleDefines(target) {
  if (target !== "server") return undefined;
  const pack = (packedShiki ??= compressShikiBuffer());
  const define = {
    __FARO_SHIKI_GZ_B64__: JSON.stringify(pack.base64),
    __FARO_ES_PACK_B64__: JSON.stringify(compressEsPack().base64),
  };
  const wasm = join(root, "server", "faro-core.wasm");
  if (existsSync(wasm)) define.__FARO_CORE_WASM_B64__ = JSON.stringify(readFileSync(wasm).toString("base64"));
  return define;
}

/** Shared by build.mjs and bundle-report.mjs: swap `./syntax-raw` for the throwing stub in a server bundle. */
export function syntaxRawStub() {
  return {
    name: "faro-syntax-raw-stub",
    setup(b) {
      b.onResolve({ filter: /^\.\/syntax-raw$/ }, () => ({ path: "syntax-raw", namespace: "faro-syntax-raw-stub" }));
      b.onLoad({ filter: /.*/, namespace: "faro-syntax-raw-stub" }, () => ({ contents: RAW_STUB, loader: "js" }));
    },
  };
}

/** Shared by build.mjs and bundle-report.mjs: only the gz pack enters a server bundle, not the maps too. */
export function i18nMapsStub() {
  return {
    name: "faro-i18n-maps-stub",
    setup(b) {
      b.onResolve({ filter: /^\.\.\/client\/i18n\/pack$/ }, () => ({ path: "i18n-maps", namespace: "faro-i18n-maps-stub" }));
      b.onLoad({ filter: /.*/, namespace: "faro-i18n-maps-stub" }, () => ({ contents: ES_MAPS_STUB, loader: "js" }));
    },
  };
}

/** esbuild options for one side, the same as Paseo's own compile except the output format (ESM, so Paseo can bundle it again). */
export function options(target) {
  const client = target === "client";
  return {
    absWorkingDir: root,
    entryPoints: [client ? "client/main.tsx" : "server/main.ts"],
    outfile: `${target}/faro.bundle.js`,
    bundle: true,
    format: "esm",
    jsx: "automatic",
    loader: { ".svg": "text" },
    platform: client ? "neutral" : "node",
    target: client ? "es2020" : "node20",
    // Paseo's client compile reads these fields (the bundle also runs in React Native).
    mainFields: client ? ["module", "main"] : undefined,
    external: client ? [...SDK, "@tanstack/react-query", "react", "react/jsx-runtime", "react-native", "zod"] : [...SDK, "zod"],
    treeShaking: true,
    // Whitespace and syntax only, like Paseo's client minify: renamed identifiers would hide the CommonJS
    // interop getter Paseo rewrites for Hermes, and on the daemon they would make every stack trace unreadable.
    minifyWhitespace: true,
    minifySyntax: true,
    legalComments: "inline",
    charset: "ascii",
    banner: { js: "// Built by scripts/build.mjs from " + (client ? "client/main.tsx" : "server/main.ts") + ". Don't edit: run `npm run build`." },
    logLevel: "warning",
    ...(client ? {} : { define: bundleDefines("server"), plugins: [syntaxRawStub(), i18nMapsStub()] }),
  };
}

/** Both build.mjs's build and bundle-report.mjs go through this, so the report weighs what is shipped. */
export function bundleOptions(target) {
  return options(target);
}

/** Both bundles as text, with what each imports at run time, without writing them (for the test). */
export async function bundles() {
  const out = {};
  for (const target of ["client", "server"]) {
    const result = await build({ ...bundleOptions(target), write: false, metafile: true });
    const imports = Object.values(result.metafile.outputs)[0].imports.filter((i) => i.external).map((i) => i.path);
    out[target] = { text: result.outputFiles[0].text, imports: [...new Set(imports)].sort() };
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const watch = process.argv.includes("--watch");
  for (const target of ["client", "server"]) {
    const started = performance.now();
    if (watch) {
      const base = bundleOptions(target);
      const ctx = await context({
        ...base,
        plugins: [...(base.plugins ?? []), { name: "log", setup: (b) => b.onEnd((r) => console.log(`${target}: ${r.errors.length ? "failed" : "built"} ${new Date().toLocaleTimeString()}`)) }],
      });
      await ctx.watch();
    } else {
      await build(bundleOptions(target));
      console.log(`${target}/faro.bundle.js in ${Math.round(performance.now() - started)} ms`);
    }
  }
}

// Builds client/faro.bundle.js and server/faro.bundle.js from client/main.tsx and server/main.ts.
//
// Why: Paseo compiles a plugin from source every time the daemon starts or reloads it, and it checks
// every import of every file through esbuild and TypeScript on the way. With Faro's ~600 files that took
// 27 s on Windows (9 s in 1.11). A prebuilt bundle per side is one file with a handful of imports, so the
// same check takes about a second. It also carries uFuzzy, so an install needs no npm at all. Since 1.27
// syntax colours are faro-core.wasm's scanner (server/syntax.ts), so no Shiki grammar pack rides along.
//
//   npm run build           build both bundles
//   npm run build -- --watch  rebuild on every change (then `paseo plugin reload faro`)
//
// tests/bundle.test.mjs fails when a committed bundle doesn't match the source.
import { build, context } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** What the host gives a plugin; never bundled. Paseo keeps the same list external. */
const SDK = ["@getpaseo/plugin", "@getpaseo/plugin/*"];

/** Shared by build.mjs and bundle-report.mjs: the core wasm as a define when present. */
export function bundleDefines(target) {
  if (target !== "server") return undefined;
  const define = {};
  const wasm = join(root, "server", "faro-core.wasm");
  if (existsSync(wasm)) define.__FARO_CORE_WASM_B64__ = JSON.stringify(readFileSync(wasm).toString("base64"));
  return define;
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
    ...(client ? {} : { define: bundleDefines("server") }),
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

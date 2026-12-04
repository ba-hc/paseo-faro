// The daemon does not import server/faro.bundle.js as the ES module Node would: it loads it as CommonJS,
// where `import.meta` is an empty object. A module that reads `import.meta.url` while loading then throws
// ("The "path" argument must be of type string ... Received undefined") and Paseo drops the whole plugin.
// Load the committed bundle the same way and require that nothing breaks before a hook runs.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transform } from "esbuild";
import { root } from "../scripts/build.mjs";

const src = readFileSync(join(root, "server", "faro.bundle.js"), "utf8");
const { code } = await transform(src, { format: "cjs", platform: "node", target: "node22", logLevel: "silent" });

// Beside the real node_modules, so the host's packages (@getpaseo/plugin, zod) resolve as they do in the daemon.
const dir = mkdtempSync(join(root, "server", ".host-probe-"));
const file = join(dir, "faro.bundle.cjs");
writeFileSync(file, code);
const home = mkdtempSync(join(tmpdir(), "faro-host-"));
const before = process.env.PASEO_HOME;
process.env.PASEO_HOME = home; // no config: the plugin folder is unknown, as on a fresh daemon
try {
  const mod = createRequire(file)(file);
  assert.ok(mod && typeof mod === "object", "the server bundle loads as CommonJS with an empty import.meta");
  const keys = Object.keys(mod);
  assert.ok(keys.length > 0, `the server bundle exports the plugin (got ${keys.join(", ") || "nothing"})`);
} finally {
  if (before === undefined) delete process.env.PASEO_HOME;
  else process.env.PASEO_HOME = before;
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}
console.log("bundle-host: server bundle loads as CommonJS");

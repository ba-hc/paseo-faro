// The prebuilt bundles Paseo loads (client/faro.bundle.js, server/faro.bundle.js) are what `npm run build`
// makes from the source today, and they import only what the host gives a plugin.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { bundles, root } from "../scripts/build.mjs";

const built = await bundles();
for (const target of ["client", "server"]) {
  const committed = await readFile(join(root, target, "faro.bundle.js"), "utf8");
  // Not a byte compare of a 3 MB string in the failure message: say which side and where it starts to differ.
  if (committed !== built[target].text) {
    let at = 0;
    while (at < committed.length && committed[at] === built[target].text[at]) at++;
    assert.fail(`${target}/faro.bundle.js is out of date (differs at character ${at}): run \`npm run build\` and commit it.`);
  }
}

// Only the host's modules stay outside: anything else would need an npm install wherever Faro runs.
const host = /^(@getpaseo\/plugin(\/.+)?|zod)$/;
const clientHost = /^(react|react\/jsx-runtime|react-native|@tanstack\/react-query)$/;
const node = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);
assert.deepEqual(built.client.imports.filter((m) => !host.test(m) && !clientHost.test(m)), [], "the client bundle imports only the host's modules");
assert.deepEqual(built.server.imports.filter((m) => !host.test(m) && !node.has(m)), [], "the server bundle imports only the host's modules and Node's");
assert.ok(built.client.imports.includes("@getpaseo/plugin/client"));
assert.ok(built.server.imports.includes("@getpaseo/plugin/server") || built.server.imports.includes("@getpaseo/plugin"));

// The entries Paseo compiles are the bundles, with nothing else for it to walk.
assert.match(await readFile(join(root, "index.client.tsx"), "utf8"), /^\/\/[^\n]*\nexport \{ default \} from "\.\/client\/faro\.bundle\.js";\s*$/);
assert.match(await readFile(join(root, "index.server.ts"), "utf8"), /^\/\/[^\n]*\nexport \{ default \} from "\.\/server\/faro\.bundle\.js";\s*$/);
for (const target of ["client", "server"]) {
  const types = await readFile(join(root, target, "faro.bundle.d.ts"), "utf8");
  assert.doesNotMatch(types, /from "\.\/|import\("\.\//, `${target}/faro.bundle.d.ts imports nothing of ours (Paseo would walk the source again)`);
}
console.log("bundle: ok", Object.fromEntries(["client", "server"].map((t) => [t, `${Math.round(built[t].text.length / 1024)} KB`])));

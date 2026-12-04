// Bundle budget: the built server and client stay under a size a plugin can ship and reload.
// Uses the same esbuild options as scripts/build.mjs, in memory, through scripts/bundle-report.mjs.
import assert from "node:assert/strict";
import { reports } from "../scripts/bundle-report.mjs";

const SERVER_BUDGET = 3_000_000;
const CLIENT_BUDGET = 2_500_000;

const built = await reports();

assert.ok(built.server.bytes <= SERVER_BUDGET, `server bundle is ${built.server.bytes} bytes (budget ${SERVER_BUDGET})`);
assert.ok(built.client.bytes <= CLIENT_BUDGET, `client bundle is ${built.client.bytes} bytes (budget ${CLIENT_BUDGET})`);
assert.ok(built.server.inputs.some((input) => input.path === "server/main.ts"), "the server bundle still starts at server/main.ts");
assert.ok(built.server.inputs.some((input) => input.path === "server/plugin/contribute.ts"), "the split contribution is bundled");
assert.ok(built.client.inputs.some((input) => input.path === "client/main.tsx"), "the client bundle still starts at client/main.tsx");

console.log(`bundle budget: ok (server ${(built.server.bytes / 1024).toFixed(0)} KB, client ${(built.client.bytes / 1024).toFixed(0)} KB)`);

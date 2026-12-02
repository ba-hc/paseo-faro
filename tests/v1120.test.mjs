import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { clockOf, compact, diffLabel, homeShort, rowTitle } = await load("/client/logic.ts");
const { modelLabel } = await load("/client/tokens.ts");

// 1. Model names read as people write them, wherever Faro shows one.
assert.equal(modelLabel("claude", "claude-opus-4-5"), "Opus 4.5");
assert.equal(modelLabel("claude", "claude-sonnet-5-5"), "Sonnet 5.5");
assert.equal(modelLabel("codex", "gpt-6-mini"), "GPT-6 Mini");
assert.equal(modelLabel("codex", "gpt-6.1-astra"), "GPT-6.1 Astra");
assert.equal(modelLabel("opencode", "deepseek/deepseek-v4.1-flash"), "DeepSeek V4.1 Flash");
assert.equal(modelLabel("codex", "o3"), "o3");
assert.equal(modelLabel("claude"), "Claude");

// 2. The header's diff pill stays short on a big branch; nothing shows without changes.
assert.equal(compact(206), "206");
assert.equal(compact(4393), "4393");
assert.equal(compact(44_000), "44k");
assert.equal(compact(44_400), "44.4k");
assert.equal(compact(171_800), "172k");
assert.equal(diffLabel({ additions: 206, deletions: 322 }), "+206 −322");
assert.equal(diffLabel({ additions: 0, deletions: 0 }), null);
assert.equal(diffLabel(null), null);

// 3. The status pill's clock: minutes and seconds, hours past the hour.
assert.equal(clockOf(260_000), "4:20");
assert.equal(clockOf(3_860_000), "1:04:20");
assert.equal(clockOf(-5), "0:00");

// 4. The Overview's Worktree row: a path under the home folder starts with ~.
assert.equal(homeShort(["C:", "Users", "ben", "paseo-plugins", "paseo-faro"].join(String.fromCharCode(92))), "~/paseo-plugins/paseo-faro");
assert.equal(homeShort("/home/ben/Work/paseo-faro"), "~/Work/paseo-faro");
assert.equal(homeShort("/Users/ana"), "~");
assert.equal(homeShort("/srv/app"), "/srv/app");

// 5. The breadcrumb names the thread as the sidebar does: a branch-named workspace shows its lead's title.
const ws = { title: null, name: "faro-1.12-prototype", branch: "faro-1.12-prototype", kind: "worktree", directory: "C:/x/paseo-faro", projectDisplayName: "paseo-faro" };
assert.equal(rowTitle(ws, "Actualizar README paseo-faro"), "Actualizar README paseo-faro");
assert.equal(rowTitle({ ...ws, title: "Faro 1.10 redesign" }, "Something else"), "Faro 1.10 redesign");

console.log("v1.12 checks pass");

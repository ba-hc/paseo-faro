import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Guards } = await load("/server/guards.ts");
const { GUARD_DONE_META, readGuardDone } = await load("/shared/contracts.ts");
const { bookmarklet } = await load("/client/bridge.ts");

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

/** One agent whose metadata reads and writes take a moment, like the daemon's. */
function fakePaseo(initial) {
  const meta = { ...initial };
  const ref = () => ({
    async refresh() {
      await tick(5);
      return { agent: { metadata: { ...meta } } };
    },
    async setMetadata(patch) {
      await tick(5);
      Object.assign(meta, patch);
    },
  });
  return { meta, paseo: { agents: { ref } } };
}

// 1. Dismiss marks the card `x:<at>` without running anything, and keeps the marks already there.
{
  const { meta, paseo } = fakePaseo({ [GUARD_DONE_META]: ["2026-11-01T00:00:00.000Z"] });
  const guards = new Guards();
  const r = await guards.act(paseo, { agentId: "a1", action: "dismiss", at: "2026-11-02T00:00:00.000Z" });
  assert.equal(r.ok, true);
  assert.deepEqual(readGuardDone(meta[GUARD_DONE_META]), ["2026-11-01T00:00:00.000Z", "x:2026-11-02T00:00:00.000Z"]);
  const none = await guards.act(paseo, { agentId: "a1", action: "dismiss" });
  assert.equal(none.ok, false);
  console.log("ok: guard dismiss");
}

// 2. Two marks on one agent at once both land: the writes take turns instead of racing.
{
  const { meta, paseo } = fakePaseo({});
  const guards = new Guards();
  await Promise.all([
    guards.act(paseo, { agentId: "a2", action: "dismiss", at: "A" }),
    guards.act(paseo, { agentId: "a2", action: "dismiss", at: "B" }),
    guards.act(paseo, { agentId: "a2", action: "dismiss", at: "C" }),
  ]);
  assert.deepEqual([...readGuardDone(meta[GUARD_DONE_META])].sort(), ["x:A", "x:B", "x:C"]);
  console.log("ok: guard marks take turns");
}

// 3. The bookmarklet is one line of valid script (its newlines are dropped when it is built).
{
  const url = bookmarklet();
  assert.ok(url.startsWith("javascript:"));
  const src = decodeURIComponent(url.slice("javascript:".length));
  assert.ok(!src.includes("\n"));
  assert.doesNotThrow(() => new Function(src));
  console.log("ok: bookmarklet parses");
}

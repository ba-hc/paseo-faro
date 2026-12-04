import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

// 1.24: the fleet's load read is one paginated, non-archived list at a time; the swarm's lane broker
// can be disposed; a lane that ran out its retries marks its gateway for its siblings.

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const F = await import(pathToFileURL(root + "/server/fleet.ts").href);
const L = await import(pathToFileURL(root + "/server/swarm/lanes.ts").href);
const X = await import(pathToFileURL(root + "/server/swarm/exhaust.ts").href);

// 1. readLoad pages through every agent with includeArchived: false, and concurrent reads share one list.
{
  F.invalidateFleet();
  const calls = [];
  const pages = {
    "": { entries: [{ agent: { provider: "claude", status: "running" } }, { agent: { provider: "codex", status: "idle" } }], pageInfo: { hasMore: true, nextCursor: "c2" } },
    c2: { entries: [{ agent: { provider: "claude/opus", status: "running" } }, { agent: { provider: "codex", status: "running" } }], pageInfo: { hasMore: false, nextCursor: null } },
  };
  const paseo = {
    agents: {
      list: async (opts) => {
        calls.push(opts);
        await new Promise((r) => setTimeout(r, 10));
        return pages[opts?.page?.cursor ?? ""];
      },
    },
  };
  const [a, b] = await Promise.all([F.readLoad(paseo), F.readLoad(paseo)]);
  assert.deepEqual(a, { claude: 2, codex: 1 });
  assert.equal(a, b, "both readers got the one in-flight read");
  assert.equal(calls.length, 2, "two pages, one list");
  for (const c of calls) assert.equal(c.filter.includeArchived, false);
  assert.equal(calls[1].page.cursor, "c2");
  F.invalidateFleet();
  console.log("ok: readLoad paginates, skips archived and is single-flight");
}

// 2. LaneBroker.dispose rejects queued waits with an abort error and keeps held permits.
{
  const broker = new L.LaneBroker({ claude: 1 });
  const held = await broker.acquire("claude");
  const queued = broker.acquire("claude");
  broker.dispose();
  await assert.rejects(queued, (e) => e.name === "AbortError");
  assert.equal(held.released, false);
  assert.equal(broker.release(held), true);
  console.log("ok: LaneBroker.dispose cancels queued waits");
}

// 3. A lane out of retries marks its gateway, honouring a retry-after.
{
  const now = Date.now();
  X.markLaneExhausted({ lane: { provider: "opencode", model: "opencode-go/some-model" } }, "rate limited, try again in 120s", now);
  assert.ok(F.exhaustedNow(now + 60_000).includes("opencode-go"));
  assert.ok(!F.exhaustedNow(now + 121_000).includes("opencode-go"));
  console.log("ok: markLaneExhausted marks the gateway until its retry-after");
}

// 4. copyLeases copies each lease, not the JSON of the map.
{
  const all = { a: { id: "a", hiveId: "h", step: 0, agentId: null, dir: null, branch: null, startedAt: "x", heartbeatAt: "y", ttlMs: 1 } };
  const copy = X.copyLeases(all);
  assert.deepEqual(copy, all);
  assert.notEqual(copy.a, all.a);
  console.log("ok: copyLeases is a structural copy");
}

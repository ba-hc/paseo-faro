import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { WAITING_META, pickWaiting, readWaiting, waitingKind } = await import(pathToFileURL(root + "/shared/waiting.ts").href);
const { Waits } = await import(pathToFileURL(root + "/server/waiting.ts").href);

// `writes` drops the start time so cases read plainly; `stamps` keeps it.
function fakePaseo(agents = []) {
  const writes = [];
  const stamps = [];
  const patches = [];
  const plain = (v) => (v ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "at")) : v);
  const paseo = {
    stamps,
    patches,
    agents: {
      ref: (id) => ({
        setMetadata: async (patch) => {
          patches.push({ id, keys: Object.keys(patch) });
          if (!(WAITING_META in patch)) return;
          writes.push({ id, value: plain(patch[WAITING_META]) });
          stamps.push({ id, at: patch[WAITING_META]?.at ?? null });
        },
      }),
      list: async () => ({ entries: agents.map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
    },
  };
  return { paseo, writes };
}

// 1. Paseo's kinds fold into three; a plan wins over a question over a tool.
assert.equal(waitingKind("plan"), "plan");
assert.equal(waitingKind("question"), "question");
assert.equal(waitingKind("tool"), "permission");
assert.equal(waitingKind("mode"), "permission");
assert.equal(waitingKind(undefined), "permission");
assert.equal(pickWaiting([]), null);
assert.deepEqual(pickWaiting([{ kind: "tool", title: "Bash" }, { kind: "plan", title: "  Ship\n the  fix " }]), { kind: "plan", title: "Ship the fix" });
assert.deepEqual(pickWaiting([{ kind: "question" }]), { kind: "question" });
assert.equal(pickWaiting([{ kind: "plan", title: "x".repeat(300) }]).title.length, 120);

// 2. Reading the mark ignores anything malformed.
assert.deepEqual(readWaiting({ [WAITING_META]: { kind: "plan", title: "Ship" } }), { kind: "plan", title: "Ship" });
assert.deepEqual(readWaiting({ [WAITING_META]: { kind: "question", title: "" } }), { kind: "question" });
assert.equal(readWaiting({ [WAITING_META]: { kind: "nope" } }), null);
assert.equal(readWaiting({ [WAITING_META]: "plan" }), null);
assert.equal(readWaiting({}), null);
assert.equal(readWaiting(null), null);

// 3. Hooks: a request marks the agent, resolving the last one clears it, two stay marked.
let { paseo, writes } = fakePaseo();
let waits = new Waits();
await waits.request(paseo, "a", { id: "r1", kind: "tool", title: "Bash" });
await waits.request(paseo, "a", { id: "r2", kind: "plan", title: "Ship" });
assert.deepEqual(writes.map((w) => w.value), [{ kind: "permission", title: "Bash", v: 1 }, { kind: "plan", title: "Ship", v: 1 }]);
await waits.resolve(paseo, "a", "r2");
assert.deepEqual(writes.at(-1), { id: "a", value: { kind: "permission", title: "Bash", v: 1 } });
await waits.resolve(paseo, "a", "r1");
assert.deepEqual(writes.at(-1), { id: "a", value: null });

// 4. A finished turn clears a mark, and leaves agents that never had one alone.
({ paseo, writes } = fakePaseo());
waits = new Waits();
await waits.request(paseo, "b", { id: "r1", kind: "question" });
await waits.settle(paseo, "b", {});
assert.deepEqual(writes.at(-1), { id: "b", value: null });
const before = writes.length;
await waits.settle(paseo, "quiet", {});
assert.equal(writes.length, before);
await waits.settle(paseo, "stale", { [WAITING_META]: { kind: "plan" } });
assert.deepEqual(writes.at(-1), { id: "stale", value: null });

// 5. Reconcile: marks what the daemon has pending, clears stale marks, skips what already agrees.
({ paseo, writes } = fakePaseo([
  { id: "missing", pendingPermissions: [{ id: "p", kind: "plan", title: "Ship" }], metadata: {} },
  { id: "stale", pendingPermissions: [], metadata: { [WAITING_META]: { kind: "plan" } } },
  { id: "agrees", pendingPermissions: [{ id: "q", kind: "question" }], metadata: { [WAITING_META]: { kind: "question" } } },
  { id: "idle", metadata: {} },
  { id: "gone", archivedAt: "2026-11-28T00:00:00Z", pendingPermissions: [{ id: "x", kind: "tool" }], metadata: {} },
]));
waits = new Waits();
assert.deepEqual(await waits.reconcile(paseo), ["missing", "stale"]);
assert.deepEqual(writes, [
  { id: "missing", value: { kind: "plan", title: "Ship", v: 1 } },
  { id: "stale", value: null },
]);
// After reconcile the hooks pick up from the daemon's state.
await waits.resolve(paseo, "agrees", "q");
assert.deepEqual(writes.at(-1), { id: "agrees", value: null });

// 6. Announce rewrites marks that already agree, so a freshly loaded client sees them; never an empty one.
//    The start time survives the rewrite.
const began = "2026-11-28T10:00:00.000Z";
({ paseo, writes } = fakePaseo([
  { id: "agrees", pendingPermissions: [{ id: "q", kind: "question" }], metadata: { [WAITING_META]: { kind: "question", at: began } } },
  { id: "idle", metadata: {} },
]));
waits = new Waits();
assert.deepEqual(await waits.reconcile(paseo), []);
assert.deepEqual(await waits.reconcile(paseo, true), ["agrees"]);
assert.deepEqual(writes, [{ id: "agrees", value: { kind: "question", v: 1 } }]);
assert.deepEqual(paseo.stamps, [{ id: "agrees", at: began }]);
assert.equal(readWaiting({ [WAITING_META]: { kind: "plan", at: began } }).at, began);

// 7. A second request on a waiting agent keeps when the wait began; a new wait gets a new time.
({ paseo, writes } = fakePaseo());
waits = new Waits();
await waits.request(paseo, "c", { id: "r1", kind: "tool" });
await waits.request(paseo, "c", { id: "r2", kind: "plan" });
const [first, second] = paseo.stamps;
assert.ok(first.at && first.at === second.at);
await waits.resolve(paseo, "c", "r1");
await waits.resolve(paseo, "c", "r2");
assert.equal(paseo.stamps.at(-1).at, null);

// 8. Announce also re-sends the recap of a top-level agent idle on a question, and of no one else.
const recap = (question) => ({ "faro.recap": { at: began, agentId: "x", gist: null, next: null, question, choices: null, context: null } });
({ paseo, writes } = fakePaseo([
  { id: "asks", status: "idle", metadata: recap("Shall I push?") },
  { id: "thread", status: "idle", parentAgentId: "asks", metadata: recap("Shall I?") },
  { id: "busy", status: "running", metadata: recap("Shall I push?") },
  { id: "done", status: "idle", metadata: recap(null) },
]));
waits = new Waits();
assert.deepEqual(await waits.reconcile(paseo), []);
assert.deepEqual(await waits.reconcile(paseo, true), ["asks"]);
assert.deepEqual(paseo.patches, [{ id: "asks", keys: ["faro.recap"] }]);

console.log("waiting: ok");

import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { digestOf, isNight, Digests } = await import(pathToFileURL(root + "/server/digest.ts").href);

const recap = (o) => ({ "faro.recap": { at: "t1", agentId: "x", gist: null, next: null, question: null, choices: null, context: null, ...o } });
const agents = [
  { id: "a", title: "Fix login", cwd: "/w/acme-web", status: "idle", requiresAttention: true, attentionReason: "permission", pendingPermissions: [{}], metadata: recap({ question: "Which DB?" }) },
  { id: "b", title: "Deploy", cwd: "/w/app", status: "error", requiresAttention: true, attentionReason: "error", metadata: {} },
  { id: "c", title: "Plan", cwd: "/w/app", status: "idle", requiresAttention: true, attentionReason: "finished", metadata: recap({ next: "run on staging" }) },
  { id: "d", title: "Thread", cwd: "/w/app", status: "idle", requiresAttention: true, attentionReason: "finished", parentAgentId: "c", metadata: {} },
  { id: "e", title: "Seat", cwd: "/w/app", status: "idle", requiresAttention: true, attentionReason: "finished", metadata: { "faro.council.id": "k" } },
  { id: "f", title: "Busy", cwd: "/w/app", status: "running", metadata: {} },
  { id: "g", title: "Old", cwd: "/w/app", status: "idle", requiresAttention: false, metadata: {} },
  { id: "h", title: "Helper", cwd: "/w/app", status: "idle", requiresAttention: true, attentionReason: "finished", background: true, metadata: {} },
];

// Counts, order (needs, failed, finished) and lines.
{
  const d = digestOf(agents);
  assert.equal(d.title, "1 need you · 1 failed · 1 finished · 1 working");
  assert.deepEqual(d.body.split("\n"), ["Fix login · acme-web: Which DB?", "Deploy · app: failed", "Plan · app: Next: run on staging"]);
  assert.equal(d.pending, 3);
}
// Old unread finishes drop out after a day; the newest finish comes first.
{
  const at = Date.parse("2026-11-28T12:00:00Z");
  const d = digestOf(
    [
      { ...agents[2], id: "old", title: "Old", attentionTimestamp: "2026-11-26T12:00:00Z" },
      { ...agents[2], id: "x1", title: "Earlier", attentionTimestamp: "2026-11-28T09:00:00Z" },
      { ...agents[2], id: "x2", title: "Later", attentionTimestamp: "2026-11-28T11:00:00Z" },
    ],
    at,
  );
  assert.equal(d.title, "2 finished");
  assert.match(d.body, /^Later/);
}
// Nothing pending.
{
  const d = digestOf([agents[5], agents[6]]);
  assert.equal(d.title, "All clear");
  assert.equal(d.body, "Nothing waits on you. 1 working.");
  assert.equal(d.pending, 0);
}
// Many: five lines and "+N more".
{
  const many = Array.from({ length: 9 }, (_, i) => ({ ...agents[2], id: `m${i}`, title: `T${i}` }));
  const lines = digestOf(many).body.split("\n");
  assert.equal(lines.length, 6);
  assert.equal(lines[5], "+4 more");
}
// Night in a given zone: 23:30 in Madrid is 22:30 UTC in winter.
assert.equal(isNight(Date.parse("2026-11-28T22:30:00Z"), "Europe/Madrid"), true);
assert.equal(isNight(Date.parse("2026-11-28T10:00:00Z"), "Europe/Madrid"), false);
assert.equal(isNight(Date.parse("2026-11-28T07:30:00Z"), "Europe/Madrid"), false, "08:30 in Madrid");
assert.equal(isNight(Date.parse("2026-11-28T06:30:00Z"), "Europe/Madrid"), true, "07:30 in Madrid");
assert.equal(typeof isNight(Date.now(), "Not/AZone"), "boolean", "a bad zone falls back");

// Scheduling.
const HOUR = 3_600_000;
let now = Date.parse("2026-11-28T10:00:00Z"); // 11:00 in Madrid
const sent = [];
let list = agents;
const paseo = { agents: { list: async () => ({ entries: list.map((agent) => ({ agent })), pageInfo: { hasMore: false } }) } };
const values = { digestHours: 3, digestQuiet: true, timeZone: "Europe/Madrid" };
const digests = new Digests(async (note) => void sent.push(note), () => now);
assert.equal((await digests.tick(paseo, values)).message, "Too soon.", "waits a period after a reload");
now += 3 * HOUR;
const first = await digests.tick(paseo, values);
assert.equal(first.sent, true);
assert.equal(sent[0].open.screenId, "mission");
assert.match(sent[0].key, /^digest:/);
now += 3 * HOUR;
assert.equal((await digests.tick(paseo, values)).message, "Nothing new.", "same news is not sent twice");
list = agents.filter((a) => a.id !== "a");
assert.equal((await digests.tick(paseo, values)).sent, true, "a change is news");
now = Date.parse("2026-11-28T23:00:00Z"); // midnight in Madrid
list = agents;
assert.equal((await digests.tick(paseo, values)).message, "Night.");
assert.equal((await digests.tick(paseo, { ...values, digestQuiet: false })).sent, true);
assert.equal((await digests.tick(paseo, { ...values, digestHours: 0 })).message, "Off.");
// Forced: always sends, even with nothing pending.
list = [agents[6]];
const forced = await digests.tick(paseo, { ...values, digestHours: 0 }, true);
assert.equal(forced.sent, true);
assert.equal(sent.at(-1).title, "All clear");
// Nothing pending and not forced: quiet.
now += 12 * HOUR;
assert.equal((await digests.tick(paseo, { ...values, digestQuiet: false })).message, "Nothing pending.");
console.log("digest: all passed");

import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { Restarts, progressPrompt, successorPrompt, progressFile, continuedTitle, PROGRESS_FILE } = await import(pathToFileURL(root + "/server/restart.ts").href);

function fake(snaps) {
  const meta = {};
  const log = { created: [], sends: [], appended: [], notes: [], meta: [] };
  let n = 0;
  const create = async (opts) => {
    const id = `new${++n}`;
    log.created.push(opts);
    return { id };
  };
  const paseo = {
    workspaces: { ref: (ws) => ({ agents: { create: async (o) => create({ ws, ...o }) } }) },
    agents: {
      create: async (o) => create({ ws: null, ...o }),
      ref: (id) => ({
        refresh: async () => {},
        current: () => (snaps[id] ? { ...snaps[id], metadata: meta[id] ?? {} } : null),
        setMetadata: async (patch) => {
          log.meta.push({ id, patch });
          Object.assign((meta[id] ??= {}), patch);
        },
        send: async (text) => log.sends.push({ id, text }),
        timeline: {
          append: async (item) => log.appended.push({ id, item }),
          refetch: async () => ({
            entries: [{ item: { type: "user_message", text: "haz X" } }, { item: { type: "assistant_message", text: "Hice A; falta B." } }],
          }),
        },
      }),
    },
  };
  const restarts = new Restarts(async (note) => void log.notes.push(note));
  return { paseo, restarts, meta, log };
}

const cwd = await mkdtemp(join(tmpdir(), "faro-restart-"));
const snap = {
  id: "a1",
  status: "idle",
  provider: "claude",
  model: "opus-5.5",
  thinkingOptionId: "high",
  currentModeId: "bypassPermissions",
  labels: { "faro/role": "captain" },
  title: "Arreglar login",
};
const hookAgent = (over = {}) => ({
  id: "a1",
  workspaceId: "ws1",
  parentAgentId: "p0",
  provider: "claude",
  cwd,
  title: "Arreglar login",
  metadata: { "faro.route.lane": "Opus", "faro.delegatedBy": "p0", other: "x" },
  ...over,
});

// 1. A running agent is refused; nothing is sent.
{
  const { paseo, restarts, log } = fake({ a1: { ...snap, status: "running" } });
  await assert.rejects(restarts.request(paseo, "a1"), /working/);
  assert.equal(log.sends.length, 0);
  await assert.rejects(restarts.request(paseo, "nope"), /not found/);
}
// 2. Full flow with the progress file written: marker set, prompt sent, successor on the same config.
{
  const { paseo, restarts, log, meta } = fake({ a1: snap });
  const r = await restarts.request(paseo, "a1");
  const file = progressFile("a1");
  assert.equal(file, ".faro/progress-a1.md", "each agent gets its own file");
  assert.match(r.message, /progress-a1\.md/);
  assert.equal(log.sends[0].text, progressPrompt(file));
  assert.ok(typeof meta.a1["faro.restart"].at === "string");
  assert.equal(meta.a1["faro.restart"].file, file);
  assert.equal((await restarts.request(paseo, "a1")).message, "Already writing its progress.");
  assert.equal(log.sends.length, 1, "no second prompt");
  await mkdir(join(cwd, ".faro"), { recursive: true });
  await writeFile(join(cwd, file), "## Objetivo\nX");
  const child = await restarts.onTurn(paseo, hookAgent({ metadata: { ...hookAgent().metadata, "faro.restart": meta.a1["faro.restart"] } }), true);
  assert.equal(child, "new1");
  const c = log.created[0];
  assert.equal(c.ws, "ws1");
  assert.deepEqual(c.config, { provider: "claude/opus-5.5", thinkingOptionId: "high", modeId: "bypassPermissions" });
  assert.equal(c.title, "Arreglar login · continued");
  assert.equal(c.parent, "p0");
  assert.deepEqual(c.labels, { "faro/role": "captain" });
  assert.deepEqual(c.metadata, { "faro.route.lane": "Opus", "faro.delegatedBy": "p0", "faro.restart.from": "a1", "faro.restart.file": file });
  assert.match(c.prompt, /Read `\.faro\/progress-a1\.md`/);
  assert.doesNotMatch(c.prompt, /last message/);
  assert.equal(meta.a1["faro.restart"], null, "marker cleared");
  assert.equal(log.appended[0].id, "a1");
  assert.equal(log.appended[0].item.data.childId, "new1");
  assert.equal(log.notes[0].agentId, "new1");
  // A later turn does nothing.
  assert.equal(await restarts.onTurn(paseo, hookAgent(), true), null);
  assert.equal(log.created.length, 1);
}
// 3. No file written: successor gets the last answer inline. Titles count up.
{
  const fresh = await mkdtemp(join(tmpdir(), "faro-restart-"));
  const { paseo, restarts, log } = fake({ a1: { ...snap, labels: {} } });
  await restarts.request(paseo, "a1");
  await restarts.onTurn(paseo, hookAgent({ cwd: fresh, title: "Arreglar login · continued" }), true);
  const c = log.created[0];
  assert.equal(c.title, "Arreglar login · continued 2");
  assert.equal(c.labels, undefined);
  assert.match(c.prompt, /left no progress file/);
  assert.match(c.prompt, /Hice A; falta B\./);
  assert.match(log.notes[0].body, /No \.faro/);
  const { paseo: p2, restarts: r2, log: l2 } = fake({ a1: snap });
  await r2.request(p2, "a1");
  await r2.onTurn(p2, hookAgent({ cwd: fresh, title: "Arreglar login · continued 2" }), true);
  assert.equal(l2.created[0].title, "Arreglar login · continued 3");
}
// 4. Canceled or failed progress turn: marker cleared, no successor.
{
  const { paseo, restarts, log, meta } = fake({ a1: snap });
  await restarts.request(paseo, "a1");
  assert.equal(await restarts.onTurn(paseo, hookAgent(), false), null);
  assert.equal(log.created.length, 0);
  assert.equal(meta.a1["faro.restart"], null);
}
// 5. After a daemon restart the marker on metadata alone still triggers it.
{
  const { paseo, restarts, log } = fake({ a1: snap });
  const at = new Date(Date.now() - 1000).toISOString();
  const child = await restarts.onTurn(paseo, hookAgent({ metadata: { "faro.restart": { at } } }), true);
  assert.equal(child, "new1");
  assert.equal(log.created.length, 1);
}
// 6. No workspace: created with cwd at the top level.
{
  const { paseo, restarts, log } = fake({ a1: snap });
  await restarts.request(paseo, "a1");
  await restarts.onTurn(paseo, hookAgent({ workspaceId: null, parentAgentId: null }), true);
  assert.equal(log.created[0].ws, null);
  assert.equal(log.created[0].cwd, cwd);
  assert.equal(log.created[0].parent, undefined);
}
// 6b. A provider already in "provider/model" form is kept as is.
{
  const { paseo, restarts, log } = fake({ a1: snap });
  await restarts.request(paseo, "a1");
  await restarts.onTurn(paseo, hookAgent({ provider: "claude/claude-haiku-5-5" }), true);
  assert.equal(log.created[0].config.provider, "claude/claude-haiku-5-5");
}
// 6c. Creation fails: the user is told, with the agent to open, and the error still surfaces.
{
  const { paseo, restarts, log } = fake({ a1: snap });
  paseo.workspaces.ref = () => ({ agents: { create: async () => { throw new Error("Expected config.provider in \"provider/model\" format"); } } });
  await restarts.request(paseo, "a1");
  await assert.rejects(restarts.onTurn(paseo, hookAgent(), true), /provider\/model/);
  assert.equal(log.notes.length, 1);
  assert.match(log.notes[0].title, /Couldn't continue/);
  assert.equal(log.notes[0].agentId, "a1");
}
// 7. Turns of agents never asked: untouched, no metadata writes.
{
  const { paseo, restarts, log } = fake({ a1: snap });
  assert.equal(await restarts.onTurn(paseo, hookAgent(), true), null);
  assert.equal(log.meta.length, 0);
}
assert.match(successorPrompt("/x", "A", null), /You continue the work of "A" in \/x/);
// 8. A send that fails leaves no marker behind to hijack the next turn.
{
  const { paseo, restarts, meta } = fake({ a1: snap });
  const ref = paseo.agents.ref;
  paseo.agents.ref = (id) => ({ ...ref(id), send: async () => { throw new Error("closed"); } });
  await assert.rejects(restarts.request(paseo, "a1"), /closed/);
  assert.equal(meta.a1["faro.restart"], null);
}
// 9. A successor keeps its chain's file; another chat in the repo gets its own.
assert.equal(progressFile("b2", { "faro.restart.file": ".faro/progress-a1.md" }), ".faro/progress-a1.md");
assert.equal(progressFile("b2", { "faro.restart.file": "../../etc/passwd" }), ".faro/progress-b2.md");
assert.equal(progressFile("zz9-long-agent-id"), ".faro/progress-zz9-long.md");
// 10. Long titles are cut before the suffix, so the count keeps going.
const long = "A".repeat(90);
const t1 = continuedTitle(long);
assert.ok(t1.length <= 70 && t1.endsWith(" · continued"), t1);
const t2 = continuedTitle(t1);
assert.ok(t2.length <= 70 && t2.endsWith(" · continued 2"), t2);
assert.ok(continuedTitle(t2).endsWith(" · continued 3"));
// 11. The successor hears the base commit and the files touched during the progress turn.
assert.match(successorPrompt("/x", "A", null, ".faro/progress-a1.md", { head: "abc123", dirty: ["a.ts"], touched: ["b.ts"] }), /Base commit when the restart began: abc123[\s\S]*Uncommitted then: a\.ts[\s\S]*check these first\): b\.ts/);
console.log("restart: all passed");

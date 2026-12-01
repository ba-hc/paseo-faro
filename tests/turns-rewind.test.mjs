import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const T = await load("/shared/turns.ts");
const G = await load("/server/guard.ts");
const { Rewinds, branchNote } = await load("/server/rewind.ts");

// ── Pure: the ring ──
const e = (id, n, extra = {}) => ({ id, n, at: `2026-12-01T10:0${n}:00.000Z`, p: `ask ${n}`, head: "a".repeat(40), stash: null, branch: "main", cwd: "/r", files: n, ...extra });
let ring = [];
for (let i = 1; i <= 12; i++) ring = T.pushRing(ring, e(`t${i}`, i)).ring;
assert.equal(ring.length, T.RING_SIZE);
assert.equal(ring[0].id, "t3", "the oldest fall off");
assert.deepEqual(T.pushRing(ring, e("t3", 3)).dropped.map((d) => d.id), [], "the same turn twice replaces itself");
assert.equal(T.pushRing([e("t1", 1)], e("t1", 1)).ring.length, 1);
const dropped = T.pushRing(ring, e("t13", 13));
assert.deepEqual(dropped.dropped.map((d) => d.id), ["t3"], "what fell off is returned, to let go of its pin");
assert.equal(T.nextTurnNumber(ring), 13);
assert.equal(T.nextTurnNumber([]), 1);
// Metadata from an older Faro or from a bad write is never trusted.
assert.deepEqual(T.readRing({ "faro.rewind": "x" }), []);
assert.deepEqual(T.readRing({}), []);
assert.equal(T.readRing({ "faro.rewind": [{ ...e("a", 1), head: "; rm -rf /" }] }).length, 0, "only hashes");
assert.equal(T.readRing({ "faro.rewind": [{ ...e("a", 1), branch: undefined }] }).length, 0, "a checkpoint that can't name its branch can't be restored");
assert.equal(T.readRing({ "faro.rewind": [{ ...e("a", 1), branch: "../x" }] }).length, 0);
assert.equal(T.readRing({ "faro.rewind": [{ ...e("a", 1), branch: null }] })[0].branch, null, "a detached HEAD is a branch of null");
const marked = T.markRestored(ring, "t8", "R");
assert.deepEqual(marked.filter((x) => x.r).map((x) => x.id), ["t8", "t9", "t10", "t11", "t12"], "the restored turn and every later one");
assert.deepEqual(T.clearRestored(marked, "R").filter((x) => x.r), []);
assert.equal(T.clearRestored(marked, "other").filter((x) => x.r).length, 5, "only that restore is undone");

// The checkpoint a read finds belongs to the turn only if no newer turn replaced it.
const t0 = Date.parse("2026-12-01T10:00:00.000Z");
assert.equal(T.checkpointBelongs("2026-12-01T10:00:01.000Z", t0, t0 + 60_000), true);
assert.equal(T.checkpointBelongs("2026-12-01T10:05:00.000Z", t0, t0 + 60_000), false, "taken for a later turn");
assert.equal(T.checkpointBelongs("2026-12-01T09:00:00.000Z", t0, t0 + 60_000), false, "left by an earlier one");
assert.equal(T.checkpointBelongs("nope", t0, t0 + 1), false);
assert.equal(T.branchName("feature/login", 3), "feature/login-b3");
assert.equal(T.branchName(null, 2), "work-b2");
assert.match(branchNote("Fix login", 3, "Fix the login", ["- Turn 1: a", "- Turn 2: b"]), /Branched from "Fix login" at turn 3[\s\S]*Turn 2: b/);

// ── A real repo and a fake daemon ──
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
if (hasGit) {
  const repo = await mkdtemp(join(tmpdir(), "faro-ring-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, encoding: "utf8" });
  const read = async (f) => (await readFile(join(repo, f), "utf8")).replace(/\r\n/g, "\n");
  g("init", "-q", "-b", "main");
  await writeFile(join(repo, "a.txt"), "zero\n");
  g("add", ".");
  g("commit", "-qm", "init");

  const state = { agents: new Map(), appended: [], others: [] };
  state.agents.set("A", { id: "A", cwd: repo, title: "Build it", status: "idle", provider: "claude", model: "m", metadata: {} });
  const turnsOf = [];
  const handle = (id) => ({
    id,
    async refresh() {
      const a = state.agents.get(id);
      return a ? { agent: { ...a, metadata: JSON.parse(JSON.stringify(a.metadata)) } } : null;
    },
    async setMetadata(patch) {
      const a = state.agents.get(id);
      for (const [k, v] of Object.entries(patch)) (v === null ? delete a.metadata[k] : (a.metadata[k] = JSON.parse(JSON.stringify(v))));
    },
    timeline: {
      append: async (item) => state.appended.push({ id, item }),
      refetch: async () => ({ entries: turnsOf }),
    },
  });
  const paseo = {
    agents: {
      ref: handle,
      list: async () => ({ entries: [...state.agents.values(), ...state.others].map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
    },
  };
  const rewinds = new Rewinds();
  const agent = () => ({ id: "A", cwd: repo, title: "Build it", background: false, parentAgentId: null, metadata: state.agents.get("A").metadata });

  // One turn, as the daemon runs it: the checkpoint at its start (Guards.before), the edit, then capture.
  async function turn(id, ask, edit) {
    const cp = await G.takeCheckpoint(repo, new Date().toISOString());
    state.agents.get("A").metadata["faro.checkpoint"] = cp;
    const started = Date.now() - 50;
    await edit();
    turnsOf.push({ turnId: id, item: { type: "user_message", text: ask } }, { turnId: id, item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: join(repo, "a.txt") } } });
    return rewinds.capture(paseo, agent(), id, started, { guardTurns: true }, Date.now(), turnsOf.filter((x) => x.turnId === id));
  }

  const entries = [];
  entries.push(await turn("t1", "Make it one\nplease", async () => writeFile(join(repo, "a.txt"), "one\n")));
  g("commit", "-qam", "turn one");
  entries.push(await turn("t2", "Now two", async () => writeFile(join(repo, "a.txt"), "two\n")));
  entries.push(await turn("t3", "Then three", async () => writeFile(join(repo, "a.txt"), "three\n")));

  const ringNow = T.readRing(state.agents.get("A").metadata);
  assert.deepEqual(ringNow.map((x) => [x.id, x.n]), [["t1", 1], ["t2", 2], ["t3", 3]]);
  assert.equal(ringNow[0].p, "Make it one please", "the prompt on one line");
  assert.equal(ringNow[2].stash !== null, true, "a dirty tree before the turn has a stash commit");
  assert.equal(ringNow[1].stash, null, "a clean one has none");
  assert.equal(ringNow[0].files, 1);
  const pinned = g("for-each-ref", "--format=%(refname)", "refs/faro/").trim().split("\n").filter(Boolean);
  assert.ok(pinned.some((r) => r.endsWith("/head")), "the commits are pinned so git's gc keeps them");
  assert.equal(g("stash", "list").trim(), "", "and nothing shows on the stash list");

  // A turn whose checkpoint was replaced by a newer turn is not filed under the old one.
  state.agents.get("A").metadata["faro.checkpoint"] = { ...state.agents.get("A").metadata["faro.checkpoint"], at: new Date(Date.now() + 60_000).toISOString() };
  assert.equal(await rewinds.capture(paseo, agent(), "t4", Date.now() - 10, { guardTurns: true }), null);
  assert.equal(await rewinds.capture(paseo, agent(), "t5", null, { guardTurns: false }), null, "guardTurns off keeps nothing");
  assert.equal(await rewinds.capture(paseo, { ...agent(), parentAgentId: "P" }, "t6", null, null), null, "a thread keeps no checkpoints");
  assert.equal(T.readRing(state.agents.get("A").metadata).length, 3);

  // The list: commits a restore would move over, and where the turn was.
  const listed = await rewinds.list(paseo, "A");
  assert.deepEqual(listed.turns.map((x) => x.n), [1, 2, 3]);
  assert.equal(listed.turns[0].commits, 1, "turn 1 began before the commit");
  assert.equal(listed.turns[2].commits, 0);
  assert.equal(listed.busy, false);
  assert.deepEqual(listed.shared, []);

  // Restore turn 2: the file is "one" again (tracked, before turn 2), the prompt comes back.
  const r2 = await rewinds.restore(paseo, "A", "t2", "restore");
  assert.equal(r2.ok, true, r2.message);
  assert.equal(await read("a.txt"), "one\n", "back to before turn 2");
  assert.equal(r2.prompt, "Now two");
  assert.equal(r2.undo, true);
  assert.match(g("stash", "list"), /Faro: before rewind/, "what was there is also kept in git");
  const mark = state.appended.at(-1);
  assert.equal(mark.item.kind, "faro-restored");
  assert.deepEqual([mark.item.data.turn, mark.item.data.files], [2, 1]);
  assert.deepEqual(T.readRing(state.agents.get("A").metadata).filter((x) => x.r).map((x) => x.id), ["t2", "t3"], "later turns are no longer on disk");

  // Undo within the window: the tree as it was before the restore.
  const u = await rewinds.restore(paseo, "A", "t2", "undo");
  assert.equal(u.ok, true, u.message);
  assert.equal(await read("a.txt"), "three\n");
  assert.equal(u.undo, false);
  assert.deepEqual(T.readRing(state.agents.get("A").metadata).filter((x) => x.r), [], "the marks clear");
  assert.equal(state.appended.at(-1).item.data.undone, true);
  assert.equal((await rewinds.restore(paseo, "A", "t2", "undo")).ok, false, "nothing left to undo");

  // Guards: a working agent, another agent in the folder, a turn that fell off, another branch.
  state.agents.get("A").status = "running";
  assert.match((await rewinds.restore(paseo, "A", "t1", "restore")).message, /working/);
  state.agents.get("A").status = "idle";
  state.others.push({ id: "B", cwd: repo, title: "Other agent", status: "running", metadata: {} });
  const blocked = await rewinds.restore(paseo, "A", "t1", "restore");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.needsForce, true);
  assert.match(blocked.message, /"Other agent" is working in this folder/);
  assert.equal(await read("a.txt"), "three\n", "nothing moved");
  assert.equal((await rewinds.list(paseo, "A")).shared[0], "Other agent");
  state.others.length = 0;
  assert.equal((await rewinds.restore(paseo, "A", "gone", "restore")).ok, false);
  g("checkout", "-qb", "other");
  const off = await rewinds.restore(paseo, "A", "t1", "restore");
  assert.equal(off.ok, false);
  assert.match(off.message, /began on branch main/, "rewind refuses to move another branch");
  assert.equal((await rewinds.list(paseo, "A")).turns[0].elsewhere, true);
  g("checkout", "-q", "main");

  // A restore that has to force: another agent, and the user said so.
  state.others.push({ id: "B", cwd: repo, title: "Other agent", status: "running", metadata: {} });
  const forced = await rewinds.restore(paseo, "A", "t1", "restore", true);
  assert.equal(forced.ok, true, forced.message);
  assert.equal(await read("a.txt"), "zero\n", "before turn 1");
  assert.match(forced.message, /HEAD moved back/, "the commit made since is named");

  // Branch from here needs a Paseo project; without one it says so and makes nothing.
  const made = [];
  paseo.workspaces = { list: async () => ({ entries: [], pageInfo: { hasMore: false } }), create: async (o) => made.push(o), archive: async () => undefined };
  let b = await rewinds.branch(paseo, "A", "t2");
  assert.equal(b.ok, false);
  assert.match(b.message, /isn't a Paseo project yet/);
  assert.equal(made.length, 0);

  // With one: a worktree on its own branch, at the tree before that turn; a note, not the conversation; no turn started.
  const wt = join(await mkdtemp(join(tmpdir(), "faro-wt-")), "branch-b2");
  let created = null;
  const archived = [];
  paseo.workspaces = {
    list: async () => ({ entries: [{ id: "WS", projectId: "P", directory: repo }], pageInfo: { hasMore: false } }),
    create: async (o) => {
      made.push(o);
      g("worktree", "add", "-q", "-b", "branch-off-x", wt);
      return {
        id: "WS2",
        directory: wt,
        agents: {
          create: async (opts) => {
            created = opts;
            state.agents.set("N", { id: "N", cwd: wt, title: opts.title, status: "idle", metadata: opts.metadata });
            return { id: "N" };
          },
        },
      };
    },
    archive: async (id) => archived.push(id),
  };
  b = await rewinds.branch(paseo, "A", "t2");
  assert.equal(b.ok, true, b.message);
  assert.equal(b.agentId, "N");
  assert.deepEqual(made.at(-1).source, { kind: "worktree", cwd: repo, projectId: "P", action: "branch-off" });
  assert.equal((await readFile(join(wt, "a.txt"), "utf8")).replace(/\r\n/g, "\n"), "one\n", "the tree as it was before turn 2");
  const note = await readFile(join(wt, ".faro", "branch.md"), "utf8");
  assert.match(note, /Branched from "Build it" at turn 2/);
  assert.match(note, /Turn 1: Make it one please/, "what was asked before the branch");
  assert.doesNotMatch(note, /Now two/, "not the turn it branched before");
  assert.equal(created.prompt, undefined, "nothing runs: you write its first message");
  assert.equal(created.config.provider, "claude/m", "the same model");
  assert.equal(created.title, "Build it · b2");
  assert.deepEqual(created.metadata["faro.branch"], { fromId: "A", title: "Build it", turn: 2 });
  assert.deepEqual(T.readBranch(created.metadata), { fromId: "A", title: "Build it", turn: 2 });
  const cards = state.appended.filter((x) => x.item.kind === "faro-branch");
  assert.deepEqual(cards.map((x) => [x.id, x.item.data.dir, x.item.data.turn]), [["N", "from", 2], ["A", "to", 2]], "a banner on each thread");
  assert.equal(cards[0].item.data.otherId, "A");
  assert.equal(cards[1].item.data.otherId, "N");
  assert.equal(archived.length, 0);
  // A failure after the worktree exists removes it again, so a retry doesn't pile them up.
  paseo.workspaces.create = async () => ({ id: "WS3", directory: wt, agents: { create: async () => Promise.reject(new Error("no quota")) } });
  b = await rewinds.branch(paseo, "A", "t3");
  assert.equal(b.ok, false);
  assert.match(b.message, /no quota/);
  assert.deepEqual(archived, ["WS3"]);

  // What you asked is read once, when the turn begins (one small entry), and how many files it changed comes from git:
  // the end of the turn never reads the whole turn when the start found the message.
  let reads = 0;
  const readOnce = paseo.agents.ref;
  paseo.agents.ref = (id) => {
    const h = readOnce(id);
    return { ...h, timeline: { ...h.timeline, refetch: async (o) => (reads++, h.timeline.refetch(o)) } };
  };
  turnsOf.push({ turnId: "t7", item: { type: "user_message", text: "Seventh ask,\nwith a second line" } });
  await rewinds.began(paseo, agent(), "t7");
  assert.equal(reads, 1, "one read at the start");
  const cp7 = await G.takeCheckpoint(repo, new Date().toISOString());
  state.agents.get("A").metadata["faro.checkpoint"] = cp7;
  await writeFile(join(repo, "a.txt"), "seven\n");
  await writeFile(join(repo, "b.txt"), "created by the turn\n");
  const e7 = await rewinds.capture(paseo, agent(), "t7", Date.now() - 50, { guardTurns: true }, Date.now());
  assert.equal(reads, 1, "none at the end");
  assert.equal(e7.p, "Seventh ask, with a second line");
  assert.equal(e7.files, 1, "tracked files that differ from the tree before the turn; a new file isn't in a checkpoint");
  // No message found at the start: the end of the turn reads the turn instead.
  turnsOf.length = 0;
  turnsOf.push({ turnId: "t8", item: { type: "tool_call" } });
  await rewinds.began(paseo, agent(), "t8");
  turnsOf.push({ turnId: "t8", item: { type: "user_message", text: "Eighth" } });
  state.agents.get("A").metadata["faro.checkpoint"] = await G.takeCheckpoint(repo, new Date().toISOString());
  const e8 = await rewinds.capture(paseo, agent(), "t8", Date.now() - 50, { guardTurns: true }, Date.now());
  assert.equal(e8.p, "Eighth");

  await rm(repo, { recursive: true, force: true });
}

console.log("ok: turns rewind");

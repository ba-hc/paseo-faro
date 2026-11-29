import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { moveItem, queueValue, kickedValue, queueKick, readQueue } = await load("/shared/queue.ts");
const { queueAct, onQueueTurn, markTurnEnding } = await load("/server/queue.ts");
const { QUEUE_META } = await load("/shared/contracts.ts");
const { isLimit, structureDictation } = await load("/client/bridge.ts");
const { Schedules, SCHEDULE_RETRY_MS, localClock } = await load("/server/schedules.ts");
const { stageTask, isCommitSecret } = await load("/server/autorun.ts");
const { answers, pruneShots } = await load("/server/visual.ts");

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}

// 1. Queue values: reorder, and the composer's kick tag never survives a daemon write.
{
  assert.deepEqual(moveItem(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveItem(["a", "b"], 5, 0), ["a", "b"]);
  const q = { items: ["x"], paused: null };
  assert.deepEqual(kickedValue(q, "k1"), { items: ["x"], paused: null, kick: "k1" });
  assert.equal(queueKick({ [QUEUE_META]: kickedValue(q, "k1") }), "k1");
  assert.deepEqual(queueValue({ ...q, kick: "k1" }), { items: ["x"], paused: null });
  assert.equal(queueValue({ items: [], paused: null }), null);
  assert.deepEqual(readQueue({ [QUEUE_META]: kickedValue(q, "k1") }), q);
  console.log("ok: queue values");
}

// 2. Kick: an idle agent gets the first message now; a working one keeps the queue for its turn.
{
  let n = 0;
  const fake = (status, value) => {
    const sent = [];
    const agent = { id: `a${++n}`, status, metadata: { [QUEUE_META]: value } };
    const paseo = {
      agents: {
        ref: () => ({
          refresh: async () => ({ agent }),
          current: () => agent,
          send: async (text) => {
            sent.push(text);
            agent.status = "running";
          },
          setMetadata: async (patch) => {
            agent.metadata = { ...agent.metadata, ...patch };
          },
        }),
        list: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false } }),
      },
    };
    return { paseo, sent, agent };
  };

  const idle = fake("idle", kickedValue({ items: ["first", "second"], paused: null }, "k1"));
  const after = await queueAct(idle.paseo, { action: "kick", kick: "k1" });
  assert.deepEqual(idle.sent, ["first"]);
  assert.deepEqual(after, { items: ["second"], paused: null });
  assert.equal(queueKick(idle.agent.metadata), null, "the tag is cleared");

  const busy = fake("running", kickedValue({ items: ["first"], paused: null }, "k2"));
  const kept = await queueAct(busy.paseo, { action: "kick", kick: "k2" });
  assert.deepEqual(busy.sent, []);
  assert.deepEqual(kept.items, ["first"]);

  const paused = fake("idle", kickedValue({ items: ["first"], paused: "It asked you something." }, "k3"));
  await queueAct(paused.paseo, { action: "kick", kick: "k3" });
  assert.deepEqual(paused.sent, [], "a paused queue waits for Resume");

  const lost = fake("idle", kickedValue({ items: ["x"], paused: null }, "k4"));
  await assert.rejects(queueAct(lost.paseo, { action: "kick", kick: "other" }), /wasn't found/);

  // A message left behind while the agent sat idle goes before the new one.
  const stranded = fake("idle", { items: ["old"], paused: null });
  const added = await queueAct(stranded.paseo, { agentId: stranded.agent.id, action: "add", text: "new" });
  assert.deepEqual(stranded.sent, ["old"]);
  assert.deepEqual(added.items, ["new"]);

  const moved = fake("running", { items: ["a", "b", "c"], paused: null });
  assert.deepEqual((await queueAct(moved.paseo, { agentId: moved.agent.id, action: "move", index: 2, to: 0 })).items, ["c", "a", "b"]);

  // A turn just ended and its hook is still reading the turn: the RPC only writes, the hook
  // sends from fresh metadata (the stale snapshot it was handed is ignored), exactly once.
  const race = fake("idle", { items: ["A"], paused: null });
  const stale = { id: race.agent.id, metadata: { ...race.agent.metadata } };
  markTurnEnding(race.agent.id);
  race.agent.metadata = { [QUEUE_META]: kickedValue({ items: ["A", "B"], paused: null }, "k5") };
  await queueAct(race.paseo, { action: "kick", kick: "k5" });
  assert.deepEqual(race.sent, [], "the hook is on its way: no send from the RPC");
  await onQueueTurn(race.paseo, stale, "completed", false);
  assert.deepEqual(race.sent, ["A"]);
  assert.deepEqual(readQueue(race.agent.metadata).items, ["B"], "B survives the hook's write");

  // The hook of a turn that ended before the RPC sent finds the agent busy and sends nothing.
  const late = fake("idle", kickedValue({ items: ["A", "B"], paused: null }, "k6"));
  await queueAct(late.paseo, { action: "kick", kick: "k6" });
  await onQueueTurn(late.paseo, { id: late.agent.id, metadata: {} }, "completed", false);
  assert.deepEqual(late.sent, ["A"]);
  assert.deepEqual(readQueue(late.agent.metadata).items, ["B"]);
  console.log("ok: queue kick");
}

// 3. Dictation: a sentence that describes the bug stays in the goal; rules go under Limits.
{
  for (const s of ["No spinner shows", "No files changed after saving", "No errors in the console", "Nothing happens on click", "Notice the gap"]) assert.equal(isLimit(s), false, s);
  for (const s of ["Don't touch the API", "Do not add deps", "Never use any", "Avoid new files", "Without breaking the tests", "No new dependencies", "No changes to the schema", "No toques el API", "No cambies los tests", "Nunca uses any", "Sin romper nada", "No añadas dependencias"]) assert.equal(isLimit(s), true, s);
  const shaped = structureDictation("the save button is broken. no spinner shows. don't touch the API");
  assert.ok(shaped.startsWith("## Goal\nThe save button is broken. No spinner shows."), shaped);
  assert.ok(shaped.includes("## Limits\n- Don't touch the API"));
  console.log("ok: dictation limits");
}

// 4. Schedules: the day is marked only once the agent started; a failed start retries in 10 minutes.
{
  const now = Date.parse("2026-11-30T09:00:30Z");
  const clock = localClock(now, "UTC");
  const values = { timeZone: "UTC", schedules: [{ id: "s1", name: "Nightly", cwd: "/repo", prompt: "Tidy up", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00", kind: "quick", enabled: true }] };
  class Probe extends Schedules {
    calls = 0;
    fail = true;
    async run() {
      this.calls++;
      if (this.fail) throw new Error("No model has quota for it now.");
      return { agentId: "a", lane: "x" };
    }
  }
  const s = new Probe();
  const quiet = console.error;
  console.error = () => undefined;
  try {
    await s.tick(null, values, now);
    assert.equal(s.calls, 1);
    await s.tick(null, values, now + 60_000);
    assert.equal(s.calls, 1, "no retry before 10 minutes");
    s.fail = false;
    await s.tick(null, values, now + SCHEDULE_RETRY_MS + 1_000);
    assert.equal(s.calls, 2, "retried inside the window");
    await s.tick(null, values, now + SCHEDULE_RETRY_MS + 61_000);
    assert.equal(s.calls, 2, "once it started, not again today");
  } finally {
    console.error = quiet;
  }
  assert.equal(clock.date, "2026-11-30");
  console.log("ok: schedule retry");
}

// 5. Auto-Run's commit: the task's work, not Faro's screenshots, progress notes or secrets.
if (hasGit) {
  const dir = await mkdtemp(join(tmpdir(), "faro-stage-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8" });
  try {
    g("init", "-q");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    // A global ignore file may already skip .env; this repo sees only its own rules.
    await writeFile(join(dir, ".no-global-ignores"), "");
    g("config", "core.excludesFile", join(dir, ".no-global-ignores"));
    await writeFile(join(dir, "README.md"), "x\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    await mkdir(join(dir, ".faro", "shots"), { recursive: true });
    await mkdir(join(dir, "src", "lib"), { recursive: true });
    await writeFile(join(dir, "src", "app.ts"), "export const a = 1;\n");
    await writeFile(join(dir, "src", "lib", "secrets.ts"), "export const s = 1;\n");
    await writeFile(join(dir, ".env"), "TOKEN=x\n");
    await writeFile(join(dir, ".env.example"), "TOKEN=\n");
    await writeFile(join(dir, ".faro", "plan.md"), "- [x] Task\n");
    await writeFile(join(dir, ".faro", "progress-ab12.md"), "notes\n");
    await writeFile(join(dir, ".faro", "shots", "a-before.png"), "png");
    const { staged, held } = await stageTask(dir);
    const names = g("diff", "--cached", "--name-only").trim().split("\n").sort();
    assert.deepEqual(names, [".env.example", ".faro/plan.md", "src/app.ts", "src/lib/secrets.ts"]);
    assert.equal(staged, 4);
    assert.deepEqual(held, [".env"]);
    for (const p of ["config\\.env.local", ".env", "keys/id_ed25519", "certs/server.pem", "credentials.json", "config/secrets.yml"]) assert.ok(isCommitSecret(p), p);
    for (const p of ["src/env.ts", ".env.example", "src/lib/secrets.ts", "app/credentials.py", "config/secret.rb", "src/Secret.java"]) assert.ok(!isCommitSecret(p), p);
    // Nothing left to commit after a task that changed nothing.
    g("commit", "-qm", "task");
    const again = await stageTask(dir);
    assert.equal(again.staged, 0);

    // A project in a subfolder of the repository: the whole repository is staged, and a secret
    // anywhere in it stays out (paths go to git from the top, not from the subfolder).
    await mkdir(join(dir, "web", ".faro", "shots"), { recursive: true });
    await writeFile(join(dir, "web", "credentials.json"), "{}\n");
    await writeFile(join(dir, "web", "page.ts"), "export {};\n");
    await writeFile(join(dir, "web", ".faro", "shots", "b.png"), "png");
    await writeFile(join(dir, "shared.ts"), "export {};\n");
    const sub = await stageTask(join(dir, "web"));
    const subNames = g("diff", "--cached", "--name-only").trim().split("\n").sort();
    assert.deepEqual(subNames, ["shared.ts", "web/page.ts"]);
    // The root .env from before is still untracked: held again, as is the new one in web/.
    assert.deepEqual(sub.held, [".env", "web/credentials.json"]);
    console.log("ok: auto-run staging");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 6. Before/after: screenshots are pruned, and a preview that isn't up is noticed in a second.
{
  const dir = await mkdtemp(join(tmpdir(), "faro-shots-"));
  try {
    const now = Date.now();
    for (let i = 0; i < 45; i++) {
      const f = join(dir, `s${i}.png`);
      await writeFile(f, "png");
      const at = new Date(now - i * 60_000);
      await utimes(f, at, at);
    }
    const old = join(dir, "ancient.png");
    await writeFile(old, "png");
    const then = new Date(now - 20 * 24 * 60 * 60_000);
    await utimes(old, then, then);
    await writeFile(join(dir, "notes.txt"), "kept");
    const gone = await pruneShots(dir, now);
    assert.equal(gone, 6);
    const left = await readdir(dir);
    assert.equal(left.filter((n) => n.endsWith(".png")).length, 40);
    assert.ok(left.includes("s0.png") && !left.includes("s44.png") && !left.includes("ancient.png") && left.includes("notes.txt"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const server = createServer((req, res) => {
    res.statusCode = req.method === "HEAD" ? 405 : 200;
    res.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  assert.equal(await answers(`http://127.0.0.1:${port}/`), true, "any status counts");
  await new Promise((done) => server.close(done));
  const started = Date.now();
  assert.equal(await answers(`http://127.0.0.1:${port}/`, 1500), false);
  assert.ok(Date.now() - started < 3000);
  assert.equal(await answers("file:///tmp/x.html"), true, "non-http is left to the capture");
  // Up but busy (a dev server compiling the route): it accepts the connection, so it answers.
  const slow = createServer(() => undefined);
  await new Promise((done) => slow.listen(0, "127.0.0.1", done));
  assert.equal(await answers(`http://127.0.0.1:${slow.address().port}/`, 500), true, "a slow server still answers");
  slow.closeAllConnections?.();
  await new Promise((done) => slow.close(done));
  console.log("ok: shots");
}

console.log("v1.8.1: all passed");

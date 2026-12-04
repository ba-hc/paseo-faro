import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");
const H = await load("/shared/hive.ts");

// Swarm View 2.0's server side: a step's diff, a selective retry, and the 429 cooldown chip's data.
// The runner is exercised end to end against a real repository and worktrees; the fake Paseo's
// models "work" by writing files.

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = mkdtempSync(join(tmpdir(), "faro-hive-steps-"));
const repo = join(tmp, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.email", "t@t");
git(repo, "config", "user.name", "t");
writeFileSync(join(repo, "README.md"), "# Demo\n");
writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
git(repo, "add", "-A");
git(repo, "commit", "-qm", "init");

const snapshot = [
  { provider: "claude", label: "Claude", status: "ready", models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinkingOptions: [{ id: "medium" }] }] },
  { provider: "codex", label: "Codex", status: "ready", models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", thinkingOptions: [{ id: "low" }] }, { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: [{ id: "medium" }] }] },
];

let n = 0;
/** A Paseo whose workspaces are real worktrees; `ref` lets Retry go on in a kept one. */
function fakePaseo(behave) {
  const log = { created: [], archived: [], workspaces: [], runs: [] };
  const agents = new Map();
  const handle = (id) => ({
    id,
    async waitForFinish() {
      return agents.get(id).first;
    },
    async run(text) {
      const a = agents.get(id);
      log.runs.push({ id, text });
      a.turn += 1;
      return behave({ ...a.info, prompt: text, turn: a.turn });
    },
    async reload() {
      return null;
    },
    async archive() {
      log.archived.push(id);
      return { archivedAt: "now" };
    },
    async refresh() {
      return { agent: { id, metadata: { "faro.usage": { tokens: 1000, usd: 0.01 } } } };
    },
  });
  const createAgent = (dir, opts) => {
    const meta = opts.metadata?.["faro.hive"] ?? {};
    const agentId = `ag${++n}`;
    const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir };
    log.created.push({ ...info, prompt: opts.prompt, provider: opts.config.provider });
    const entry = { info, turn: 1, first: null };
    agents.set(agentId, entry);
    entry.first = Promise.resolve().then(() => behave({ ...info, prompt: opts.prompt, turn: 1 }));
    return { id: agentId };
  };
  const workspaces = {
    async list() {
      return { entries: [], pageInfo: { hasMore: false } };
    },
    async create(o) {
      const id = `ws${++n}`;
      const dir = join(tmp, id);
      git(o.source.cwd, "worktree", "add", "-q", "-b", `b-${id}`, dir, "HEAD");
      log.workspaces.push({ id, dir });
      return { id, directory: dir, agents: { async create(opts) { return createAgent(dir, opts); } } };
    },
    async archive(id) {
      log.workspacesArchived = [...(log.workspacesArchived ?? []), id];
      return { archivedAt: "now" };
    },
  };
  return {
    log,
    paseo: {
      agents: { ref: (id) => handle(id), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
      workspaces,
      providers: { snapshot: async () => ({ entries: snapshot }), waitForReady: async () => ({ entries: snapshot }), listUsage: async () => ({ providers: [] }) },
      config: { get: async () => ({ config: {} }) },
    },
  };
}

async function until(read, ok, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(v)?.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const idle = { status: "idle" };
const write = (dir, path, text) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

// 1. The RPC contracts beside start/read/stop.
{
  assert.equal(H.hiveRetry.name, "faro.hive.retry");
  assert.equal(H.hiveStepDiff.name, "faro.hive.step-diff");
  assert.deepEqual(H.hiveStepDiff.input.parse({ id: "hv-1", stepIndex: 2 }), { id: "hv-1", stepIndex: 2 });
  assert.deepEqual(H.hiveRetry.input.parse({ id: "hv-1" }), { id: "hv-1" });
  assert.deepEqual(H.hiveRetry.output.parse({ ok: true, retried: [1, 3], message: "Retrying." }), { ok: true, retried: [1, 3], message: "Retrying." });
  const rate = H.hiveStep.parse({ text: "s", files: [], needs: [], wave: 1, state: "run", agentId: null, model: null, note: null, secs: null, rate: { attempt: 1, maxAttempts: 2, until: "2026-12-04T12:00:00Z", lastError: "429" } });
  assert.deepEqual(rate.rate, { attempt: 1, maxAttempts: 2, until: "2026-12-04T12:00:00Z", lastError: "429" });
  assert.equal(H.hiveStep.parse({ text: "s", files: [], needs: [], wave: 1, state: "run", agentId: null, model: null, note: null, secs: null }).rate, undefined, "records from before have no chip");
  console.log("ok: step diff and retry RPC contracts");
}

// 2. A step's diff: 50 files and 120 KB at most, binary listed, a gone worktree says so.
{
  const plan = "- [ ] Generate a lot (files: src/diff/)\n";
  const behave = ({ role, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", plan);
      return idle;
    }
    for (let i = 0; i < 52; i++) write(dir, `src/diff/f${String(i).padStart(2, "0")}.ts`, `export const f${i} = ${i};\n`);
    write(dir, "src/diff/a-big.txt", "x".repeat(200 * 1024));
    mkdirSync(join(dir, "src", "diff"), { recursive: true });
    writeFileSync(join(dir, "src", "diff", "a-a-bin.dat"), Buffer.from([0, 1, 2, 0, 255, 254, 0, 7]));
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { tallyMs: 1, pollMs: 10 });
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Generate files", size: 2 });
  const hive = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(hive.state, "done", JSON.stringify(hive.steps));

  const stepWs = log.workspaces.find((w) => w.dir !== hive.cwd);
  assert.ok(stepWs && existsSync(stepWs.dir), "the step's kept worktree");

  const r = await hives.stepDiff(id, 0);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.diff.stepIndex, 0);
  assert.equal(r.diff.title, "Generate a lot");
  assert.equal(r.diff.files.length, 50, "51+ files are cut to 50");
  assert.equal(r.diff.truncated, true);
  assert.ok(Buffer.byteLength(r.diff.patch, "utf8") <= 120 * 1024, `${Buffer.byteLength(r.diff.patch, "utf8")} bytes`);
  assert.match(r.diff.patch, /a-big\.txt/);
  assert.match(r.diff.patch, /Binary files .* differ|GIT binary patch/);
  const binary = r.diff.files.find((f) => f.path === "src/diff/a-a-bin.dat");
  assert.deepEqual(binary, { path: "src/diff/a-a-bin.dat", adds: 0, dels: 0 }, "a binary file is listed, not thrown on");

  assert.equal((await hives.stepDiff(id, 99)).ok, false, "no such step");

  rmSync(stepWs.dir, { recursive: true, force: true, maxRetries: 3 });
  const gone = await hives.stepDiff(id, 0);
  assert.equal(gone.ok, false);
  assert.equal(gone.diff, null);
  assert.match(gone.message, /worktree is gone/i);
  console.log("ok: a step diff is capped at 50 files and 120 KB, binary safe, gone worktree refused");
}

// 3. Retry re-runs only the failed steps, in their preserved worktrees, and refuses once all merged.
{
  const plan = "- [ ] One (files: src/one.ts)\n- [ ] Two (files: src/two.ts)\n";
  const behave = ({ role, step, dir, prompt }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", plan);
      return idle;
    }
    if (step === 0) {
      // The first attempt leaves nothing behind; the retry, in the same tree, finishes it.
      if (/Retrying a failed step/.test(prompt)) write(dir, "src/one.ts", "export const one = 1;\n");
      return idle;
    }
    if (step === 1) write(dir, "src/two.ts", "export const two = 2;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { tallyMs: 1, pollMs: 10 });
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "One and two", size: 2 });
  const partial = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(partial.state, "partial", JSON.stringify(partial.steps));
  assert.deepEqual(partial.steps.map((s) => s.state), ["failed", "ok"]);
  const stepOneAgents = log.created.filter((c) => c.step === 1).length;
  const workspacesBefore = log.workspaces.length;

  const listed = await hives.retry(paseo, null, id, [1]);
  assert.equal(listed.ok, false, "a merged step isn't retried");
  assert.deepEqual(listed.retried, []);
  assert.match(listed.message, /only failed/i);

  // The ceiling already spent by the first run refuses a retry before it buys another turn.
  await until(() => hives.byWorkspace(workspaceId), (v) => (v?.spend?.tokens ?? 0) > 0);
  const capped = new Hives(async () => undefined, { maxTokens: 1, tallyMs: 1 });
  const blocked = await capped.retry(paseo, null, id);
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.retried, []);
  assert.match(blocked.message, /budget/i);

  // A fresh runner has no in-memory workspace handles: it must still find the kept worktree.
  const other = new Hives(async () => undefined, { tallyMs: 1, pollMs: 10 });
  const retry = await other.retry(paseo, null, id);
  assert.equal(retry.ok, true, retry.message);
  assert.deepEqual(retry.retried, [0], "only the failed step");
  const done = await until(() => other.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(done.state, "done", done.message + " · " + JSON.stringify(done.steps.map((s) => [s.state, s.note])));
  assert.deepEqual(done.steps.map((s) => s.state), ["ok", "ok"]);
  assert.equal(log.created.filter((c) => c.step === 1).length, stepOneAgents, "the merged step got no second worker");
  assert.equal(log.workspaces.length, workspacesBefore, "the retry went on in the preserved worktree, not a new one");
  assert.ok(existsSync(join(done.cwd, "src", "one.ts")));
  assert.ok(existsSync(join(done.cwd, "src", "two.ts")));

  const again = await other.retry(id);
  assert.equal(again.ok, false);
  assert.deepEqual(again.retried, []);
  assert.match(again.message, /nothing to retry|already merged/i);
  console.log("ok: retry re-runs only failed steps in their kept worktrees, and refuses finished-ok");
}

// 4. A 429 shows a rate chip while it waits, and it clears when the model runs again.
{
  const plan = "- [ ] Limited (files: src/limited.ts)\n";
  const behave = ({ role, dir, turn }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", plan);
      return idle;
    }
    if (turn === 1) return { status: "error", error: "429 Too Many Requests: rate limit exceeded, try again in 32s" };
    write(dir, "src/limited.ts", "export const limited = true;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { limitMs: 300, limitTries: 1, pollMs: 10, tallyMs: 1, crossVendorFallback: false });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "One limited step", size: 2 });
  const waiting = await until(() => hives.byWorkspace(workspaceId), (v) => !!v?.steps[0]?.rate);
  const rate = waiting.steps[0].rate;
  assert.equal(rate.attempt, 1);
  assert.equal(rate.maxAttempts, 1);
  assert.ok(Number.isFinite(Date.parse(rate.until)) && Date.parse(rate.until) > Date.now() - 1000, rate.until);
  assert.match(rate.lastError ?? "", /429/);

  const done = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.equal(done.steps[0].rate ?? null, null, "the chip clears when the model runs again");
  assert.equal(log.runs.length, 1, "the continuation ran");
  console.log("ok: the rate chip appears during backoff and clears when the model runs");
}

try {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
} catch {
  // Windows may hold a worktree's files a moment longer; the temp folder is cleaned later.
}
console.log("hive steps: ok");

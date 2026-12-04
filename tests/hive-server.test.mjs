import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");
const { Builds, slug } = await load("/server/contract-build.ts");
const { trustRepo, forgetTrust } = await load("/server/trust.ts");
const SH = await load("/shared/hive.ts");

// The swarm runner end to end, with a real git repository and worktrees, and a fake Paseo whose
// models "work" by writing files. No daemon, no model.

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = mkdtempSync(join(tmpdir(), "faro-hive-"));
const repo = join(tmp, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(join(repo, "tests"), { recursive: true });
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.email", "t@t");
git(repo, "config", "user.name", "t");
writeFileSync(join(repo, "README.md"), "# Demo\n");
writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
const TEST = 'import assert from "node:assert";\nassert.equal(1, 1);\nassert.equal(2, 2);\n';
writeFileSync(join(repo, "tests", "d.test.js"), TEST);
git(repo, "add", "-A");
git(repo, "commit", "-qm", "init");

const snapshot = [
  { provider: "claude", label: "Claude", status: "ready", models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinkingOptions: [{ id: "medium" }, { id: "high" }] }] },
  { provider: "codex", label: "Codex", status: "ready", models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", thinkingOptions: [{ id: "low" }, { id: "medium" }] }, { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: [{ id: "medium" }, { id: "high" }] }] },
];

/**
 * A Paseo whose workspaces are real worktrees and whose agents act through `behave`:
 * `behave({ role, step, dir, prompt, turn })` edits files and returns the turn's end, or a promise that never settles.
 */
let n = 0;
function fakePaseo(behave, opts = {}) {
  const log = { created: [], archived: [], runs: [], reloads: [], workspaces: [], workspacesArchived: [] };
  const agents = new Map();
  const handle = (id) => ({
    id,
    async waitForFinish() {
      const a = agents.get(id);
      return a.first;
    },
    async run(text) {
      const a = agents.get(id);
      log.runs.push({ id, text });
      a.turn += 1;
      return behave({ ...a.info, prompt: text, turn: a.turn });
    },
    async reload() {
      log.reloads.push(id);
      return null;
    },
    async archive() {
      log.archived.push(id);
      return { archivedAt: "now" };
    },
    // What Faro's usage meter would have written on the agent by now (1.21 spend).
    async refresh() {
      return { agent: { id, metadata: { "faro.usage": { tokens: 1000, usd: 0.01 } } } };
    },
  });
  const workspaces = {
    async list() {
      return { entries: opts.projects ?? [], pageInfo: { hasMore: false } };
    },
    async create(o) {
      const id = `ws${++n}`;
      const dir = join(tmp, id);
      git(o.source.cwd, "worktree", "add", "-q", "-b", `b-${id}`, dir, "HEAD");
      log.workspaces.push({ id, dir });
      return {
        id,
        directory: dir,
        agents: {
          async create(agentOpts) {
            const meta = agentOpts.metadata?.["faro.hive"] ?? {};
            if (opts.failPlanner && meta.role === "planner") throw new Error("the planner could not start");
            const agentId = `ag${++n}`;
            const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir };
            log.created.push({ ...info, prompt: agentOpts.prompt, provider: agentOpts.config.provider });
            const entry = { info, turn: 1, first: null };
            agents.set(agentId, entry);
            entry.first = Promise.resolve().then(() => behave({ ...info, prompt: agentOpts.prompt, turn: 1 }));
            return { id: agentId };
          },
        },
      };
    },
    async archive(id) {
      log.workspacesArchived.push(id);
      return { archivedAt: "now" };
    },
  };
  const paseo = {
    agents: { ref: (id) => handle(id), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
    workspaces,
    providers: { snapshot: async () => ({ entries: snapshot }), waitForReady: async () => ({ entries: snapshot }), listUsage: async () => ({ providers: [] }) },
    config: { get: async () => ({ config: {} }) },
  };
  return { paseo, log };
}

async function until(read, ok, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(v)?.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const idle = { status: "idle" };
const write = (dir, path, text) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

// 1. A whole swarm: the lint sends the plan back once, steps roll, the gates send two steps up the ladder.
{
  const PLAN_BAD = ["- [ ] Add a (files: src/a.ts)", "- [ ] Add b, using a (files: src/b.ts; needs: 1)", "- [ ] Add c", "- [ ] Tidy the d test (files: tests/d.test.js)"].join("\n");
  const PLAN_OK = PLAN_BAD.replace("- [ ] Add c", "- [ ] Add c (files: src/c.ts)");
  let sawA = null;
  const behave = ({ role, step, dir, prompt, turn }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", turn === 1 ? PLAN_BAD : PLAN_OK);
      if (turn === 2) assert.match(prompt, /Step 3 names no `files:`/);
      return idle;
    }
    if (step === 0) write(dir, "src/a.ts", "export const a = 1;\n");
    if (step === 1) {
      // It waits for step 1: its worktree branched off after step 1 merged.
      sawA = existsSync(join(dir, "src", "a.ts"));
      write(dir, "src/b.ts", "export const b = 2;\n");
    }
    if (step === 2) {
      if (turn === 1) {
        write(dir, "src/c.ts", "export const c = 3;\n");
        write(dir, "README.md", "# Demo, rewritten by a model that wandered off\n");
      } else {
        assert.match(prompt, /edits outside your step/);
        assert.match(prompt, /README\.md/);
        write(dir, "README.md", "# Demo\n");
      }
    }
    if (step === 3) {
      if (turn === 1) write(dir, "tests/d.test.js", 'import assert from "node:assert";\nassert.equal(1, 1);\n// tidy\n');
      else {
        assert.match(prompt, /won't merge your step/);
        assert.match(prompt, /1 assertion removed/);
        write(dir, "tests/d.test.js", `${TEST}// tidy\n`);
      }
    }
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const notes = [];
  const hives = new Hives(async (n) => notes.push(n));
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Add a, b and c", size: 4 });
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(h.state, "done", h.message + " · " + JSON.stringify(h.steps.map((s) => [s.state, s.note])));
  assert.deepEqual(h.steps.map((s) => s.state), ["ok", "ok", "ok", "ok"]);
  assert.deepEqual(h.steps.map((s) => s.rung), ["first", "first", "repair", "repair"]);
  assert.equal(sawA, true, "a step starts only after the step it needs is merged");
  assert.deepEqual(h.gates, [{ k: "lint-fixed", n: 1 }]);
  assert.equal(log.runs.filter((r) => r.id === h.planner.agentId).length, 1, "the planner is asked once");
  // Every worker ran on a fast lane, and the two lanes were shared out.
  const workers = log.created.filter((c) => c.role === "worker");
  assert.ok(workers.every((w) => /haiku|luna/.test(w.provider)), workers.map((w) => w.provider).join(", "));
  // The merged whole has everything, and the out-of-scope edit and the weakened test didn't make it.
  const swarm = h.cwd;
  for (const f of ["src/a.ts", "src/b.ts", "src/c.ts"]) assert.ok(existsSync(join(swarm, f)), f);
  assert.match(readFileSync(join(swarm, "README.md"), "utf8"), /^# Demo\r?\n$/);
  assert.match(readFileSync(join(swarm, "tests", "d.test.js"), "utf8"), /assert\.equal\(2, 2\)/);
  assert.equal(git(swarm, "log", "--merges", "--format=%s").split("\n").length, 4);
  assert.equal(git(repo, "log", "-1", "--format=%s"), "init", "your branch is untouched");
  assert.match(notes.at(-1).title, /Swarm finished/);
  assert.equal(log.archived.length, 0);
  console.log("ok: a swarm rolls, its gates send misses up the ladder");
  void id;
}

// 2. Stop archives the models at work instead of waiting for them.
{
  const never = new Promise(() => {});
  const behave = ({ role, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] One (files: src/one.ts)\n- [ ] Two (files: src/two.ts)\n");
      return idle;
    }
    return never;
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined);
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Two things", size: 4 });
  await until(() => hives.byWorkspace(workspaceId), (v) => v?.steps.length === 2 && v.steps.every((s) => s.state === "run" && s.agentId));
  const t0 = Date.now();
  assert.equal(await hives.stop(paseo, id), true);
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => v?.state === "stopped", 5000);
  assert.ok(Date.now() - t0 < 5000, "it doesn't wait for the models");
  const workers = h.steps.map((s) => s.agentId);
  assert.deepEqual([...log.archived].sort(), [...workers].sort(), "both workers archived");
  assert.deepEqual(h.steps.map((s) => [s.state, s.note]), [["failed", "Stopped."], ["failed", "Stopped."]]);
  assert.equal(await hives.stop(paseo, id), false, "a stopped swarm isn't running");
  console.log("ok: Stop archives the models at work");
}

// 3. Stop while the planner plans archives the planner.
{
  const behave = () => new Promise(() => {});
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined);
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Plan forever", size: 3 });
  const planner = await until(() => hives.byWorkspace(workspaceId), (v) => !!v?.planner.agentId);
  await hives.stop(paseo, id);
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => v?.state === "stopped", 5000);
  assert.deepEqual(log.archived, [planner.planner.agentId]);
  assert.equal(h.steps.length, 0);
  console.log("ok: Stop archives a planner still planning");
}

// 4. A turn past its budget is stopped (the agent stays) and the ladder takes over with a note why.
{
  const behave = ({ role, dir, prompt, turn }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] Slow one (files: src/slow.ts)\n");
      return idle;
    }
    if (turn === 1) return new Promise(() => {});
    assert.match(prompt, /ran past the time this step should take/);
    write(dir, "src/slow.ts", "export const slow = true;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { budget: () => 150, pollMs: 20 });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "One slow step", size: 2 });
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(h.state, "done", JSON.stringify(h.steps));
  assert.equal(h.steps[0].rung, "repair");
  assert.deepEqual(log.reloads, [h.steps[0].agentId], "the slow turn was interrupted, not archived");
  assert.equal(log.archived.length, 0);
  console.log("ok: a turn past its budget is stopped and repaired");
}

// 5. The swarm's spend is summed from its models' totals, and the router learns from Faro's look at each step.
{
  const behave = ({ role, step, rung, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] One (files: src/one.ts)\n- [ ] Two (files: src/two.ts)\n");
      return idle;
    }
    if (step === 0) write(dir, "src/one.ts", "export const one = 1;\n");
    // Step 2's cheap model changes nothing, twice; the model a tier up does it.
    if (step === 1 && rung === "escalate") write(dir, "src/two.ts", "export const two = 2;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const learned = [];
  const hives = new Hives(async () => undefined, { tallyMs: 10 }, (o) => learned.push(o));
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "One and two", size: 2 });
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state) && v.spend?.tokens === 4000);
  assert.equal(h.state, "done", JSON.stringify(h.steps));
  assert.deepEqual(h.steps.map((s) => s.rung), ["first", "escalate"]);
  // The planner and three workers, 1,000 tokens and a cent each.
  assert.equal(h.spend.tokens, 4000);
  assert.ok(Math.abs(h.spend.usd - 0.04) < 1e-9, String(h.spend.usd));
  // Each step its own share: step 2 paid for its cheap model and the one a tier up.
  assert.deepEqual(h.steps.map((s) => s.spend?.tokens), [1000, 2000]);
  const workers = log.created.filter((c) => c.role === "worker");
  const lane = (agentId) => workers.find((w) => w.id === agentId).provider.toLowerCase();
  const seen = learned.map((o) => [o.signal, workers.find((w) => w.id === o.agentId)?.rung, o.lane === lane(o.agentId)]).sort();
  assert.deepEqual(seen, [["failed", "first", true], ["verified", "escalate", true], ["verified", "first", true]], JSON.stringify(learned));
  console.log("ok: a swarm's spend is summed and the router learns from Faro's look");
}

// 6. A provider rate limit is a cooldown, not a failed step or an escalation: the same model continues.
{
  const behave = ({ role, dir, turn }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] Limited (files: src/limited.ts)\n");
      return idle;
    }
    if (turn === 1) return { status: "error", error: "429 Too Many Requests: rate limit exceeded, try again in 32s" };
    write(dir, "src/limited.ts", "export const limited = true;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { limitMs: 5, limitTries: 2 });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "One limited step", size: 2 });
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(h.state, "done", JSON.stringify(h.steps));
  assert.deepEqual(h.steps.map((s) => s.rung), ["first"], "a quota limit spends no repair or escalation rung");
  const workers = log.created.filter((c) => c.role === "worker");
  assert.equal(workers.length, 1, "the same agent continued instead of a second one being made");
  assert.equal(log.runs.length, 1, "it was sent one continuation after the cooldown");
  assert.equal(log.archived.length, 0);
  console.log("ok: a provider rate limit backs off without failing or escalating the step");
}

// 7. A swarm whose planner cannot start archives its worktree instead of leaking it.
{
  const { paseo, log } = fakePaseo(() => idle, { failPlanner: true });
  const hives = new Hives(async () => undefined);
  await assert.rejects(hives.start(paseo, null, { cwd: repo, projectId: "p", task: "No planner", size: 2 }), /planner could not start/);
  const ws = log.workspaces.at(-1);
  assert.ok(ws, "the worktree was made");
  assert.deepEqual(log.workspacesArchived, [ws.id], "the unusable worktree is archived");
  assert.equal(hives.byWorkspace(ws.id)?.state, "failed", "the card says failed, not planning for ever");
  console.log("ok: a planner that can't start cleans up its worktree");
}

// 8. Two start RPCs for one folder can't both pass the preflight and build at once.
{
  const { paseo } = fakePaseo(() => idle);
  const builds = new Builds(async () => undefined);
  const settled = await Promise.allSettled([
    builds.start(paseo, { parallelBuild: 3 }, repo, "ws"),
    builds.start(paseo, { parallelBuild: 3 }, repo, "ws"),
  ]);
  const rejected = settled.filter((r) => r.status === "rejected").map((r) => String(r.reason?.message ?? r.reason));
  assert.equal(rejected.filter((m) => /already running/.test(m)).length, 1, rejected.join(" · "));
  const again = await builds.start(paseo, { parallelBuild: 3 }, repo, "ws").then(() => null, (error) => error);
  assert.ok(again instanceof Error);
  assert.doesNotMatch(again.message, /already running/, "the preflight reservation is released when it throws");
  console.log("ok: concurrent build starts are serialized");
}

// 8b. A daemon restart marks a build stopped AND its running step rows failed, not still "run".
{
  const builds = new Builds(async () => undefined);
  const cwd = join(tmp, "restart-build");
  builds.put({
    cwd, workspaceId: "w", agentId: null, state: "running", baseBranch: "main", baseSha: null,
    batches: [[0]], batch: 0, integration: null, waveHeads: [], message: "Working.", startedAt: new Date().toISOString(), prs: null,
    steps: [{ state: "run", agentId: "a1", branch: "b", cwd, note: null }],
  });
  builds.recover();
  const s = builds.status(cwd);
  assert.equal(s.state, "stopped");
  assert.equal(s.steps[0].state, "failed");
  assert.match(s.steps[0].note, /restart/i);
  console.log("ok: a restarted build's step rows no longer show a phantom run");
}

// 9. A parallel build's step also waits out a provider quota limit before failing the batch.
{
  const buildRepo = join(tmp, "build-repo");
  mkdirSync(join(buildRepo, ".faro"), { recursive: true });
  mkdirSync(join(buildRepo, "src"), { recursive: true });
  git(buildRepo, "init", "-q", "-b", "main");
  git(buildRepo, "config", "user.email", "t@t");
  git(buildRepo, "config", "user.name", "t");
  git(buildRepo, "config", "core.autocrlf", "false");
  writeFileSync(join(buildRepo, ".faro", "plan.md"), "- [ ] Add one (files: src/one.ts)\n");
  writeFileSync(join(buildRepo, ".faro", "check"), "git --version\n");
  writeFileSync(join(buildRepo, "src", "keep.txt"), "keep\n");
  git(buildRepo, "add", "-A");
  git(buildRepo, "commit", "-qm", "init");
  await trustRepo(buildRepo);
  const behave = ({ dir, turn }) => {
    if (turn === 1) return { status: "error", error: "429 Too Many Requests: rate limit exceeded" };
    write(dir, "src/one.ts", "export const one = 1;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave, { projects: [{ id: "proj", projectId: "p", projectRootPath: buildRepo }] });
  const builds = new Builds(async () => undefined, { limitMs: 5, limitTries: 2 });
  await builds.start(paseo, { parallelBuild: 3 }, buildRepo, "ws");
  const state = await until(() => builds.status(buildRepo), (v) => !!v && v.state !== "running");
  assert.equal(state.state, "done", state.message);
  assert.equal(log.created.length, 1, "the same build agent continued");
  assert.equal(log.runs.length, 1);
  assert.equal(log.archived.length, 0);
  // Two split taps: the first holds the PR open call; the second must not push/open a second copy.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const opened = builds.split(paseo, buildRepo, "one", false, { open: async () => { await gate; return { number: 1, url: "u" }; } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await assert.rejects(builds.split(paseo, buildRepo, "one", false, { open: async () => ({ number: 2, url: "v" }) }), /already being opened/);
  release();
  assert.equal((await opened).opened, true);
  await forgetTrust(buildRepo);
  console.log("ok: a parallel build backs off a rate limit instead of failing the build");
}

// 10. Build Stop archives the models at work and wins over a sibling step's failure.
{
  const stopRepo = join(tmp, "build-stop");
  mkdirSync(join(stopRepo, ".faro"), { recursive: true });
  mkdirSync(join(stopRepo, "src"), { recursive: true });
  git(stopRepo, "init", "-q", "-b", "main");
  git(stopRepo, "config", "user.email", "t@t");
  git(stopRepo, "config", "user.name", "t");
  git(stopRepo, "config", "core.autocrlf", "false");
  writeFileSync(join(stopRepo, ".faro", "plan.md"), "- [ ] Wait forever (files: src/wait.ts)\n");
  writeFileSync(join(stopRepo, ".faro", "check"), "git --version\n");
  writeFileSync(join(stopRepo, "src", "keep.txt"), "keep\n");
  git(stopRepo, "add", "-A");
  git(stopRepo, "commit", "-qm", "init");
  await trustRepo(stopRepo);
  const { paseo, log } = fakePaseo(() => new Promise(() => {}), { projects: [{ id: "proj", projectId: "p", projectRootPath: stopRepo }] });
  const builds = new Builds(async () => undefined);
  await builds.start(paseo, { parallelBuild: 3 }, stopRepo, "ws");
  const running = await until(() => builds.status(stopRepo), (v) => v?.steps[0]?.state === "run" && !!v.steps[0].agentId);
  const agentId = running.steps[0].agentId;
  const t0 = Date.now();
  assert.equal(builds.stop(stopRepo, paseo), true);
  const stopped = await until(() => builds.status(stopRepo), (v) => v?.state === "stopped", 5000);
  assert.ok(Date.now() - t0 < 5000, "Stop doesn't wait for the model's hour");
  assert.ok(log.archived.includes(agentId), "the model at work was archived");
  assert.equal(stopped.state, "stopped", "Stop wins over the step it interrupted");
  assert.equal(builds.stop(stopRepo, paseo), false, "a stopped build isn't running");
  await forgetTrust(stopRepo);
  console.log("ok: Build Stop archives its agents, wakes its steps and wins the state race");
}

// 11. Windows path spellings and branch names: a case-only file difference is one file, and a
//     reserved device name never becomes a branch segment.
{
  assert.equal(slug("CON"), "plan-con");
  assert.equal(slug("Patient intake in 3 steps!"), "patient-intake-in-3-steps");
  const win = process.platform === "win32";
  assert.equal(SH.pathKnown("SRC/Keep.TXT", SH.repoPaths(["src/keep.txt"])), win);
  assert.deepEqual(SH.outOfScope(["Src/Keep.txt"], ["src/keep.txt"]), win ? [] : ["Src/Keep.txt"]);
  console.log("ok: Windows path case and reserved branch names are safe");
}

try {
  rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold a worktree's files a moment longer; the temp folder is cleaned later.
}

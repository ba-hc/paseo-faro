import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");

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
function fakePaseo(behave) {
  const log = { created: [], archived: [], runs: [], reloads: [] };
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
    async create(o) {
      const id = `ws${++n}`;
      const dir = join(tmp, id);
      git(o.source.cwd, "worktree", "add", "-q", "-b", `b-${id}`, dir, "HEAD");
      return {
        id,
        directory: dir,
        agents: {
          async create(opts) {
            const agentId = `ag${++n}`;
            const meta = opts.metadata?.["faro.hive"] ?? {};
            const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir };
            log.created.push({ ...info, prompt: opts.prompt, provider: opts.config.provider });
            const entry = { info, turn: 1, first: null };
            agents.set(agentId, entry);
            entry.first = Promise.resolve().then(() => behave({ ...info, prompt: opts.prompt, turn: 1 }));
            return { id: agentId };
          },
        },
      };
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

try {
  rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold a worktree's files a moment longer; the temp folder is cleaned later.
}

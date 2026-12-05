import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");
const { invalidateFleet, resetExhausted } = await load("/server/fleet.ts");
const H = await load("/shared/hive.ts");

// 2.0 circuit breaker: a lane that missed two steps of a swarm, and more than it merged, gets no
// new step of that swarm while another lane can take it. Part one is the pure rule; part two runs
// whole swarms in real git worktrees against a fake Paseo (as v2-hive-ladder.test.mjs does), with
// a chain of steps (each needs the one before) so they start one at a time, each on a fresh look at the record.

// ── 1. The rule ─────────────────────────────────────────────────────────────────────────────────────
{
  assert.equal(H.HIVE_BENCH_AFTER_FAILS, 2);
  const benched = (fail, pass) => H.laneBenched({ fail, pass });
  assert.equal(H.laneBenched(undefined), false, "a lane with no record");
  assert.deepEqual([benched(0, 0), benched(1, 0), benched(1, 5)], [false, false, false], "one miss never benches");
  assert.deepEqual([benched(2, 0), benched(2, 1), benched(3, 2), benched(5, 4)], [true, true, true, true]);
  assert.deepEqual([benched(2, 2), benched(2, 3), benched(4, 4), benched(3, 10)], [false, false, false, false], "it must have missed more than it merged");
  console.log("ok: laneBenched wants two misses and more misses than merges");
}

// ── Whole swarms ────────────────────────────────────────────────────────────────────────────────────

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = mkdtempSync(join(tmpdir(), "faro-breaker-"));
let nRepo = 0;
function makeRepo() {
  const repo = join(tmp, `repo${++nRepo}`);
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "README.md"), "# Demo\n");
  writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return repo;
}

const models = (...ids) => ids.map((id, i) => ({ id, label: id, isDefault: i === 1, thinkingOptions: [{ id: "medium" }, { id: "high" }] }));
const CLAUDE = { provider: "claude", label: "Claude", status: "ready", models: models("claude-haiku-5-5", "claude-sonnet-5-5") };
const CODEX = { provider: "codex", label: "Codex", status: "ready", models: models("gpt-6-luna", "gpt-6.1") };
const modelOf = (provider) => provider.split("/").slice(1).join("/");

let n = 0;
/** A Paseo whose workspaces are real worktrees and whose agents act through `behave`, which sees the lane (`provider`) it started on. */
function fakePaseo(behave, snapshot) {
  const log = { created: [] };
  const agents = new Map();
  const handle = (id) => ({
    id,
    async waitForFinish() {
      return agents.get(id).first;
    },
    async run(text) {
      const a = agents.get(id);
      a.turn += 1;
      return behave({ ...a.info, prompt: text, turn: a.turn });
    },
    async reload() {
      return null;
    },
    async archive() {
      return { archivedAt: "now" };
    },
    async refresh() {
      return { agent: { id, metadata: { "faro.usage": { tokens: 1000, usd: 0.01 } } } };
    },
  });
  const workspaces = {
    async list() {
      return { entries: [], pageInfo: { hasMore: false } };
    },
    async create(o) {
      const id = `ws${++n}`;
      const dir = join(tmp, id);
      git(o.source.cwd, "worktree", "add", "-q", "-b", `b-${id}`, dir, "HEAD");
      return {
        id,
        directory: dir,
        agents: {
          async create(agentOpts) {
            const meta = agentOpts.metadata?.["faro.hive"] ?? {};
            const agentId = `ag${++n}`;
            const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir, provider: agentOpts.config.provider };
            log.created.push({ ...info, prompt: agentOpts.prompt });
            const entry = { info, turn: 1, first: null };
            agents.set(agentId, entry);
            entry.first = Promise.resolve().then(() => behave({ ...info, prompt: agentOpts.prompt, turn: 1 }));
            return { id: agentId };
          },
        },
      };
    },
    async archive() {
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

async function until(read, ok, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(v)?.slice(0, 800)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const idle = { status: "idle" };
const write = (dir, path, text) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
/** Each step needs the one before it, so they run one at a time, each routed after the last one's verdict. */
const planLine = (i) => `- [ ] Step ${i + 1} (files: src/s${i}.ts${i ? `; needs: ${i}` : ""})`;
const done = ({ step, dir }) => write(dir, `src/s${step}.ts`, `export const s${step} = true;\n`);
const rateLimited = { status: "error", error: "429 Too Many Requests: rate limit exceeded, retry after 1ms" };

/**
 * Runs a swarm of `steps` chained steps; `work(call)` is what each model does (`call.step`,
 * `call.rung`, `call.provider`, `call.dir`). Returns the swarm, who worked on each step, and the Hives.
 */
async function swarm({ snapshot, steps, work, clock = {}, learn = null }) {
  const behave = (call) => {
    if (call.role === "planner") {
      write(call.dir, ".faro/swarm.md", Array.from({ length: steps }, (_, i) => planLine(i)).join("\n") + "\n");
      return idle;
    }
    return work(call) ?? idle;
  };
  const { paseo, log } = fakePaseo(behave, snapshot);
  invalidateFleet();
  resetExhausted();
  const hives = new Hives(async () => undefined, clock, learn);
  const { workspaceId } = await hives.start(paseo, null, { cwd: makeRepo(), projectId: "p", task: "Do the steps", size: 2 });
  const h = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  const workers = log.created.filter((c) => c.role === "worker");
  /** The lanes a step's first rung started on. */
  const firstOn = (step) => workers.filter((w) => w.step === step && w.rung === "first").map((w) => w.provider);
  return { h, workers, hives, firstOn };
}
const keptNote = (provider, fails = 2) => `Kept off ${modelOf(provider)}: it failed ${fails} steps in this swarm.`;

try {
  // ── 2. Two misses bench the lane: the 3rd step goes to the other one, and the card says so ─────────
  {
    let bad = null;
    // No learning callback: the breaker doesn't need the router's. Whatever lane the first step starts
    // on never does anything; every other lane does the step it is given.
    const { h, workers, hives, firstOn } = await swarm({
      snapshot: [CLAUDE, CODEX],
      steps: 5,
      work: (c) => {
        bad ??= c.provider;
        if (c.provider !== bad) done(c);
      },
    });
    assert.equal(h.state, "done", h.message + JSON.stringify(h.steps));
    // Steps 1 and 2 started on the lane that will never deliver, and were saved a tier up on the other vendor.
    assert.deepEqual([firstOn(0), firstOn(1)], [[bad], [bad]]);
    assert.deepEqual(h.steps.slice(0, 2).map((s) => s.rung), ["escalate", "escalate"]);
    // From the 3rd on it sits out: another lane takes each step on its first rung, with no ladder.
    for (const step of [2, 3, 4]) {
      const lanes = firstOn(step);
      assert.equal(lanes.length, 1, `step ${step + 1} started once`);
      assert.notEqual(lanes[0], bad, `step ${step + 1} is kept off ${bad}`);
      assert.equal(h.steps[step].rung, "first");
      assert.equal(h.steps[step].note, keptNote(bad), "once, on the step's card");
    }
    assert.deepEqual(workers.filter((w) => w.provider === bad).map((w) => w.step), [0, 1], "the benched lane started a worker for two steps and for no other");
    assert.equal(h.steps[0].note.includes("Kept off"), false);
    assert.equal(h.steps[1].note.includes("Kept off"), false);
    // The swarm's record goes with the swarm.
    await until(() => hives.laneRecord.size, (size) => size === 0);
    console.log("ok: a lane that failed two steps gets no third while another lane exists, and the step's note says so");
  }

  // ── 3. The only lane is still used ─────────────────────────────────────────────────────────────────
  {
    let bad = null;
    const { h, workers, firstOn } = await swarm({
      snapshot: [CLAUDE], // one vendor: the cheap pick is always haiku
      steps: 5,
      work: (c) => {
        bad ??= c.provider;
        if (c.provider !== bad) done(c);
      },
    });
    assert.equal(bad, "claude/claude-haiku-5-5");
    assert.deepEqual([firstOn(0), firstOn(1), firstOn(2)], [[bad], [bad], [bad]], "step 3 still starts on the benched lane: there is no other");
    assert.deepEqual(h.steps.slice(0, 2).map((s) => s.rung), ["escalate", "escalate"]);
    assert.equal(workers.some((w) => w.step === 2 && w.rung === "escalate"), false, "the swarm's share of escalations was spent");
    assert.equal(h.steps[2].state, "failed", "as it always did: nobody else was left to hand it to");
    assert.equal(h.steps.some((s) => (s.note ?? "").includes("Kept off")), false, "nothing was kept off: there was nowhere else to go");
    console.log("ok: a benched lane is still used when it is the only one");
  }

  // ── 4. Two misses and three merges: not benched ────────────────────────────────────────────────────
  {
    let lane = null;
    const { h, firstOn } = await swarm({
      snapshot: [CLAUDE, CODEX],
      steps: 6,
      learn: () => undefined,
      work: (c) => {
        lane ??= c.provider;
        // It merges steps 1 to 3, misses steps 4 and 5 (the lane a tier up fixes them), and gets step 6.
        if (c.provider === lane && (c.step === 3 || c.step === 4)) return;
        done(c);
      },
    });
    assert.equal(h.state, "done", h.message + JSON.stringify(h.steps));
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => firstOn(i)), [0, 1, 2, 3, 4, 5].map(() => [lane]), "the same lane started every step's first rung");
    assert.deepEqual(h.steps.map((s) => s.rung), ["first", "first", "first", "escalate", "escalate", "first"]);
    assert.equal(h.steps[5].note, null, "2 misses against 3 merges: still in the swarm, nothing to say");
    console.log("ok: a lane that missed twice but merged three times is not benched");
  }

  // ── 5. A rate-limited try is not a miss ────────────────────────────────────────────────────────────
  {
    let limited = null;
    // The lane the first step starts on is out of quota on every turn. With no hop to another vendor,
    // Faro checks the worktree it left (nothing), finds it empty, and hands the step a tier up: a failed
    // look, but not a verdict on the lane's work.
    const { h, firstOn, workers } = await swarm({
      snapshot: [CLAUDE, CODEX],
      steps: 5,
      clock: { limitMs: 5, limitTries: 1, crossVendorFallback: false },
      work: (c) => {
        limited ??= c.provider;
        if (c.provider === limited) return rateLimited;
        done(c);
      },
    });
    assert.deepEqual([firstOn(0), firstOn(1), firstOn(2)], [[limited], [limited], [limited]], "no two limited tries bench the lane");
    assert.deepEqual(h.steps.slice(0, 2).map((s) => [s.state, s.rung]), [["ok", "escalate"], ["ok", "escalate"]]);
    assert.equal(h.steps.some((s) => (s.note ?? "").includes("Kept off")), false);
    assert.equal(workers.some((w) => w.step === 2 && w.rung === "escalate"), false);
    console.log("ok: a try cut short by a provider limit does not count against the lane");
  }

  // ── 6. `judged` itself: what counts, and what leaves no record ─────────────────────────────────────
  {
    const hives = new Hives(async () => undefined); // no learning
    const pick = { lane: { key: "claude/haiku", provider: "claude/claude-haiku-5-5" } };
    const record = (id) => hives.laneRecord.get(id)?.get("claude/haiku");
    hives.live.add("hv-a");
    hives.judged("hv-a", pick, "ag1", false, undefined, "first");
    hives.judged("hv-a", pick, null, false, undefined, "repair");
    assert.deepEqual(record("hv-a"), { fail: 2, pass: 0 }, "counted with no router learning, with or without an agent");
    hives.judged("hv-a", pick, "ag1", false, undefined, "first", true);
    assert.deepEqual(record("hv-a"), { fail: 2, pass: 0 }, "a failed look after a provider limit is not counted");
    hives.judged("hv-a", pick, "ag1", true, undefined, "first", true);
    assert.deepEqual(record("hv-a"), { fail: 2, pass: 1 }, "a worktree the limit cut short that passes is a pass");
    hives.stops.add("hv-a");
    hives.judged("hv-a", pick, "ag1", false);
    assert.deepEqual(record("hv-a"), { fail: 2, pass: 1 }, "nothing is recorded once Stop was pressed");
    hives.judged("hv-gone", pick, "ag1", false);
    assert.equal(hives.laneRecord.has("hv-gone"), false, "a worker winding down after its swarm ended leaves no record behind");
    console.log("ok: judged counts real verdicts only, with or without learning, and never after Stop or the swarm's end");
  }
} finally {
  resetExhausted();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // Windows may hold a worktree's files a moment longer; the temp folder is cleaned later.
  }
}

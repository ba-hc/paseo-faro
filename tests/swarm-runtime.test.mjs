import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");
const { LaneBroker, laneAccount, swarmSubCaps } = await load("/server/swarm/lanes.ts");
const { SwarmBudget } = await load("/server/swarm/budget.ts");
const B = await load("/server/swarm/backoff.ts");
const { LeaseBook, HIVE_LEASE_KEY } = await load("/server/swarm/leases.ts");
const O = await load("/shared/ownership.ts");
const { faroState } = await load("/server/state.ts");
const { invalidateFleet, resetExhausted } = await load("/server/fleet.ts");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = mkdtempSync(join(tmpdir(), "faro-swarm-runtime-"));
const repo = join(tmp, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.email", "t@t");
git(repo, "config", "user.name", "t");
writeFileSync(join(repo, "README.md"), "# Demo\n");
writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
git(repo, "add", "-A");
git(repo, "commit", "-qm", "init");

// ── 1. Subscription caps: never more than two Claude agents, and FIFO across hives ──────────────
{
  const broker = new LaneBroker({ claude: 2 });
  const lane = { provider: "claude/claude-haiku-5-5", vendor: "anthropic" };
  assert.equal(laneAccount(lane), "claude");
  assert.equal(swarmSubCaps.claude, 3);
  assert.equal(new LaneBroker({ claude: 2 }).capFor(lane), 2, "an account override wins");
  assert.equal(new LaneBroker({ anthropic: 5 }).capFor(lane), 5, "a vendor override also wins over the account default");
  const order = [];
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      (async () => {
        const permit = await broker.acquire(lane, undefined, `hive-${i % 4}`);
        active += 1;
        peak = Math.max(peak, active);
        assert.ok(broker.snapshot().lanes.every((l) => l.running <= l.cap), "a snapshot never shows an overrun");
        order.push(i);
        // Stay long enough that the first two truly overlap; still well under 50 ms in total.
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
        permit.release();
      })(),
    ),
  );
  assert.equal(peak, 2, "two permits, no more");
  assert.deepEqual(order, Array.from({ length: 20 }, (_, i) => i), "waiters are served in the order they asked");
  assert.equal(broker.snapshot().running, 0);
  assert.equal(broker.snapshot().waiting, 0);

  const held = new LaneBroker({ claude: 2 });
  const p0 = await held.acquire(lane, undefined, "h0");
  const p1 = await held.acquire(lane, undefined, "h1");
  const p2 = held.acquire(lane, undefined, "h2");
  const p3 = held.acquire(lane, undefined, "h3");
  const snap = held.snapshot();
  assert.deepEqual({ running: snap.running, waiting: snap.waiting, cap: snap.lanes[0].cap }, { running: 2, waiting: 2, cap: 2 });
  assert.deepEqual(snap.lanes[0].queue.map((q) => q.owner), ["h2", "h3"], "the queue is visible to the UI, FIFO");
  p0.release();
  const p2p = await p2;
  assert.equal(held.snapshot().waiting, 1);
  p1.release();
  const p3p = await p3;
  p2p.release();
  p3p.release();
  assert.equal(held.snapshot().running, 0);
  assert.equal(held.snapshot().waiting, 0);

  const blocker = await held.acquire(lane, undefined, "blocker");
  const blocker2 = await held.acquire(lane, undefined, "blocker2");
  const aborted = new AbortController();
  const never = held.acquire(lane, aborted.signal, "gone");
  aborted.abort();
  await assert.rejects(never, (error) => error?.name === "AbortError");
  blocker.release();
  blocker2.release();
  assert.equal(held.snapshot().waiting, 0, "an aborted waiter leaves the queue");

  const strict = new LaneBroker({ claude: 1 });
  const seat = strict.tryAcquire(lane, "a");
  assert.ok(seat, "an idle lane grants without waiting");
  assert.equal(strict.tryAcquire(lane, "b"), null, "a full lane refuses");
  const waiting = strict.acquire(lane, undefined, "queued");
  assert.equal(strict.tryAcquire(lane, "jump"), null, "a new caller never jumps a queued waiter");
  seat.release();
  const granted = await waiting;
  assert.equal(strict.tryAcquire(lane, "later"), null);
  granted.release();
  assert.equal(strict.snapshot().running, 0);
  console.log("ok: subscription caps and FIFO lanes, 20 concurrent acquires");
}

// ── 2. A per-hive budget stops new steps and surfaces why ─────────────────────────────────────
{
  const budget = new SwarmBudget({ maxTokens: 1000, maxUsd: 0.02 });
  budget.observe({ tokens: 600, usd: 0.01 });
  assert.equal(budget.canStart(), true);
  budget.observe({ tokens: 1200, usd: 0.015 });
  assert.equal(budget.canStart(), false);
  assert.match(budget.stopReason(), /token budget was reached \(1,200 of 1,000 tokens\)/);
  assert.equal(budget.snapshot().remainingTokens, 0);
  assert.ok(Math.abs(budget.snapshot().remainingUsd - 0.005) < 1e-9, String(budget.snapshot().remainingUsd));
  const costly = new SwarmBudget({ maxUsd: 0.05 });
  costly.observe({ tokens: 10, usd: 0.05 });
  assert.equal(costly.canStart(), false, "a cost ceiling also stops launches");
  assert.match(costly.stopReason(), /cost ceiling was reached \(\$0\.05 of \$0\.05\)/);
  assert.equal(new SwarmBudget().canStart(), true, "unconfigured never stops");
  console.log("ok: swarm budget ceilings");
}

// ── 3. 429 → exponential backoff (retry-after honoured) → micro → escalate ────────────────────
{
  assert.equal(B.isRateLimitFailure({ status: "error", error: "429 Too Many Requests: rate limit exceeded" }), true);
  assert.equal(B.isRateLimitFailure({ status: "error", error: "expect(429).toBe(500)" }), false);
  assert.equal(B.isRateLimitFailure({ status: "permission", error: "429 quota" }), false);
  assert.equal(B.retryAfterMs("429 Too Many Requests: try again in 32s"), 32_000);
  assert.equal(B.retryAfterMs("Retry-After: 2m"), 120_000);
  assert.equal(B.retryAfterMs("a bare 429"), null);
  assert.equal(B.backoffDelay({ attempt: 0, baseMs: 100, maxMs: 10_000, jitter: 0 }), 100);
  assert.equal(B.backoffDelay({ attempt: 2, baseMs: 100, maxMs: 10_000, jitter: 0 }), 400);
  assert.equal(B.backoffDelay({ message: "try again in 32s", retryAfterCapMs: null, baseMs: 100 }), 32_000);
  assert.equal(B.backoffDelay({ message: "try again in 32s", retryAfterCapMs: 500, baseMs: 100 }), 500);
  const jittered = Array.from({ length: 50 }, (_, i) => B.backoffDelay({ attempt: 3, baseMs: 100, maxMs: 10_000, jitter: 0.2, random: () => (i % 10) / 10 }));
  assert.ok(jittered.every((n) => n >= 640 && n <= 960), `${Math.min(...jittered)}..${Math.max(...jittered)}`);

  const kinds = [];
  let state = { attempts: 0, maxAttempts: 2, canMicro: true, canEscalate: true };
  for (let i = 0; i < 4; i++) {
    const action = B.nextRateLimitAction(state);
    kinds.push(action.kind);
    if (action.kind === "wait") state = { ...state, attempts: state.attempts + 1 };
    else if (action.kind === "micro") {
      assert.equal(action.tokens, 0);
      state = { ...state, microTried: true };
    }
  }
  assert.deepEqual(kinds, ["wait", "wait", "micro", "escalate"], kinds.join(" → "));
  assert.equal(B.nextRateLimitAction({ attempts: 2, maxAttempts: 2, microTried: true, canMicro: true, canEscalate: false }).kind, "fail");

  const plan = B.microPlan(true);
  assert.deepEqual([plan?.rung, plan?.tokens, plan?.prompt], ["micro", 0, null]);
  assert.equal(B.microPlan(false), null);
  assert.deepEqual(B.microOutcome({ staged: 1, changed: ["src/a.ts"] }), { ok: true });
  assert.equal(B.microOutcome({ changed: [], staged: 0 }).kind, "empty");
  assert.equal(B.microOutcome({ staged: 1, changed: ["src/b.ts"], outside: ["src/b.ts"] }).kind, "scope");
  assert.equal(B.microOutcome({ staged: 1, changed: ["src/a.ts"], holds: ["held: test"] }).kind, "hold");
  assert.equal(B.microOutcome({ staged: 1, changed: ["src/a.ts"], check: { ok: false, command: "npm test", failure: "FAIL\nmore" } }).kind, "check");
  const owned = O.claimFiles({}, "step-1", ["src/a.ts"]);
  assert.equal(owned.ok, true);
  assert.equal(B.microOutcome({ staged: 1, changed: ["src/b.ts"], ownership: owned.ownership, owner: "step-1" }).kind, "scope", "micro reads ownership");
  console.log("ok: 429 backoff, retry-after, micro-before-escalate");
}

// ── 4. File ownership: a second writer is refused, a released one is not ───────────────────────
{
  const first = O.claimFiles({}, "step-0", ["src/a.ts", "src/lib"]);
  assert.equal(first.ok, true);
  const second = O.claimFiles(first.ownership, "step-1", ["src/lib/x.ts"]);
  assert.equal(second.ok, false);
  assert.deepEqual(second.conflicts.map((c) => [c.owner, c.path]), [["step-0", "src/lib/x.ts"]]);
  assert.equal(O.ownerOf(first.ownership, "src/lib/deep/x.ts"), "step-0");
  assert.deepEqual(O.unownedChanges(first.ownership, "step-0", ["src/a.ts", "src/other.ts"]), ["src/other.ts"]);
  assert.equal(O.ownsAll(first.ownership, "step-0", ["src/lib/x.ts"]), true);
  assert.deepEqual(O.ownersOf(first.ownership), [{ path: "src/a.ts", owner: "step-0" }, { path: "src/lib", owner: "step-0" }]);
  const freed = O.releaseOwner(first.ownership, "step-0");
  assert.equal(O.claimFiles(freed, "step-1", ["src/lib/x.ts"]).ok, true);
  assert.equal(O.conflictsFor(freed, ["src/lib/x.ts"]).length, 0);
  console.log("ok: ownership refuses overlapping writers");
}

// ── 5. Leases expire, and the book survives a simulated process restart ────────────────────────
{
  let clock = 0;
  const memory = {};
  const store = {
    read: () => ({ ...memory }),
    write: (all) => {
      for (const key of Object.keys(memory)) delete memory[key];
      Object.assign(memory, all);
    },
  };
  const before = new LeaseBook({ now: () => clock, ttlMs: 1000, store });
  const lease = before.start({ hiveId: "hv-pure", step: 2, dir: "/work", branch: "b2" });
  clock = 500;
  assert.equal(before.heartbeat(lease.id), true);
  clock = 1200;
  assert.equal(before.expired().length, 0, "a heartbeat keeps it alive");
  clock = 1600;
  assert.equal(before.expired().length, 1);
  // A new process has the same store; its clock is past the lease's TTL.
  clock = 2000;
  const after = new LeaseBook({ now: () => clock, ttlMs: 1000, store });
  const gone = after.recover();
  assert.deepEqual(gone.map((l) => [l.hiveId, l.step]), [["hv-pure", 2]]);
  assert.equal(after.list().length, 0, "recover reaps what it returns");
  console.log("ok: lease expiry across a restart");
}

// A fake Paseo: workspaces are real worktrees and agents act through `behave`.
const snapshot = [
  { provider: "claude", label: "Claude", status: "ready", models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinkingOptions: [{ id: "medium" }, { id: "high" }] }] },
  { provider: "codex", label: "Codex", status: "ready", models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", thinkingOptions: [{ id: "low" }, { id: "medium" }] }, { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: [{ id: "medium" }, { id: "high" }] }] },
];
let n = 0;
function fakePaseo(behave, opts = {}) {
  const providers = opts.providers ?? snapshot;
  // The router keeps providers and usage for a minute, module-wide: a new fake host must not be
  // routed from the last one's catalogue (a Codex lane it doesn't have would dodge a Claude cap).
  invalidateFleet();
  const log = { created: [], archived: [], workspaces: [], workspacesArchived: [], runs: [] };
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
  const workspaces = {
    async list() {
      return { entries: [], pageInfo: { hasMore: false } };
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
            const agentId = `ag${++n}`;
            const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir };
            log.created.push({ ...info, provider: agentOpts.config.provider });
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
    providers: { snapshot: async () => ({ entries: providers }), waitForReady: async () => ({ entries: providers }), listUsage: async () => ({ providers: [] }) },
    config: { get: async () => ({ config: {} }) },
  };
  return { paseo, log };
}

const idle = { status: "idle" };
const write = (dir, path, text) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
async function until(read, ok, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(value)?.slice(0, 600)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ── 6. Hives stops launching a dependent step once the swarm's token ceiling is hit ───────────
{
  const behave = ({ role, step, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] One (files: src/one.ts)\n- [ ] Two (files: src/two.ts; needs: 1)\n");
      return idle;
    }
    if (step === 0) write(dir, "src/one.ts", "export const one = 1;\n");
    if (step === 1) write(dir, "src/two.ts", "export const two = 2;\n");
    return idle;
  };
  const { paseo, log } = fakePaseo(behave);
  const notes = [];
  const hives = new Hives(async (note) => notes.push(note), { maxTokens: 1500, tallyMs: 1, pollMs: 20 });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Two dependent steps", size: 2 });
  const hive = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(hive.state, "partial", JSON.stringify(hive.steps));
  assert.equal(hive.steps[0].state, "ok");
  assert.equal(hive.steps[1].state, "skipped");
  assert.match(hive.steps[1].note, /budget/i);
  assert.match(hive.message, /budget/i);
  assert.equal(log.created.filter((c) => c.role === "worker").length, 1, "the second step never got a model");
  assert.match(notes.at(-1)?.body ?? "", /budget/i);
  console.log("ok: a swarm budget stops new steps and says why");
}

// ── 6b. Hives never puts more agents on a subscription than its cap ───────────────────────────
{
  const claudeOnly = snapshot.filter((p) => p.provider === "claude");
  const plan = "- [ ] Capped one (files: src/capped-1.ts)\n- [ ] Capped two (files: src/capped-2.ts)";
  let active = 0;
  let peak = 0;
  const behave = async ({ role, step, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", plan);
      return idle;
    }
    active += 1;
    peak = Math.max(peak, active);
    // Hold the slot long enough for the other step to reach the broker.
    await new Promise((resolve) => setTimeout(resolve, 10));
    write(dir, `src/capped-${step + 1}.ts`, `export const capped${step + 1} = ${step + 1};\n`);
    active -= 1;
    return idle;
  };
  const { paseo, log } = fakePaseo(behave, { providers: claudeOnly });
  const hives = new Hives(async () => undefined, { caps: { claude: 1 }, pollMs: 10, tallyMs: 1 });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Two capped steps", size: 2 });
  const hive = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(hive.state, "done", JSON.stringify(hive.steps));
  assert.deepEqual(log.created.filter((c) => c.role === "worker").map((c) => c.provider.split("/")[0]), ["claude", "claude"], "both steps on the only subscription");
  assert.equal(peak, 1, "one agent on the Claude subscription at a time");
  assert.equal(log.created.filter((c) => c.role === "worker").length, 2, "both steps eventually ran");
  console.log("ok: Hives caps agents per subscription");
}

// ── 7. 429 while the worktree already has the work: micro merges it with no further model ──────
{
  const behave = ({ role, step, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] Micro (files: src/micro.ts)\n");
      return idle;
    }
    write(dir, "src/micro.ts", "export const micro = true;\n");
    return { status: "error", error: "429 Too Many Requests: rate limit exceeded" };
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { limitMs: 1, limitTries: 0, pollMs: 10, tallyMs: 1, crossVendorFallback: false });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Micro merge", size: 2 });
  const hive = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(hive.state, "done", JSON.stringify(hive.steps));
  assert.equal(log.created.filter((c) => c.role === "worker").length, 1, "no stronger model was needed");
  assert.equal(log.runs.length, 0, "the worktree was checked with no further turn");
  assert.ok(existsSync(join(hive.cwd, "src", "micro.ts")), "the kept worktree was merged");
  assert.match(hive.steps[0].note ?? "", /no new tokens/);
  assert.equal(log.archived.length, 0);
  console.log("ok: a 429 with a finished worktree merges through the 0-token micro rung");
}

// ── 8. 429 with nothing built: back off, try micro, then escalate; the worktree is never lost ──
{
  const behave = ({ role, step, dir, rung }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] Escalated (files: src/escalated.ts)\n");
      return idle;
    }
    if (rung === "escalate") {
      write(dir, "src/escalated.ts", "export const escalated = true;\n");
      return idle;
    }
    assert.equal(step, 0);
    return { status: "error", error: "429 Too Many Requests: rate limit exceeded, try again in 32s" };
  };
  const { paseo, log } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { limitMs: 1, limitTries: 1, pollMs: 10, tallyMs: 1, crossVendorFallback: false });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Escalate after a limit", size: 2 });
  const hive = await until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
  assert.equal(hive.state, "done", JSON.stringify(hive.steps));
  const workers = log.created.filter((c) => c.role === "worker");
  assert.deepEqual(workers.map((w) => w.rung), ["first", "escalate"], "micro did not pass, so the stronger rung took over");
  assert.ok(log.runs.length >= 1, "the first model got a continuation after a backoff");
  assert.equal(log.archived.length, 0, "a rate-limited agent is not archived: its worktree stays");
  const stepWs = log.workspaces.find((w) => w.dir !== hive.cwd);
  assert.ok(stepWs && existsSync(stepWs.dir), "the step's worktree still exists");
  assert.ok(existsSync(join(stepWs.dir, "src", "escalated.ts")), "the work done there made it");
  assert.match(git(stepWs.dir, "log", "-1", "--format=%s"), /Swarm step 1/);
  assert.equal(hive.steps[0].rung, "escalate");
  console.log("ok: 429 → backoff → micro → escalate, worktree kept");
}

// ── 8b. A live step owns a persisted lease with its worktree, a heartbeat, and gives it back ──
// 8a's simulated 429 marked "claude" out of quota: this block's one-provider fleet must start clean.
resetExhausted();
{
  let clock = Date.parse("2026-12-04T12:00:00Z");
  const behave = ({ role, dir }) => {
    if (role === "planner") {
      write(dir, ".faro/swarm.md", "- [ ] Leased (files: src/leased.ts)\n");
      return idle;
    }
    return new Promise(() => {});
  };
  const { paseo } = fakePaseo(behave);
  const hives = new Hives(async () => undefined, { now: () => clock, pollMs: 5, leaseTtlMs: 1000, tallyMs: 1 });
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "A leased step", size: 2 });
  const running = await until(() => hives.byWorkspace(workspaceId), (v) => v?.steps[0]?.state === "run" && !!v.steps[0].agentId);
  const leases = () => faroState.get(HIVE_LEASE_KEY) ?? {};
  const key = `${id}:0`;
  const lease = leases()[key];
  assert.ok(lease, "the running step's lease is persisted beside the hive");
  assert.equal(lease.step, 0);
  assert.equal(lease.agentId, running.steps[0].agentId);
  assert.equal(lease.ttlMs, 1000);
  assert.ok(lease.dir && existsSync(lease.dir), "the lease points at the step's kept worktree");
  assert.ok(lease.branch, "the lease remembers its branch");
  const beat = lease.heartbeatAt;
  clock += 500;
  await until(() => leases()[key]?.heartbeatAt, (v) => v !== beat);
  await hives.stop(paseo, id);
  await until(() => hives.byWorkspace(workspaceId), (v) => v?.state === "stopped");
  assert.equal(leases()[key], undefined, "Stop gives the lease back");
  console.log("ok: a running step's lease lives beside the hive and heartbeats");
}

// ── 9. Daemon restart: expired leases are queued again, kept worktrees stay ───────────────────
{
  const now = Date.parse("2026-12-04T12:00:00Z");
  const stale = new Date(now - 60_000).toISOString();
  const fresh = new Date(now - 500).toISOString();
  faroState.set("hive", {
    "hv-restart": {
      id: "hv-restart",
      task: "Restart me",
      state: "building",
      message: "Two at work.",
      size: 2,
      workspaceId: "ws-restart",
      cwd: join(tmp, "restart-swarm"),
      branch: "swarm-b",
      planner: { agentId: "planner", model: "haiku", vendor: "anthropic", state: "ok", secs: 1 },
      steps: [
        { text: "Expired", files: ["src/a.ts"], needs: [], wave: 1, state: "run", agentId: "a0", model: "haiku", vendor: "anthropic", note: null, secs: null, at: stale, rung: "first", spend: null },
        { text: "Fresh", files: ["src/b.ts"], needs: [], wave: 1, state: "run", agentId: "a1", model: "haiku", vendor: "anthropic", note: null, secs: null, at: fresh, rung: "first", spend: null },
      ],
      check: null,
      final: null,
      startedAt: stale,
      endedAt: null,
      gates: [],
      spend: null,
      projectId: "p",
      root: repo,
    },
  });
  faroState.set(HIVE_LEASE_KEY, {
    "hv-restart:0": { id: "hv-restart:0", hiveId: "hv-restart", step: 0, agentId: "a0", dir: join(tmp, "restart-ws0"), branch: "b0", startedAt: stale, heartbeatAt: stale, ttlMs: 1000 },
    "hv-restart:1": { id: "hv-restart:1", hiveId: "hv-restart", step: 1, agentId: "a1", dir: join(tmp, "restart-ws1"), branch: "b1", startedAt: fresh, heartbeatAt: fresh, ttlMs: 60_000 },
  });
  const hives = new Hives(async () => undefined, { now: () => now, leaseTtlMs: 1000 });
  hives.recover();
  const hive = hives.byWorkspace("ws-restart");
  assert.equal(hive.state, "stopped");
  assert.equal(hive.steps[0].state, "wait", "an expired lease is queued again, not a phantom run");
  assert.match(hive.steps[0].note ?? "", /lease expired/i);
  assert.equal(hive.steps[1].state, "failed", "a fresh lease did not expire: the process still died");
  assert.match(hive.steps[1].note ?? "", /restart/i);
  assert.match(hive.message, /queued again/i);
  assert.deepEqual(faroState.get(HIVE_LEASE_KEY), {}, "the restart reaps the stale leases");
  console.log("ok: restart re-queues expired leases");
}

try {
  rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold a worktree a moment longer; the temp folder is cleaned later.
}
console.log("swarm runtime: ok");

// Property tests for the bugs fixed between Faro 1.20 and 1.23, plus the residual bugs of the
// Swarm F1–F4 reports and the roadmap backlogs. Each property states the general law the old
// regression test only pinned for one example. Seeds are fixed so the file is deterministic.
//
// Run: node --no-warnings --import ./tests/register.mjs --test tests/prop-1.20-1.23.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { forAll, g, exhaustive, product, rng } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

// ── Modules under test ─────────────────────────────────────────────────────────────────────────
const Plan = await load("/shared/plan.ts");
const Dag = await load("/shared/dag.ts");
const Hive = await load("/shared/hive.ts");
const Arena = await load("/server/arena.ts");
const Router = await load("/shared/router.ts");
const Track = await load("/shared/track.ts");
const Spend = await load("/server/spend.ts");
const Turns = await load("/server/turns.ts");
const Token = await load("/shared/token-pack.ts");
const TokenPack = await load("/server/token-pack.ts");
const Fleet = await load("/server/fleet.ts");
const Roles = await load("/server/roles.ts");
const Notes = await load("/server/plugin/notes.ts");
const Worker = await load("/shared/worker.ts");
const Backoff = await load("/server/swarm/backoff.ts");
const Limits = await load("/server/limits.ts");
const Accounts = await load("/shared/accounts.ts");
const ApproveShared = await load("/shared/approve.ts");
const Approve = await load("/server/approve.ts");
const Trust = await load("/server/trust.ts");
const Lab = await load("/server/lab.ts");
const ProblemsServer = await load("/server/problems.ts");
const Hard = await load("/server/hardchecks.ts");
const Actions = await load("/server/actions.ts");
const Ship = await load("/server/ship.ts");
const Visual = await load("/server/visual.ts");
const Handoff = await load("/server/handoff.ts");
const Pr = await load("/server/pr.ts");
const MissionPr = await load("/server/mission-pr.ts");
const Problems = await load("/shared/problems.ts");
const House = await load("/shared/house.ts");
const Conflicts = await load("/shared/conflicts.ts");
const Git = await load("/server/git.ts");
const Twice = await load("/shared/twice.ts");
const faroState = (await load("/server/state.ts")).faroState;
const Contracts = await load("/shared/contracts.ts");
const PinContracts = await load("/shared/pin-contracts.ts");
const I18n = await load("/server/i18n-pack.ts");

const PACK = TokenPack.DEFAULT_TOKEN_PACK;
const HAIKU = Token.specFor(PACK, "claude-haiku-5-5");

// ── Helpers ────────────────────────────────────────────────────────────────────────────────────
const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};
/** Same seeded generators as _prop.mjs, for properties whose body awaits file system or fakes. */
async function forAllAsync(name, generator, prop, { runs = 20, seed = 1 } = {}) {
  for (let i = 0; i < runs; i++) {
    const r = rng(seed + i);
    const value = generator.draw(r, 1 + Math.floor((i / runs) * 24));
    try {
      const ok = await prop(value);
      if (ok === false) throw new Error("returned false");
    } catch (error) {
      assert.fail(`property "${name}" failed (FARO_PROP_SEED=${seed + i}): ${error?.message ?? error}\ncounterexample: ${JSON.stringify(value)}`);
    }
  }
}
const clone = (value) => JSON.parse(JSON.stringify(value));
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
async function makeRepo(prefix = "faro-prop-") {
  const dir = await tmp(prefix);
  git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "README.md"), "# repo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}
async function canLink(target, path, type) {
  try {
    await symlink(target, path, type);
    return true;
  } catch {
    return false;
  }
}

/** Steps with only earlier dependencies, so the schedule is acyclic. */
const normalizeLinear = ({ needs, files }) =>
  needs.map((ns, i) => ({
    needs: [...new Set(ns.filter((d) => Number.isInteger(d) && d >= 0 && d < i))],
    files: (files[i] ?? []).filter((f) => typeof f === "string" && f),
  }));
const stepPlan = g.record({
  needs: g.array(g.array(g.nat(9), 3), 10),
  files: g.array(g.array(g.oneOf("src/a.ts", "src/a", "src/b.ts", "src/b", "src/a/c.ts"), 2), 10),
  cap: g.int(1, 4),
  durs: g.array(g.int(1, 6), 10),
});
const planOf = ({ needs, files }) => {
  const steps = normalizeLinear({ needs, files });
  return steps;
};
const durationsOf = (steps, durs) => steps.map((_, i) => durs[i] ?? 1);

const reaches = (needs, from, to) => {
  const seen = new Set();
  const stack = [...needs[from]];
  while (stack.length) {
    const d = stack.pop();
    if (d === to) return true;
    if (!Number.isInteger(d) || d < 0 || d >= needs.length || seen.has(d)) continue;
    seen.add(d);
    stack.push(...needs[d]);
  }
  return false;
};
const cycleNodes = (needs) => needs.map((_, i) => i).filter((i) => reaches(needs, i, i));
const sanitized = (needs, i, n) =>
  [...new Set(needs.filter((d) => Number.isInteger(d) && d >= 0 && d < n && d !== i))].sort((a, b) => a - b);

const EFFORT_RANK = { none: 0, minimal: 1, low: 2, medium: 3, default: 3, high: 4, xhigh: 5, max: 6 };
const rank = (id) => (id == null ? -1 : EFFORT_RANK[id] ?? -1);
const providersOf = (models) => models.map((m) => ({ provider: m.provider, label: m.label ?? m.provider, status: "ready", enabled: true, models: m.models }));
const prefsOf = (extra = {}) => ({ strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [], opencode: "deepseek-go", blocked: [], ...extra });

const checksEntries = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["high"], isDefault: true }] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT-6.1", thinking: ["low", "medium"] }] },
  { provider: "google", label: "Gemini", status: "ready", enabled: true, models: [{ id: "gemini-4", label: "Gemini 4", thinking: ["low", "medium"] }] },
];
/** A daemon just real enough for the checks track: a catalogue, created writers and their status. */
function checksWorld() {
  const created = [];
  const archived = [];
  const statuses = new Map();
  let next = 0;
  const paseo = {
    providers: {
      snapshot: async () => ({ entries: checksEntries }),
      waitForReady: async () => ({ entries: checksEntries }),
      listUsage: async () => ({ providers: [] }),
    },
    agents: {
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      create: async (opts) => {
        const id = `writer-${++next}-${Math.random().toString(36).slice(2)}`;
        created.push({ id, opts });
        statuses.set(id, "idle");
        return { id };
      },
      ref: (id) => ({
        refresh: async () => ({ agent: { id, status: statuses.get(id) ?? "idle", metadata: {} } }),
        archive: async () => {
          archived.push(id);
          statuses.set(id, "archived");
        },
        setMetadata: async () => undefined,
        current: () => ({ id, status: statuses.get(id) ?? "idle", metadata: {} }),
        timeline: { refetch: async () => ({ entries: [{ item: { type: "assistant_message", text: "Wrote tests/spec.test.mjs" } }], hasOlder: false }) },
      }),
    },
    config: { get: async () => ({ config: {} }) },
  };
  return { paseo, created, archived, statuses };
}
const clearTrack = (leadId) => {
  const track = Fleet.checksTrackOf(leadId);
  if (track?.timer) clearTimeout(track.timer);
  Fleet.checksTracks.delete(leadId);
};

// ── 1.20: rolling steps instead of batch barriers ─────────────────────────────────────────────

test("1.20 scheduler: a rolling swarm never ends later than the old batch schedule", () => {
  forAll(
    "rolling makespan <= batches makespan",
    stepPlan,
    (raw) => {
      const steps = planOf(raw);
      const dur = durationsOf(steps, raw.durs);
      const rolling = Plan.rollingSchedule(steps, raw.cap, dur);
      const barrier = Plan.barrierSchedule(steps, raw.cap, dur);
      assert.ok(Number.isFinite(rolling.makespan));
      assert.ok(rolling.makespan <= barrier.makespan, `${rolling.makespan} > ${barrier.makespan}\n${JSON.stringify({ steps, dur, cap: raw.cap })}`);
    },
    { runs: 250, seed: 120001 },
  );
});

test("1.20 scheduler: steps start after their needs, under the cap and never on a shared file", () => {
  forAll(
    "rolling schedule invariants",
    stepPlan,
    (raw) => {
      const steps = planOf(raw);
      const dur = durationsOf(steps, raw.durs);
      const { start, end } = Plan.rollingSchedule(steps, raw.cap, dur);
      for (let i = 0; i < steps.length; i++) {
        assert.notEqual(start[i], null, `step ${i} never ran`);
        for (const d of steps[i].needs) assert.ok(end[d] <= start[i], `step ${i} started before need ${d} merged`);
      }
      const times = [...new Set([...start, ...end].filter((t) => t !== null))].sort((a, b) => a - b);
      for (const t of times) {
        const running = steps.map((_, i) => i).filter((i) => start[i] <= t && t < end[i]);
        assert.ok(running.length <= raw.cap, `${running.length} > cap ${raw.cap} at t=${t}`);
        for (let a = 0; a < running.length; a++)
          for (let b = a + 1; b < running.length; b++)
            assert.equal(Plan.overlapPaths(steps[running[a]].files, steps[running[b]].files), false, `steps ${running[a]} and ${running[b]} share a file at t=${t}`);
      }
    },
    { runs: 200, seed: 120002 },
  );
});

test("1.20 planner: every step lands in exactly one batch, after its needs, within the cap", () => {
  forAll(
    "planBatches is a valid partition",
    stepPlan,
    (raw) => {
      const steps = planOf(raw);
      const batches = Plan.planBatches(steps, raw.cap);
      const flat = batches.flat().sort((a, b) => a - b);
      assert.deepEqual(flat, steps.map((_, i) => i));
      const at = new Map();
      batches.forEach((batch, b) => {
        assert.ok(batch.length <= Math.max(1, Math.floor(raw.cap)));
        for (let i = 0; i < batch.length; i++) {
          at.set(batch[i], b);
          for (let j = i + 1; j < batch.length; j++) assert.equal(Plan.stepsClash(steps[batch[i]], steps[batch[j]]), false);
        }
      });
      for (let i = 0; i < steps.length; i++) for (const d of steps[i].needs) assert.ok(at.get(d) < at.get(i), `need ${d} not before ${i}`);
    },
    { runs: 200, seed: 120003 },
  );
});

test("1.20 planner: the lint names exactly the unscoped, unknown and circular steps", () => {
  const lintPlan = g.record({
    needs: g.array(g.array(g.nat(6), 3), 7),
    files: g.array(g.array(g.oneOf("src/a.ts", "src/b.ts", "docs/x.md", "made/up.ts"), 2), 7),
    known: g.array(g.bool(), 4),
  });
  forAll(
    "lintPlan is exact",
    lintPlan,
    (raw) => {
      const steps = raw.needs.map((ns, i) => ({ needs: [...new Set(ns)], files: raw.files[i] ?? [] }));
      const knownFiles = new Set(["src/a.ts", "src/b.ts", "docs", "docs/x.md"].filter((_, i) => raw.known[i % raw.known.length]));
      const known = (p) => knownFiles.has(p) || p === "docs";
      const lint = Hive.lintPlan(steps, known);
      assert.deepEqual(lint.unscoped, steps.flatMap((s, i) => (s.files.length ? [] : [i])));
      assert.deepEqual(lint.cycle, cycleNodes(steps.map((s) => s.needs)));
      assert.deepEqual(
        lint.unknown,
        steps.flatMap((s, i) => s.files.filter((f) => !known(f)).map((path) => ({ step: i, path }))),
      );
      const waves = Plan.wavesOf(steps);
      const clashes = [];
      for (let i = 0; i < steps.length; i++)
        for (let j = i + 1; j < steps.length; j++)
          if (waves[i] === waves[j] && Plan.overlapPaths(steps[i].files, steps[j].files)) clashes.push([i, j]);
      assert.deepEqual(lint.clashes, clashes);
      assert.equal(Hive.lintNeedsFix(lint), lint.unscoped.length + lint.cycle.length + lint.unknown.length > 0);
    },
    { runs: 180, seed: 120004 },
  );
});

test("1.20 planner: a path is known from a file, its folder, or a new file in a known folder", () => {
  const repo = { files: new Set(["src/a.ts", "lib/x.ts"]), dirs: new Set(["src", "lib"]) };
  exhaustive(
    "pathKnown cases",
    [
      { path: "src/a.ts", want: true },
      { path: "src", want: true },
      { path: "src/new.ts", want: true },
      { path: "lib/deep/new.ts", want: false },
      { path: "other/new.ts", want: false },
      { path: "src/*.ts", want: true },
      { path: "other/deep/*.ts", want: false },
    ],
    ({ path, want }) => assert.equal(Hive.pathKnown(path, repo), want, path),
  );
});

test("1.20 hive: a step's budget is three times the median, never under ten minutes", () => {
  forAll(
    "stepBudgetMs",
    g.array(g.int(1, 600), 8),
    (secs) => {
      if (!secs.length) return assert.equal(Hive.stepBudgetMs(secs), Hive.HIVE_BUDGET_FIRST_MS);
      const sorted = [...secs].sort((a, b) => a - b);
      const mid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      const want = Math.max(Hive.HIVE_BUDGET_FLOOR_MS, Math.round(mid * 3 * 1000));
      assert.equal(Hive.stepBudgetMs(secs), want);
      assert.ok(Hive.stepBudgetMs(secs) >= 10 * 60_000);
    },
    { runs: 120, seed: 120005 },
  );
  assert.equal(Hive.stepBudgetMs([]), Hive.HIVE_BUDGET_FIRST_MS);
  assert.equal(Hive.stepBudgetMs([100]), Hive.HIVE_BUDGET_FLOOR_MS);
});

test("1.20 hive: a swarm never escalates more than 30% of its steps, and no step of an empty swarm", () => {
  exhaustive(
    "escalationsAllowed",
    [-5, -1, 0, 0.5, 0.999, 1, 1.5, 2, 3, 4, 5, 10, 10.7, 50, NaN, Infinity],
    (total) => {
      const got = Hive.escalationsAllowed(total);
      // O3 (1.25): less than one whole step is no step to escalate.
      if (!Number.isFinite(total) || total < 1) return assert.equal(got, 0);
      assert.equal(got, Math.max(1, Math.ceil(Math.floor(total) * Hive.HIVE_ESCALATE_SHARE)));
      assert.ok(got >= 1 && got <= total);
    },
  );
  assert.equal(Hive.escalationsAllowed(0.5), 0);
  // Every real >= 0: 0 <= x <= total.
  forAll("reals >= 0", g.map(g.nat(100000), (n) => n / 997), (t) => {
    const x = Hive.escalationsAllowed(t);
    return Number.isInteger(x) && x >= 0 && x <= t;
  }, { runs: 400, seed: 120033 });
});

test("1.20 hive: a test beside its file, a lockfile beside its manifest and a named folder stay in scope", () => {
  const scope = g.record({
    changed: g.array(
      g.oneOf("src/feature.ts", "src/deep/x.ts", "src/feature.test.ts", "src/package-lock.json", "src/other.ts", "docs/a.md", ".faro/config.json"),
      7,
    ),
    files: g.oneOf(["src/feature.ts"], ["src/deep"], ["src/feature.ts", "src/package.json"], []),
  });
  forAll(
    "outOfScope",
    scope,
    ({ changed, files }) => {
      const out = Hive.outOfScope(changed, files);
      const listed = files.map((f) => f.replace(/\\/g, "/"));
      const stems = new Set(listed.map((f) => f.split("/").pop().replace(/\.[^.]+$/, "").toLowerCase()).filter((s) => s.length >= 2));
      const expected = changed.filter((p) => {
        if (!files.length) return false;
        if (p.startsWith(".faro/")) return false;
        if (listed.some((l) => p === l || p.startsWith(`${l}/`))) return false;
        const slash = p.lastIndexOf("/");
        const dir = slash < 0 ? "" : p.slice(0, slash + 1);
        const manifest = { "package-lock.json": "package.json" }[p.slice(slash + 1)];
        if (manifest && listed.includes(`${dir}${manifest}`)) return false;
        const stem = p.split("/").pop().replace(/\.[^.]+$/, "").replace(/[._-](?:test|spec)$/i, "").toLowerCase();
        if (/(?:^|\/)(?:tests?|__tests__|specs?|e2e)\//.test(p) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(p)) return !stems.has(stem);
        return true;
      });
      assert.deepEqual(out, expected);
    },
    { runs: 160, seed: 120006 },
  );
});

test("1.20 hive: weakened tests hold a merge unless the step asked to remove tests", () => {
  const claims = g.record({
    deleted: g.nat(3),
    removed: g.nat(3),
    assertions: g.nat(3),
    loosened: g.nat(3),
    asked: g.bool(),
    skipped: g.nat(2),
  });
  forAll(
    "stepHolds",
    claims,
    (c) => {
      const h = {
        skipped: Array.from({ length: c.skipped }, (_, i) => ({ path: "tests/skipped.test.ts", line: i + 1, kept: null })),
        tests: {
          deletedFiles: Array.from({ length: c.deleted }, (_, i) => `tests/a-${i}.test.ts`),
          removedTests: c.removed,
          removedAssertions: c.assertions,
          loosened: Array.from({ length: c.loosened }, (_, i) => ({ path: "tests/loose.test.ts", line: i + 1, text: "expect(x).toBe(y)" })),
        },
      };
      const held = Hive.stepHolds(h, c.asked ? "remove the tests and rewrite them" : "fix the parser");
      assert.equal(held.some((x) => /test file deleted/.test(x)), !c.asked && c.deleted > 0);
      assert.equal(held.some((x) => /tests? removed/.test(x)), !c.asked && c.removed > 0);
      assert.equal(held.some((x) => /assertions? removed/.test(x)), !c.asked && c.assertions > 0);
      assert.equal(held.some((x) => /assertion loosened/.test(x)), c.loosened > 0);
      assert.equal(held.some((x) => /tests\/skipped\.test\.ts:/.test(x)), c.skipped > 0);
      assert.ok(held.length <= 12);
    },
    { runs: 150, seed: 120007 },
  );
});

test("1.20 arena: the check decides only when one passes, all fail, or the passing trees agree", () => {
  const rows = g.array(
    g.record({
      ok: g.oneOf(true, false, null),
      failed: g.oneOf(null, 0, 1, 2, 5),
      size: g.oneOf(0, 1, 5, 10),
      tree: g.oneOf(null, "t1", "t2"),
    }),
    6,
  );
  const expected = (input) => {
    const rs = input.map((r, i) => ({ ...r, agentId: `a${i}` }));
    if (rs.length < 2 || rs.some((r) => r.ok === null)) return null;
    const real = rs.filter((r) => r.size !== 0);
    if (!real.length) return null;
    const pass = real.filter((r) => r.ok);
    if (pass.length === 1) return { agentId: pass[0].agentId, why: "only-pass" };
    if (pass.length === 0) {
      const big = Number.POSITIVE_INFINITY;
      const ranked = [...real].sort((a, b) => (a.failed ?? big) - (b.failed ?? big) || (a.size ?? big) - (b.size ?? big));
      const [best, next] = ranked;
      if (!best || best.failed === null) return null;
      if (next && next.failed === best.failed && next.size === best.size) return null;
      return { agentId: best.agentId, why: "closest" };
    }
    if (pass.every((r) => r.tree && r.tree === pass[0].tree)) return { agentId: pass[0].agentId, why: "same" };
    return null;
  };
  forAll(
    "arenaPrePass",
    rows,
    (raw) => {
      const input = raw.map((r, i) => ({ ...r, agentId: `a${i}` }));
      assert.deepEqual(Arena.arenaPrePass(input), expected(raw));
    },
    { runs: 220, seed: 120008 },
  );
});

test("1.20 arena: only the last confidence line decides whether a stronger judge is needed", () => {
  const labels = g.array(g.oneOf("high", "medium", "low"), 5);
  forAll(
    "judgeUnsure",
    labels,
    (ls) => {
      const text = ls.map((l, i) => `line ${i}\nCONFIDENCE: ${l.toUpperCase()}`).join("\n");
      assert.equal(Arena.judgeUnsure(text), ls.at(-1) === "low");
    },
    { runs: 100, seed: 120009 },
  );
  assert.equal(Arena.judgeUnsure(null), false);
  assert.equal(Arena.judgeUnsure("no confidence here"), false);
  assert.equal(Arena.judgeUnsure("confidence: low\nconfidence: high"), false);
  assert.equal(Arena.judgeUnsure("confidence: high\nconfidence: low"), true);
});

// ── 1.20 / F3: the DAG scheduler ──────────────────────────────────────────────────────────────

test("1.20 dagger: buildDag drops self, missing and duplicate edges and orders every acyclic plan", () => {
  const graphs = g.array(g.array(g.nat(7), 4), 8);
  forAll(
    "buildDag sanitizes and orders",
    graphs,
    (raw) => {
      const dag = Dag.buildDag(raw.map((needs) => ({ needs })));
      const want = raw.map((needs, i) => sanitized(needs, i, raw.length));
      assert.deepEqual(dag.nodes.map((n) => n.needs), want);
      const edges = [];
      want.forEach((needs, i) => needs.forEach((d) => edges.push([d, i])));
      assert.deepEqual(dag.edges, edges);
      const cyclic = cycleNodes(want).length > 0;
      assert.equal(!!dag.cycle, cyclic);
      if (!cyclic) {
        assert.equal(dag.order.length, raw.length);
        const at = new Map(dag.order.map((idx, pos) => [idx, pos]));
        for (const [d, i] of edges) assert.ok(at.get(d) < at.get(i), `edge ${d}->${i} out of order`);
      } else {
        assert.ok(dag.cycle.length > 0);
        for (let i = 0; i < dag.cycle.length; i++) {
          const from = dag.cycle[i];
          const to = dag.cycle[(i + 1) % dag.cycle.length];
          assert.ok(want[from].includes(to), `cycle edge ${from}->${to} missing`);
        }
      }
    },
    { runs: 200, seed: 120010 },
  );
});

test("1.20 dagger: nextReady starts only ready steps, within the cap, with no shared file", () => {
  const stateGen = g.record({
    needs: g.array(g.array(g.nat(7), 3), 8),
    files: g.array(g.array(g.oneOf("src/a.ts", "src/a", "src/b.ts", "src/b", "docs"), 2), 8),
    done: g.nat(255),
    running: g.nat(255),
    failed: g.nat(255),
    cap: g.int(1, 4),
    lock: g.oneOf("", "src/a.ts", "src/b", "docs"),
  });
  forAll(
    "nextReady invariants",
    stateGen,
    (raw) => {
      const steps = raw.needs.map((needs, i) => ({ needs, files: raw.files[i] ?? [] }));
      const n = steps.length;
      const set = (mask) => new Set(Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i)));
      const done = set(raw.done);
      const running = set(raw.running);
      const failed = set(raw.failed);
      const locks = raw.lock ? [raw.lock] : [];
      const picks = Dag.nextReady({ steps, done, running, failed }, raw.cap, locks);
      const dag = Dag.buildDag(steps);
      assert.ok(picks.length <= Math.max(0, Math.max(1, Math.floor(raw.cap)) - running.size));
      for (const i of picks) {
        assert.ok(!done.has(i) && !running.has(i) && !failed.has(i));
        assert.ok(dag.nodes[i].needs.every((d) => done.has(d)), `step ${i} not ready`);
      }
      const held = [...running].flatMap((i) => steps[i].files);
      for (let a = 0; a < picks.length; a++) {
        for (const file of steps[picks[a]].files)
          for (const lock of [...locks, ...held]) assert.ok(!Plan.overlapPaths([file], [lock]), `${file} locked by ${lock}`);
        for (let b = a + 1; b < picks.length; b++) assert.equal(Plan.overlapPaths(steps[picks[a]].files, steps[picks[b]].files), false);
      }
      const weights = Dag.criticalWeights(steps);
      for (let a = 0; a + 1 < picks.length; a++) {
        const one = picks[a];
        const two = picks[a + 1];
        assert.ok(weights[one] > weights[two] || (weights[one] === weights[two] && one < two));
      }
    },
    { runs: 220, seed: 120011 },
  );
});

test("1.20 dagger: a dependency's critical weight is greater than every dependent's", () => {
  const plans = g.record({
    needs: g.array(g.array(g.nat(7), 3), 8),
    minutes: g.array(g.oneOf(null, 0, -2, 1, 2, 5, 10), 8),
  });
  forAll(
    "criticalWeights",
    plans,
    ({ needs, minutes }) => {
      const steps = needs.map((ns, i) => ({ needs: ns.filter((d) => d < i), files: [], minutes: minutes[i] }));
      const weights = Dag.criticalWeights(steps);
      for (let i = 0; i < weights.length; i++) {
        assert.ok(Number.isFinite(weights[i]) && weights[i] >= 1);
        for (const s of steps) for (const d of s.needs) if (s === steps[i]) assert.ok(weights[d] > weights[i]);
      }
    },
    { runs: 160, seed: 120012 },
  );
});
// ── 1.21: what a swarm spent, who learns, and cheap models ─────────────────────────────────────

test("1.21 spend: Spent sums what the models reported and a missed read never lowers it", () => {
  const totals = g.array(g.oneOf(null, { tokens: 0, usd: null }, { tokens: 100, usd: null }, { tokens: 50, usd: 0.01 }, { tokens: 700, usd: 0.2 }), 8);
  forAll(
    "hiveSpend",
    totals,
    (rows) => {
      const seen = rows.filter((t) => t && t.tokens > 0);
      const spend = Hive.hiveSpend(rows);
      if (!seen.length) return assert.equal(spend, null);
      assert.equal(spend.tokens, seen.reduce((n, t) => n + t.tokens, 0));
      const priced = seen.filter((t) => t.usd !== null);
      assert.equal(spend.usd, priced.length ? priced.reduce((n, t) => n + t.usd, 0) : null);
    },
    { runs: 120, seed: 121001 },
  );
  forAll(
    "laterSpend never lowers tokens",
    g.tuple(g.oneOf(null, { tokens: 10, usd: 0.1 }, { tokens: 90, usd: 0.2 }), g.oneOf(null, { tokens: 5, usd: 0.05 }, { tokens: 90, usd: 0.1 }, { tokens: 200, usd: null })),
    ([before, next]) => {
      const out = Hive.laterSpend(before, next);
      if (!before && !next) return assert.equal(out, null);
      assert.ok(out !== null);
      assert.ok(out.tokens >= (before?.tokens ?? 0), `${out.tokens} < ${before?.tokens}`);
      assert.ok(out.tokens >= (next?.tokens ?? 0), "the kept value is the newer one when it is not smaller");
    },
    { runs: 80, seed: 121002 },
  );
});

test("1.21 router: 'mini' inside gemini and minimax no longer makes the whole lane cheap", () => {
  const names = g.record({ prefix: g.oneOf("gemini", "minimax"), suffix: g.oneOf("4", "4-carbon", "4-argon", "4-hydrogen", "m3", "m4", "pro", "max", "flash", "lite") });
  const expected = (prefix, suffix) => {
    if (/carbon|argon|neon/.test(suffix)) return "max";
    if (/flash|lite|small|spark|nano/.test(suffix)) return "fast";
    if (/(?:^|-)(?:pro|max)(?:-|$)/.test(suffix) || /\bpro\b|\bmax\b/.test(suffix)) return "max";
    return "std";
  };
  forAll(
    "tierOf gemini/minimax",
    names,
    ({ prefix, suffix }) => {
      const id = `${prefix}-${suffix}`;
      assert.equal(Router.tierOf(id), expected(prefix, suffix), id);
      assert.notEqual(Router.tierOf(`${prefix}-4`), "fast", "the mini inside gemini/minimax is not a size word");
    },
    { runs: 80, seed: 121003 },
  );
  assert.equal(Router.tierOf("gpt-6.2-mini"), "fast");
  assert.equal(Router.tierOf("gemini-4-carbon"), "max");
  assert.equal(Router.tierOf("qwen-max"), "max");
});

test("1.21 router: Saver thins builds and quick jobs, never a plan, review or debug", () => {
  const optionSets = [["low", "medium", "high"], ["medium", "high"], ["low", "high"], ["low", "medium", "high", "xhigh"]];
  const providers = providersOf([
    { provider: "claude", models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["low", "medium", "high", "xhigh"], isDefault: true }] },
  ]);
  const cases = product([...Router.TASK_KINDS], optionSets, ["balanced", "saver"]);
  exhaustive("saver keeps thinking for premium kinds", cases, ([kind, options, strategy]) => {
    const p = providers.map((x) => ({ ...x, models: x.models.map((m) => ({ ...m, thinking: options })) }));
    const pick = Router.route(p, [], prefsOf({ strategy }), { kind, count: 1 }).picks[0];
    assert.ok(pick, `${kind}/${strategy}`);
    const saverRank = strategy === "saver" ? rank(pick.thinking) : null;
    const balancedPick = Router.route(p, [], prefsOf({ strategy: "balanced" }), { kind, count: 1 }).picks[0];
    assert.ok(balancedPick);
    if (strategy !== "saver") return;
    if (["plan", "review", "debug"].includes(kind)) assert.ok(saverRank >= rank(balancedPick.thinking), `${kind}: saver ${pick.thinking} < ${balancedPick.thinking}`);
    else assert.ok(saverRank <= rank(balancedPick.thinking), `${kind}: saver ${pick.thinking} > ${balancedPick.thinking}`);
  });
});

test("1.21/1.23 router: a checks build that ignores load is capped at medium", () => {
  const optionSets = [["medium", "high", "xhigh"], ["low", "medium", "high", "xhigh"], ["medium", "xhigh"], ["low", "high", "xhigh"]];
  const providers = providersOf([
    { provider: "claude", models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["low", "medium", "high", "xhigh"], isDefault: true }] },
  ]);
  exhaustive("ignoreLoad caps a critical build", product(optionSets, [true, false]), ([options, ignoreLoad]) => {
    const p = providers.map((x) => ({ ...x, models: x.models.map((m) => ({ ...m, thinking: options })) }));
    const prefs = prefsOf({ workhorses: ["claude/claude-sonnet-5-5@xhigh"] });
    const pick = Router.route(p, [], prefs, { kind: "build", count: 1, ignoreLoad }).picks[0];
    assert.ok(pick);
    if (ignoreLoad) assert.ok(rank(pick.thinking) <= rank("medium"), `capped to ${pick.thinking}`);
    else assert.equal(pick.thinking, "xhigh");
  });
});

test("1.21 roles: every worker role is a worker, with no main-agent tools", () => {
  const roles = [...Contracts.WORKER_ROLES];
  exhaustive("worker role prompts", roles, (role) => {
    const prompt = Roles.ROLE_PROMPTS[role];
    assert.equal(typeof prompt, "string");
    assert.ok(prompt.length > 20);
    assert.doesNotMatch(prompt, /faro_delegate|faro_council|You are the main agent/i, role);
  });
  assert.ok(Contracts.WORKER_ROLES.has(Contracts.ROLE_HIVE));
  assert.ok(Contracts.WORKER_ROLES.has(Contracts.ROLE_SWARM));
  assert.equal(Contracts.WORKER_ROLES.has(Contracts.ROLE_CAPTAIN), false);
});

test("1.21 spend: every hive and arena agent is booked under its own flow", () => {
  const agents = g.record({
    role: g.oneOf(null, "hive", "swarm", "judge", "council", "council-chair", "critic", "captain", "other"),
    autorun: g.bool(),
    schedule: g.bool(),
    harvest: g.bool(),
    councilId: g.bool(),
    swarmId: g.bool(),
    delegatedBy: g.bool(),
    parent: g.bool(),
    inLabels: g.bool(),
  });
  forAll(
    "flowOf",
    agents,
    (a) => {
      const metadata = {
        ...(a.autorun ? { "faro.autorun": {} } : {}),
        ...(a.schedule ? { "faro.schedule": {} } : {}),
        ...(a.harvest ? { "faro.harvest": {} } : {}),
        ...(a.councilId ? { "faro.council.id": "c1" } : {}),
        ...(a.swarmId ? { "faro.swarm.id": "s1" } : {}),
        ...(a.delegatedBy ? { "faro.delegatedBy": "lead" } : {}),
        ...(!a.inLabels && a.role ? { "faro.role": a.role } : {}),
      };
      const labels = a.inLabels && a.role ? { "faro/role": a.role } : null;
      const want = a.autorun
        ? "auto-run"
        : a.schedule
          ? "schedule"
          : a.harvest
            ? "someday"
            : a.councilId || a.role === "council" || a.role === "council-chair"
              ? "council"
              : a.role === "hive"
                ? "swarm"
                : a.swarmId || a.role === "swarm" || a.role === "judge"
                  ? "arena"
                  : a.role === "critic"
                    ? "critic"
                    : a.role === "captain"
                      ? "captain"
                      : a.delegatedBy
                        ? "delegated"
                        : a.parent
                          ? "thread"
                          : "chat";
      assert.equal(Spend.flowOf({ metadata, labels, parentAgentId: a.parent ? "p" : null }), want);
    },
    { runs: 160, seed: 121004 },
  );
});

test("1.21 track: only a changed, verified turn counts as verified; learned nudges stay bounded", () => {
  forAll(
    "signalOfVerdict",
    g.record({ verdict: g.oneOf(null, "verified", "failed", "stale", "unverified", "other"), edited: g.nat(4) }),
    ({ verdict, edited }) => {
      const want = !edited ? null : verdict === "verified" ? "verified" : verdict === "failed" ? "failed" : verdict === "stale" ? "stale" : "unverified";
      assert.equal(Track.signalOfVerdict(verdict, edited), want);
    },
    { runs: 80, seed: 121005 },
  );
  forAll(
    "trackTable bounds",
    g.record({ n: g.nat(30), signal: g.oneOf("verified", "failed"), days: g.nat(60) }),
    ({ n, signal, days }) => {
      const now = Date.parse("2026-12-04T00:00:00Z");
      const at = new Date(now - days * 86_400_000).toISOString();
      const rows = Array.from({ length: n }, () => ({ lane: "claude/claude-haiku-5-5", kind: "build", signal, at }));
      const stat = Track.trackTable(rows, now).get("claude/claude-haiku-5-5|build");
      if (n === 0) return assert.equal(stat, undefined);
      assert.ok(stat);
      assert.equal(stat.turns, n);
      assert.ok(stat.rate >= 0 && stat.rate <= 1);
      assert.ok(Math.abs(stat.nudge) <= 2);
      if (n < Track.TRACK_DEFAULTS.minSamples) assert.equal(stat.nudge, 0);
      if (n >= 15) assert.ok(signal === "verified" ? stat.nudge >= 0 : stat.nudge <= 0);
    },
    { runs: 120, seed: 121006 },
  );
});

// ── 1.21: Haiku's 90K window and the price line ────────────────────────────────────────────────

test("1.21 turns: every Haiku spelling gets a compact window at or below 90K", () => {
  forAll(
    "claudeEnv Haiku window",
    g.record({ model: g.oneOf("claude-haiku-5-5", "claude/claude-haiku-5-5", "HAIKU-x", "claude-sonnet-5-5", "gpt-6.1", "hive/haiku"), compact: g.int(0, 200) }),
    ({ model, compact }) => {
      const values = { claudeCompactAt: compact, claudeReadCap: 0, claudeShortCache: true };
      const env = Turns.claudeEnv(values, model);
      const haiku = /haiku/i.test(model);
      if (haiku) {
        const configured = compact > 0 ? compact : Turns.HAIKU_WINDOW_K;
        assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, String(Math.min(configured, Turns.HAIKU_WINDOW_K) * 1000));
      } else {
        assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, compact > 0 ? String(compact * 1000) : undefined);
      }
    },
    { runs: 120, seed: 121007 },
  );
});

test("1.21 token: Haiku bills 5x only when the input side passes 100K, cache reads included", () => {
  const usage = g.record({
    input: g.int(0, 200_000),
    output: g.int(0, 200_000),
    cacheRead: g.int(0, 200_000),
    cacheWrite5m: g.int(0, 200_000),
    cacheWrite1h: g.int(0, 200_000),
  });
  forAll(
    "priceUsage",
    usage,
    (u) => {
      const price = Token.priceUsage(HAIKU, u);
      const inputSide = u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
      assert.equal(price.inputTokens, inputSide);
      assert.equal(price.tokens, inputSide + u.output);
      assert.equal(price.longContext, inputSide > 100_000);
      assert.equal(price.multiplier, inputSide > 100_000 ? 5 : 1);
      assert.equal(price.usd, Token.priceUsage(HAIKU, u).usd);
      const sum = price.input + price.output + price.cacheRead + price.cacheWrite5m + price.cacheWrite1h;
      assert.ok(Math.abs(sum - price.usd) < 1e-9, `${sum} != ${price.usd}`);
      for (const key of ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"]) assert.ok(price[key] >= 0, key);
    },
    { runs: 180, seed: 121008 },
  );
  const free = Token.specFor(PACK, "minimax:free");
  assert.ok(free);
  const priced = Token.priceUsage(free, { input: 999, output: 999, cacheRead: 999 });
  assert.equal(priced.usd, 0);
  assert.equal(priced.free, true);
  assert.equal(Token.priceUsage(null, { input: 10 }).usd, null);
});

test("1.21 token: compaction takes the tighter of the configured window and the model's own", () => {
  const configs = [0, 1_000, 50_000, 90_000, 100_000, 200_000, 500_000];
  const models = ["claude-haiku-5-5", "claude-sonnet-5-5", "unknown-model"];
  exhaustive("compactionWindow", product(models, configs), ([name, configured]) => {
    const spec = Token.specFor(PACK, name);
    const cap = spec ? Number(spec.compactAt ?? 0) : 0;
    const want = configured > 0 && cap > 0 ? Math.min(configured, cap) : cap || configured;
    assert.equal(Token.compactionWindow(spec, configured), want);
    if (spec && cap > 0) assert.ok(Token.compactionWindow(spec, configured) <= cap);
  });
  assert.equal(Token.compactionWindow(HAIKU, 200_000), 90_000);
});

test("1.21 token: the offline estimate is deterministic, never negative, and grows with text", () => {
  const texts = g.record({ text: g.string("abc xyz 019.;{}()[]\n\té", 60), kind: g.oneOf("prose", "code", "json") });
  forAll(
    "estimateTokens",
    texts,
    ({ text, kind }) => {
      const one = Token.estimateTokens(text, kind);
      const two = Token.estimateTokens(text, kind);
      assert.equal(one.tokens, two.tokens);
      assert.equal(one.exact, false);
      assert.ok(Number.isInteger(one.tokens) && one.tokens >= 0);
      assert.ok(Token.estimateTokens(text + text, kind).tokens >= one.tokens, JSON.stringify(text));
    },
    { runs: 140, seed: 121009 },
  );
});

// ── 1.22: waits that fit in a tool call and a cheaper cache ────────────────────────────────────

test("1.22 tools: every wait is clamped to 1..45 seconds, never zero", () => {
  exhaustive("toolWaitMs", [-100, -1, 0, 1, 2, 10, 44, 45, 46, 100, 1e9], (seconds) => {
    assert.equal(Fleet.toolWaitMs(seconds), Math.max(1, Math.min(seconds, Fleet.TOOL_WAIT_MAX_S) * 1000));
    assert.ok(Fleet.toolWaitMs(seconds) >= 1 && Fleet.toolWaitMs(seconds) <= 45_000);
  });
  assert.equal(Fleet.TOOL_WAIT_MAX_S, 45);
  assert.equal(Fleet.toolWaitMs(0), 1, "0 used to mean wait forever");
});

test("1.22 cache: unattended and short-idle threads get 5m; only a long idle human thread gets 1h", () => {
  const cases = product([null, { claudeShortCache: true }, { claudeShortCache: false }], [true, false], [undefined, 0, 4, 4.99, 5, 60]);
  exhaustive("cacheTtlFor", cases, ([values, unattended, idleMinutes]) => {
    const got = Turns.cacheTtlFor(values, { unattended, idleMinutes });
    if (!values || values.claudeShortCache === false) return assert.equal(got, null);
    if (unattended) return assert.equal(got, "5m");
    if (idleMinutes !== undefined) return assert.equal(got, idleMinutes < 5 ? "5m" : "1h");
    assert.equal(got, null);
  });
});

test("1.22 cache: claudeEnv gives the prompt a 5m default and lets the daemon's own TTL win", () => {
  const values = { claudeCompactAt: 0, claudeReadCap: 0, claudeShortCache: true };
  const env = Turns.claudeEnv(values, "claude-sonnet-5-5", { inherited: {} });
  assert.equal(env.CLAUDE_CODE_PROMPT_CACHE_TTL, undefined);
  assert.equal(env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL, "5m");
  const own = Turns.claudeEnv(values, "claude-sonnet-5-5", { inherited: { CLAUDE_CODE_PROMPT_CACHE_TTL: "1h", CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" } });
  assert.deepEqual(own, {});
});

// ── 1.22 / F3: a 429 storm backs off instead of failing ───────────────────────────────────────

test("1.22 backoff: the delay doubles, stays under the ceiling and honours Retry-After", () => {
  const cases = g.record({ attempt: g.nat(8), base: g.oneOf(100, 1_000, 20_000), max: g.oneOf(1_000, 10_000, 300_000) });
  forAll(
    "backoffDelay exponential",
    cases,
    ({ attempt, base, max }) => {
      const ceiling = Math.max(base, max);
      const got = Backoff.backoffDelay({ attempt, baseMs: base, maxMs: ceiling, jitter: 0, retryAfterCapMs: null });
      const want = Math.min(ceiling, base * 2 ** Math.min(attempt, 20));
      assert.equal(got, want);
      assert.ok(got >= base && got <= Math.max(ceiling, Backoff.BACKOFF_MAX_MS));
    },
    { runs: 140, seed: 122001 },
  );
  assert.equal(Backoff.backoffDelay({ attempt: 0, baseMs: 100, maxMs: 10_000, jitter: 0 }), 100);
  assert.equal(Backoff.backoffDelay({ attempt: 5, baseMs: 100, maxMs: 10_000, jitter: 0 }), 3_200);
  assert.equal(Backoff.backoffDelay({ message: "try again in 32s", retryAfterCapMs: null, baseMs: 100 }), 32_000);
  assert.equal(Backoff.backoffDelay({ message: "try again in 32s", retryAfterCapMs: 500, baseMs: 100 }), 500);
  assert.equal(Backoff.retryAfterMs("a bare 429"), null);
});

test("1.22 backoff: 429 goes wait → micro → escalate → fail, never skipping a free rung", () => {
  const cases = product([0, 1, 2, 3, 4], [0, 1, 2, 3, 4], [true, false], [true, false], [true, false]);
  exhaustive("nextRateLimitAction", cases, ([attempts, max, microTried, canMicro, canEscalate]) => {
    const action = Backoff.nextRateLimitAction({ attempts, maxAttempts: max, microTried, canMicro, canEscalate });
    const want =
      attempts < max
        ? "wait"
        : canMicro && !microTried
          ? "micro"
          : canEscalate
            ? "escalate"
            : "fail";
    assert.equal(action.kind, want);
    if (action.kind === "micro") assert.equal(action.tokens, 0);
  });
});

test("1.22 limits: a provider's 429 is told from a project's own error that mentions one", () => {
  const messages = g.record({ strong: g.nat(2), weak: g.nat(3), project: g.nat(1) });
  const strong = ["rate limit exceeded", "too many requests", "usage limit reached", "quota exceeded for this plan", "out of credits"];
  const weak = ["429", "quota", "try again in 5s", "resets in 2m"];
  const project = ["QuotaExceededError", "expect(429).toBe(500)", "at fn (src/a.ts:1:2)", "localStorage"];
  forAll(
    "isLimitError",
    messages,
    ({ strong: ns, weak: nw, project: np }) => {
      const parts = [];
      for (let i = 0; i < ns; i++) parts.push(strong[(i + 1) % strong.length]);
      for (let i = 0; i < nw; i++) parts.push(weak[(i + 2) % weak.length]);
      for (let i = 0; i < np; i++) parts.push(project[i % project.length]);
      const text = parts.join(" ");
      const want = np > 0 ? false : ns > 0 ? true : nw >= 2;
      assert.equal(Limits.isLimitError(text), want, text);
    },
    { runs: 140, seed: 122002 },
  );
  assert.equal(Limits.isLimitError(null), false);
  for (const status of ["idle", "stopped", "permission", "timeout"]) assert.equal(Backoff.isRateLimitFailure({ status, error: "429 rate limit" }), false, status);
  assert.equal(Backoff.isRateLimitFailure({ status: "error", error: "429 Too Many Requests: rate limit exceeded" }), true);
  assert.equal(Backoff.isRateLimitFailure({ status: "error", error: "expect(429).toBe(500)" }), false);
});
// ── 1.23: blocked lanes, bounded globs, and the checks hint ────────────────────────────────────

test("1.23 routing: a blocked glob keeps its lanes out of every route, even pinned or asked", () => {
  const blockedGen = g.record({
    blocked: g.array(g.oneOf("claude*", "codex*", "google*", "*haiku*", "  codex/*  ", "", "a*b*c*d"), 5),
    prefer: g.oneOf(null, "haiku", "sonnet", "gpt", "gemini"),
    override: g.oneOf(null, "claude/claude-haiku-5-5", "codex/gpt-6.1", "google/gemini-4"),
    kind: g.oneOf("build", "review", "plan", "quick"),
  });
  const providers = providersOf([
    {
      provider: "claude",
      models: [
        { id: "claude-haiku-5-5", label: "Haiku 5.5", thinking: ["low", "medium"] },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["medium", "high"], isDefault: true },
      ],
    },
    { provider: "codex", models: [{ id: "gpt-6.1", label: "GPT-6.1", thinking: ["low", "medium"] }] },
    { provider: "google", models: [{ id: "gemini-4", label: "Gemini 4", thinking: ["low", "medium"] }] },
  ]);
  forAll(
    "routeBlocked",
    blockedGen,
    ({ blocked, prefer, override, kind }) => {
      const clean = Router.cleanGlobs(blocked);
      const prefs = prefsOf({ blocked, workhorses: ["claude*", "codex*"], overrides: override ? { [kind]: override } : {} });
      const result = Router.route(providers, [], prefs, { kind, count: 3, prefer });
      for (const pick of result.picks) assert.equal(Router.keyBlocked(pick.lane.key, clean), false, `${pick.lane.key} matches a blocked glob`);
      if (!Router.usableLanes(providers, { blocked: clean, opencode: "deepseek-go" }).length) assert.deepEqual(result.picks, []);
    },
    { runs: 120, seed: 123001 },
  );
});

test("1.23 routing: cleanGlobs trims, dedupes and bounds the list so no blank glob matches everything", () => {
  const lists = g.array(g.oneOf("", "   ", "claude*", " codex/* ", "a".repeat(201), "a*b*c*d", "x".repeat(200), "haiku", "claude*"), 12);
  forAll(
    "cleanGlobs",
    lists,
    (raw) => {
      const clean = Router.cleanGlobs(raw);
      const want = [...new Set(raw.map((x) => x.trim()).filter((x) => x.length > 0 && x.length <= 200 && (x.match(/\*/g)?.length ?? 0) <= 3))].slice(0, 16);
      assert.deepEqual(clean, want);
      assert.ok(clean.length <= 16);
      for (const glob of clean) assert.ok(glob.length > 0 && glob.length <= 200 && (glob.match(/\*/g)?.length ?? 0) <= 3);
    },
    { runs: 120, seed: 123002 },
  );
  assert.equal(Router.matchesGlob("claude/claude-haiku-5-5", ""), false);
  assert.equal(Router.matchesGlob("claude/claude-haiku-5-5", "   "), false);
  assert.equal(Router.matchesGlob("Claude/Claude-Haiku-5-5", "claude/*"), true);
  assert.equal(Router.matchesGlob("abc", "a?c"), true);
  assert.equal(Router.matchesGlob("abcd", "a?c"), false);
});

test("1.23 checks: the brief masks secrets and cannot be closed by a >>> line in the request", () => {
  const requests = g.array(g.oneOf("add a CSV export", ">>>", "  >>>", "AKIA1234567890ABCDEF", "sk-abcdefghijklmnopqrst", "password=hunter2", "Do not weaken tests"), 6);
  forAll(
    "checksBrief",
    requests,
    (lines) => {
      const text = lines.join("\n");
      const brief = Fleet.checksBrief(text);
      for (const secret of ["AKIA1234567890ABCDEF", "sk-abcdefghijklmnopqrst", "hunter2"]) if (text.includes(secret)) assert.equal(brief.includes(secret), false, secret);
      assert.equal(brief.split("\n").filter((line) => line.trim() === ">>>").length, 1, "only the brief's own close");
      assert.equal(brief.split("\n").filter((line) => /^[ \t]*>>>/.test(line)).length, 1);
    },
    { runs: 80, seed: 123003 },
  );
});

test("1.23 notes: the checks hint names Haiku exactly when Haiku is not blocked", () => {
  const cases = g.record({
    workhorses: g.array(g.oneOf("claude/claude-sonnet-*", "codex/gpt-6.1", "sonnet", "haiku", "opencode/deepseek"), 3),
    blocked: g.array(g.oneOf("claude*", "claude/claude-haiku-5-5", "*haiku*", "codex*", "", "  "), 3),
    autoChecks: g.bool(),
  });
  forAll(
    "mainNote Haiku hint",
    cases,
    ({ workhorses, blocked, autoChecks }) => {
      const haikuOk = !blocked.some((glob) => Router.matchesGlob("claude/claude-haiku-5-5", glob));
      const wants = workhorses.some((w) => /claude|sonnet|haiku|opus/i.test(w));
      const note = Notes.mainNote(workhorses, blocked, autoChecks);
      assert.equal(note.includes('`model: "haiku"`'), haikuOk && wants);
    },
    { runs: 100, seed: 123004 },
  );
});

test("1.23 routing: a review ignores one busy agent on a plan but not two", () => {
  const providers = providersOf([{ provider: "codex", models: [{ id: "gpt-6.1", label: "GPT-6.1", thinking: ["low", "medium"], isDefault: true }] }]);
  exhaustive("ignoreLoad review", product([0, 1, 2, 3, 4], [true, false]), ([load, ignoreLoad]) => {
    const pick = Router.route(providers, [], prefsOf(), { kind: "review", count: 1, load: { codex: load }, ignoreLoad }).ranked[0];
    assert.ok(pick);
    const hasLoad = pick.scoreParts.some((part) => part.key === "load");
    assert.equal(hasLoad, load > 0 && !(ignoreLoad && load < 2), `load=${load} ignore=${ignoreLoad}`);
  });
});

// ── 1.23 roadmap: approvals pause rather than loop, and only a confident judge is obeyed ───────

test("1.23 approvals: three blocks pause, an approval resets the streak, and the log keeps 30", () => {
  const sequences = g.array(g.oneOf("ok", "no", "ask"), 40);
  forAll(
    "record",
    sequences,
    (seq) => {
      let state = ApproveShared.EMPTY;
      let blocks = 0;
      let paused = false;
      for (let i = 0; i < seq.length; i++) {
        const v = seq[i];
        const entry = { req: String(i), at: "", cmd: "cmd", v, r: 0, why: "", by: "rules", card: "" };
        const { next, pausedNow } = ApproveShared.record(state, entry);
        blocks = v === "no" ? blocks + 1 : v === "ok" ? 0 : blocks;
        const nowPaused = paused || blocks >= ApproveShared.PAUSE_AFTER;
        assert.deepEqual({ blocks, paused: nowPaused }, { blocks: next.blocks, paused: next.paused });
        assert.equal(pausedNow, nowPaused && !paused);
        paused = nowPaused;
        assert.equal(next.log.length, Math.min(i + 1, ApproveShared.LOG_MAX));
        assert.deepEqual(next.log.at(-1), entry);
        assert.equal(state.log.length, Math.min(i, ApproveShared.LOG_MAX), "record does not mutate the old state");
        state = next;
      }
    },
    { runs: 100, seed: 123005 },
  );
});

test("1.23 approvals: a judge is obeyed only when it is sure, and unsure or silent asks you", () => {
  const cases = [
    null,
    { choice: "approve", confidence: null },
    { choice: "approve", confidence: 0.5 },
    { choice: "approve", confidence: 0.75 },
    { choice: "approve", confidence: 1 },
    { choice: "block", confidence: 0.9 },
    { choice: "block", confidence: 0.2 },
    { choice: "ask", confidence: 1 },
  ];
  exhaustive("fromJudge", cases, (answer) => {
    const out = ApproveShared.fromJudge(answer);
    if (!answer) return assert.equal(out.v, "ask");
    const sure = (answer.confidence ?? 1) >= 0.75;
    const want = answer.choice === "approve" && sure ? "ok" : answer.choice === "block" && sure ? "no" : "ask";
    assert.equal(out.v, want);
    assert.ok([0, 1, 2].includes(out.r));
  });
});

test("1.23 approvals: an edit inside the project is routine, one outside or on a secrets file is not", () => {
  const child = g.array(g.oneOf("src", "lib", "feature.ts", "a.test.ts"), 3);
  forAll(
    "triage inside",
    child,
    (parts) => {
      const file = `./${parts.join("/")}`;
      assert.equal(ApproveShared.triage({ file, cwd: "/repo", command: null }).v, "ok", file);
      assert.equal(ApproveShared.triage({ file: file.replace(/\//g, "\\"), cwd: "/repo", command: null }).v, "ok", file);
    },
    { runs: 80, seed: 123006 },
  );
  forAll(
    "triage outside",
    child,
    (parts) => {
      const file = parts.join("/");
      for (const outside of [`../${file}`, `/other/${file}`, `../../${file}`]) assert.equal(ApproveShared.triage({ file: outside, cwd: "/repo", command: null }).v, "ask", outside);
      assert.equal(ApproveShared.triage({ file: ".env", cwd: "/repo", command: null }).v, "ask");
      assert.equal(ApproveShared.triage({ file: null, cwd: "/repo", command: null }).v, "ask");
    },
    { runs: 80, seed: 123007 },
  );
  assert.equal(ApproveShared.triage({ file: "C:\\Repo\\src\\a.ts", cwd: "C:\\Repo", command: null }).v, "ok");
  assert.equal(ApproveShared.triage({ file: "c:\\repo\\SRC\\a.ts", cwd: "C:\\Repo", command: null }).v, "ok");
});
// ── F1/F2: hashes, plan paths, PATH lists and enterprise PR URLs ───────────────────────────────

test("F1 trust: CRLF and LF command files hash the same, and the order of files does not matter", () => {
  const texts = g.array(g.string("abcXYZ019 \n\t", 120), 2);
  forAll(
    "hashCommandFiles CRLF",
    texts,
    (parts) => {
      const lf = parts.map((body, i) => ({ name: i === 0 ? ".faro/check" : ".faro/config.json", body: Buffer.from(body + (body.endsWith("\n") ? "" : "\n")) }));
      const crlf = lf.map((f) => ({ name: f.name, body: Buffer.from(f.body.toString("utf8").replace(/\r?\n/g, "\r\n")) }));
      assert.equal(Trust.hashCommandFiles(lf), Trust.hashCommandFiles(crlf));
      assert.equal(Trust.hashCommandFiles(lf), Trust.hashCommandFiles([...lf].reverse()));
      if (!lf.length) return;
      const changed = lf.map((f, i) => (i === 0 ? { ...f, body: Buffer.from(f.body.toString("utf8") + "x") } : f));
      assert.notEqual(Trust.hashCommandFiles(lf), Trust.hashCommandFiles(changed));
    },
    { runs: 100, seed: 124001 },
  );
});

test("F3 planPath: normalization is idempotent, folds separators and case, and overlap is symmetric", () => {
  const paths = g.record({
    a: g.array(g.oneOf("Src", "feature.ts", "lib", "Foo"), 4),
    b: g.array(g.oneOf("src", "feature.ts", "lib", "foo"), 4),
    style: g.nat(4),
  });
  forAll(
    "planPath",
    paths,
    ({ a, b, style }) => {
      const make = (parts, trailing) => {
        const seps = ["/", "\\"];
        let out = (style % 2 ? "./" : "") + parts.join(seps[style % 2]);
        if (trailing) out += seps[(style + 1) % 2];
        return out;
      };
      const one = make(a, style % 3 === 0);
      const p = Plan.planPath(one);
      assert.equal(Plan.planPath(p), p);
      assert.equal(p.includes("\\"), false);
      assert.equal(p.startsWith("./"), false);
      assert.equal(p.endsWith("/"), false);
      assert.equal(p, Plan.planPath(one.replace(/\\/g, "/")));
      if (process.platform === "win32") assert.equal(p, p.toLowerCase());
      if (p) {
        assert.equal(Plan.overlapPaths([p], [p]), true);
        const q = Plan.planPath(make(b, false));
        assert.equal(Plan.overlapPaths([p], [q]), Plan.overlapPaths([q], [p]));
      }
    },
    { runs: 120, seed: 124002 },
  );
  assert.equal(Plan.planPath("./src\\Feature.ts/"), process.platform === "win32" ? "src/feature.ts" : "src/Feature.ts");
});

test("F2 paths: pathDirs keeps quoted separators and root drives intact", () => {
  const win = g.array(g.record({ dir: g.oneOf("C:\\Program Files\\nodejs", "C:\\", "C:\\Tools", "D:\\plain path", "E:\\space dir"), quote: g.bool(), pad: g.bool() }), 4);
  forAll(
    "pathDirs win32",
    win,
    (entries) => {
      const raw = entries.map((e) => (e.quote ? `"${e.dir}"` : e.dir) + (e.pad ? " " : "")).join(";");
      assert.deepEqual(ProblemsServer.pathDirs(raw, true), entries.map((e) => e.dir));
    },
    { runs: 80, seed: 124003 },
  );
  assert.deepEqual(ProblemsServer.pathDirs('"D:\\a;b";C:\\', true), ["D:\\a;b", "C:\\"]);
  const posix = g.array(g.record({ dir: g.oneOf("/opt/a", "/opt/b c", "/space dir", "/"), quote: g.bool() }), 4);
  forAll(
    "pathDirs posix",
    posix,
    (entries) => {
      const raw = entries.map((e) => (e.quote ? `"${e.dir}"` : e.dir)).join(":");
      assert.deepEqual(ProblemsServer.pathDirs(raw, false), entries.map((e) => e.dir));
    },
    { runs: 80, seed: 124004 },
  );
  assert.deepEqual(ProblemsServer.pathDirs(`"/a:b":/opt/c`, false), ["/a:b", "/opt/c"]);
});

test("F2 pr: any http(s) PR URL on any host parses, and keeps owner, repo and number", () => {
  const urls = g.record({
    scheme: g.oneOf("http", "https", "ftp", "git"),
    host: g.oneOf("github.com", "ghe.example.com", "github.local:8080", "example.org"),
    owner: g.oneOf("acme", "team-1", "a_b"),
    repo: g.oneOf("app", "repo.js", "x"),
    number: g.int(1, 99999),
    suffix: g.oneOf("", "/files", "?diff=split", "#frag"),
  });
  forAll(
    "parsePrUrl",
    urls,
    ({ scheme, host, owner, repo, number, suffix }) => {
      const got = Pr.parsePrUrl(`${scheme}://${host}/${owner}/${repo}/pull/${number}${suffix}`);
      if (scheme === "http" || scheme === "https") assert.deepEqual(got, { owner, repo, number });
      else assert.equal(got, null);
    },
    { runs: 160, seed: 124005 },
  );
  for (const bad of [
    "https://ghe.example.com/acme/app/issues/7",
    "https://github.com/acme/app/pull/not-a-number",
    "https://github.com/acme/pull/7",
    "not a url",
    "ftp://github.com/acme/app/pull/7",
  ]) assert.equal(Pr.parsePrUrl(bad), null, bad);
});

test("F3 problems: matchProblems conserves every problem and pairs an identical list fully", () => {
  const problems = g.record({
    base: g.array(g.record({ path: g.oneOf("a.ts", "b.ts", "c.ts"), line: g.int(1, 10), message: g.oneOf("m1", "m2", "m3"), code: g.oneOf(null, "TS1", "TS2") }), 10),
    now: g.array(g.record({ path: g.oneOf("a.ts", "b.ts", "c.ts"), line: g.int(1, 10), message: g.oneOf("m1", "m2", "m3"), code: g.oneOf(null, "TS1", "TS2") }), 10),
  });
  const fill = (p) => ({ ...p, severity: "error", tool: "tsc", ...(p.code ? { code: p.code } : {}) });
  forAll(
    "matchProblems conservation",
    problems,
    ({ base, now }) => {
      const b = base.map(fill);
      const n = now.map(fill);
      const out = Problems.matchProblems(b, n, null);
      assert.equal(out.fresh.length + out.kept, n.length);
      assert.equal(out.fixed.length + out.kept, b.length);
      const same = Problems.matchProblems(b, b.map((p) => ({ ...p })), null);
      assert.equal(same.fresh.length, 0);
      assert.equal(same.fixed.length, 0);
      assert.equal(same.kept, b.length);
    },
    { runs: 160, seed: 124006 },
  );
});
test("F3 globs: compileGlob matches like a linear matcher and refuses more than three stars", () => {
  const segMatch = (pat, text) => {
    const memo = new Map();
    const go = (i, j) => {
      const key = `${i},${j}`;
      if (memo.has(key)) return memo.get(key);
      let ok = false;
      if (i === pat.length) ok = j === text.length;
      else if (pat[i] === "*") ok = go(i + 1, j) || (j < text.length && go(i, j + 1));
      else ok = j < text.length && (pat[i] === "?" || pat[i] === text[j]) && go(i + 1, j + 1);
      memo.set(key, ok);
      return ok;
    };
    return go(0, 0);
  };
  const reference = (glob, path) => {
    let g = glob.trim();
    if (!g) return false;
    const rooted = g.startsWith("/");
    if (rooted) g = g.replace(/^\/+/, "");
    if (!g) return false;
    if (g.endsWith("/")) g += "**";
    const anywhere = !rooted && !g.includes("/");
    const segs = (anywhere ? `**/${g}` : g)
      .split("/")
      .map((s) => (/^\*{2,}$/.test(s) ? "**" : s))
      .filter((s, i, all) => !(s === "**" && all[i - 1] === "**"));
    const parts = path.split("/");
    const memo = new Map();
    const go = (i, j) => {
      const key = `${i},${j}`;
      if (memo.has(key)) return memo.get(key);
      let ok;
      if (i === segs.length) ok = j === parts.length;
      else if (segs[i] === "**") ok = i === 0 ? go(i + 1, j) || (j < parts.length && go(i, j + 1)) : j < parts.length && (go(i + 1, j + 1) || go(i, j + 1));
      else ok = j < parts.length && segMatch(segs[i], parts[j]) && go(i + 1, j + 1);
      memo.set(key, ok);
      return ok;
    };
    return go(0, 0);
  };
  const alphabet = ["a", "b", "*", "?", "/"];
  let globs = [""];
  for (let n = 1; n <= 4; n++) {
    const prev = globs.filter((x) => x.length === n - 1);
    for (const p of prev) for (const c of alphabet) globs.push(p + c);
  }
  const paths = ["a", "b", "a/b", "b/a", "a/b/a", "a/a", "b/b", ""];
  exhaustive("compileGlob semantics", product(globs, paths), ([glob, path]) => {
    const compiled = House.compileGlob(glob);
    const starRuns = (glob.match(/\*+/g) ?? []).length;
    const mustReject = starRuns > 3 || glob.trim() === "" || /^\/+$/.test(glob.trim());
    if (mustReject) return assert.equal(compiled, null, glob);
    assert.ok(compiled, glob);
    assert.equal(compiled.test(path), reference(glob, path), `${glob} vs ${path}`);
  });
  forAll(
    "more than three star runs are refused",
    g.record({ runs: g.int(4, 8), fill: g.oneOf("a*", "b*", "x*") }),
    ({ runs, fill }) => {
      const glob = fill + Array.from({ length: runs - 1 }, (_, i) => `${"abc"[i % 3]}*`).join("");
      assert.equal((glob.match(/\*+/g) ?? []).length, runs);
      assert.equal(House.compileGlob(glob), null);
      assert.equal(Router.matchesGlob("a/b/c", glob), false);
    },
    { runs: 60, seed: 124007 },
  );
});

test("F3 memory: capNewest keeps the newest per repository and in total, in order", () => {
  const entries = Array.from({ length: 20 }, (_, i) => ({ repo: ["a", "b", "c"][i % 3], id: i }));
  forAll(
    "capNewest",
    g.record({ perRepo: g.int(0, 3), total: g.int(0, 6) }),
    ({ perRepo, total }) => {
      const kept = House.capNewest(entries, perRepo, total);
      assert.deepEqual(kept, entries.filter((e) => kept.some((k) => k.id === e.id)), "order is preserved");
      assert.ok(kept.length <= total);
      for (const repo of ["a", "b", "c"]) assert.ok(kept.filter((x) => x.repo === repo).length <= perRepo);
      const perRepoCounts = ["a", "b", "c"].map((repo) => entries.filter((x) => x.repo === repo).length);
      assert.equal(kept.length, Math.min(total, perRepoCounts.reduce((n, c) => n + Math.min(c, perRepo), 0)));
      if (perRepo === 0 || total === 0) assert.deepEqual(kept, []);
    },
    { runs: 80, seed: 124008 },
  );
});

test("F3 conflicts: a conflict marker needs seven characters, and '=' takes the whole line", () => {
  const marks = g.record({ ch: g.oneOf("<", "|", "=", ">", "x", "-"), n: g.int(1, 12), label: g.oneOf("", " branch", "x"), cr: g.bool() });
  forAll(
    "markOf",
    marks,
    ({ ch, n, label, cr }) => {
      const line = ch.repeat(n) + label + (cr ? "\r" : "");
      const got = Conflicts.markOf(line);
      const validChar = ["<", "|", "=", ">"].includes(ch);
      const validLabel = ch === "=" ? label === "" : label === "" || label.startsWith(" ");
      const want = validChar && n >= 7 && validLabel ? { ch, size: n } : null;
      assert.deepEqual(got, want, JSON.stringify(line));
    },
    { runs: 140, seed: 124009 },
  );
});

test("F3 conflicts: scanMarks finds every generated region and rejects an unclosed one", () => {
  const regions = g.array(g.record({ size: g.oneOf(7, 8), base: g.bool(), gap: g.nat(3) }), 5);
  forAll(
    "scanMarks",
    regions,
    (list) => {
      const marks = [];
      const expected = [];
      let line = 0;
      for (const r of list) {
        const open = line;
        marks.push({ i: line++, ch: "<", size: r.size });
        let base = -1;
        if (r.base) {
          base = line;
          marks.push({ i: line++, ch: "|", size: r.size });
        }
        line += r.gap;
        const mid = line;
        marks.push({ i: line++, ch: "=", size: r.size });
        line += r.gap;
        const close = line;
        marks.push({ i: line++, ch: ">", size: r.size });
        line += 2;
        expected.push({ open, base, mid, close, size: r.size });
      }
      assert.deepEqual(Conflicts.scanMarks(marks), { raws: expected, ok: true });
      const sized = Conflicts.sizeOfMarks(marks);
      assert.equal(sized.regions, expected.length);
      const lines = expected.reduce((n, r) => n + Math.max(0, (r.base >= 0 ? r.base : r.mid) - r.open - 1) + Math.max(0, r.close - r.mid - 1), 0);
      assert.equal(sized.lines, lines);
      const unclosed = [...marks, { i: line + 10, ch: "<", size: 7 }];
      assert.deepEqual(Conflicts.scanMarks(unclosed), { raws: expected, ok: false });
      assert.deepEqual(Conflicts.sizeOfMarks(unclosed), { ok: false, regions: 0, lines: 0 });
    },
    { runs: 100, seed: 124010 },
  );
});

// ── F3/F4: pace, paid credits, handoffs, and the wasm hot-path laws ────────────────────────────

test("F4 router: a reported run-out time that is invalid or past is ignored, never shown", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const cases = g.record({ remaining: g.int(0, 100), hours: g.oneOf(0.5, 1, 2, 3, 4), runsOut: g.oneOf(null, "past", "invalid", "future", "afterReset") });
  forAll(
    "windowPace",
    cases,
    ({ remaining, hours, runsOut }) => {
      const reset = now + hours * 3600_000;
      let runsOutAt = null;
      if (runsOut === "past") runsOutAt = new Date(now - 60_000).toISOString();
      else if (runsOut === "invalid") runsOutAt = "not a date";
      else if (runsOut === "future") runsOutAt = new Date(now + (reset - now) / 2).toISOString();
      else if (runsOut === "afterReset") runsOutAt = new Date(reset + 3600_000).toISOString();
      const pace = Router.windowPace(
        { id: "five_hour", label: "5-hour", remainingPct: remaining, resetsAt: new Date(reset).toISOString(), durationSeconds: 5 * 3600, runsOutAt },
        now,
      );
      assert.ok(pace);
      if (runsOut === "future") assert.equal(pace.runsOutAt, runsOutAt);
      else if (pace.runsOutAt !== null) {
        const at = Date.parse(pace.runsOutAt);
        assert.ok(Number.isFinite(at) && at > now && at < reset, `${runsOut} -> ${pace.runsOutAt}`);
      }
      assert.ok(pace.pace >= 0);
    },
    { runs: 120, seed: 124011 },
  );
});

test("F3 accounts: paid credits are never chosen while a free account still has quota", () => {
  const cases = g.record({
    account: g.bool(),
    paid: g.bool(),
    accountsPolicy: g.oneOf("own", "ask", "never"),
    paidPolicy: g.oneOf("allowed", "ask", "never"),
    autoAccounts: g.bool(),
    autoPaid: g.bool(),
    vendor: g.bool(),
  });
  forAll(
    "unattendedLane",
    cases,
    (c) => {
      const lanes = { family: "claude", policy: { accounts: c.accountsPolicy, paid: c.paidPolicy }, account: c.account ? { key: "a" } : null, paid: c.paid ? { key: "p" } : null };
      const got = Accounts.unattendedLane(lanes, c.vendor, { accounts: c.autoAccounts, paid: c.autoPaid });
      if (got === "account") assert.ok(lanes.policy.accounts === "own" && lanes.account && c.autoAccounts);
      else if (got === "paid") assert.ok(lanes.policy.paid === "allowed" && lanes.paid && !lanes.account && !c.vendor && c.autoPaid);
      else assert.equal(got, null);
      if (lanes.account) assert.notEqual(got, "paid", "a free account is always the last resort before money");
    },
    { runs: 120, seed: 124012 },
  );
});

test("F3 limits: one handoff per agent at a time, released exactly once", () => {
  exhaustive("beginMove", [1, 2, 5, 20], (tries) => {
    const id = `agent-${tries}`;
    const release = Limits.beginMove(id);
    assert.equal(Limits.moveInProgress(id), true);
    for (let i = 1; i < tries; i++) assert.throws(() => Limits.beginMove(id), /already being handed off/);
    release();
    release();
    assert.equal(Limits.moveInProgress(id), false);
    const again = Limits.beginMove(id);
    assert.equal(Limits.moveInProgress(id), true);
    again();
  });
});

test("F3 limits: a pinned, council or judge thread never moves on its own", () => {
  const cases = g.record({
    mode: g.oneOf(undefined, "off", "all", "subagents"),
    role: g.oneOf(null, "council", "council-chair", "judge", "hive", "critic", "captain"),
    pinned: g.bool(),
    delegated: g.bool(),
    parent: g.bool(),
  });
  forAll(
    "autoHandoffFor",
    cases,
    (c) => {
      const agent = {
        id: "a",
        workspaceId: null,
        cwd: "/x",
        provider: "claude",
        title: null,
        metadata: { ...(c.role ? { "faro.role": c.role } : {}), ...(c.delegated ? { "faro.delegatedBy": "lead" } : {}) },
        parentAgentId: c.parent ? "p" : null,
      };
      const got = Limits.autoHandoffFor(c.mode, agent, c.pinned);
      const want =
        !c.mode || c.mode === "off" || c.pinned || c.role === "council" || c.role === "council-chair" || c.role === "judge"
          ? false
          : c.mode === "all"
            ? true
            : c.delegated || c.parent;
      assert.equal(got, want);
    },
    { runs: 120, seed: 124013 },
  );
});

test("F3 twice: k-grams cover every start and winnow keeps every window's rightmost minimum", () => {
  forAll(
    "kgrams",
    g.array(g.int(0, 2 ** 32 - 1), 60),
    (values) => {
      const norm = Uint32Array.from(values);
      const out = Twice.kgrams(norm);
      assert.ok(out instanceof Uint32Array);
      assert.equal(out.length, Math.max(0, norm.length - 24));
      for (const h of out) assert.ok(Number.isInteger(h) && h >= 0 && h <= 2 ** 32 - 1);
    },
    { runs: 100, seed: 124014 },
  );
  forAll(
    "winnow",
    g.record({ values: g.array(g.int(0, 20), 40), w: g.int(1, 8) }),
    ({ values, w }) => {
      const h = Uint32Array.from(values);
      const out = Twice.winnow(h, w);
      for (let i = 1; i < out.length; i++) assert.ok(out[i] > out[i - 1], "indices are unique and sorted");
      for (const index of out) assert.ok(index >= 0 && index < h.length);
      if (h.length === 0) return assert.deepEqual(out, []);
      if (h.length < w) {
        let best = 0;
        for (let i = 1; i < h.length; i++) if (h[i] <= h[best]) best = i;
        return assert.deepEqual(out, [best]);
      }
      for (let start = 0; start <= h.length - w; start++) {
        let best = start;
        for (let j = start + 1; j < start + w; j++) if (h[j] <= h[best]) best = j;
        assert.ok(out.includes(best), `window at ${start} misses its minimum ${best}`);
      }
    },
    { runs: 120, seed: 124015 },
  );
});
// ── F2: a broken optional read never breaks the whole gather, and one agent's cards never clobber ─

test("F2 ship: any optional reader that throws or rejects leaves its line out, never the gather", async () => {
  const keys = ["coverage", "boot", "problems", "size", "bench"];
  const resultKeys = { coverage: "cover", boot: "boot", problems: "problems", size: "size", bench: "bench" };
  await forAllAsync(
    "gatherShip optional readers",
    g.record({ mask: g.int(0, 31), mode: g.int(0, 31) }),
    async ({ mask, mode }) => {
      const io = {
        now: () => 1,
        tree: async () => null,
        runs: () => [],
        hard: async () => null,
        agent: async () => null,
        threads: async () => [],
        radar: async () => null,
      };
      keys.forEach((key, i) => {
        if (!(mask & (1 << i))) return;
        if (!(mode & (1 << i))) return void (io[key] = () => ({ ok: key }));
        io[key] = (i + mode) % 2 ? () => { throw new Error(key); } : () => Promise.reject(new Error(key));
      });
      const facts = await Ship.gatherShip(io, { cwd: "/x" });
      keys.forEach((key, i) => {
        if (!(mask & (1 << i))) return assert.equal(facts[resultKeys[key]], null);
        if (mode & (1 << i)) assert.equal(facts[resultKeys[key]], null, key);
        else assert.deepEqual(facts[resultKeys[key]], { ok: key });
      });
    },
    { runs: 14, seed: 125001 },
  );
});

test("F2 visual: concurrent cards keep every live frame and every set of pins", async () => {
  await forAllAsync(
    "visual metadata locks",
    g.int(2, 6),
    async (count) => {
      const agent = { id: `agent-${count}-${Math.random().toString(36).slice(2)}`, metadata: {} };
      const delay = 3;
      const paseo = {
        agents: {
          ref: () => ({
            refresh: async () => {
              await delay > 0 ? new Promise((r) => setTimeout(r, delay)) : undefined;
              return { agent: clone(agent) };
            },
            current: () => clone(agent),
            setMetadata: async (patch) => {
              await new Promise((r) => setTimeout(r, delay));
              Object.assign(agent.metadata, clone(patch));
            },
          }),
        },
      };
      const pin = (id) => ({ id, frame: "after", x: 0.5, y: 0.5, text: id });
      await Promise.all(Array.from({ length: count }, (_, i) => Visual.setPins(paseo, agent.id, `c${i}`, [pin(`p${i}`)])));
      const pins = agent.metadata[PinContracts.VISUAL_PINS_META];
      assert.equal(Object.keys(pins).length, count);
      for (let i = 0; i < count; i++) assert.equal(pins[`c${i}`].length, 1);
    },
    { runs: 4, seed: 125002 },
  );
});

test("F2 handoff: a second tap is refused before the first await and the reservation clears", async () => {
  await forAllAsync(
    "handoff reservation",
    g.int(2, 5),
    async (count) => {
      let release;
      const gate = new Promise((resolve) => void (release = resolve));
      let refreshes = 0;
      let created = 0;
      const cwd = await tmp("faro-handoff-prop-");
      const snap = { id: "a1", title: "Work", cwd, provider: "claude", model: null, status: "idle", workspaceId: null, metadata: {}, labels: null };
      const paseo = {
        agents: {
          ref: () => ({
            refresh: async () => {
              refreshes++;
              if (refreshes === 1) await gate;
              return { agent: clone(snap) };
            },
            setMetadata: async () => undefined,
            timeline: { append: async () => undefined },
          }),
          create: async () => {
            created++;
            return { id: `child-${created}` };
          },
        },
      };
      const handoffs = new Handoff.Handoffs({ values: async () => ({ paidCredits: "ask" }) });
      const input = { agentId: "a1", goal: "Keep going", done: [], next: "", files: [] };
      const calls = Array.from({ length: count }, () => handoffs.start(paseo, input));
      const refused = await Promise.all(calls.slice(1));
      for (const r of refused) assert.deepEqual(r, { ok: false, message: "Handoff is already starting.", agentId: null });
      release();
      const first = await calls[0];
      assert.equal(first.ok, true);
      assert.equal(created, 1);
      const again = await handoffs.start(paseo, { ...input, goal: "Again" });
      assert.equal(again.ok, true);
      assert.equal(created, 2);
    },
    { runs: 4, seed: 125003 },
  );
});

test("F2 pr: two transient reads do not stop a watch, the third does, and a good read resets the streak", async () => {
  await forAllAsync(
    "PrWatch failure streak",
    g.nat(6),
    async (ticks) => {
      faroState.set("prWatch", {});
      const open = {
        available: true,
        reason: null,
        pr: { number: 13, url: "https://github.com/acme/app/pull/13", title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: "a".repeat(40) },
        checks: { passing: 0, failing: 0, pending: 0, failed: [] },
        threads: [],
        watching: null,
      };
      let reads = 0;
      const notes = [];
      const watch = new Pr.PrWatch(
        async (note) => void notes.push(note),
        async () => {
          reads++;
          return { ...open, available: false, reason: "gh hiccup", pr: null };
        },
      );
      const cwd = `/r-${ticks}-${Math.random()}`;
      watch.watch(cwd, "A1", 3);
      for (let i = 0; i < ticks; i++) await watch.tick({});
      assert.equal(reads, Math.min(ticks, 3));
      assert.equal(notes.length, ticks >= 3 ? 1 : 0);
      if (notes.length) {
        assert.match(notes[0].title, /PR watch stopped/);
        assert.match(notes[0].body, /gh hiccup/);
      }
      faroState.set("prWatch", {});
    },
    { runs: 7, seed: 125004 },
  );
});

test("F2 mission: a transient git failure is asked again, not cached as 'no PR'", async () => {
  await forAllAsync(
    "CardPrs transient failure",
    g.nat(4),
    async (failures) => {
      let branches = 0;
      const now = 1_000_000;
      const cards = new MissionPr.CardPrs({
        branchOf: async () => {
          branches++;
          if (branches <= failures) throw new Error("index.lock");
          return "main";
        },
        read: async () => {
          throw new Error("gh should not be asked for main");
        },
        now: () => now,
      });
      const cwd = `/w-${failures}-${Math.random()}`;
      for (let i = 0; i < failures; i++) {
        const view = cards.lookup([{ cwd }]);
        assert.equal(view.pending, 1);
        await settle();
        assert.equal(view.prs[cwd], undefined, "a failed read is not a cached answer");
      }
      const good = cards.lookup([{ cwd }]);
      assert.equal(good.pending, 1);
      await settle();
      const settled = cards.lookup([{ cwd }]);
      assert.equal(settled.pending, 0);
      assert.equal(settled.prs[cwd], null);
      assert.equal(branches, failures + 1);
    },
    { runs: 5, seed: 125005 },
  );
});
// ── F1: a failed git read is not a clean tree, and the scope stays repo-relative ───────────────

test("F1 git: dirtyPathsOrNull tells a failed read from a clean tree", async () => {
  if (!hasGit) return;
  const plain = await tmp("faro-prop-plain-");
  const repo = await makeRepo("faro-prop-dirty-");
  const dirty = join(repo, "dirty.txt");
  await forAllAsync(
    "dirtyPathsOrNull",
    g.oneOf("plain", "clean", "dirty", "relative", "missing"),
    async (state) => {
      await rm(dirty, { force: true });
      if (state === "plain") return assert.equal(await Git.dirtyPathsOrNull(plain), null);
      if (state === "relative") return assert.equal(await Git.dirtyPathsOrNull("relative/folder"), null);
      if (state === "missing") return assert.equal(await Git.dirtyPathsOrNull(join(plain, "missing")), null);
      if (state === "dirty") {
        await writeFile(dirty, "work\n");
        assert.deepEqual(await Git.dirtyPathsOrNull(repo), ["dirty.txt"]);
        return;
      }
      assert.deepEqual(await Git.dirtyPathsOrNull(repo), []);
    },
    { runs: 4, seed: 126001 },
  );
  assert.deepEqual(await Git.dirtyPaths(plain), [], "the old entry point still tolerates a failed read");
});

test("F1 hardchecks: an untracked file in a subfolder keeps its repo-relative path", async (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const repo = await makeRepo("faro-prop-hard-");
  const sub = join(repo, "sub");
  await mkdir(sub, { recursive: true });
  await forAllAsync(
    "hard checks subfolder",
    g.oneOf("secret.ts", "api.ts", "token.ts", "key.ts"),
    async (name) => {
      const file = join(sub, name);
      await writeFile(file, 'export const key = "AKIA1234567890ABCDEF";\n');
      Hard.resetHardChecks();
      const view = await Hard.readHardChecks(sub, { fresh: true });
      assert.deepEqual(view.secrets.map((s) => s.path), [`sub/${name}`]);
      await rm(file, { force: true });
    },
    { runs: 1, seed: 126002 },
  );
});

// ── F1/F2: symlinks never turn an outside edit into a routine one ──────────────────────────────

async function linkWorld(prefix) {
  const repo = await makeRepo(prefix);
  const outside = await tmp(`${prefix}out-`);
  const linked = await canLink(outside, join(repo, "link"), process.platform === "win32" ? "junction" : "dir");
  return { repo, outside, linked };
}
const approveWorld = () => {
  const responses = [];
  const deps = {
    judge: async () => null,
    respond: async (agentId, requestId, response) => void responses.push({ agentId, requestId, response }),
    setMeta: async () => undefined,
    append: async () => undefined,
    push: async () => undefined,
    now: () => Date.now(),
  };
  return { responses, approve: new Approve.ApproveForMe(deps) };
};
const approveAgent = (cwd) => ({ id: "agent-1234567", background: false, cwd, metadata: { [ApproveShared.ACCESS_META]: ApproveShared.ACCESS_APPROVE } });
const editRequest = (id, filePath) => ({
  id,
  kind: "tool",
  name: "Write",
  detail: { type: "write", filePath },
  actions: [
    { id: "allow-once", behavior: "allow", label: "Allow once" },
    { id: "deny", behavior: "deny", label: "Deny" },
  ],
});

test("F1 approve: a repo symlink that leads outside is left to you, a real inside file is routine", async (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const { repo, outside, linked } = await linkWorld("faro-prop-approve-");
  if (!linked) return t.skip("symlinks are not available here");
  const { responses, approve } = approveWorld();
  const agent = approveAgent(repo);
  await forAllAsync(
    "approve escaping symlink",
    g.oneOf("secret.txt", "token.txt", "id_rsa", "a/b.txt"),
    async (name) => {
      await mkdir(join(outside, name, ".."), { recursive: true });
      await writeFile(join(outside, name), "TOKEN=secret\n");
      assert.equal(await approve.handle(agent, editRequest(`r-${name}`, join(repo, "link", name)), true), false);
    },
    { runs: 2, seed: 126003 },
  );
  assert.equal(responses.length, 0);
  await writeFile(join(repo, "inside.txt"), "hello\n");
  assert.equal(await approve.handle(agent, editRequest("r-inside", join(repo, "inside.txt")), true), true);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].response.behavior, "allow");
});

test("F1 actions: fileDiff masks an untracked symlink instead of reading its target", async (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const { repo, outside, linked } = await linkWorld("faro-prop-diff-");
  if (!linked) return t.skip("symlinks are not available here");
  await forAllAsync(
    "fileDiff symlink",
    g.oneOf("secret.txt", "token.txt", "a/b.txt", "id_rsa"),
    async (name) => {
      await mkdir(join(outside, name, ".."), { recursive: true });
      await writeFile(join(outside, name), "TOKEN=super-secret-value\n");
      // Where git lists the untracked link depends on the platform: a Win32 junction is a folder
      // ("?? link/", expanded to "link/<name>"), a POSIX symlink is one entry ("?? link"). Ask for
      // the file through the link and, when git doesn't list it, for the link itself: both masked.
      const out = await Actions.fileDiff(repo, `link/${name}`).catch(async (error) => {
        assert.match(String(error?.message), /no changes/);
        return Actions.fileDiff(repo, "link");
      });
      assert.match(out.diff, /symlink/i);
      assert.doesNotMatch(out.diff, /super-secret-value/);
    },
    { runs: 1, seed: 126004 },
  );
  await writeFile(join(repo, "plain.txt"), "hello\n");
  assert.match((await Actions.fileDiff(repo, "plain.txt")).diff, /\+hello/);
});

test("F1 lab: only a 40..64 hex commit is treated as a commit, not as an option or a short id", async () => {
  if (!hasGit) return;
  const repo = await makeRepo("faro-prop-lab-");
  await forAllAsync(
    "lab commit ids",
    g.record({ hex: g.bool(), len: g.int(0, 70), prefix: g.oneOf("", "-", "--") }),
    async ({ hex, len, prefix }) => {
      const id = prefix + (hex ? "a" : "g").repeat(len);
      let message = null;
      try {
        await Lab.createSandbox(repo, id);
      } catch (error) {
        message = String(error?.message ?? error);
      }
      const valid = /^[0-9a-f]{40,64}$/i.test(id);
      assert.equal(/isn't a commit/.test(message ?? ""), !valid, JSON.stringify(id));
    },
    { runs: 4, seed: 126005 },
  );
});

// ── 1.23: the checks track starts once, hands over once, and is stopped once ───────────────────

test("1.23 checks: no writer is started when every lane is blocked", async () => {
  const cwd = await tmp("faro-prop-checks-");
  await forAllAsync(
    "startChecksTrack blocked",
    g.int(0, 7),
    async (mask) => {
      Fleet.invalidateFleet();
      const { paseo, created } = checksWorld();
      const lead = { id: `lead-block-${mask}-${Math.random().toString(36).slice(2)}`, workspaceId: null, cwd, provider: "claude/claude-opus-5-5" };
      const blocked = [0, 1, 2].filter((i) => mask & (1 << i)).map((i) => ["claude*", "codex*", "google*"][i]);
      const child = await Fleet.startChecksTrack(paseo, { routeBlocked: blocked }, lead, "Add a CSV export with date filters");
      assert.equal(!!child, mask !== 7);
      assert.equal(created.length, mask === 7 ? 0 : 1);
      clearTrack(lead.id);
    },
    { runs: 8, seed: 126006 },
  );
});

test("1.23 checks: two turn starts in one tick spawn one writer, not two", async () => {
  const cwd = await tmp("faro-prop-checks-one-");
  await forAllAsync(
    "startChecksTrack concurrency",
    g.int(2, 5),
    async (count) => {
      Fleet.invalidateFleet();
      const { paseo, created } = checksWorld();
      const lead = { id: `lead-race-${count}-${Math.random().toString(36).slice(2)}`, workspaceId: null, cwd, provider: "claude/claude-opus-5-5" };
      const results = await Promise.all(Array.from({ length: count }, () => Fleet.startChecksTrack(paseo, null, lead, "Add a CSV export with date filters")));
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(created.length, 1);
      assert.equal(Fleet.checksTrackOf(lead.id)?.agentId, results.find(Boolean));
      clearTrack(lead.id);
    },
    { runs: 5, seed: 126007 },
  );
});

test("1.23 checks: a finished writer is handed to its lead exactly once", async () => {
  await forAllAsync(
    "checksHandover once",
    g.int(1, 5),
    async (calls) => {
      const { paseo, statuses } = checksWorld();
      const lead = `lead-hand-${calls}-${Math.random().toString(36).slice(2)}`;
      const child = `writer-hand-${calls}-${Math.random().toString(36).slice(2)}`;
      statuses.set(lead, "running");
      statuses.set(child, "idle");
      Fleet.checksTracks.set(lead, { agentId: child, at: Date.now(), lane: "codex/gpt-6.1" });
      const answers = [];
      for (let i = 0; i < calls; i++) answers.push(await Fleet.checksHandover(paseo, child));
      assert.equal(answers.filter(Boolean).length, 1);
      assert.match(answers.find(Boolean).text, /checks track/);
      Fleet.checksTracks.delete(lead);
    },
    { runs: 5, seed: 126008 },
  );
});

test("1.23 checks: a lead that ends without collecting stops the writer; a collected one is left alone", async () => {
  await forAllAsync(
    "settleChecksTrack",
    g.int(0, 15),
    async (bits) => {
      const { paseo, archived, statuses } = checksWorld();
      const lead = `lead-settle-${bits}`;
      const child = `writer-settle-${bits}-${Math.random().toString(36).slice(2)}`;
      const busy = !!(bits & 1);
      const collected = !!(bits & 2);
      const expired = !!(bits & 4);
      const failed = !!(bits & 8);
      statuses.set(child, busy ? "running" : "idle");
      Fleet.checksTracks.set(lead, {
        agentId: child,
        at: Date.now(),
        lane: "codex/gpt-6.1",
        ...(collected ? { collected: true } : {}),
        ...(expired ? { expired: true } : {}),
        ...(failed ? { failed: "rate limited" } : {}),
      });
      await Fleet.settleChecksTrack(paseo, lead);
      const stops = busy && !collected && !expired && !failed;
      assert.equal(archived.includes(child), stops);
      assert.equal(Fleet.checksTracks.has(lead), !stops);
      Fleet.checksTracks.delete(lead);
    },
    { runs: 16, seed: 126009 },
  );
});

test("1.23 checks: a writer past the deadline is stopped and steered once, then never again", async () => {
  await forAllAsync(
    "expireChecksTrack",
    g.record({ writer: g.oneOf("running", "initializing", "idle", "error"), lead: g.oneOf("running", "idle") }),
    async ({ writer, lead: leadStatus }) => {
      const { paseo, archived, statuses } = checksWorld();
      const lead = `lead-expire-${writer}-${leadStatus}-${Math.random().toString(36).slice(2)}`;
      const child = `writer-expire-${writer}-${Math.random().toString(36).slice(2)}`;
      statuses.set(lead, leadStatus);
      statuses.set(child, writer);
      Fleet.checksTracks.set(lead, { agentId: child, at: Date.now(), lane: "codex/gpt-6.1" });
      const first = await Fleet.expireChecksTrack(paseo, lead);
      const busy = writer === "running" || writer === "initializing";
      assert.equal(archived.includes(child), busy);
      assert.equal(!!first, busy && leadStatus === "running");
      const second = await Fleet.expireChecksTrack(paseo, lead);
      assert.equal(second, null);
      assert.equal(archived.filter((id) => id === child).length, busy ? 1 : 0);
      Fleet.checksTracks.delete(lead);
    },
    { runs: 8, seed: 126010 },
  );
});

// ── F1/F4: worker claims, routed Claude providers and the served Spanish pack ──────────────────

test("F1 worker: a compact faro-result round-trips, and the old fenced and prose forms still read", () => {
  const claims = g.record({
    status: g.oneOf(null, "DONE", "DONE_WITH_CONCERNS", "NEEDS_CONTEXT", "BLOCKED"),
    files: g.array(g.oneOf("src/a.ts", "src/b.ts", "", "  "), 3),
    check: g.oneOf(null, "", "npm test", "  pnpm test  "),
    checkPassed: g.oneOf(true, false, null),
    blockers: g.array(g.oneOf("x", "y", "", "  "), 3),
  });
  const normalized = (c) => ({
    status: c.status,
    files: c.files.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()).slice(0, 200),
    check: typeof c.check === "string" && c.check.trim() ? c.check.trim().slice(0, 300) : null,
    checkPassed: typeof c.checkPassed === "boolean" ? c.checkPassed : null,
    blockers: c.blockers.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()).slice(0, 10),
  });
  forAll(
    "compactClaim round-trip",
    claims,
    (one) => {
      const line = Worker.compactClaim(one);
      assert.deepEqual(Worker.parseWorkerResult(`before\n${line}\nafter`), normalized(one));
      const fenced = "```faro-result\n" + JSON.stringify(one) + "\n```";
      if (one.status) assert.deepEqual(Worker.parseWorkerResult(fenced), normalized(one));
      else assert.equal(Worker.parseWorkerResult(fenced), null);
      if (one.status) assert.equal(Worker.parseWorkerResult(`Status: ${one.status}`).status, one.status);
    },
    { runs: 100, seed: 127001 },
  );
});

test("F1 worker: a DONE claim with no change is UNVERIFIED, and a failing check is DONE_WITH_CONCERNS", () => {
  const claim = (files) => ({ status: "DONE", files, check: null, checkPassed: null, blockers: [] });
  exhaustive("verifyClaim laws", ["build", "debug", "ui", "quick"], (kind) => {
    assert.equal(Worker.verifyClaim(claim([]), kind, [], null).status, "UNVERIFIED");
    assert.equal(Worker.verifyClaim(claim([]), kind, ["src/a.ts"], null).status, "DONE");
    assert.equal(Worker.verifyClaim(claim(["src/a.ts"]), kind, ["src/a.ts"], null).status, "DONE");
    assert.equal(Worker.verifyClaim(claim(["src/a.ts"]), kind, ["src/a.ts"], { ok: false, excerpt: "FAIL" }).status, "DONE_WITH_CONCERNS");
    assert.equal(Worker.verifyClaim(claim(["src/a.ts"]), kind, ["src/a.ts"], { ok: true, excerpt: "" }).status, "DONE");
    assert.equal(Worker.verifyClaim(null, kind, [], null).status, "UNVERIFIED");
  });
  assert.equal(Worker.verifyClaim({ status: "DONE_WITH_CONCERNS", files: [], check: null, checkPassed: null, blockers: [] }, "build", [], null).status, "DONE_WITH_CONCERNS");
});

test("1.21 turns: the Claude provider set follows the daemon's extends chain", async () => {
  const providers = {
    claude: {},
    "claude-orq": { extends: "claude" },
    "claude-lean": { extends: "claude" },
    codex: {},
    "codex-lb": { extends: "codex" },
    plain: {},
  };
  const paseo = { config: { get: async () => ({ config: { agents: { providers } } }) } };
  const set = await Turns.claudeProviders(paseo);
  assert.ok(set.has("claude"));
  assert.ok(set.has("claude-orq"));
  assert.ok(set.has("claude-lean"));
  assert.equal(set.has("codex-lb"), false);
  assert.equal(set.has("plain"), false);
  for (const name of ["claude-orq", "claude-lean"]) assert.ok(set.has(`claude/${name}`.split("/")[0]));
});

test("F4 i18n: the daemon's Spanish pack round-trips and keeps the same version", () => {
  const pack = I18n.esPack();
  const encoded = I18n.esPackBase64();
  const decoded = I18n.decodeEsPack(encoded);
  assert.deepEqual(decoded, pack);
  assert.equal(decoded.version, pack.version);
  assert.ok(Object.keys(pack.strings).length > 100);
  assert.deepEqual(I18n.decodeEsPack(I18n.esPackBase64()), pack);
});

test("1.23 prefs: a blocked lane is dropped from workhorses and per-kind pins too", () => {
  const cases = g.record({
    blocked: g.array(g.oneOf("claude*", "codex*", "*haiku*", "", "  "), 3),
    horses: g.array(g.oneOf("claude/claude-sonnet-*", "codex/gpt-6.1", "claude/claude-haiku-5-5@max", " * "), 3),
    override: g.oneOf(null, "claude/claude-haiku-5-5", "codex/gpt-6.1", "google/gemini-4"),
  });
  forAll(
    "prefsOf",
    cases,
    ({ blocked, horses, override }) => {
      const prefs = Fleet.prefsOf({ routeBlocked: blocked, routeWorkhorses: horses, routeOverrides: override ? { build: override } : {} });
      const clean = Router.cleanGlobs(blocked);
      const wantHorses = Router.cleanGlobs(horses, 8).filter((entry) => !Router.keyBlocked(Router.splitHorse(entry).glob, clean));
      assert.deepEqual(prefs.blocked, clean);
      assert.deepEqual(prefs.workhorses, wantHorses);
      assert.deepEqual(prefs.overrides, override && !Router.keyBlocked(override, clean) ? { build: override } : {});
    },
    { runs: 100, seed: 127002 },
  );
});

test("F3 accounts: laneRefusal explains every reason a move may not start", () => {
  const cases = g.record({
    account: g.bool(),
    paid: g.bool(),
    accountsPolicy: g.oneOf("own", "ask", "never"),
    paidPolicy: g.oneOf("allowed", "ask", "never"),
    confirmed: g.bool(),
    which: g.oneOf("account", "paid"),
  });
  forAll(
    "laneRefusal",
    cases,
    (c) => {
      const lanes = { family: "claude", policy: { accounts: c.accountsPolicy, paid: c.paidPolicy }, account: c.account ? { key: "a" } : null, paid: c.paid ? { key: "p" } : null };
      const why = Accounts.laneRefusal(lanes, c.which, c.confirmed);
      if (c.which === "account") assert.equal(why === null, c.accountsPolicy !== "never" && c.account);
      else assert.equal(why === null, c.paidPolicy !== "never" && c.paid && (c.paidPolicy !== "ask" || c.confirmed));
    },
    { runs: 100, seed: 127003 },
  );
});



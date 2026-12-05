import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");
const { trustRepo, forgetTrust, allowCheck } = await load("/server/trust.ts");
const { invalidateFleet } = await load("/server/fleet.ts");
const H = await load("/shared/hive.ts");
const { REVIEW_FORMAT } = await load("/shared/review-format.ts");

// 2.0, the review at the end of a swarm: one model from a vendor that built little or none of it reads
// the merged diff, Faro runs the findings' commands and keeps the ones that fail, and one fix round is
// kept only when the check still passes. Part one is pure (the pickers, the prompts, the clause, the
// schema); part two runs whole swarms in real git worktrees against a fake Paseo whose models "work"
// by writing files, as v2-hive-ladder.test.mjs does. A repro command that really runs is a real
// `node --test` in the merged worktree.

// ── 1. The pure pieces ─────────────────────────────────────────────────────────────────────────────

const lane = (key, vendor, tier = "std") => ({ key, vendor, tier });

{
  assert.equal(H.HIVE_REVIEW_MIN_STEPS, 2);
  assert.equal(H.HIVE_REVIEW_DIFF_BYTES, 60 * 1024);
  assert.equal(H.HIVE_REVIEW_TIMEOUT_MS, 8 * 60_000);
  assert.ok(H.HIVE_FIX_TIMEOUT_MS >= H.HIVE_REVIEW_TIMEOUT_MS);
  assert.equal(H.HIVE_REVIEW_NEEDS_CHECK, true);
  console.log("ok: the review's caps are named constants");
}

// reviewerCandidates: a vendor that built none first, then the one that built the fewest, never a lane under the cutoff.
{
  const ranked = [
    { score: 9, lane: lane("claude/sonnet", "anthropic") },
    { score: 7, lane: lane("codex/gpt", "openai") },
    { score: 5, lane: lane("antigravity/flash", "google", "fast") },
    { score: 4, lane: lane("opencode/kimi", "moonshot", "max") },
  ];
  const keys = (r) => r.map((c) => c.pick.lane.key);
  assert.deepEqual(keys(H.reviewerCandidates(ranked, { anthropic: 2, openai: 1 })), ["antigravity/flash", "opencode/kimi", "codex/gpt", "claude/sonnet"], "unbuilt vendors first, then the fewest built");
  assert.deepEqual(H.reviewerCandidates(ranked, { anthropic: 2, openai: 1 }).map((c) => c.builtBy), [0, 0, 1, 2]);
  assert.deepEqual(keys(H.reviewerCandidates(ranked, { anthropic: 2, openai: 2, google: 2, moonshot: 1 })), ["opencode/kimi", "claude/sonnet", "codex/gpt", "antigravity/flash"], "all built: the fewest, the router's order on a tie");
  assert.deepEqual(keys(H.reviewerCandidates(ranked, {})), ["claude/sonnet", "codex/gpt", "antigravity/flash", "opencode/kimi"], "no builders known: the router's order");
  // The spend setting filters, and a lane under the cutoff is not a lane.
  const noKimi = (p) => !p.lane.key.startsWith("opencode/");
  assert.deepEqual(keys(H.reviewerCandidates(ranked, { anthropic: 2 }, noKimi)), ["codex/gpt", "antigravity/flash", "claude/sonnet"]);
  assert.deepEqual(H.reviewerCandidates([{ score: -5, lane: lane("a/b", "x") }], {}), []);
  assert.deepEqual(H.reviewerCandidates([], {}), []);
  // The avoid penalty (-8) is how the router asks to avoid the builders' vendors: it must not hide the only lane there is.
  const penalised = [{ score: -6, scoreParts: [{ key: "avoid", points: -8 }], lane: lane("claude/sonnet", "anthropic") }];
  assert.deepEqual(keys(H.reviewerCandidates(penalised, { anthropic: 3 })), ["claude/sonnet"]);
  assert.deepEqual(H.reviewerCandidates([{ score: -14, scoreParts: [{ key: "avoid", points: -8 }], lane: lane("claude/sonnet", "anthropic") }], {}), [], "...but a lane that was poor stays out");
  console.log("ok: reviewerCandidates puts a vendor that built nothing first, then the one that built the fewest");
}

// fixerCandidates: another vendor than the reviewer, never its own lane, its own vendor last.
{
  const ranked = [
    { score: 8, lane: lane("claude/sonnet", "anthropic"), scoreParts: [{ key: "avoid", points: -8 }] },
    { score: 6, lane: lane("claude/haiku", "anthropic", "fast"), scoreParts: [{ key: "avoid", points: -8 }] },
    { score: 3, lane: lane("codex/gpt", "openai") },
    { score: -4.5, lane: lane("opencode/kimi", "moonshot", "max") },
    { score: -6, lane: lane("antigravity/flash", "google", "fast") },
  ];
  const keys = (r) => r.map((c) => c.pick.lane.key);
  const reviewer = { key: "claude/sonnet", vendor: "anthropic" };
  assert.deepEqual(keys(H.fixerCandidates(ranked, reviewer)), ["codex/gpt", "opencode/kimi", "claude/haiku"], "other vendors first; the reviewer's own lane and a lane under the cutoff are out");
  assert.deepEqual(H.fixerCandidates(ranked, reviewer).map((c) => c.sameVendor), [false, false, true]);
  assert.deepEqual(keys(H.fixerCandidates(ranked, reviewer, (p) => p.lane.vendor !== "openai")), ["opencode/kimi", "claude/haiku"], "the spend setting can take a vendor away");
  assert.deepEqual(keys(H.fixerCandidates(ranked.slice(0, 2), reviewer)), ["claude/haiku"], "one vendor only: its other lane, the penalty lifted");
  assert.deepEqual(H.fixerCandidates([], { key: "k", vendor: "v" }), []);
  console.log("ok: fixerCandidates takes another vendor first and never the reviewer's own lane");
}

// reviewClause: one short clause for every outcome.
{
  const clause = (r) => H.reviewClause(H.hiveReview.parse(r));
  const GPT = { lane: "GPT-6.2 Astra", vendor: "openai" };
  assert.equal(clause({ ...GPT, found: 3, reproduced: 1, dropped: 2, fixer: "Sonnet 5.5", fixed: 1 }), "Review (GPT-6.2 Astra): 3 found, 1 reproduced, fixed.");
  assert.equal(clause({ ...GPT, found: 4, reproduced: 3, dropped: 1, fixer: "Sonnet 5.5", fixed: 2 }), "Review (GPT-6.2 Astra): 4 found, 3 reproduced, 2 fixed, 1 open.");
  assert.equal(clause({ ...GPT, found: 4, reproduced: 3, fixer: "Sonnet 5.5", fixed: 0 }), "Review (GPT-6.2 Astra): 4 found, 3 reproduced, still open.");
  assert.equal(clause({ ...GPT, found: 2, reproduced: 2, fixer: "Sonnet 5.5", reverted: true }), "Review (GPT-6.2 Astra): 2 found, 2 reproduced, fix undone, 2 open.");
  assert.equal(clause({ ...GPT, found: 2, reproduced: 2 }), "Review (GPT-6.2 Astra): 2 found, 2 reproduced, not fixed.");
  assert.equal(clause({ ...GPT, found: 3, dropped: 3 }), "Review (GPT-6.2 Astra): 3 found, none reproduced.");
  assert.equal(clause({ ...GPT, found: 3, unproven: 3 }), "Review (GPT-6.2 Astra): 3 found, unproven (the repo's commands aren't trusted to run), none fixed.");
  assert.equal(clause({ ...GPT }), "Review (GPT-6.2 Astra): no findings.");
  assert.equal(clause({ ...GPT, state: "failed", note: "No answer within 8 min." }), "Review (GPT-6.2 Astra): no answer within 8 min.");
  assert.equal(clause({ state: "skipped", note: "The swarm's budget was reached: tokens." }), "Review skipped: the swarm's budget was reached: tokens.");
  assert.equal(clause({ state: "skipped", note: "No model has quota to review it" }), "Review skipped: no model has quota to review it.");
  console.log("ok: reviewClause is one short clause");
}

// reviewPrompt and reviewFixPrompt.
{
  const diff = { stat: " src/a.ts | 2 +-\n 1 file changed", patch: "diff --git a/src/a.ts b/src/a.ts\n+const x = `y`;\n+```\n", files: 1, cut: false };
  const prompt = H.reviewPrompt("Add the A feature", diff);
  assert.ok(prompt.includes(REVIEW_FORMAT), "the reply format asks for findings with a command");
  assert.match(prompt, /## The goal\nAdd the A feature/);
  assert.match(prompt, /## The change \(1 file, against the commit the swarm started from\)\n src\/a\.ts \| 2 \+-/);
  assert.match(prompt, /\n````diff\ndiff --git a\/src\/a\.ts[^]*\n````\n/, "a fence longer than anything in the patch");
  assert.match(prompt, /Read-only: change nothing/);
  assert.doesNotMatch(prompt, /cut at/);
  assert.match(H.reviewPrompt("t", { ...diff, cut: true }), /\(The patch was cut at 60 KB\.\)/);
  assert.match(H.reviewPrompt("t", { ...diff, patch: "" }), /There is no patch to show/);
  assert.ok(H.reviewPrompt("x".repeat(5000), diff).includes(`${"x".repeat(H.HIVE_REVIEW_GOAL_CHARS)}…`));
  assert.equal(H.reviewPrompt("t", diff).split(REVIEW_FORMAT).length, 2, "the format once");

  const found = [{ file: "src/a.ts", line: 12, sev: "high", fix: "Guard the empty list", repro_cmd: "node --test tests/a.test.mjs", proven: true, reason: "exits 1: the problem shows", proof: "1 failed" }];
  const fix = H.reviewFixPrompt("Add the A feature", found, "npm test");
  assert.match(fix, /you are the one fix round|You are the one fix round/);
  assert.match(fix, /\[high\] src\/a\.ts:12: Guard the empty list/);
  assert.match(fix, /repro: node --test tests\/a\.test\.mjs/);
  assert.match(fix, /Then run `npm test`/);
  assert.match(fix, /Never skip, weaken or delete a test/);
  assert.doesNotMatch(H.reviewFixPrompt("t", found, null), /Then run/);
  console.log("ok: the reviewer reads the goal and the diff in the reply format; the fixer gets only what reproduced");
}

// The schema: a record from before has no review; a partial one fills its defaults.
{
  const step = { text: "do", files: [], needs: [], wave: 1, state: "ok", agentId: "a", model: "m", note: null, secs: 3 };
  const view = {
    id: "hv-1", task: "t", state: "done", message: "m", size: 4, workspaceId: "w", cwd: "/c", branch: null,
    planner: { agentId: null, model: null, state: "ok" },
    steps: [step], check: null, final: null, startedAt: "2026-12-05T00:00:00Z", endedAt: null,
  };
  assert.equal(H.hiveView.parse(view).review, undefined, "an old record has no review");
  const parsed = H.hiveView.parse({ ...view, review: { lane: "GPT-6.1", found: 2 } }).review;
  assert.deepEqual(parsed, { state: "done", lane: "GPT-6.1", vendor: null, fixer: null, found: 2, reproduced: 0, dropped: 0, unproven: 0, fixed: 0, reverted: false, note: "" });
  assert.deepEqual(H.hiveView.parse({ ...view, review: {} }).review, H.hiveReview.parse({}));
  assert.equal(H.hiveView.parse({ ...view, review: { state: "skipped", note: "x" } }).review.state, "skipped");
  assert.throws(() => H.hiveView.parse({ ...view, review: { state: "maybe" } }));
  assert.throws(() => H.hiveView.parse({ ...view, review: { found: "two" } }));
  console.log("ok: records from before still parse, and a partial review fills its defaults");
}

// ── Whole swarms ───────────────────────────────────────────────────────────────────────────────────

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = mkdtempSync(join(tmpdir(), "faro-review-"));
let nRepo = 0;
/**
 * A git repository with a project check (`.faro/check`, which fails while a source file says BAD) and a
 * test a reviewer can name as a repro (`node --test tests/bug.test.mjs`, which fails while src/s0.ts says BUG).
 * With `gate: false` there is no check Faro may run.
 */
function makeRepo({ gate = true } = {}) {
  const repo = join(tmp, `repo${++nRepo}`);
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "tests"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "README.md"), "# Demo\n");
  writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
  writeFileSync(
    join(repo, "tests", "bug.test.mjs"),
    [
      'import assert from "node:assert";',
      'import { existsSync, readFileSync } from "node:fs";',
      'const bad = existsSync("src/s0.ts") && readFileSync("src/s0.ts", "utf8").includes("BUG");',
      'assert.ok(!bad, "src/s0.ts still has the BUG marker");',
    ].join("\n") + "\n",
  );
  if (gate) {
    mkdirSync(join(repo, ".faro"), { recursive: true });
    writeFileSync(join(repo, ".faro", "check"), "node gate.mjs\n");
    writeFileSync(
      join(repo, "gate.mjs"),
      [
        'import { readdirSync, readFileSync } from "node:fs";',
        'const bad = readdirSync("src").filter((f) => readFileSync("src/" + f, "utf8").includes("BAD"));',
        'if (bad.length) { console.log("FAIL gate: src/" + bad[0] + " has the BAD marker"); console.log("1 failed, 0 passed"); process.exit(1); }',
        'console.log("gate ok");',
      ].join("\n") + "\n",
    );
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return repo;
}

const models = (...ids) => ids.map((id, i) => ({ id, label: id, isDefault: i === 1, thinkingOptions: [{ id: "medium" }, { id: "high" }] }));
const CLAUDE = { provider: "claude", label: "Claude", status: "ready", models: models("claude-haiku-5-5", "claude-sonnet-5-5") };
const CODEX = { provider: "codex", label: "Codex", status: "ready", models: models("gpt-6-luna", "gpt-6.1") };
const GEMINI = { provider: "antigravity", label: "Antigravity", status: "ready", models: models("gemini-4-flash", "gemini-4-neon") };
/** A paid OpenCode lane: allowed by "any" spend only. */
const KIMI = { provider: "opencode", label: "OpenCode", status: "ready", models: models("opencode-go/kimi-k3.1-pro") };
const vendorOf = (provider) => ({ claude: "anthropic", codex: "openai", antigravity: "google", opencode: "moonshot" })[provider.split("/")[0]];

let n = 0;
/** A Paseo whose workspaces are real worktrees and whose agents act through `behave`. `snapshot` is the fleet, read live. */
function fakePaseo(behave, snapshot) {
  const log = { created: [], runs: [], archived: [], reloads: [] };
  const agents = new Map();
  const handle = (id) => ({
    id,
    async waitForFinish() {
      return agents.get(id).first;
    },
    async run(text) {
      log.runs.push({ id, text });
      return idle;
    },
    async reload() {
      log.reloads.push(id);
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
      return {
        id,
        directory: dir,
        agents: {
          async create(agentOpts) {
            const meta = agentOpts.metadata?.["faro.hive"] ?? {};
            const agentId = `ag${++n}`;
            const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir, provider: agentOpts.config.provider };
            log.created.push({ ...info, prompt: agentOpts.prompt, metadata: agentOpts.metadata, labels: agentOpts.labels });
            const entry = { info, first: null };
            agents.set(agentId, entry);
            entry.first = Promise.resolve().then(() => behave({ ...info, prompt: agentOpts.prompt }));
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
const finished = (hives, workspaceId) => until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));
const BUG = "export const s0 = 'BUG';\n";
const GOOD = "export const s0 = 'GOOD';\n";
/** A finding as the reviewer's JSON block gives it. */
const answer = (findings) => ({ status: "idle", lastMessage: `Two things stand out.\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\`\n` });
const REPRO = "node --test tests/bug.test.mjs";
const BUG_FINDING = { file: "src/s0.ts", line: 1, sev: "high", repro_cmd: REPRO, fix: "Remove the BUG marker from src/s0.ts" };
const NO_CMD_FINDING = { file: "src/s1.ts", sev: "low", fix: "Rename the constant" };
/** Step 0 writes the bug the check does not mind; the others write a harmless line. */
const buggy = ({ step, dir }) => write(dir, `src/s${step}.ts`, step === 0 ? BUG : `export const s${step} = true;\n`);
const harmless = ({ step, dir }) => write(dir, `src/s${step}.ts`, `export const s${step} = true;\n`);

/**
 * Runs a swarm of `steps` single-file steps and waits for it to end. `worker`, `reviewer` and `fixer` are
 * what those models do; `snapshot` is the fleet (an array, read live).
 */
async function swarm({ snapshot = [CLAUDE, CODEX, GEMINI], steps = 2, worker = harmless, reviewer, fixer, values = null, clock = {}, repo, size = 2, task = "Do the steps" }) {
  const behave = (call) => {
    if (call.role === "planner") {
      write(call.dir, ".faro/swarm.md", Array.from({ length: steps }, (_, i) => `- [ ] Step ${i + 1} (files: src/s${i}.ts)`).join("\n") + "\n");
      return idle;
    }
    if (call.role === "reviewer") return (reviewer ? reviewer(call) : undefined) ?? answer([]);
    if (call.role === "fixer") return (fixer ? fixer(call) : undefined) ?? idle;
    return worker(call) ?? idle;
  };
  const { paseo, log } = fakePaseo(behave, snapshot);
  // The router keeps the fleet it read for a minute: each swarm here has its own.
  invalidateFleet();
  const notes = [];
  const hives = new Hives(async (note) => notes.push(note), clock);
  const { id, workspaceId } = await hives.start(paseo, values, { cwd: repo, projectId: "p", task, size });
  const h = await finished(hives, workspaceId);
  const by = (role) => log.created.filter((c) => c.role === role);
  return { h, id, hives, paseo, log, notes, by };
}

/** The same, in a repo whose check is trusted (so a finding's command may run). */
async function trusted(opts) {
  const repo = makeRepo();
  await trustRepo(repo);
  try {
    return await swarm({ ...opts, repo });
  } finally {
    await forgetTrust(repo);
  }
}

// ── 2. A reviewer from a vendor that built none of it, in the merged worktree, read-only ───────────
{
  const { h, by, notes } = await trusted({ worker: buggy, reviewer: () => answer([]) });
  assert.equal(h.state, "done", h.message + JSON.stringify(h.steps));
  const [reviewer] = by("reviewer");
  assert.equal(by("reviewer").length, 1, "one reviewer");
  assert.equal(by("fixer").length, 0, "no findings, no fixer");
  const builders = new Set(by("worker").map((w) => vendorOf(w.provider)));
  assert.ok(builders.size >= 1 && builders.size <= 2);
  assert.ok(!builders.has(vendorOf(reviewer.provider)), `reviewer ${reviewer.provider} must be a vendor that built nothing (builders: ${[...builders]})`);
  assert.equal(reviewer.dir, h.cwd, "it starts in the merged worktree");
  assert.equal(reviewer.metadata["faro.role"], "critic", "the create hook starts a critic read-only");
  assert.equal(reviewer.labels["faro/role"], "hive");
  assert.equal(reviewer.metadata["faro.hive"].role, "reviewer");
  assert.equal(reviewer.metadata["faro.route.kind"], "review");
  // The brief: the goal, the merged diff against where the swarm started, and the reply format; no worker's report.
  assert.ok(reviewer.prompt.includes(REVIEW_FORMAT));
  assert.match(reviewer.prompt, /## The goal\nDo the steps/);
  assert.match(reviewer.prompt, /src\/s0\.ts/);
  assert.match(reviewer.prompt, /\+export const s0 = 'BUG';/, "the patch itself");
  assert.match(reviewer.prompt, /## The change \(2 files/);
  assert.equal(h.review.state, "done");
  assert.equal(h.review.vendor, vendorOf(reviewer.provider));
  assert.deepEqual([h.review.found, h.review.reproduced, h.review.fixed, h.review.reverted], [0, 0, 0, false]);
  assert.match(h.message, /All 2 steps merged and the check passes\. Review \(.+\): no findings\.$/);
  assert.match(notes.at(-1).body, /Review \(.+\): no findings\./, "the notification carries the clause");
  assert.match(git(h.cwd, "log", "-1", "--format=%s"), /^Swarm step \d/, "nothing was committed by the review");
  console.log("ok: the reviewer is a vendor that built none of the steps, reads the merged diff in the merged worktree, read-only");
}

// ── 3. A reproduced finding: one fix round, the check passes, the fix is kept ──────────────────────
{
  let preFix = null;
  const { h, by, log, notes } = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING, NO_CMD_FINDING, { ...NO_CMD_FINDING, repro_cmd: "rm -rf src", fix: "A command that is refused" }]),
    fixer: ({ dir }) => {
      preFix = git(dir, "rev-parse", "HEAD");
      write(dir, "src/s0.ts", GOOD);
    },
  });
  assert.equal(h.state, "done", h.message);
  const [reviewer] = by("reviewer");
  const [fixer] = by("fixer");
  assert.equal(by("fixer").length, 1, "one fix round");
  assert.equal(log.runs.length, 0, "and no second turn for anybody");
  assert.notEqual(vendorOf(fixer.provider), vendorOf(reviewer.provider), `${reviewer.provider} reviewed, ${fixer.provider} fixed: another vendor`);
  assert.equal(fixer.dir, h.cwd, "it fixes in the merged worktree");
  assert.equal(fixer.metadata["faro.role"], undefined, "a fixer writes: no read-only role");
  // It was told only what reproduced (file:line, the command, the fix), not what was dropped.
  assert.match(fixer.prompt, /src\/s0\.ts:1: Remove the BUG marker/);
  assert.ok(fixer.prompt.includes(`repro: ${REPRO}`));
  assert.doesNotMatch(fixer.prompt, /Rename the constant|A command that is refused/);
  assert.match(fixer.prompt, /Then run `node gate\.mjs`/);
  // The record and the clause.
  assert.equal(h.review.state, "done");
  assert.deepEqual([h.review.found, h.review.reproduced, h.review.dropped, h.review.unproven, h.review.fixed, h.review.reverted], [3, 1, 2, 0, 1, false], h.review.note);
  assert.equal(h.review.fixer, fixer.provider.split("/").slice(1).join("/"));
  assert.match(h.review.note, /Kept: the check passes and 1 of 1 commands now pass\./);
  assert.match(h.message, /Review \(.+\): 3 found, 1 reproduced, fixed\.$/);
  assert.match(notes.at(-1).body, /3 found, 1 reproduced, fixed\./);
  // The fix is a commit on the swarm's branch, on top of what was merged, and nothing is left over.
  assert.equal(git(h.cwd, "log", "-1", "--format=%s"), "Swarm: fix what the review reproduced");
  assert.equal(git(h.cwd, "rev-parse", "HEAD~1"), preFix);
  assert.equal(readFileSync(join(h.cwd, "src", "s0.ts"), "utf8"), GOOD);
  assert.equal(git(h.cwd, "status", "--porcelain", "--untracked-files=no"), "");
  assert.equal(h.final.ok, true, "the swarm's check record is of the tree it ships");
  // The reviewer and the fixer are in the swarm's spend: the planner, two workers, a reviewer and a fixer.
  assert.equal(h.spend.tokens, 5000);
  console.log("ok: a reproduced finding gets one fix round by another vendor, and the fix is kept when the check passes");
}

// ── 3b. A fixer that commits its own fix (it was told not to): the change is judged like any other ───
{
  const commit = (dir, message) => {
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", message);
  };
  // The check passes and the finding's command now passes: kept, as one commit of Faro's, on top of what was merged.
  let preFix = null;
  const kept = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      preFix = git(dir, "rev-parse", "HEAD");
      write(dir, "src/s0.ts", GOOD);
      commit(dir, "the fixer's own commit");
    },
  });
  assert.equal(kept.h.state, "done", kept.h.message);
  assert.deepEqual([kept.h.review.reproduced, kept.h.review.fixed, kept.h.review.reverted], [1, 1, false], kept.h.review.note);
  assert.match(kept.h.review.note, /Kept: the check passes and 1 of 1 commands now pass\./);
  assert.equal(git(kept.h.cwd, "log", "-1", "--format=%s"), "Swarm: fix what the review reproduced", "one commit, Faro's, not the fixer's own");
  assert.equal(git(kept.h.cwd, "rev-parse", "HEAD~1"), preFix);
  assert.equal(readFileSync(join(kept.h.cwd, "src", "s0.ts"), "utf8"), GOOD);
  assert.equal(git(kept.h.cwd, "status", "--porcelain", "--untracked-files=no"), "");

  // The same, but the committed change breaks the check: back to the commit it started from, nothing left over.
  let before = null;
  const broke = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      before = git(dir, "rev-parse", "HEAD");
      write(dir, "src/s0.ts", "export const s0 = 'BAD';\n");
      write(dir, "src/extra.ts", "export const extra = 1;\n");
      commit(dir, "the fixer's own commit");
    },
  });
  assert.equal(git(broke.h.cwd, "rev-parse", "HEAD"), before, "its commit is gone");
  assert.equal(readFileSync(join(broke.h.cwd, "src", "s0.ts"), "utf8"), BUG);
  assert.equal(existsSync(join(broke.h.cwd, "src", "extra.ts")), false);
  assert.equal(git(broke.h.cwd, "status", "--porcelain", "--untracked-files=no"), "");
  assert.deepEqual([broke.h.review.fixed, broke.h.review.reverted], [0, true]);
  assert.match(broke.h.review.note, /The check failed after the fix\. Undone\./);

  // A committed change that weakens nothing but fixes nothing is "None of the findings' commands passes", not "changed nothing".
  let was = null;
  const noop = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      was = git(dir, "rev-parse", "HEAD");
      write(dir, "src/notes.ts", "export const notes = 1;\n");
      commit(dir, "notes");
    },
  });
  assert.equal(git(noop.h.cwd, "rev-parse", "HEAD"), was);
  assert.equal(existsSync(join(noop.h.cwd, "src", "notes.ts")), false);
  assert.match(noop.h.review.note, /None of the findings' commands passes after the fix\. Undone\./);

  // An empty commit is still nothing, and it is not left behind.
  let empty = null;
  const none = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      empty = git(dir, "rev-parse", "HEAD");
      git(dir, "commit", "-q", "--allow-empty", "-m", "nothing");
    },
  });
  assert.match(none.h.review.note, /The fixer changed nothing/);
  assert.equal(git(none.h.cwd, "rev-parse", "HEAD"), empty);

  // A fixer that rewinds history instead (a reset over a merged commit) has left the commit it started from: undone, not kept.
  let start = null;
  const rewound = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      start = git(dir, "rev-parse", "HEAD");
      git(dir, "reset", "-q", "--hard", "HEAD~1");
      write(dir, "src/s0.ts", GOOD);
      commit(dir, "rewritten");
    },
  });
  assert.equal(git(rewound.h.cwd, "rev-parse", "HEAD"), start, "back where the review found it");
  assert.match(rewound.h.review.note, /moved the worktree off the commit it started from/);
  assert.equal(rewound.h.review.reverted, true);
  assert.equal(readFileSync(join(rewound.h.cwd, "src", "s0.ts"), "utf8"), BUG);
  console.log("ok: a fixer's own commit is judged like any other change: kept when it holds, undone when it doesn't");
}

// ── 3c. A fixer that leaves the swarm's branch: undone onto the branch it started on, no other branch moved ───
{
  const commit = (dir, message) => {
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", message);
  };
  /** What is left in the swarm's worktree: the branch and commit it is on now, and the tip of `other`. */
  const left = (h, other) => ({
    onBranch: git(h.cwd, "rev-parse", "--abbrev-ref", "HEAD"),
    head: git(h.cwd, "rev-parse", "HEAD"),
    tip: git(h.cwd, "rev-parse", other),
  });
  const seen = {};
  const start = (dir) => {
    seen.branch = git(dir, "rev-parse", "--abbrev-ref", "HEAD");
    seen.head = git(dir, "rev-parse", "HEAD");
  };

  // `git switch -c fix-x` and a commit there: its ancestry still contains the commit it started from, which is not enough.
  const created = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      start(dir);
      git(dir, "switch", "-q", "-c", "fix-x");
      write(dir, "src/s0.ts", GOOD);
      commit(dir, "the fixer's own commit on its own branch");
      seen.tip = git(dir, "rev-parse", "HEAD");
    },
  });
  let got = left(created.h, "fix-x");
  assert.notEqual(seen.branch, "fix-x");
  assert.deepEqual([got.onBranch, got.head], [seen.branch, seen.head], "the worktree is back on the swarm's branch, at the commit it started from");
  assert.equal(got.tip, seen.tip, "fix-x is where the fixer left it: not reset, not committed to");
  assert.match(created.h.review.note, /moved the worktree off the commit it started from/);
  assert.deepEqual([created.h.review.fixed, created.h.review.reverted], [0, true]);
  assert.equal(readFileSync(join(created.h.cwd, "src", "s0.ts"), "utf8"), BUG);
  assert.equal(git(created.h.cwd, "status", "--porcelain", "--untracked-files=no"), "");

  // An existing branch that contains the commit the fixer started from (here made by the reviewer, so it is there before the fixer): its tip is the fixer's commit, and stays.
  const existing = await trusted({
    worker: buggy,
    reviewer: ({ dir }) => {
      git(dir, "branch", "side");
      return answer([BUG_FINDING]);
    },
    fixer: ({ dir }) => {
      start(dir);
      git(dir, "switch", "-q", "side");
      write(dir, "src/s0.ts", GOOD);
      commit(dir, "the fixer's own commit on another branch");
      seen.tip = git(dir, "rev-parse", "HEAD");
    },
  });
  git(existing.h.cwd, "merge-base", "--is-ancestor", seen.head, "side"); // throws unless side contains the commit the fixer started from
  got = left(existing.h, "side");
  assert.deepEqual([got.onBranch, got.head], [seen.branch, seen.head]);
  assert.equal(got.tip, seen.tip, "the existing branch keeps the fixer's commit");
  assert.match(existing.h.review.note, /moved the worktree off the commit it started from/);
  assert.equal(readFileSync(join(existing.h.cwd, "src", "s0.ts"), "utf8"), BUG);

  // Switched to it without committing: HEAD never moved, but Faro's own commit would have landed on `side`.
  const bare = await trusted({
    worker: buggy,
    reviewer: ({ dir }) => {
      git(dir, "branch", "side");
      return answer([BUG_FINDING]);
    },
    fixer: ({ dir }) => {
      start(dir);
      git(dir, "switch", "-q", "side");
      write(dir, "src/s0.ts", GOOD);
    },
  });
  got = left(bare.h, "side");
  assert.deepEqual([got.onBranch, got.head, got.tip], [seen.branch, seen.head, seen.head], "side was not committed to");
  assert.match(bare.h.review.note, /moved the worktree off the commit it started from/);
  assert.equal(readFileSync(join(bare.h.cwd, "src", "s0.ts"), "utf8"), BUG);
  assert.equal(git(bare.h.cwd, "status", "--porcelain", "--untracked-files=no"), "");

  // A detached HEAD is off the branch too: back on it, and nothing else moves.
  const detached = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      start(dir);
      git(dir, "switch", "-q", "--detach");
      write(dir, "src/s0.ts", GOOD);
      commit(dir, "the fixer's own commit on a detached HEAD");
    },
  });
  got = left(detached.h, seen.branch);
  assert.deepEqual([got.onBranch, got.head, got.tip], [seen.branch, seen.head, seen.head]);
  assert.match(detached.h.review.note, /moved the worktree off the commit it started from/);
  assert.equal(readFileSync(join(detached.h.cwd, "src", "s0.ts"), "utf8"), BUG);

  // Control: a fixer that stays on the swarm's branch and commits there is still judged and kept.
  const stays = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      start(dir);
      write(dir, "src/s0.ts", GOOD);
      commit(dir, "the fixer's own commit");
    },
  });
  assert.equal(stays.h.review.fixed, 1, stays.h.review.note);
  assert.equal(git(stays.h.cwd, "rev-parse", "--abbrev-ref", "HEAD"), seen.branch);
  console.log("ok: a fixer that leaves the swarm's branch is undone onto it, and the branch it went to keeps its tip");
}

// ── 4. The check fails after the fix: the worktree goes back to the commit it was at ───────────────
{
  let preFix = null;
  const { h, by } = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      preFix = git(dir, "rev-parse", "HEAD");
      // The finding's command passes (no BUG), but the check rejects BAD; and a new file is left behind.
      write(dir, "src/s0.ts", "export const s0 = 'BAD';\n");
      write(dir, "src/extra.ts", "export const extra = 1;\n");
    },
  });
  assert.equal(h.state, "done", h.message);
  assert.equal(by("fixer").length, 1);
  assert.equal(git(h.cwd, "rev-parse", "HEAD"), preFix, "back to the commit before the fix");
  assert.equal(readFileSync(join(h.cwd, "src", "s0.ts"), "utf8"), BUG, "the tracked file is as it was");
  assert.equal(existsSync(join(h.cwd, "src", "extra.ts")), false, "and the file the fixer added is gone");
  assert.equal(git(h.cwd, "status", "--porcelain", "--untracked-files=no"), "");
  assert.deepEqual([h.review.found, h.review.reproduced, h.review.fixed, h.review.reverted], [1, 1, 0, true]);
  assert.match(h.review.note, /The check failed after the fix\. Undone\. Open: src\/s0\.ts:1\./);
  assert.match(h.message, /Review \(.+\): 1 found, 1 reproduced, fix undone, 1 open\.$/);
  assert.equal(h.final.ok, true, "the check record is still the merged tree's, which passed");
  console.log("ok: a fix that breaks the check is undone to the pre-fix commit, and the finding is reported open");
}

// ── 5. Other ways a fix does not make it ───────────────────────────────────────────────────────────
{
  // The fixer changes nothing.
  const none = await trusted({ worker: buggy, reviewer: () => answer([BUG_FINDING]), fixer: () => undefined });
  assert.equal(none.h.state, "done");
  assert.deepEqual([none.h.review.reproduced, none.h.review.fixed, none.h.review.reverted], [1, 0, false], "nothing to undo");
  assert.match(none.h.review.note, /The fixer changed nothing/);
  assert.match(none.h.message, /1 reproduced, still open\.$/);

  // The check passes but no finding's command does: the change proves nothing, and goes.
  let pre = null;
  const noop = await trusted({
    worker: buggy,
    reviewer: () => answer([BUG_FINDING]),
    fixer: ({ dir }) => {
      pre = git(dir, "rev-parse", "HEAD");
      write(dir, "src/notes.ts", "export const notes = 1;\n");
    },
  });
  assert.equal(git(noop.h.cwd, "rev-parse", "HEAD"), pre);
  assert.equal(existsSync(join(noop.h.cwd, "src", "notes.ts")), false);
  assert.deepEqual([noop.h.review.fixed, noop.h.review.reverted], [0, true]);
  assert.match(noop.h.review.note, /None of the findings' commands passes after the fix\. Undone\./);

  // A fix that makes the command pass by weakening a test is held, not kept.
  let held = null;
  const repo = makeRepo();
  writeFileSync(join(repo, "tests", "keep.test.mjs"), 'import assert from "node:assert";\nassert.equal(1, 1);\nassert.equal(2, 2);\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "a test to weaken");
  await trustRepo(repo);
  try {
    const weak = await swarm({
      repo,
      worker: buggy,
      reviewer: () => answer([BUG_FINDING]),
      fixer: ({ dir }) => {
        held = git(dir, "rev-parse", "HEAD");
        write(dir, "src/s0.ts", GOOD);
        write(dir, "tests/keep.test.mjs", 'import assert from "node:assert";\nassert.equal(1, 1);\n');
      },
    });
    assert.equal(git(weak.h.cwd, "rev-parse", "HEAD"), held, "undone");
    assert.match(weak.h.review.note, /Its change would hold the merge \(.*assertion/);
    assert.equal(weak.h.review.reverted, true);
    assert.match(readFileSync(join(weak.h.cwd, "tests", "keep.test.mjs"), "utf8"), /assert\.equal\(2, 2\)/, "the test is as it was");
  } finally {
    await forgetTrust(repo);
  }
  console.log("ok: a fix that changes nothing, proves nothing or weakens a test is not kept");
}

// ── 6. A repo Faro doesn't trust: nothing runs, nothing is fixed, the findings are reported as unproven ─
{
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { code: 1, stdout: "", stderr: "" };
  };
  let before = null;
  const { h, by } = await trusted({
    worker: buggy,
    reviewer: ({ dir }) => {
      before = git(dir, "rev-parse", "HEAD");
      return answer([BUG_FINDING, NO_CMD_FINDING]);
    },
    // The check ran and passed; the repo's command files are not trusted by the time the findings come.
    clock: { review: { trusted: async () => false, exec } },
  });
  assert.equal(h.state, "done", h.message);
  assert.deepEqual(calls, [], "no repro command ran");
  assert.equal(by("fixer").length, 0, "and nothing was fixed");
  assert.deepEqual([h.review.found, h.review.reproduced, h.review.dropped, h.review.unproven, h.review.fixed, h.review.fixer], [2, 0, 0, 2, 0, null]);
  assert.match(h.review.note, /did not re-run these findings' commands/);
  assert.match(h.review.note, /Not fixed: src\/s0\.ts:1, src\/s1\.ts\./, "the findings are named, as unproven");
  assert.match(h.message, /Review \(.+\): 2 found, unproven \(the repo's commands aren't trusted to run\), none fixed\.$/);
  assert.equal(git(h.cwd, "rev-parse", "HEAD"), before, "the merged tree is untouched");
  console.log("ok: in a repo Faro doesn't trust no command runs and no fix starts: the findings are reported as unproven");
}

// ── 6b. The default rule, with no test seam: a repro runs the repo's own scripts, so only where you trusted its
//        .faro files or allowed its check. A repo with no .faro files and nothing allowed is not that. ──────────
{
  const { reviewSwarm } = await load("/server/hive-review.ts");
  const dir = makeRepo({ gate: false });
  const base = git(dir, "rev-parse", "HEAD");
  write(dir, "src/s0.ts", BUG);
  write(dir, "package.json", JSON.stringify({ name: "x", scripts: { test: "node --test" } }));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "merged swarm");
  const calls = [];
  const started = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    return { code: 1, stdout: "FAIL\nAssertionError: BUG\n", stderr: "" };
  };
  const codex = { score: 5, scoreParts: [], lane: { key: "codex/gpt", vendor: "openai", tier: "std", provider: "codex", model: "gpt", modelLabel: "GPT" } };
  const host = (id) => ({
    values: null, cwd: dir, task: "make s0 good", check: "node gate.mjs", base,
    steps: [{ state: "ok", vendor: "anthropic" }, { state: "ok", vendor: "anthropic" }],
    repro: { exec },
    halted: () => false, budgetReason: () => null,
    route: async () => ({ kind: "review", picks: [codex], ranked: [codex], blocked: [] }),
    reserve: () => ({ release() {} }),
    start: async (role) => (started.push(role), `${role}-${id}`),
    wait: async () => idle,
    archive: async () => undefined,
    answer: async () => answer([BUG_FINDING]).lastMessage,
    raced: (job) => job, progress: () => undefined, spent: async () => undefined,
  });

  // Nothing trusted, nothing allowed: the finding is forwarded as unproven and no command runs.
  const bare = await reviewSwarm(host("bare"));
  assert.deepEqual(calls, [], "a bare repo's command is not run");
  assert.deepEqual(started, ["reviewer"], "and no fixer starts");
  assert.deepEqual([bare.review.found, bare.review.reproduced, bare.review.unproven, bare.review.fixed], [1, 0, 1, 0]);
  assert.match(bare.review.note, /you haven't trusted this repo's command files or allowed its check/);

  // You allowed its check: the repo's code may run, so the repro does.
  await allowCheck(dir, "npm test");
  try {
    const allowed = await reviewSwarm(host("allowed"));
    assert.deepEqual(calls, [REPRO], "the finding's command ran once");
    assert.deepEqual([allowed.review.reproduced, allowed.review.unproven], [1, 0]);
  } finally {
    await forgetTrust(dir);
  }
  console.log("ok: the swarm review runs a finding's command only where Faro may run the repo's own code");
}

// ── 7. Only what reproduces counts: a command that passes is dropped, and nothing is fixed ─────────
{
  const { h, by } = await trusted({
    worker: harmless,
    reviewer: () => answer([{ file: "src/s1.ts", line: 3, sev: "medium", repro_cmd: "node --test tests/bug.test.mjs", fix: "Not really a bug" }, NO_CMD_FINDING]),
  });
  assert.equal(h.state, "done");
  assert.equal(by("fixer").length, 0);
  assert.deepEqual([h.review.found, h.review.reproduced, h.review.dropped, h.review.fixed], [2, 0, 2, 0]);
  assert.match(h.review.note, /none reproduced\. 2 dropped, not shown \(1 passed when run, 1 no failing command\)/);
  assert.match(h.message, /Review \(.+\): 2 found, none reproduced\.$/);
  console.log("ok: a finding whose command passes, or that has none, is counted and dropped");
}

// ── 8. No usable lane, a spend setting that forbids, and a swarm's budget skip it with a note ───────
{
  // No lane has quota by the time the steps are merged.
  const fleet = [CLAUDE, CODEX];
  const gone = await trusted({
    snapshot: fleet,
    worker: (c) => {
      harmless(c);
      fleet.length = 0;
    },
    reviewer: () => assert.fail("no reviewer without a lane"),
  });
  assert.equal(gone.h.state, "done", gone.h.message);
  assert.equal(gone.by("reviewer").length, 0);
  assert.deepEqual([gone.h.review.state, gone.h.review.lane], ["skipped", null]);
  assert.equal(gone.h.review.note, "No model has quota to review it.");
  assert.match(gone.h.message, /the check passes\. Review skipped: no model has quota to review it\.$/);

  // Only a paid OpenCode lane is left, and the spend setting is "free".
  const paid = [CLAUDE, KIMI];
  const values = { routeSpend: "any", routeOpencode: "all" };
  const spend = await trusted({
    snapshot: paid,
    values,
    worker: (c) => {
      harmless(c);
      paid.splice(0, paid.length, KIMI);
      values.routeSpend = "free";
    },
    reviewer: () => assert.fail("spend forbids the only lane"),
  });
  assert.equal(spend.h.state, "done", spend.h.message);
  assert.equal(spend.by("reviewer").length, 0);
  // (The router already keeps a paid lane out of a "free" ranking; the review checks the setting again, see part 9.)
  assert.equal(spend.h.review.state, "skipped");
  assert.match(spend.h.review.note, /^(No model has quota to review it|The spend setting allows no review lane)\.$/);
  assert.match(spend.h.message, /Review skipped: /);

  // The swarm's own budget was reached by its steps.
  const budget = await trusted({ clock: { maxTokens: 2900 }, reviewer: () => assert.fail("the budget is spent") });
  assert.equal(budget.h.state, "done", budget.h.message);
  assert.equal(budget.by("reviewer").length, 0);
  assert.equal(budget.h.review.state, "skipped");
  assert.match(budget.h.review.note, /^The swarm's budget was reached: /);
  assert.match(budget.h.message, /Review skipped: the swarm's budget was reached: /);
  console.log("ok: no usable lane, a spend setting that forbids and a spent budget each skip the review with a note");
}

// ── 9. Nothing to review: one step, no check, an empty diff ─────────────────────────────────────────
{
  const one = await trusted({ steps: 1, reviewer: () => assert.fail("a single step is not reviewed") });
  assert.equal(one.h.state, "done", one.h.message);
  assert.equal(one.h.review, undefined);
  assert.deepEqual(one.log.created.map((c) => c.role), ["planner", "worker"], "no reviewer, no fixer");
  assert.doesNotMatch(one.h.message, /Review/);

  // No check Faro may run: nothing proves a finding or a fix, and the swarm ends as it always did.
  const repo = makeRepo({ gate: false });
  const none = await swarm({ repo, reviewer: () => assert.fail("no check, no review") });
  assert.equal(none.h.state, "done", none.h.message);
  assert.equal(none.h.review, undefined);
  assert.match(none.h.message, /The repo has no check Faro may run: review it\.$/);
  assert.equal(none.by("reviewer").length, 0);

  // The gates themselves, with a hand-made host: an empty merged diff, an unknown base, a stop and a dirty tree.
  const { reviewSwarm } = await load("/server/hive-review.ts");
  const dir = makeRepo();
  const base = git(dir, "rev-parse", "HEAD");
  write(dir, "src/new.ts", "export const n = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "a change");
  const host = (over = {}) => ({
    values: null, cwd: dir, task: "t", check: "node gate.mjs", base,
    steps: [{ state: "ok", vendor: "openai" }, { state: "ok", vendor: "google" }],
    halted: () => false, budgetReason: () => null,
    route: async () => assert.fail("not routed"), reserve: () => assert.fail("no slot asked"),
    start: async () => assert.fail("nothing started"), wait: async () => assert.fail("nothing waited for"),
    archive: async () => undefined, answer: async () => null, raced: (job) => job, progress: () => undefined, spent: async () => undefined,
    ...over,
  });
  const quiet = { review: null, stopped: false, final: null };
  assert.deepEqual(await reviewSwarm(host({ base: git(dir, "rev-parse", "HEAD") })), quiet, "HEAD is the base: the merged diff is empty");
  assert.deepEqual(await reviewSwarm(host({ base: null })), quiet, "no base commit known");
  assert.deepEqual(await reviewSwarm(host({ base: "0".repeat(40) })), quiet, "a base git can't read");
  assert.deepEqual(await reviewSwarm(host({ steps: [{ state: "ok", vendor: "openai" }] })), quiet);
  assert.deepEqual(await reviewSwarm(host({ check: null })), quiet);
  assert.deepEqual(await reviewSwarm(host({ halted: () => true })), quiet);
  write(dir, "src/new.ts", "export const n = 2;\n");
  const dirty = await reviewSwarm(host());
  assert.deepEqual([dirty.review.state, dirty.review.note], ["skipped", "The merged worktree has uncommitted changes."]);
  git(dir, "checkout", "--", "src/new.ts");
  const routed = [];
  const lone = await reviewSwarm(host({ route: async (req) => (routed.push(req), { kind: "review", picks: [], ranked: [], blocked: [] }) }));
  assert.deepEqual([lone.review.state, lone.review.note], ["skipped", "No model has quota to review it."]);
  assert.deepEqual(routed.map((r) => [r.kind, r.avoidVendors, r.ceiling]), [["review", ["openai", "google"], "std"]], "it asks for a review lane that avoids the builders' vendors, at most mid-tier");
  // Whatever the router offers, a lane the spend setting forbids is not used: a paid OpenCode lane under "free".
  const paidLane = { score: 5, lane: { key: "opencode/kimi", vendor: "moonshot", provider: "opencode", model: "opencode-go/kimi-k3.1-pro", modelLabel: "Kimi", tier: "max" } };
  const priced = await reviewSwarm(host({ values: { routeSpend: "free" }, route: async () => ({ kind: "review", picks: [paidLane], ranked: [paidLane], blocked: [] }) }));
  assert.deepEqual([priced.review.state, priced.review.note], ["skipped", "The spend setting allows no review lane."]);
  console.log("ok: a single step, a repo with no check, an empty diff, a stop and a dirty tree are not reviewed");
}

// ── 10. A reviewer that doesn't answer in time, or edits the tree, or is stopped ────────────────────
{
  // It never answers: the cap ends the wait, the swarm still ends done, and the review says so.
  const slow = await trusted({
    reviewer: () => new Promise(() => {}),
    clock: { pollMs: 20, review: { reviewMs: 150 } },
  });
  assert.equal(slow.h.state, "done", slow.h.message);
  assert.equal(slow.by("fixer").length, 0);
  assert.deepEqual([slow.h.review.state, slow.h.review.found], ["failed", 0]);
  assert.match(slow.h.review.note, /^No answer within \d+ min\.$/);
  assert.ok(slow.log.reloads.includes(slow.by("reviewer")[0].id), "its turn was cut at the cap");
  assert.match(slow.h.message, /Review \(.+\): no answer within \d+ min\.$/);

  // It was asked to read only; the provider let it write. Faro puts the tree back and still reads its findings.
  let head = null;
  const stray = await trusted({
    reviewer: ({ dir }) => {
      head = git(dir, "rev-parse", "HEAD");
      write(dir, "src/s0.ts", "export const s0 = 'EDITED BY THE REVIEWER';\n");
      write(dir, "src/scratch.ts", "x\n");
      return answer([]);
    },
  });
  assert.equal(git(stray.h.cwd, "rev-parse", "HEAD"), head);
  assert.equal(git(stray.h.cwd, "status", "--porcelain", "--untracked-files=no"), "");
  assert.equal(existsSync(join(stray.h.cwd, "src", "scratch.ts")), false);
  assert.match(stray.h.review.note, /It edited files: Faro undid that\./);

  // Stop while it reads: the reviewer is archived and the swarm reads Stopped.
  const repo = makeRepo();
  await trustRepo(repo);
  try {
    const behave = (call) => {
      if (call.role === "planner") {
        write(call.dir, ".faro/swarm.md", "- [ ] Step 1 (files: src/s0.ts)\n- [ ] Step 2 (files: src/s1.ts)\n");
        return idle;
      }
      if (call.role === "reviewer") return new Promise(() => {});
      return harmless(call) ?? idle;
    };
    const { paseo, log } = fakePaseo(behave, [CLAUDE, CODEX, GEMINI]);
    invalidateFleet();
    const hives = new Hives(async () => undefined, {});
    const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Do the steps", size: 2 });
    const reviewer = await until(() => log.created.find((c) => c.role === "reviewer"), Boolean);
    assert.equal(hives.byWorkspace(workspaceId).state, "checking");
    assert.equal(await hives.stop(paseo, id), true);
    const h = await finished(hives, workspaceId);
    assert.equal(h.state, "stopped");
    assert.equal(h.review, undefined);
    await until(() => log.archived, (a) => a.includes(reviewer.id));
  } finally {
    await forgetTrust(repo);
  }
  console.log("ok: a reviewer that times out, edits the tree or is stopped leaves the swarm in a clean state");
}

try {
  rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold a worktree's files a moment longer; the temp folder is cleaned later.
}

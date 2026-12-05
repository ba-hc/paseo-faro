import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Hives } = await load("/server/hive.ts");
const { trustRepo, forgetTrust } = await load("/server/trust.ts");
const { invalidateFleet } = await load("/server/fleet.ts");
const H = await load("/shared/hive.ts");

// 2.0 swarm ladder: the escalation rung goes to another vendor, and a frontier rung 4 follows it.
// Part one is pure (the pickers, the cap, the prompt, the schema); part two runs whole swarms in real
// git worktrees against a fake Paseo whose models "work" by writing files, as hive-server.test.mjs does.

// ── 1. frontierAllowed: 10 % of the steps, at least one ────────────────────────────────────────────
{
  assert.deepEqual([1, 2, 5, 10, 11, 16, 20, 21, 30, 31].map(H.frontierAllowed), [1, 1, 1, 1, 2, 2, 2, 3, 3, 4]);
  for (const bad of [NaN, Infinity, -Infinity, -5, 0, 0.5, 0.999]) assert.equal(H.frontierAllowed(bad), 0, String(bad));
  assert.equal(H.frontierAllowed(1.9), 1, "a fraction of a step is not a step");
  for (let total = 1; total <= 400; total++) {
    const n = H.frontierAllowed(total);
    assert.ok(n >= 1 && n <= total, `1 <= ${n} <= ${total}`);
    assert.ok(n <= H.escalationsAllowed(total), "the frontier never takes more steps than the tier above it");
    if (total > 1) assert.ok(H.frontierAllowed(total) >= H.frontierAllowed(total - 1), "monotone");
  }
  console.log("ok: frontierAllowed is 10 % of the steps, never under one");
}

// ── 2. pickEscalation: another vendor, never a lane already tried ───────────────────────────────────
{
  const lane = (key, vendor, tier = "std") => ({ key, vendor, tier });
  const haiku = lane("claude/haiku", "anthropic", "fast");
  const failed = { key: haiku.key, vendor: haiku.vendor };
  // The bug: the failed lane is not the top lane of its vendor, so the old pick (the first lane that
  // isn't the failed one) was Sonnet, the same vendor that had just missed twice.
  const ranked = [
    { score: 8.55, lane: lane("claude/sonnet", "anthropic") },
    { score: 1.55, lane: lane("codex/gpt", "openai") },
    { score: -3.25, lane: lane("claude/opus", "anthropic", "max") },
    { score: -4.25, lane: haiku },
  ];
  const oldPick = ranked.find((p) => p.score > -5 && p.lane.key !== haiku.key);
  assert.equal(oldPick.lane.key, "claude/sonnet", "the old rule really picked the failed vendor");
  const pick = H.pickEscalation(ranked, failed, new Set([haiku.key]));
  assert.deepEqual([pick.pick.lane.key, pick.sameVendor], ["codex/gpt", false]);

  // The router's soft -8 can't be the filter: a strong same-vendor lane outscores a weak other one.
  const soft = [
    { score: 0.55, lane: lane("claude/sonnet", "anthropic"), scoreParts: [{ key: "avoid", points: -8 }] },
    { score: -4.5, lane: lane("codex/weak", "openai", "fast") },
  ];
  assert.equal(soft[0].score > soft[1].score, true);
  assert.equal(H.pickEscalation(soft, failed, new Set([haiku.key])).pick.lane.key, "codex/weak", "the explicit vendor filter beats the score");

  // An other-vendor lane at or under the cutoff is not usable: back to the old pick, said to be the same vendor.
  const lowOther = [
    { score: 2, lane: lane("claude/sonnet", "anthropic") },
    { score: -5, lane: lane("codex/weak", "openai", "fast") },
  ];
  assert.deepEqual(((r) => [r.pick.lane.key, r.sameVendor])(H.pickEscalation(lowOther, failed, new Set([haiku.key]))), ["claude/sonnet", true]);

  // The avoid penalty must not hide the only usable lane (a one-vendor fleet): it is taken out for the fallback.
  const penalised = [{ score: -6, lane: lane("claude/sonnet", "anthropic"), scoreParts: [{ key: "avoid", points: -8 }] }];
  assert.deepEqual(((r) => [r.pick.lane.key, r.sameVendor])(H.pickEscalation(penalised, failed, new Set([haiku.key]))), ["claude/sonnet", true]);
  // ...but a lane that was already poor stays under the cutoff.
  assert.equal(H.pickEscalation([{ score: -14, lane: lane("claude/sonnet", "anthropic"), scoreParts: [{ key: "avoid", points: -8 }] }], failed, new Set([haiku.key])), null);

  // A lane tried on this step (a rate-limit hop) is skipped, the failed one too, even if it is the only lane left.
  assert.equal(H.pickEscalation(ranked, failed, new Set([haiku.key, "codex/gpt", "claude/sonnet", "claude/opus"])), null);
  assert.equal(H.pickEscalation([{ score: 3, lane: haiku }], failed, new Set([haiku.key])), null);
  assert.equal(H.pickEscalation([], failed, new Set()), null);
  console.log("ok: pickEscalation takes another vendor, skips tried lanes and falls back to the same vendor last");
}

// ── 3. pickFrontier: max or ultra, a vendor that hasn't tried, spend allowing ───────────────────────
{
  const lane = (key, vendor, tier) => ({ key, vendor, tier });
  const ranked = [
    { score: 7, lane: lane("claude/sonnet", "anthropic", "std") },
    { score: 6, lane: lane("claude/opus", "anthropic", "max") },
    { score: 5, lane: lane("codex/sol", "openai", "max") },
    { score: 4, lane: lane("antigravity/neon", "google", "max") },
    { score: 3, lane: lane("antigravity/flash", "google", "fast") },
    { score: 2, lane: lane("opencode/kimi-pro", "moonshot", "max") },
  ];
  const none = new Set();
  const asKey = (r) => (r ? [r.pick.lane.key, r.sameVendor] : null);
  // Vendors that tried are avoided even when their lane ranks first; fast and std lanes are never frontier.
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic"]), none)), ["codex/sol", false]);
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic", "openai"]), none)), ["antigravity/neon", false]);
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic", "openai", "google"]), none)), ["opencode/kimi-pro", false]);
  // Nothing fresh: an untried frontier lane of a vendor that tried, said to be the same vendor.
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic", "openai", "google", "moonshot"]), none)), ["claude/opus", true]);
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic", "openai", "google", "moonshot"]), new Set(["claude/opus"]))), ["codex/sol", true]);
  // Tried lanes are never picked, and with no frontier lane left the rung is skipped.
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic"]), new Set(["codex/sol"]))), ["antigravity/neon", false]);
  assert.equal(H.pickFrontier(ranked, none, new Set(["claude/opus", "codex/sol", "antigravity/neon", "opencode/kimi-pro"])), null);
  assert.equal(H.pickFrontier([ranked[0], ranked[4]], none, none), null, "a fleet with no max lane has no frontier");
  // Spend: a lane the setting forbids is not offered, so the next one (or none) is.
  const noOpencode = (p) => !p.lane.key.startsWith("opencode/");
  assert.deepEqual(asKey(H.pickFrontier(ranked, new Set(["anthropic", "openai", "google"]), none, noOpencode)), ["claude/opus", true]);
  assert.equal(H.pickFrontier([ranked[5]], none, none, noOpencode), null);
  // The score cutoff holds for a fresh vendor, and the avoid penalty is lifted only for the same-vendor fallback.
  assert.equal(H.pickFrontier([{ score: -5, lane: lane("codex/sol", "openai", "max") }], new Set(["anthropic"]), none), null);
  assert.deepEqual(
    asKey(H.pickFrontier([{ score: -4.5, lane: lane("claude/opus", "anthropic", "max"), scoreParts: [{ key: "avoid", points: -8 }] }], new Set(["anthropic"]), none)),
    ["claude/opus", true],
  );
  console.log("ok: pickFrontier wants a max lane from a new vendor, within spend, and falls back last");
}

// ── 4. frontierPrompt: every earlier try, what failed, what is owed ─────────────────────────────────
{
  const step = { index: 2, text: "Export the report as CSV", files: ["src/csv.ts"] };
  const long = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).concat("FAIL csv: 1 failed, 4 passed").join("\n");
  const tries = [
    { lane: "claude-haiku-5-5", vendor: "anthropic", rung: "first", kind: "empty", failure: null },
    { lane: "claude-haiku-5-5", vendor: "anthropic", rung: "repair", kind: "scope", failure: "README.md\npackage.json" },
    { lane: "gpt-6.1", vendor: "openai", rung: "escalate", kind: "check", failure: long },
  ];
  const prompt = H.frontierPrompt("Add CSV export", "- [ ] one\n- [ ] two\n- [ ] three", step, "npm test", tries);
  assert.match(prompt, /You build step 3 of a Faro swarm/, "the worker prompt is the base");
  assert.match(prompt, /## What was tried\n3 earlier turns, by cheaper models, tried this step/);
  // Every try, in order, with its lane and rung.
  const at = (re) => prompt.search(re);
  assert.ok(at(/1\. claude-haiku-5-5 \(first try\): it changed nothing that counts\./) >= 0);
  assert.ok(at(/2\. claude-haiku-5-5 \(same model, second turn\): it also edited files outside its step:\n```\nREADME\.md\npackage\.json\n```/) > at(/1\. claude-haiku/));
  assert.ok(at(/3\. gpt-6\.1 \(a tier up\): `npm test` still failed:/) > at(/2\. claude-haiku/));
  // A long check failure is cut to its last lines: the summary stays, the head goes.
  assert.match(prompt, /FAIL csv: 1 failed, 4 passed/);
  assert.match(prompt, /line 30\n/);
  assert.doesNotMatch(prompt, /line 1\n/, "only the tail of the failing check is kept");
  assert.doesNotMatch(prompt, /line 22\n/);
  // What is still owed, and the rules that stay.
  assert.match(prompt, /## What is still owed\nStep 3 isn't done: Faro merges it only when it changes something inside its files and `npm test` passes\./);
  assert.match(prompt, /Never skip, weaken or delete a test to make it pass\./);
  assert.match(prompt, /git diff/);

  // A held diff, a lone try, no check; and a fence in the failure can't close the prompt's own fence.
  const held = H.frontierPrompt("t", "p", step, null, [{ lane: "m", vendor: "v", rung: "first", kind: "hold", failure: "1 test removed\n```evil```" }]);
  assert.match(held, /^1\. m \(first try\): Faro wouldn't merge its diff:\n```\n1 test removed\n'''evil'''\n```$/m);
  assert.match(held, /^One earlier model tried this step/m);
  assert.doesNotMatch(held, /passes\./, "no check named, none claimed");

  // Many tries: the newest six, numbered as they were, with a note for the ones left out.
  const many = Array.from({ length: 8 }, (_, i) => ({ lane: `m${i + 1}`, vendor: "v", rung: "repair", kind: "empty", failure: null }));
  const text = H.frontierPrompt("t", "p", step, "x", many);
  assert.match(text, /\(2 older tries left out\.\)/);
  assert.match(text, /^3\. m3 \(same model, second turn\)/m);
  assert.doesNotMatch(text, /^2\. m2/m);

  // The trimmer on its own: head for a scope miss, tail for a check, a hard character cap, nothing for nothing.
  assert.equal(H.triedExcerpt({ kind: "check", failure: null }), "");
  assert.equal(H.triedExcerpt({ kind: "check", failure: "a\nb\nc\nd" }, 2), "c\nd");
  assert.equal(H.triedExcerpt({ kind: "scope", failure: "a\nb\nc\nd" }, 2), "a\nb");
  assert.equal(H.triedExcerpt({ kind: "check", failure: "x".repeat(900) }, 8, 100).length, 101);
  assert.equal(H.triedExcerpt({ kind: "check", failure: "a\r\nb\r\n" }), "a\nb");
  console.log("ok: frontierPrompt carries every earlier try, the failing tail and what is owed");
}

// ── 5. The schema, the ladder note ──────────────────────────────────────────────────────────────────
{
  const old = { text: "do", files: [], needs: [], wave: 1, state: "ok", agentId: "a", model: "m", note: null, secs: 3 };
  assert.equal(H.hiveStep.parse(old).rung, "first", "a record from before rungs existed");
  for (const rung of ["first", "repair", "escalate"]) assert.equal(H.hiveStep.parse({ ...old, rung }).rung, rung, `${rung} is still parseable`);
  assert.equal(H.hiveStep.parse({ ...old, rung: "frontier" }).rung, "frontier");
  assert.throws(() => H.hiveStep.parse({ ...old, rung: "supreme" }));
  // A whole saved swarm with one old step and one frontier step.
  const view = {
    id: "hv-1", task: "t", state: "partial", message: "m", size: 4, workspaceId: "w", cwd: "/c", branch: null,
    planner: { agentId: null, model: null, state: "ok" },
    steps: [{ ...old, rung: "escalate" }, { ...old, rung: "frontier" }],
    check: null, final: null, startedAt: "2026-12-05T00:00:00Z", endedAt: null,
  };
  assert.deepEqual(H.hiveView.parse(view).steps.map((s) => s.rung), ["escalate", "frontier"]);
  assert.equal(
    H.ladderNote([{ state: "ok", rung: "repair" }, { state: "ok", rung: "escalate" }, { state: "ok", rung: "frontier" }, { state: "failed", rung: "frontier" }]),
    "1 fixed after the check, 1 by a stronger model, 1 by a frontier model",
  );
  assert.equal(H.ladderNote([{ state: "ok", rung: "first" }, { state: "failed", rung: "frontier" }]), "", "a step that never merged is not counted");
  console.log("ok: old step records still parse, frontier is a rung, the note names it");
}

// ── Whole swarms ────────────────────────────────────────────────────────────────────────────────────

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = mkdtempSync(join(tmpdir(), "faro-ladder-"));
let nRepo = 0;
/** A git repository with one file, and (with `gate`) a `.faro/check` that fails while a source file says BAD. */
function makeRepo({ gate = false } = {}) {
  const repo = join(tmp, `repo${++nRepo}`);
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "README.md"), "# Demo\n");
  writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
  if (gate) {
    mkdirSync(join(repo, ".faro"), { recursive: true });
    writeFileSync(join(repo, ".faro", "check"), "node gate.mjs\n");
    writeFileSync(
      join(repo, "gate.mjs"),
      [
        'import { readdirSync, readFileSync } from "node:fs";',
        'const bad = readdirSync("src").filter((f) => readFileSync("src/" + f, "utf8").includes("BAD"));',
        'if (bad.length) { console.log("FAIL gate: src/" + bad[0] + " has the BAD marker"); console.log("expected GOOD, found BAD"); console.log("1 failed, 0 passed"); process.exit(1); }',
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
const CLAUDE_OPUS = { ...CLAUDE, models: models("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5") };
const CODEX = { provider: "codex", label: "Codex", status: "ready", models: models("gpt-6-luna", "gpt-6.1") };
const CODEX_SOL = { ...CODEX, models: models("gpt-6-luna", "gpt-6.1", "gpt-6-sol") };
const GEMINI = { provider: "antigravity", label: "Antigravity", status: "ready", models: models("gemini-4-flash", "gemini-4-neon") };
/** A paid OpenCode lane at the max tier: the only frontier lane in the spend tests. */
const KIMI = { provider: "opencode", label: "OpenCode", status: "ready", models: models("opencode-go/kimi-k3.1-pro") };
const vendorOf = (provider) => ({ claude: "anthropic", codex: "openai", antigravity: "google", opencode: "moonshot" })[provider.split("/")[0]];
const modelOf = (provider) => provider.split("/").slice(1).join("/");

let n = 0;
/**
 * A Paseo whose workspaces are real worktrees and whose agents act through `behave`, which also
 * sees the lane (`provider`) it was started on. `snapshot` is the fleet.
 */
function fakePaseo(behave, snapshot, opts = {}) {
  const log = { created: [], runs: [], archived: [] };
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
      const a = agents.get(id);
      if (a) a.archived = true;
      log.archived.push(id);
      return { archivedAt: "now" };
    },
    async refresh() {
      // `opts.usage(info)`: what an agent's usage meter reads (by role, say); the default is 1000 tokens for everyone.
      const usage = opts.usage ? opts.usage(agents.get(id)?.info) : { tokens: 1000, usd: 0.01 };
      return { agent: { id, metadata: { "faro.usage": usage } } };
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
            const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir, provider: agentOpts.config.provider, thinking: agentOpts.config.thinkingOptionId ?? null };
            log.created.push({ ...info, prompt: agentOpts.prompt });
            const entry = { info, turn: 1, first: null, archived: false };
            agents.set(agentId, entry);
            entry.first = Promise.resolve().then(() => behave({ ...info, prompt: agentOpts.prompt, turn: 1, archived: () => entry.archived }));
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
const planLine = (i, extra = "") => `- [ ] Step ${i + 1} (files: src/s${i}.ts${extra})`;
const finished = (hives, workspaceId) => until(() => hives.byWorkspace(workspaceId), (v) => ["done", "partial", "failed", "stopped"].includes(v?.state));

/** Runs a swarm of `steps` single-file steps; `work({ step, rung, provider, dir, prompt, turn })` is what each model does on a step. */
async function swarm({ snapshot, steps = 1, plan = null, work, values = null, clock = {}, repo = makeRepo(), size = 2, paseoOpts = {} }) {
  const behave = (call) => {
    if (call.role === "planner") {
      write(call.dir, ".faro/swarm.md", (plan ?? Array.from({ length: steps }, (_, i) => planLine(i))).join("\n") + "\n");
      return idle;
    }
    return work(call) ?? idle;
  };
  const { paseo, log } = fakePaseo(behave, snapshot, paseoOpts);
  // The router keeps the fleet it read for a minute: each swarm here has its own.
  invalidateFleet();
  const learned = [];
  const hives = new Hives(async () => undefined, clock, (o) => learned.push(o));
  const { id, workspaceId } = await hives.start(paseo, values, { cwd: repo, projectId: "p", task: "Do the steps", size });
  const h = await finished(hives, workspaceId);
  const workers = log.created.filter((c) => c.role === "worker");
  return { h, log, learned, workers, hives, paseo, id, workspaceId };
}
const fileOf = (step) => `src/s${step}.ts`;
const done = ({ step, dir }) => write(dir, fileOf(step), `export const s${step} = true;\n`);

// ── 6. The escalation rung goes to another vendor, and a step it fixes never reaches the frontier ───
{
  const { h, workers, learned } = await swarm({
    snapshot: [CLAUDE_OPUS, CODEX_SOL],
    // The first model and its repair change nothing; whoever is a tier up does the step.
    work: (c) => {
      if (c.rung === "escalate") done(c);
    },
  });
  assert.equal(h.state, "done", JSON.stringify(h.steps));
  assert.deepEqual(h.steps.map((s) => s.rung), ["escalate"]);
  assert.deepEqual(workers.map((w) => w.rung), ["first", "escalate"], "two workers: a frontier one would be a third");
  const [first, up] = workers;
  assert.notEqual(vendorOf(first.provider), vendorOf(up.provider), `${first.provider} -> ${up.provider}`);
  assert.notEqual(first.provider, up.provider);
  assert.equal(h.steps[0].vendor, vendorOf(up.provider), "the card names the vendor that did it");
  assert.doesNotMatch(h.steps[0].note, /same vendor/);
  assert.match(h.steps[0].note, /^Done by .+ after .+ missed\.$/);
  assert.deepEqual(learned.map((o) => [o.signal, o.rung]), [["failed", "repair"], ["verified", "escalate"]], "the router hears which rung did it");
  console.log("ok: the escalation rung avoids the vendor that failed, and stops there when it works");
}

// ── 7. One vendor only: it still escalates, to that vendor's next lane, and says so ─────────────────
{
  const { h, workers } = await swarm({
    snapshot: [CLAUDE],
    work: (c) => {
      if (c.rung === "escalate") done(c);
    },
  });
  assert.equal(h.state, "done", JSON.stringify(h.steps));
  assert.deepEqual(workers.map((w) => w.provider), ["claude/claude-haiku-5-5", "claude/claude-sonnet-5-5"]);
  assert.deepEqual(h.steps.map((s) => s.rung), ["escalate"]);
  console.log("ok: with no other vendor the escalation falls back to the same vendor's next lane");
}

// ── 8. The frontier rung: after escalation fails, from a third vendor, with every earlier try ───────
{
  const repo = makeRepo({ gate: true });
  await trustRepo(repo);
  try {
    const { h, workers, learned, log } = await swarm({
      repo,
      snapshot: [CLAUDE_OPUS, CODEX_SOL, GEMINI],
      work: (c) => {
        // The first model and its repair change nothing; the one a tier up writes what the check rejects;
        // the frontier model puts it right.
        if (c.rung === "escalate") write(c.dir, "src/s0.ts", "export const s0 = 'BAD';\n");
        if (c.rung === "frontier") write(c.dir, "src/s0.ts", "export const s0 = 'GOOD';\n");
      },
    });
    assert.equal(h.state, "done", JSON.stringify(h.steps) + h.message);
    assert.deepEqual(workers.map((w) => w.rung), ["first", "escalate", "frontier"], "frontier comes after the escalation, once");
    const [first, up, top] = workers;
    assert.equal(new Set([first, up, top].map((w) => vendorOf(w.provider))).size, 3, `three vendors: ${[first, up, top].map((w) => w.provider).join(" -> ")}`);
    assert.match(top.provider, /opus|sol|neon/, "a max-tier lane");
    assert.ok(["high", "xhigh"].includes(top.thinking), `escalation thinking, got ${top.thinking}`);
    assert.equal(log.runs.filter((r) => r.id === first.id).length, 1, "the first model had one repair turn, no more");
    assert.deepEqual(h.steps.map((s) => [s.state, s.rung, s.vendor]), [["ok", "frontier", vendorOf(top.provider)]]);
    assert.equal(h.steps[0].note, `Done by ${modelOf(top.provider)}, a frontier model, after ${modelOf(first.provider)}, ${modelOf(up.provider)} missed.`);
    assert.match(h.message, /\(1 by a frontier model\)/);

    // The prompt carries every earlier try, in order, and the check's failing lines.
    const p = top.prompt;
    const one = p.indexOf(`1. ${modelOf(first.provider)} (first try): it changed nothing that counts.`);
    const two = p.indexOf(`2. ${modelOf(first.provider)} (same model, second turn): it changed nothing that counts.`);
    const three = p.indexOf(`3. ${modelOf(up.provider)} (a tier up): \`node gate.mjs\` still failed:`);
    assert.ok(one >= 0 && two > one && three > two, p);
    assert.match(p, /FAIL gate: src\/s0\.ts has the BAD marker\nexpected GOOD, found BAD\n1 failed, 0 passed/);
    assert.match(p, /## What is still owed\nStep 1 isn't done: Faro merges it only when it changes something inside its files and `node gate\.mjs` passes\./);
    assert.match(p, /Do the steps/, "the task is still in it");
    // The escalation prompt, by contrast, is the old single-failure one.
    assert.doesNotMatch(up.prompt, /## What was tried/);

    // The router learns: the cheap lane and the one a tier up failed, the frontier lane merged it.
    assert.deepEqual(learned.map((o) => [o.signal, o.rung]), [["failed", "repair"], ["failed", "escalate"], ["verified", "frontier"]]);
  } finally {
    await forgetTrust(repo);
  }
  console.log("ok: a step the tier up misses goes to a frontier lane of a third vendor, with every earlier try");
}

// ── 9. All rungs fail: the step records the frontier as the last rung, one vendor, no other lane ────
{
  const { h, workers, learned } = await swarm({
    snapshot: [CLAUDE_OPUS],
    work: () => undefined, // nobody does anything
  });
  assert.equal(h.state, "failed", h.message);
  assert.deepEqual(workers.map((w) => w.provider), ["claude/claude-haiku-5-5", "claude/claude-sonnet-5-5", "claude/claude-opus-5"]);
  assert.deepEqual(workers.map((w) => w.rung), ["first", "escalate", "frontier"]);
  assert.deepEqual(h.steps.map((s) => [s.state, s.rung]), [["failed", "frontier"]], "the last rung it reached");
  assert.match(h.steps[0].note, /It changed nothing\. \(the frontier rung missed too\)$/);
  assert.deepEqual(learned.map((o) => [o.signal, o.rung]), [["failed", "repair"], ["failed", "escalate"], ["failed", "frontier"]]);
  console.log("ok: a step every rung missed ends failed at the frontier rung, and each lane is recorded");
}

// ── 10. The cap: 10 % of the steps may reach the frontier, at least one ─────────────────────────────
{
  const caps = { claude: 10, codex: 10, antigravity: 10, anthropic: 10, openai: 10, google: 10 };
  const { h, workers } = await swarm({
    snapshot: [CLAUDE_OPUS, CODEX_SOL, GEMINI],
    steps: 10,
    size: 4,
    clock: { caps },
    // Steps 1 to 3 (indices 0 to 2) are hard: only a frontier model does them. The other seven are easy.
    work: (c) => {
      if (c.step > 2 || c.rung === "frontier") done(c);
    },
  });
  assert.equal(H.escalationsAllowed(10), 3);
  assert.equal(H.frontierAllowed(10), 1);
  assert.equal(workers.filter((w) => w.rung === "frontier").length, 1, "10 steps allow one frontier turn");
  assert.equal(workers.filter((w) => w.rung === "escalate").length, 3, "all three hard steps went a tier up first");
  const hard = h.steps.slice(0, 3);
  assert.deepEqual(hard.map((s) => s.state).sort(), ["failed", "failed", "ok"]);
  assert.equal(hard.filter((s) => s.state === "ok")[0].rung, "frontier");
  assert.deepEqual(hard.filter((s) => s.state === "failed").map((s) => s.rung), ["escalate", "escalate"], "the others stopped at the tier up, as before");
  assert.ok(h.steps.slice(3).every((s) => s.state === "ok" && s.rung === "first"));
  assert.equal(h.state, "partial");
  console.log("ok: only 10 % of the steps (at least one) reach the frontier rung");
}

// ── 11. Spend: a frontier lane the spend setting forbids is not used, one it allows is ──────────────
{
  const fleet = [CLAUDE, CODEX, KIMI];
  const frontierOnly = (c) => {
    if (c.rung === "frontier") done(c);
  };
  // "cheap" (the default): the only max lane is a paid OpenCode one, so the rung is skipped and the step fails as it always did.
  const cheap = await swarm({ snapshot: fleet, work: frontierOnly, values: { routeSpend: "cheap", routeOpencode: "all" } });
  assert.equal(cheap.h.state, "failed", cheap.h.message);
  assert.deepEqual(cheap.workers.map((w) => w.rung), ["first", "escalate"], "no frontier worker was started");
  assert.deepEqual(cheap.h.steps.map((s) => [s.state, s.rung]), [["failed", "escalate"]]);
  assert.doesNotMatch(cheap.h.steps[0].note, /frontier/);
  // The same fleet with spend lifted: the paid lane is the frontier, from a vendor that hadn't tried.
  const any = await swarm({ snapshot: fleet, work: frontierOnly, values: { routeSpend: "any", routeOpencode: "all" } });
  assert.equal(any.h.state, "done", any.h.message + JSON.stringify(any.h.steps));
  assert.deepEqual(any.workers.map((w) => w.rung), ["first", "escalate", "frontier"]);
  assert.equal(any.workers[2].provider, "opencode/opencode-go/kimi-k3.1-pro");
  assert.deepEqual(any.h.steps.map((s) => s.rung), ["frontier"]);
  console.log("ok: the spend setting decides whether the frontier rung may run");
}

// ── Review fixes (2.0): committed work, a stale budget, dispose, Retry, a switched branch ───────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const commitsItself = ({ step, dir }) => {
  done({ step, dir });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "worker commit");
};

// ── 12. A worker that commits its own work still did the step; an empty commit did not ──────────────
{
  const ok = await swarm({ snapshot: [CLAUDE_OPUS, CODEX_SOL], work: commitsItself });
  assert.equal(ok.h.state, "done", ok.h.message + JSON.stringify(ok.h.steps));
  assert.deepEqual(ok.h.steps.map((s) => [s.state, s.rung]), [["ok", "first"]]);
  assert.deepEqual(ok.workers.map((w) => w.rung), ["first"], "no repair or escalation for work that was done");
  assert.ok(existsSync(join(ok.h.cwd, "src/s0.ts")), "and it reached the swarm's worktree");
  // The commit step has nothing left to commit and must not fail on that. The worker's commit is on the
  // swarm's branch; not "the newest", since commits made in the same second sort by parent order.
  assert.ok(git(ok.h.cwd, "log", "--format=%s").split("\n").includes("worker commit"), "the worker's own commit is on the swarm's branch");
  const empty = await swarm({
    snapshot: [CLAUDE],
    work: ({ dir }) => {
      git(dir, "commit", "-q", "--allow-empty", "-m", "nothing");
    },
  });
  assert.equal(empty.h.state, "failed");
  assert.match(empty.h.steps[0].note, /changed nothing/, "a commit that changes no file is still 'changed nothing'");
  console.log("ok: a step the worker committed itself counts, an empty commit does not");
}

// ── 13. The budget is read before each rung, not only after a step ends ─────────────────────────────
{
  const base = { snapshot: [CLAUDE_OPUS, CODEX_SOL, GEMINI], paseoOpts: { usage: (info) => (info?.role === "worker" ? { tokens: 1000, usd: 0.01 } : { tokens: 0, usd: null }) } };
  // 1000 tokens per worker against a 1500 ceiling: the first and the tier up cross it, so no frontier worker starts.
  const front = await swarm({ ...base, clock: { maxTokens: 1500 }, work: (c) => (c.rung === "frontier" ? done(c) : undefined) });
  assert.equal(front.h.state, "failed", front.h.message);
  assert.deepEqual(front.workers.map((w) => w.rung), ["first", "escalate"], "the ceiling the escalation crossed stops the frontier rung");
  // The first model alone crosses a 900 ceiling: the escalation is gated on the budget too.
  const up = await swarm({ ...base, clock: { maxTokens: 900 }, work: (c) => (c.rung === "escalate" ? done(c) : undefined) });
  assert.equal(up.h.state, "failed", up.h.message);
  assert.deepEqual(up.workers.map((w) => w.rung), ["first"], "no tier up once the budget is spent");
  assert.match(up.h.message, /budget/);
  console.log("ok: spend is tallied before the escalation and frontier gates");
}

// ── 14. dispose archives the models at work, as Stop does ───────────────────────────────────────────
{
  const behave = async (c) => {
    if (c.role === "planner") {
      write(c.dir, ".faro/swarm.md", [planLine(0), planLine(1)].join("\n") + "\n");
      return idle;
    }
    // A long turn: it ends when it is archived (or after 5 s, "the model finishing").
    for (let i = 0; i < 200 && !c.archived(); i++) await sleep(25);
    return idle;
  };
  const { paseo, log } = fakePaseo(behave, [CLAUDE]);
  invalidateFleet();
  const hives = new Hives(async () => undefined, { pollMs: 100 }, () => undefined);
  const { workspaceId } = await hives.start(paseo, null, { cwd: makeRepo(), projectId: "p", task: "Do the steps", size: 2 });
  await until(() => log.created.filter((c) => c.role === "worker").length, (k) => k === 2);
  const ids = log.created.filter((c) => c.role === "worker").map((c) => c.id);
  assert.doesNotThrow(() => hives.dispose());
  await until(() => ids.filter((id) => log.archived.includes(id)).length, (k) => k === 2, 5000);
  await finished(hives, workspaceId);
  // A daemon that can't archive must not make dispose throw.
  const dying = new Hives(async () => undefined, { pollMs: 100 }, () => undefined);
  const second = fakePaseo(behave, [CLAUDE]);
  await dying.start(second.paseo, null, { cwd: makeRepo(), projectId: "p", task: "Do the steps", size: 2 });
  await until(() => second.log.created.filter((c) => c.role === "worker").length, (k) => k === 2);
  second.paseo.agents.ref = () => {
    throw new Error("daemon gone");
  };
  assert.doesNotThrow(() => dying.dispose());
  console.log("ok: dispose archives the workers, best effort");
}

// ── 15. Retry takes the steps that were skipped because of a failed one; a worker that commits itself merges ──
{
  const heal = { on: false };
  const t = await swarm({
    snapshot: [CLAUDE],
    plan: ["- [ ] One (files: src/s0.ts)", "- [ ] Two (files: src/s1.ts; needs: 1)", "- [ ] Three (files: src/s2.ts; needs: 2)"],
    work: (c) => {
      if (c.step === 0 && !heal.on) return;
      if (c.step === 0) commitsItself(c);
      else done(c);
    },
  });
  assert.deepEqual(t.h.steps.map((s) => s.state), ["failed", "skipped", "skipped"]);
  heal.on = true;
  const r = await t.hives.retry(t.paseo, null, t.id);
  assert.deepEqual([r.ok, r.retried], [true, [0, 1, 2]], "the skipped steps are retried with the failed one");
  const h = await until(() => t.hives.byWorkspace(t.workspaceId), (v) => v.state !== "building" && v.state !== "checking");
  assert.equal(h.state, "done", h.message + JSON.stringify(h.steps.map((s) => [s.state, s.note])));
  assert.deepEqual(h.steps.map((s) => s.state), ["ok", "ok", "ok"]);
  assert.ok(h.steps.every((s) => !/Queued again|didn't make it/.test(s.note ?? "")), "no stale note is left on a retried step");
  for (const f of ["src/s0.ts", "src/s1.ts", "src/s2.ts"]) assert.ok(existsSync(join(h.cwd, f)), f);
  assert.equal((await t.hives.retry(t.paseo, null, t.id)).ok, false, "nothing is left to retry");
  // Asking for one step takes the skipped ones below it, however far down the chain.
  const only = await swarm({
    snapshot: [CLAUDE],
    plan: ["- [ ] One (files: src/s0.ts)", "- [ ] Two (files: src/s1.ts; needs: 1)", "- [ ] Three (files: src/s2.ts; needs: 2)"],
    work: (c) => {
      if (c.step === 0 && !heal.again) return;
      done(c);
    },
  });
  heal.again = true;
  const asked = await only.hives.retry(only.paseo, null, only.id, [0]);
  assert.deepEqual(asked.retried, [0, 1, 2]);
  await until(() => only.hives.byWorkspace(only.workspaceId), (v) => v.state !== "building" && v.state !== "checking");
  console.log("ok: Retry re-runs the skipped dependents, and merges a step the worker committed");
}

// ── 16. A worker that switches branch in its worktree is merged by its commit, not dropped ──────────
{
  const t = await swarm({
    snapshot: [CLAUDE],
    work: (c) => {
      git(c.dir, "checkout", "-q", "-b", "feature/my-own");
      done(c);
    },
  });
  assert.equal(t.h.state, "done", t.h.message + JSON.stringify(t.h.steps));
  assert.deepEqual(t.h.steps.map((s) => s.state), ["ok"]);
  assert.ok(existsSync(join(t.h.cwd, "src/s0.ts")), "the step's file is in the swarm's worktree: merging the old branch name would have said 'already up to date'");
  console.log("ok: a switched branch is merged by its commit");
}

// ── 17. Stop, then Retry: a worker still in its check does not come back to life ────────────────────
{
  const repo = makeRepo();
  mkdirSync(join(repo, ".faro"), { recursive: true });
  writeFileSync(join(repo, ".faro", "check"), "node slow.mjs\n");
  // A check that takes 3 s and fails while src/s0.ts exists: whoever finishes it next goes on to a repair turn.
  writeFileSync(join(repo, "slow.mjs"), 'import { existsSync } from "node:fs"; const bad = existsSync("src/s0.ts"); setTimeout(() => { if (bad) { console.log("FAIL slow: 1 failed, 0 passed"); process.exit(1); } console.log("ok: 1 passed"); }, 3000);\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "check");
  await trustRepo(repo);
  try {
    const behave = (c) => {
      if (c.role === "planner") {
        write(c.dir, ".faro/swarm.md", planLine(0) + "\n");
        return idle;
      }
      done(c);
      return idle;
    };
    const { paseo, log } = fakePaseo(behave, [CLAUDE]);
    invalidateFleet();
    const hives = new Hives(async () => undefined, { pollMs: 200 }, () => undefined);
    const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Do the steps", size: 2 });
    await until(() => hives.byWorkspace(workspaceId), (v) => v?.steps[0]?.state === "check", 40_000);
    const old = log.created.find((c) => c.role === "worker").id;
    await hives.stop(paseo, id);
    await until(() => hives.byWorkspace(workspaceId), (v) => v.state === "stopped");
    await until(() => hives.stops.has(id), (stopping) => !stopping); // Retry is refused while the run winds down
    const r = await hives.retry(paseo, null, id);
    assert.equal(r.ok, true, r.message);
    await sleep(4500); // the old worker's check ends in the meantime
    assert.deepEqual(log.runs.filter((x) => x.id === old), [], "the old worker was not sent a repair turn after Stop and Retry");
    await hives.stop(paseo, id);
    await finished(hives, workspaceId);
  } finally {
    await forgetTrust(repo);
  }
  console.log("ok: after Stop and Retry the old run's worker goes quiet");
}

// ── 18. Stop, then Retry: a worktree still being made does not overwrite the new run's record ───────
{
  const behave = (c) => {
    if (c.role === "planner") {
      write(c.dir, ".faro/swarm.md", planLine(0) + "\n");
      return idle;
    }
    done(c);
    return idle;
  };
  const { paseo } = fakePaseo(behave, [CLAUDE]);
  invalidateFleet();
  const hives = new Hives(async () => undefined, { pollMs: 100 }, () => undefined);
  const realCreate = paseo.workspaces.create.bind(paseo.workspaces);
  const realArchive = paseo.workspaces.archive.bind(paseo.workspaces);
  let release;
  const gate = new Promise((r) => (release = r));
  const made = [];
  const archivedSpaces = [];
  // The old run's creation: the folder exists at once, but the call returns only when the test lets it.
  paseo.workspaces.create = async (o) => {
    const ws = await realCreate(o);
    if (String(o.title ?? "").startsWith("⬡")) {
      made.push(ws.id);
      if (made.length === 1) await gate;
    }
    return ws;
  };
  paseo.workspaces.archive = async (wsId) => {
    archivedSpaces.push(wsId);
    return realArchive(wsId);
  };
  const { id, workspaceId } = await hives.start(paseo, null, { cwd: makeRepo(), projectId: "p", task: "Do the steps", size: 2 });
  await until(() => made.length, (len) => len === 1, 40_000);
  await hives.stop(paseo, id);
  await until(() => hives.byWorkspace(workspaceId), (v) => v.state === "stopped");
  await until(() => hives.live.has(id), (live) => !live); // Retry is refused while the run winds down
  const r = await hives.retry(paseo, null, id);
  assert.equal(r.ok, true, r.message);
  await until(() => made.length, (len) => len === 2, 40_000);
  const [oldWs, newWs] = made;
  await until(() => hives.all()[id].worktrees?.["0"]?.workspaceId, (w) => w === newWs);
  release(); // the old creation returns after the Retry
  await sleep(800);
  assert.equal(hives.all()[id].worktrees["0"].workspaceId, newWs, "the old creation did not replace the new run's worktree record");
  assert.ok(archivedSpaces.includes(oldWs), "the worktree nothing used is let go");
  const end = await finished(hives, workspaceId);
  assert.equal(end.state, "done", end.message + JSON.stringify(end.steps));
  assert.equal(hives.all()[id].worktrees["0"].workspaceId, newWs);
  console.log("ok: after Stop and Retry a late worktree does not overwrite the new run's record");
}

// ── 19. Stop, then Retry: a verdict from the old run's check feeds neither the router nor the breaker ──
{
  const repo = makeRepo();
  mkdirSync(join(repo, ".faro"), { recursive: true });
  writeFileSync(join(repo, ".faro", "check"), "node slow.mjs\n");
  // Same slow check as 17: it fails while src/s0.ts exists, so the old worker's late verdict is a failure.
  writeFileSync(join(repo, "slow.mjs"), 'import { existsSync } from "node:fs"; const bad = existsSync("src/s0.ts"); setTimeout(() => { if (bad) { console.log("FAIL slow: 1 failed, 0 passed"); process.exit(1); } console.log("ok: 1 passed"); }, 3000);\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "check");
  await trustRepo(repo);
  try {
    const behave = (c) => {
      if (c.role === "planner") {
        write(c.dir, ".faro/swarm.md", planLine(0) + "\n");
        return idle;
      }
      done(c);
      return idle;
    };
    const { paseo, log } = fakePaseo(behave, [CLAUDE]);
    invalidateFleet();
    const learned = [];
    const hives = new Hives(async () => undefined, { pollMs: 200 }, (o) => learned.push(o));
    const { id, workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Do the steps", size: 2 });
    await until(() => hives.byWorkspace(workspaceId), (v) => v?.steps[0]?.state === "check", 40_000);
    const old = log.created.find((c) => c.role === "worker").id;
    await hives.stop(paseo, id);
    await until(() => hives.byWorkspace(workspaceId), (v) => v.state === "stopped");
    await until(() => hives.live.has(id), (live) => !live);
    const r = await hives.retry(paseo, null, id);
    assert.equal(r.ok, true, r.message);
    await sleep(4500); // the old worker's check ends in the meantime: its verdict is the old run's
    assert.deepEqual(learned.filter((l) => l.agentId === old), [], "the old run's verdict was not taught to the router");
    await hives.stop(paseo, id);
    await finished(hives, workspaceId);
  } finally {
    await forgetTrust(repo);
  }
  console.log("ok: after Stop and Retry the old run's verdict teaches nothing");
}

// ── 20. A worker that moves onto a branch from main can't bring main's commits in with a wide scope ──
{
  const repo = makeRepo();
  const own = new Map();
  const t = await swarm({
    snapshot: [CLAUDE],
    repo,
    plan: ["- [ ] Step 1 (files: src/**)"],
    work: (c) => {
      if (!own.has(c.dir)) {
        // Someone commits on main after the swarm forked; the worker then starts its own branch from main.
        own.set(c.dir, git(c.dir, "rev-parse", "--abbrev-ref", "HEAD"));
        write(repo, "src/foreign.ts", "export const foreign = true;\n");
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "someone else's work");
        git(c.dir, "checkout", "-q", "-b", "mine", "main");
        done(c);
        return;
      }
      // Told why, it goes back to its step's branch: its uncommitted file comes along.
      git(c.dir, "checkout", "-q", own.get(c.dir));
      done(c);
    },
  });
  assert.equal(t.h.state, "done", t.h.message + JSON.stringify(t.h.steps));
  assert.deepEqual(t.h.steps.map((s) => [s.state, s.rung]), [["ok", "repair"]], "the first verdict refused the foreign commit");
  assert.ok(existsSync(join(t.h.cwd, "src/s0.ts")), "the step's own file merged");
  assert.ok(!existsSync(join(t.h.cwd, "src/foreign.ts")), "main's commit did not ride in with it");
  const told = t.log.runs.map((r) => r.text).find((x) => /commits your step didn't make/.test(x)) ?? "";
  assert.match(told, /someone else's work/, "the repair names the foreign commit");
  assert.match(told, new RegExp(`git switch ${[...own.values()][0]}`), "and the branch to go back to");
  // A worker that switches to a fresh branch from where its step started (test 16) is still fine: nothing foreign.
  // With no recorded branch the repair still says what to keep, without naming a branch to switch to.
  const bare = H.repairPrompt({ text: "x", files: ["src/**"] }, null, `${H.FOREIGN_COMMITS}\nabc1234 fix\nYour step started at abc1234.`, "scope");
  assert.match(bare, /^Keep only your own work on top of where your step started/m);
  assert.doesNotMatch(bare, /git switch|git checkout --/, "not the outside-the-step advice");
  console.log("ok: commits from another branch never ride into the swarm with a wide scope");
}

try {
  rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold a worktree's files a moment longer; the temp folder is cleaned later.
}

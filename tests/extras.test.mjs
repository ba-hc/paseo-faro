import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(`${root}/${p}`).href);

// ── Output cleaning for faro_result and check failures ──
const { stripAnsi, cleanOutput, failureExcerpt } = await load("shared/clean.ts");
assert.equal(stripAnsi("\u001b[32mok\u001b[0m done"), "ok done");
{
  const noisy = [
    "\u001b[2K[=====>    ] 50%\r[==========] 100%",
    ...Array.from({ length: 30 }, (_, i) => `✓ test ${i} passes`),
    "warning: same",
    "warning: same",
    "warning: same",
    "",
    "",
    "",
    "FAIL src/a.test.ts",
  ].join("\n");
  const out = cleanOutput(noisy);
  assert.ok(out.length < noisy.length / 2, "noise folded");
  assert.match(out, /passing lines/);
  assert.match(out, /×3/);
  assert.match(out, /FAIL src\/a\.test\.ts/);
  assert.doesNotMatch(out, /\u001b/);
  assert.doesNotMatch(out, /\n\n\n/);
}
{
  const long = [...Array.from({ length: 400 }, (_, i) => `line ${i} fine`), "src/x.ts:12:5 error TS2304: Cannot find name 'y'.", ...Array.from({ length: 400 }, (_, i) => `tail ${i}`)].join("\n");
  const ex = failureExcerpt(long, 1200);
  assert.ok(ex.length <= 1400, `excerpt capped (${ex.length})`);
  assert.match(ex, /TS2304/);
  assert.match(ex, /tail 399/);
}
console.log("ok: clean");

// ── .faro/config.json ──
const { parseProjectConfig, rulesNote } = await load("server/project.ts");
assert.equal(parseProjectConfig("{nope"), null);
assert.equal(parseProjectConfig("[1,2]"), null);
{
  const cfg = parseProjectConfig(
    JSON.stringify({
      check: " pnpm typecheck ",
      fullCheck: "pnpm test",
      rules: ["No WooCommerce.", 42, ""],
      route: { overrides: { ui: "claude/claude-opus-*", bogus: 3 }, workhorses: ["claude/claude-sonnet-*"] },
      snippets: [{ label: "Notes", text: "Write notes" }, { label: "", text: "x" }, { label: "Steer", text: "Stop", steer: true }],
    }),
  );
  assert.equal(cfg.check, "pnpm typecheck");
  assert.equal(cfg.fullCheck, "pnpm test");
  assert.deepEqual(cfg.rules, ["No WooCommerce."]);
  assert.equal(cfg.route.overrides.ui, "claude/claude-opus-*");
  assert.equal(cfg.route.overrides.bogus, undefined);
  assert.deepEqual(cfg.route.workhorses, ["claude/claude-sonnet-*"]);
  assert.deepEqual(
    cfg.snippets.map((s) => [s.label, s.steer]),
    [
      ["Notes", false],
      ["Steer", true],
    ],
  );
  assert.match(rulesNote(cfg.rules), /No WooCommerce/);
  assert.equal(rulesNote([]), "");
}
console.log("ok: project config");

// ── Scope drift ──
const { driftOf, planPaths } = await load("server/actions.ts");
assert.deepEqual(planPaths("Edit `src/app.ts` and server/api/ then run 1.2.3 and see https://x.io/a.md").sort(), ["server/api/", "src/app.ts"]);
assert.equal(driftOf(["src/a.ts"], null), null);
{
  const d = driftOf([".env.local", "package-lock.json", "src/a.ts"], null);
  assert.deepEqual(d.sensitive, [".env.local", "package-lock.json"]);
  assert.deepEqual(d.unplanned, []);
}
assert.equal(driftOf(["package.json", "package-lock.json"], null), null, "lockfile with its manifest is fine");
{
  const d = driftOf(["src/app.ts", "server/api/x.ts", "README.md", ".faro/plan.md"], "Touch src/app.ts and server/api/.");
  assert.deepEqual(d.unplanned, ["README.md"]);
  assert.equal(d.planned, 2);
}
console.log("ok: drift");

// ── Auto handoff eligibility ──
const { autoHandoffFor } = await load("server/limits.ts");
const agent = (metadata, parentAgentId = null) => ({ id: "a", cwd: "/x", provider: "claude", title: null, metadata, parentAgentId });
assert.equal(autoHandoffFor("off", agent({}, "p")), false);
assert.equal(autoHandoffFor(undefined, agent({}, "p")), false);
assert.equal(autoHandoffFor("subagents", agent({})), false, "top-level agent stays with the user");
assert.equal(autoHandoffFor("subagents", agent({}, "p")), true);
assert.equal(autoHandoffFor("subagents", agent({ "faro.delegatedBy": "p" })), true);
assert.equal(autoHandoffFor("all", agent({})), true);
assert.equal(autoHandoffFor("all", agent({ "faro.role": "council" }, "p")), false, "council seats never move");
assert.equal(autoHandoffFor("all", agent({}), true), false, "arena candidates never move");
console.log("ok: auto handoff");

// ── Per-repo routing over the user's settings ──
const { withProject } = await load("server/fleet.ts");
{
  const base = { strategy: "balanced", reservePct: 10, overrides: { plan: "a", ui: "b" }, workhorses: ["w1"] };
  assert.equal(withProject(base, null), base);
  const merged = withProject(base, { route: { overrides: { ui: "c" }, workhorses: null } });
  assert.deepEqual(merged.overrides, { plan: "a", ui: "c" });
  assert.deepEqual(merged.workhorses, ["w1"]);
  assert.deepEqual(withProject(base, { route: { overrides: {}, workhorses: ["w2"] } }).workhorses, ["w2"]);
}
console.log("ok: project routing");

// ── Bounded concurrency keeps order ──
const { inBatches } = await load("server/batch.ts");
{
  let live = 0;
  let peak = 0;
  const jobs = Array.from({ length: 12 }, (_, i) => async () => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5 + ((i * 7) % 11)));
    live--;
    return i;
  });
  const out = await inBatches(jobs, 5);
  assert.deepEqual(out, [...Array(12).keys()]);
  assert.ok(peak <= 5, `peak ${peak}`);
}
console.log("ok: inBatches");

// ── Insights counters ──
const { insights } = await load("server/insights.ts");
const { insightLine } = await load("shared/insights.ts");
insights.reset();
const now = Date.parse("2026-11-29T12:00:00Z");
insights.record("delegations", 4, now);
insights.record("workhorse", 3, now);
insights.record("localChecks", 2, now - 86400_000);
insights.record("localPasses", 1, now - 86400_000);
insights.record("handoffs", 1, now - 10 * 86400_000);
{
  const week = insights.summary(7, now);
  assert.equal(week.delegations, 4);
  assert.equal(week.localChecks, 2);
  assert.equal(week.handoffs, 0, "older than the window");
  const line = insightLine(week);
  assert.match(line, /75% of 4 delegations/);
  assert.match(line, /2 checks without a model \(1 passed\)/);
}
insights.reset();
console.log("ok: insights");

// ── slugify lives in shared ──
const { slugify } = await load("shared/slug.ts");
assert.equal(slugify("Mi Proyecto Ñandú!"), "mi-proyecto-nandu");
console.log("extras: all passed");

import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const H = await load("/shared/hive.ts");
const R = await load("/shared/router.ts");
const { planSteps, planBatches, wavesOf } = await load("/shared/plan.ts");

// 1. The planner is told the size, where the plan goes, the step format and not to build.
const plan = H.plannerPrompt("  Add CSV export to the clients page  ", 6);
assert.match(plan, /Up to 6 small, cheaper models/);
assert.match(plan, /\.faro\/swarm\.md/);
assert.match(plan, new RegExp(`2 to ${H.HIVE_MAX_STEPS} steps`));
assert.match(plan, /\(files: path\/a\.ts, path\/b\.ts; needs: 1, 2\)/);
assert.match(plan, /\nAdd CSV export to the clients page\n/);
assert.match(plan, /don't commit, don't push/);
console.log("ok: planner prompt");

// 2. A worker gets its step, its files, the check, and is told Faro commits.
const step = { index: 2, text: "Write the CSV serializer", files: ["src/csv.ts", "src/csv.test.ts"] };
const w = H.workerPrompt("Add CSV export", "- [ ] one\n- [ ] two\n- [ ] three", step, "npm test");
assert.match(w, /You build step 3 of a Faro swarm/);
assert.match(w, /and the check passes/);
assert.match(w, /Edit only: src\/csv\.ts, src\/csv\.test\.ts\./);
assert.match(w, /run `npm test`/);
assert.match(w, /Faro commits for you/);
const noCheck = H.workerPrompt("x", "plan", { index: 0, text: "Do it", files: [] }, null);
assert.doesNotMatch(noCheck, /check passes/);
assert.doesNotMatch(noCheck, /Edit only/);
assert.match(noCheck, /check it the way the repo allows/);
const long = H.workerPrompt("t".repeat(4000), "p".repeat(9000), { index: 0, text: "s", files: [] }, null);
assert.ok(long.includes(`${"t".repeat(1500)}…`) && !long.includes("t".repeat(1501)));
assert.ok(long.includes(`${"p".repeat(5000)}\n…`) && !long.includes("p".repeat(5001)));
// 1.21: a cheap worker reads what its step needs, not the whole repo.
assert.match(w, /Read only what this step needs/);
console.log("ok: worker prompt");

// 3. A step waits on a failed one: it is skipped, and says which.
assert.equal(H.blockedBy([0, 2], new Set([2])), 2);
assert.equal(H.blockedBy([0, 1], new Set([2])), null);
assert.equal(H.blockedBy([], new Set([0])), null);
console.log("ok: blockedBy");

// 4. The card's count: merged, at work (building or checking), and the ones that didn't make it.
assert.deepEqual(H.hiveLine([{ state: "ok" }, { state: "run" }, { state: "check" }, { state: "failed" }, { state: "skipped" }, { state: "wait" }]), { done: 1, total: 6, running: 2, failed: 2 });
assert.deepEqual(H.hiveLine([]), { done: 0, total: 0, running: 0, failed: 0 });
console.log("ok: hiveLine");

// 5. Ids are short, sortable and safe in a branch name.
assert.equal(H.hiveId(Date.parse("2026-12-01T00:00:00Z"), 0), `hv-${Date.parse("2026-12-01T00:00:00Z").toString(36)}-0000`);
assert.match(H.hiveId(), /^hv-[0-9a-z]+-[0-9a-z]{4}$/);
assert.ok(H.hiveId(Date.parse("2026-12-01T00:00:00Z"), 0.9) < H.hiveId(Date.parse("2026-12-01T00:00:01Z"), 0.1), "later sorts after");
console.log("ok: hiveId");

// 6. The view parses records written before the vendor was kept.
const view = H.hiveView.parse({
  id: "hv-1", task: "t", state: "building", message: "m", size: 4, workspaceId: "w", cwd: "/x", branch: "b",
  planner: { agentId: "a", model: "Sonnet 5.5", state: "ok" },
  steps: [{ text: "s", files: [], needs: [], wave: 1, state: "run", agentId: null, model: "Haiku 5.5", note: null, secs: null }],
  check: null, final: null, startedAt: "2026-12-01T00:00:00Z", endedAt: null,
});
assert.equal(view.planner.vendor, null);
assert.equal(view.steps[0].vendor, null);
assert.equal(view.steps[0].rung, "first", "records from before the ladder read as a first pass");
console.log("ok: view");

// 7. The ladder: a missed step goes back to its model with what Faro saw, then one tier up.
const csv = { index: 1, text: "Write the CSV serializer", files: ["src/csv.ts"] };
const fix = H.repairPrompt(csv, "npm test", "FAIL src/csv.test.ts\n  expected 'a,b' got 'a;b'");
assert.match(fix, /Faro ran `npm test` on your step and it fails:/);
assert.match(fix, /expected 'a,b' got 'a;b'/);
assert.match(fix, /Stay inside your step \(src\/csv\.ts\)\./);
assert.match(fix, /Never skip, weaken or delete a test/);
const idle = H.repairPrompt({ ...csv, files: [] }, null, null);
assert.match(idle, /no change in your worktree, so step "Write the CSV serializer" isn't done/);
assert.doesNotMatch(idle, /```/);
const upPrompt = H.escalatePrompt("Add CSV export", "- [ ] one\n- [ ] two", csv, "npm test", "FAIL csv", "deepseek-v4.1-flash");
assert.match(upPrompt, /You build step 2 of a Faro swarm/, "the step itself, as a first pass would have it");
assert.match(upPrompt, /A cheaper model \(deepseek-v4\.1-flash\) did this step in this worktree, uncommitted, and `npm test` still fails:\n```\nFAIL csv\n```/);
assert.match(upPrompt, /Read what it left \(`git diff`\) first/);
assert.match(H.escalatePrompt("t", "p", csv, null, null, "haiku"), /changed nothing that counts/);
// At most 30% of a swarm goes a tier up, and always at least one step may.
assert.deepEqual([1, 3, 4, 10, 16].map(H.escalationsAllowed), [1, 1, 2, 3, 5]);
assert.equal(H.ladderNote([{ state: "ok", rung: "first" }, { state: "ok", rung: "repair" }, { state: "ok", rung: "repair" }, { state: "ok", rung: "escalate" }, { state: "failed", rung: "escalate" }]), "2 fixed after the check, 1 by a stronger model");
assert.equal(H.ladderNote([{ state: "ok", rung: "first" }, { state: "ok" }]), "", "a clean run says nothing extra");
console.log("ok: ladder");

// 7. A plan in the swarm's format parses into steps, waves and batches as wide as the swarm.
const swarmPlan = [
  "- [ ] Add the export button (files: src/page.tsx)",
  "- [ ] Write the CSV serializer (files: src/csv.ts, src/csv.test.ts)",
  "- [ ] Add the endpoint (files: server/export.ts; needs: 2)",
  "- [ ] Wire the button to the endpoint (files: src/page.tsx; needs: 1, 3)",
  "- [ ] Document it (files: README.md)",
].join("\n");
const steps = planSteps(swarmPlan);
assert.equal(steps.length, 5);
assert.deepEqual(steps[1].files, ["src/csv.ts", "src/csv.test.ts"]);
assert.deepEqual(steps[2].needs, [1]);
assert.deepEqual(steps[3].needs, [0, 2]);
assert.deepEqual(wavesOf(steps), [1, 1, 2, 3, 1]);
assert.deepEqual(planBatches(steps, 4), [[0, 1, 4], [2], [3]]);
assert.deepEqual(planBatches(steps, 2), [[0, 1], [4], [2], [3]]);
console.log("ok: plan format");

// 8. Cheap routing: a swarm's workers keep off the max tier, and spread across vendors.
const NOW = Date.parse("2026-11-28T12:00:00Z");
const think = (...ids) => ids.map((id) => ({ id }));
const providers = R.providersFromSnapshot([
  {
    provider: "claude", label: "Claude", status: "ready", enabled: true,
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: think("low", "medium", "high"), defaultThinkingOptionId: "high" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("low", "medium", "high") },
      { id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] },
    ],
  },
  {
    provider: "codex", label: "Codex", status: "ready", enabled: true,
    models: [
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", thinkingOptions: think("low", "medium", "high") },
      { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: think("low", "medium", "high") },
      { id: "gpt-6.1-mini", label: "GPT-6.1 mini", thinkingOptions: think("low", "medium") },
    ],
  },
]);
const prefs = { strategy: "quality", reservePct: 10, overrides: {} };
const cheap = R.route(providers, [], prefs, { now: NOW, kind: "build", cheap: true, count: 3 });
const dear = R.route(providers, [], prefs, { now: NOW, kind: "build", count: 3 });
assert.ok(cheap.picks.length >= 2, "a swarm finds at least two lanes");
for (const p of cheap.picks) assert.notEqual(p.lane.tier, "max", `${p.lane.key} is max tier`);
assert.ok(new Set(cheap.picks.map((p) => p.lane.vendor)).size >= 2, "picks come from more than one vendor");
assert.ok(cheap.picks.some((p) => p.reasons.some((r) => /cheap/.test(r))), "the reason says why");
console.log("  cheap:", cheap.picks.map((p) => p.lane.modelLabel).join(", "), "| default:", dear.picks.map((p) => p.lane.modelLabel).join(", "));
console.log("ok: cheap routing");

// 1.21: a swarm's spend, summed from its models' totals.
assert.equal(H.hiveSpend([]), null);
assert.equal(H.hiveSpend([null, { tokens: 0, usd: null }]), null, "nothing reported yet");
assert.deepEqual(H.hiveSpend([{ tokens: 1200, usd: 0.02 }, null, { tokens: 800, usd: null }, { tokens: 1000, usd: 0.01 }]), { tokens: 3000, usd: 0.03 });
assert.deepEqual(H.hiveSpend([{ tokens: 500, usd: null }]), { tokens: 500, usd: null }, "no price reported: tokens only");
assert.deepEqual(H.laterSpend({ tokens: 3000, usd: 0.03 }, { tokens: 2000, usd: 0.02 }), { tokens: 3000, usd: 0.03 }, "a missed read never lowers it");
assert.deepEqual(H.laterSpend({ tokens: 3000, usd: 0.03 }, { tokens: 4000, usd: 0.05 }), { tokens: 4000, usd: 0.05 });
assert.deepEqual(H.laterSpend(null, null), null);
assert.equal(H.hiveView.parse({ id: "h", task: "t", state: "done", message: "", size: 2, workspaceId: "w", cwd: "c", branch: null, planner: { agentId: null, model: null, state: "ok" }, steps: [], check: null, final: null, startedAt: "", endedAt: null }).spend, null, "records from before read as no spend");
console.log("ok: swarm spend");

// Review fix: a glob or `.` in a step's files: counts as the folder it covers, in the overlap AND the scope checks.
{
  const { overlapPaths, scopeOf, stepsClash } = await load("/shared/plan.ts");
  assert.deepEqual(["src/**", "src/*.ts", "src/a/**/x.ts", "src/foo*.ts", "**", "*", "*.ts", ".", "./", "src/", "src/a.ts"].map(scopeOf), ["src", "src", "src/a", "src", "", "", "", "", "", "src", "src/a.ts"]);
  assert.equal(scopeOf("  "), null);
  for (const whole of [".", "./", "*", "**"]) {
    assert.ok(overlapPaths([whole], ["src/b.ts"]), `${whole} clashes with a file`);
    assert.ok(stepsClash({ files: ["src/b.ts"] }, { files: [whole] }, true));
    assert.deepEqual(H.outOfScope(["src/a.ts", "README.md"], [whole]), [], `${whole} is the whole repo: nothing is out of scope`);
  }
  assert.ok(overlapPaths(["src/**"], ["src/b.ts"]) && overlapPaths(["src/*.ts"], ["src/lib/x.ts"]), "a glob clashes with a file in its folder");
  assert.ok(!overlapPaths(["src/**"], ["docs/b.md"]) && !overlapPaths(["src/*.ts"], ["srcs/b.ts"]), "and with nothing outside it");
  assert.deepEqual(H.outOfScope(["src/a.ts", "src/lib/b.ts", "README.md"], ["src/**"]), ["README.md"]);
  assert.deepEqual(H.outOfScope(["src/a.ts", "docs/x.md"], ["src/*.ts"]), ["docs/x.md"]);
  assert.equal(planBatches([{ needs: [], files: ["src/**"] }, { needs: [], files: ["src/b.ts"] }, { needs: [], files: ["docs/x.md"] }], 3, { strict: true }).length, 2, "a glob step does not run beside a step in its folder");
  console.log("ok: globs and . are compared by the folder they cover");
}

// A route folder like `app/[slug]/` is a name, not a glob, at the scope gate: it must not widen a step
// to the whole `app/` folder (the clash check may still read it broadly: that only adds clashes).
{
  assert.deepEqual(H.outOfScope(["app/[slug]/page.tsx", "app/x/page.tsx"], ["app/[slug]/page.tsx"]), ["app/x/page.tsx"]);
  assert.deepEqual(H.outOfScope(["app/[slug]/page.tsx", "app/[slug]/layout.tsx"], ["app/[slug]/"]), []);
  assert.deepEqual(H.outOfScope(["src/a.ts", "docs/x.md"], ["src/*.ts"]), ["docs/x.md"], "a star is still a glob");
}

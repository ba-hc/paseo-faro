import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const R = await import(pathToFileURL(root + "/shared/router.ts").href);
const S = await import(pathToFileURL(root + "/shared/route-sim.ts").href);
const P = await import(pathToFileURL(root + "/shared/route-presets.ts").href);

const think = (...opts) => opts;
const providers = [
  {
    provider: "claude",
    label: "Claude",
    status: "ready",
    enabled: true,
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", thinking: think("medium", "high", "xhigh"), defaultThinking: "high" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinking: think("low", "medium", "high"), defaultThinking: "medium" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5", thinking: think("low", "medium") },
    ],
  },
  {
    provider: "opencode",
    label: "OpenCode",
    status: "ready",
    enabled: true,
    models: [
      { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek v4.1 Flash", isDefault: true, thinking: think("low", "medium", "high", "max"), defaultThinking: "high" },
      { id: "opencode-go/deepseek-v4-pro", label: "DeepSeek v4 Pro", thinking: think("medium", "high") },
    ],
  },
  {
    provider: "codex",
    label: "Codex",
    status: "ready",
    enabled: true,
    models: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", thinking: think("medium", "high", "xhigh") },
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", isDefault: true, thinking: think("medium", "high") },
    ],
  },
];
const now = Date.parse("2026-12-04T12:00:00Z");
const quotas = R.quotasFromUsage([
  { providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 62, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
  { providerId: "codex", displayName: "Codex", status: "available", windows: [{ id: "five_hour", label: "5-hour", remainingPct: 80, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
]);

const basePrefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"], opencode: "deepseek-go", blocked: [] };

// 1. Auditable invariant: sum(parts.points) === pick.score for EVERY task kind and EVERY preset!
const times = [];
for (const preset of P.ROUTE_PRESETS) {
  const prefs = P.prefsFromValues({
    routeStrategy: preset.patch.routeStrategy ?? "balanced",
    routeReserve: preset.patch.routeReserve ?? 10,
    routeOverrides: preset.patch.routeOverrides ?? {},
    routeWorkhorses: preset.patch.routeWorkhorses,
    routeOpencode: preset.patch.routeOpencode ?? "deepseek-go",
    routeBlocked: preset.patch.routeBlocked,
  });
  for (const kind of R.TASK_KINDS) {
    const sim = S.routeSimulate(providers, quotas, prefs, kind, { now });
    times.push(sim.elapsedMs);
    for (const c of sim.ranked) {
      assert.equal(S.sumScoreParts(c.parts), c.score, `${preset.id}/${kind}/${c.laneKey}`);
    }
  }
}

// 2. Presets count = 7 ("Every subscription" first, 2.0) and produce measurable routing diffs when switching to save-claude / no-claude-delegates.
assert.equal(P.ROUTE_PRESETS.length, 7);
assert.equal(P.ROUTE_PRESETS[0].id, "all-subs");
const before = S.simulateMatrix(providers, quotas, basePrefs, now);
const noClaude = P.ROUTE_PRESETS.find((p) => p.id === "no-claude-delegates");
const after = S.simulateMatrix(providers, quotas, P.prefsFromValues({ ...{
  routeStrategy: "balanced",
  routeReserve: 10,
  routeOverrides: {},
  routeWorkhorses: basePrefs.workhorses,
  routeOpencode: "deepseek-go",
  routeBlocked: [],
}, ...noClaude.patch }), now);
const diff = S.diffRouteMatrices(before, after);
assert.ok(diff.some((d) => d.changed), "no-claude-delegates shifts delegated picks away from Anthropic");
assert.ok(after.every((row) => row.picked && row.picked.vendor !== "anthropic"), "blocked claude* keeps all matrix picks off anthropic");

// 3. p95 < 150 ms locally with zero writes/network.
times.sort((a, b) => a - b);
const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
assert.ok(p95 < 150, `p95 simulation time too high: ${p95} ms`);

console.log(`route-sim: ok (${times.length} simulations, p95=${p95.toFixed(3)}ms)`);

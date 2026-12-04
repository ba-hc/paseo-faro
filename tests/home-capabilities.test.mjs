// Home's capability dock and Bento sheet (client/home/Capabilities.tsx), and the routing simulator's
// cascade and cost pills (client/route-sim.tsx). The client modules hold JSX, so they load through
// tests/cards-loader.mjs with react, react-native and the plugin SDK stubbed.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { register } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

register("./cards-loader.mjs", import.meta.url);
const C = await import("../client/home/Capabilities.tsx");
const RS = await import("../client/route-sim.tsx");
const R = await import("../shared/router.ts");
const S = await import("../shared/route-sim.ts");

const i18nDir = new URL("../client/i18n/", import.meta.url);
const ES = {};
for (const f of readdirSync(fileURLToPath(i18nDir))) {
  if (f === "pack.ts") continue;
  const m = await import(new URL(f, i18nDir).href);
  for (const v of Object.values(m)) if (v && typeof v === "object") Object.assign(ES, v);
}

const ACTIONS = new Set(["solo", "project", "hive", "swarm", "council", "contract", "routing", "someday", "mission", "inbox", "recall", "why", "settings", "themes", "capabilities"]);
const ICON = /^[A-Z][A-Za-z0-9]+$/;

test("CAPABILITY_PILLARS: four pillars, every item complete", () => {
  const P = C.CAPABILITY_PILLARS;
  assert.deepEqual(
    P.map((p) => p.id),
    ["orchestrate", "route", "verify", "explore"],
  );
  assert.deepEqual(
    P.map((p) => p.title),
    ["Orchestrate", "Route & Save", "Verify & Guard", "Explore & Memory"],
  );
  const ids = new Set();
  for (const p of P) {
    assert.match(p.icon, ICON, `${p.id} icon`);
    assert.ok(p.items.length >= 4, `${p.id} has its capabilities`);
    for (const item of p.items) {
      assert.match(item.id, /^[a-z0-9-]+$/, "a kebab-case id");
      assert.ok(!ids.has(item.id), `id ${item.id} is unique`);
      ids.add(item.id);
      assert.ok(item.label.trim().length > 0 && item.label.length <= 28, `${item.id}: a short label`);
      assert.ok(item.hint.trim().length > 0 && item.hint.length <= 48, `${item.id}: a one-line hint, no wall of text`);
      assert.match(item.icon, ICON, `${item.id}: a Lucide icon name`);
      assert.ok(ACTIONS.has(item.action), `${item.id}: a known action (${item.action})`);
    }
  }
  const labels = P.flatMap((p) => p.items.map((i) => i.label));
  for (const want of ["Single agent", "Orchestrator", "Swarm (DAG)", "Arena", "Council", "Mission contract", "Auto model router", "5-hour session guard", "3-rung cascade", "Routing simulator", "Someday queue", "Auto checks track", "Cross-vendor review", "Proof lab", "Rewind checkpoints", "Rule of Two guard", "Recall memory", "Why line provenance", "Context capsule", "Themes & Glass"]) {
    assert.ok(labels.includes(want), `the sheet lists ${want}`);
  }
});

test("dock: Mission Control, Inbox, Recall, Why, Routing, Capabilities", () => {
  assert.deepEqual(
    C.DOCK_ITEMS.map((d) => [d.label, d.action]),
    [
      ["Mission Control", "mission"],
      ["Inbox", "inbox"],
      ["Recall", "recall"],
      ["Why", "why"],
      ["Routing", "routing"],
      ["Capabilities", "capabilities"],
    ],
  );
  for (const d of C.DOCK_ITEMS) assert.match(d.icon, ICON);
});

test("every capability string has its Spanish", () => {
  const strings = [
    "Everything Faro can do",
    ...C.DOCK_ITEMS.map((d) => d.label),
    ...C.CAPABILITY_PILLARS.flatMap((p) => [p.title, ...p.items.flatMap((i) => [i.label, i.hint])]),
    ...RS.CASCADE_RUNGS.map((r) => r.label),
    "Quality cascade",
    "Estimated savings: {pct}%",
    "Free",
    "Plan",
  ];
  const missing = strings.filter((s) => typeof ES[s] !== "string" || !ES[s].trim());
  assert.deepEqual(missing, [], "each label and hint is in client/i18n/");
});

test("Home handles modes and the contract; the rest navigate", () => {
  assert.deepEqual([...C.HOME_ACTIONS].sort(), ["contract", "council", "hive", "project", "solo", "swarm"]);
  for (const a of C.HOME_ACTIONS) assert.equal(C.openCapability(a), false, `${a} stays on Home`);
  for (const a of ["mission", "inbox", "recall", "why", "routing", "someday", "settings", "themes"]) assert.equal(C.openCapability(a), true, `${a} opens a screen`);
  assert.equal(C.openCapability("capabilities"), false, "the Capabilities pill only toggles the sheet");
});

test("costLabel: free, priced per million, or a plan", () => {
  assert.equal(RS.costLabel(0), "$0 Free");
  assert.equal(RS.costLabel(0.49), "$0.49/1M");
  assert.equal(RS.costLabel(3), "$3.00/1M");
  assert.equal(RS.costLabel(null), "Plan");
  assert.equal(RS.costLabel(undefined), "Plan");
  assert.equal(RS.costLabel(0, "Gratis", "Plan"), "$0 Gratis", "the words come translated");
});

test("cascadeLadder + routeSimulate: the shapes the simulator renders", () => {
  const providers = [
    {
      provider: "claude",
      label: "Claude",
      status: "ready",
      enabled: true,
      models: [
        { id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["medium", "high"], defaultThinking: "high" },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinking: ["low", "medium"], defaultThinking: "medium" },
        { id: "claude-haiku-5-5", label: "Haiku 5.5", thinking: ["low"] },
      ],
    },
    {
      provider: "opencode",
      label: "OpenCode",
      status: "ready",
      enabled: true,
      models: [{ id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek v4.1 Flash", isDefault: true, thinking: ["high"], defaultThinking: "high" }],
    },
    {
      provider: "codex",
      label: "Codex",
      status: "ready",
      enabled: true,
      models: [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", isDefault: true, thinking: ["medium", "high"] }],
    },
  ];
  const quotas = R.quotasFromUsage([
    { providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 62, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
  ]);
  const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [], opencode: "deepseek-go", blocked: [] };
  for (const kind of R.TASK_KINDS) {
    const ladder = S.cascadeLadder(providers, quotas, prefs, kind);
    assert.deepEqual(Object.keys(ladder).sort(), ["balanced", "estimatedSavingsPct", "fast", "frontier"]);
    for (const rung of RS.CASCADE_RUNGS) {
      const pick = ladder[rung.key];
      if (pick) assert.ok(typeof pick.lane.vendor === "string" && (pick.lane.modelLabel ?? pick.lane.model ?? pick.lane.providerLabel), `${kind}/${rung.key}: a lane to show`);
    }
    const pct = ladder.estimatedSavingsPct;
    assert.ok(pct === null || (Number.isInteger(pct) && pct <= 100), `${kind}: savings is a whole percent or unknown (${pct})`);
    const sim = S.routeSimulate(providers, quotas, prefs, kind);
    assert.ok(sim.ranked.length > 0, `${kind}: candidates`);
    for (const cand of sim.ranked.slice(0, 3)) {
      assert.ok(cand.blendedUsdPerM === null || typeof cand.blendedUsdPerM === "number", `${kind}: a price or a plan`);
      assert.match(RS.costLabel(cand.blendedUsdPerM), /^(\$0 Free|\$\d+\.\d{2}\/1M|Plan)$/);
    }
  }
});

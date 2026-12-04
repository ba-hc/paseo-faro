// The accelerated 24/7 soak: 400 simulated slices of daemon work (router churn, claims, glob
// attacks, log compression, outcome and state writes) must stay fast, bounded and leak-free.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runSoak } from "../scripts/soak-247.mjs";

test("400-cycle soak stays fast, bounded and leak-free", { timeout: 120_000 }, async () => {
  const report = await runSoak(400);
  const detail = JSON.stringify(report, null, 2);
  assert.equal(report.cycles, 400);
  assert.equal(report.errors, 0, detail);
  assert.ok(report.routeP95Ms < 5, `route p95 ${report.routeP95Ms} ms`);
  assert.ok(report.globAdversarialMaxMs < 10, `adversarial glob max ${report.globAdversarialMaxMs} ms`);
  assert.equal(report.claimsLeaked, 0, "every claim is released");
  assert.ok(report.heapGrowthMB < 64, `heap grew ${report.heapGrowthMB} MB`);
  assert.ok(report.trackCapped, "retained outcomes stay capped");
  assert.equal(report.trackOnDisk, report.trackOutcomes, "outcomes are flushed to disk");
  assert.equal(report.stateFlushed, true, "daemon state is flushed to disk");
  assert.equal(report.timersLeaked, 0, "no timers left behind");
  assert.equal(report.ok, true, detail);
});

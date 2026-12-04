// The offline A/B benchmark (Plain Paseo vs Paseo + Faro): it must emit one `faro.bench-ab/1`
// document from the CLI, and every axis must show the advantage Faro claims for it.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { runBenchAb } from "../scripts/bench-ab.mjs";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const run = promisify(execFile);

test("bench-ab axes show Faro's gains over Plain Paseo", async () => {
  const report = await runBenchAb();
  assert.equal(report.schema, "faro.bench-ab/1");
  assert.equal(report.runtime.offline, true);
  const { turnOneOverhead, routing, parallelism, compression, rateLimits } = report.axes;

  assert.equal(turnOneOverhead.plainTokens, 0);
  assert.ok(turnOneOverhead.fastlaneTokens > 0 && turnOneOverhead.fastlaneTokens < turnOneOverhead.leadTokens, "fastlane brief is lighter than the lead brief");
  assert.ok(turnOneOverhead.leadTokens < 1350, `turn-1 lead overhead ${turnOneOverhead.leadTokens} must stay under 1350 tokens`);

  assert.equal(routing.rows.length, 7, "every TASK_KIND is routed");
  for (const row of routing.rows) assert.ok(row.balanced.lane && row.saver.lane, `${row.kind} has a pick`);
  assert.ok(routing.balancedSavingsPct > 0, `balanced saves vs the fixed frontier (${routing.balancedSavingsPct}%)`);
  assert.ok(routing.saverSavingsPct > 0, `saver saves vs the fixed frontier (${routing.saverSavingsPct}%)`);
  assert.ok(routing.cascadeSavingsPct > 0, `cascade saves vs the fixed frontier (${routing.cascadeSavingsPct}%)`);

  assert.deepEqual(parallelism.graphs.map((g) => g.n), [8, 16, 32]);
  for (const g of parallelism.graphs) assert.ok(g.speedup >= 1.5, `n=${g.n} DAG speedup ${g.speedup} >= 1.5x`);

  assert.ok(compression.rows.length >= 3);
  assert.ok(compression.savedPct >= 50, `compression saves ${compression.savedPct}% >= 50%`);
  for (const row of compression.rows) assert.ok(row.runner, `${row.id} is recognised by a runner parser`);

  assert.ok(rateLimits.attemptsSaved > 0, "fewer wasted 429 attempts");
  assert.ok(rateLimits.tokensSaved > 0, "fewer wasted prompt tokens");
  assert.ok(rateLimits.faroWastedTokens < rateLimits.naiveWastedTokens);
});

test("bench-ab is reproducible: seeded axes give the same numbers twice", async () => {
  const a = await runBenchAb();
  const b = await runBenchAb();
  assert.deepEqual(a.axes, b.axes);
});

test("bench-ab CLI emits the JSON schema with --json", { timeout: 60_000 }, async () => {
  const { stdout } = await run(process.execPath, ["--no-warnings", "--import", "./tests/register.mjs", "scripts/bench-ab.mjs", "--json"], {
    cwd: root,
    timeout: 55_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  const report = JSON.parse(stdout);
  assert.equal(report.schema, "faro.bench-ab/1");
  assert.ok(Number.isFinite(Date.parse(report.generatedAt)));
  for (const key of ["turnOneOverhead", "routing", "parallelism", "compression", "rateLimits"]) {
    assert.equal(typeof report.axes[key]?.method, "string", `${key} says how it was measured`);
  }
  assert.ok(report.summary.turnOneLeadTokens < 1350);
});

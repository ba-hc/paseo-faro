// The offline micro-benchmark: it must finish inside the test budget, emit one JSON document,
// and either measure every section or name exactly why that section is n/a. A section that
// quietly disappears or returns rows without a "how" is a failure, not a degraded benchmark.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const run = promisify(execFile);

const EXPECTED = ["prompt", "scheduling", "rate-limits", "native", "bundle", "router"];

test("bench-micro emits a measured-or-n/a JSON report for every section", { timeout: 120_000 }, async () => {
  const started = Date.now();
  let stdout = "";
  let stderr = "";
  try {
    const result = await run(
      process.execPath,
      ["--no-warnings", "--import", "./tests/register.mjs", "scripts/bench-micro.mjs", "--json"],
      {
        cwd: root,
        timeout: 110_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      },
    );
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (error) {
    assert.fail(
      `bench-micro did not finish:\n${error?.stderr ?? stderr}\n${error?.stdout ?? stdout}\n${error?.message ?? error}`,
    );
  }

  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    assert.fail(`bench-micro stdout was not JSON:\n${stdout.slice(0, 4000)}\nstderr:\n${stderr.slice(0, 2000)}`);
  }

  assert.equal(report.schema, "faro.bench-micro/1");
  assert.equal(typeof report.generatedAt, "string");
  assert.ok(Number.isFinite(Date.parse(report.generatedAt)), "generatedAt is an ISO timestamp");
  assert.equal(report.runtime?.offline, true, "the benchmark declares itself offline");
  assert.equal(typeof report.runtime?.node, "string");
  assert.equal(typeof report.runtime?.platform, "string");

  assert.ok(Array.isArray(report.sections), "sections is an array");
  assert.deepEqual(
    report.sections.map((section) => section.id),
    EXPECTED,
    "every benchmark area is present, in order",
  );
  assert.equal(report.summary?.sections, report.sections.length);
  assert.equal(report.summary?.ok + report.summary?.na, report.sections.length);

  for (const section of report.sections) {
    assert.equal(typeof section.title, "string", `${section.id} has a title`);
    assert.ok(section.title.length > 0, `${section.id} title is not empty`);
    assert.ok(section.status === "ok" || section.status === "n/a", `${section.id} status is ok or n/a`);
    assert.ok(Array.isArray(section.rows), `${section.id} rows is an array`);

    if (section.status === "n/a") {
      assert.equal(section.rows.length, 0, `${section.id} n/a has no rows`);
      assert.equal(typeof section.reason, "string", `${section.id} n/a names a reason`);
      assert.ok(section.reason.trim().length > 0, `${section.id} n/a reason is not empty`);
      continue;
    }

    assert.ok(section.rows.length > 0, `${section.id} measured at least one number`);
    for (const row of section.rows) {
      assert.equal(typeof row.metric, "string", `${section.id} row has a metric`);
      assert.ok(row.metric.trim().length > 0, `${section.id} row metric is not empty`);
      assert.equal(typeof row.value, "number", `${section.id}/${row.metric} value is a number`);
      assert.ok(Number.isFinite(row.value), `${section.id}/${row.metric} value is finite`);
      assert.equal(typeof row.unit, "string", `${section.id}/${row.metric} has a unit`);
      assert.ok(row.unit.trim().length > 0, `${section.id}/${row.metric} unit is not empty`);
      assert.equal(typeof row.method, "string", `${section.id}/${row.metric} says how it was measured`);
      assert.ok(row.method.trim().length > 0, `${section.id}/${row.metric} method is not empty`);
    }
  }

  // The four pure sections always have their modules in this repo; a report that degrades all of
  // them is a broken benchmark, not graceful degradation.
  assert.ok(report.summary.ok >= 4, `only ${report.summary.ok} of ${report.sections.length} sections were measured`);
  assert.ok(Date.now() - started < 120_000, "the benchmark stayed inside its 120 s budget");

  console.log(
    `bench-micro: ok (${report.summary.ok} measured, ${report.summary.na} n/a, ${report.sections.reduce(
      (total, section) => total + section.rows.length,
      0,
    )} rows, ${Date.now() - started} ms)`,
  );
});

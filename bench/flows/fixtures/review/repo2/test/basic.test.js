import test from "node:test";
import assert from "node:assert/strict";
import { runJobs, withRetry } from "../src/worker.js";

test("all jobs run", async () => {
  const seen = [];
  await runJobs([1, 2, 3], async (job) => { seen.push(job); }, 2);
  assert.deepEqual(seen.sort(), [1, 2, 3]);
});

test("a transient failure is retried", async () => {
  let calls = 0;
  const value = await withRetry(async () => {
    calls++;
    if (calls === 1) throw new Error("once");
    return calls;
  }, 3);
  assert.equal(value, 2);
});

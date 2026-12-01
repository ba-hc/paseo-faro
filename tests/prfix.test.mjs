import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const P = await load("/server/pr.ts");

const PR = { number: 13, url: "https://github.com/acme/app/pull/13" };

// ── Failing checks, one by one ──
{
  const rollup = [
    { name: "typecheck", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/acme/app/actions/runs/1/job/2" },
    { context: "ci/external", state: "ERROR", targetUrl: "https://ci.example/x" },
    { name: "lint", status: "IN_PROGRESS", conclusion: null },
  ];
  assert.deepEqual(P.failedChecks(rollup), [
    { name: "build", workflow: "CI", url: "https://github.com/acme/app/actions/runs/1/job/2" },
    { name: "ci/external", workflow: null, url: "https://ci.example/x" },
  ]);
  assert.deepEqual(P.failedChecks(null), []);
  // summarizeChecks keeps its old shape.
  assert.deepEqual(P.summarizeChecks(null), { passing: 0, failing: 0, pending: 0, failed: [] });
}

// ── A failed run's log, split by job ──
{
  const log = [
    "build\tRun build\t2026-01-01T10:00:00.000Z > vite build",
    "build\tRun build\t2026-01-01T10:00:01.000Z error: 'readGlassLevel' is not exported by client/settings.ts",
    "test\tRun tests\t2026-01-01T10:00:02.000Z AssertionError: expected 1 to be 2",
    "not a log line",
  ].join("\n");
  const jobs = P.splitFailedLog(log);
  assert.deepEqual(Object.keys(jobs).sort(), ["build", "test"]);
  assert.ok(jobs.build.includes("'readGlassLevel' is not exported"));
  assert.ok(!jobs.build.includes("2026-01-01"), "timestamps are dropped");
  assert.ok(!jobs.build.includes("AssertionError"), "another job's lines stay out");
  assert.deepEqual(P.splitFailedLog(""), {});
}

// ── Excerpts per job, fetched once per commit ──
{
  const calls = [];
  const gh = async (_cwd, args) => {
    calls.push(args.join(" "));
    if (args[0] === "run" && args[1] === "list") return { ok: true, stdout: JSON.stringify([{ databaseId: 7, name: "CI", conclusion: "failure", status: "completed" }, { databaseId: 8, name: "Docs", conclusion: "success", status: "completed" }]), stderr: "", missing: false };
    if (args[0] === "run" && args[1] === "view") return { ok: true, stdout: "build\tstep\t2026-01-01T00:00:00Z error: boom\n", stderr: "", missing: false };
    throw new Error("unexpected " + args.join(" "));
  };
  const a = await P.jobExcerpts("/r", "abc123", { gh, now: 1 });
  assert.ok(a.build.includes("error: boom"));
  assert.equal(calls.filter((c) => c.startsWith("run view")).length, 1, "only the failing run's log is read");
  const n = calls.length;
  await P.jobExcerpts("/r", "abc123", { gh, now: 2 });
  assert.equal(calls.length, n, "served from the cache");
  // gh down: nothing, no throw.
  assert.deepEqual(await P.jobExcerpts("/other", "def456", { gh: async () => ({ ok: false, stdout: "", stderr: "x", missing: true }), now: 3 }), {});
}

// ── Prompts ──
{
  const one = P.fixCheckPrompt(PR, { name: "build", workflow: "CI" }, "error: x");
  assert.ok(one.includes('CI check "build" (workflow CI) failed on PR #13'));
  assert.ok(one.includes("error: x"));
  assert.ok(one.includes("Don't skip or weaken the failing test."));
  assert.ok(P.fixCheckPrompt(PR, { name: "lint" }, null).includes("log couldn't be read"));
  const thread = { path: "a.ts", line: 3, author: "rev", body: "rename\nthis", id: "T1" };
  assert.ok(P.fixThreadPrompt(PR, thread).includes("a.ts:3 (rev): rename this"));
  const all = P.fixAllPrompt(PR, [{ name: "build", excerpt: "boom" }, { name: "test", workflow: "CI", excerpt: null }], [thread]);
  assert.ok(all.includes("3 things to fix"));
  assert.ok(all.includes("### build"));
  assert.ok(all.includes("### test (CI)"));
  assert.ok(all.includes("a.ts:3 (rev)"));
  assert.equal(P.threadKey(thread), "T1");
  assert.equal(P.threadKey({ path: "b.ts", line: null, author: "x", body: "y" }), "b.ts:0");
}

// ── Queued fixes: one message, and a second one joins it ──
{
  const a = { key: "check:build", text: "fix build" };
  const b = { key: "thread:T1", text: "fix comment" };
  assert.equal(P.combineFix([a]), "fix build");
  const both = P.combineFix([a, b]);
  assert.ok(both.startsWith("Fix these 2 problems"));
  assert.ok(both.includes("### 1\nfix build") && both.includes("### 2\nfix comment"));
  // Nothing pending: the part is queued as it is.
  let m = P.mergeFix(null, [], [a], "T");
  assert.deepEqual([m.replace, m.duplicate, m.next.combined], [-1, false, "fix build"]);
  // Pending and still in the queue: the second joins the first, replacing its item.
  m = P.mergeFix(m.next, ["fix build"], [b], "T2");
  assert.equal(m.replace, 0);
  assert.equal(m.next.parts.length, 2);
  assert.equal(m.next.combined, both);
  // The same fix again changes nothing.
  assert.equal(P.mergeFix(m.next, [both], [a], "T3").duplicate, true);
  // The queue sent it since: it is no longer waiting, so the new one starts a fresh message.
  m = P.mergeFix(m.next, [], [b], "T4");
  assert.deepEqual([m.replace, m.next.parts.length, m.next.combined], [-1, 1, "fix comment"]);
  // Junk metadata is not a pending fix.
  assert.equal(P.readPendingFix({ [P.PRFIX_META]: { combined: 1, parts: "x" } }), null);
  assert.equal(P.readPendingFix(null), null);
  assert.equal(P.readPendingFix({ [P.PRFIX_META]: { combined: "c", parts: [{ key: "k", text: "t" }, 5], at: "x" } }).parts.length, 1);
}

// ── Sending: now when idle, after the turn when it works ──
{
  const log = [];
  let status = "idle";
  let meta = null;
  let queue = [];
  const deps = {
    agent: async () => ({ status, metadata: meta ? { [P.PRFIX_META]: meta } : null }),
    send: async (_id, text) => void log.push(["send", text]),
    queue: {
      read: async () => [...queue],
      add: async (_id, text) => {
        if (queue.length >= 3) throw new Error("The queue holds 3 messages.");
        queue.push(text);
        log.push(["add", text]);
      },
      remove: async (_id, i) => {
        log.push(["remove", queue[i]]);
        queue.splice(i, 1);
      },
    },
    setPending: async (_id, v) => void (meta = v),
  };
  const a = { key: "check:build", text: "fix build" };
  const b = { key: "thread:T1", text: "fix comment" };
  // Idle: sent at once, nothing queued.
  let r = await P.sendFix("A", [a], deps);
  assert.deepEqual(r, { queued: false, merged: false, duplicate: false });
  assert.deepEqual(log.pop(), ["send", "fix build"]);
  // Working: queued, and remembered.
  status = "running";
  r = await P.sendFix("A", [a], deps);
  assert.deepEqual(r, { queued: true, merged: false, duplicate: false });
  assert.deepEqual(queue, ["fix build"]);
  assert.equal(meta.parts.length, 1);
  // Asking for the same one again is a no-op.
  assert.equal((await P.sendFix("A", [a], deps)).duplicate, true);
  assert.deepEqual(queue, ["fix build"]);
  // A second problem turns the queued fix into "fix both": one item, the combined message.
  r = await P.sendFix("A", [b], deps);
  assert.deepEqual(r, { queued: true, merged: true, duplicate: false });
  assert.equal(queue.length, 1);
  assert.ok(queue[0].startsWith("Fix these 2 problems"));
  assert.equal(meta.parts.length, 2);
  // Fix all as one request while working: one item.
  queue = [];
  meta = null;
  await P.sendFix("A", [a, b], deps);
  assert.equal(queue.length, 1);
  assert.ok(queue[0].startsWith("Fix these 2 problems"));
  // A full queue refuses, and the fix that was waiting stays.
  queue = ["x", "y", "fix build"];
  meta = { parts: [a], combined: "fix build", at: "T" };
  queue = ["x", "y", "fix build"];
  const failing = { ...deps, queue: { ...deps.queue, add: async (_id, text) => { if (text.startsWith("Fix these")) throw new Error("The queue holds 3 messages."); queue.push(text); } } };
  await assert.rejects(P.sendFix("A", [b], failing), /queue holds 3/);
  assert.ok(queue.includes("fix build"), "the old fix is put back");
  // A missing agent is an error, not a silent drop.
  await assert.rejects(P.sendFix("A", [a], { ...deps, agent: async () => null }), /isn't there/);
}

// ── Merge: the hold, and merging anyway ──
{
  const open = { available: true, reason: null, checks: { passing: 3, failing: 0, pending: 0, failed: [] }, threads: [], watching: null };
  const pr = (o = {}) => ({ ...open, pr: { number: 13, url: PR.url, title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: "a".repeat(40), ...o } });
  const ran = [];
  const gh = async (_c, args) => {
    ran.push(args);
    return { ok: true, stdout: "", stderr: "", missing: false };
  };
  const none = async () => ({ n: 0, items: [] });
  const one = async () => ({ n: 1, items: ["tests/a.test.ts:2"] });
  const deps = (status, hold) => ({ status: async () => status, hold, gh });
  // Plain merge: squash, pinned to the head it was shown at.
  let r = await P.mergePrDetailed("/r", {}, deps(pr(), none));
  assert.deepEqual([r.merged, r.anyway, r.message], [true, false, "Merged PR #13."]);
  assert.deepEqual(ran.at(-1), ["pr", "merge", "13", "--squash", "--match-head-commit", "a".repeat(40)]);
  // The old entry point still returns the message.
  assert.equal(await P.mergePr("/r", {}, deps(pr(), none)), "Merged PR #13.");
  // A skipped test holds it: nothing is run.
  ran.length = 0;
  await assert.rejects(P.mergePrDetailed("/r", {}, deps(pr(), one)), (e) => e.message.startsWith("Held: 1 skipped test: tests/a.test.ts:2") && P.isHold(e.message));
  assert.equal(ran.length, 0);
  // Merge anyway goes through and says so.
  r = await P.mergePrDetailed("/r", { anyway: true }, deps(pr(), one));
  assert.deepEqual([r.merged, r.anyway, r.held], [true, true, 1]);
  assert.ok(r.message.includes("anyway"));
  // The other refusals come first and "anyway" never skips them.
  await assert.rejects(P.mergePrDetailed("/r", { anyway: true }, deps(pr({ draft: true }), none)), /is a draft/);
  await assert.rejects(P.mergePrDetailed("/r", { anyway: true }, deps(pr({ mergeable: "CONFLICTING" }), none)), /conflicts/);
  await assert.rejects(P.mergePrDetailed("/r", { anyway: true }, deps({ ...pr(), checks: { passing: 1, failing: 2, pending: 0, failed: ["a", "b"] } }, none)), /2 checks are failing/);
  await assert.rejects(P.mergePrDetailed("/r", { anyway: true }, deps({ ...pr(), checks: { passing: 1, failing: 0, pending: 1, failed: [] } }, none)), /1 check is still running/);
  // Closed or missing PR: a message, not a merge.
  assert.equal((await P.mergePrDetailed("/r", {}, deps(pr({ state: "MERGED" }), none))).merged, false);
  assert.equal((await P.mergePrDetailed("/r", {}, deps({ ...open, pr: null, reason: "No pull request." }, none))).message, "No pull request.");
  // gh refusing is an error with its first line.
  await assert.rejects(
    P.mergePrDetailed("/r", {}, { status: async () => pr(), hold: none, gh: async () => ({ ok: false, stdout: "", stderr: "Pull request is not mergeable\nmore", missing: false }) }),
    /not mergeable/,
  );
}

// ── A comment on the PR ──
{
  const sent = [];
  const gh = async (_c, args) => (sent.push(args), { ok: true, stdout: "", stderr: "", missing: false });
  const status = async () => ({ pr: { number: 13, state: "OPEN" } });
  assert.equal(await P.commentPr("/r", "reason", { status, gh }), true);
  assert.deepEqual(sent[0], ["pr", "comment", "13", "--body", "reason"]);
  assert.equal(await P.commentPr("/r", "x", { status: async () => ({ pr: null }), gh }), false);
  assert.equal(await P.commentPr("/r", "x", { status: async () => ({ pr: { number: 1, state: "MERGED" } }), gh }), false);
}

// ── A draft PR for the stacked flow ──
{
  const seen = [];
  const pushed = [];
  const gh = async (_c, args) => {
    seen.push(args);
    return { ok: true, stdout: "Creating draft pull request for b into a in acme/app\n\nhttps://github.com/acme/app/pull/21\n", stderr: "", missing: false };
  };
  const r = await P.openDraftPr({ cwd: "/r", base: "feature/one", head: "feature/two", title: "  Two:  the  second part ", body: "Stacked on #20" }, { gh, push: async (...a) => void pushed.push(a) });
  assert.deepEqual(r, { url: "https://github.com/acme/app/pull/21", number: 21 });
  assert.deepEqual(seen[0], ["pr", "create", "--draft", "--base", "feature/one", "--head", "feature/two", "--title", "Two: the second part", "--body", "Stacked on #20"]);
  assert.deepEqual(pushed, [], "nothing is pushed unless asked");
  await P.openDraftPr({ cwd: "/r", base: "main", head: "x", title: "t", body: "", push: true }, { gh, push: async (...a) => void pushed.push(a) });
  assert.deepEqual(pushed, [["/r", "x"]]);
  // Bad input never reaches gh.
  seen.length = 0;
  await assert.rejects(P.openDraftPr({ cwd: "/r", base: "--web", head: "x", title: "t", body: "" }, { gh }), /branch name/);
  await assert.rejects(P.openDraftPr({ cwd: "/r", base: "a b", head: "x", title: "t", body: "" }, { gh }), /branch name/);
  await assert.rejects(P.openDraftPr({ cwd: "/r", base: "main", head: "main", title: "t", body: "" }, { gh }), /two different branches/);
  await assert.rejects(P.openDraftPr({ cwd: "/r", base: "main", head: "x", title: "   ", body: "" }, { gh }), /needs a title/);
  assert.equal(seen.length, 0);
  // gh's own failure is reported by its first non-empty line; a reply with no URL is an error too.
  await assert.rejects(P.openDraftPr({ cwd: "/r", base: "main", head: "x", title: "t", body: "" }, { gh: async () => ({ ok: false, stdout: "", stderr: "\nno commits between main and x\n", missing: false }) }), /no commits between/);
  await assert.rejects(P.openDraftPr({ cwd: "/r", base: "main", head: "x", title: "t", body: "" }, { gh: async () => ({ ok: true, stdout: "done", stderr: "", missing: false }) }), /didn't say where/);
}
console.log("prfix: all passed");

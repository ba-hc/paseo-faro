import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const L = await load("/shared/lab.ts");
const C = await load("/shared/lab-contracts.ts");

const probe = (ok, extra = {}) => ({ ok, timedOut: false, ms: 1200, output: ok ? "ok" : "not ok 1 - fails", ...extra });

// ── What changed, split into tests and the rest ──
{
  const raw = "M\0src/a.ts\0A\0tests/a.test.ts\0D\0src/old.ts\0T\0bin/run\0";
  const changes = L.parseNameStatus(raw);
  assert.deepEqual(changes, [
    { status: "M", path: "src/a.ts" },
    { status: "A", path: "tests/a.test.ts" },
    { status: "D", path: "src/old.ts" },
    { status: "M", path: "bin/run" },
  ]);
  assert.deepEqual(L.parseNameStatus(""), []);
  assert.deepEqual(L.parseNameStatus("M\0"), [], "a status with no path is dropped");
  // Untracked files count as added, once, and never twice when the diff already has them (a staged new file).
  const merged = L.mergeChanges(changes, ["src/new.ts", "tests/a.test.ts", "dir\\win.test.js"]);
  assert.deepEqual(merged.slice(4), [{ status: "A", path: "src/new.ts" }, { status: "A", path: "dir/win.test.js" }]);
  assert.equal(merged.length, 6);

  // Tests are Faro's own idea of a test file; config and fixtures outside a tests folder are not.
  const { tests, rest } = L.splitChanges([
    { status: "A", path: "src/a.test.ts" },
    { status: "M", path: "src/a.ts" },
    { status: "D", path: "tests/old.test.mjs" },
    { status: "M", path: "tests/helpers/make.ts" },
    { status: "M", path: "vitest.config.ts" },
    { status: "A", path: "pkg/test_thing.py" },
    { status: "M", path: "docs/testing.md" },
  ]);
  assert.deepEqual(tests.map((c) => c.path), ["src/a.test.ts", "tests/old.test.mjs", "tests/helpers/make.ts", "pkg/test_thing.py"]);
  assert.deepEqual(rest.map((c) => c.path), ["src/a.ts", "vitest.config.ts", "docs/testing.md"]);

  // Red applies only the tests, deletions included; green applies everything.
  assert.deepEqual(L.overlayOf(tests), { write: ["src/a.test.ts", "tests/helpers/make.ts", "pkg/test_thing.py"], remove: ["tests/old.test.mjs"] });

  // Paths from git join safely under a folder.
  for (const bad of ["", "/etc/passwd", "C:\\x", "../x", "a/../../x", ".git/config", ".GIT/hooks/x", "a\0b"]) assert.equal(L.safeRel(bad), false, JSON.stringify(bad));
  for (const ok of ["a.ts", "src/deep/a.ts", "a\\b.ts", ".github/workflows/ci.yml", "x/.git-keep"]) assert.equal(L.safeRel(ok), true, ok);
}

// ── Before anything runs ──
{
  const t = { status: "A", path: "tests/a.test.ts" };
  const s = { status: "M", path: "src/a.ts" };
  assert.equal(L.planProof([t, s], false).verdict, "no-check", "no check beats everything");
  assert.equal(L.planProof([], true).verdict, "no-tests", "nothing changed");
  assert.match(L.planProof([], true).why, /Nothing changed/);
  assert.equal(L.planProof([s], true).verdict, "no-tests");
  assert.equal(L.planProof([t], true).verdict, "only-tests");
  assert.equal(L.planProof([{ status: "D", path: "tests/old.test.ts" }, s], true).verdict, "no-tests", "a removed test proves nothing");
  assert.match(L.planProof([{ status: "D", path: "tests/old.test.ts" }, s], true).why, /only removed/);
  assert.equal(L.planProof([{ status: "D", path: "tests/old.test.ts" }, t, s], true), null, "a removed test beside a new one is fine");
  assert.equal(L.planProof([t, s], true), null, "tests and code: the check runs");
}

// ── The flake gate ──
{
  let runs = 0;
  const script = (...answers) => async () => probe(answers[Math.min(runs++, answers.length - 1)]);
  // Expected answer on the first run: no second run.
  let g = await L.gate(script(false), (p) => p.ok);
  assert.equal(runs, 1);
  assert.deepEqual([g.again, g.flaky, g.ok], [null, false, false]);
  // Unexpected and confirmed: two runs, not flaky.
  runs = 0;
  g = await L.gate(script(true, true), (p) => p.ok);
  assert.equal(runs, 2);
  assert.deepEqual([g.flaky, g.ok], [false, true]);
  // Unexpected, then the other answer: flaky.
  runs = 0;
  g = await L.gate(script(true, false), (p) => p.ok);
  assert.deepEqual([runs, g.flaky], [2, true]);
  // A timeout is not an answer: no second run after one, and a second that times out isn't a flake.
  runs = 0;
  g = await L.gate(async () => (runs++, probe(false, { timedOut: true })), () => true);
  assert.deepEqual([runs, g.timedOut, g.flaky], [1, true, false]);
  runs = 0;
  g = await L.gate(async () => (runs++ ? probe(true, { timedOut: true }) : probe(false)), () => true);
  assert.deepEqual([runs, g.timedOut, g.flaky], [2, true, false]);
}

// ── Verdicts ──
{
  const side = (ok, o = {}) => ({ first: probe(ok), again: null, flaky: false, timedOut: false, ok, ...o });
  const v = (red, green) => L.proofVerdict(red, green).verdict;
  assert.equal(v(side(false), side(true)), "proven", "red fails, green passes");
  assert.equal(v(side(true), side(true)), "not-proven", "the tests pass without the change");
  assert.match(L.proofVerdict(side(true), side(true)).why, /pass without the change/);
  assert.equal(v(side(true), side(false)), "broken", "green fails");
  assert.equal(v(side(false), side(false)), "inconclusive", "both fail");
  assert.equal(v(side(false, { timedOut: true }), side(true)), "inconclusive", "a timeout proves nothing");
  assert.equal(v(side(true), side(true, { timedOut: true })), "inconclusive");
  // A flake outranks the rest: the two runs of one side disagreed.
  assert.equal(v(side(true, { flaky: true }), side(true)), "flaky");
  assert.equal(v(side(false), side(false, { flaky: true })), "flaky");
  assert.equal(v(side(false, { timedOut: true, flaky: true }), side(true)), "inconclusive", "a timeout comes before a flake");
  // A check that can't start proves nothing: on the old code it may be the very script the change adds.
  const gone = (output, code = 1) => side(false, { first: probe(false, { output, code }) });
  const missing = L.proofVerdict(gone('npm error Missing script: "verify"'), side(true));
  assert.equal(missing.verdict, "inconclusive", "red fails because the check isn't there");
  assert.match(missing.why, /doesn't start in the copy/);
  assert.equal(v(side(true), gone("sh: 1: vitest: command not found", 127)), "inconclusive", "green fails because a tool isn't installed");
  assert.equal(v(gone("FAIL a.test.js: user not found"), side(true)), "proven", "a test that says not found in its own message is a real failure");
  assert.equal(v(gone("", 9009), side(true)), "inconclusive", "cmd.exe can't find the command");
  for (const text of ["make: *** No rule to make target 'test'.  Stop.", "'vitest' is not recognized as an internal or external command,", 'error Command "test" not found.', "error: Justfile does not contain recipe `test`", "npm error code ENOENT\nnpm error Could not read package.json", "go: cannot find main module", "Task 'test' not found in root project"]) {
    assert.equal(L.checkMissing({ output: text, code: 1 }), true, text);
  }
  for (const text of ["AssertionError: expected 1 to equal 2", "FAIL tests/a.test.js", "Error: user not found", "1 failed, 4 passed"]) assert.equal(L.checkMissing({ output: text, code: 1 }), false, text);
  assert.equal(L.checkMissing({ output: "", code: null }), false);
  // The words exist for every verdict, and only runs leave a card.
  for (const k of ["proven", "not-proven", "broken", "flaky", "inconclusive", "no-tests", "only-tests", "no-check"]) assert.ok(L.proofTitle[k], k);
  assert.deepEqual(["proven", "not-proven", "broken", "flaky", "inconclusive", "no-tests", "only-tests", "no-check"].filter(L.ranVerdict), ["proven", "not-proven", "broken", "flaky", "inconclusive"]);
}

// ── Words for the agent ──
{
  const base = { command: "npm test", tests: ["a.test.ts", "b.test.ts"], testsTotal: 2, greenTail: "AssertionError: 1 !== 2\n  at a.test.ts:4", base: "abc123def456" };
  const np = L.proofTell({ ...base, verdict: "not-proven" });
  assert.match(np, /a\.test\.ts, b\.test\.ts/);
  assert.match(np, /fails before the change and passes after/);
  const br = L.proofTell({ ...base, verdict: "broken" });
  assert.match(br, /`npm test` fails/);
  assert.match(br, /AssertionError: 1 !== 2/);
  for (const v of ["proven", "flaky", "inconclusive", "no-tests", "only-tests", "no-check"]) assert.equal(L.proofTell({ ...base, verdict: v }), null, v);
  assert.match(L.proofTell({ ...base, tests: ["a", "b", "c", "d", "e", "f"], testsTotal: 9, verdict: "not-proven" }), /and 3 more/);

  const turn = { n: 7, id: "t7", prompt: "make login faster", at: "2026-12-01T10:00:00Z", before: "aaa", after: "now" };
  const b = L.bisectTell({ outcome: "broke", command: "npm test", turn, stat: " src/a.ts | 4 ++--", tail: "FAIL a" });
  assert.match(b, /Turn 7 broke `npm test`/);
  assert.match(b, /«make login faster»/);
  assert.match(b, /git diff --stat/);
  assert.match(b, /src\/a\.ts \| 4/);
  assert.match(b, /FAIL a/);
  assert.equal(L.bisectTell({ outcome: "passes-now", command: "x", turn: null, stat: "", tail: "" }), null);
  assert.equal(L.bisectTell({ outcome: "broke", command: "x", turn: null, stat: "", tail: "" }), null);

  // Output shown on a card is the last lines, capped, with secrets out.
  const out = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\nTOKEN=sk-abcdefghijklmnopqrstuvwxyz";
  const tail = L.tailLines(out, 4);
  assert.deepEqual(tail.split("\n").slice(0, 3), ["line 18", "line 19", "TOKEN=[redacted]"].slice(0, 3).length ? tail.split("\n").slice(0, 3) : []);
  assert.equal(tail.split("\n").length, 4);
  assert.doesNotMatch(tail, /sk-abcdef/);
  assert.match(L.tailLines("x".repeat(500), 1, 50), /^x{49}…$/);
}

// ── Which turn broke it ──
{
  /** State i fails once i >= firstFail; the last state is "now". Counts what is run. */
  const world = (firstFail, o = {}) => {
    const calls = [];
    const fn = async (i) => {
      calls.push(i);
      if (o.timeoutAt === i) return probe(false, { timedOut: true });
      return probe(i < firstFail);
    };
    return { fn, calls };
  };
  const ceilLog2 = (n) => Math.ceil(Math.log2(n));

  // Passes now: one run, nothing to look for.
  {
    const w = world(99);
    const r = await L.bisectTurns(6, w.fn);
    assert.deepEqual(r.outcome, { kind: "passes-now" });
    assert.deepEqual([r.probes, w.calls], [1, [6]]);
  }
  // It already failed before the oldest turn: now, the oldest, and the oldest once more.
  {
    const w = world(0);
    const r = await L.bisectTurns(6, w.fn);
    assert.deepEqual(r.outcome, { kind: "already-failing" });
    assert.deepEqual(w.calls, [6, 0, 0]);
  }
  // Every possible culprit is found, and in about log2(n) runs plus the two confirming ones.
  for (const n of [1, 2, 3, 5, 7, 10]) {
    for (let firstFail = 1; firstFail <= n; firstFail++) {
      const w = world(firstFail);
      const r = await L.bisectTurns(n, w.fn);
      assert.deepEqual(r.outcome, { kind: "broke", turn: firstFail - 1 }, `n=${n} firstFail=${firstFail}`);
      assert.ok(r.probes <= 2 + ceilLog2(n) + 2, `n=${n} firstFail=${firstFail}: ${r.probes} runs`);
      assert.equal(r.probes, w.calls.length, "probes counts every run");
      // The two states that bound the answer were run again: the last passing and the first failing.
      assert.deepEqual(w.calls.slice(-2), [firstFail - 1, firstFail]);
      // A state is run once in the search itself.
      const searched = w.calls.slice(0, -2);
      assert.equal(new Set(searched).size, searched.length, `n=${n} firstFail=${firstFail}: no state searched twice`);
    }
  }
  // Ten turns, the middle one: 11 states, now + oldest + 3 halvings + 2 confirmations.
  {
    const w = world(5);
    const r = await L.bisectTurns(10, w.fn);
    assert.equal(r.outcome.turn, 4);
    assert.deepEqual(w.calls.slice(0, 2), [10, 0]);
    assert.ok(r.probes <= 8);
  }
  // A boundary that doesn't repeat is flaky, not a culprit.
  {
    const w = world(3);
    let seen = 0;
    const fresh = async (i) => {
      seen++;
      return probe(i === 3 ? true : i < 3);
    };
    const r = await L.bisectTurns(5, w.fn, fresh);
    assert.deepEqual(r.outcome, { kind: "flaky" });
    assert.equal(seen, 2, "both boundaries were asked again");
    const r2 = await L.bisectTurns(5, world(3).fn, async (i) => probe(i < 2));
    assert.deepEqual(r2.outcome, { kind: "flaky" }, "the passing side failed the second time");
  }
  // An oldest state that fails once and passes once is flaky too.
  {
    const r = await L.bisectTurns(4, world(0).fn, async () => probe(true));
    assert.deepEqual(r.outcome, { kind: "flaky" });
  }
  // An oldest state where the check can't start is not "already failing": the script wasn't there yet.
  {
    const r = await L.bisectTurns(4, async (i) => (i === 4 ? probe(false) : probe(false, { output: 'npm error Missing script: "verify"' })));
    assert.equal(r.outcome.kind, "inconclusive");
    assert.match(r.outcome.why, /doesn't start on the oldest state/);
    assert.equal(r.probes, 2, "now, then the oldest");
  }
  // A timeout anywhere stops the search with no culprit named.
  for (const at of [4, 0, 2]) {
    const r = await L.bisectTurns(4, world(2, { timeoutAt: at }).fn);
    assert.equal(r.outcome.kind, "inconclusive", `timeout at ${at}`);
    assert.match(r.outcome.why, /time limit/);
  }
  assert.equal((await L.bisectTurns(4, world(2).fn, async () => probe(false, { timedOut: true }))).outcome.kind, "inconclusive", "a timeout on the confirming run");
  assert.equal((await L.bisectTurns(0, world(0).fn)).outcome.kind, "inconclusive", "no turns, nothing to look through");
}

// ── Flaky here ──
{
  const run = (o) => ({ tree: "t1", command: "npm test", ok: true, at: "2026-12-01T14:02:00.000Z", ms: 100, ...o });
  // Same files and command with both answers is flaky; one answer is not.
  assert.deepEqual(L.flakes([run({}), run({ at: "2026-12-01T14:03:00.000Z" })]), []);
  const f = L.flakes([run({}), run({ ok: false, at: "2026-12-01T14:05:00.000Z" })]);
  assert.deepEqual(f, [{ tree: "t1", command: "npm test", lab: false, pass: "2026-12-01T14:02:00.000Z", fail: "2026-12-01T14:05:00.000Z" }]);
  // A pass and a fail on different files, or with a different command, are just different runs.
  assert.deepEqual(L.flakes([run({}), run({ ok: false, tree: "t2" })]), []);
  assert.deepEqual(L.flakes([run({}), run({ ok: false, command: "npm run lint" })]), []);
  // A copy and your folder aren't compared: the copy may lack files your folder has.
  assert.deepEqual(L.flakes([run({}), run({ ok: false, lab: true })]), []);
  assert.equal(L.flakes([run({ lab: true }), run({ ok: false, lab: true })]).length, 1, "two runs in copies are");
  // The latest of each answer is reported, newest flake first.
  const many = L.flakes([
    run({ at: "2026-12-01T10:00:00.000Z" }),
    run({ ok: false, at: "2026-12-01T10:01:00.000Z" }),
    run({ at: "2026-12-01T10:09:00.000Z" }),
    run({ tree: "t9", at: "2026-12-01T11:00:00.000Z" }),
    run({ tree: "t9", ok: false, at: "2026-12-01T11:01:00.000Z" }),
  ]);
  assert.deepEqual(many.map((x) => x.tree), ["t9", "t1"]);
  assert.equal(many[1].pass, "2026-12-01T10:09:00.000Z");

  // Capped at 60 runs per folder and 40 folders; the folder used last stays, the one used longest ago goes.
  let store = {};
  for (let i = 0; i < 70; i++) store = L.addRun(store, "/a", run({ tree: `t${i}` }));
  assert.equal(store["/a"].length, L.RUNS_PER_FOLDER);
  assert.equal(store["/a"][0].tree, "t10", "the oldest runs fall off");
  for (let i = 0; i < 45; i++) store = L.addRun(store, `/f${i}`, run({}));
  assert.equal(Object.keys(store).length, L.RUN_FOLDERS);
  assert.ok(!("/a" in store), "the folder used longest ago is dropped");
  assert.ok("/f44" in store);
  store = L.addRun(store, "/f10", run({}));
  assert.equal(Object.keys(store).at(-1), "/f10", "a folder used again moves to the end");
  const before = JSON.stringify(store);
  L.addRun(store, "/x", run({}));
  assert.equal(JSON.stringify(store), before, "the store is not changed in place");

  // Stored data is read back whatever it looks like (a restart, an older Faro, a bad write).
  assert.deepEqual(L.readRuns(undefined), {});
  assert.deepEqual(L.readRuns([1, 2]), {});
  assert.deepEqual(L.readRuns({ "/a": "x", "/b": [null, 3, { tree: 1 }, run({ lab: true }), run({ lab: "yes" })] }), { "/b": [run({ lab: true }), run({})] });
}

// ── The result schemas accept what the daemon stores ──
{
  const side = (ok) => ({ first: probe(ok), again: null, flaky: false, timedOut: false, ok });
  const { verdict, why } = L.proofVerdict(side(true), side(true));
  const record = {
    at: "2026-12-01T10:00:00.000Z",
    scope: "turn",
    turn: 7,
    turnId: "t7",
    base: "abc123def456",
    command: "npm test",
    verdict,
    why,
    tests: ["tests/a.test.ts"],
    testsTotal: 1,
    changed: 2,
    red: { ok: true, secs: 3, flaky: false },
    green: { ok: true, secs: 4, flaky: false },
    redTail: "ok 1",
    greenTail: "",
    flakyBefore: false,
    canTell: true,
  };
  assert.deepEqual(C.proofRecord.parse(record), record);
  assert.equal(C.proofRecord.safeParse({ ...record, verdict: "wat" }).success, false);
  assert.equal(C.proofRecord.safeParse({ ...record, tests: Array(13).fill("a") }).success, false, "the card shows at most 12 test files");
  const bisect = {
    at: "2026-12-01T10:00:00.000Z",
    command: "npm test",
    outcome: "broke",
    why: "It passes just before that turn and fails right after it.",
    turns: 7,
    turn: { n: 7, id: "t7", prompt: "make login faster", at: "2026-12-01T09:00:00.000Z", before: "aaa", after: "now" },
    tail: "FAIL",
    stat: " a | 1 +",
    probes: 8,
    untracked: 2,
  };
  assert.deepEqual(C.bisectRecord.parse(bisect), bisect);
  assert.deepEqual(C.bisectRecord.parse({ ...bisect, outcome: "passes-now", turn: null }).turn, null);
  assert.equal(L.PROOF_META, "faro.lab.proof");
  assert.equal(L.BISECT_META, "faro.lab.bisect");
  assert.deepEqual([L.PROOF_KIND, L.BISECT_KIND], ["faro-proof", "faro-bisect"]);
  // The setting is off unless you turn it on.
  const { faroSettings } = await load("/shared/contracts.ts");
  assert.equal(faroSettings.schema.parse({}).labProve, "off");
  assert.equal(faroSettings.schema.parse({ labProve: "auto" }).labProve, "auto");
}

// ── Do the tests bite? ──
{
  const out = (caught, slipped, broke = 0) => L.mutateOutcome({ caught, slipped, broke });
  assert.deepEqual([out(6, 0).verdict, out(5, 1).verdict, out(1, 5).verdict, out(0, 3).verdict], ["bites", "some", "some", "none"]);
  assert.equal(out(2, 0, 3).verdict, "bites", "a change that stopped the code compiling counts neither way");
  assert.equal(out(0, 0, 2).why, L.mutateWhy.allBroke);
  assert.deepEqual([out(0, 0).verdict, out(0, 0).why], ["inconclusive", L.mutateWhy.noTime]);
  assert.equal(out(6, 0).why, L.mutateWhy.bites);
  for (const v of ["bites", "some", "none", "fails-first", "no-mutants", "flaky", "inconclusive", "no-check"]) assert.ok(L.mutateTitle[v], v);
  assert.equal(L.mutateTitle.bites, "The tests bite");
  assert.equal(L.mutateTitle.some, "Some slipped through");
  assert.equal(L.mutateTitle.none, "The tests don't bite");
  // Only runs leave a card.
  assert.deepEqual(["bites", "some", "none", "fails-first", "no-mutants", "flaky", "inconclusive", "no-check"].map((v) => L.ranMutate(v, 3)), [true, true, true, true, false, true, true, false]);
  assert.equal(L.ranMutate("inconclusive", 0), false, "nothing was planned: nothing ran");
  assert.deepEqual([L.MUTATE_META, L.MUTATE_KIND], ["faro.lab.mutate", "faro-mutate"]);

  const slips = [
    { path: "src/calc.js", line: 2, before: "exports.adult = (age) => age >= 18;", after: "exports.adult = (age) => age > 18;", op: "compare" },
    { path: "src/calc.js", line: 1, before: "exports.max = (a, b) => (a > b ? a : b);", after: "exports.max = (a, b) => (a >= b ? a : b);", op: "compare" },
  ];
  const record = { at: "2026-12-01T10:00:00.000Z", scope: "turn", turn: 7, turnId: "t7", base: "abc123def456", command: "npm test", verdict: "some", why: L.mutateWhy.some, planned: 6, caught: 4, slipped: 2, broke: 0, untried: 0, secs: 3, slips, canTell: true };
  const tell = L.mutateTell(record);
  assert.match(tell, /broke your change in 6 small ways and ran `npm test` after each one/);
  assert.match(tell, /These 2 passed anyway/);
  assert.match(tell, /src\/calc\.js:2\n {2}- exports\.adult = \(age\) => age >= 18;\n {2}\+ exports\.adult = \(age\) => age > 18;/);
  assert.match(tell, /fail on exactly these changes/);
  assert.match(tell, /Don't change the code under test/);
  assert.match(tell, /say so instead of adding a test/);
  assert.doesNotMatch(tell, /\n\n\n/);
  assert.match(L.mutateTell({ ...record, slipped: 1, caught: 5, slips: [slips[0]] }), /This one passed anyway/);
  assert.match(L.mutateTell({ ...record, slipped: 14, slips }), /12 more not listed/, "more slipped than are listed");
  assert.match(L.mutateTell({ ...record, verdict: "none", caught: 0, slipped: 2 }), /broke your change in 2 small ways/);
  for (const v of ["bites", "fails-first", "no-mutants", "flaky", "inconclusive", "no-check"]) assert.equal(L.mutateTell({ ...record, verdict: v }), null, v);
  assert.equal(L.mutateTell({ ...record, slips: [] }), null, "nothing to list");

  // The result schema accepts what the daemon stores, and no more than the card can show.
  assert.deepEqual(C.mutateRecord.parse(record), record);
  assert.equal(C.mutateRecord.safeParse({ ...record, verdict: "wat" }).success, false);
  assert.equal(C.mutateRecord.safeParse({ ...record, slips: Array(13).fill(slips[0]) }).success, false, "the card lists at most 12");
  assert.equal(C.mutateRecord.safeParse({ ...record, slips: [{ ...slips[0], line: 0 }] }).success, false);
  assert.deepEqual(C.mutateRecord.parse({ ...record, turn: null, turnId: null, verdict: "no-mutants", slips: [], canTell: false }).slips, []);
  // The state and the job know the probe; an older daemon's state, with no `mutate`, still reads.
  const job = { kind: "mutate", startedAt: "2026-12-01T10:00:00.000Z", step: { code: "mutant", n: 2, of: 6 }, stopping: false };
  assert.equal(C.labJob.parse(job).kind, "mutate");
  const state = { check: null, turns: 0, job: null, proof: null, bisect: null, flaky: null, runs: 0 };
  assert.equal(C.labState.output.parse(state).mutate, undefined);
  assert.equal(C.labState.output.parse({ ...state, mutate: record }).mutate.verdict, "some");
  assert.equal(C.labMutate.name, "faro.lab.mutate");
  assert.equal(C.labMutate.input.safeParse({ cwd: "/a", agentId: null, scope: "branch" }).success, true);
  assert.equal(C.labMutate.input.safeParse({ cwd: "/a", scope: "everything" }).success, false);
  assert.equal(C.labTell.input.safeParse({ agentId: "A", kind: "mutate" }).success, true);
  // The setting: six by default, three to twelve.
  const { faroSettings: settings } = await load("/shared/contracts.ts");
  assert.equal(settings.schema.parse({}).labMutants, 6);
  assert.deepEqual([3, 12].map((n) => settings.schema.parse({ labMutants: n }).labMutants), [3, 12]);
  for (const bad of [2, 13, 4.5, "6"]) assert.equal(settings.schema.safeParse({ labMutants: bad }).success, false, String(bad));
}

console.log("lab: ok");

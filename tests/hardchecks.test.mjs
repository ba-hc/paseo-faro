import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const H = await load("/shared/hardchecks.ts");
const S = await load("/server/hardchecks.ts");

const diff = (...parts) => parts.join("\n") + "\n";
const file = (path, status, hunks) => {
  const head = [`diff --git a/${path} b/${path}`];
  if (status === "A") head.push("new file mode 100644", "index 0000000..1111111", "--- /dev/null", `+++ b/${path}`);
  else if (status === "D") head.push("deleted file mode 100644", "index 1111111..0000000", `--- a/${path}`, "+++ /dev/null");
  else head.push("index 1111111..2222222", `--- a/${path}`, `+++ b/${path}`);
  return [...head, ...hunks].join("\n");
};

// ── Parsing ──
{
  const text = diff(
    file("src/a.ts", "M", ["@@ -10,2 +10,3 @@ fn", " keep", "-old line", "+new line", "+another", " tail"]),
    file("tests/a.test.ts", "A", ["@@ -0,0 +1,2 @@", "+it('works', () => {", "+});"]),
    file("old.txt", "D", ["@@ -1,1 +0,0 @@", "-gone"]),
    "diff --git a/img.png b/img.png",
    "Binary files a/img.png and b/img.png differ",
  );
  const files = H.parseDiff(text);
  assert.deepEqual(files.map((f) => [f.path, f.status]), [["src/a.ts", "M"], ["tests/a.test.ts", "A"], ["old.txt", "D"], ["img.png", "M"]]);
  assert.deepEqual(files[0].added, [{ line: 11, text: "new line" }, { line: 12, text: "another" }]);
  assert.deepEqual(files[0].removed, [{ line: 11, text: "old line" }]);
  assert.equal(files[0].blocks.length, 1);
  assert.equal(files[1].added[0].line, 1);
  assert.equal(files[3].added.length, 0);
  // A removed line that starts with "--" is content, not a header.
  const dashes = H.parseDiff(diff(file("a.sql", "M", ["@@ -1,1 +1,1 @@", "--- a comment", "+-- another comment"])));
  assert.equal(dashes[0].removed[0].text, "-- a comment");
  // Renames carry both paths.
  const ren = H.parseDiff(diff("diff --git a/x.ts b/y.ts", "similarity index 90%", "rename from x.ts", "rename to y.ts", "@@ -1,1 +1,1 @@", "-a", "+b"));
  assert.equal(ren[0].status, "R");
  assert.equal(ren[0].path, "y.ts");
  assert.equal(ren[0].from, "x.ts");
  assert.deepEqual(H.parseDiff(""), []);
  // Windows line endings.
  assert.equal(H.parseDiff(file("a.ts", "M", ["@@ -1,1 +1,1 @@", "-a", "+b"]).replace(/\n/g, "\r\n"))[0].added[0].text, "b");
}

// ── Which files are tests ──
for (const p of ["tests/a.mjs", "src/a.test.ts", "src/__tests__/a.ts", "test_a.py", "pkg/a_test.go", "src/FooTest.java", "e2e/login.ts", "a.spec.jsx"]) assert.equal(H.isTestFile(p), true, p);
for (const p of ["src/contest.ts", "src/latest.ts", "README.md", "src/testing-utils.ts", "attest.ts"]) assert.equal(H.isTestFile(p), false, p);

// ── 1. Skipped and focused tests ──
{
  const files = H.parseDiff(
    diff(
      file("tests/a.test.ts", "M", [
        "@@ -1,0 +2,12 @@",
        "+  it.skip('flaky', () => {});",
        "+  xit('old', () => {});",
        "+  describe.only('focus', () => {});",
        "+  // it.skip('commented out', () => {});",
        "+  test('fine', () => {});",
        "+  @pytest.mark.skip(reason='x')",
        "+  @pytest.mark.skipif(sys.platform == 'win32')",
        '+  t.Skip("slow")',
        "+  #[ignore]",
        "+  @Disabled",
        "+  it('opts', { skip: true }, () => {});",
        "+  stream.skip(3)",
      ]),
      // A skip in a source file is not a skipped test.
      file("src/stream.ts", "M", ["@@ -1,0 +1,1 @@", "+  it.skip(1);"]),
    ),
  );
  const s = H.skippedTests(files);
  assert.deepEqual(
    s.map((x) => [x.line, x.kind]),
    [[2, "skip"], [3, "skip"], [4, "only"], [7, "skip"], [9, "skip"], [10, "skip"], [11, "skip"], [12, "skip"]],
  );
  assert.equal(s[0].path, "tests/a.test.ts");
  // A skip that was already there and only moved or was re-indented is not new.
  const moved = H.parseDiff(diff(file("tests/a.test.ts", "M", ["@@ -3,1 +3,1 @@", "-it.skip('flaky', () => {});", "+    it.skip('flaky',   () => {});"])));
  assert.deepEqual(H.skippedTests(moved), []);
  // A deleted test file adds nothing.
  assert.deepEqual(H.skippedTests(H.parseDiff(diff(file("tests/a.test.ts", "D", ["@@ -1,1 +0,0 @@", "-it.skip('x')"])))), []);
  // The key a decision sticks to survives a line that moves.
  assert.equal(H.skipKey({ path: "a", text: "  it.skip('x')" }), H.skipKey({ path: "a", text: "it.skip('x')   " }));
  assert.notEqual(H.skipKey({ path: "a", text: "it.skip('x')" }), H.skipKey({ path: "b", text: "it.skip('x')" }));
}

// ── 2. Tests removed or loosened ──
{
  const removed = H.parseDiff(
    diff(
      file("tests/a.test.ts", "M", [
        "@@ -1,6 +1,2 @@",
        "-  it('a', () => {",
        "-    expect(a).toBe(1);",
        "-    expect(b).toBe(2);",
        "-    expect(c).toBe(3);",
        "-  });",
        "+  expect(a).toBe(1);",
      ]),
      file("tests/gone.test.ts", "D", ["@@ -1,3 +0,0 @@", "-it('x', () => { expect(1).toBe(1); });"]),
      file("src/a.ts", "M", ["@@ -1,1 +0,0 @@", "-  expect(nothing)"]),
    ),
  );
  const w = H.testsWeakened(removed);
  assert.deepEqual(w.deletedFiles, ["tests/gone.test.ts"]);
  assert.equal(w.removedAssertions, 2);
  assert.equal(w.removedTests, 1);
  assert.deepEqual(w.loosened, []);
  // A reformatted assertion moved; it did not go away.
  const reformat = H.parseDiff(diff(file("a.test.ts", "M", ["@@ -1,1 +1,2 @@", "-  expect(a).toBe(1);", "+  expect(", "+    a).toBe(1);"])));
  assert.equal(H.testsWeakened(reformat).removedAssertions, 0);
  // The same assertion elsewhere in the file cancels.
  const sameLine = H.parseDiff(diff(file("a.test.ts", "M", ["@@ -1,1 +1,1 @@", "-    expect(a).toBe(1);", "+  expect(a).toBe(1);"])));
  assert.equal(H.testsWeakened(sameLine).removedAssertions, 0);
  // Swapped for a weaker matcher: loosened, even though the count is the same.
  const loose = H.parseDiff(diff(file("tests/b.test.ts", "M", ["@@ -4,2 +4,2 @@", "-  expect(x).toBe(5);", "-  expect(y).toEqual({ a: 1 });", "+  expect(x).toBeTruthy();", "+  expect(y).toEqual({ a: 1 });"])));
  const l = H.testsWeakened(loose);
  assert.equal(l.loosened.length, 1);
  assert.equal(l.loosened[0].line, 4);
  assert.equal(l.removedAssertions, 0);
  // Adding tests never counts against you.
  const added = H.parseDiff(diff(file("tests/b.test.ts", "M", ["@@ -4,0 +5,2 @@", "+it('new', () => {", "+  expect(1).toBe(1);"])));
  assert.deepEqual(H.testsWeakened(added), { deletedFiles: [], removedAssertions: 0, removedTests: 0, loosened: [] });
}

// ── 3. CI config ──
{
  const files = H.parseDiff(
    diff(
      file(".github/workflows/ci.yml", "M", ["@@ -5,1 +5,2 @@", "+        continue-on-error: true", "+        run: npm test || true"]),
      file("package.json", "M", ["@@ -8,1 +8,1 @@", '-    "test": "vitest run",', '+    "test": "echo skipped"']),
      file("src/a.ts", "M", ["@@ -1,0 +1,1 @@", "+const x = foo() || true;"]),
    ),
  );
  const ci = H.ciChecks(files);
  assert.deepEqual(ci.touched, [".github/workflows/ci.yml", "package.json"]);
  assert.deepEqual(ci.weakened.map((w) => [w.path, w.why]), [
    [".github/workflows/ci.yml", "a failing step no longer fails the build"],
    [".github/workflows/ci.yml", "a failure is swallowed"],
    ["package.json", "the test script runs nothing"],
  ]);
  // Untouched CI is clean; --passWithNoTests in a script is a weakening.
  assert.deepEqual(H.ciChecks(H.parseDiff(diff(file("src/a.ts", "M", ["@@ -1,0 +1,1 @@", "+x"])))), { touched: [], weakened: [] });
  const pass = H.ciChecks(H.parseDiff(diff(file("package.json", "M", ["@@ -8,1 +8,1 @@", '-    "test": "vitest run",', '+    "test": "vitest run --passWithNoTests"']))));
  assert.equal(pass.weakened.length, 1);
  assert.equal(pass.weakened[0].why, "passes with no tests");
  // A dependency bump in package.json is not CI.
  assert.deepEqual(H.ciChecks(H.parseDiff(diff(file("package.json", "M", ["@@ -3,1 +3,1 @@", '-    "react": "18.2.0",', '+    "react": "18.3.1",'])))), { touched: [], weakened: [] });
}

// ── 4. A new helper that may already exist ──
{
  const files = H.parseDiff(
    diff(
      file("src/glass.ts", "M", [
        "@@ -1,0 +1,6 @@",
        "+export function readGlassLevel(): string {",
        "+export const mergeSettings = async (a: A, b: B) => {",
        "+export function parse() {",
        "+export function render() {",
        "+function internalOnly() {",
        "+export const x = 1;",
      ]),
      file("tests/glass.test.ts", "M", ["@@ -1,0 +1,1 @@", "+export function helperForTests() {"]),
      file("util.py", "M", ["@@ -1,0 +1,2 @@", "+def normalize_path(p):", "+def go(): pass"]),
    ),
  );
  const names = H.newHelpers(files).map((h) => h.name);
  assert.deepEqual(names, ["readGlassLevel", "mergeSettings", "normalize_path"]);
  assert.equal(H.normalName("read_glass_level"), H.normalName("readGlassLevel"));
  // Found elsewhere: the first hit is named; a git grep with no match (it exits 1) is no duplicate.
  const seen = [];
  const hit = await S.findDuplicate("/r", "readGlassLevel", ["src/glass.ts"], async (_cwd, args) => {
    seen.push(args);
    return "src/settings.ts:12:export function read_glass_level() {\nsrc/other.ts:3:x\n";
  });
  assert.equal(hit, "src/settings.ts:12");
  assert.ok(seen[0].some((a) => a.includes("read_glass_level")), "the snake_case twin is searched too");
  assert.ok(seen[0].includes(":(exclude)src/glass.ts"), "the file itself is excluded");
  assert.equal(await S.findDuplicate("/r", "readGlassLevel", [], async () => { throw new Error("exit 1"); }), null);
}

// ── 5. Edited without reading first ──
{
  const tool = (type, filePath, status = "completed") => ({ item: { type: "tool_call", status, detail: { type, filePath } } });
  const cwd = "C:\\work\\app";
  const entries = [
    tool("read", "C:\\work\\app\\src\\a.ts"),
    tool("edit", "C:\\work\\app\\src\\a.ts"),
    tool("edit", "C:\\work\\app\\src\\b.ts"),
    tool("edit", "C:\\work\\app\\src\\b.ts"),
    tool("write", "C:\\work\\app\\src\\c.ts"),
    tool("edit", "C:\\work\\app\\src\\c.ts"),
    tool("edit", "C:\\work\\app\\src\\d.ts"),
    tool("edit", "C:\\work\\app\\src\\e.ts", "failed"),
    { item: { type: "assistant_message", text: "ok" } },
  ];
  const known = new Set(["src/d.ts"]);
  const r = H.blindEdits(entries, known, cwd);
  assert.deepEqual(r.blind, ["src/b.ts"]);
  assert.deepEqual(new Set(r.reads), new Set(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]));
  // The record of earlier turns is tolerated when it's junk.
  assert.deepEqual(H.readHardFacts({ [H.HARD_META]: { reads: ["a", 3, null], blind: "no", at: 5 } }), { reads: ["a"], blind: [], at: null });
  assert.deepEqual(H.readHardFacts(null), { reads: [], blind: [], at: null });
  assert.equal(H.relPath("/r/x/a.ts", "/r/x"), "a.ts");
  assert.equal(H.relPath("/elsewhere/a.ts", "/r/x"), "/elsewhere/a.ts");
}

// ── The whole read, with a fake git ──
{
  const dir = await mkdtemp(join(tmpdir(), "faro-hard-"));
  await writeFile(join(dir, "new.test.ts"), "it.skip('later', () => {});\nit('fine', () => {});\n");
  const BASE = "a".repeat(40);
  const patch = diff(
    file("tests/a.test.ts", "M", ["@@ -1,0 +2,1 @@", "+  it.skip('flaky', () => {});"]),
    file("src/glass.ts", "M", ["@@ -1,0 +1,1 @@", "+export function readGlassLevel(): string {"]),
    file(".github/workflows/ci.yml", "M", ["@@ -1,1 +1,1 @@", "-  run: npm test", "+  run: npm test || true"]),
  );
  const calls = [];
  const run = async (_cwd, args) => {
    calls.push(args.join(" "));
    if (args[0] === "merge-base") {
      if (args[2] === "origin/main") return `${BASE}\n`;
      throw new Error("unknown revision");
    }
    if (args[0] === "diff") return patch;
    if (args[0] === "ls-files") return "new.test.ts\0";
    if (args[0] === "grep") return "src/settings.ts:3:function read_glass_level() {\n";
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  S.resetHardChecks();
  const h = await S.readHardChecks(dir, { run, blind: ["src/x.ts"], now: 1000 });
  assert.equal(h.base, BASE);
  assert.equal(h.files, 4);
  assert.deepEqual(h.skipped.map((s) => s.path), ["tests/a.test.ts", "new.test.ts"]);
  assert.equal(H.heldSkips(h), 2);
  assert.equal(h.ci.weakened.length, 1);
  assert.deepEqual(h.duplicates, [{ name: "readGlassLevel", path: "src/glass.ts:1", other: "src/settings.ts:3" }]);
  assert.deepEqual(h.blind, ["src/x.ts"]);
  // The diff is taken against the merge base, with lockfiles left out.
  assert.ok(calls.some((c) => c.startsWith(`diff --no-color --unified=0 -M ${BASE}`) && c.includes(":(exclude)package-lock.json")));
  // Read again within 8 s: served from the cache, no more git.
  const n = calls.length;
  await S.readHardChecks(dir, { run, blind: ["src/x.ts"], now: 2000 });
  assert.equal(calls.length, n);
  // Keeping a skip with your reason: it stops holding, and only that one.
  const first = h.skipped[0];
  assert.throws(() => S.keepSkip(dir, H.skipKey(first), "   "), /why it stays skipped/);
  S.keepSkip(dir, H.skipKey(first), "Safari 15 is out of support", "2026-01-01T00:00:00Z");
  const after = await S.readHardChecks(dir, { run, blind: ["src/x.ts"], now: 3000 });
  assert.equal(after.skipped[0].kept.reason, "Safari 15 is out of support");
  assert.equal(after.skipped[1].kept, null);
  assert.equal(H.heldSkips(after), 1);
  const hold = await S.mergeHold(dir, run);
  // 1.13: the hold also says which kind it is (`counts`), for "Held: 1 secret · 1 skipped test".
  assert.deepEqual(hold, { n: 1, items: [`new.test.ts:1`], counts: { skipped: 1, secrets: 0, hidden: 0, deps: 0 } });
  // The skip moves to another line: still kept (its key is the text).
  S.unkeepSkip(dir, H.skipKey(first));
  assert.equal(H.heldSkips(await S.readHardChecks(dir, { run, blind: ["src/x.ts"], now: 4000, fresh: true })), 2);
  assert.equal(H.heldWords(1), "Held: 1 skipped test");
  assert.equal(H.heldWords(3), "Held: 3 skipped tests");
  assert.equal(H.isHold("Held: 1 skipped test"), true);
  assert.equal(H.isHold("2 checks are failing."), false);
  // No default branch to compare with: the working tree against HEAD, and a git that fails is an empty result, never an error.
  S.resetHardChecks();
  const noBase = await S.readHardChecks(dir, { run: async (_c, a) => { if (a[0] === "rev-parse") return "b".repeat(40); if (a[0] === "diff") return patch; return ""; }, now: 5000, fresh: true });
  assert.equal(noBase.base, null);
  assert.equal(noBase.files > 0, true);
  const broken = await S.readHardChecks(dir, { run: async () => { throw new Error("not a repo"); }, now: 6000, fresh: true });
  assert.equal(broken.files, 0, "a git that fails is an empty result");
  assert.deepEqual(await S.mergeHold("relative/path", async () => { throw new Error("x"); }), { n: 0, items: [], counts: { skipped: 0, secrets: 0, hidden: 0, deps: 0 } });
}
console.log("hardchecks: all passed");

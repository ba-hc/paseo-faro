import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { vacuousRun } = await load("/shared/vacuous.ts");
const { hasTestFiles, invalidateCheck, judgeVacuous, observeChecks, runCheck } = await load("/server/check.ts");
const { forgetTrust, trustRepo } = await load("/server/trust.ts");

// 2.0: a check that exits 0 but ran no tests is not green, when the repo has tests. Part one reads
// what each runner prints (pure); part two is the decision (`judgeVacuous`), part three real runs.

const lines = (...l) => l.join("\n") + "\n";

// ── 1. Each runner's "nothing ran" is flagged, a normal run of the same runner is not ───────────────
{
  const flagged = (name, output, why) => assert.equal(vacuousRun(output), why, `${name} should be flagged`);
  const clean = (name, output) => assert.equal(vacuousRun(output), null, `${name} should not be flagged`);

  // node:test: spec reporter and TAP.
  const node = (n) => lines(`ℹ tests ${n}`, "ℹ suites 0", `ℹ pass ${n}`, "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 31.2");
  flagged("node:test", node(0), "node:test counted 0 tests");
  clean("node:test", "✔ adds (0.4ms)\n" + node(5));
  flagged("node:test TAP", lines("TAP version 13", "1..0", "# tests 0", "# suites 0", "# pass 0", "# fail 0"), "node:test counted 0 tests");
  clean("node:test TAP", lines("ok 1 - adds", "1..1", "# tests 1", "# pass 1"));
  // Colour codes: the symbol and the word may be painted apart.
  flagged("node:test in colour", `\u001b[34mℹ tests 0\u001b[39m\n\u001b[34mℹ \u001b[39msuites 0\n`, "node:test counted 0 tests");
  flagged("node:test in colour, split", `\u001b[34mℹ \u001b[39mtests \u001b[1m0\u001b[22m\r\n`, "node:test counted 0 tests");
  clean("node:test in colour", `\u001b[34mℹ tests 12\u001b[39m\n`);
  // A number that merely starts with a zero is not zero.
  clean("node:test 10", "ℹ tests 10\n");
  clean("node:test 100", "ℹ tests 100\n");

  // Jest and Vitest.
  flagged("jest", lines("No tests found, exiting with code 0", "In /repo", "  12 files checked."), "Jest found no tests");
  clean("jest", lines("PASS src/a.test.js", "Test Suites: 1 passed, 1 total", "Tests:       5 passed, 5 total"));
  flagged("vitest", lines(" RUN  v2.0.0 /repo", "", "No test files found, exiting with code 0"), "Vitest found no test files");
  clean("vitest", lines(" Test Files  1 passed (1)", "      Tests  5 passed (5)"));
  clean("vitest, one skipped", lines(" Test Files  1 passed (1)", "      Tests  4 passed | 1 skipped (5)"));
  flagged("jest zero summary", lines("Test Suites: 0 total", "Tests:       0 total", "No tests found, exiting with code 0"), "Jest found no tests");

  // pytest.
  flagged("pytest", lines("collected 0 items", "", "============================= no tests ran in 0.01s ============================="), "pytest collected no tests");
  flagged("pytest -q", "no tests ran in 0.02s\n", "pytest collected no tests");
  clean("pytest", lines("collected 5 items", "", "tests/test_a.py .....                     [100%]", "", "============================== 5 passed in 0.12s =============================="));
  clean("pytest -q", "5 passed in 0.12s\n");
  clean("pytest one item", lines("collected 1 item", "1 passed in 0.01s"));

  // cargo prints `running 0 tests` for every target without tests: only the sum counts.
  const target = (name, n) => lines(`     Running ${name}`, "", `running ${n} test${n === 1 ? "" : "s"}`, "", `test result: ok. ${n} passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s`, "");
  flagged("cargo", target("unittests src/lib.rs", 0) + target("tests/api.rs", 0) + lines("   Doc-tests demo", "", "running 0 tests", ""), "cargo ran 0 tests");
  clean("cargo", target("unittests src/lib.rs", 0) + target("tests/api.rs", 2) + lines("   Doc-tests demo", "", "running 0 tests", ""));
  clean("cargo one test", target("unittests src/lib.rs", 1));

  // mocha.
  flagged("mocha", "\n\n  0 passing (2ms)\n\n", "mocha reported 0 passing");
  clean("mocha", "\n  3 passing (12ms)\n");
  clean("mocha failing", "\n  0 passing (12ms)\n  1 failing\n");
  clean("mocha pending", "\n  0 passing (1ms)\n  2 pending\n");
  clean("mocha mixed", "\n  1 passing (12ms)\n  1 failing\n");

  // go test: every package `[no test files]`, and no `ok`, no `--- PASS`.
  flagged("go", lines("?   \texample.com/demo\t[no test files]", "?   \texample.com/demo/cmd\t[no test files]"), "go test found no test files");
  clean("go", lines("?   \texample.com/demo/cmd\t[no test files]", "ok  \texample.com/demo\t0.003s"));
  clean("go -v", lines("=== RUN   TestAdd", "--- PASS: TestAdd (0.00s)", "PASS"));
  flagged("go -run", lines("testing: warning: no tests to run", "PASS", "ok  \texample.com/demo\t0.002s [no tests to run]"), "go test found no test files");
  clean("go -run, another package ran", lines("ok  \texample.com/a\t0.002s [no tests to run]", "ok  \texample.com/b\t0.4s"));

  console.log("ok: every runner's zero is flagged and its normal output is not");
}

// ── 2. Summed over the whole output, and never a guess ──────────────────────────────────────────────
{
  const node = (n) => lines(`ℹ tests ${n}`, "ℹ suites 0", `ℹ pass ${n}`, "ℹ fail 0");
  // A monorepo: one package ran nothing, another ran five.
  assert.equal(vacuousRun(node(0) + node(5)), null);
  assert.equal(vacuousRun(node(5) + node(0)), null);
  assert.equal(vacuousRun(node(0) + node(0)), "node:test counted 0 tests");
  // Different runners in one check: any test that ran anywhere is a run.
  assert.equal(vacuousRun(node(0) + "5 passed in 0.1s\n"), null, "node saw none, pytest ran five");
  assert.equal(vacuousRun(node(0) + lines("running 3 tests")), null, "node saw none, cargo ran three");
  assert.equal(vacuousRun(lines("No tests found, exiting with code 0") + node(4)), null, "jest saw none, node ran four");
  // Things that are not test runners say nothing: lint, tsc, a build, an empty or odd output.
  for (const output of ["", "(no output)", "Done in 2.31s", "tsc: 0 errors\n", "Checked 120 files. No issues.\n", "eslint: 0 problems\n", "Compiled successfully\n", "tests passed\n", "all 0 tests are fine\n"]) {
    assert.equal(vacuousRun(output), null, JSON.stringify(output));
  }
  // The word in a log line is not a summary: `tests` must be the summary's own line.
  assert.equal(vacuousRun("deleting stale tests 0 of 3\n"), null);
  assert.equal(vacuousRun("note: ℹ tests 0 in the middle of a line\n"), null);
  console.log("ok: summaries add up across packages and runners, and a check that isn't a test runner is never vacuous");
}

// ── 2b. pytest's deselection, and a runner this file does not know ───────────────────────────────────
{
  // `-k` that matched nothing: N collected, N deselected, 0 selected, exit 0.
  const none = lines("============================= test session starts =============================", "collected 5 items / 5 deselected / 0 selected", "", "============================ 5 deselected in 0.02s =============================");
  assert.equal(vacuousRun(none), "pytest deselected every test");
  assert.equal(vacuousRun(lines("collected 5 items / 5 deselected / 0 selected")), "pytest deselected every test");
  assert.equal(vacuousRun(lines("collected 5 items / 5 deselected")), "pytest deselected every test", "no `selected` part: collected minus deselected");
  // Some left: the run did something.
  assert.equal(vacuousRun(lines("collected 5 items / 2 deselected / 3 selected", "", "3 passed, 2 deselected in 0.05s")), null);
  assert.equal(vacuousRun(lines("collected 5 items / 2 deselected / 3 selected")), null, "selected 3 is a run even before the summary");
  assert.equal(vacuousRun(lines("collected 5 items / 4 deselected")), null);
  assert.equal(vacuousRun(lines("collected 1 item", "1 passed in 0.01s")), null);
  // Deselected and then something ran anyway (a second pytest in the same check): a run.
  assert.equal(vacuousRun(none + "3 passed in 0.1s\n"), null);
  assert.equal(vacuousRun("collected 0 items\n"), "pytest collected no tests", "as before");

  // bun and unittest say how many ran in their own words; a stray `ℹ tests 0` from another runner in the same check does not make that vacuous.
  const nodeZero = lines("ℹ tests 0", "ℹ suites 0", "ℹ pass 0", "ℹ fail 0");
  assert.equal(vacuousRun(nodeZero + lines("bun test v1.2", " 40 pass", " 0 fail", "Ran 40 tests across 5 files. [1.20s]")), null);
  assert.equal(vacuousRun(nodeZero + lines(" 40 pass")), null);
  assert.equal(vacuousRun(nodeZero + lines(" 1 fail")), null);
  assert.equal(vacuousRun(nodeZero + lines("Ran 5 tests in 0.002s", "", "OK")), null);
  assert.equal(vacuousRun(nodeZero + lines("Ran 1 test in 0.001s")), null);
  // ...but none of those is a count when it says zero, and node's own `ℹ pass 0` is not a number first.
  assert.equal(vacuousRun(nodeZero), "node:test counted 0 tests");
  assert.equal(vacuousRun(nodeZero + lines(" 0 pass", " 0 fail", "Ran 0 tests across 0 files.")), "node:test counted 0 tests");
  assert.equal(vacuousRun(nodeZero + "the 40 pass band\n"), "node:test counted 0 tests", "a number in the middle of a sentence is not a summary line");
  console.log("ok: pytest that deselected everything is vacuous, and a positive count from a runner Faro doesn't read is a run");
}

// ── 2c. commandBroke: a failing run that never ran the code under test ───────────────────────────────
{
  const { commandBroke } = await load("/shared/vacuous.ts");
  const NODE = "node --test tests/a.test.mjs";
  // The command itself is broken: a program or script that isn't there, nothing ran, or a file it names that is missing or doesn't parse.
  for (const [output, command] of [
    ["sh: 1: vitest: command not found\n", "vitest run"],
    ["sh: 1: vitest: not found\n", "vitest run"],
    ["'vitest' is not recognized as an internal or external command,\n", "vitest run"],
    ['npm error Missing script: "lint"\n', "npm run lint"],
    ["npm error could not determine executable to run\n", "npx nope"],
    ['exec: "go": executable file not found in $PATH\n', "go test ./..."],
    [" No test files found, exiting with code 1\n", NODE],
    ["No tests found, exiting with code 1\n", NODE],
    ["no tests ran in 0.01s\n", NODE],
    ["collected 5 items / 5 deselected / 0 selected\n", NODE],
    ["ℹ tests 0\nℹ pass 0\n", NODE],
    // A test file that isn't there, as each runner says it: relative, absolute on either OS, quoted, a pytest node id, a folder.
    ["Could not find 'tests/a.test.mjs'\n", NODE],
    ["Could not find 'C:\\proj\\tests\\a.test.mjs'\n", NODE],
    ["Could not find '/x/tests/a.test.mjs'\n", "node --test ./tests/a.test.mjs"],
    ["Could not find '/x/tests/a.test.mjs'\n", 'node --test "tests/a.test.mjs"'],
    ["Error: Cannot find module '/x/tests/typo.js'\nRequire stack:\n- node:internal/modules/run_main\n  code: 'MODULE_NOT_FOUND'\n", "node tests/typo.js"],
    ["ENOENT: no such file or directory, open '/x/tests/a.test.mjs'\n", NODE],
    ["ERROR: file or directory not found: tests/a.py\n", "pytest tests/a.py"],
    ["ERROR: not found: /x/tests/a.py::test_x (no match in any of [<Module a.py>])\n", "pytest tests/a.py::test_x"],
    ["python: can't open file '/x/tests/a.py': [Errno 2] No such file or directory\n", "python tests/a.py"],
    ["ERROR: file or directory not found: tests\n", "pytest tests/"],
    // A file that doesn't parse, when the command names it: node prints its path just above the SyntaxError.
    ["file:///x/tests/a.test.mjs:2\ntest('x', () => { let = ; });\n                  ^^^\n\nSyntaxError: Unexpected strict mode reserved word\n    at compileSourceTextModule\n", NODE],
    ["C:\\proj\\tests\\a.test.mjs:1\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n", NODE],
    ["\u001b[90mx.mjs:2\u001b[39m\n  let = ;\n  ^^^\n\n\u001b[31mSyntaxError: Unexpected strict mode reserved word\u001b[39m\n", "node x.mjs"],
  ]) assert.equal(commandBroke(output, command), true, `${command} <- ${JSON.stringify(output)}`);

  // The code under test is what failed, whatever the words: a test that ran and failed, or one that hit a missing file, a lost
  // module or a SyntaxError in src/ (a bug a repro is meant to show). Stack frames and require stacks name the test file too.
  const cfg = "✖ reads a missing config as defaults (0.5ms)\nℹ tests 1\nℹ fail 1\n\n✖ failing tests:\n\ntest at test\\cfg.test.js:3:1\n  Error: ENOENT: no such file or directory, open 'C:\\proj\\nope.json'\n      at Object.readFileSync (node:fs:624:20)\n      at exports.read (C:\\proj\\src\\cfg.js:2:37)\n      at TestContext.<anonymous> (C:\\proj\\test\\cfg.test.js:3:52) {\n    code: 'ENOENT',\n    path: 'C:\\\\proj\\\\nope.json'\n  }\n";
  const lost = "✖ imports (1ms)\nℹ tests 1\nℹ fail 1\n\n  Error: Cannot find module './util-renamed'\n  Require stack:\n  - C:\\proj\\src\\imp.js\n  - C:\\proj\\test\\imp.test.js\n      at Module._resolveFilename (node:internal/modules/cjs/loader:1603:15) {\n    code: 'MODULE_NOT_FOUND',\n  }\n";
  const lostTop = "node:internal/modules/cjs/loader:1607\n  throw err;\n\nError: Cannot find module './util-renamed'\nRequire stack:\n- C:\\proj\\src\\imp.js\n- C:\\proj\\test\\top-imp.test.js\n  code: 'MODULE_NOT_FOUND'\n}\n\nNode.js v26.13.1\n✖ test\\top-imp.test.js (42ms)\nℹ tests 1\nℹ fail 1\n";
  const srcSyntax = "C:\\proj\\src\\broken.js:1\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n    at wrapSafe (node:internal/modules/cjs/loader:1900:18)\n    at Object.<anonymous> (C:\\proj\\test\\top-broken.test.js:2:11)\n\nNode.js v26.13.1\n✖ test\\top-broken.test.js (43ms)\nℹ tests 1\nℹ fail 1\n";
  const pyMissing = "collected 1 item\n\ntests/test_cfg.py F  [100%]\n\n=== FAILURES ===\n__ test_reads_missing_config __\n\n    def test_reads_missing_config():\n>       load(\"nope.json\")\n\ntests/test_cfg.py:4:\nE       FileNotFoundError: [Errno 2] No such file or directory: 'nope.json'\n=== short test summary info ===\nFAILED tests/test_cfg.py::test_reads_missing_config - FileNotFoundError: [Err...\n=== 1 failed in 0.03s ===\n";
  const jestSyntax = "FAIL test/foo.test.js\n  ● Test suite failed to run\n\n    Jest encountered an unexpected token\n\n    Details:\n\n    /x/src/foo.js:1\n    const x = ;\n    SyntaxError: Unexpected token ';'\n\nTest Suites: 1 failed, 1 total\nTests:       0 total\n";
  for (const [output, command] of [
    ["", NODE],
    ["boom\n", NODE],
    ["AssertionError [ERR_ASSERTION]: 1 == 2\n", NODE],
    ["AssertionError: ENOENT expected\nCannot find module 'x'\n", NODE],
    ["expect(received).toBe(expected)\nTests: 1 failed, 1 total\n", "npx jest"],
    ["E   assert 1 == 2\n1 failed in 0.1s\n", "pytest tests/a.py"],
    ["--- FAIL: TestA (0.00s)\n", "go test ./..."],
    ["test result: FAILED. 0 passed; 1 failed\n", "cargo test"],
    ["src/a.ts(3,1): error TS2307: Cannot find module './b' or its corresponding type declarations.\n", "npx tsc --noEmit"],
    ["✖ f (1ms)\n  SyntaxError: Unexpected token } in JSON\nℹ tests 2\nℹ fail 1\n", NODE],
    ["ℹ tests 2\nℹ pass 1\nℹ fail 1\n", NODE],
    ["FAIL src/a.test.js\n  ● adds\n    expect(received).toBe(expected)\n    Expected: 2\n", "npx jest src/a.test.js"],
    // ENOENT thrown by the code under test, a module it lost, a SyntaxError in src/.
    [cfg, "node --test test/cfg.test.js"],
    [lost, "node --test test/imp.test.js"],
    [lostTop, "node --test test/top-imp.test.js"],
    [srcSyntax, "node --test test/top-broken.test.js"],
    [pyMissing, "pytest tests/test_cfg.py"],
    [jestSyntax, "npx jest test/foo.test.js"],
    ["FAIL test/foo.test.js\n  ● Test suite failed to run\n\n    SyntaxError: Unexpected token ';' in src/foo.js\n\nTest Suites: 1 failed, 1 total\nTests:       0 total\n", "npx jest test/foo.test.js"],
    ["FAIL tests/a.test.js\n  ● Test suite failed to run\n    Cannot find module '../src/a' from 'tests/a.test.js'\n\nTest Suites: 1 failed, 1 total\n", "npx jest tests/a.test.js"],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/src/nope.mjs' imported from /x/tests/a.test.mjs\n✖ tests/a.test.mjs (4ms)\nℹ tests 1\nℹ fail 1\n", NODE],
    ["Error: spawn ENOENT\n", NODE],
    ["ENOENT: no such file or directory, open 'a.json'\n", NODE],
    ["ModuleNotFoundError: No module named 'app'\n", "pytest tests/a.py"],
    ["ImportError while importing test module '/x/tests/a.py'\n", "pytest tests/a.py"],
    ["● Test suite failed to run\n", "npx jest"],
    // A SyntaxError in some other file, or one that says where it is nowhere: not the command's file.
    ["x.mjs:2\n  let = ;\n  ^^^\n\nSyntaxError: Unexpected strict mode reserved word\n", NODE],
    ["\u001b[31mSyntaxError: Unexpected token\u001b[39m\n", NODE],
    // A command that names no file can't be told from the code's own failure.
    ["Could not find 'tests/a.test.mjs'\n", "npm test"],
  ]) assert.equal(commandBroke(output, command), false, `${command} <- ${JSON.stringify(output)}`);
  console.log("ok: a run that never reached the code under test is told from a test that failed, and from a file the command doesn't name");
}

// ── 3. judgeVacuous: the decision, with a stand-in for "does the repo have tests?" ───────────────────
{
  const green = { command: "npm test", ok: true, code: 0, output: "(3 passing lines)\nℹ fail 0\n(4 passing lines)", ms: 5, timedOut: false };
  const zero = "ℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0\n";
  const answer = (value) => {
    const f = async () => {
      f.calls += 1;
      if (value instanceof Error) throw value;
      return value;
    };
    f.calls = 0;
    return f;
  };

  const yes = answer(true);
  const bad = await judgeVacuous(green, zero, yes);
  assert.equal(bad.ok, false);
  assert.equal(bad.vacuous, "node:test counted 0 tests");
  assert.equal(bad.code, 0, "the process did exit 0; Faro is the one saying no");
  assert.equal(bad.command, "npm test");
  assert.equal(bad.output, `Faro: the check passed but ran no tests (node:test counted 0 tests), though this repo has test files, so it doesn't count as green.\n${green.output}`);
  assert.equal(yes.calls, 1);
  assert.equal(green.ok, true, "the input run is not changed");

  // A repo with no test files (greenfield), git unable to say, git failing: the run is returned as it was.
  for (const value of [false, null, new Error("git: not a repository")]) {
    const ask = answer(value);
    assert.equal(await judgeVacuous(green, zero, ask), green, String(value));
    assert.equal(ask.calls, 1);
  }
  // A normal green run never asks git; neither does a run that already failed, or whose output was cut.
  const never = answer(true);
  assert.equal(await judgeVacuous(green, "ℹ tests 5\nℹ pass 5\n", never), green);
  assert.equal(await judgeVacuous(green, "tsc: ok\n", never), green);
  const red = { ...green, ok: false, code: 1 };
  assert.equal(await judgeVacuous(red, zero, never), red);
  assert.equal(await judgeVacuous(green, null, never), green, "not all of the output was kept: no verdict");
  assert.equal(never.calls, 0);
  // Already-red stays exactly as it was (no `vacuous` on a run that failed for its own reasons).
  assert.equal("vacuous" in red, false);
  console.log("ok: judgeVacuous fails only a green, empty run in a repo that has tests, and fails open on anything unknown");
}

// ── 4. Real runs: runCheck, real git, a real shell ──────────────────────────────────────────────────
const tmp = mkdtempSync(join(tmpdir(), "faro-vacuous-"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let nRepo = 0;
const trusted = [];
/** A repository whose trusted `.faro/check` is `command`; `files` are tracked with it (or, with `init: false`, not a repository at all). */
async function repo(command, files, { init = true } = {}) {
  const dir = join(tmp, `r${++nRepo}`);
  mkdirSync(join(dir, ".faro"), { recursive: true });
  writeFileSync(join(dir, ".faro", "check"), `${command}\n`);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  if (init) {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "core.autocrlf", "false");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "init");
  }
  await trustRepo(dir);
  trusted.push(dir);
  return dir;
}
const summary = (n) => `console.log(${JSON.stringify(["ℹ tests " + n, "ℹ suites 0", "ℹ pass " + n, "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 1.5"].join("\n"))});\n`;
const aTest = "import { test } from 'node:test';\ntest('adds', () => {});\n";

/** A repository with `files` staged, for the questions git alone answers. */
function plain(files) {
  const dir = join(tmp, `p${++nRepo}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  git(dir, "add", "-A");
  return dir;
}

try {
  // The check says 0 tests and exits 0; the repo has a test file: not green.
  const empty = await repo("node report.mjs", { "report.mjs": summary(0), "tests/add.test.mjs": aTest });
  const r = await runCheck(empty);
  assert.equal(r.command, "node report.mjs");
  assert.equal(r.ok, false, r.output);
  assert.equal(r.code, 0);
  assert.equal(r.vacuous, "node:test counted 0 tests");
  assert.match(r.output, /^Faro: the check passed but ran no tests \(node:test counted 0 tests\), though this repo has test files, so it doesn't count as green\.\n/);
  assert.ok(!("raw" in r), "the raw output is for the verdict only, never part of the answer");

  // Same output, a repository with no tests yet (a swarm scaffolding it): green, as always.
  const greenfield = await repo("node report.mjs", { "report.mjs": summary(0), "src/index.mjs": "export {};\n", "docs/SPEC.md": "# spec\n", "spec/PRODUCT.md": "# product\n" });
  const g = await runCheck(greenfield);
  assert.equal(g.ok, true, g.output);
  assert.equal(g.vacuous, undefined);

  // Not a repository at all: git can't say, so the run stands.
  const loose = await repo("node report.mjs", { "report.mjs": summary(0), "tests/add.test.mjs": aTest }, { init: false });
  assert.equal(await hasTestFiles(loose), null);
  assert.equal((await runCheck(loose)).ok, true);

  // A run that did run tests, a real node:test run included, is green.
  const five = await repo("node report.mjs", { "report.mjs": summary(5), "tests/add.test.mjs": aTest });
  assert.equal((await runCheck(five)).ok, true);
  const real = await repo("node --test tests/", { "tests/add.test.mjs": aTest });
  const rr = await runCheck(real);
  assert.equal(rr.ok, true, rr.output);
  assert.equal(rr.vacuous, undefined);

  // A check that isn't a test runner (a lint, a typecheck) in a repo that has tests: untouched.
  const lint = await repo("node lint.mjs", { "lint.mjs": "console.log('0 problems');\n", "tests/add.test.mjs": aTest });
  assert.equal((await runCheck(lint)).ok, true);

  // A failing check keeps its own output and no `vacuous`.
  const failing = await repo("node boom.mjs", { "boom.mjs": "console.log('1 failed');\nprocess.exit(1);\n", "tests/add.test.mjs": aTest });
  const f = await runCheck(failing);
  assert.equal(f.ok, false);
  assert.equal(f.vacuous, undefined);
  assert.doesNotMatch(f.output, /^Faro:/);

  // Observers see the verdict the callers get.
  const seen = [];
  const stop = observeChecks({ done: (cwd, run) => seen.push(run.ok) });
  await runCheck(empty);
  stop();
  assert.deepEqual(seen, [false]);
  console.log("ok: runCheck fails a green, empty run only where the repo has tests, and leaves everything else alone");

  // ── 5. hasTestFiles: what counts, the cache ───────────────────────────────────────────────────────
  const kinds = { "src/a.test.ts": true, "a.spec.js": true, "pkg/foo_test.go": true, "test_x.py": true, "pkg/test_y.py": true, "tests/x.rs": true, "a/b/tests/x.rs": true, "Tests/Foo.cs": true, "__tests__/a.js": true, "spec/a_spec.rb": true };
  const notTests = { "src/index.ts": false, "README.md": false, "spec/PRODUCT.md": false, "test/fixtures/data.json": false, "docs/api.spec.yaml": false, "latest_report.py": false, "src/contest.ts": false };
  let t = 10 ** 12;
  for (const [file, want] of Object.entries({ ...kinds, ...notTests })) {
    const dir = plain({ [file]: "x\n", "src/other.ts": "x\n" });
    assert.equal(await hasTestFiles(dir, (t += 10 ** 9)), want, file);
  }
  // Staged work counts (a swarm step's worktree); untracked files do not.
  const stage = plain({ "src/x.ts": "x\n" });
  assert.equal(await hasTestFiles(stage, (t += 10 ** 9)), false);
  writeFileSync(join(stage, "x.test.ts"), "x\n");
  assert.equal(await hasTestFiles(stage, (t += 10 ** 9)), false, "untracked: not seen");
  git(stage, "add", "x.test.ts");
  assert.equal(await hasTestFiles(stage, (t += 10 ** 9)), true, "staged: seen");
  // Cached for a minute, then asked again; invalidateCheck drops it.
  git(stage, "rm", "-q", "--cached", "x.test.ts");
  assert.equal(await hasTestFiles(stage, t + 30_000), true, "within the minute: the cached answer");
  assert.equal(await hasTestFiles(stage, t + 61_000), false, "past the minute: read again");
  git(stage, "add", "x.test.ts");
  assert.equal(await hasTestFiles(stage, t + 62_000), false, "cached again");
  invalidateCheck(stage);
  assert.equal(await hasTestFiles(stage, t + 63_000), true, "invalidateCheck forgets it");
  assert.equal(await hasTestFiles("relative/path"), null);
  assert.equal(await hasTestFiles(""), null);
  console.log("ok: hasTestFiles counts test files and not prose or fixtures, reads the index, caches a minute and fails open");
} finally {
  for (const dir of trusted) await forgetTrust(dir).catch(() => undefined);
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // Windows may hold a folder a moment longer; the temp folder is cleaned later.
  }
}

// ── 6. Verify's message to the agent says the tests didn't run, not "exits 0" ──────────────────────
{
  const { failurePrompt } = await load("/server/actions.ts");
  const empty = failurePrompt({ command: "npm test", code: 0, timedOut: false, output: "Faro: the check passed but ran no tests\nℹ tests 0", vacuous: "node:test ran 0 tests" });
  assert.match(empty, /passes but runs no tests \(node:test ran 0 tests\)/);
  assert.doesNotMatch(empty, /exits 0/);
  const red = failurePrompt({ command: "npm test", code: 1, timedOut: false, output: "1 failing" });
  assert.match(red, /`npm test` exits 1\. Fix what your changes broke/);
  const slow = failurePrompt({ command: "npm test", code: null, timedOut: true, output: "" });
  assert.match(slow, /`npm test` timed out\./);
}

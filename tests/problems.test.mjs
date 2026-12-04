import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const S = await load("/shared/problems.ts");
const B = await load("/shared/breaking.ts");
const K = await load("/shared/problems-contracts.ts");
const { parseProjectConfig } = await load("/server/project.ts");
const { configCommands } = await load("/server/check.ts");
const { ES_PROBLEMS } = await load("/client/i18n/problems.ts");

const pb = (path, line, message, more = {}) => ({ path, line, severity: "error", message, ...more });
const keys = (list) => list.map((p) => `${p.path}:${p.line} ${p.message}`);

// ── tsc ──
{
  const out = [
    "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    "  Type 'x' is not assignable to type 'y'.",
    "C:\\work\\app\\src\\b.ts(3,1): warning TS6133: 'x' is declared but never used.",
    "error TS18003: No inputs were found in config file 'tsconfig.json'.",
    "src/(group)/page.tsx(7,9): error TS2304: Cannot find name 'foo'.",
    "Found 3 errors.",
    "",
  ].join("\r\n");
  const got = S.parseTsc(out, { roots: ["C:\\work\\app"] });
  assert.deepEqual(got, [
    { path: "src/a.ts", line: 12, col: 5, code: "TS2322", severity: "error", message: "Type 'string' is not assignable to type 'number'." },
    { path: "src/b.ts", line: 3, col: 1, code: "TS6133", severity: "warning", message: "'x' is declared but never used." },
    { path: "src/(group)/page.tsx", line: 7, col: 9, code: "TS2304", severity: "error", message: "Cannot find name 'foo'." },
  ], "CRLF, a Windows path under a root, a nested line and a file-less error that isn't one");
  // The pretty form with the colours off.
  assert.deepEqual(S.parseTsc("src/a.ts:12:5 - error TS2322: bad.\n", {}), [{ path: "src/a.ts", line: 12, col: 5, code: "TS2322", severity: "error", message: "bad." }]);
  // A subfolder: the path is the repository's, not the folder's.
  assert.equal(S.parseTsc("src\\a.ts(1,1): error TS1: x\n", { prefix: "packages/app" })[0].path, "packages/app/src/a.ts");
  // The output of a cleaned run: a repeated line stands for each of its copies.
  assert.equal(S.parseTsc("src/a.ts(1,1): error TS1: x  (×3)\n").length, 3);
  assert.deepEqual(S.parseTsc(""), []);
}

// ── A byte-order mark, and a line too long to be a diagnostic ──
{
  const bom = String.fromCharCode(0xfeff);
  assert.equal(S.parseTsc(`${bom}a.ts(1,1): error TS1: x`).length, 1);
  assert.equal(S.parseEslint(`${bom}[]`)?.length, 0);
  assert.equal(S.parseTsc(`a.ts(1,1): error TS1: ${"y".repeat(5000)}`).length, 0, "a line that long is no diagnostic");
}

// ── ESLint, pyright ──
{
  const eslint = JSON.stringify([
    { filePath: "/r/copy/src/a.ts", messages: [{ ruleId: "no-unused-vars", severity: 2, message: "'x' is defined but never used.", line: 3, column: 7 }, { ruleId: "semi", severity: 1, message: "Missing semicolon.", line: 9, column: 2 }] },
    { filePath: "C:\\r\\copy\\lib\\b.js", messages: [{ ruleId: null, severity: 2, message: "Parsing error: Unexpected token", line: 1, column: 1 }, { ruleId: null, severity: 1, message: "File ignored because of a matching ignore pattern. Use \"--no-ignore\" to override." }] },
    { filePath: "/r/copy/ok.js", messages: [] },
  ]);
  const got = S.parseEslint(`npm warn something\n${eslint}\n`, { roots: ["/r/copy", "C:\\r\\copy"] });
  assert.deepEqual(got, [
    { path: "src/a.ts", line: 3, col: 7, code: "no-unused-vars", severity: "error", message: "'x' is defined but never used." },
    { path: "src/a.ts", line: 9, col: 2, code: "semi", severity: "warning", message: "Missing semicolon." },
    { path: "lib/b.js", line: 1, col: 1, severity: "error", message: "Parsing error: Unexpected token" },
  ], "a warning before the JSON, both kinds of root, a parse error with no rule, and the ignored-file warning left out");
  assert.deepEqual(S.parseEslint("[]"), [], "valid and empty");
  assert.equal(S.parseEslint("npx: not found"), null, "not ESLint's JSON");
  assert.equal(S.parseEslint('[{"unrelated": true}]'), null);
  assert.equal(S.parseEslint(eslint.slice(0, 40)), null, "cut short");

  const pyright = JSON.stringify({ version: "1", generalDiagnostics: [{ file: "/r/copy/pkg/m.py", severity: "error", message: "Argument missing\n  for parameter \"x\"", range: { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } }, rule: "reportCallIssue" }, { file: "/r/copy/pkg/n.py", severity: "information", message: "hint", range: { start: { line: 0, character: 0 } } }], summary: {} });
  assert.deepEqual(S.parsePyright(pyright, { roots: ["/r/copy"] }), [
    { path: "pkg/m.py", line: 5, col: 3, code: "reportCallIssue", severity: "error", message: "Argument missing for parameter \"x\"" },
    { path: "pkg/n.py", line: 1, col: 1, severity: "info", message: "hint" },
  ], "pyright counts from 0");
  assert.equal(S.parsePyright("nope"), null);
  assert.deepEqual(S.parsePyright('{"generalDiagnostics": []}'), []);
}

// ── ruff, mypy, go vet, cargo, and any file:line:col ──
{
  assert.deepEqual(S.parseRuff("src\\a.py:3:1: F401 [*] `os` imported but unused\r\nC:\\r\\c\\b.py:10:5: E501 Line too long (120 > 88)\r\nFound 2 errors.\r\n[*] 1 fixable with the `--fix` option.\r\n", { roots: ["C:\\r\\c"] }), [
    { path: "src/a.py", line: 3, col: 1, code: "F401", severity: "error", message: "`os` imported but unused" },
    { path: "b.py", line: 10, col: 5, code: "E501", severity: "error", message: "Line too long (120 > 88)" },
  ]);
  assert.deepEqual(S.parseMypy('pkg/a.py:12: error: Incompatible types in assignment (expression has type "str", variable has type "int")  [assignment]\npkg/a.py:12: note: See the docs\npkg\\b.py:4:2: warning: Unused "type: ignore" comment  [unused-ignore]\npkg/c.py:1: error: Cannot find implementation or library stub\nFound 3 errors in 3 files (checked 4 source files)\n'), [
    { path: "pkg/a.py", line: 12, code: "assignment", severity: "error", message: 'Incompatible types in assignment (expression has type "str", variable has type "int")' },
    { path: "pkg/b.py", line: 4, col: 2, code: "unused-ignore", severity: "warning", message: 'Unused "type: ignore" comment' },
    { path: "pkg/c.py", line: 1, severity: "error", message: "Cannot find implementation or library stub" },
  ], "a note isn't a problem; the code is split from the message; with and without a column");
  assert.deepEqual(S.parseGoVet("# example.com/pkg\r\n./main.go:12:2: fmt.Printf format %d has arg x of wrong type string\r\nvet: pkg\\x.go:3:4: undefined: foo\r\n"), [
    { path: "main.go", line: 12, col: 2, severity: "error", message: "fmt.Printf format %d has arg x of wrong type string" },
    { path: "pkg/x.go", line: 3, col: 4, severity: "error", message: "undefined: foo" },
  ], "the package header and the vet: prefix");
  assert.deepEqual(S.parseCargo("src/main.rs:4:9: error[E0308]: mismatched types\r\nsrc\\lib.rs:1:1: warning: unused variable: `x`\r\nerror: could not compile `foo` (bin \"foo\") due to 1 previous error\r\nwarning: `foo` (bin \"foo\") generated 1 warning\r\n"), [
    { path: "src/main.rs", line: 4, col: 9, code: "E0308", severity: "error", message: "mismatched types" },
    { path: "src/lib.rs", line: 1, col: 1, severity: "warning", message: "unused variable: `x`" },
  ]);
  assert.deepEqual(S.parseGeneric("lib/x.c:3:4: warning: unused\nlib/x.c:9: declared here\nhttp://localhost:3000: not a file\nlib/x.c:9: note: see\nthe time is 12:30: now\nMakefile:2: *** missing separator\n"), [
    { path: "lib/x.c", line: 3, col: 4, severity: "warning", message: "unused" },
    { path: "lib/x.c", line: 9, severity: "error", message: "declared here" },
    { path: "Makefile", line: 2, severity: "error", message: "*** missing separator" },
  ].filter((p) => p.path !== "Makefile"), "a note, a URL and a clock aren't problems");
  // `any`: every known format, line by line, and the JSON ones.
  const mixed = ["src/a.ts(1,2): error TS1: ts", "src/m.rs:4:9: error[E0308]: rs", "p/a.py:3: error: my  [misc]", "q.py:1:1: F401 ruff", "z.go:1:1: plain", ""].join("\n");
  assert.deepEqual(S.parseAny(mixed).map((p) => [p.path, p.code ?? null]), [["src/a.ts", "TS1"], ["src/m.rs", "E0308"], ["p/a.py", "misc"], ["q.py", "F401"], ["z.go", null]]);
  assert.equal(S.parseAny('[{"filePath":"/x/a.js","messages":[{"ruleId":"r","severity":2,"message":"m","line":1,"column":1}]}]', { roots: ["/x"] })[0].path, "a.js");
  assert.equal(S.parseWith("pyright", "{}"), null);
  assert.equal(S.parseWith("any", "nothing").length, 0);
}

// ── Messages are redacted and cut; paths lose the copy's folder ──
{
  const secret = "sk-" + "ant-" + "abcdefghijklmnopqrstuvwxyz0123456789";
  const p = S.parseTsc(`a.ts(1,1): error TS1: bad key ${secret} here\n`)[0];
  assert.ok(!p.message.includes(secret) && p.message.includes("[key]"), p.message);
  assert.equal(S.parseTsc(`a.ts(1,1): error TS1: ${"x ".repeat(500)}\n`)[0].message.length, 400);
  assert.equal(S.repoPathOf("C:\\Users\\ben\\AppData\\Local\\Temp\\faro-lab-0123456789ab\\src\\a.ts"), "src/a.ts");
  assert.equal(S.repoPathOf("/tmp/faro-lab-0123456789ab/app/a.ts"), "app/a.ts");
  assert.equal(S.repoPathOf("c:/users/ben/proj/src/a.ts", { roots: ["C:\\Users\\Ben\\proj"] }), "src/a.ts", "a drive letter's case is whatever the tool wrote");
  assert.equal(S.repoPathOf("./src/./a.ts"), "src/a.ts");
  assert.equal(S.repoPathOf("../x/a.ts", { prefix: "app" }), "x/a.ts");
  assert.equal(S.repoPathOf("file:///C:/r/a.ts", { roots: ["C:/r"] }), "a.ts");
  assert.equal(S.repoPathOf("/elsewhere/a.ts", { roots: ["/r"] }), "/elsewhere/a.ts", "outside the repository stays as it is");
  const msg = "Cannot find module 'C:\\Users\\BEN~1\\AppData\\Local\\Temp\\faro-lab-0123456789ab\\src\\x' or its types";
  const other = "Cannot find module '/tmp/faro-lab-fedcba987654/src\\x' or its types";
  assert.equal(S.normMessage(msg), S.normMessage(other), "the two copies say the same thing");
  assert.equal(S.normMessage("a   b\n c"), "a b c");
  assert.notEqual(S.normMessage("line 3 'x'"), S.normMessage("line 4 'x'"), "digits are kept");
  assert.notEqual(S.normMessage("'x' is unused"), S.normMessage("'y' is unused"), "so are quoted names");
}

// ── What the readers make of a run ──
{
  const out = "src/a.ts(1,1): error TS1: x\n";
  assert.deepEqual(S.readOutput("tsc", { code: 2, timedOut: false, output: out }).problems.length, 1, "an error exit with problems printed is the tool doing its job");
  assert.deepEqual(S.readOutput("tsc", { code: 0, timedOut: false, output: "(no output)" }), { ok: true, problems: [] });
  assert.deepEqual(S.readOutput("tsc", { code: 1, timedOut: false, output: "" }), { ok: false, why: S.problemsWhy.noOutput }, "an error with nothing to read did not run");
  assert.deepEqual(S.readOutput("tsc", { code: 1, timedOut: false, output: "error TS18003: No inputs were found in config file" }), { ok: false, why: S.problemsWhy.noOutput });
  assert.deepEqual(S.readOutput("tsc", { code: null, timedOut: true, output: out }), { ok: false, why: S.problemsWhy.slow });
  assert.deepEqual(S.readOutput("tsc", { code: 1, timedOut: false, output: "npm error npx canceled due to missing packages" }), { ok: false, why: S.problemsWhy.missing });
  assert.deepEqual(S.readOutput("ruff", { code: 127, timedOut: false, output: "sh: 1: ruff: not found\nruff: command not found" }), { ok: false, why: S.problemsWhy.missing });
  assert.deepEqual(S.readOutput("tsc", { code: null, timedOut: false, output: "spawn failed" }), { ok: false, why: S.problemsWhy.missing });
  assert.deepEqual(S.readOutput("eslint", { code: 1, timedOut: false, output: "[]" }), { ok: true, problems: [] }, "JSON that lists nothing is read, whatever the exit code");
  assert.deepEqual(S.readOutput("eslint", { code: 2, timedOut: false, output: "Oops! Something went wrong! :(" }), { ok: false, why: S.problemsWhy.unreadable });
  assert.deepEqual(S.readOutput("eslint", { code: 2, timedOut: false, output: "Error: Cannot find module 'eslint'" }), { ok: false, why: S.problemsWhy.missing });
  const many = Array.from({ length: S.MAX_PROBLEMS + 1 }, (_, i) => `a.ts(${i + 1},1): error TS1: x`).join("\n");
  assert.deepEqual(S.readOutput("tsc", { code: 1, timedOut: false, output: many }), { ok: false, why: S.problemsWhy.tooManyProblems });
}

// ── What a change did to the lines ──
{
  const diff = [
    "diff --git a/src/a b.ts b/src/a b.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a b.ts",
    "+++ b/src/a b.ts",
    "@@ -3 +3,2 @@",
    "-x",
    "+y",
    "+z",
    "@@ -10,2 +11,0 @@",
    "-q",
    "-r",
    "diff --git a/old.ts b/new.ts",
    "similarity index 90%",
    "rename from old.ts",
    "rename to new.ts",
    "index 3333333..4444444 100644",
    "--- a/old.ts",
    "+++ b/new.ts",
    "@@ -1,0 +2 @@",
    "+added",
    "diff --git a/mode.sh b/mode.sh",
    "old mode 100644",
    "new mode 100755",
    "",
  ].join("\r\n");
  const hunks = S.parseHunks(diff);
  assert.deepEqual([...hunks.keys()], ["src/a b.ts", "new.ts", "mode.sh"], "a name with spaces, a rename under its new name, a mode change");
  assert.deepEqual(hunks.get("src/a b.ts"), [{ oldStart: 3, oldCount: 1, newStart: 3, newCount: 2 }, { oldStart: 10, oldCount: 2, newStart: 11, newCount: 0 }]);
  assert.deepEqual(hunks.get("new.ts"), [{ oldStart: 1, oldCount: 0, newStart: 2, newCount: 1 }]);
  assert.deepEqual(hunks.get("mode.sh"), []);

  const h = hunks.get("src/a b.ts");
  assert.deepEqual([1, 2, 3, 4, 9, 10, 11, 12, 20].map((n) => S.mapLine(h, n)), [
    { line: 1, exact: true },
    { line: 2, exact: true },
    { line: 3, exact: false },
    { line: 5, exact: true },
    { line: 10, exact: true },
    { line: 11, exact: false },
    { line: 11, exact: false },
    { line: 11, exact: true },
    { line: 19, exact: true },
  ], "a replaced line is only a guess; lines after an insert and a delete move by what changed (+1, then -2)");
  assert.deepEqual(S.mapLine([{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 3 }], 1), { line: 4, exact: true }, "lines put in at the top");
  assert.deepEqual(S.mapLine([{ oldStart: 5, oldCount: 0, newStart: 6, newCount: 3 }], 5), { line: 5, exact: true }, "the line an insert came after stays");
  assert.deepEqual(S.mapLine(null, 7), { line: 7, exact: false }, "unknown hunks: a guess at the same place");
  assert.deepEqual(S.mapLine([], 7), { line: 7, exact: true });

  const moves = S.parseMoves("M\0src/a.ts\0R087\0old.ts\0new.ts\0A\0n.ts\0D\0gone.ts\0C100\0x.ts\0y.ts\0");
  assert.deepEqual(moves.map((m) => [m.status, m.from, m.path]), [["M", null, "src/a.ts"], ["R", "old.ts", "new.ts"], ["A", null, "n.ts"], ["D", null, "gone.ts"], ["A", null, "y.ts"]]);
  const filled = S.withHunks(moves, diff, new Set(["n.ts"]));
  assert.deepEqual(filled.find((m) => m.path === "new.ts").hunks, [{ oldStart: 1, oldCount: 0, newStart: 2, newCount: 1 }]);
  assert.equal(filled.find((m) => m.path === "n.ts").hunks, null, "a file whose diff couldn't be read has none");
  assert.deepEqual(filled.find((m) => m.path === "src/a.ts").hunks, [], "a file the diff doesn't mention");
}

// ── Old problems against new ──
{
  const A = "'a' is defined but never used.";
  const B = "'b' is defined but never used.";
  const top = [{ path: "f.ts", from: null, status: "M", hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 3 }] }];
  // Three lines were put in at the top: every old problem is where it was, three lines down.
  let m = S.matchProblems([pb("f.ts", 10, A), pb("f.ts", 20, B)], [pb("f.ts", 13, A), pb("f.ts", 23, B)], top);
  assert.deepEqual([m.fresh, m.fixed, m.kept], [[], [], 2], "a shift is not a new problem");
  // Two lines were taken out above the second.
  const cut = [{ path: "f.ts", from: null, status: "M", hunks: [{ oldStart: 12, oldCount: 2, newStart: 11, newCount: 0 }] }];
  m = S.matchProblems([pb("f.ts", 10, A), pb("f.ts", 20, B)], [pb("f.ts", 10, A), pb("f.ts", 18, B)], cut);
  assert.deepEqual([m.fresh.length, m.fixed.length, m.kept], [0, 0, 2]);
  // One went away, one came.
  m = S.matchProblems([pb("f.ts", 10, A), pb("f.ts", 20, B)], [pb("f.ts", 10, A), pb("f.ts", 40, "'c' is defined but never used.")], []);
  assert.deepEqual([keys(m.fresh), keys(m.fixed), m.kept], [["f.ts:40 'c' is defined but never used."], [`f.ts:20 ${B}`], 1]);
  // A second copy of an old mistake is new: each old problem is used once.
  m = S.matchProblems([pb("f.ts", 5, A)], [pb("f.ts", 5, A), pb("f.ts", 9, A)], []);
  assert.deepEqual([keys(m.fresh), m.fixed.length, m.kept], [[`f.ts:9 ${A}`], 0, 1], "the one on the same line is the old one");
  m = S.matchProblems([pb("f.ts", 5, A), pb("f.ts", 9, A)], [pb("f.ts", 5, A)], []);
  assert.deepEqual([m.fresh.length, keys(m.fixed), m.kept], [0, [`f.ts:9 ${A}`], 1]);
  // The line was edited and the problem is still there: it was already there.
  const edited = [{ path: "f.ts", from: null, status: "M", hunks: [{ oldStart: 5, oldCount: 1, newStart: 5, newCount: 1 }] }];
  m = S.matchProblems([pb("f.ts", 5, A)], [pb("f.ts", 5, A)], edited);
  assert.deepEqual([m.fresh.length, m.fixed.length, m.kept], [0, 0, 1]);
  // It moved a few lines with nothing in the diff to say why: the nearest within 3.
  m = S.matchProblems([pb("f.ts", 10, A), pb("f.ts", 30, A)], [pb("f.ts", 11, A), pb("f.ts", 33, A)], []);
  assert.deepEqual([m.fresh.length, m.fixed.length, m.kept], [0, 0, 2]);
  // ...and a long way: the same file, code and message are the same problem when nothing else could be.
  m = S.matchProblems([pb("f.ts", 10, A)], [pb("f.ts", 400, A)], []);
  assert.deepEqual([m.fresh.length, m.fixed.length, m.kept], [0, 0, 1]);
  // A different message, code, file or tool is another problem.
  m = S.matchProblems([pb("f.ts", 5, A)], [pb("f.ts", 5, B)], []);
  assert.deepEqual([m.fresh.length, m.fixed.length, m.kept], [1, 1, 0], "the quoted name differs");
  m = S.matchProblems([pb("f.ts", 5, A, { code: "TS1" })], [pb("f.ts", 5, A, { code: "TS2" })], []);
  assert.deepEqual([m.fresh.length, m.fixed.length], [1, 1]);
  m = S.matchProblems([pb("f.ts", 5, A)], [pb("g.ts", 5, A)], []);
  assert.deepEqual([m.fresh.length, m.fixed.length], [1, 1]);
  m = S.matchProblems([pb("f.ts", 5, A, { tool: "tsc" })], [pb("f.ts", 5, A, { tool: "eslint" })], []);
  assert.deepEqual([m.fresh.length, m.fixed.length], [1, 1]);
  m = S.matchProblems([pb("f.ts", 5, "line  5 \n 'x'")], [pb("f.ts", 5, "line 5 'x'")], []);
  assert.equal(m.kept, 1, "spaces are collapsed");
  m = S.matchProblems([pb("f.ts", 5, "bad at 3")], [pb("f.ts", 5, "bad at 4")], []);
  assert.equal(m.kept, 0, "digits are kept");
  // Renamed: the old file's problems are followed to the new name; one that isn't there any more is fixed.
  const renamed = [{ path: "new.ts", from: "old.ts", status: "R", hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 2 }] }];
  m = S.matchProblems([pb("old.ts", 3, A), pb("old.ts", 8, B)], [pb("new.ts", 5, A)], renamed);
  assert.deepEqual([m.fresh.length, keys(m.fixed), m.kept], [0, [`old.ts:8 ${B}`], 1], "followed through the rename and the lines put in above");
  m = S.matchProblems([pb("old.ts", 3, A)], [pb("old.ts", 3, A)], renamed);
  assert.deepEqual([m.fresh.length, m.fixed.length], [1, 1], "the old name isn't the file any more");
  // Deleted: gone, so fixed. Added: nothing to compare with, so new.
  const gone = [{ path: "gone.ts", from: null, status: "D", hunks: [] }, { path: "n.ts", from: null, status: "A", hunks: [] }];
  m = S.matchProblems([pb("gone.ts", 1, A)], [pb("n.ts", 1, A)], gone);
  assert.deepEqual([keys(m.fresh), keys(m.fixed), m.kept], [[`n.ts:1 ${A}`], [`gone.ts:1 ${A}`], 0]);
  // The change can't be read at all: by nearness only.
  m = S.matchProblems([pb("f.ts", 10, A), pb("f.ts", 50, B)], [pb("f.ts", 12, A), pb("f.ts", 300, B)], null);
  assert.deepEqual([m.fresh.length, m.fixed.length, m.kept], [0, 0, 2]);
  // Columns break a tie on one line, and the result comes back in file and line order.
  m = S.matchProblems([pb("f.ts", 5, A, { col: 20 }), pb("f.ts", 5, A, { col: 2 })], [pb("f.ts", 5, A, { col: 2 }), pb("f.ts", 5, A, { col: 20 }), pb("a.ts", 9, A), pb("f.ts", 1, A)], []);
  assert.deepEqual(keys(m.fresh), [`a.ts:9 ${A}`, `f.ts:1 ${A}`]);
  assert.equal(S.matchProblems([], [], []).kept, 0);
}

// ── Thousands of copies of one problem: indexed, not compared one against another ──
{
  const A = "'a' is defined but never used.";
  const N = 20_000;
  const base = Array.from({ length: N }, (_, i) => pb("f.ts", i + 1, A, { col: (i % 40) + 1 }));
  const now = Array.from({ length: N }, (_, i) => pb("f.ts", N - i, A, { col: (i % 40) + 1 }));
  const began = Date.now();
  const m = S.matchProblems(base, now, null);
  assert.deepEqual([m.kept, m.fresh.length, m.fixed.length], [N, 0, 0], "every copy is paired exactly once");
  // One line, repeated lines and columns, and problems without a column: the tie-breaks still hold.
  const oneLine = Array.from({ length: 5_000 }, (_, i) => pb("f.ts", 7, A, i % 3 === 0 ? {} : { col: (i % 7) + 1 }));
  const same = S.matchProblems(oneLine, oneLine.map((p) => ({ ...p })), []);
  assert.deepEqual([same.kept, same.fresh.length, same.fixed.length], [5_000, 0, 0]);
  // The nearest column is taken at each of 70 lines, even when the same message also sits 5,000 columns away.
  const columnBase = Array.from({ length: 70 }, (_, i) => pb("f.ts", 10, A, { col: i + 1 }));
  const nearCols = Array.from({ length: 70 }, (_, i) => pb("f.ts", 10, A, { col: i + 1 }));
  const farCols = Array.from({ length: 70 }, (_, i) => pb("f.ts", 10, A, { col: 5_000 + i }));
  const close = S.matchProblems(columnBase, [...nearCols, ...farCols], []);
  assert.equal(close.kept, 70);
  assert.deepEqual(close.fresh.map((p) => p.col), farCols.map((p) => p.col));
  // A quadratic scan takes seconds here; the indexed match is a small fraction of this even on a slow runner.
  assert.ok(Date.now() - began < 5_000, `20,000 same-key problems took ${Date.now() - began} ms`);
}

// ── Malformed contracts stop at their limits; a nested `allOf` tree can't run past its deadline ──
{
  const list = (n) => `${"[".repeat(n)}Int${"]".repeat(n)}`;
  assert.equal(B.parseGraphql("s.graphql", `type Q { f: ${list(5000)} }\n`).ok, false, "a deeply nested type is unreadable, not a stack overflow");
  const nested = `${"message M {".repeat(500)}${"}".repeat(500)}`;
  assert.equal(B.parseProto("a.proto", nested).ok, false, "deeply nested messages are unreadable, not a stack overflow");
  const schema = (i) => (i >= 24 ? { type: "string" } : { allOf: [{ $ref: `#/components/schemas/S${i + 1}` }, { $ref: `#/components/schemas/S${i + 1}` }] });
  const spec = JSON.stringify({
    openapi: "3.0.0",
    paths: { "/x": { get: { responses: { 200: { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/S0" } } } } } } } },
    components: { schemas: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`S${i}`, schema(i)])) },
  });
  const began = Date.now();
  const stopped = B.compareOpenApi("openapi.json", "openapi.json", spec, spec, 0);
  assert.deepEqual([stopped.status, stopped.why?.kind], ["skipped", "skipped-time"], "a `$ref` tree that doubles at every level is cut off, not expanded to the end");
  assert.ok(Date.now() - began < 3_000, `the deadline was read inside the tree (${Date.now() - began} ms)`);
  // A long flow list used to read the whole line again for every quoted value.
  const flow = `a: [${Array.from({ length: 60_000 }, () => '"x"').join(",")}]`;
  const flowBegan = Date.now();
  const parsed = B.parseYaml(flow);
  assert.ok(parsed.ok);
  assert.equal(parsed.doc.value.a.length, 60_000);
  assert.ok(Date.now() - flowBegan < 3_000, `60,000 flow values took ${Date.now() - flowBegan} ms`);
}

// ── Several tools, and what is said ──
{
  const ok = (problems, secs = 1) => ({ problems, failed: null, secs, tail: "" });
  const A = "'a' is defined but never used.";
  const run = (id, old, now) => ({ id, label: id.toUpperCase(), command: `${id} --x`, source: "f", old, now });
  let c = S.compareRuns([run("tsc", ok([pb("a.ts", 1, A)]), ok([pb("a.ts", 1, A), pb("b.ts", 2, "new")])), run("lint", ok([pb("a.ts", 1, A, { code: "x" })]), ok([]))], []);
  assert.deepEqual([c.fresh.length, c.fixed.length, c.kept], [1, 1, 1]);
  assert.deepEqual(c.fresh.map((p) => p.tool), ["tsc"], "each problem says which tool said it");
  assert.deepEqual(c.tools.map((t) => [t.id, t.status, t.base, t.now, t.fresh, t.fixed, t.kept]), [["tsc", "compared", 1, 2, 1, 0, 1], ["lint", "compared", 1, 0, 0, 1, 0]]);
  assert.deepEqual(S.problemsVerdict({ fresh: c.fresh.length, tools: c.tools }), { verdict: "new", why: S.problemsWhy.fresh });
  // Problems come back in file and line order whichever tool said them.
  c = S.compareRuns([run("t1", ok([]), ok([pb("b.ts", 5, A)])), run("t2", ok([]), ok([pb("a.ts", 9, A), pb("b.ts", 1, A)]))], []);
  assert.deepEqual(keys(c.fresh), [`a.ts:9 ${A}`, `b.ts:1 ${A}`, `b.ts:5 ${A}`]);
  // The same problem from two tools isn't one problem.
  c = S.compareRuns([run("t1", ok([pb("a.ts", 1, A)]), ok([])), run("t2", ok([]), ok([pb("a.ts", 1, A)]))], []);
  assert.deepEqual([c.fresh.length, c.fixed.length], [1, 1]);

  // A tool that couldn't run on a side claims nothing, and says which side.
  const bad = { problems: [], failed: S.problemsWhy.noOutput, secs: 2, tail: "boom" };
  c = S.compareRuns([run("tsc", ok([pb("a.ts", 1, A)]), bad), run("lint", ok([]), ok([]))], []);
  assert.deepEqual(c.tools.map((t) => [t.status, t.side, t.why, t.tail]), [["failed", "new", S.problemsWhy.noOutput, "boom"], ["compared", null, "", ""]]);
  assert.deepEqual([c.fresh.length, c.fixed.length, c.kept], [0, 0, 0], "the old problems of a tool that couldn't run now aren't called fixed");
  assert.deepEqual(S.problemsVerdict({ fresh: 0, tools: c.tools }), { verdict: "unknown", why: S.problemsWhy.unknown }, "no new problems is said only when every tool was compared");
  c = S.compareRuns([run("tsc", bad, bad)], []);
  assert.equal(c.tools[0].side, "both");
  c = S.compareRuns([run("tsc", { ...bad, failed: S.problemsWhy.slow }, ok([]))], []);
  assert.deepEqual([c.tools[0].side, c.tools[0].why], ["old", S.problemsWhy.slow]);
  assert.deepEqual(S.problemsVerdict({ fresh: 0, tools: [] }), { verdict: "unknown", why: S.problemsWhy.unknown });
  assert.deepEqual(S.problemsVerdict({ fresh: 0, tools: [{ status: "compared" }, { status: "compared" }] }), { verdict: "clean", why: S.problemsWhy.clean });
  assert.equal(S.problemsVerdict({ fresh: 2, tools: [{ status: "failed" }] }).verdict, "new", "a new problem is real whatever else couldn't be compared");

  // The words.
  assert.equal(S.problemsTitleText({ verdict: "new", freshTotal: 3 }), "3 new problems");
  assert.equal(S.problemsTitleText({ verdict: "new", freshTotal: 1 }), "1 new problem");
  assert.equal(S.problemsTitleText({ verdict: "clean", freshTotal: 0 }), "No new problems");
  assert.equal(S.problemsTitleText({ verdict: "unknown", freshTotal: 0 }), "Couldn't compare");
  assert.equal(S.problemsSummaryText({ verdict: "new", freshTotal: 3, fixedTotal: 2, kept: 41 }), "3 new problems · 2 fixed · 41 already there");
  assert.equal(S.problemsSummaryText({ verdict: "clean", freshTotal: 0, fixedTotal: 0, kept: 7 }), "No new problems · 7 already there");
  assert.equal(S.problemsSummaryText({ verdict: "unknown", freshTotal: 0, fixedTotal: 0, kept: 0 }), "Couldn't compare");

  const tell = S.problemsMessage({ verdict: "new", scope: "turn", tools: [{ label: "TypeScript", status: "compared" }, { label: "ESLint", status: "failed" }], fresh: [pb("src/a.ts", 12, "Type 'x' is bad.", { code: "TS2322" }), pb("src/b.ts", 3, "oops")], freshTotal: 40 });
  assert.match(tell, /ran TypeScript on a clean copy of the code from before your last turn/);
  assert.match(tell, /40 problems are new/);
  assert.match(tell, /src\/a\.ts:12  TS2322 Type 'x' is bad\./);
  assert.match(tell, /38 more not listed\./);
  assert.match(tell, /ESLint couldn't be compared/);
  assert.match(tell, /Don't touch problems that were already there/);
  assert.equal(S.problemsMessage({ verdict: "clean", scope: "branch", tools: [], fresh: [], freshTotal: 0 }), null);
  assert.equal(S.problemsMessage({ verdict: "new", scope: "branch", tools: [], fresh: [], freshTotal: 0 }), null);
}

// ── Finding the tools in the repo's own files ──
{
  const full = S.detectProblems({
    names: ["tsconfig.json", "eslint.config.js", "pyproject.toml", "go.mod", "Cargo.toml", "package.json"],
    tsconfig: { text: '{ "compilerOptions": {} }', refs: [] },
    python: [{ name: "pyproject.toml", text: "[tool.ruff]\nline-length = 100\n[tool.mypy]\nstrict = true\n[tool.pyright]\n" }],
    bins: ["tsc", "eslint", "pyright"],
    exe: { ruff: "ruff", mypy: "mypy", go: "go", cargo: "cargo" },
  });
  assert.deepEqual(full.tools.map((t) => [t.id, t.command, t.source, t.parser, t.files, t.recompiles]), [
    ["tsc", "npx --no-install tsc --noEmit --pretty false", "tsconfig.json", "tsc", false, false],
    ["eslint", "npx --no-install eslint -f json --no-error-on-unmatched-pattern", "eslint.config.js", "eslint", true, false],
    ["pyright", "npx --no-install pyright --outputjson", "pyproject.toml: [tool.pyright]", "pyright", false, false],
    ["ruff", "ruff check --output-format concise", "pyproject.toml: [tool.ruff]", "ruff", false, false],
    ["mypy", "mypy .", "pyproject.toml: mypy", "mypy", false, false],
    ["go", "go vet ./...", "go.mod", "govet", false, false],
  ], "six tools at most, in a fixed order");
  assert.ok(full.tools.every((t) => t.offline));
  const all7 = S.detectProblems({ names: ["tsconfig.json", "eslint.config.js", "pyrightconfig.json", "go.mod", "Cargo.toml", "ruff.toml", "mypy.ini"], tsconfig: { text: "{}", refs: [] }, python: [{ name: "mypy.ini", text: "[mypy]\nfiles = src\n" }], bins: ["tsc", "eslint", "pyright"], exe: { ruff: "ruff", mypy: "mypy", go: "go", cargo: "cargo" } });
  assert.equal(all7.tools.length, 6, "capped");
  const rust = S.detectProblems({ names: ["Cargo.toml"], exe: { cargo: "cargo" } });
  assert.deepEqual(rust.tools.map((t) => [t.command, t.recompiles]), [["cargo check --message-format short", true]], "it recompiles, and says so");
  // What isn't there is named, not run.
  const none = S.detectProblems({ names: ["tsconfig.json", ".eslintrc.json", "go.mod", "pyrightconfig.json", "ruff.toml"], tsconfig: { text: "{}", refs: [] }, bins: [], exe: {} });
  assert.deepEqual(none.tools, []);
  assert.deepEqual(none.skipped.map((s) => [s.label, s.why]), [["TypeScript", "node"], ["ESLint", "node"], ["pyright", "node"], ["ruff", "exe"], ["go vet", "exe"]]);
  assert.deepEqual(S.detectProblems({ names: ["README.md", "package.json"], packageJson: '{"name":"x"}' }), { tools: [], skipped: [] });
  assert.equal(S.detectProblems({ names: ["package.json"], packageJson: '{"eslintConfig":{"root":true}}', bins: ["eslint"] }).tools[0].source, "package.json: eslintConfig");
  assert.deepEqual(S.detectProblems({ names: ["package.json"], packageJson: "{ not json", bins: ["eslint"] }).tools, []);
  // ruff and mypy named in requirements; mypy with a config that names its files needs no folder.
  const req = S.detectProblems({ names: ["requirements.txt"], python: [{ name: "requirements.txt", text: "flask==3\nruff>=0.4\nmypy\nruffian\n" }], exe: { ruff: "ruff", mypy: ".venv/bin/mypy" } });
  assert.deepEqual(req.tools.map((t) => [t.id, t.command, t.source]), [["ruff", "ruff check --output-format concise", "requirements.txt: ruff"], ["mypy", ".venv/bin/mypy .", "requirements.txt: mypy"]]);
  assert.equal(S.detectProblems({ names: ["mypy.ini"], python: [{ name: "mypy.ini", text: "[mypy]\nfiles = src\n" }], exe: { mypy: "mypy" } }).tools[0].command, "mypy");
  assert.deepEqual(S.detectProblems({ names: ["requirements.txt"], python: [{ name: "requirements.txt", text: "ruffian==1\n" }], exe: { ruff: "ruff" } }).tools, []);

  // A solution-style tsconfig is a list of projects: tsc runs on each with -p.
  const info = S.tsconfigInfo('{\n  // Vite\n  "files": [],\n  "references": [{ "path": "./tsconfig.app.json" }, { "path": "./packages/core" },],\n}');
  assert.deepEqual(info, { solution: true, refs: ["tsconfig.app.json", "packages/core/tsconfig.json"] });
  assert.equal(S.tsconfigInfo('{ "include": ["src"], "references": [{ "path": "./x" }] }').solution, false);
  assert.deepEqual(S.tsconfigInfo("not json"), { solution: false, refs: [] });
  assert.deepEqual(S.tsconfigInfo('{ "references": [{ "path": "../up" }, { "path": "/abs" }] }'), { solution: false, refs: [] }, "nothing outside the folder");
  const vite = S.detectProblems({ names: ["tsconfig.json"], tsconfig: { text: '{"files":[],"references":[{"path":"./tsconfig.app.json"},{"path":"./tsconfig.node.json"}]}', refs: ["tsconfig.app.json", "tsconfig.node.json"] }, bins: ["tsc"] });
  assert.deepEqual(vite.tools.map((t) => t.command), ["npx --no-install tsc --noEmit --pretty false -p tsconfig.app.json", "npx --no-install tsc --noEmit --pretty false -p tsconfig.node.json"]);

  // Commands from a config: each as written, the first word of work as its name.
  assert.deepEqual(S.configuredTools(["npx --no-install tsc --noEmit", "pnpm lint", "make check"]).map((t) => [t.id, t.label, t.parser, t.files, t.offline, t.source]), [
    ["cfg1", "tsc", "any", false, false, ".faro/config.json → problems"],
    ["cfg2", "lint", "any", false, false, ".faro/config.json → problems"],
    ["cfg3", "make", "any", false, false, ".faro/config.json → problems"],
  ]);
  assert.equal(S.configuredTools(Array.from({ length: 9 }, (_, i) => `c${i}`)).length, 4);
  assert.equal(S.commandLabel("npm run typecheck"), "typecheck");
}

// ── The changed files a linter is given ──
{
  const changes = [
    { status: "M", path: "src/a.ts" },
    { status: "A", path: "src/new.tsx" },
    { status: "D", path: "src/gone.js" },
    { status: "M", path: "README.md" },
    { status: "M", path: "src/(group)/page.tsx" },
    { status: "M", path: "other/x.js" },
    { status: "M", path: "src/with space.ts" },
    { status: "M", path: "src/z.mjs" },
  ];
  assert.deepEqual(S.lintFiles(changes, ""), { old: ["other/x.js", "src/a.ts", "src/gone.js", "src/z.mjs"], now: ["other/x.js", "src/a.ts", "src/new.tsx", "src/z.mjs"], unsafe: 2 }, "what existed, what exists, and the names that can't go on a command line");
  assert.deepEqual(S.lintFiles(changes, "src"), { old: ["a.ts", "gone.js", "z.mjs"], now: ["a.ts", "new.tsx", "z.mjs"], unsafe: 2 }, "relative to the folder it runs in, and nothing outside it");
  const many = Array.from({ length: 400 }, (_, i) => ({ status: "M", path: `src/f${String(i).padStart(3, "0")}.ts` }));
  const cut = S.lintFiles(many, "");
  assert.equal(cut.old.length, S.MAX_LINT_FILES);
  assert.deepEqual(cut.old, cut.now, "both sides get the same files");

  const head = "npx --no-install eslint -f json";
  const files = Array.from({ length: 30 }, (_, i) => `src/components/file-number-${i}.ts`);
  const lines = S.chunkCommand(head, files);
  assert.ok(lines.length > 1 && lines.every((l) => l.length <= 400 && l.startsWith(`${head} `)));
  assert.deepEqual(lines.flatMap((l) => l.slice(head.length + 1).split(" ")), files, "every file once, in order");
  assert.deepEqual(S.chunkCommand(head, []), []);
  assert.deepEqual(S.chunkCommand(head, ["a b.ts", "-x.ts", "a;b.ts", "$(x).ts", "ok.ts"]), [`${head} ok.ts`], "only safe words go on a command line");
  assert.deepEqual(S.chunkCommand("x", ["a".repeat(50), "b.ts"], 30), ["x b.ts"], "a file that can't fit is left out");
}

// ── The config key ──
{
  const cfg = parseProjectConfig(JSON.stringify({ problems: ["npx --no-install tsc --noEmit", "", "x\ny", "ruff check .", "ruff check .", "a".repeat(401), "one", "two", "three"] }));
  assert.deepEqual(cfg.problems, ["npx --no-install tsc --noEmit", "ruff check .", "one", "two"], "up to four, one safe line each, no repeats");
  assert.deepEqual(cfg.refused, ["problems[2]", "problems[5]"], "a command that isn't one safe line is refused whole, never cut");
  assert.deepEqual(parseProjectConfig("{}").problems, []);
  assert.deepEqual(parseProjectConfig('{"problems": "tsc"}').problems, [], "a list, not a string");
  assert.deepEqual(parseProjectConfig('{"problems": [1, null, {"a": 1}]}').problems, []);
  assert.deepEqual(configCommands(parseProjectConfig('{"problems": ["tsc --noEmit", "eslint ."]}')).filter((c) => c.startsWith("problems")), ["problems: tsc --noEmit", "problems: eslint ."], "each is on the trust card");
}

// ── The contracts ──
{
  const item = { path: "src/a.ts", line: 3, col: 2, code: "TS1", severity: "error", message: "bad", tool: "tsc" };
  const tool = { id: "tsc", label: "TypeScript", command: "npx --no-install tsc --noEmit", source: "tsconfig.json", status: "compared", side: null, why: "", tail: "", base: 1, now: 2, fresh: 1, fixed: 0, kept: 1, secs: 4 };
  const rec = { at: new Date().toISOString(), scope: "turn", turn: 2, base: "abc123", verdict: "new", why: S.problemsWhy.fresh, secs: 9, tools: [tool], fresh: [item], freshTotal: 1, fixed: [], fixedTotal: 0, kept: 1, tree: "a".repeat(40), canTell: true };
  assert.ok(K.problemsRecord.safeParse(rec).success);
  assert.ok(!K.problemsRecord.safeParse({ ...rec, verdict: "maybe" }).success);
  assert.ok(!K.problemsRecord.safeParse({ ...rec, fresh: Array.from({ length: 201 }, () => item) }).success);
  for (const name of ["state", "run", "stop", "tell"]) assert.equal(K[`problems${name[0].toUpperCase()}${name.slice(1)}`].name, `faro.problems.${name}`);
}

// ── Spanish for every sentence it says ──
{
  const sentences = new Set([...Object.values(S.problemsWhy), ...Object.values(S.sideWords), ...Object.values(S.skipWords), ...Object.values(S.problemsTitles), ...Object.values(S.problemsPieces)]);
  const server = await readFile(join(root, "server", "problems.ts"), "utf8");
  for (const m of server.matchAll(/message: "([^"$]+)"/g)) sentences.add(m[1]);
  const client = await readFile(join(root, "client", "problems.tsx"), "utf8");
  for (const m of client.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) sentences.add(m[1].replace(/\\"/g, '"'));
  const { LabGate } = await load("/server/lab.ts");
  const gate = new LabGate(2);
  gate.acquire("/a");
  sentences.add(gate.acquire("/a"));
  gate.acquire("/b");
  sentences.add(gate.acquire("/c"));
  const missing = [...sentences].filter((x) => x && !(x in ES_PROBLEMS));
  assert.deepEqual(missing, [], "sentences with no Spanish");
  assert.ok(sentences.size > 60, `${sentences.size} sentences checked`);
  for (const [en, es] of Object.entries(ES_PROBLEMS)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
}

// ── On a real repository ──
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("problems: git not installed, git sections skipped");
  process.exit(0);
}

const Lab = await load("/server/lab.ts");
const Run = await load("/server/lab-run.ts");
const Srv = await load("/server/problems.ts");
const { trustRepo } = await load("/server/trust.ts");

const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const head = (repo) => git(repo, "rev-parse", "HEAD");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const readPid = async (file) => {
  const text = await readFile(file, "utf8").catch(() => "");
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
};
const labCopies = async (repo) => {
  const out = [];
  for (const name of await readdir(tmpdir())) {
    if (!/^faro-lab-[0-9a-f]{12}\.json$/.test(name)) continue;
    try {
      if (JSON.parse(await readFile(join(tmpdir(), name), "utf8")).repo.toLowerCase().replace(/\\/g, "/") === repo.toLowerCase().replace(/\\/g, "/")) out.push(name);
    } catch {
      // Another run's manifest, gone as we read it.
    }
  }
  return out;
};
/** What a user would notice if the run touched their repo. */
const fingerprint = (repo) => ({ head: head(repo), status: git(repo, "status", "--porcelain=v1", "-uall"), staged: git(repo, "ls-files", "-s"), diff: git(repo, "diff"), stash: git(repo, "stash", "list"), worktrees: git(repo, "worktree", "list"), refs: git(repo, "for-each-ref") });

/**
 * The fake checker: a linter that reports every `BUG(text)` in a .js file as `file:line:col: error: text`
 * (exit 1 when it found any, as a linter does). With `--abs` the paths are absolute, as ESLint's are.
 * A file named `explode.flag` makes it fail before it reports anything.
 */
const CHECKER = [
  'const fs = require("fs");',
  'const path = require("path");',
  'if (fs.existsSync("explode.flag")) { console.error("boom: the tool crashed"); process.exit(3); }',
  'const abs = process.argv.includes("--abs");',
  "let found = 0;",
  "function walk(dir) {",
  "  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {",
  '    if (["node_modules", ".git", ".faro"].includes(e.name)) continue;',
  "    const p = path.join(dir, e.name);",
  "    if (e.isDirectory()) walk(p);",
  "    else if (p.endsWith('.js') && !/(?:checker|lintfiles|slow|fail)\\.js$/.test(p)) scan(p);",
  "  }",
  "}",
  "function scan(p) {",
  '  const shown = abs ? path.resolve(p) : p.split(path.sep).join("/");',
  '  fs.readFileSync(p, "utf8").split(/\\r?\\n/).forEach((line, i) => {',
  "    const m = /BUG\\(([^)]*)\\)/.exec(line);",
  '    if (m) { found++; console.log(shown + ":" + (i + 1) + ":" + (m.index + 1) + ": error: " + m[1]); }',
  "  });",
  "}",
  'walk(".");',
  "process.exit(found ? 1 : 0);",
  "",
].join("\n");
/** A "linter" that takes files: it reports each file it is given that exists, so a test sees which files each side got. */
const LINTFILES = 'const fs = require("fs");\nfor (const f of process.argv.slice(2)) if (fs.existsSync(f)) console.log(f + ":1:1: error: linted");\n';
const SLOW = (pidFile) => `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`;
const tool = (command, more = {}) => ({ id: "fake", label: "fake", command, source: "test", parser: "any", files: false, recompiles: false, offline: false, ...more });

const BASE_A = ["const a = 1;", "// BUG(old one)", "function f() {}", "// BUG(second old)", "f();", ""].join("\n");
const NEW_A = ["// header 1", "// header 2", "// header 3", "const a = 1;", "// BUG(old one)", "function f() {}", "f();", "// BUG(new one)", ""].join("\n");

async function makeRepo(extra = {}) {
  const repo = await tmp("faro-problems-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "src/a.js", BASE_A);
  await put(repo, "src/b.js", "// BUG(in b)\n");
  await put(repo, "src/gone.js", "// BUG(will be deleted)\n");
  await put(repo, "src/old.js", "exports.x = 1;\nexports.y = 2;\nexports.z = 3;\n// BUG(renamed file)\nexports.w = 4;\n");
  await put(repo, "checker.js", CHECKER);
  await put(repo, "lintfiles.js", LINTFILES);
  await put(repo, "fail.js", "process.exit(2);\n");
  await put(repo, ".gitignore", "node_modules/\n");
  for (const [rel, body] of Object.entries(extra)) await put(repo, rel, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  return repo;
}
/** The folder as the agent's turn left it: lines put in above an old problem, one fixed, one new, a file deleted, one renamed, one added. */
async function change(repo) {
  await put(repo, "src/a.js", NEW_A);
  await rm(join(repo, "src/gone.js"));
  await rm(join(repo, "src/old.js"));
  await put(repo, "src/moved.js", "exports.x = 1;\nexports.y = 2;\nexports.z = 3;\n// BUG(renamed file)\nexports.w = 4;\nexports.v = 5;\n");
  await put(repo, "src/c.js", "// BUG(brand new)\n");
}

const sections = [];

// The run itself: an old copy and a new one, the tool in each, the answer, the copies removed.
sections.push((async () => {
  const repo = await makeRepo();
  const base = head(repo);
  await change(repo);
  const before = fingerprint(repo);
  const steps = [];
  const core = await Srv.problemsWith({ cwd: repo, base, tools: [tool("node checker.js")], step: (code, n, of, label) => steps.push([code, n, of, label]) });
  assert.deepEqual([core.verdict, core.why], ["new", S.problemsWhy.fresh]);
  assert.deepEqual(keys(core.fresh), ["src/a.js:8 new one", "src/c.js:1 brand new"], "what the change added");
  assert.deepEqual(keys(core.fixed), ["src/a.js:4 second old", "src/gone.js:1 will be deleted"], "what it fixed: a line mended and a file deleted");
  assert.equal(core.kept, 3, "the old one moved three lines down, the one in b, and the one in the renamed file");
  assert.deepEqual(core.tools.map((t) => [t.status, t.base, t.now, t.fresh, t.fixed, t.kept]), [["compared", 5, 5, 2, 2, 3]]);
  assert.deepEqual(core.fresh.map((p) => [p.col, p.severity, p.tool]), [[4, "error", "fake"], [4, "error", "fake"]]);
  assert.equal(core.base, base.slice(0, 12));
  assert.deepEqual(steps, [["copy-old", undefined, undefined, undefined], ["run-old", 1, 1, "fake"], ["copy-new", undefined, undefined, undefined], ["run-new", 1, 1, "fake"], ["read", undefined, undefined, undefined]]);
  assert.equal(core.tree, await Lab.treeOf(repo), "the id of the files it ran on is the id of your folder");
  assert.deepEqual(fingerprint(repo), before, "your folder is as the agent left it");
  assert.equal(existsSync(join(repo, "node_modules")), false);
  assert.equal((await labCopies(repo)).length, 0, "both copies are gone");
  assert.deepEqual(fingerprint(repo).worktrees, before.worktrees);

  // Paths a tool prints in full, with the copy's folder in them, come out the same as relative ones.
  const abs = await Srv.problemsWith({ cwd: repo, base, tools: [tool("node checker.js --abs")] });
  assert.deepEqual([keys(abs.fresh), keys(abs.fixed), abs.kept], [keys(core.fresh), keys(core.fixed), core.kept]);
  assert.equal((await labCopies(repo)).length, 0);

  // Nothing changed: nothing to compare, no copy made.
  const still = await makeRepo();
  const same = await Srv.problemsWith({ cwd: still, base: head(still), tools: [tool("node checker.js")] });
  assert.deepEqual([same.verdict, same.why, same.tools.length], ["clean", S.problemsWhy.noChanges, 0]);
  // ...and a change that adds nothing and mends nothing: "No new problems", with what was there counted.
  await put(still, "README.md", "# docs\n");
  const quiet = await Srv.problemsWith({ cwd: still, base: head(still), tools: [tool("node checker.js")] });
  assert.deepEqual([quiet.verdict, quiet.why, quiet.fresh.length, quiet.fixed.length, quiet.kept], ["clean", S.problemsWhy.clean, 0, 0, 5]);
  assert.equal((await labCopies(still)).length, 0);
  assert.deepEqual((await Srv.problemsWith({ cwd: still, base: head(still), tools: [] })).verdict, "unknown", "no tools, no claim");
})());

// A tool that fails on one side says nothing about what is new.
sections.push((async () => {
  const repo = await makeRepo();
  const base = head(repo);
  await change(repo);
  // It crashes on your files only.
  await put(repo, "explode.flag", "x\n");
  let core = await Srv.problemsWith({ cwd: repo, base, tools: [tool("node checker.js")] });
  assert.deepEqual([core.verdict, core.why], ["unknown", S.problemsWhy.unknown], "Couldn't compare");
  assert.deepEqual(core.tools.map((t) => [t.status, t.side, t.why]), [["failed", "new", S.problemsWhy.noOutput]]);
  assert.match(core.tools[0].tail, /boom: the tool crashed/);
  assert.deepEqual([core.fresh.length, core.fixed.length, core.kept], [0, 0, 0], "no guess about what is new or fixed");
  assert.equal(core.tree, await Lab.treeOf(repo));
  await rm(join(repo, "explode.flag"));
  // It crashes on the old code only (the flag is committed, and you removed it).
  await put(repo, "explode.flag", "x\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "flag");
  const flagged = head(repo);
  await rm(join(repo, "explode.flag"));
  core = await Srv.problemsWith({ cwd: repo, base: flagged, tools: [tool("node checker.js")] });
  assert.deepEqual([core.verdict, core.tools[0].side], ["unknown", "old"]);
  // An exit with nothing to read, on both sides.
  core = await Srv.problemsWith({ cwd: repo, base: flagged, tools: [tool("node fail.js")] });
  assert.deepEqual([core.verdict, core.tools[0].side, core.tools[0].why], ["unknown", "both", S.problemsWhy.noOutput]);
  // One tool that could run and one that couldn't: a new problem is still reported, with the other named.
  core = await Srv.problemsWith({ cwd: repo, base, tools: [tool("node checker.js"), tool("node fail.js", { id: "bad", label: "bad" })] });
  assert.deepEqual([core.verdict, core.fresh.length, core.tools.map((t) => t.status)], ["new", 2, ["compared", "failed"]]);
  // ...and when the one that ran found nothing new, the answer is still "Couldn't compare".
  core = await Srv.problemsWith({ cwd: repo, base: head(repo), tools: [tool("node checker.js"), tool("node fail.js", { id: "bad", label: "bad" })], changes: [{ status: "M", path: "src/b.js" }] });
  assert.deepEqual([core.verdict, core.fresh.length], ["unknown", 0]);
  assert.equal((await labCopies(repo)).length, 0, "the copies go whatever happened in them");
})());

// A tool that takes files is given the changed ones on each side: what existed before, what exists now.
sections.push((async () => {
  const repo = await makeRepo();
  const base = head(repo);
  await change(repo);
  await put(repo, "README.md", "# docs\n");
  const core = await Srv.problemsWith({ cwd: repo, base, tools: [tool("node lintfiles.js", { files: true })] });
  assert.deepEqual(keys(core.fresh), ["src/c.js:1 linted"], "a file that exists now and not before");
  assert.deepEqual(keys(core.fixed), ["src/gone.js:1 linted"], "a file that existed before and not now");
  assert.equal(core.kept, 2, "src/a.js was given to both, and src/old.js (now src/moved.js) is followed through its rename");
  assert.equal((await labCopies(repo)).length, 0);
  // Only a file the linter can't be given: it has nothing to say on either side.
  const docs = await Srv.problemsWith({ cwd: repo, base, tools: [tool("node lintfiles.js", { files: true })], changes: [{ status: "M", path: "README.md" }] });
  assert.deepEqual([docs.verdict, docs.tools[0].status, docs.fresh.length], ["clean", "compared", 0]);
})());

// A folder of the repository: paths are the repository's.
sections.push((async () => {
  const repo = await tmp("faro-problems-sub-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "app/checker.js", CHECKER);
  await put(repo, "app/src/a.js", "// BUG(in app)\n");
  await put(repo, "other/x.js", "// BUG(elsewhere)\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  await put(repo, "app/src/a.js", "// top\n// BUG(in app)\n// BUG(added in app)\n");
  await put(repo, "other/x.js", "// BUG(elsewhere)\n// BUG(elsewhere too)\n");
  for (const command of ["node checker.js", "node checker.js --abs"]) {
    const core = await Srv.problemsWith({ cwd: join(repo, "app"), base: head(repo), tools: [tool(command)] });
    assert.deepEqual([keys(core.fresh), core.kept, core.fixed.length], [["app/src/a.js:3 added in app"], 1, 0], `paths are the repository's: ${command}`);
  }
  assert.equal((await labCopies(repo)).length, 0);
})());

// A Stop kills the tool in progress, and the copies go.
sections.push((async () => {
  const pidFile = join(await tmp("faro-problems-pid-"), "pid.txt");
  const repo = await makeRepo({ "slow.js": SLOW(pidFile) });
  await change(repo);
  const ctl = new AbortController();
  const began = Date.now();
  const running = Srv.problemsWith({ cwd: repo, base: head(repo), tools: [tool("node slow.js")], signal: ctl.signal });
  const pid = await waitFor("the tool to start", () => readPid(pidFile));
  ctl.abort();
  await assert.rejects(() => running, (e) => e instanceof Run.Stopped);
  assert.ok(Date.now() - began < 30_000);
  await waitFor("the process to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0, "the copy is removed");
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  // Stopped before it starts: nothing is made.
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => Srv.problemsWith({ cwd: repo, base: head(repo), tools: [tool("node slow.js")], signal: early.signal }), (e) => e instanceof Run.Stopped);
  assert.equal((await labCopies(repo)).length, 0);
  // A Stop asked through `stopped()`, between tools.
  let asked = false;
  const polite = Srv.problemsWith({ cwd: repo, base: head(repo), tools: [tool("node checker.js"), tool("node checker.js", { id: "again" })], stopped: () => asked, step: (code) => void (asked = asked || code === "run-old") });
  await assert.rejects(() => polite, (e) => e instanceof Run.Stopped);
  assert.equal((await labCopies(repo)).length, 0);
})());

// Out of time: the tool is killed, the copies go, and the answer says so.
sections.push((async () => {
  const pidFile = join(await tmp("faro-problems-pid3-"), "pid.txt");
  const repo = await makeRepo({ "slow.js": SLOW(pidFile) });
  await change(repo);
  const late = await Srv.problemsWith({ cwd: repo, base: head(repo), tools: [tool("node slow.js")], toolTimeoutMs: 1500 });
  assert.deepEqual([late.verdict, late.tools[0].status, late.tools[0].side, late.tools[0].why], ["unknown", "failed", "both", S.problemsWhy.slow]);
  const pid = await readPid(pidFile);
  if (pid) await waitFor("the process to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  // The whole run has a limit too: what is left of it is shared by the tools after the first.
  const total = await Srv.problemsWith({ cwd: repo, base: head(repo), tools: [tool("node slow.js"), tool("node checker.js", { id: "second", label: "second" })], toolTimeoutMs: 60_000, totalTimeoutMs: 1500 });
  assert.deepEqual(total.tools.map((t) => [t.status, t.why]), [["failed", S.problemsWhy.slow], ["failed", S.problemsWhy.slow]], "the second one never got its turn");
  assert.equal((await labCopies(repo)).length, 0);
})());

await Promise.all(sections);
sections.length = 0;

// The daemon side: the commands, trust, the job, the stored result, Tell the agent, Stop.
let repoOfWire = null;
{
  const { registerProblems } = Srv;
  const handlers = new Map();
  const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
  const call = (name, input, paseo) => handlers.get(name)(input, { paseo });
  const gate = new Lab.LabGate(2);
  const wire = registerProblems(server, { gate });
  for (const name of ["faro.problems.state", "faro.problems.run", "faro.problems.stop", "faro.problems.tell"]) assert.ok(handlers.has(name), name);

  const CONFIG = (...commands) => JSON.stringify({ problems: commands });
  const pidFile = join(await tmp("faro-problems-pid2-"), "pid.txt");
  const repo = await makeRepo({ ".faro/config.json": CONFIG("node checker.js"), "slow.js": SLOW(pidFile) });
  repoOfWire = repo;
  const base = head(repo);
  const meta = { "faro.rewind": [{ id: "t1", n: 1, at: new Date().toISOString(), p: "fix things", head: base, stash: null, branch: "main", cwd: repo, files: 2 }] };
  const sent = [];
  let status = "idle";
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { id: "A", status, cwd: repo, metadata: meta } }),
        current: () => ({ id: "A", status, cwd: repo, metadata: meta }),
        setMetadata: async (patch) => {
          for (const [k, v] of Object.entries(JSON.parse(JSON.stringify(patch)))) {
            if (v === null) delete meta[k];
            else meta[k] = v;
          }
        },
        timeline: { append: async () => undefined },
        send: async (text) => sent.push(text),
      }),
    },
  };
  const idle = (dir) => waitFor("the job to end", async () => !(await call("faro.problems.state", { cwd: dir, agentId: "A" }, paseo)).job);

  // Untrusted .faro files mean no command at all: a detected one would run something other than what the trust card shows.
  let state = await call("faro.problems.state", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([state.tools, state.why, state.turns, state.job, state.result], [[], S.problemsWhy.untrusted, 1, null, null]);
  assert.deepEqual(await call("faro.problems.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo), { ok: false, message: S.problemsWhy.untrusted });
  await trustRepo(repo);
  state = await call("faro.problems.state", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual(state.tools, [{ id: "cfg1", label: "node", command: "node checker.js", source: ".faro/config.json → problems", files: false, recompiles: false }], "what would run, and where it was found");
  assert.equal(state.why, null);
  assert.deepEqual(state.skipped, []);
  // A folder with nothing Faro knows says so.
  const bare = await tmp("faro-problems-bare-");
  git(bare, "init", "-q", "-b", "main");
  await put(bare, "a.js", "1;\n");
  state = await call("faro.problems.state", { cwd: bare }, paseo);
  assert.deepEqual([state.tools, state.why, state.turns], [[], S.problemsWhy.noTools, 0]);
  assert.deepEqual(await call("faro.problems.run", { cwd: bare, scope: "branch" }, paseo), { ok: false, message: S.problemsWhy.noTools });
  assert.deepEqual(await call("faro.problems.state", { cwd: "relative/dir" }, paseo).then((s) => [s.tools, s.job]), [[], null]);
  // ...and one that has setups in its own files shows each, with where it found it; what it can't run is named.
  const web = await tmp("faro-problems-web-");
  git(web, "init", "-q", "-b", "main");
  await put(web, "tsconfig.json", '{ "compilerOptions": { "strict": true } }');
  await put(web, "eslint.config.js", "export default [];\n");
  await put(web, "package.json", "{}");
  await put(web, "go.mod", "module example.com/app\n\ngo 1.22\n");
  await put(web, "node_modules/.bin/tsc", "");
  await put(web, "node_modules/.bin/tsc.cmd", "");
  state = await call("faro.problems.state", { cwd: web }, paseo);
  assert.deepEqual(state.tools.map((t) => [t.id, t.command, t.source, t.files]).slice(0, 1), [["tsc", "npx --no-install tsc --noEmit --pretty false", "tsconfig.json", false]]);
  assert.ok(state.skipped.some((s) => s.label === "ESLint" && s.why === "node"), "ESLint has a config but isn't in node_modules");
  assert.ok(!state.tools.some((t) => t.id === "eslint"));
  assert.equal(state.why, null);
  const facts = await Srv.problemFacts(web);
  assert.deepEqual([facts.bins, facts.tsconfig?.refs, facts.names.includes("go.mod")], [["tsc"], [], true]);

  // A turn has to be kept for "Last turn".
  assert.deepEqual(await call("faro.problems.run", { cwd: repo, agentId: null, scope: "turn" }, paseo), { ok: false, message: S.problemsWhy.noTurn });
  await change(repo);
  const before = fingerprint(repo);
  const started = await call("faro.problems.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.equal(started.ok, true);
  const second = await call("faro.problems.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual([second.ok, /already/.test(second.message)], [false, true], "one run per folder");
  state = await call("faro.problems.state", { cwd: repo, agentId: "A" }, paseo);
  assert.ok(state.job?.startedAt);
  assert.equal(state.job.scope, "turn");
  assert.ok(["copy-old", "run-old", "copy-new", "run-new", "read"].includes(state.job.step.code));
  await idle(repo);
  state = await call("faro.problems.state", { cwd: repo, agentId: "A" }, paseo);
  const r = state.result;
  assert.deepEqual([r.verdict, r.scope, r.turn, r.freshTotal, r.fixedTotal, r.kept, r.canTell], ["new", "turn", 1, 2, 2, 3, true]);
  assert.deepEqual(keys(r.fresh), ["src/a.js:8 new one", "src/c.js:1 brand new"]);
  assert.deepEqual(keys(r.fixed), ["src/a.js:4 second old", "src/gone.js:1 will be deleted"]);
  assert.deepEqual(r.tools.map((t) => [t.id, t.command, t.source, t.status, t.fresh, t.fixed, t.kept]), [["cfg1", "node checker.js", ".faro/config.json → problems", "compared", 2, 2, 3]]);
  assert.equal(r.base, base.slice(0, 12));
  assert.equal(r.tree, await Lab.treeOf(repo), "the id of the files it ran on, for a later look");
  assert.deepEqual(Srv.latestProblems(repo), r, "the last result for the folder");
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, "plain JSON");
  assert.deepEqual(fingerprint(repo), before, "your folder is as the agent left it");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(gate.size, 0, "the lab's gate is free again");
  assert.equal(Srv.latestProblems(bare), null);

  // Tell the agent: sent now when it is idle, queued behind a running turn, once.
  const told = await call("faro.problems.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([told.ok, told.queued], [true, false]);
  assert.match(sent[0], /src\/a\.js:8 {2}new one\n/);
  assert.match(sent[0], /src\/c\.js:1 {2}brand new\n/);
  assert.ok(!/second old|will be deleted|in b/.test(sent[0]), "only what is new");
  assert.match(sent[0], /2 problems are new/);
  assert.match(sent[0], /Don't touch problems that were already there/);
  status = "running";
  const queued = await call("faro.problems.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([queued.ok, queued.queued], [true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  assert.equal(sent.length, 1, "nothing was sent into a running turn");
  const again = await call("faro.problems.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([again.ok, again.queued, /already queued/.test(again.message)], [true, true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  status = "idle";
  assert.deepEqual(await call("faro.problems.tell", { cwd: bare, agentId: "A" }, paseo), { ok: false, message: "There is no result to send.", queued: false });

  // "Branch" compares with where the branch forked; with nothing new there is nothing to tell.
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "the change");
  await put(repo, "docs.md", "# docs\n");
  const branch = await call("faro.problems.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.equal(branch.ok, true);
  await idle(repo);
  const rec = (await call("faro.problems.state", { cwd: repo }, paseo)).result;
  assert.deepEqual([rec.scope, rec.turn, rec.verdict, rec.freshTotal, rec.canTell], ["branch", null, "clean", 0, false], "the branch forked here: only the notes file changed since");
  assert.deepEqual(await call("faro.problems.tell", { cwd: repo, agentId: "A" }, paseo), { ok: false, message: "This result has nothing to tell the agent.", queued: false });

  // Stop: the tool in progress is killed, its copy removed, and the last result stands.
  assert.deepEqual(await call("faro.problems.stop", { cwd: repo }, paseo), { ok: false, message: "Nothing is running here." });
  await put(repo, ".faro/config.json", CONFIG("node slow.js"));
  await trustRepo(repo);
  const slow = await call("faro.problems.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.equal(slow.ok, true);
  const pid = await waitFor("the tool to start", () => readPid(pidFile));
  const stopped = await call("faro.problems.stop", { cwd: repo }, paseo);
  assert.deepEqual(stopped, { ok: true, message: "Stopping." });
  assert.equal((await call("faro.problems.state", { cwd: repo }, paseo)).job?.stopping ?? true, true);
  await waitFor("the job to end", async () => !(await call("faro.problems.state", { cwd: repo }, paseo)).job);
  await waitFor("the process to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal((await call("faro.problems.state", { cwd: repo }, paseo)).result.verdict, "clean", "a stopped run leaves the last result alone");
  assert.equal(gate.size, 0);

  // The lab's gate is shared: a job in the same repository makes this one wait for its turn.
  const hold = gate.acquire(repo);
  assert.equal(typeof hold, "function");
  const refused = await call("faro.problems.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.deepEqual([refused.ok, /already running/.test(refused.message)], [false, true]);
  hold();

  // dispose stops what is running.
  const last = await call("faro.problems.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.equal(last.ok, true);
  const pid2 = await waitFor("the tool to start again", async () => {
    const p = await readPid(pidFile);
    return p && p !== pid ? p : null;
  });
  wire.dispose();
  await waitFor("the process to be gone", () => !alive(pid2), 10_000);
  await waitFor("the gate to be free", () => gate.size === 0, 15_000);
  assert.deepEqual(await call("faro.problems.run", { cwd: repo, agentId: null, scope: "branch" }, paseo), { ok: false, message: "Faro is restarting." });
  assert.equal((await labCopies(repo)).length, 0);
}

// Only the last result of each of 20 folders is kept.
{
  const { faroState } = await load("/server/state.ts");
  // Dated well ahead of any real run, so what the sections above left is the oldest.
  const rec = (n) => ({ at: new Date(Date.UTC(2099, 11, 1, 10, n)).toISOString(), scope: "branch", turn: null, base: "abc", verdict: "clean", why: "w", secs: 1, tools: [], fresh: [], freshTotal: 0, fixed: [], fixedTotal: 0, kept: 0, tree: `t${n}`, canTell: false });
  for (let i = 0; i < 25; i++) Srv.noteProblems(`/projects/folder-${i}`, rec(i));
  assert.equal(Object.keys(faroState.get("problemsResults")).length, 20);
  assert.equal(Srv.latestProblems("/projects/folder-0"), null, "the oldest are dropped");
  assert.equal(Srv.latestProblems(repoOfWire), null, "...and so are the folders compared before");
  assert.equal(Srv.latestProblems("/projects/folder-24")?.tree, "t24");
  assert.equal(Srv.latestProblems("/projects/folder-10")?.tree, "t10");
  Srv.noteProblems("/projects/folder-24", { ...rec(30), tree: "newer" });
  assert.equal(Srv.latestProblems("/projects/folder-24")?.tree, "newer", "a new result replaces the folder's last");
  assert.equal(Object.keys(faroState.get("problemsResults")).length, 20);
}

for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
console.log("problems: ok");

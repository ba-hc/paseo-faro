import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const C = await load("/shared/cochange.ts");
const SC = await load("/server/cochange.ts");
const SH = await load("/server/hardchecks.ts");
const HC = await load("/shared/hardchecks.ts");
const T = await load("/server/context-tool.ts");

const NOW = 1_800_000_000;
const DAY = 86_400;
/** A history: each entry is the files one commit touched, oldest last (as git log prints it), `daysAgo` apart. */
const history = (commits, step = 3) => commits.map((files, i) => ({ files, t: NOW - i * step * DAY }));
const repeat = (n, files) => Array.from({ length: n }, () => files);

// ── The log, parsed ──
{
  const text = ["", "@@FARO@@aaa@@FARO@@1700000300", "", "src/a.ts", "src/b.ts", "", "@@FARO@@bbb@@FARO@@1700000200", "", "src/a.ts", "", "@@FARO@@ccc@@FARO@@1700000100", ""].join("\n");
  assert.deepEqual(C.parseLog(text), [
    { t: 1700000300, files: ["src/a.ts", "src/b.ts"] },
    { t: 1700000200, files: ["src/a.ts"] },
    { t: 1700000100, files: [] },
  ]);
  assert.deepEqual(C.parseLog(text.replace(/\n/g, "\r\n")).map((c) => c.files.length), [2, 1, 0]);
  assert.deepEqual(C.parseLog(""), []);
  assert.deepEqual(C.parseLog("@@FARO@@x@@FARO@@notanumber\na.ts\n"), []);
}

// ── The index: big commits say nothing ──
{
  const big = Array.from({ length: 31 }, (_, i) => `f${i}.ts`);
  const idx = C.buildIndex([{ files: ["a.ts", "b.ts"], t: 1 }, { files: big, t: 2 }, { files: [], t: 3 }, { files: ["a.ts", "a.ts"], t: 4 }]);
  assert.equal(idx.total, 2, "31 files is a format run; no files is nothing");
  assert.deepEqual(idx.byFile.get("a.ts"), [0, 1]);
  assert.equal(idx.byFile.has("f0.ts"), false);
  assert.equal(C.buildIndex([{ files: big, t: 1 }], 40).total, 1, "the limit is a parameter");
}

// ── Partners: the thresholds, one at a time ──
{
  // schema.ts is in 10 commits. types.ts with it 8 times, client.ts 6, rare.ts 3, half.ts 5; lock and dist always.
  const commits = [];
  for (let i = 0; i < 10; i++) {
    const files = ["src/schema.ts", "package-lock.json", "dist/out.js"];
    if (i < 8) files.push("src/types.ts");
    if (i < 6) files.push("src/client.ts");
    if (i < 3) files.push("src/rare.ts");
    if (i >= 3 && i < 8) files.push("src/half.ts");
    commits.push(files);
  }
  // Other commits keep the repository from being all one thing.
  const idx = C.buildIndex(history([...commits, ...repeat(10, ["docs/a.md"]), ...repeat(2, ["other.ts", "src/types.ts"])]));
  const p = C.partnersOf(idx, "src/schema.ts");
  assert.deepEqual(p.map((x) => [x.partner, x.n, x.of]), [["src/types.ts", 8, 10], ["src/client.ts", 6, 10]], "4+ commits and 60 %: types 80 %, client 60 %; half (50 %) and rare (3) are out; lock and dist are noise");
  assert.equal(p[0].share, 0.8);
  assert.equal(p[0].file, "src/schema.ts");
  // The thresholds are parameters.
  assert.deepEqual(C.partnersOf(idx, "src/schema.ts", { minShare: 0.5 }).map((x) => x.partner), ["src/types.ts", "src/client.ts", "src/half.ts"]);
  assert.deepEqual(C.partnersOf(idx, "src/schema.ts", { minCommits: 2, minShare: 0.3 }).map((x) => x.partner).sort(), ["src/client.ts", "src/half.ts", "src/rare.ts", "src/types.ts"]);
  // A file with too few commits of its own has no partners; an unknown file neither.
  assert.deepEqual(C.partnersOf(idx, "src/rare.ts"), []);
  assert.deepEqual(C.partnersOf(idx, "nope.ts"), []);
  // The diff's own files and files that are gone are left out; so are partners that aren't asked for.
  assert.deepEqual(C.partnersOf(idx, "src/schema.ts", { skip: new Set(["src/types.ts"]) }).map((x) => x.partner), ["src/client.ts"]);
  assert.deepEqual(C.partnersOf(idx, "src/schema.ts", { exists: (f) => f !== "src/types.ts" }).map((x) => x.partner), ["src/client.ts"]);
  assert.deepEqual(C.partnersOf(idx, "src/schema.ts", { only: (f) => f.endsWith("client.ts") }).map((x) => x.partner), ["src/client.ts"]);
  assert.deepEqual(C.partnersOf(idx, "src/schema.ts", { max: 1 }).map((x) => x.partner), ["src/types.ts"]);
  // Lockfiles and generated files have no partners themselves.
  assert.deepEqual(C.partnersOf(idx, "package-lock.json"), []);
  assert.deepEqual(C.partnersOf(idx, "dist/out.js"), []);
  for (const f of ["yarn.lock", "pnpm-lock.yaml", "Cargo.lock", "a/dist/x.js", "build/x.js", "x.min.js", "x.js.map", "a.snap", "gen/__snapshots__/a.snap", "a.generated.ts", "go.sum"]) assert.equal(C.isNoise(f), true, f);
  for (const f of ["src/a.ts", "distance.ts", "lockfile.ts", "docs/guide.md", "README.md"]) assert.equal(C.isNoise(f), false, f);
}

// ── A file in more than 30 % of all commits is a changelog, once there are enough commits to say ──
{
  // 40 commits: CHANGELOG.md in 20 of them (50 %), with a.ts in 10 and b.ts in 10.
  const commits = [];
  for (let i = 0; i < 10; i++) commits.push(["a.ts", "b.ts", "CHANGELOG.md"]);
  for (let i = 0; i < 10; i++) commits.push(["CHANGELOG.md", "x.ts"]);
  for (let i = 0; i < 20; i++) commits.push([`other${i}.ts`]);
  const idx = C.buildIndex(history(commits));
  assert.equal(C.ubiquitous(idx, "CHANGELOG.md"), true);
  assert.equal(C.ubiquitous(idx, "a.ts"), false);
  assert.deepEqual(C.partnersOf(idx, "a.ts").map((x) => x.partner), ["b.ts"], "the changelog is left out");
  assert.deepEqual(C.partnersOf(idx, "CHANGELOG.md"), [], "and has none of its own");
  // In a ten-commit repository 9 commits is not "most of the history": the floor is 12 commits.
  const small = C.buildIndex(history(repeat(9, ["a.ts", "b.ts"]).concat([["c.ts"]])));
  assert.equal(C.ubiquitous(small, "b.ts"), false);
  assert.deepEqual(C.partnersOf(small, "a.ts").map((x) => [x.partner, x.n, x.of]), [["b.ts", 9, 9]]);
}

// ── Recent history counts more, for the order only ──
{
  // a.ts is in 10 commits (newest first). new.ts went with it in the newest 7, old.ts in the oldest 8.
  const commits = [];
  for (let i = 0; i < 10; i++) commits.push(["a.ts", ...(i <= 6 ? ["new.ts"] : []), ...(i >= 2 ? ["old.ts"] : [])]);
  const idx = C.buildIndex(history(commits, 40));
  assert.deepEqual(C.partnersOf(idx, "a.ts").map((x) => x.partner), ["old.ts", "new.ts"], "more commits first with no weighting");
  const weighted = C.partnersOf(idx, "a.ts", { halfLifeDays: 90, now: NOW });
  assert.deepEqual(weighted.map((x) => x.partner), ["new.ts", "old.ts"], "recent first with a half-life");
  assert.deepEqual(weighted.map((x) => [x.n, x.of]), [[7, 10], [8, 10]], "the numbers shown stay plain counts");
}

// ── The group of notes a branch shows ──
{
  const commits = [];
  for (let i = 0; i < 10; i++) commits.push(["src/api/schema.ts", "src/api/types.ts", ...(i < 6 ? ["docs/api.md"] : [])]);
  for (let i = 0; i < 10; i++) commits.push(["src/ui/panel.ts", "src/ui/panel.css", "src/ui/theme.ts"]);
  for (let i = 0; i < 8; i++) commits.push(["src/ui/panel.ts", "src/api/types.ts"]);
  for (let i = 0; i < 80; i++) commits.push([`misc${i}.ts`]);
  const idx = C.buildIndex(history(commits));
  // schema.ts changed alone: types.ts (10 of 10) and docs/api.md (6 of 10) usually go with it.
  const notes = C.coChange(idx, ["src/api/schema.ts"]);
  assert.deepEqual(notes.map((n) => [n.file, n.partner, n.n, n.of]), [["src/api/schema.ts", "src/api/types.ts", 10, 10], ["src/api/schema.ts", "docs/api.md", 6, 10]]);
  assert.equal(C.coChangeLine(notes[0]), "src/api/schema.ts usually changes with src/api/types.ts (10 of 10 times)");
  // Touching the partner too leaves nothing to say about it; other files of the diff count as touched.
  assert.deepEqual(C.coChange(idx, ["src/api/schema.ts", "src/api/types.ts"]).map((n) => n.partner), ["docs/api.md"]);
  assert.deepEqual(C.coChange(idx, ["src/api/schema.ts"], { skip: new Set(["src/api/types.ts", "docs/api.md"]) }), []);
  // panel.ts is in 18 commits: panel.css goes with it in 10, 56 %: under 60 %.
  assert.deepEqual(C.coChange(idx, ["src/ui/panel.ts"]), []);
}
{
  const commits = [];
  for (let i = 0; i < 10; i++) commits.push(["src/a.ts", "src/types.ts"]);
  for (let i = 0; i < 8; i++) commits.push(["src/b.ts", "src/types.ts"]);
  for (let i = 0; i < 9; i++) commits.push(["src/c.ts", "src/types.ts", "src/c.test.ts"]);
  for (let i = 0; i < 80; i++) commits.push([`misc${i}.ts`]);
  const idx = C.buildIndex(history(commits));
  const notes = C.coChange(idx, ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.deepEqual(notes.map((n) => [n.partner, n.file]), [["src/types.ts", "src/a.ts"], ["src/c.test.ts", "src/c.ts"]], "one line per partner; the best match speaks for it");
  // At most six lines: main.ts changes with eight files every time.
  const many = repeat(5, ["main.ts", ...Array.from({ length: 8 }, (_, i) => `part${i}.ts`)]);
  for (let i = 0; i < 20; i++) many.push([`m${i}.ts`]);
  assert.equal(C.coChange(C.buildIndex(history(many)), ["main.ts"]).length, 6);
  assert.equal(C.coChange(C.buildIndex(history(many)), ["main.ts"], { max: 3 }).length, 3);
}

// ── Tests that likely cover a file ──
{
  assert.equal(C.stemOf("src/api/schema.ts"), "schema");
  assert.equal(C.stemOf("tests/schema.test.ts"), "schema");
  assert.equal(C.stemOf("src/schema.spec.tsx"), "schema");
  assert.equal(C.stemOf("tests/test_schema.py"), "schema");
  assert.equal(C.stemOf("pkg/schema_test.go"), "schema");
  assert.equal(C.stemOf("src/SchemaTest.java"), "schema");
  assert.equal(C.stemOf("src/Schema-Util.ts"), "schemautil");
  const tracked = ["src/schema.ts", "tests/schema.test.ts", "tests/test_schema.py", "src/other.test.ts", "tests/schemas.test.ts", "src/__tests__/schema.ts", "docs/schema.md"];
  assert.deepEqual(C.sameStemTests("src/schema.ts", tracked), ["tests/schema.test.ts", "tests/test_schema.py", "src/__tests__/schema.ts"]);
  assert.deepEqual(C.sameStemTests("tests/schema.test.ts", tracked), [], "a test file has no tests of its own");
  assert.deepEqual(C.sameStemTests("a.ts", ["tests/a.test.ts"]), [], "a stem of one or two letters says nothing");
  assert.equal(C.sameStemTests("src/schema.ts", tracked, 1).length, 1);
}

// ── What the tool says: plain text, at most 2,500 characters ──
{
  assert.equal(C.ago(NOW - 60, NOW), "just now");
  assert.equal(C.ago(NOW - 5 * 3600, NOW), "5 hours ago");
  assert.equal(C.ago(NOW - DAY, NOW), "1 day ago");
  assert.equal(C.ago(NOW - 3 * DAY, NOW), "3 days ago");
  assert.equal(C.ago(NOW - 70 * DAY, NOW), "2 months ago");
  assert.equal(C.ago(NOW - 800 * DAY, NOW), "2 years ago");
  const entry = { path: "src/schema.ts", known: true, partners: [{ partner: "src/types.ts", n: 8, of: 10 }, { partner: "docs/api.md", n: 6, of: 10 }], tests: ["tests/schema.test.ts"], commits: [{ subject: "Fix the default", ago: "3 days ago" }, { subject: "Add schema", ago: "2 months ago" }], recent: 4 };
  const text = C.contextText([entry]);
  assert.equal(text, ["src/schema.ts", "  Usually changes with: src/types.ts (80%, 8 of 10), docs/api.md (60%, 6 of 10)", "  Tests that likely cover it: tests/schema.test.ts", '  Last commits: "Fix the default" (3 days ago); "Add schema" (2 months ago)', "  Commits in the last 90 days: 4"].join("\n"));
  assert.ok(!C.contextText([{ ...entry, path: "tests/schema.test.ts" }]).includes("Tests that likely cover it"), "a test file has no tests of its own to name");
  const none = C.contextText([{ path: "new.ts", known: false, partners: [], tests: [], commits: [], recent: null }]);
  assert.match(none, /No history for this path/);
  assert.match(none, /Usually changes with: nothing in particular/);
  assert.match(none, /Tests that likely cover it: none found/);
  const big = C.contextText(Array.from({ length: 8 }, (_, i) => ({ ...entry, path: `src/${"long/".repeat(20)}file${i}.ts`, commits: Array.from({ length: 3 }, (_, k) => ({ subject: "x".repeat(200) + k, ago: "1 day ago" })), partners: Array.from({ length: 5 }, (_, k) => ({ partner: `src/${"dir/".repeat(10)}partner${k}.ts`, n: 8, of: 10 })), tests: ["t/".repeat(30) + "a.test.ts"] })));
  assert.ok(big.length <= C.CONTEXT_MAX, `${big.length} characters`);
  assert.match(big, /\(cut to fit\)$/);
}

// ── A real repository: ten commits, a format run, a branch that edits one file ──
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
if (hasGit) {
  const dir = await mkdtemp(join(tmpdir(), "faro-co-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
  const put = async (path, text) => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  try {
    g("init", "-q", "-b", "main");
    for (let i = 1; i <= 10; i++) {
      await put("src/api/schema.ts", `export const schema = ${i};\n`);
      if (i <= 8) await put("src/api/types.ts", `export type T = ${i};\n`);
      if (i % 2 === 0) await put("tests/schema.test.ts", `// test ${i}\n`);
      if (i <= 2) await put("src/other.ts", `// other ${i}\n`);
      if (i === 5) {
        // A format run touches everything and says nothing about what goes together.
        for (let k = 0; k < 35; k++) await put(`src/gen/f${k}.ts`, `// formatted ${k}\n`);
        await put("src/api/schema.ts", `export const schema = ${i};\n// formatted\n`);
        await put("src/api/types.ts", `export type T = ${i};\n// formatted\n`);
      }
      g("add", "-A");
      g("commit", "-q", "-m", `Commit ${i}: ${i % 2 ? "change the schema" : "schema and tests"}`);
    }
    SC.resetCoHistory();
    const h = await SC.readCoHistory(dir);
    assert.ok(h, "history is read");
    assert.equal(h.index.total, 9, "ten commits, and the format run is left out");
    assert.equal(h.head, g("rev-parse", "HEAD").trim());
    assert.ok(h.tracked.includes("src/api/schema.ts") && h.tracked.includes("tests/schema.test.ts"));
    const partners = C.partnersOf(h.index, "src/api/schema.ts", { exists: (p) => h.tracked.includes(p) });
    assert.deepEqual(partners.map((p) => [p.partner, p.n, p.of]), [["src/api/types.ts", 7, 9]], "9 commits count; types.ts is in 7 of them; the tests in 5 of 9 is under 60 %");
    // The same HEAD is read once; a new commit is another read.
    assert.equal(await SC.readCoHistory(dir), h, "cached per HEAD");
    // A branch that edits the schema and not the types: the hard checks say so. Edited in the working tree, not yet committed.
    await put("src/api/schema.ts", "export const schema = 11;\n");
    SH.resetHardChecks();
    const checks = await SH.readHardChecks(dir, { fresh: true });
    assert.deepEqual(checks.coChange.map((n) => [n.file, n.partner, n.n, n.of]), [["src/api/schema.ts", "src/api/types.ts", 7, 9]]);
    assert.equal(C.coChangeLine(checks.coChange[0]), "src/api/schema.ts usually changes with src/api/types.ts (7 of 9 times)");
    // Touching the partner too: nothing to say. Deleting it: it no longer exists, so nothing either.
    await put("src/api/types.ts", "export type T = 99;\n");
    assert.deepEqual((await SH.readHardChecks(dir, { fresh: true })).coChange, []);
    g("checkout", "-q", "--", "src/api/types.ts");
    g("rm", "-q", "-f", "src/api/types.ts");
    g("commit", "-q", "-m", "Drop the types");
    await put("src/api/schema.ts", "export const schema = 12;\n");
    const gone = await SH.readHardChecks(dir, { fresh: true });
    assert.deepEqual(gone.coChange, [], "a partner that is gone is not suggested");
    assert.notEqual(await SC.readCoHistory(dir), h, "a new commit is a new history");
    // The tool, on a few paths: partners, tests, last commits, busy-ness; and paths it can't help with.
    g("checkout", "-q", "--", ".");
    g("reset", "-q", "--hard", "HEAD~1");
    const text = await T.contextFor(dir, ["src/api/schema.ts", "nope/missing.ts", "../outside.ts", join(dir, "src", "api", "types.ts")]);
    assert.ok(text.length <= C.CONTEXT_MAX);
    const blocks = text.split("\n\n");
    assert.equal(blocks.length, 4);
    assert.match(blocks[0], /^src\/api\/schema\.ts\n/);
    assert.match(blocks[0], /Usually changes with: src\/api\/types\.ts \(78%, 7 of 9\)/);
    assert.match(blocks[0], /Tests that likely cover it: tests\/schema\.test\.ts/);
    assert.match(blocks[0], /Last commits: "Commit 10: schema and tests" \(just now\); "Commit 9: change the schema" \(just now\)/);
    assert.match(blocks[0], /Commits in the last 90 days: 10/);
    assert.match(blocks[1], /^nope\/missing\.ts\n  No history for this path/);
    assert.match(blocks[2], /^\.\.\/outside\.ts\n  No history for this path/);
    assert.match(blocks[3], /^src\/api\/types\.ts\n/, "an absolute path inside the project is read as its relative path");
    assert.match(blocks[3], /Usually changes with: src\/api\/schema\.ts \(100%, 7 of 7\)/);
    // The path as the project knows it.
    assert.equal(T.projectPath("src\\api\\schema.ts", dir), "src/api/schema.ts");
    assert.equal(T.projectPath("./src/a.ts", dir), "src/a.ts");
    assert.equal(T.projectPath(join(dir, "a.ts"), dir), "a.ts");
    for (const bad of ["../a.ts", "a/../../b.ts", "/etc/passwd", "C:/Windows/x", ""]) assert.equal(T.projectPath(bad, dir), null, bad);
    // The tool itself: its name, its limits, one call.
    assert.equal(T.contextTool.name, "faro_context");
    assert.equal(T.contextTool.input.safeParse({ paths: [] }).success, false);
    assert.equal(T.contextTool.input.safeParse({ paths: Array.from({ length: 9 }, () => "a.ts") }).success, false);
    assert.equal(T.contextTool.input.safeParse({ paths: Array.from({ length: 8 }, () => "a.ts") }).success, true);
    const result = await T.contextTool.execute({ paths: ["src/api/schema.ts"] }, { agent: { cwd: dir } });
    assert.match(result.text, /Usually changes with/);
    assert.ok(!result.isError);
    assert.match(T.CONTEXT_NOTE, /^- `faro_context` says which files usually change with a file/);
    // A folder that isn't a repository: no history, no error.
    const plain = await mkdtemp(join(tmpdir(), "faro-plain-"));
    try {
      assert.match(await T.contextFor(plain, ["a.ts"]), /No history for this path/);
      assert.equal(await SC.readCoHistory(plain), null);
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── The cache keeps about twenty commits, least recently used out ──
{
  SC.resetCoHistory();
  let logs = 0;
  const head = (i) => String(i).padStart(40, "0");
  let at = 1;
  const run = async (_cwd, args) => {
    if (args[0] === "rev-parse") return `${head(at)}\n`;
    if (args[0] === "log") {
      logs++;
      return "@@FARO@@x@@FARO@@1700000000\n\na.ts\n";
    }
    if (args[0] === "ls-files") return "a.ts\0";
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  for (at = 1; at <= 22; at++) await SC.readCoHistory("/r", run);
  assert.equal(logs, 22);
  at = 22;
  await SC.readCoHistory("/r", run);
  assert.equal(logs, 22, "the latest is still there");
  at = 5;
  await SC.readCoHistory("/r", run);
  assert.equal(logs, 22, "the 5th is among the last twenty");
  at = 1;
  await SC.readCoHistory("/r", run);
  assert.equal(logs, 23, "the first was pushed out");
  // A failing log isn't remembered: the next read tries again. A repository with no commit has no history.
  SC.resetCoHistory();
  let fail = true;
  const flaky = async (_c, args) => {
    if (args[0] === "rev-parse") return `${head(9)}\n`;
    if (args[0] === "log" && fail) throw new Error("boom");
    return args[0] === "log" ? "@@FARO@@x@@FARO@@1700000000\n\na.ts\n" : "";
  };
  assert.equal(await SC.readCoHistory("/r", flaky), null);
  fail = false;
  assert.ok(await SC.readCoHistory("/r", flaky));
  assert.equal(await SC.readCoHistory("/r", async () => { throw new Error("fatal: not a git repository"); }), null);
  assert.equal(await SC.readCoHistory("/r", async () => "HEAD\n"), null);
  // A big monorepo whose log overflows git's buffer is read again with fewer commits.
  SC.resetCoHistory();
  const sizes = [];
  const overflow = async (_c, args) => {
    if (args[0] === "rev-parse") return `${head(7)}\n`;
    if (args[0] === "log") {
      sizes.push(args[args.indexOf("-n") + 1]);
      if (sizes.length === 1) throw new Error("stdout maxBuffer length exceeded");
      return "@@FARO@@x@@FARO@@1700000000\n\na.ts\n";
    }
    throw new Error("no ls-files");
  };
  const small = await SC.readCoHistory("/r", overflow);
  assert.deepEqual(sizes, ["500", "150"]);
  assert.equal(small.tracked, null, "a failing file list is no list, not an error");
  SC.resetCoHistory();
}

console.log("cochange: all passed");

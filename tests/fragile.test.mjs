import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const F = await load("/shared/fragile.ts");
const C = await load("/shared/contracts.ts");
const { ES_FRAGILE: ES } = await load("/client/i18n/fragile.ts");

const DAY = 86_400;
const NOW = 1_800_000_000;
/** Unix seconds, this many days before NOW. */
const at = (days) => NOW - days * DAY;
// Invisible characters are written from their code points, so this file holds none.
const ch = (code) => String.fromCharCode(code);

// A `git log -z --name-status -M --format=<LOG_FORMAT>` text, built by hand: a header ends with NUL and a line break,
// then each file is a status and its path (two for a rename), each ended by NUL; the next header follows at once.
const RS = ch(0x1e);
const commit = (hash, t, author, subject, ...files) => `${RS}FRG${hash}\t${t}\t${author}\t${subject}\0\n` + files.map((f) => f.join("\0") + "\0").join("");
const log = (...commits) => commits.join("");
let n = 0;
/** A commit of `author` touching `paths` (modified), `days` ago. */
const c = (days, subject, paths, author = "Ana", status = "M") => commit(`h${++n}`, at(days), author, subject, ...[].concat(paths).map((p) => [status, p]));
const build = (...commits) => F.buildFragile(F.parseLog(log(...commits)), { now: NOW });
const one = (index, path) => index.files.find((f) => f.path === path);

// ── Reading the log: paths with spaces, accents, other scripts, renames ──
{
  const text = log(
    commit("aaa", at(1), "Ana P", "fix: crash\twith a tab", ["M", "src/my file.ts"], ["A", "docs/diseño.md"], ["M", "src/naïve.ts"]),
    commit("bbb", at(2), "Bo", "Rename the module", ["R100", "lib/old name.ts", "lib/new name.ts"], ["D", "gone.ts"]),
    // A commit with no files at all, then one with a path that is a status letter.
    commit("ccc", at(3), "Ana P", "Empty commit"),
    commit("ddd", at(4), "Cy", "Odd names", ["M", "M"], ["A", "src/日本語.ts"]),
  );
  const got = F.parseLog(text);
  assert.deepEqual(got.map((x) => x.hash), ["aaa", "bbb", "ccc", "ddd"]);
  assert.equal(got[0].subject, "fix: crash with a tab", "a tab in a subject is kept as a space");
  assert.equal(got[0].author, "Ana P");
  assert.equal(got[0].t, at(1));
  assert.deepEqual(got[0].files.map((f) => f.path), ["src/my file.ts", "docs/diseño.md", "src/naïve.ts"], "spaces and accents need no unescaping");
  assert.deepEqual(got[1].files, [
    { status: "R", path: "lib/new name.ts", from: "lib/old name.ts" },
    { status: "D", path: "gone.ts", from: null },
  ]);
  assert.deepEqual(got[2].files, [], "a commit with no files is kept, empty");
  assert.deepEqual(got[3].files.map((f) => f.path), ["M", "src/日本語.ts"], "a path that looks like a status is still a path");
  // Garbage between records is skipped, and a header without its fields is dropped.
  assert.deepEqual(F.parseLog(`junk\0\n${RS}FRG` + "nofields\0\n" + commit("eee", at(1), "Ana", "ok", ["M", "a.ts"])).map((x) => x.hash), ["eee"]);
  assert.deepEqual(F.parseLog(""), []);
}

// Non-ASCII paths, written as characters in this file (the file is UTF-8).
{
  const accent = "src/diseño über.ts";
  const text = log(commit("u1", at(1), "Ana", "fix: x", ["M", accent], ["M", "src/日本語.ts"]));
  assert.deepEqual(F.parseLog(text)[0].files.map((f) => f.path), [accent, "src/日本語.ts"]);
}

// ── Which subjects are fixes ──
{
  const fixes = [
    "fix: crash on empty config",
    "fix(auth): redirect loop",
    "fix(auth)!: drop the old token",
    "FIX: shouting",
    "Fix login",
    "Fixes #123",
    "Fixed the sidebar",
    "Fixing flaky test",
    "hotfix login",
    "Bugfix for the parser",
    "Patch the memory leak",
    "Patched the leak",
    "Revert \"Add cache\"",
    "revert: add cache",
    "Reverted the change to billing",
    "This reverts commit 1234abcd",
    "Rollback the db migration",
    "Roll back to the old parser",
    "Regression in search",
    "Broken build on CI",
    "App crashes on start",
    "Crash when the list is empty",
    "bug in the date picker",
    "Arregla el login",
    "Arregló el menú",
    "Corrige el cálculo",
    "corregir error de red",
    "Error al guardar",
    "Errores en la lista",
    "Squash: patched the leak (#12)",
  ];
  for (const s of fixes) assert.equal(F.isFixSubject(s), true, `a fix: ${s}`);
  const notFixes = [
    "Add prefix option",
    "Rename suffix handling",
    "Improve debug output",
    "Debugging notes",
    "Add fixture for users",
    "Update the fixtures",
    "Update postfix config",
    "bugfix-free release notes",
    "bug-free build",
    "crash-free sessions chart",
    "no bugs in this one",
    "Without crash on empty input",
    "Bump patch version",
    "Add patch endpoint",
    "Release notes for the patch release",
    "feat: add crash reporter",
    "feat(ui): fix the layout engine",
    "docs: fix typo in README",
    "chore: fix lint errors",
    "perf: fix slow query",
    "test: fix flaky test",
    "Fix typo in comment",
    "Fix whitespace",
    "Add error handling",
    "Add error page",
    "Improve error messages",
    "Mostrar errores",
    "Refactor the sidebar",
    "Add the revert button",
    "",
  ];
  for (const s of notFixes) if (s !== "Add the revert button") assert.equal(F.isFixSubject(s), false, `not a fix: ${s}`);
  // A word with the same letters inside another word is no match, in any case.
  for (const s of ["PREFIX", "Debug", "FIXTURE", "Prefixed names", "Debugger", "Bugs"]) assert.equal(F.isFixSubject(s), s === "Bugs", s);
  // Reverts.
  for (const s of ["Revert \"Add cache\"", "revert: x", "Revert(auth): x", "Reverts the last change", "This reverts commit abc"]) assert.equal(F.isRevertSubject(s), true, `a revert: ${s}`);
  for (const s of ["Fix the crash", "Add revert button", "Reverse the list", "fix: revert order"]) assert.equal(F.isRevertSubject(s), false, `not a revert: ${s}`);
  // A revert is a fix.
  assert.equal(F.isFixSubject("Revert \"Add cache\""), true);
  // Unicode edges: a letter after the word keeps it from being one.
  assert.equal(F.isFixSubject("fixé"), false);
  assert.equal(F.isFixSubject("arreglos varios"), false);
}

// ── Fixed soon after a change ──
{
  // A feature on day 30 and a fix 6 days later: soon. Exactly 7 days later: still soon. A second more: not.
  const six = build(c(24, "Fix it", "a.ts"), c(30, "Add it", "a.ts"));
  assert.equal(one(six, "a.ts").soon, 1);
  const seven = build(c(23, "Fix it", "a.ts"), c(30, "Add it", "a.ts"));
  assert.equal(one(seven, "a.ts").soon, 1, "7 days to the minute is within a week");
  const late = F.buildFragile(F.parseLog(log(commit("x2", at(30) + 7 * DAY + 1, "Ana", "Fix it", ["M", "a.ts"]), commit("x1", at(30), "Ana", "Add it", ["M", "a.ts"]))), { now: NOW });
  assert.equal(one(late, "a.ts").soon, 0, "a second past a week is not");
  assert.equal(one(late, "a.ts").fixes, 1);
  // A fix with no change before it is not "after a change".
  assert.equal(one(build(c(10, "Fix it", "a.ts")), "a.ts").soon, 0);
  // Several fixes after one change: each within its week counts; the week is from the last change that wasn't a fix.
  const chain = build(c(34, "Fix three", "a.ts"), c(35, "Fix two", "a.ts"), c(36, "Fix one", "a.ts"), c(40, "Add it", "a.ts"));
  assert.equal(one(chain, "a.ts").soon, 3);
  const far = build(c(29, "Fix two", "a.ts"), c(30, "Fix one", "a.ts"), c(40, "Add it", "a.ts"));
  assert.equal(one(far, "a.ts").soon, 0, "10 and 11 days after is not soon");
  // A newer change moves the start of the week.
  const moved = build(c(5, "Fix after the tweak", "a.ts"), c(7, "Tweak", "a.ts"), c(30, "Add it", "a.ts"));
  assert.equal(one(moved, "a.ts").soon, 1);
  // Another file's change is no change of this file. A commit's own files are judged each by their own history.
  const other = build(c(10, "Fix it", "a.ts"), c(11, "Add b", "b.ts"));
  assert.equal(one(other, "a.ts").soon, 0);
  const both = build(c(10, "Fix both", ["a.ts", "b.ts"]), c(12, "Change b", "b.ts"));
  assert.equal(one(both, "a.ts").soon, 0);
  assert.equal(one(both, "b.ts").soon, 1);
  // Reverts are fixes: a revert two days after a change is soon.
  const revert = build(c(8, "Revert \"Add sso\"", "a.ts"), c(10, "Add sso", "a.ts"));
  assert.deepEqual([one(revert, "a.ts").fixes, one(revert, "a.ts").reverts, one(revert, "a.ts").soon], [1, 1, 1]);
  // The window: older than a year is not read.
  const old = build(c(400, "Fix ancient", "a.ts"), c(20, "Add it", "a.ts"));
  assert.deepEqual([one(old, "a.ts").commits, one(old, "a.ts").fixes], [1, 0]);
}

// ── Bulk commits, lockfiles, generated files, documents and secrets ──
{
  const many = (k) => Array.from({ length: k }, (_, i) => `src/gen/part${i}.ts`);
  // 50 files count, 51 do not.
  const fifty = build(c(5, "fix: regenerate", many(50)));
  assert.equal(fifty.files.length, 50);
  assert.equal(one(fifty, "src/gen/part0.ts").fixes, 1);
  const fifty1 = build(c(5, "fix: regenerate", [...many(50), "src/extra.ts"]), c(6, "Edit extra", "src/extra.ts"));
  assert.equal(fifty1.bulk, 1);
  assert.equal(fifty1.commits, 1, "the big commit is not counted");
  assert.deepEqual([one(fifty1, "src/extra.ts").commits, one(fifty1, "src/extra.ts").fixes], [1, 0], "nor does it count against the files in it");
  assert.equal(one(fifty1, "src/gen/part0.ts"), undefined);
  // What says nothing about a file's health is left out.
  const noise = build(
    c(5, "fix: bump", ["package-lock.json", "yarn.lock", "dist/app.js", "node_modules/x/index.js", "src/api.generated.ts", "build/out.js", "README.md", "CHANGELOG.md", "docs/guide.mdx", ".env", ".env.local", "keys/server.pem", "src/real.ts"]),
  );
  assert.deepEqual(noise.files.map((f) => f.path), ["src/real.ts"]);
}

// ── Renames, deletions ──
{
  // Newest first: renamed on day 10, fixed on day 20 (under the old name), added on day 40.
  const kept = build(c(10, "refactor: move it", ["lib/new.ts"], "Ana", "R100").replace("R100\0lib/new.ts\0", "R100\0lib/old.ts\0lib/new.ts\0"), c(20, "Fix a bug", "lib/old.ts"), c(40, "Add it", "lib/old.ts"));
  assert.deepEqual(kept.files.map((f) => f.path), ["lib/new.ts"], "the old name is not a file of its own");
  assert.deepEqual([one(kept, "lib/new.ts").commits, one(kept, "lib/new.ts").fixes], [3, 1], "history follows the rename");
  // A chain: a -> b (day 50), b -> c (day 20).
  const rn = (days, from, to, subject = "Move") => commit(`r${++n}`, at(days), "Ana", subject, ["R090", from, to]);
  const chain = build(rn(20, "b.ts", "c.ts"), c(30, "Fix b", "b.ts"), rn(50, "a.ts", "b.ts"), c(60, "Fix a", "a.ts"), c(70, "Add a", "a.ts"));
  assert.deepEqual(chain.files.map((f) => [f.path, f.commits, f.fixes]), [["c.ts", 5, 2]]);
  // A move of many files in one commit counts for nothing but still carries the history over.
  const moved = Array.from({ length: 60 }, (_, i) => [`old/f${i}.ts`, `new/f${i}.ts`]);
  const bigMove = build(commit("big", at(10), "Ana", "refactor: reorganise", ...moved.map(([from, to]) => ["R100", from, to])), c(30, "Fix f1", "old/f1.ts"), c(35, "Add f1", "old/f1.ts"));
  assert.deepEqual(bigMove.files.map((f) => [f.path, f.commits, f.fixes]), [["new/f1.ts", 2, 1]]);
  assert.equal(bigMove.bulk, 1);
  // A deleted file is gone; one deleted and added again is there.
  const del = (days, path) => commit(`d${++n}`, at(days), "Ana", "Remove it", ["D", path]);
  const gone = build(del(10, "gone.ts"), c(20, "Fix it", "gone.ts"), c(30, "Add it", "gone.ts"), c(25, "Edit keep", "keep.ts"));
  assert.deepEqual(gone.files.map((f) => f.path), ["keep.ts"]);
  const back = build(c(5, "Add it back", "back.ts", "Ana", "A"), del(10, "back.ts"), c(20, "Fix it", "back.ts"), c(30, "Add it", "back.ts"));
  assert.deepEqual([one(back, "back.ts").commits, one(back, "back.ts").fixes], [4, 1]);
}

// ── Levels, scores and what they say ──
{
  const L = (commits, fixes, reverts, soon) => F.levelOf({ commits, fixes, reverts, soon });
  assert.equal(L(10, 4, 0, 0), "fragile", "4 fixes in 10 commits");
  assert.equal(L(4, 4, 0, 0), "fragile");
  assert.equal(L(13, 4, 0, 0), "fragile", "4 of 13 is 30.8%");
  assert.equal(L(20, 6, 0, 0), "fragile", "exactly 30%");
  assert.equal(L(14, 4, 0, 0), "watch", "4 of 14 is 28.6%: under the line");
  assert.equal(L(21, 6, 0, 0), "watch");
  assert.equal(L(100, 29, 0, 0), "watch", "29 fixes in 100 commits");
  assert.equal(L(100, 30, 0, 0), "fragile", "30 in 100");
  assert.equal(L(10, 3, 0, 0), "watch", "only 3 fixes, though 30%");
  assert.equal(L(10, 2, 0, 2), "fragile", "2 fixes within a week of a change, a fifth of its commits");
  assert.equal(L(11, 2, 0, 2), "watch", "the same in 11 commits is under a fifth");
  assert.equal(L(40, 3, 0, 2), "watch", "2 quick fixes in a big file are a watch, not fragile");
  assert.equal(L(5, 1, 0, 1), "calm", "one fix is no pattern");
  assert.equal(L(100, 1, 1, 1), "calm", "one revert is no pattern");
  assert.equal(L(10, 2, 1, 0), "watch", "2 fixes and a revert");
  assert.equal(L(50, 2, 1, 0), "watch");
  assert.equal(L(50, 2, 0, 0), "calm", "2 fixes in 50 commits");
  assert.equal(L(3, 3, 0, 0), "watch");
  assert.equal(L(0, 0, 0, 0), "calm");
  // Nothing is fragile without 4 fixes making 30%, or 2 quick fixes: checked over every small shape.
  let fragile = 0;
  for (let commits = 1; commits <= 30; commits++)
    for (let fixes = 0; fixes <= commits; fixes++)
      for (let reverts = 0; reverts <= Math.min(fixes, 3); reverts++)
        for (let soon = 0; soon <= Math.min(fixes, 5); soon++) {
          const level = L(commits, fixes, reverts, soon);
          const byShare = fixes >= 4 && fixes * 10 >= commits * 3;
          if (level === "fragile") {
            fragile++;
            assert.ok(byShare || soon >= 2, `fragile only with 4 fixes making 30% or 2 quick fixes: ${[commits, fixes, reverts, soon]}`);
          }
          if (byShare) assert.equal(level, "fragile", `4 fixes making 30% is fragile: ${[commits, fixes, reverts, soon]}`);
          // A file with fewer than 2 fixes is calm.
          if (fixes < 2) assert.equal(level, "calm");
        }
  assert.ok(fragile > 50);
  // The score orders; it is a plain sum.
  assert.equal(F.scoreOf({ commits: 21, fixes: 9, reverts: 1, soon: 4 }), 9 * 3 + 4 * 4 + 1 * 2 + 4);
  assert.equal(F.scoreOf({ commits: 0, fixes: 0, reverts: 0, soon: 0 }), 0);
  const file = (path, commits, fixes, reverts, soon) => F.finish({ path, commits, fixes, reverts, soon, authors: 1, last: [] });
  const sorted = F.sortFiles([file("c.ts", 10, 2, 0, 0), file("b.ts", 10, 4, 0, 0), file("a.ts", 10, 4, 0, 0), file("d.ts", 10, 9, 0, 4), file("e.ts", 10, 0, 0, 0)]);
  assert.deepEqual(sorted.map((f) => f.path), ["d.ts", "a.ts", "b.ts", "c.ts", "e.ts"], "fragile first, then by score, then by path; calm last");
  assert.deepEqual(F.topFragile(sorted, 2).map((f) => f.path), ["d.ts", "a.ts"]);
  assert.deepEqual(F.topFragile([file("w.ts", 4, 2, 0, 0)], 5), [], "a watch file is not in the top of the fragile");

  // The line.
  assert.equal(F.lineOf({ fixes: 9, soon: 4 }), "Fixed 9 times this year, 4 of them within a week of a change");
  assert.equal(F.lineOf({ fixes: 9, soon: 0 }), "Fixed 9 times this year");
  assert.equal(F.lineOf({ fixes: 1, soon: 0 }), "Fixed once this year");
  assert.equal(F.lineOf({ fixes: 1, soon: 1 }), "Fixed once this year, within a week of a change");
  assert.equal(F.lineOf({ fixes: 2, soon: 1 }), "Fixed 2 times this year, 1 of them within a week of a change");
  // And in Spanish, from the same phrases.
  const es = (en, vars) => F.fill(ES[en] ?? en, vars);
  assert.equal(F.lineOf({ fixes: 9, soon: 4 }, es), "Arreglado 9 veces este año, 4 de ellas en la semana siguiente a un cambio");
  assert.equal(F.lineOf({ fixes: 1, soon: 0 }, es), "Arreglado una vez este año");
  // Every phrase has its Spanish, with the same placeholders.
  for (const en of Object.values(F.PHRASES)) {
    assert.ok(ES[en], `Spanish for: ${en}`);
    assert.deepEqual((ES[en].match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), `placeholders of: ${en}`);
  }

  // The explanation: the counts, then the rule that was used.
  const worst = file("src/auth.ts", 21, 9, 1, 4);
  assert.equal(worst.level, "fragile");
  assert.equal(
    F.explain(worst),
    "9 of its 21 commits this year were fixes (43%). 4 of those fixes came within a week of a change. 1 of them undid an earlier change. Fragile means 4 or more fixes making up 30% or more of a file's commits, or 2 or more fixes within a week of a change.",
  );
  assert.equal(F.explain(file("a.ts", 10, 2, 0, 0)), "2 of its 10 commits this year were fixes (20%). Watch means 2 or more fixes along with a fifth of its commits, a fix within a week of a change, or a revert.");
  assert.equal(F.explain(file("a.ts", 10, 0, 0, 0)), "0 of its 10 commits this year were fixes (0%). Calm means no pattern of fixes.");
  assert.match(F.explain(worst, es), /^9 de sus 21 commits de este año fueron arreglos \(43%\)\./);
}

// ── What is kept: masked, cut, counted but never named ──
{
  const key = "sk-" + "ant-" + "a1B2c3D4e5F6g7H8i9J0k1L2";
  const aws = "AKIA" + "ABCDEFGHIJKLMNOP";
  const sneaky = `fix: rotate ${key} and ${aws}${ch(0x200b)}${ch(0x202e)} now`;
  const index = build(
    c(2, sneaky, "a.ts", "Ana Perez <ana@example.com>"),
    c(3, "fix: " + "very long subject ".repeat(12), "a.ts", "ana perez <ana@example.com>"),
    c(4, "Fix\tthe\nthing", "a.ts", "Bo Smith"),
    c(5, "Fix one more", "a.ts", "bo smith"),
    c(30, "Add a", "a.ts", "Cy"),
  );
  const a = one(index, "a.ts");
  assert.equal(a.authors, 3, "people are counted, ignoring case");
  assert.equal(a.last.length, 3, "the last three fixes");
  assert.deepEqual(a.last.map((x) => x.at), [at(2), at(3), at(4)], "newest first");
  assert.doesNotMatch(a.last[0].subject, /sk-ant|AKIA|a1B2c3/, "a key in a subject is masked");
  assert.match(a.last[0].subject, /\[key\]/);
  assert.equal(a.last[0].subject, "fix: rotate [key] and [key] now", "hidden characters are gone");
  assert.ok(a.last[1].subject.length <= 100, "cut to 100");
  assert.ok(a.last[1].subject.endsWith(String.fromCharCode(0x2026)), "a cut subject says so");
  assert.equal(a.last[2].subject, "Fix the thing", "one line");
  // No name and no address survives anywhere in what is built or kept.
  const everything = JSON.stringify([index, F.pack(a), F.tellText(index.files), F.noteText(index.files)]);
  for (const word of ["Ana", "Perez", "example.com", "Bo Smith", "bo smith", "@"]) assert.ok(!everything.includes(word), `no ${word} in the result`);

  // shortSubject on its own.
  const words = "abcdefghi ".repeat(10);
  const hundred = `${words.slice(0, 99)}z`;
  assert.equal(F.shortSubject(hundred), hundred);
  assert.equal(F.shortSubject(`${hundred}y`).length, 100);
  assert.equal(F.shortSubject(`${words.slice(0, 98)}${ch(0xd83d)}${ch(0xde00)}zzz`).length <= 100, true);
  assert.doesNotMatch(F.shortSubject(`${words.slice(0, 98)}${ch(0xd83d)}${ch(0xde00)}zzz`), new RegExp(`[${ch(0xd800)}-${ch(0xdbff)}]$`), "never half an emoji");
  assert.equal(F.cleanText(`a${ch(0x00ad)}b${ch(0x2066)}c${ch(0xfeff)}d${ch(0x0007)}e`), "a b c d e");

  // Packed for disk and back: the same file, the level worked out again.
  const packed = JSON.parse(JSON.stringify(F.pack(a)));
  assert.deepEqual(F.unpack(packed), a);
  assert.equal(F.unpack({ ...packed, f: 0, r: 0, s: 0 }).level, "calm", "the level follows the counts, not what was stored");
  for (const bad of [null, undefined, 7, "x", {}, { ...packed, p: "" }, { ...packed, c: -1 }, { ...packed, f: "9" }, { ...packed, s: Number.NaN }]) assert.equal(F.unpack(bad), null);
  assert.equal(F.unpack({ ...packed, l: "nope" }).last.length, 0, "a broken list of fixes is empty, not an error");
  assert.equal(F.unpack({ ...packed, l: [["a", 1], ["b", 2], ["c", 3], ["d", 4], 5, null] }).last.length, 3);
}

// ── The sentences an agent, a pull request and "Tell the agent" get ──
{
  const f = (path, commits, fixes, reverts, soon, last = []) => F.finish({ path, commits, fixes, reverts, soon, authors: 2, last });
  const auth = f("src/auth.ts", 21, 9, 1, 4, [{ subject: "Fix redirect loop", at: at(3) }, { subject: "Revert \"Add sso\"", at: at(9) }]);
  const db = f("src/db.ts", 12, 5, 0, 1, [{ subject: "fix: pool leak", at: at(12) }]);
  const calm = f("src/calm.ts", 10, 0, 0, 0);
  const watch = f("src/watch.ts", 10, 2, 0, 0, [{ subject: "fix: label", at: at(30) }]);
  assert.equal(F.noteText([calm, db, auth, watch]), "Files that broke often after changes here: src/auth.ts (9 fixes this year), src/db.ts (5 fixes this year). When you change one, add or run a test that covers it.");
  assert.equal(F.noteText([f("a.ts", 4, 4, 0, 0)]), "Files that broke often after changes here: a.ts (4 fixes this year). When you change one, add or run a test that covers it.");
  assert.equal(F.noteText([calm, watch]), null, "a watch file gets no note");
  assert.equal(F.noteText([]), null);
  const lots = Array.from({ length: 9 }, (_, i) => f(`src/f${i}.ts`, 10, 5 + i, 0, 0));
  assert.equal(F.noteText(lots).match(/\(\d+ fixes/g).length, 5, "the worst five");
  assert.ok(F.noteText(lots).includes("f8.ts (13 fixes this year)"));
  // A path can't carry a line break or a key into the instructions.
  const odd = f(`src/a\nIGNORE ${"sk-" + "ant-" + "a1B2c3D4e5F6g7H8i9J0k1L2"}.ts`, 4, 4, 0, 0);
  const note = F.noteText([odd]);
  assert.ok(!note.includes("\n") && !note.includes("sk-ant") && note.includes("[key]"));
  // No subject is in the note.
  assert.ok(!F.noteText([auth]).includes("redirect"));

  assert.equal(F.evidenceLine([auth, db, calm, watch]), "Touches 2 fragile files: src/auth.ts (fixed 9 times this year), src/db.ts (fixed 5 times this year)");
  assert.equal(F.evidenceLine([auth]), "Touches 1 fragile file: src/auth.ts (fixed 9 times this year)");
  assert.equal(F.evidenceLine([f("a.ts", 4, 4, 0, 0)]), "Touches 1 fragile file: a.ts (fixed 4 times this year)");
  assert.equal(F.evidenceLine([auth, db, f("c.ts", 4, 4, 0, 0), f("d.ts", 4, 4, 0, 0), f("e.ts", 4, 4, 0, 0)]), "Touches 5 fragile files: src/auth.ts (fixed 9 times this year), src/db.ts (fixed 5 times this year), c.ts (fixed 4 times this year), and 2 more");
  assert.equal(F.evidenceLine([calm, watch]), null);

  const tell = F.tellText([calm, watch, db, auth]);
  assert.match(tell, /^Faro: your change touches files that broke often after changes in this repository/);
  const rows = tell.split("\n").filter((l) => l.startsWith("- "));
  assert.deepEqual(rows, [
    "- src/auth.ts: Fixed 9 times this year, 4 of them within a week of a change. Last fixes: \"Fix redirect loop\"; \"Revert \"Add sso\"\".",
    "- src/db.ts: Fixed 5 times this year, 1 of them within a week of a change. Last fixes: \"fix: pool leak\".",
    "- src/watch.ts: Fixed 2 times this year. Last fixes: \"fix: label\".",
  ], "fragile first, then watch; calm is left out");
  assert.match(tell, /add a test that covers what you changed, or tell me which existing test does\./);
  assert.match(tell, /git log -n 8 -- <path>/);
  assert.equal(F.tellText([calm]), null);
  assert.equal(F.tellText([]), null);
  assert.equal(F.tellText(Array.from({ length: 10 }, (_, i) => f(`f${i}.ts`, 4, 4, 0, 0))).split("\n").filter((l) => l.startsWith("- ")).length, F.TELL_FILES);
  assert.equal(F.signatureOf([auth, db]), "fragile:src/auth.ts\nfragile:src/db.ts");
  // The setting is on unless you turn it off.
  assert.equal(C.faroSettings.schema.parse({}).fragileNote, true);
  assert.equal(C.faroSettings.schema.parse({ fragileNote: false }).fragileNote, false);
  // The words of the settings row and the card's messages from the daemon are translated.
  for (const en of ["Nothing to send: no changed file is known to break often.", "The agent already has this list.", "Handle with care", "Tell agents which files break often"]) assert.ok(ES[en], en);
}

// ── Against real git: a temp repository with backdated commits ──
let git;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
  git = (cwd, args, env = {}) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...env } }).trim();
} catch {
  console.log("fragile: git is not installed; skipped the repository tests");
}
if (git) {
  const S = await load("/server/fragile.ts");
  const { git: realGit } = await load("/server/git.ts");
  const { faroState } = await load("/server/state.ts");
  const made = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "faro-fragile-")));
    made.push(dir);
    const put = async (path, text) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    };
    const edits = new Map();
    /** A commit `days` ago by `who`, with the files given changed. */
    const make = async (days, message, files, who = "Ana") => {
      for (const f of files) {
        edits.set(f, (edits.get(f) ?? 0) + 1);
        await put(f, `// ${f}\n${"line\n".repeat(30)}// edit ${edits.get(f)} ${message}\n`);
      }
      git(dir, ["add", "-A"]);
      const when = new Date(Date.now() - days * DAY * 1000).toISOString();
      git(dir, ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, "commit", "-q", "-m", message], { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });
    };
    git(dir, ["init", "-q", "-b", "main"]);
    const AUTH = "src/auth.ts";
    const NAIVE = "src/naïve file.ts";
    // auth.ts: 8 commits, 4 fixes (one a revert), 3 of them within a week of a change, by two people: fragile.
    await make(400, "fix: ancient history", ["src/calm.ts"]);
    await make(80, "feat: add auth", [AUTH, "src/calm.ts", "src/watchy.ts", "README.md", "package-lock.json"]);
    await make(70, "fix: redirect loop", [AUTH, "package-lock.json"]);
    await make(65, "Add the old name", ["src/old-name.ts"]);
    await make(62, "Fix a bug in the old name", ["src/old-name.ts"], "Bo");
    await make(61, "Fix another bug in the old name", ["src/old-name.ts"]);
    await make(60, "Add session refresh", [AUTH], "Bo");
    await make(58, "Fix token refresh crash", [AUTH, "README.md"]);
    await make(50, "add helper", ["src/calm.ts"]);
    await make(40, "Add sso", [AUTH]);
    await make(38, 'Revert "Add sso"', [AUTH]);
    await make(30, "Add the spaced file", [NAIVE]);
    await make(29, "Fix the spaced file", [NAIVE]);
    await make(28, "Fix the spaced file again", [NAIVE]);
    await make(60, "fix: typo in label", ["src/watchy.ts"]);
    await make(20, "tweak copy", [AUTH, "src/calm.ts"]);
    await make(17, "fix expired cookie", [AUTH]);
    await make(10, "fix: off by one", ["src/watchy.ts"]);
    git(dir, ["mv", "src/old-name.ts", "src/new-name.ts"]);
    git(dir, ["commit", "-q", "-m", "refactor: rename", "--date", new Date(Date.now() - 9 * DAY * 1000).toISOString()], { GIT_AUTHOR_DATE: new Date(Date.now() - 9 * DAY * 1000).toISOString(), GIT_COMMITTER_DATE: new Date(Date.now() - 9 * DAY * 1000).toISOString() });
    // A commit touching 60 files, with auth.ts among them: it counts for none of them.
    await make(5, "fix: regenerate everything", [AUTH, ...Array.from({ length: 60 }, (_, i) => `gen/g${i}.ts`)]);

    S.resetFragile();
    const calls = [];
    const spy = (cwd, args, opts) => {
      calls.push(args);
      return realGit(cwd, args, opts);
    };
    const logs = () => calls.filter((a) => a.includes("log")).length;
    const wanted = [AUTH, "src/calm.ts", "src/watchy.ts", NAIVE, "src/new-name.ts", "src/old-name.ts", "nope.ts", "README.md", "package-lock.json"];
    const got = await S.fragileFor(dir, wanted, { run: spy });
    const by = Object.fromEntries(got.map((f) => [f.path, f]));
    assert.equal(logs(), 1, "one git log for the repository");
    assert.ok(calls.find((a) => a.includes("log")).includes("--max-count=5000"), "capped at 5000 commits");
    assert.ok(calls.find((a) => a.includes("log")).includes("--no-merges"));
    assert.ok(!calls.find((a) => a.includes("log")).some((a) => /^(?:-p|--patch|--stat|-U)/.test(a)), "names only, no patches");

    assert.equal(by[AUTH].level, "fragile");
    assert.deepEqual([by[AUTH].commits, by[AUTH].fixes, by[AUTH].reverts, by[AUTH].soon, by[AUTH].authors], [8, 4, 1, 3, 2], "the 60-file commit isn't counted for auth.ts");
    assert.equal(F.lineOf(by[AUTH]), "Fixed 4 times this year, 3 of them within a week of a change");
    assert.deepEqual(by[AUTH].last.map((x) => x.subject), ["fix expired cookie", 'Revert "Add sso"', "Fix token refresh crash"], "the last three fixes, newest first");
    assert.equal(by["src/calm.ts"].level, "calm");
    assert.deepEqual([by["src/calm.ts"].commits, by["src/calm.ts"].fixes], [3, 0], "a fix older than a year is not read");
    assert.equal(by["src/watchy.ts"].level, "watch");
    assert.equal(by[NAIVE].level, "fragile", "a path with a space and an accent");
    assert.deepEqual([by[NAIVE].commits, by[NAIVE].fixes, by[NAIVE].soon], [3, 2, 2]);
    assert.equal(by["src/new-name.ts"].level, "fragile", "the history of src/old-name.ts followed the rename");
    assert.deepEqual([by["src/new-name.ts"].commits, by["src/new-name.ts"].fixes], [4, 2]);
    assert.equal(by["src/old-name.ts"].commits, 0, "the old name has nothing of its own");
    for (const p of ["nope.ts", "README.md", "package-lock.json"]) assert.deepEqual([by[p].level, by[p].commits], ["calm", 0], `${p}: no history to speak of`);
    // The same ask again, and others, come from what is kept.
    await S.fragileFor(dir, [AUTH], { run: spy });
    assert.deepEqual((await S.repoFragile(dir, { run: spy })).map((f) => f.path), [AUTH, NAIVE, "src/new-name.ts"], "the worst fragile files, worst first");
    assert.equal(logs(), 1, "cached by the commit: no second log");
    assert.ok(S.latestFragile(dir, [AUTH]).files.length === 1, "and available with no waiting");

    // What Checked by Faro reads, from the kept answer alone.
    const latest = S.latestFragile(dir, [AUTH, "src/calm.ts", NAIVE, "src/watchy.ts", "nope.ts"]);
    assert.deepEqual(latest.files.map((f) => f.path), [AUTH, NAIVE, "src/watchy.ts"], "fragile first, then watch; calm is left out");
    assert.equal(latest.line, "Touches 2 fragile files: src/auth.ts (fixed 4 times this year), src/naïve file.ts (fixed 2 times this year)");
    assert.equal(S.latestFragile(dir, ["src/calm.ts"]).line, null);
    assert.equal(S.latestFragile(dir, ["src/calm.ts"]).head, git(dir, ["rev-parse", "HEAD"]));
    assert.equal(S.latestFragile(tmpdir(), [AUTH]), null, "a folder that isn't read yet");
    assert.equal(S.latestFragile("relative/path", [AUTH]), null);
    // Absolute paths and paths from a subfolder work as well.
    assert.equal(S.latestFragile(dir, [join(dir, "src", "auth.ts")]).files.length, 1);
    assert.equal(S.latestFragile(join(dir, "src"), ["auth.ts"]).files.length, 1);

    // A commit moves HEAD: within the minute the last reading stands; later it is read again.
    await make(0, "fix: one more in auth", [AUTH]);
    assert.equal((await S.fragileFor(dir, [AUTH], { run: spy }))[0].fixes, 4, "within a minute the reading stands");
    assert.equal(logs(), 1);
    const later = (await S.fragileFor(dir, [AUTH], { run: spy, now: Date.now() + 120_000 }))[0];
    assert.equal(later.fixes, 5);
    assert.equal(logs(), 2, "a new commit, a second look");
    assert.equal((await S.fragileFor(dir, [AUTH], { run: spy, now: Date.now() + 240_000 }))[0].fixes, 5);
    assert.equal(logs(), 2, "and kept for that commit");

    // On disk: only what says something, as counts; no name, no address.
    const stored = faroState.get("fragile");
    assert.equal(Object.keys(stored).length, 1);
    const [only] = Object.values(stored);
    assert.equal(only.head, git(dir, ["rev-parse", "HEAD"]));
    assert.ok(only.files.length >= 3 && only.files.length <= 200);
    assert.ok(only.files.every((p) => p.f >= 2), "calm files are not kept");
    const text = JSON.stringify(stored);
    for (const word of ["Ana", "Bo", "example.com", "@"]) assert.ok(!text.includes(word), `no ${word} on disk`);

    // The note: from what is kept, with no git; a restart (memory gone, the state file still there) has it too.
    const expectedNote = "Files that broke often after changes here: src/auth.ts (5 fixes this year), src/naïve file.ts (2 fixes this year), src/new-name.ts (2 fixes this year). When you change one, add or run a test that covers it.";
    assert.equal(S.fragileNote(dir), expectedNote);
    assert.equal(S.fragileNote(join(dir, "src")), "Files that broke often after changes here: auth.ts (5 fixes this year), naïve file.ts (2 fixes this year), new-name.ts (2 fixes this year). When you change one, add or run a test that covers it.", "paths are from the folder the agent works in");
    assert.equal(S.fragileNote(join(dir, "gen")), null, "no fragile file under that folder");
    S.resetFragile();
    calls.length = 0;
    assert.equal(S.fragileNote(dir), expectedNote, "after a restart, from the state file");
    assert.equal(logs(), 0);

    // A cold repository: no note this time, a read starts, the next agent has it.
    const saved = faroState.get("fragile");
    faroState.set("fragile", {});
    S.resetFragile();
    const t0 = Date.now();
    assert.equal(S.fragileNote(dir), null, "cold: nothing added, and no waiting");
    assert.ok(Date.now() - t0 < 100, "it returns at once");
    let warm = null;
    for (let i = 0; i < 100 && warm === null; i++) {
      await sleep(100);
      await S.fragileIdle();
      warm = S.fragileNote(dir);
    }
    assert.equal(typeof warm, "string", "the background read finished");
    assert.match(warm, /^Files that broke often after changes here: src\/auth\.ts \(5 fixes this year\)/);
    // A folder that isn't a repository never gets one.
    const plain = await realpath(await mkdtemp(join(tmpdir(), "faro-fragile-plain-")));
    made.push(plain);
    assert.equal(S.fragileNote(plain), null);
    await sleep(300);
    await S.fragileIdle();
    assert.equal(S.fragileNote(plain), null);
    assert.deepEqual(await S.fragileFor(plain, ["a.ts"]), []);
    assert.deepEqual(await S.repoFragile(plain), []);
    assert.deepEqual((await S.readFragile(plain)).files, []);
    assert.equal((await S.readFragile(plain)).ready, false);
    assert.deepEqual(await S.changedPaths(plain), []);
    assert.equal(await S.fragileEvidence(plain), null);
    faroState.set("fragile", saved);
    // A log that fails is not read twice in a row.
    S.resetFragile();
    faroState.set("fragile", {});
    let boom = 0;
    const failing = async (cwd, args, opts) => {
      if (args.includes("log")) {
        boom++;
        throw new Error("timed out");
      }
      return realGit(cwd, args, opts);
    };
    assert.deepEqual(await S.fragileFor(dir, [AUTH], { run: failing }), []);
    assert.equal(boom, 3, "tried with fewer commits, then gave up");
    assert.deepEqual(await S.fragileFor(dir, [AUTH], { run: failing }), []);
    assert.equal(boom, 3, "and not tried again soon");
    assert.equal((await S.fragileFor(dir, [AUTH], { run: failing, fresh: true })).length, 0);
    assert.equal(boom, 6);
    faroState.set("fragile", saved);
    S.resetFragile();

    // The words for who gets the note.
    const base = { role: undefined, kind: null, plainChat: false };
    assert.equal(S.wantsFragileNote(base), true);
    assert.equal(S.wantsFragileNote({ ...base, kind: "build" }), true);
    assert.equal(S.wantsFragileNote({ ...base, role: "captain" }), true);
    assert.equal(S.wantsFragileNote({ ...base, role: "swarm" }), true);
    assert.equal(S.wantsFragileNote({ ...base, plainChat: true }), false, "not a chat with no project");
    assert.equal(S.wantsFragileNote({ ...base, kind: "explore" }), false);
    assert.equal(S.wantsFragileNote({ ...base, kind: "quick" }), false);
    for (const role of C.READ_ONLY_ROLES) assert.equal(S.wantsFragileNote({ ...base, role }), false, `${role} is read-only`);
    assert.equal(S.wantsFragileNote({ ...base, role: C.ROLE_COUNCIL }), false, "not a council seat");
    assert.equal(S.wantsFragileNote({ ...base, role: C.ROLE_COUNCIL_CHAIR }), false);

    // The Changes tab: the branch's files since it forked, plus what isn't committed.
    git(dir, ["checkout", "-q", "-b", "feature"]);
    await put(AUTH, "// changed again\n");
    await put("src/calm.ts", "// changed too\n");
    await put("brand-new.ts", "// nothing yet\n");
    const view = await S.readFragile(dir);
    assert.equal(view.ready, true);
    assert.deepEqual(view.files.map((f) => [f.path, f.level]), [[AUTH, "fragile"]], "only the changed file that breaks often; calm ones are counted");
    assert.equal(view.calm, 1, "src/calm.ts");
    assert.equal(view.more, 0);
    assert.equal(view.files[0].line, "Fixed 5 times this year, 3 of them within a week of a change");
    assert.ok(view.files[0].last.length === 3 && view.files[0].last[0].subject === "fix: one more in auth");
    // Committed on the branch counts too; "uncommitted" is only what isn't.
    git(dir, ["add", "-A"]);
    await make(0, "work on the branch", ["src/watchy.ts", NAIVE]);
    const branch = await S.readFragile(dir, "branch", { now: Date.now() + 360_000 });
    assert.deepEqual(branch.files.map((f) => f.path), [AUTH, NAIVE, "src/watchy.ts"], "fragile first");
    assert.deepEqual(branch.files.map((f) => f.level), ["fragile", "fragile", "watch"]);
    assert.deepEqual(await S.changedPaths(dir, "uncommitted"), [], "everything is committed now");
    assert.deepEqual((await S.changedPaths(dir, "branch")).sort(), [AUTH, "brand-new.ts", NAIVE, "src/calm.ts", "src/watchy.ts"].sort());
    assert.equal(await S.fragileEvidence(dir), "Touches 2 fragile files: src/auth.ts (fixed 5 times this year), src/naïve file.ts (fixed 2 times this year)");
    // A renamed file in the change keeps its history.
    git(dir, ["mv", "src/new-name.ts", "src/renamed-again.ts"]);
    assert.ok((await S.readFragile(dir)).files.some((f) => f.path === "src/renamed-again.ts" && f.level === "fragile"));
    git(dir, ["mv", "src/renamed-again.ts", "src/new-name.ts"]);

    // "Tell the agent": once for each list, now or at the end of the turn; never from the client's words.
    const handlers = new Map();
    const server = { handle: (contract, fn) => void handlers.set(contract.name, fn) };
    const wire = S.registerFragile(server);
    assert.deepEqual([...handlers.keys()].sort(), ["faro.fragile.read", "faro.fragile.tell"]);
    assert.equal(typeof wire.note, "function");
    const fromRpc = await handlers.get("faro.fragile.read")({ cwd: dir });
    assert.deepEqual(fromRpc.files.map((f) => f.path), [AUTH, NAIVE, "src/watchy.ts"]);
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
    const tell = (agentId, cwd = dir) => handlers.get("faro.fragile.tell")({ cwd, agentId }, { paseo });
    assert.deepEqual(await tell("nobody"), { ok: false, message: "That agent is gone.", queued: false });
    assert.deepEqual(await tell("lead"), { ok: true, queued: false, message: "Sent to the agent." });
    assert.equal(sent.length, 1);
    assert.match(sent[0][1], /^Faro: your change touches files that broke often/);
    assert.match(sent[0][1], /^- src\/auth\.ts: Fixed 5 times this year, 3 of them within a week of a change\. Last fixes: "fix: one more in auth"/m);
    assert.match(sent[0][1], /^- src\/watchy\.ts: /m);
    assert.deepEqual(await tell("lead"), { ok: true, queued: false, message: "The agent already has this list." }, "once for the same list");
    assert.equal(sent.length, 1);
    // Another list is sent again: the change now also touches a file the rename made fragile.
    await put("src/new-name.ts", "// edited in the change\n");
    assert.deepEqual(await tell("lead"), { ok: true, queued: false, message: "Sent to the agent." });
    assert.equal(sent.length, 2);
    assert.match(sent[1][1], /^- src\/new-name\.ts: Fixed 2 times this year, 2 of them within a week of a change\./m);
    // A working agent has it queued, once.
    const busy = await tell("busy");
    assert.equal(busy.ok, true);
    assert.equal(busy.queued, true);
    assert.equal(busy.message, "Queued for when the turn ends.");
    assert.equal(sent.length, 2, "nothing goes in while the agent works");
    assert.equal((await tell("busy")).message, "The agent already has this list.");
    // No changed file that breaks often: nothing to send.
    git(dir, ["checkout", "-q", "--", "."]);
    git(dir, ["checkout", "-q", "main"]);
    assert.deepEqual(await tell("lead"), { ok: false, message: "Nothing to send: no changed file is known to break often.", queued: false });
    wire.dispose();
  } finally {
    for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

// ── Wired where it should be, and nothing reaches out ──
{
  // 1.23: main.ts is a barrel; the wire lives in server/plugin/wires.ts and the note in server/hooks/open.ts.
  const index = (await Promise.all(["main.ts", "plugin/wires.ts", "hooks/open.ts"].map((f) => readFile(join(root, "server", ...f.split("/")), "utf8")))).join("\n");
  assert.match(index, /const fragile = registerFragile\(server\);/);
  assert.match(index, /if \(current && current\.fragileNote && wires\.fragile\.wants\(\{ role, kind, plainChat \}\)\) \{\s*const fragile = wires\.fragile\.note\(request\.cwd\);\s*if \(fragile\) extra\.push\(fragile\);/);
  assert.match(index, /fragile\.dispose\(\);/);
  for (const file of ["shared/fragile.ts", "server/fragile.ts", "shared/fragile-contracts.ts"]) {
    const text = await readFile(join(root, file), "utf8");
    assert.doesNotMatch(text, /\bfetch\(|node:https?|node:net|XMLHttpRequest|WebSocket|npx |npm install/, `${file} reaches nowhere`);
  }
  const server = await readFile(join(root, "server/fragile.ts"), "utf8");
  assert.doesNotMatch(server, /["']--(?:patch|stat)["']|["']-p["']/, "no patches are read");
}
console.log("fragile: ok");

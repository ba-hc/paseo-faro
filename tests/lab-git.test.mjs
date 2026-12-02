import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("lab-git: git not installed, skipped");
  process.exit(0);
}

const Lab = await load("/server/lab.ts");
const Run = await load("/server/lab-run.ts");
const Shared = await load("/shared/lab.ts");
const { observeChecks, runCheck } = await load("/server/check.ts");
const { trustRepo } = await load("/server/trust.ts");
const { faroSettings } = await load("/shared/contracts.ts");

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
const pass = (name) => `const assert = require("assert");\nrequire("../src/greet");\nassert.ok(true, "${name}");\n`;

/** The check: runs every tests/*.test.js with node, and exits 1 when one throws. A project with no framework at all. */
const CHECK = `const fs = require("fs"), path = require("path");
const dir = path.join(__dirname, "tests");
let failed = 0;
for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".test.js")).sort() : []) {
  try { require(path.join(dir, f)); console.log("ok " + f); } catch (e) { failed++; console.log("FAIL " + f + ": " + e.message); }
}
process.exit(failed ? 1 : 0);
`;
const GREET = 'exports.greet = (n) => "hi " + n;\n';
const GREET_TEST = 'const assert = require("assert");\nrequire("dep");\nassert.strictEqual(require("../src/greet").greet("a"), "hi a");\n';
const OBSOLETE_TEST = 'const assert = require("assert");\nassert.strictEqual(require("../src/greet").greet("b", true), "hi b");\n';
const SHOUT_TEST = 'const assert = require("assert");\nassert.strictEqual(require("../src/greet").greet("a", true), "HI A");\n';
const GREET_COMPAT = GREET + "exports.extra = 1;\n";
const GREET_SHOUT ='exports.greet = (n, shout) => (shout ? "HI " + n.toUpperCase() : "hi " + n);\n';

/** A repo with a passing check, a test, a git-ignored dependency and a trusted .faro/check. */
async function makeRepo() {
  const repo = await tmp("faro-labgit-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "check.js", CHECK);
  await put(repo, "src/greet.js", GREET);
  await put(repo, "tests/greet.test.js", GREET_TEST);
  await put(repo, "tests/obsolete.test.js", OBSOLETE_TEST);
  await put(repo, "sub/readme.txt", "a folder inside the repo\n");
  await put(repo, ".gitignore", "node_modules/\nignored.txt\n");
  await put(repo, ".faro/check", "node check.js\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  // Ignored dependencies and a secret-looking ignored file: present in the folder, never copied.
  await put(repo, "node_modules/dep/index.js", "module.exports = 1;\n");
  await put(repo, "ignored.txt", "SECRET_VALUE=hunter2\n");
  await trustRepo(repo);
  return repo;
}

const head = (repo) => git(repo, "rev-parse", "HEAD");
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
/** What a user would notice if the lab touched their repo. */
async function fingerprint(repo) {
  return {
    head: head(repo),
    status: git(repo, "status", "--porcelain=v1", "-uall"),
    staged: git(repo, "ls-files", "-s"),
    stagedDiff: git(repo, "diff", "--cached", "--name-status"),
    diff: git(repo, "diff"),
    stash: git(repo, "stash", "list"),
    refs: git(repo, "for-each-ref"),
    worktrees: git(repo, "worktree", "list"),
    files: Object.fromEntries(
      await Promise.all(["src/greet.js", "tests/shout.test.js", "tests/obsolete.test.js", "ignored.txt", "node_modules/dep/index.js"].map(async (f) => [f, existsSync(join(repo, f)) ? (await readFile(join(repo, f), "utf8")) : null])),
    ),
  };
}

try {
  // Each section works on repos of its own, so they run side by side: a copy takes a second or two to make and remove.
  const sections = [];
  // ── The sandbox on its own ──
  sections.push((async () => {
    const repo = await makeRepo();
    const base = head(repo);
    await put(repo, ".env", "TOKEN=abc\n");
    await put(repo, "src/greet.js", GREET_SHOUT);
    const before = await fingerprint(repo);
    const sb = await Lab.createSandbox(repo, base);
    // The commit as git checks it out, with the ignored dependency linked in and nothing else ignored copied.
    assert.ok(existsSync(join(sb.dir, "src", "greet.js")));
    assert.ok(existsSync(join(sb.dir, "node_modules", "dep", "index.js")), "the dependency folder is linked in");
    assert.equal(sb.links.length, 1);
    assert.ok(!existsSync(join(sb.dir, "ignored.txt")), "an ignored file is not copied");
    assert.ok(!existsSync(join(sb.dir, ".env")), "an untracked secret is not copied");
    assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 2, "git knows the copy while it lives");
    assert.ok((await labCopies(repo)).length === 1, "and a manifest says where it is");
    // Overlay: new content from your folder, deletions, and what it must refuse.
    const result = await sb.overlay({ write: ["src/greet.js", ".env", "../escape.txt", "node_modules/dep/index.js", "missing.js", ".git/config"], remove: ["tests/obsolete.test.js", "../escape2", "node_modules/dep/index.js"] });
    assert.equal(await readFile(join(sb.dir, "src", "greet.js"), "utf8"), GREET_SHOUT, "the current content of your file is in the copy");
    assert.ok(!existsSync(join(sb.dir, "tests", "obsolete.test.js")), "a deleted file is deleted in the copy");
    assert.equal(result.written, 1);
    assert.deepEqual([...result.skipped].sort(), ["../escape.txt", "../escape2", ".env", ".git/config", "missing.js", "node_modules/dep/index.js", "node_modules/dep/index.js"].sort());
    assert.ok(!existsSync(join(sb.dir, "..", "escape.txt")), "nothing is written outside the copy");
    assert.equal(await readFile(join(repo, "node_modules", "dep", "index.js"), "utf8"), "module.exports = 1;\n", "nothing is written through a link into your folder");
    // A run in the copy sees the copy.
    const ran = await sb.run("node check.js");
    // greet.test requires the linked dependency, and obsolete.test is gone: with your greet.js it all passes.
    assert.equal(ran.ok, true, ran.output);
    await sb.dispose();
    await sb.dispose();
    assert.ok(!existsSync(sb.dir), "the copy is gone");
    assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1, "and git forgot it");
    assert.equal((await labCopies(repo)).length, 0, "with its manifest");
    assert.equal(await readFile(join(repo, "node_modules", "dep", "index.js"), "utf8"), "module.exports = 1;\n", "removing the copy left the dependency folder alone");
    assert.ok(existsSync(join(repo, "node_modules", "dep")));
    const after = await fingerprint(repo);
    assert.deepEqual(after, before, "your index, stash, refs, status and files are as they were");
    assert.equal(after.files["src/greet.js"], GREET_SHOUT);

    // A folder inside the repository runs in the same folder inside the copy.
    const inner = await Lab.createSandbox(join(repo, "sub"), base);
    assert.ok(inner.runDir.endsWith("sub") && existsSync(join(inner.runDir, "readme.txt")));
    await inner.dispose();
    // Not a commit, and not a repository: refused before anything is made.
    await assert.rejects(() => Lab.createSandbox(repo, "--detach"), /isn't a commit/);
    const notRepo = await tmp("faro-notrepo-");
    await assert.rejects(() => Lab.createSandbox(notRepo, base), /isn't in a git repository/);
    assert.equal((await labCopies(repo)).length, 0);
    // A commit git doesn't have leaves nothing behind either.
    await assert.rejects(() => Lab.createSandbox(repo, "deadbeefdeadbeef"));
    assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
    assert.equal((await labCopies(repo)).length, 0);
  })());

  // ── The id of a folder ──
  sections.push((async () => {
    const repo = await makeRepo();
    await put(repo, "staged.txt", "staged\n");
    git(repo, "add", "staged.txt");
    const before = await fingerprint(repo);
    const id = await Lab.treeOf(repo);
    assert.match(id, /^[0-9a-f]{40,64}$/);
    assert.equal(await Lab.treeOf(repo), id, "the same files have the same id");
    await put(repo, "untracked.txt", "new\n");
    const withNew = await Lab.treeOf(repo);
    assert.notEqual(withNew, id, "an untracked file changes it");
    await put(repo, "node_modules/dep/more.js", "ignored\n");
    assert.equal(await Lab.treeOf(repo), withNew, "an ignored file does not");
    await rm(join(repo, "untracked.txt"));
    assert.equal(await Lab.treeOf(repo), id);
    // A copy with the same files has the same id as your folder.
    const sb = await Lab.createSandbox(repo, head(repo));
    await sb.overlay({ write: ["staged.txt"], remove: [] });
    assert.equal(await sb.tree(), id, "the id of a copy matches your folder when the files match");
    await sb.dispose();
    assert.equal(await Lab.treeOfCommit(repo, head(repo)), git(repo, "rev-parse", "HEAD^{tree}"));
    assert.equal(await Lab.treeOf("relative/path"), null);
    assert.equal(await Lab.treeOf(await tmp("faro-notrepo-")), null);
    const after = await fingerprint(repo);
    assert.deepEqual(after, before, "reading the id changed nothing in your repo: the staged file is still staged, no object was added to the index");
    assert.equal(after.staged.includes("staged.txt"), true);
  })());

  // ── Prove the tests: red, then green ──
  const SHELL = "node check.js";
  const clock = (ms) => new Promise((r) => setTimeout(r, ms));
  sections.push((async () => {
    // Tests and code changed, and the new test needs the change: proven.
    const repo = await makeRepo();
    const base = head(repo);
    await put(repo, "src/greet.js", GREET_SHOUT);
    await put(repo, "tests/shout.test.js", SHOUT_TEST);
    await rm(join(repo, "tests", "obsolete.test.js"));
    await put(repo, "src/extra.js", "exports.x = 1;\n");
    git(repo, "add", "src/extra.js");
    const before = await fingerprint(repo);
    const steps = [];
    const core = await Run.proveWith({ cwd: repo, command: SHELL, base, step: (code) => steps.push(code) });
    assert.equal(core.verdict, "proven", JSON.stringify(core));
    assert.equal(core.red.ok, false, "the new test fails on the old code");
    assert.equal(core.green.ok, true, "and everything passes with the change");
    assert.deepEqual(core.tests, ["tests/shout.test.js"], "the tests the proof is about; the deleted one was applied to red but isn't listed");
    assert.equal(core.changed, 2, "src/greet.js and the staged src/extra.js");
    assert.match(core.redTail, /FAIL shout\.test\.js/);
    assert.equal(core.greenTail, "");
    assert.deepEqual(steps.filter((s, i) => steps.indexOf(s) === i), ["copy", "red", "green"]);
    assert.equal(core.greenTree, await Lab.treeOf(repo), "green ran on the same files your folder holds");
    // Nothing of yours moved, and nothing is left behind.
    assert.deepEqual(await fingerprint(repo), before, "working tree, index, stash, refs and worktrees untouched");
    assert.equal((await labCopies(repo)).length, 0);
    assert.equal(existsSync(join(repo, "node_modules", "dep", "index.js")), true);
    // Both runs were noted, in copies, each with the id of what it ran on.
    const runs = Lab.runsOf(repo);
    assert.equal(runs.length, 2);
    assert.ok(runs.every((r) => r.lab && r.command === SHELL));
    assert.deepEqual(runs.map((r) => r.ok), [false, true]);
    assert.notEqual(runs[0].tree, runs[1].tree);
    assert.equal(runs[1].tree, core.greenTree);
    // And the words that would go to the agent.
    assert.equal(Shared.proofTell({ ...core, command: SHELL }), null, "a proven change has nothing to tell");
  })());
  sections.push((async () => {
    // The new test passes without the change: not proven, and the answer was asked twice.
    const repo = await makeRepo();
    const base = head(repo);
    await put(repo, "src/greet.js", GREET_COMPAT);
    await put(repo, "tests/trivial.test.js", pass("trivial"));
    const core = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(core.verdict, "not-proven");
    assert.equal(core.red.ok, true);
    assert.deepEqual(core.tests, ["tests/trivial.test.js"]);
    const runs = Lab.runsOf(repo);
    assert.equal(runs.length, 3, "red ran twice (the flake gate) and green once");
    assert.equal(runs[0].tree, runs[1].tree);
    assert.notEqual(runs[1].tree, runs[2].tree);
    assert.match(Shared.proofTell({ ...core, command: SHELL }), /tests\/trivial\.test\.js/);
  })());
  sections.push((async () => {
    // The change breaks an existing test: broken, with the failing lines.
    const repo = await makeRepo();
    const base = head(repo);
    await put(repo, "src/greet.js", 'exports.greet = (n) => "yo " + n;\n');
    await put(repo, "tests/trivial.test.js", pass("trivial"));
    const core = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(core.verdict, "broken");
    assert.equal(core.green.ok, false);
    assert.match(core.greenTail, /FAIL greet\.test\.js/);
    assert.match(Shared.proofTell({ ...core, command: SHELL }), /`node check\.js` fails[\s\S]*FAIL greet\.test\.js/);
  })());
  sections.push((async () => {
    // Both fail: the copy may lack something your folder has, so no claim about the tests.
    const repo = await makeRepo();
    const base = head(repo);
    await put(repo, "src/greet.js", 'exports.greet = (n) => "yo " + n;\n');
    await put(repo, "tests/shout.test.js", SHOUT_TEST);
    const core = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(core.verdict, "inconclusive");
    assert.match(core.why, /fails with the whole change too/);
  })());
  sections.push((async () => {
    // A check that flips: the first answer that wasn't expected is asked again, and the two disagree.
    const repo = await makeRepo();
    const base = head(repo);
    const flip = join(await tmp("faro-flip-"), "count.txt");
    await put(repo, "src/greet.js", GREET_COMPAT);
    await put(repo, "tests/flip.test.js", `const fs = require("fs");\nconst f = ${JSON.stringify(flip)};\nlet n = 0;\ntry { n = Number(fs.readFileSync(f, "utf8")); } catch {}\nn++;\nfs.writeFileSync(f, String(n));\nif (n % 2 === 0) throw new Error("flip " + n);\n`);
    const core = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(core.verdict, "flaky", JSON.stringify(core));
    assert.equal(core.red.flaky, true);
    // The log saw the same files pass and fail in copies.
    const found = Shared.flakes(Lab.runsOf(repo));
    assert.equal(found.length, 1);
    assert.equal(found[0].lab, true);
  })());
  sections.push((async () => {
    // A check the change itself adds can't run on the old code: that failure says nothing about the tests.
    const repo = await makeRepo();
    await put(repo, "package.json", JSON.stringify({ name: "x", version: "1.0.0", scripts: { other: "node -e 1" } }));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "package.json");
    const base = head(repo);
    await put(repo, "package.json", JSON.stringify({ name: "x", version: "1.0.0", scripts: { other: "node -e 1", check2: "node check.js" } }));
    await put(repo, "tests/trivial.test.js", pass("trivial"));
    const core = await Run.proveWith({ cwd: repo, command: "npm run check2", base });
    assert.equal(core.verdict, "inconclusive", JSON.stringify(core));
    assert.match(core.why, /doesn't start in the copy/);
    assert.equal(core.red.ok, false);
    assert.equal(core.green.ok, true, "with the change the script is there");
    assert.equal((await labCopies(repo)).length, 0);
  })());
  sections.push((async () => {
    // What needs no run is answered without making a copy.
    const repo = await makeRepo();
    const base = head(repo);
    await put(repo, "src/greet.js", GREET_SHOUT);
    let none = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(none.verdict, "no-tests");
    assert.equal(none.red, null);
    await git(repo, "checkout", "--", "src/greet.js");
    await put(repo, "tests/shout.test.js", SHOUT_TEST);
    none = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(none.verdict, "only-tests");
    await rm(join(repo, "tests", "shout.test.js"));
    none = await Run.proveWith({ cwd: repo, command: SHELL, base });
    assert.equal(none.verdict, "no-tests", "nothing changed");
    assert.equal(Lab.runsOf(repo).length, 0, "no check ran");
    assert.equal((await labCopies(repo)).length, 0);
    // A stop asked before a run is honoured before the next one starts.
    await put(repo, "src/greet.js", GREET_SHOUT);
    await put(repo, "tests/shout.test.js", SHOUT_TEST);
    await assert.rejects(() => Run.proveWith({ cwd: repo, command: SHELL, base, stopped: () => true }), (e) => e instanceof Run.Stopped);
    assert.equal((await labCopies(repo)).length, 0);
    assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
    await assert.rejects(() => Run.changesSince(repo, "--output=x"), /isn't a commit/);
  })());

  // ── Which turn broke it ──
  sections.push((async () => {
    const repo = await makeRepo();
    const commit = async (msg) => {
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", msg);
      return head(repo);
    };
    const c0 = head(repo);
    await put(repo, "src/util.js", "exports.u = 1;\n");
    const c1 = await commit("harmless");
    await put(repo, "src/greet.js", 'exports.greet = (n) => "yo " + n;\n');
    const c2 = await commit("breaks greet");
    await put(repo, "src/more.js", "exports.m = 1;\n");
    const c3 = await commit("harmless again");
    await put(repo, "sub/readme.txt", "a dirty edit\n");
    const before = await fingerprint(repo);
    const now = await Run.snapshotNow(repo);
    assert.notEqual(now, c3, "a dirty tree is snapshotted as a commit of its own");
    assert.equal(git(repo, "log", "-1", "--format=%P", now).split(" ")[0], c3, "its first parent is the commit the tree is on");
    assert.equal(git(repo, "stash", "list"), "", "the snapshot is not on the stash list");
    const steps = [];
    const core = await Run.bisectWith({ cwd: repo, command: SHELL, commits: [c0, c1, c2, c3, now], step: (code, n, of) => steps.push(`${code}:${n ?? ""}/${of ?? ""}`) });
    assert.equal(core.outcome, "broke");
    assert.equal(core.turn, 1, "the turn that began at c1 and ended at c2");
    assert.ok(core.probes <= 6, `${core.probes} runs for 4 turns`);
    assert.match(core.stat, /src\/greet\.js/, "what changed between the passing and the failing state");
    assert.doesNotMatch(core.stat, /util\.js/);
    assert.match(core.tail, /FAIL greet\.test\.js/);
    assert.ok(steps.includes("now:/") || steps.some((s) => s.startsWith("now")));
    assert.ok(steps.some((s) => s.startsWith("confirm")));
    assert.equal((await labCopies(repo)).length, 0);
    assert.deepEqual(await fingerprint(repo), before, "your tree, index and stash are as they were");
    const runs = Lab.runsOf(repo);
    assert.equal(runs.length, core.probes, "every run was noted");
    assert.ok(runs.every((r) => r.lab));
    // A commit's id is its tree, so a run on a clean checkout of it and a copy of it agree.
    assert.ok(runs.some((r) => r.tree === git(repo, "rev-parse", `${c1}^{tree}`) && r.ok));
    assert.ok(runs.some((r) => r.tree === git(repo, "rev-parse", `${c2}^{tree}`) && !r.ok));

    // It passes now: one run.
    const passing = await Run.bisectWith({ cwd: repo, command: SHELL, commits: [c0, c1] });
    assert.equal(passing.outcome, "passes-now");
    assert.equal(passing.probes, 1);
    // It failed before the oldest turn too: the oldest is run twice before saying so.
    const failing = await Run.bisectWith({ cwd: repo, command: SHELL, commits: [c2, c3, now] });
    assert.equal(failing.outcome, "already-failing");
    assert.equal(failing.probes, 3);
    assert.match(failing.tail, /FAIL greet\.test\.js/);
    // A stop between runs.
    let polls = 0;
    await assert.rejects(() => Run.bisectWith({ cwd: repo, command: SHELL, commits: [c0, c1, c2, c3], stopped: () => ++polls > 1 }), (e) => e instanceof Run.Stopped);
    assert.equal((await labCopies(repo)).length, 0, "a stopped job still removes its copy");
  })());

  // ── Stale copies, and the one-job rule ──
  sections.push((async () => {
    const repo = await makeRepo();
    const base = head(repo);
    const dir = await tmp("faro-stale-");
    const stale = join(dir, "faro-lab-0123456789ab");
    git(repo, "worktree", "add", "--detach", "--quiet", stale, base);
    const link = join(stale, "node_modules");
    await symlink(join(repo, "node_modules"), link, process.platform === "win32" ? "junction" : "dir");
    await writeFile(`${stale}.json`, JSON.stringify({ repo, dir: stale, links: [link], at: new Date().toISOString() }));
    const young = join(dir, "faro-lab-aaaaaaaaaaaa");
    await mkdir(young, { recursive: true });
    const odd = join(dir, "faro-lab-notahex");
    await mkdir(odd, { recursive: true });
    assert.equal(await Lab.cleanStale({ tmp: dir }), 0, "a copy younger than an hour is left alone");
    assert.ok(existsSync(stale));
    const old = new Date(Date.now() - 2 * 3600_000);
    await utimes(stale, old, old);
    await utimes(odd, old, old);
    assert.equal(await Lab.cleanStale({ tmp: dir }), 1, "one older than an hour is removed");
    assert.ok(!existsSync(stale) && !existsSync(`${stale}.json`));
    assert.ok(existsSync(odd) && existsSync(young), "only faro-lab-<12 hex> folders are ever touched");
    assert.equal(await readFile(join(repo, "node_modules", "dep", "index.js"), "utf8"), "module.exports = 1;\n", "removing a stale copy did not follow its link");
    assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1, "and git's record of it is pruned");
    assert.equal(await Lab.cleanStale({ tmp: join(dir, "nope") }), 0);

    const gate = new Lab.LabGate(2);
    const a = gate.acquire(repo);
    assert.equal(typeof a, "function");
    assert.match(gate.acquire(repo.toUpperCase()) ?? "", /already running in this repository/, "one job per repository");
    const b = gate.acquire("/other/one");
    assert.equal(typeof b, "function");
    assert.match(gate.acquire("/third"), /busy with 2 jobs/, "two in all");
    a();
    a();
    assert.equal(gate.size, 1, "releasing twice frees once");
    assert.equal(typeof gate.acquire("/third"), "function");
  })());

  // ── The check hook: every run Faro makes is observable, and an observer can't change one ──
  sections.push((async () => {
    const repo = await makeRepo();
    const seen = [];
    const off = observeChecks({
      start: () => "begun",
      done: (cwd, run, started) => seen.push({ cwd, ok: run.ok, command: run.command, started }),
    });
    const off2 = observeChecks({
      start: () => {
        throw new Error("start broke");
      },
      done: () => {
        throw new Error("done broke");
      },
    });
    const run = await runCheck(repo, { asked: false });
    assert.equal(run.ok, true, "a throwing observer doesn't change the run");
    assert.equal(run.command, SHELL);
    assert.deepEqual(seen, [{ cwd: repo, ok: true, command: SHELL, started: "begun" }]);
    off();
    off2();
    await runCheck(repo, { asked: false });
    assert.equal(seen.length, 1, "a removed observer hears nothing");
  })());

  // ── The daemon side: RPCs, jobs, results, cards, Tell the agent ──
  sections.push((async () => {
    const { registerLab } = await load("/server/lab-wire.ts");
    const handlers = new Map();
    const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
    const call = (name, input, paseo) => handlers.get(name)(input, { paseo });
    const lab = registerLab(server, { values: async () => null });
    for (const name of ["faro.lab.state", "faro.lab.prove", "faro.lab.bisect", "faro.lab.stop", "faro.lab.tell"]) assert.ok(handlers.has(name), name);

    const repo = await makeRepo();
    const base = head(repo);
    const meta = {
      "faro.rewind": [{ id: "t1", n: 1, at: new Date().toISOString(), p: "add a shout option", head: base, stash: null, branch: "main", cwd: repo, files: 2 }],
      "faro.checkpoint": { at: "2026-12-01T10:00:00.000Z", head: base, stash: null, cwd: repo, branch: "main" },
    };
    const sent = [];
    const cards = [];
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
          timeline: { append: async (entry) => cards.push(entry) },
          send: async (text) => sent.push(text),
        }),
      },
    };
    const until = async (what, fn, ms = 90_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await clock(100);
      }
    };
    const idle = () => until("the job to end", async () => !(await call("faro.lab.state", { cwd: repo, agentId: "A" }, paseo)).job);

    let state = await call("faro.lab.state", { cwd: repo, agentId: "A" }, paseo);
    assert.deepEqual([state.check?.command, state.turns, state.job, state.proof, state.bisect, state.flaky], [SHELL, 1, null, null, null, null]);

    // The folder as the agent's last turn left it: a test that needs the change.
    await put(repo, "src/greet.js", GREET_SHOUT);
    await put(repo, "tests/shout.test.js", SHOUT_TEST);
    await rm(join(repo, "tests", "obsolete.test.js"));
    const before = await fingerprint(repo);
    const started = await call("faro.lab.prove", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
    assert.equal(started.ok, true);
    const second = await call("faro.lab.prove", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
    assert.deepEqual([second.ok, /already running/.test(second.message)], [false, true], "one job per repository");
    state = await call("faro.lab.state", { cwd: repo, agentId: "A" }, paseo);
    assert.equal(state.job?.kind, "proof");
    assert.ok(state.job.startedAt);
    await idle();
    state = await call("faro.lab.state", { cwd: repo, agentId: "A" }, paseo);
    assert.equal(state.proof.verdict, "proven");
    assert.deepEqual([state.proof.turn, state.proof.turnId, state.proof.scope, state.proof.command], [1, "t1", "turn", SHELL]);
    assert.equal(meta["faro.lab.proof"].verdict, "proven", "kept on the lead agent as plain JSON");
    assert.deepEqual(cards.map((c) => [c.type, c.kind, c.data.verdict]), [["plugin", "faro-proof", "proven"]], "one card in the chat");
    assert.deepEqual(await fingerprint(repo), before, "your folder is as the agent left it");
    const told = await call("faro.lab.tell", { agentId: "A", kind: "proof" }, paseo);
    assert.deepEqual([told.ok, /nothing to tell/.test(told.message)], [false, true]);
    assert.equal(sent.length, 0);

    // A test that proves nothing is told to the agent, now when it is idle...
    await put(repo, "tests/shout.test.js", pass("shout"));
    await call("faro.lab.prove", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
    await idle();
    assert.equal(meta["faro.lab.proof"].verdict, "not-proven");
    assert.equal(meta["faro.lab.proof"].canTell, true);
    assert.equal(cards.length, 2);
    const sentNow = await call("faro.lab.tell", { agentId: "A", kind: "proof" }, paseo);
    assert.deepEqual([sentNow.ok, sentNow.queued], [true, false]);
    assert.match(sent[0], /\(tests\/shout\.test\.js\) pass even without your change/);
    // ...and queued behind a running turn, once.
    status = "running";
    const queued = await call("faro.lab.tell", { agentId: "A", kind: "proof" }, paseo);
    assert.deepEqual([queued.ok, queued.queued], [true, true]);
    assert.equal(meta["faro.queue"].items.length, 1);
    assert.match(meta["faro.queue"].items[0], /pass even without your change/);
    assert.equal(sent.length, 1, "nothing was sent into a running turn");
    const again = await call("faro.lab.tell", { agentId: "A", kind: "proof" }, paseo);
    assert.match(again.message, /already queued/);
    assert.equal(meta["faro.queue"].items.length, 1);
    status = "idle";

    // No kept turn and no main branch: said in words, with no card.
    delete meta["faro.rewind"];
    const cardsBefore = cards.length;
    await call("faro.lab.prove", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
    await idle();
    assert.equal(meta["faro.lab.proof"].verdict, "inconclusive");
    assert.match(meta["faro.lab.proof"].why, /no kept turn/);
    assert.equal(cards.length, cardsBefore);
    // Not a git folder: refused, with a reason.
    const plain = await tmp("faro-plain-");
    const refused = await call("faro.lab.prove", { cwd: plain, agentId: null, scope: "branch" }, paseo);
    assert.deepEqual([refused.ok, /isn't in a git repository/.test(refused.message)], [false, true]);
    assert.deepEqual(await call("faro.lab.stop", { cwd: repo }, paseo), { ok: false, message: "Nothing is running here." });

    // The branch scope compares with where the branch forked, and keeps its result with no agent to hold it.
    git(repo, "checkout", "-q", "-b", "feature");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "the change");
    const branch = await call("faro.lab.prove", { cwd: repo, agentId: null, scope: "branch" }, paseo);
    assert.equal(branch.ok, true);
    await until("the job to end", async () => !(await call("faro.lab.state", { cwd: repo }, paseo)).job);
    assert.equal((await call("faro.lab.state", { cwd: repo }, paseo)).proof?.scope, "branch");
    git(repo, "checkout", "-q", "main");
    git(repo, "branch", "-q", "-D", "feature");

    // Which turn broke it, from the turns the agent kept: the turn that began at c1.
    const bisectRepo = await makeRepo();
    const c0 = head(bisectRepo);
    const commit = async (msg) => {
      git(bisectRepo, "add", "-A");
      git(bisectRepo, "commit", "-q", "-m", msg);
      return head(bisectRepo);
    };
    await put(bisectRepo, "src/util.js", "exports.u = 1;\n");
    const c1 = await commit("harmless");
    await put(bisectRepo, "src/greet.js", 'exports.greet = (n) => "yo " + n;\n');
    const c2 = await commit("breaks greet");
    await put(bisectRepo, "src/more.js", "exports.m = 1;\n");
    const c3 = await commit("harmless again");
    const bmeta = {
      "faro.rewind": [c0, c1, c2, c3].map((h, i) => ({ id: `t${i + 1}`, n: i + 1, at: new Date(Date.now() - (5 - i) * 60_000).toISOString(), p: `ask ${i + 1} (token=sk-abcdefghijklmnopqrstuv)`, head: h, stash: null, branch: "main", cwd: bisectRepo, files: 1 })),
    };
    const bpaseo = {
      agents: {
        ref: () => ({
          refresh: async () => ({ agent: { id: "B", status, cwd: bisectRepo, metadata: bmeta } }),
          current: () => ({ id: "B", status, cwd: bisectRepo, metadata: bmeta }),
          setMetadata: async (patch) => Object.assign(bmeta, JSON.parse(JSON.stringify(patch))),
          timeline: { append: async (entry) => cards.push(entry) },
          send: async (text) => sent.push(text),
        }),
      },
    };
    const bBefore = await fingerprint(bisectRepo);
    const cardsAtBisect = cards.length;
    const startedBisect = await call("faro.lab.bisect", { cwd: bisectRepo, agentId: "B" }, bpaseo);
    assert.equal(startedBisect.ok, true);
    // Stop right away on a second repo's behalf is refused; stopping the real one works at the next run.
    await until("the bisect to end", async () => !(await call("faro.lab.state", { cwd: bisectRepo, agentId: "B" }, bpaseo)).job);
    const found = bmeta["faro.lab.bisect"];
    assert.equal(found.outcome, "broke");
    assert.equal(found.turn.n, 2, "turn 2 began at c1 and ended at c2");
    assert.equal(found.turn.id, "t2");
    assert.equal(found.turn.after, c2.slice(0, 12));
    assert.doesNotMatch(found.turn.prompt, /sk-abcdef/, "what you asked passes through redaction");
    assert.match(found.stat, /src\/greet\.js/);
    assert.match(found.tail, /FAIL greet\.test\.js/);
    assert.equal(found.turns, 4);
    assert.equal(cards.length, cardsAtBisect + 1);
    assert.equal(cards.at(-1).kind, "faro-bisect");
    assert.deepEqual(await fingerprint(bisectRepo), bBefore);
    sent.length = 0;
    const tellBisect = await call("faro.lab.tell", { agentId: "B", kind: "bisect" }, bpaseo);
    assert.equal(tellBisect.ok, true);
    assert.match(sent[0], /Turn 2 broke `node check\.js`[\s\S]*What you were asked in that turn[\s\S]*src\/greet\.js/);
    assert.doesNotMatch(sent[0], /sk-abcdef/);

    // It passes now: a card too, with no culprit. Then stopping a search before it finishes keeps nothing.
    const fixed = bmeta["faro.rewind"].slice(0, 1);
    git(bisectRepo, "checkout", "-q", c1, "--", "src/greet.js");
    git(bisectRepo, "commit", "-q", "-m", "revert the break");
    bmeta["faro.rewind"] = fixed;
    await call("faro.lab.bisect", { cwd: bisectRepo, agentId: "B" }, bpaseo);
    await until("the bisect to end", async () => !(await call("faro.lab.state", { cwd: bisectRepo, agentId: "B" }, bpaseo)).job);
    assert.equal(bmeta["faro.lab.bisect"].outcome, "passes-now");
    assert.equal(bmeta["faro.lab.bisect"].turn, null);
    assert.equal(sent.length, 1);
    assert.equal((await call("faro.lab.tell", { agentId: "B", kind: "bisect" }, bpaseo)).ok, false, "a search with no culprit has nothing to tell");

    git(bisectRepo, "checkout", "-q", c2, "--", "src/greet.js");
    git(bisectRepo, "commit", "-q", "-m", "break it again");
    bmeta["faro.rewind"] = [c0, c1, c2].map((h, i) => ({ id: `t${i + 1}`, n: i + 1, at: new Date(Date.now() - (5 - i) * 60_000).toISOString(), p: "p", head: h, stash: null, branch: "main", cwd: bisectRepo, files: 1 }));
    delete bmeta["faro.lab.bisect"];
    const cardsBeforeStop = cards.length;
    await call("faro.lab.bisect", { cwd: bisectRepo, agentId: "B" }, bpaseo);
    assert.deepEqual(await call("faro.lab.stop", { cwd: bisectRepo }, bpaseo), { ok: true, message: "Stopping after the run in progress." });
    const stopping = (await call("faro.lab.state", { cwd: bisectRepo, agentId: "B" }, bpaseo)).job;
    assert.ok(!stopping || stopping.stopping === true, "a job that is still going says it is stopping");
    await until("the stopped job to end", async () => !(await call("faro.lab.state", { cwd: bisectRepo, agentId: "B" }, bpaseo)).job);
    assert.equal(bmeta["faro.lab.bisect"], undefined, "a stopped search keeps no result");
    assert.equal(cards.length, cardsBeforeStop, "and leaves no card");
    assert.equal((await labCopies(bisectRepo)).length, 0);
    assert.equal(git(bisectRepo, "worktree", "list").split(/\r?\n/).length, 1);

    // After a turn, with the setting on: only when tests and code changed and Faro may run the check.
    delete meta["faro.lab.proof"];
    meta["faro.rewind"] = [{ id: "t1", n: 1, at: new Date().toISOString(), p: "add a shout option", head: base, stash: null, branch: "main", cwd: repo, files: 2 }];
    const hookAgent = { id: "A", cwd: repo, background: false, parentAgentId: null, metadata: meta };
    const cardsBeforeAuto = cards.length;
    lab.afterTurn(paseo, hookAgent, "t1", { labProve: "off" });
    lab.afterTurn(paseo, { ...hookAgent, parentAgentId: "P" }, "t1", { labProve: "auto" });
    lab.afterTurn(paseo, { ...hookAgent, background: true }, "t1", { labProve: "auto" });
    lab.afterTurn(paseo, hookAgent, "t1", null);
    await clock(500);
    assert.equal((await call("faro.lab.state", { cwd: repo, agentId: "A" }, paseo)).job, null, "off, threads and helpers start nothing");
    // Tests and code both changed, as after the agent's turn (the checkout above put the old files back).
    await rm(join(repo, "tests", "obsolete.test.js"), { force: true });
    await put(repo, "src/greet.js", GREET_SHOUT);
    await put(repo, "tests/shout.test.js", SHOUT_TEST);
    lab.afterTurn(paseo, hookAgent, "t1", { labProve: "auto" });
    const proof = await until("the automatic proof", async () => meta["faro.lab.proof"]);
    assert.equal(proof.verdict, "proven");
    assert.equal(proof.turn, 1, "its turn number comes from the ring");
    assert.equal(cards.length, cardsBeforeAuto + 1);
    await idle();
    // A newer turn began meanwhile: the result is about files that moved on, so it is dropped.
    delete meta["faro.lab.proof"];
    lab.afterTurn(paseo, hookAgent, "t1", { labProve: "auto" });
    await until("the job to start", async () => (await call("faro.lab.state", { cwd: repo, agentId: "A" }, paseo)).job);
    meta["faro.checkpoint"] = { ...meta["faro.checkpoint"], at: "2026-12-01T11:00:00.000Z" };
    await idle();
    assert.equal(meta["faro.lab.proof"], undefined, "a stale automatic proof is not kept");
    assert.equal(cards.length, cardsBeforeAuto + 1);
    // Only a check Faro may run on its own: with the repo's trust gone, an automatic proof doesn't start.
    const untrusted = await makeRepo();
    git(untrusted, "rm", "-q", "--cached", ".faro/check");
    await rm(join(untrusted, ".faro", "check"));
    await put(untrusted, "package.json", JSON.stringify({ scripts: { test: "node check.js" } }));
    git(untrusted, "add", "-A");
    git(untrusted, "commit", "-q", "-m", "detected check only");
    const ubase = head(untrusted);
    await put(untrusted, "src/greet.js", GREET_SHOUT);
    await put(untrusted, "tests/shout.test.js", SHOUT_TEST);
    const umeta = { "faro.checkpoint": { at: "2026-12-01T10:00:00.000Z", head: ubase, stash: null, cwd: untrusted, branch: "main" } };
    const upaseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { id: "U", status: "idle", cwd: untrusted, metadata: umeta } }), setMetadata: async () => undefined, timeline: { append: async () => undefined } }) } };
    lab.afterTurn(upaseo, { id: "U", cwd: untrusted, background: false, parentAgentId: null, metadata: umeta }, "t1", { labProve: "auto" });
    await clock(500);
    assert.equal((await call("faro.lab.state", { cwd: untrusted, agentId: "U" }, upaseo)).job, null, "a detected check isn't run on its own until you allow it");
    // ...but tapping Prove with the command in view runs it.
    const tapped = await call("faro.lab.prove", { cwd: untrusted, agentId: "U", scope: "branch" }, upaseo);
    assert.equal(tapped.ok, true);
    await until("the tapped job to end", async () => !(await call("faro.lab.state", { cwd: untrusted, agentId: "U" }, upaseo)).job);

    // The flaky log: the same files, the same command, a pass and a fail.
    const flipFile = join(await tmp("faro-flip2-"), "count.txt");
    const flaky = await makeRepo();
    await put(flaky, "tests/flip.test.js", `const fs = require("fs");\nconst f = ${JSON.stringify(flipFile)};\nlet n = 0;\ntry { n = Number(fs.readFileSync(f, "utf8")); } catch {}\nn++;\nfs.writeFileSync(f, String(n));\nif (n % 2 === 0) throw new Error("flip " + n);\n`);
    git(flaky, "add", "-A");
    git(flaky, "commit", "-q", "-m", "flip");
    const r1 = await runCheck(flaky, { asked: false });
    const r2 = await runCheck(flaky, { asked: false });
    assert.deepEqual([r1.ok, r2.ok], [true, false]);
    const fpaseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { id: "F", status: "idle", cwd: flaky, metadata: {} } }) }) } };
    // The runs are noted once their file ids are known (a moment after each ends).
    const seenFlake = await until("the flake", async () => (await call("faro.lab.state", { cwd: flaky, agentId: "F" }, fpaseo)).flaky, 15_000);
    assert.deepEqual([seenFlake.lab, seenFlake.command, seenFlake.pass < seenFlake.fail], [false, SHELL, true]);
    assert.equal((await call("faro.lab.state", { cwd: flaky, agentId: "F" }, fpaseo)).runs, 2);
    // Changing a file makes it a different set of files: no longer the same run to compare.
    await put(flaky, "src/greet.js", GREET_SHOUT);
    const tree = await Lab.treeOf(flaky);
    assert.ok(!Lab.runsOf(flaky).some((r) => r.tree === tree));

    lab.dispose();
    assert.equal((await call("faro.lab.prove", { cwd: repo, agentId: "A", scope: "turn" }, paseo)).ok, false, "a disposed lab starts nothing");
    // And its observer is gone: a run after dispose is not noted.
    const quiet = Lab.runsOf(flaky).length;
    await runCheck(flaky, { asked: false });
    await clock(500);
    assert.equal(Lab.runsOf(flaky).length, quiet);
  })());

  await Promise.all(sections);

  // ── The setting ──
  assert.equal(faroSettings.schema.parse({}).labProve, "off", "Prove after turns is off by default");

  // ── Every fixed sentence the lab can say has its Spanish ──
  {
    const { ES_LAB } = await load("/client/i18n/lab.ts");
    const sentences = new Set([...Object.values(Run.BISECT_WHY), ...Object.values(Shared.proofTitle)]);
    const probe = (ok, timedOut = false) => ({ ok, timedOut, ms: 1, output: "" });
    const sides = [
      ...[true, false].map((ok) => ({ first: probe(ok), again: null, flaky: false, timedOut: false, ok })),
      { first: probe(true), again: probe(false), flaky: true, timedOut: false, ok: true },
      { first: probe(false, true), again: null, flaky: false, timedOut: true, ok: false },
    ];
    for (const red of sides) for (const green of sides) sentences.add(Shared.proofVerdict(red, green).why);
    const t = { status: "A", path: "tests/a.test.js" };
    const s = { status: "M", path: "src/a.js" };
    for (const [changes, hasCheck] of [[[t, s], false], [[], true], [[s], true], [[t], true], [[{ status: "D", path: "tests/a.test.js" }, s], true]]) {
      const plan = Shared.planProof(changes, hasCheck);
      if (plan) sentences.add(plan.why);
    }
    sentences.add((await Shared.bisectTurns(0, async () => probe(true))).outcome.why);
    // What the RPC handlers answer to a tap and what a proof says when it can't start.
    const wire = await readFile(join(root, "server", "lab-wire.ts"), "utf8");
    for (const m of wire.matchAll(/(?:message: |bare\()"([^"$]+)"/g)) sentences.add(m[1]);
    const gate = new Lab.LabGate(2);
    gate.acquire("/a");
    sentences.add(gate.acquire("/a"));
    gate.acquire("/b");
    sentences.add(gate.acquire("/c"));
    const missing = [...sentences].filter((x) => x && !(x in ES_LAB));
    assert.deepEqual(missing, [], "sentences with no Spanish");
    assert.ok(sentences.size > 35, `${sentences.size} sentences checked`);
  }
} finally {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
}

console.log("lab-git: ok");

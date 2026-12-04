import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const Sh = await load("/shared/together.ts");
const R = await load("/shared/radar.ts");
const Lab = await load("/server/lab.ts");
const S = await load("/server/radar.ts");
const T = await load("/server/together.ts");
const W = await load("/server/radar-wire.ts");
const { normPath } = await load("/shared/path.ts");
const { trustRepo } = await load("/server/trust.ts");
const { faroSettings } = await load("/shared/contracts.ts");
const { radarRead, radarCheckTogether } = await load("/shared/radar-contracts.ts");

const probe = (ok, over = {}) => ({ ok, timedOut: false, ms: 5, output: ok ? "ok" : "FAIL x", code: ok ? 0 : 1, ...over });
const gated = (first, again = null) => ({ first, again, flaky: !!again && again.ok !== first.ok, timedOut: first.timedOut || !!again?.timedOut, ok: first.ok });
const alone = (ok, over = {}) => ({ ok, timedOut: false, flaky: false, output: ok ? "" : "FAIL alone", code: ok ? 0 : 1, known: false, ...over });

// ── Settings ──
{
  assert.equal(faroSettings.schema.parse({}).radarTogether, false, "a check is heavy: off until you turn it on");
  assert.equal(faroSettings.schema.parse({ radarTogether: true }).radarTogether, true);
  assert.equal(faroSettings.schema.parse({}).radar, true, "the radar itself is as it was");
}

// ── The run log: what an exact set of files already answered ──
{
  const run = (tree, ok, over = {}) => ({ tree, command: "npm test", ok, at: "2026-12-01T10:00:00.000Z", ms: 10, ...over });
  assert.equal(Sh.knownRun([], "t1", "npm test"), null);
  assert.equal(Sh.knownRun([run("t1", true)], "t1", "npm test"), "pass");
  assert.equal(Sh.knownRun([run("t1", false)], "t1", "npm test"), "fail");
  assert.equal(Sh.knownRun([run("t1", true)], "t2", "npm test"), null, "other files");
  assert.equal(Sh.knownRun([run("t1", true)], "t1", "npm run check"), null, "another command");
  assert.equal(Sh.knownRun([run("t1", true), run("t1", false)], "t1", "npm test"), null, "a check that flips settles nothing");
  assert.equal(Sh.knownRun([run("t1", true), run("t1", false, { lab: true })], "t1", "npm test"), "fail", "a run in a copy outranks one in your folder");
  assert.equal(Sh.knownRun([run("t1", true, { lab: true }), run("t1", false, { lab: true })], "t1", "npm test"), null, "two runs in copies that disagree");
}

// ── Judging the runs ──
{
  const judge = (merged, sides = {}) => {
    const asked = [];
    return Sh.judge({
      merged: async () => merged,
      alone: async (side) => {
        asked.push(side);
        return sides[side] ?? alone(true);
      },
    }).then((j) => ({ ...j, asked }));
  };
  const pass = await judge(gated(probe(true)));
  assert.equal(pass.verdict, "passes");
  assert.deepEqual(pass.asked, [], "a merge that passes asks nothing of the sides");

  const breaks = await judge(gated(probe(false, { output: "FAIL merged" }), probe(false)));
  assert.equal(breaks.verdict, "breaks");
  assert.equal(breaks.output, "FAIL merged");
  assert.deepEqual(breaks.asked, ["a", "b"]);

  const aOnly = await judge(gated(probe(false), probe(false)), { a: alone(false, { output: "FAIL in a" }) });
  assert.deepEqual([aOnly.verdict, aOnly.side, aOnly.output], ["fails-alone", "a", "FAIL in a"]);
  const bOnly = await judge(gated(probe(false), probe(false)), { b: alone(false) });
  assert.deepEqual([bOnly.verdict, bOnly.side], ["fails-alone", "b"]);
  const both = await judge(gated(probe(false), probe(false)), { a: alone(false), b: alone(false) });
  assert.deepEqual([both.verdict, both.side], ["fails-alone", "both"]);
  // A side known from the run log has no output: the merge's own explains it.
  const known = await judge(gated(probe(false, { output: "FAIL merged" }), probe(false)), { a: alone(false, { known: true, output: "" }) });
  assert.deepEqual([known.verdict, known.side, known.output], ["fails-alone", "a", "FAIL merged"]);

  // Honest about what it could not tell.
  const slow = await judge(gated(probe(false, { timedOut: true, ok: false })));
  assert.deepEqual([slow.verdict, slow.code], ["not-checked", "timed-out"]);
  const flaky = await judge(gated(probe(false), probe(true)));
  assert.deepEqual([flaky.verdict, flaky.code], ["not-checked", "flaky"]);
  assert.deepEqual(flaky.asked, [], "no blame for a check that flips");
  const missing = await judge(gated(probe(false, { output: "npm error Missing script: \"check\"", code: 1 }), probe(false, { output: "npm error Missing script: \"check\"" })));
  assert.deepEqual([missing.verdict, missing.code], ["not-checked", "no-start"]);
  const sideSlow = await judge(gated(probe(false), probe(false)), { b: alone(false, { timedOut: true }) });
  assert.deepEqual([sideSlow.verdict, sideSlow.code, sideSlow.side], ["not-checked", "side-timed-out", "b"]);
  const sideFlaky = await judge(gated(probe(false), probe(false)), { a: alone(false, { flaky: true }) });
  assert.deepEqual([sideFlaky.code, sideFlaky.side], ["side-flaky", "a"]);
  const sideMissing = await judge(gated(probe(false), probe(false)), { a: alone(false, { output: "make: *** No rule to make target 'check'.  Stop." }) });
  assert.deepEqual([sideMissing.code, sideMissing.side], ["side-no-start", "a"]);
  // One side that clearly fails alone is an answer even when the other could not be run.
  const mixed = await judge(gated(probe(false), probe(false)), { a: alone(false), b: alone(false, { timedOut: true }) });
  assert.deepEqual([mixed.verdict, mixed.side], ["fails-alone", "a"]);
  for (const code of ["no-check", "git-old", "timed-out", "busy", "flaky", "no-start", "side-no-start", "side-timed-out", "side-flaky", "copy", "merge", "conflict", "stopped"]) {
    assert.ok(Sh.NOT_CHECKED[code], `a sentence for ${code}`);
  }
}

// ── The failing output ──
{
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i} error: it broke`).join("\n");
  const tail = Sh.failingTail(lines);
  assert.ok(tail.split("\n").length <= 121, "120 lines and a note of what was left out");
  assert.match(tail, /line 299/, "the end is kept");
  assert.ok(tail.length <= 4000);
  assert.equal(Sh.failingTail("FAIL extra.js: boom\ntoken sk-" + "abcdefghijklmnopqrstuvwxyz0123").includes("sk-" + "abcdefghijklmnopqrstuvwxyz0123"), false, "secrets are masked");
  assert.equal(Sh.failingTail(""), "");
  assert.ok(Sh.failingTail("x".repeat(900)).length < 320, "a long line is cut");
  const wide = Array.from({ length: 100 }, (_, i) => `${i} error ${"e".repeat(290)}`).join("\n");
  assert.ok(Sh.failingTail(wide).length <= 4000, "the wire's limit holds for wide output too");
  assert.equal(Sh.lastLines("a\nb\nc", 5), "a\nb\nc");
  assert.equal(Sh.lastLines("a\nb\nc\nd", 2), "… 2 earlier lines\nc\nd");
}

// ── Which pairs a tap tries ──
{
  const pair = (id, a, b, aAt = 0, bAt = 0) => ({ id, a: { key: a, main: a.startsWith("main:") }, b: { key: b, main: b.startsWith("main:") }, aAt, bAt, state: "idle", stale: false, result: null });
  const items = [
    pair("1", "w1", "w2", 5, 4),
    pair("2", "w1", "w3", 5, 9),
    pair("3", "w1", "w4", 5, 1),
    pair("4", "w1", "w5", 5, 7),
    pair("5", "w1", "w6", 5, 8),
    pair("6", "w1", "main:r", 5, 0),
    pair("7", "w2", "w3", 4, 9),
  ];
  assert.deepEqual(Sh.pickFor(items, "w1").map((p) => p.id), ["6", "2", "5", "4"], "main first, then the three most recent others");
  assert.deepEqual(Sh.pickFor(items, "w2").map((p) => p.id), ["7", "1"], "the pairs of that workspace only, whichever side it is on");
  assert.deepEqual(Sh.pickFor(items, "nobody"), []);
  const need = (state, result, stale = false) => Sh.needsCheck({ state, stale, result });
  assert.equal(need("idle", null), true);
  assert.equal(need("idle", { verdict: "passes" }), false);
  assert.equal(need("idle", { verdict: "passes" }, true), true, "a stale answer is asked again");
  assert.equal(need("idle", { verdict: "not-checked" }), true);
  assert.equal(need("running", null), false);
  assert.equal(need("queued", null), false);
  assert.equal(Sh.shaKey("a", "b"), "a:b");
}

// ── The note ──
{
  const tail = Array.from({ length: 5 }, (_, i) => `FAIL ${i}`).join("\n");
  const note = Sh.togetherTell({ other: { title: "Add cache", branch: "feature/cache", main: false }, command: "npm test", tail });
  assert.match(note, /merges cleanly with feature\/cache \(“Add cache”\)/);
  assert.match(note, /`npm test` fails on the merged files/);
  assert.match(note, /passes on each side alone/);
  assert.match(note, /```text\nFAIL 0/);
  assert.match(note, /Don't merge, rebase or push/);
  const main = Sh.togetherTell({ other: { title: "main", branch: "main", main: true }, command: "npm test", tail: "" });
  assert.match(main, /merges cleanly with main as it is now/);
  assert.doesNotMatch(main, /```text/, "no output, no empty block");
  assert.match(main, /Don't push because of this note/);
  assert.doesNotMatch(Sh.togetherTell({ other: { title: "x", branch: null, main: false }, command: "c", tail: "```\nx" }), /```\nx/, "a fence in the output can't close the note's own");
}

// ── Kept across a restart ──
{
  assert.deepEqual(Sh.readKept(undefined), []);
  assert.deepEqual(Sh.readKept("nope"), []);
  assert.deepEqual(Sh.readKept({ list: "nope" }), []);
  const ok = { id: "a|b", key: "s1:s2", result: { verdict: "breaks", side: null, code: null, detail: "", command: "npm test", tail: "FAIL", at: "2026-12-01T10:00:00.000Z", runs: 4 } };
  assert.equal(Sh.readKept({ v: 1, list: [ok, { id: 1 }, null, { id: "x", key: "y", result: { verdict: "nonsense" } }] }).length, 1, "what doesn't read is dropped");
  const odd = Sh.readKept({ list: [{ id: "a", key: "b", result: { verdict: "not-checked", side: "z", code: "made-up", tail: 5, runs: -3 } }] })[0].result;
  assert.deepEqual([odd.side, odd.code, odd.tail, odd.runs], [null, null, "", 0]);
  const inherited = Sh.readKept({ list: [{ id: "a", key: "b", result: { verdict: "not-checked", code: "toString" } }] })[0].result;
  assert.equal(inherited.code, null, "a name from Object.prototype is not a reason code");
  const many = Array.from({ length: 30 }, (_, i) => ({ ...ok, key: `k${i}` }));
  assert.equal(Sh.readKept({ list: many }).length, Sh.KEEP_RESULTS);
}

// ── What the setting and "Told" remember is bounded ──
{
  const bare = (i) => ({ id: `p${i}`, dir: "/w/repo", aSha: `a${i}`, bSha: `b${i}`, a: { key: `a${i}`, main: false, running: false }, b: { key: `b${i}`, main: false, running: false }, aAt: 0, bAt: 0 });
  const quiet = new T.Together({ gate: new Lab.LabGate(1), command: async () => null });
  // A repository with no check Faro may run: the setting records the pair without an answer.
  for (let i = 0; i < 600; i++) quiet.request([bare(i)], "auto");
  await quiet.idle();
  assert.ok(quiet.seen.size <= 500, `the setting's remembered pairs are bounded (${quiet.seen.size})`);
  quiet.dispose();

  const told = new T.Together({ gate: new Lab.LabGate(1), command: async () => null });
  for (let i = 0; i < 600; i++) told.markTold(bare(i));
  assert.ok(told.told.size <= 500, `told pairs are bounded (${told.told.size})`);
  assert.equal(told.isTold(bare(0)), false, "the oldest told pair is forgotten");
  assert.equal(told.isTold(bare(599)), true, "the newest is kept");
  told.dispose();
}

// ── Real git: two branches that merge cleanly and fail together ──
let hasGit = true;
try {
  hasGit = R.gitAtLeast(execFileSync("git", ["--version"], { encoding: "utf8" }));
} catch {
  hasGit = false;
}
if (!hasGit) console.log("together: git 2.38 or newer not found; the real-git tests are skipped");
else {
  const dirs = [];
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  const put = async (dir, rel, body) => {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  const CMD = "node check.js";
  const KEY = "sk-" + "abcdefghijklmnopqrstuvwxyz0123";
  const LIB = "exports.compute = (n) => n * 2;\n";
  const MAIN = 'const { compute } = require("./lib");\nmodule.exports = () => compute(2);\n';
  // w1 renames the function and updates every caller it knows; w2 adds a caller of the old name.
  const LIB_RENAMED = "exports.calc = (n) => n * 2;\n";
  const MAIN_RENAMED = 'const { calc } = require("./lib");\nmodule.exports = () => calc(2);\n';
  const EXTRA = `const { compute } = require("./lib");\nconsole.log("using key ${KEY}");\nmodule.exports = () => compute(3);\n`;

  /**
   * The check: requires every module in src/ except lib.js and exits 1 when one throws. Each run notes
   * which files it saw (extra.js there, and the renamed lib) in `log`, so a test can tell the merged
   * copy from each side's, and count how many times the check ran.
   */
  const checkJs = (log, extra = "") => `const fs = require("fs"), path = require("path");
const src = path.join(__dirname, "src");
const names = fs.readdirSync(src).filter((f) => f.endsWith(".js") && f !== "lib.js").sort();
fs.appendFileSync(${JSON.stringify(log)}, [names.includes("extra.js"), fs.readFileSync(path.join(src, "lib.js"), "utf8").includes("calc")].join(":") + "\\n");
${extra}
let failed = 0;
for (const f of names) {
  try { const m = require(path.join(src, f)); console.log("ok " + f + " " + (typeof m === "function" ? m() : m)); }
  catch (e) { failed++; console.log("FAIL " + f + ": " + e.message); }
}
process.exit(failed ? 1 : 0);
`;

  /** A repo on main with a check, trusted, and two worktrees (branches w1 and w2) cut from it. `log`: where each run of the check writes. */
  async function makeRepo(extra = "") {
    const top = await mkdtemp(join(tmpdir(), "faro-together-"));
    dirs.push(top);
    const repo = join(top, "repo");
    const log = join(top, "runs.log");
    await mkdir(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.autocrlf", "false");
    await put(repo, "src/lib.js", LIB);
    await put(repo, "src/main.js", MAIN);
    await put(repo, "check.js", checkJs(log, extra));
    await put(repo, ".faro/check", `${CMD}\n`);
    await put(repo, ".gitignore", "node_modules/\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
    await trustRepo(repo);
    const a = join(top, "wt-a");
    const b = join(top, "wt-b");
    git(repo, "worktree", "add", "-q", "-b", "w1", a);
    git(repo, "worktree", "add", "-q", "-b", "w2", b);
    return { top, repo, a, b, log };
  }
  const ws = (id, dir, over = {}) => ({ id, dir, title: `Thread ${id}`, activityAt: id === "w1" ? 2 : 1, running: false, lead: { id: `agent-${id}`, title: `Thread ${id}` }, ...over });
  const runsIn = async (log) => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const command = async () => ({ command: CMD, source: "test" });
  const make = (over = {}) => new T.Together({ gate: new Lab.LabGate(1), command, ...over });

  /** Everything a check must not change in a repo: refs, stash, each worktree's HEAD, index, status and files. */
  async function fingerprint(repo, ...trees) {
    const out = { refs: git(repo, "for-each-ref"), stash: git(repo, "stash", "list"), worktrees: git(repo, "worktree", "list").split(/\r?\n/).filter(Boolean).length };
    for (const dir of trees) {
      const gitDir = git(dir, "rev-parse", "--path-format=absolute", "--git-dir").trim();
      const files = {};
      const walk = async (rel) => {
        for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
          if (e.name === ".git") continue;
          const p = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) await walk(p);
          else files[p] = [(await readFile(join(dir, p))).toString("hex"), (await stat(join(dir, p))).mtimeMs];
        }
      };
      await walk("");
      out[dir] = {
        index: (await readFile(join(gitDir, "index")).catch(() => null))?.toString("hex") ?? null,
        status: execFileSync("git", ["status", "--porcelain=v1", "-uall"], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }),
        head: git(dir, "rev-parse", "HEAD"),
        files,
      };
    }
    return out;
  }
  const settle = (...ds) => ds.forEach((d) => git(d, "status", "--porcelain=v1"));
  /** Lab copies of OUR repos that are still on disk (other tests run side by side and make copies of theirs). */
  const copies = async () => {
    const out = [];
    for (const name of await readdir(tmpdir())) {
      if (!/^faro-lab-[0-9a-f]{12}.json$/.test(name)) continue;
      try {
        if (String(JSON.parse(await readFile(join(tmpdir(), name), "utf8")).repo).includes("faro-together-")) out.push(name);
      } catch {
        // Another test's manifest, gone as we read it.
      }
    }
    return out;
  };

  try {
    const sections = [];

    // ── Breaks together: each side passes alone, the merge is clean, the merged files fail ──
    sections.push(async () => {
        const { repo, a, b, log } = await makeRepo();
        await put(a, "src/lib.js", LIB_RENAMED);
        await put(a, "src/main.js", MAIN_RENAMED);
        await put(b, "src/extra.js", EXTRA);
        git(b, "add", "-A");
        git(b, "commit", "-q", "-m", "w2 adds a caller");
        settle(a, b);
        const prints = await fingerprint(repo, a, b);
        const radar = new S.Radar();
        const state = await radar.check([ws("w1", a), ws("w2", b)]);
        assert.equal(state.collisions.length, 0, "git merges them without a word");
        assert.equal(state.cleans.length, 1);
        const pair = state.cleans[0];
        assert.equal(pair.a.workspaceId, "w1");
        assert.equal(pair.b.workspaceId, "w2");
        assert.equal(pair.dir, a);
        assert.equal(pair.aDir, a);
        assert.equal(pair.bDir, b);
        assert.notEqual(pair.aSha, pair.bSha);

        // The merge as a commit: both as parents, nothing points at it, the same two give the same one.
        const built = await T.buildMerge(a, pair.aSha, pair.bSha);
        assert.equal(built.ok, true);
        assert.equal(git(a, "rev-parse", `${built.commit}^1`).trim(), pair.aSha);
        assert.equal(git(a, "rev-parse", `${built.commit}^2`).trim(), pair.bSha);
        assert.equal(git(a, "log", "-1", "--format=%s", built.commit).trim(), "faro: together");
        assert.equal(git(a, "rev-parse", `${built.commit}^{tree}`).trim(), built.tree);
        assert.equal(git(a, "branch", "--all", "--contains", built.commit).trim(), "", "no branch holds it");
        assert.equal((await T.buildMerge(a, pair.aSha, pair.bSha)).commit, built.commit);
        // Two that conflict (or a commit that isn't one) are not built.
        const clash = await T.buildMerge(a, pair.aSha, "0".repeat(40));
        assert.equal(clash.ok, false);

        let kept = null;
        const store = { read: () => kept, write: (v) => void (kept = JSON.parse(JSON.stringify(v))) };
        const together = make({ store });
        assert.equal(together.request(state.cleans, "asked"), 1);
        assert.equal(together.status(pair.id), "running", "one pair at a time, started at once");
        assert.equal(together.request(state.cleans, "asked"), 0, "the same pair is not queued twice");
        await together.idle();
        assert.equal(together.status(pair.id), "idle");
        const found = together.resultFor(pair);
        assert.equal(found.stale, false);
        const r = found.result;
        assert.equal(r.verdict, "breaks");
        assert.equal(r.side, null);
        assert.equal(r.code, null);
        assert.equal(r.command, CMD);
        assert.match(r.tail, /FAIL extra\.js: .*compute is not a function/);
        assert.doesNotMatch(r.tail, new RegExp(KEY), "secrets in the output are masked");
        assert.ok(r.tail.split("\n").length <= 121);
        assert.equal(r.runs, 4, "the merge twice (a failure is confirmed), then each side once");
        // The merged copy saw both changes; each side was run alone in a copy of its own files.
        assert.deepEqual(await runsIn(log), ["true:true", "true:true", "false:true", "true:false"]);

        // Nothing of yours moved: refs, stash, index, status and files, and no copy is left.
        assert.deepEqual(await fingerprint(repo, a, b), prints, "the check leaves your repo alone");

        // Asked again at the same two states: the answer is kept, nothing runs.
        assert.equal(together.request(state.cleans, "asked"), 0);
        assert.equal((await runsIn(log)).length, 4);

        // The screens' view of it.
        const items = together.items(state.cleans, new Map([[normPath(a), CMD]]));
        assert.equal(items.length, 1);
        assert.equal(items[0].result.verdict, "breaks");
        assert.equal(items[0].stale, false);
        assert.equal(items[0].state, "idle");
        assert.equal(items[0].command, CMD);
        assert.equal(items[0].told, false);
        assert.equal(Sh.needsCheck(items[0]), false);
        assert.equal(together.items(state.cleans, new Map())[0].command, null, "a folder with no check says so");

        // A side changes: the old answer stays on screen, marked as from before the changes.
        await put(b, "src/extra.js", `${EXTRA}// touched\n`);
        const next = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w2"]) });
        const moved = next.cleans[0];
        assert.notEqual(moved.bSha, pair.bSha);
        const stale = together.resultFor(moved);
        assert.equal(stale.stale, true);
        assert.equal(stale.result.verdict, "breaks");
        const staleItem = together.items(next.cleans, new Map())[0];
        assert.equal(staleItem.stale, true);
        assert.equal(Sh.needsCheck(staleItem), true);
        // Checked again: w1's files didn't change, so its answer is already in the run log and it isn't run again.
        assert.equal(together.request(next.cleans, "asked"), 1);
        await together.idle();
        const again = together.resultFor(moved);
        assert.equal(again.stale, false);
        assert.equal(again.result.verdict, "breaks");
        assert.equal(again.result.runs, 3, "the merge twice and w2 alone; w1 alone was answered before");
        assert.equal((await runsIn(log)).length, 7);
        // Back to the earlier files: that answer is still there, not stale.
        await put(b, "src/extra.js", EXTRA);
        const back = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w2"]) });
        assert.equal(together.resultFor(back.cleans[0]).stale, false);
        assert.equal(together.request(back.cleans, "asked"), 0);
        // The newest answers are kept for a restart.
        assert.equal(kept.list.length, 2, "one answer for each pair of states");
        const reborn = make({ store });
        assert.equal(reborn.resultFor(back.cleans[0]), null, "before it reads what was kept");
        reborn.load();
        const loaded = reborn.resultFor(back.cleans[0]);
        assert.equal(loaded.stale, false);
        assert.equal(loaded.result.verdict, "breaks", "a restart keeps what was found");
        assert.equal(reborn.request(back.cleans, "asked"), 0, "and doesn't run it again");
    });

    // ── A side fails on its own: the merge isn't what breaks it. A side already in the run log isn't run again ──
    sections.push(async () => {
        const { repo, a, b, log } = await makeRepo();
        await put(a, "src/bad.js", 'throw new Error("bad on its own");\n');
        await put(b, "src/extra.js", `const { compute } = require("./lib");\nmodule.exports = () => compute(3);\n`);
        git(b, "add", "-A");
        git(b, "commit", "-q", "-m", "w2 adds a caller");
        const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
        const pair = state.cleans[0];
        assert.ok(pair, "clean");
        // Faro's own log already knows w2 passes at exactly these files: it is not run again.
        const tree = await Lab.treeOfCommit(a, pair.bSha);
        Lab.recordRun(b, { tree, command: CMD, ok: true, at: new Date().toISOString(), ms: 5, lab: true });
        const together = make();
        together.request(state.cleans, "asked");
        await together.idle();
        const r = together.resultFor(pair).result;
        assert.equal(r.verdict, "fails-alone");
        assert.equal(r.side, "a");
        assert.match(r.tail, /FAIL bad\.js: bad on its own/);
        assert.equal(r.runs, 4, "the merge twice and w1 twice; w2 came from the log");
        assert.equal((await runsIn(log)).length, 4);
        void repo;
    });

    // ── Both fail on their own, and a passing merge ──
    sections.push(async () => {
        const { a, b, log } = await makeRepo();
        await put(a, "src/bad.js", 'throw new Error("bad in a");\n');
        await put(b, "src/worse.js", 'throw new Error("bad in b");\n');
        git(b, "add", "-A");
        git(b, "commit", "-q", "-m", "w2");
        const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
        const together = make();
        together.request(state.cleans, "asked");
        await together.idle();
        const r = together.resultFor(state.cleans[0]).result;
        assert.deepEqual([r.verdict, r.side], ["fails-alone", "both"]);
        assert.equal((await runsIn(log)).length, 6, "the merge twice, each side twice");
    });
    sections.push(async () => {
        const { a, b, log } = await makeRepo();
        await put(a, "src/main.js", `${MAIN}// a comment\n`);
        await put(b, "docs.txt", "notes\n");
        const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
        const together = make();
        together.request(state.cleans, "asked");
        await together.idle();
        const r = together.resultFor(state.cleans[0]).result;
        assert.deepEqual([r.verdict, r.side, r.tail, r.runs], ["passes", null, "", 1], "a pass is one run and no blame");
        assert.equal((await runsIn(log)).length, 1);
        // The pass is in the run log: the same merged files are not run again for another pair of commits.
        const items = together.items(state.cleans, new Map());
        assert.equal(items[0].result.verdict, "passes");
        assert.equal(Sh.needsCheck(items[0]), false);
    });

    // ── A check that flips says nothing; a slow one is not blamed on anyone ──
    sections.push(async () => {
        const top = await mkdtemp(join(tmpdir(), "faro-together-flip-"));
        dirs.push(top);
        const flag = join(top, "flag");
        const { a, b, log } = await makeRepo(`if (!fs.existsSync(${JSON.stringify(flag)})) { fs.writeFileSync(${JSON.stringify(flag)}, "1"); console.log("FAIL flipped"); process.exit(1); }`);
        await put(a, "src/main.js", `${MAIN}// a\n`);
        await put(b, "docs.txt", "notes\n");
        const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
        const together = make();
        together.request(state.cleans, "asked");
        await together.idle();
        const r = together.resultFor(state.cleans[0]).result;
        assert.deepEqual([r.verdict, r.code, r.tail], ["not-checked", "flaky", ""]);
        assert.equal((await runsIn(log)).length, 2, "no side was run: there is nobody to blame");
    });
    sections.push(async () => {
        const { a, b } = await makeRepo("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);");
        await put(a, "src/main.js", `${MAIN}// a\n`);
        await put(b, "docs.txt", "notes\n");
        const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
        const together = make({ timeoutMs: 1500 });
        together.request(state.cleans, "asked");
        await together.idle();
        const r = together.resultFor(state.cleans[0]).result;
        assert.deepEqual([r.verdict, r.code], ["not-checked", "timed-out"]);
        assert.equal(r.runs, 1);
    });

    // ── A shutdown stops the check that is running and removes its copy ──
    sections.push(async () => {
      const { a, b, log } = await makeRepo("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);");
      await put(a, "src/main.js", `${MAIN}// a\n`);
      await put(b, "docs.txt", "notes\n");
      const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
      const together = make();
      together.request(state.cleans, "asked");
      for (let i = 0; i < 240 && !(await runsIn(log)).length; i++) await new Promise((done) => setTimeout(done, 250));
      assert.equal((await runsIn(log)).length, 1, "the check started in the copy");
      const began = Date.now();
      together.dispose();
      await together.idle();
      assert.ok(Date.now() - began < 20_000, "it did not wait out the two-minute check");
      assert.equal(together.resultFor(state.cleans[0]), null, "a run that was cut short says nothing");
      assert.equal(together.request(state.cleans, "asked"), 0, "and nothing is queued after a shutdown");
      assert.equal((await runsIn(log)).length, 1, "nothing else ran");
    });

    // ── No check, a busy lab, a side mid-turn: the tap says why, the setting stays quiet ──
    sections.push(async () => {
        const { a, b, log } = await makeRepo();
        await put(a, "src/main.js", `${MAIN}// a\n`);
        await put(b, "docs.txt", "notes\n");
        const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
        const pair = state.cleans[0];

        const none = make({ command: async () => null });
        none.request(state.cleans, "auto");
        await none.idle();
        assert.equal(none.resultFor(pair), null, "no check Faro may run unasked: nothing to report");
        assert.equal(none.request(state.cleans, "auto"), 0, "and not asked again at the same files");
        none.request(state.cleans, "asked");
        await none.idle();
        const said = none.resultFor(pair).result;
        assert.deepEqual([said.verdict, said.code], ["not-checked", "no-check"]);

        const gate = new Lab.LabGate(1);
        const top = (await Lab.repoTop(a)).top;
        const release = gate.acquire(top);
        assert.equal(typeof release, "function");
        const busy = make({ gate });
        busy.request(state.cleans, "auto");
        await busy.idle();
        assert.equal(busy.resultFor(pair), null, "the setting waits for the lab");
        busy.request(state.cleans, "asked");
        await busy.idle();
        const told = busy.resultFor(pair).result;
        assert.deepEqual([told.verdict, told.code], ["not-checked", "busy"]);
        assert.match(told.detail, /already running/);
        assert.equal((await runsIn(log)).length, 0, "nothing ran while the lab held the repo");
        release();
        assert.equal(busy.request(state.cleans, "auto"), 1, "free again: the setting tries once more");
        await busy.idle();
        assert.equal(busy.resultFor(pair).result.verdict, "passes");
        assert.equal(gate.size, 0, "the gate is released");
        assert.equal(busy.request(state.cleans, "auto"), 0, "once per pair of states");

        // A side that is mid-turn is not checked by the setting: its files are still moving.
        const moving = make();
        const midTurn = { ...pair, a: { ...pair.a, running: true } };
        assert.equal(moving.request([midTurn], "auto"), 0);
        assert.equal(moving.request([midTurn], "asked"), 1, "a tap is yours to make");
        await moving.idle();
    });

    // Four at a time: each makes throwaway copies, and the rest of the suite is running beside this file.
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < sections.length) await sections[next++]();
      }),
    );

    // ── The wire: the two taps, the note to each agent, and the setting ──
    {
      const { repo, a, b, log } = await makeRepo();
      await put(a, "src/lib.js", LIB_RENAMED);
      await put(a, "src/main.js", MAIN_RENAMED);
      await put(b, "src/extra.js", EXTRA);
      git(b, "add", "-A");
      git(b, "commit", "-q", "-m", "w2 adds a caller");
      void repo;

      const meta = new Map([["agent-w1", {}], ["agent-w2", {}]]);
      const status = new Map([["agent-w1", "idle"], ["agent-w2", "running"]]);
      const sent = [];
      const agentRow = (id, wsId, title) => ({ agent: { id, title, cwd: wsId === "w1" ? a : b, workspaceId: wsId, status: status.get(id), parentAgentId: null, background: false, labels: {}, metadata: meta.get(id), lastActivityAt: "2026-12-01T10:00:00.000Z" } });
      const paseo = {
        workspaces: {
          list: async () => ({
            entries: [
              { id: "w1", workspaceDirectory: a, title: "Rename compute", activityAt: "2026-12-01T10:00:00.000Z" },
              { id: "w2", workspaceDirectory: b, title: "Add a caller", activityAt: "2026-12-01T09:00:00.000Z" },
            ],
            pageInfo: { hasMore: false },
          }),
        },
        agents: {
          list: async (opts) => ({ entries: [agentRow("agent-w1", "w1", "Rename compute"), agentRow("agent-w2", "w2", "Add a caller")].filter((e) => !opts?.filter?.statuses || opts.filter.statuses.includes(e.agent.status)), pageInfo: { hasMore: false } }),
          ref: (id) => ({
            refresh: async () => undefined,
            current: () => ({ id, status: status.get(id), metadata: meta.get(id) }),
            send: async (text) => void sent.push([id, text]),
            setMetadata: async (patch) => void Object.assign(meta.get(id), patch),
          }),
        },
      };
      const handlers = new Map();
      const server = { handle: (contract, fn) => void handlers.set(contract.name, fn) };
      let values = { radar: true, radarTell: "off", radarTogether: false };
      const gate = new Lab.LabGate(1);
      const wire = W.registerRadar(server, { values: async () => values, paseo: () => paseo, gate });
      try {
        assert.equal(radarCheckTogether.name, "faro.radar.together");
        const read = (input = {}) => handlers.get(radarRead.name)(input, { paseo });
        const until = async (test, what) => {
          let view = await read();
          for (let i = 0; i < 160 && !test(view); i++) {
            await new Promise((done) => setTimeout(done, 250));
            view = await read();
          }
          assert.ok(test(view), what);
          return view;
        };
        let view = await until((v) => v.at && !v.computing, "the radar looked");
        assert.equal(view.collisions.length, 0);
        assert.equal(view.together.length, 1, "the clean pair is offered");
        const item = view.together[0];
        assert.deepEqual([item.state, item.result, item.stale, item.told], ["idle", null, false, false]);
        assert.equal(item.command, CMD, "what a tap would run is shown");
        assert.equal(item.a.title, "Rename compute");
        assert.equal((await runsIn(log)).length, 0, "the setting is off: nothing ran by itself");

        const together = handlers.get("faro.radar.together");
        const none = await together({}, { paseo });
        assert.equal(none.ok, false);
        assert.deepEqual(await together({ id: "nope|nope" }, { paseo }), { ok: false, message: "Those two don't merge cleanly any more.", started: 0 });
        const asked = await together({ workspaceId: "w1" }, { paseo });
        assert.deepEqual([asked.ok, asked.started], [true, 1]);
        const during = (await read()).together[0];
        assert.notEqual(during.state, "idle", "the screen can say it is checking");
        assert.equal((await together({ workspaceId: "w1" }, { paseo })).message, "Already checking.");
        view = await until((v) => v.together[0]?.result, "the check answered");
        const done = view.together[0];
        assert.equal(done.result.verdict, "breaks");
        assert.equal(done.state, "idle");
        assert.equal(done.stale, false);
        assert.equal(done.told, false);
        assert.match(done.result.tail, /compute is not a function/);
        assert.doesNotMatch(JSON.stringify(view), new RegExp(KEY), "nothing on the wire carries the secret");
        assert.doesNotThrow(() => radarRead.output.parse(view), "the view is what the contract says");
        assert.equal((await together({ id: item.id }, { paseo })).message, "They were checked on these files already.");
        assert.equal(sent.length, 0, "nothing is sent until you tap");
        assert.equal(gate.size, 0);

        // Tell both: one note to each lead agent, the other's name, the failing output, no secrets.
        const tell = handlers.get("faro.radar.tell");
        const r = await tell({ id: item.id }, { paseo });
        assert.equal(r.told, 2);
        assert.equal(r.queued, 1, "the thread mid-turn gets it at the end of its turn");
        assert.match(r.message, /Told both/);
        assert.equal(sent.length, 1);
        const [toId, text] = sent[0];
        assert.equal(toId, "agent-w1");
        assert.match(text, /merges cleanly with w2 \(“Add a caller”\)/);
        assert.match(text, /`node check\.js` fails on the merged files/);
        assert.match(text, /passes on each side alone/);
        assert.match(text, /FAIL extra\.js: .*compute is not a function/);
        assert.doesNotMatch(text, new RegExp(KEY), "secrets are masked");
        assert.ok(text.split("\n").length < 160, "120 lines of output at most");
        assert.match(text, /Don't merge, rebase or push/);
        assert.match(JSON.stringify(meta.get("agent-w2")), /merges cleanly with w1/);
        assert.match(JSON.stringify(meta.get("agent-w1")), /together:/, "what was told is kept on the thread");
        view = await read();
        assert.equal(view.together[0].told, true);
        // A second tap does not queue the same note again.
        const second = await tell({ id: item.id }, { paseo });
        assert.equal(second.told, 2);
        assert.equal(sent.length, 1);
        assert.equal(JSON.stringify(meta.get("agent-w2")).split("merges cleanly with w1").length, 2, "queued once");

        // The files moved on: the old answer is stale and a note about it is refused.
        await put(b, "src/extra.js", `${EXTRA}// touched\n`);
        await wire.radar.check(await W.readInput(paseo), { fresh: new Set(["w2"]) });
        view = await read();
        assert.equal(view.together[0].stale, true);
        assert.equal(view.together[0].result.verdict, "breaks");
        await assert.rejects(() => tell({ id: item.id }, { paseo }), /changed since the check/);
        // An id that is neither a clash nor a clean pair is the old answer.
        await assert.rejects(() => tell({ id: "nope" }, { paseo }), /don't conflict any more/);

        // Off: nothing is read.
        values = { radar: false, radarTell: "off", radarTogether: false };
        const off = await read();
        assert.deepEqual([off.enabled, off.together], [false, []]);
        assert.deepEqual(await together({ id: item.id }, { paseo }), { ok: false, message: "The collision radar is off.", started: 0 });
      } finally {
        wire.dispose();
      }
    }

    // ── The setting: a turn ends, the pair is checked by itself, once, and nobody is told ──
    {
      const { a, b, log } = await makeRepo();
      await put(a, "src/lib.js", LIB_RENAMED);
      await put(a, "src/main.js", MAIN_RENAMED);
      await put(b, "src/extra.js", EXTRA);
      git(b, "add", "-A");
      git(b, "commit", "-q", "-m", "w2 adds a caller");
      const sent = [];
      const meta = new Map([["agent-w1", {}], ["agent-w2", {}]]);
      const agentRow = (id, wsId, title) => ({ agent: { id, title, cwd: wsId === "w1" ? a : b, workspaceId: wsId, status: "idle", parentAgentId: null, background: false, labels: {}, metadata: meta.get(id), lastActivityAt: "2026-12-01T10:00:00.000Z" } });
      const paseo = {
        workspaces: {
          list: async () => ({
            entries: [
              { id: "w1", workspaceDirectory: a, title: "Rename compute", activityAt: "2026-12-01T10:00:00.000Z" },
              { id: "w2", workspaceDirectory: b, title: "Add a caller", activityAt: "2026-12-01T09:00:00.000Z" },
            ],
            pageInfo: { hasMore: false },
          }),
        },
        agents: {
          list: async () => ({ entries: [agentRow("agent-w1", "w1", "Rename compute"), agentRow("agent-w2", "w2", "Add a caller")], pageInfo: { hasMore: false } }),
          ref: (id) => ({ refresh: async () => undefined, current: () => ({ id, status: "idle", metadata: meta.get(id) }), send: async (text) => void sent.push([id, text]), setMetadata: async (patch) => void Object.assign(meta.get(id), patch) }),
        },
      };
      const handlers = new Map();
      const server = { handle: (contract, fn) => void handlers.set(contract.name, fn) };
      const wire = W.registerRadar(server, { values: async () => ({ radar: true, radarTell: "tell", radarTogether: true }), paseo: () => paseo });
      try {
        const read = (input = {}) => handlers.get(radarRead.name)(input, { paseo });
        // The panel of w1 is open: its workspace is read again, which is what a turn ending there does.
        let view = await read({ cwd: a });
        for (let i = 0; i < 200 && !view.together[0]?.result; i++) {
          await new Promise((done) => setTimeout(done, 250));
          view = await read({ cwd: a });
        }
        assert.equal(view.together[0]?.result?.verdict, "breaks", "checked without a tap");
        await wire.together.idle();
        assert.equal((await runsIn(log)).length, 4);
        assert.equal(sent.length, 0, "a break is told only on your tap, even with radarTell on");
        await read({ cwd: a });
        await wire.together.idle();
        assert.equal((await runsIn(log)).length, 4, "once per pair of states");
      } finally {
        wire.dispose();
      }
    }

    // No lab copy of ours is left in the temp folder.
    assert.deepEqual(await copies(), [], "every copy was removed");
  } finally {
    for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

console.log("together tests passed");

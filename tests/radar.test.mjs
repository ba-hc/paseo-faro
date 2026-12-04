import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const R = await load("/shared/radar.ts");
const S = await load("/server/radar.ts");
const W = await load("/server/radar-wire.ts");
const C = await load("/shared/contracts.ts");
const RC = await load("/shared/radar-contracts.ts");
const Mem = await load("/shared/memory.ts");

// ── A drive root is a folder, not a drive-relative path ──
assert.equal(Mem.projectFromCommonDir("C:/.git"), "C:/");
// A file saved with a Windows byte-order mark still has its first record.
{
  const record = Mem.cleanRecord({ kind: "note", id: "bom", project: "p", said: "Still here", at: "2026-01-01T00:00:00.000Z" });
  assert.equal(Mem.parseRecords(`\uFEFF${Mem.toLine(record)}`).length, 1);
}

// ── Reading git's answer: clean ──
const T1 = "1b0c0fbbc4109ea90536915145c854b8550188e7";
{
  const clean = R.parseMergeTree(`${T1}\n`, 0);
  assert.equal(clean.clean, true);
  assert.equal(clean.tree, T1);
  assert.deepEqual(clean.conflicts, []);
  assert.equal(R.parseMergeTree(`${T1}\0`, 0).clean, true, "-z output, clean");
  assert.equal(R.parseMergeTree(`${"a".repeat(64)}\n`, 0).clean, true, "a sha-256 repository");
}

// ── Reading git's answer: conflicts, text (as git 2.56 prints them) ──
{
  const text = [
    T1,
    "a.txt",
    "d.txt",
    "new.txt",
    "",
    "Auto-merging a.txt",
    "CONFLICT (content): Merge conflict in a.txt",
    "CONFLICT (modify/delete): d.txt deleted in B and modified in A.  Version A of d.txt left in tree.",
    "Auto-merging new.txt",
    "CONFLICT (add/add): Merge conflict in new.txt",
    "",
  ].join("\n");
  const m = R.parseMergeTree(text, 1);
  assert.equal(m.clean, false);
  assert.equal(m.error, null);
  assert.deepEqual(m.conflicts, [
    { path: "a.txt", kind: "content" },
    { path: "d.txt", kind: "modify-delete" },
    { path: "new.txt", kind: "add-add" },
  ]);
  // CRLF output (a Windows terminal) reads the same.
  assert.deepEqual(R.parseMergeTree(text.replace(/\n/g, "\r\n"), 1).conflicts, m.conflicts);

  const more = [
    "415b439c5d6f9b86148c091fd56cea7a7d4a76e8",
    "bin.dat",
    "mod.txt",
    "ren-A.txt",
    "ren-B.txt",
    "ren.txt",
    "ren2-A.txt",
    "ren2-B.txt",
    "ren2.txt",
    "",
    "warning: Cannot merge binary files: bin.dat (A vs. B)",
    "Auto-merging bin.dat",
    "CONFLICT (content): Merge conflict in bin.dat",
    "CONFLICT (file/directory): directory in the way of dirfile from B; moving it to dirfile~B instead.",
    "CONFLICT (modify/delete): mod.txt deleted in B and modified in A.  Version A of mod.txt left in tree.",
    "CONFLICT (rename/rename): ren.txt renamed to ren-A.txt in A and to ren-B.txt in B.",
    "CONFLICT (rename/rename): ren2.txt renamed to ren2-A.txt in A and to ren2-B.txt in B.",
    "",
  ].join("\n");
  assert.deepEqual(R.parseMergeTree(more, 1).conflicts, [
    { path: "bin.dat", kind: "content" },
    { path: "dirfile", kind: "other" },
    { path: "mod.txt", kind: "modify-delete" },
    { path: "ren.txt", kind: "rename" },
    { path: "ren2.txt", kind: "rename" },
  ]);
  // A rename that the other side deleted.
  const del = [T1, "old.ts", "", "CONFLICT (rename/delete): old.ts renamed to new.ts in A, but deleted in B.", ""].join("\n");
  assert.deepEqual(R.parseMergeTree(del, 1).conflicts, [{ path: "old.ts", kind: "rename" }]);
}

// ── Reading git's answer: conflicts, -z (what the radar runs) ──
{
  const z = (...f) => f.join("\0");
  const note = (paths, type, text) => z(String(paths.length), ...paths, type, text) + "\0";
  const names = ["bin.dat", "mod.txt", "ren-A.txt", "ren-B.txt", "ren.txt", "ren2-A.txt", "ren2-B.txt", "ren2.txt"];
  const raw =
    z("415b439c5d6f9b86148c091fd56cea7a7d4a76e8", ...names, "") +
    "\0" +
    note(["bin.dat"], "CONFLICT (binary)", "warning: Cannot merge binary files: bin.dat (A vs. B)\n") +
    note(["bin.dat"], "Auto-merging", "Auto-merging bin.dat\n") +
    note(["bin.dat"], "CONFLICT (contents)", "CONFLICT (content): Merge conflict in bin.dat\n") +
    note(["dirfile~B", "dirfile"], "CONFLICT (file/directory)", "CONFLICT (file/directory): directory in the way of dirfile from B; moving it to dirfile~B instead.\n") +
    note(["mod.txt"], "CONFLICT (modify/delete)", "CONFLICT (modify/delete): mod.txt deleted in B and modified in A.  Version A of mod.txt left in tree.\n") +
    note(["ren.txt", "ren-A.txt", "ren-B.txt"], "CONFLICT (rename/rename)", "CONFLICT (rename/rename): ren.txt renamed to ren-A.txt in A and to ren-B.txt in B.\n") +
    note(["ren2.txt", "ren2-A.txt", "ren2-B.txt"], "CONFLICT (rename/rename)", "CONFLICT (rename/rename): ren2.txt renamed to ren2-A.txt in A and to ren2-B.txt in B.\n");
  const m = R.parseMergeTree(raw, 1);
  assert.equal(m.error, null);
  assert.deepEqual(m.conflicts, [
    { path: "bin.dat", kind: "content" },
    { path: "dirfile", kind: "other" },
    { path: "mod.txt", kind: "modify-delete" },
    { path: "ren.txt", kind: "rename" },
    { path: "ren2.txt", kind: "rename" },
  ]);
  // add/add, and a path with spaces and an accent that -z leaves alone.
  const odd = z(T1, "src/diseño ñ.ts", "") + "\0" + note(["src/diseño ñ.ts"], "CONFLICT (contents)", "CONFLICT (add/add): Merge conflict in src/diseño ñ.ts\n");
  assert.deepEqual(R.parseMergeTree(odd, 1).conflicts, [{ path: "src/diseño ñ.ts", kind: "add-add" }]);
  // Names but no messages (git told us only which files): they clash in some way.
  assert.deepEqual(R.parseMergeTree(z(T1, "a.txt", "", ""), 1).conflicts, [{ path: "a.txt", kind: "content" }]);
}

// ── Reading git's answer: errors ──
{
  assert.match(R.parseMergeTree("fatal: refusing to merge unrelated histories\n", 128).error, /unrelated/);
  // git also exits 1 for a bad ref: that is an error, not a conflict.
  const bad = R.parseMergeTree("merge-tree: nonexistent - not something we can merge\n", 1);
  assert.equal(bad.clean, false);
  assert.ok(bad.error);
  assert.ok(R.parseMergeTree("", 0).error, "no output is no answer");
  assert.ok(R.parseMergeTree("", null).error, "git killed on a timeout");
  assert.equal(R.kindOf("CONFLICT (contents)"), "content");
  assert.equal(R.kindOf("CONFLICT (distinct types): x"), "other");
  assert.equal(R.kindOf("CONFLICT (directory rename split)"), "rename");
  assert.equal(R.kindOf("Auto-merging"), "other");
}

// ── git's version ──
assert.equal(R.gitAtLeast("git version 2.56.1.windows.1"), true);
assert.equal(R.gitAtLeast("git version 2.38.0"), true);
assert.equal(R.gitAtLeast("git version 2.37.9"), false);
assert.equal(R.gitAtLeast("git version 1.9.5"), false);
assert.equal(R.gitAtLeast("git version 3.0.0"), true);
assert.equal(R.gitAtLeast(""), false);

// ── Merge order ──
{
  const side = (o = {}) => ({ main: false, running: false, lines: 10, ...o });
  assert.deepEqual(R.mergeOrder(side(), side({ main: true })), { first: "b", why: "main" }, "main is never asked to move");
  assert.deepEqual(R.mergeOrder(side({ main: true }), side({ running: true })), { first: "a", why: "main" });
  assert.deepEqual(R.mergeOrder(side({ running: true }), side()), { first: "b", why: "finished" }, "a finished side goes before a running one");
  assert.deepEqual(R.mergeOrder(side(), side({ running: true, lines: 1 })), { first: "a", why: "finished" }, "even when the running one is smaller");
  assert.deepEqual(R.mergeOrder(side({ lines: 50 }), side({ lines: 5 })), { first: "b", why: "smaller" });
  assert.deepEqual(R.mergeOrder(side({ lines: 5, running: true }), side({ lines: 50, running: true })), { first: "a", why: "smaller" });
  assert.deepEqual(R.mergeOrder(side(), side()), { first: "a", why: "tie" });
}

// ── Pair selection ──
{
  const sha = (c) => c.repeat(40);
  const parts = [
    { key: "w1", repo: "r1", sha: sha("a") },
    { key: "w2", repo: "r1", sha: sha("b") },
    { key: "w3", repo: "r1", sha: null },
    { key: "main:r1", repo: "r1", sha: sha("c") },
    { key: "w4", repo: "r2", sha: sha("d") },
    { key: "w5", repo: "r2", sha: sha("d") },
    { key: "main:r2", repo: "r2", sha: sha("e") },
  ];
  assert.deepEqual(
    R.pickPairs(parts).map(([a, b]) => `${a.key}+${b.key}`),
    ["w1+w2", "w1+main:r1", "w2+main:r1", "w4+main:r2", "w5+main:r2"],
    "same repo only, a side with no state is left out, the same commit does not pair with itself",
  );
  assert.equal(R.bothChanged({ base: "t0", a: "t1", b: "t2" }), true);
  assert.equal(R.bothChanged({ base: "t0", a: "t0", b: "t2" }), false, "one side has nothing since the fork");
  assert.equal(R.bothChanged({ base: "t0", a: "t1", b: "t0" }), false);
  assert.equal(R.pairKey("b", "a"), R.pairKey("a", "b"));
  // The most recent eight of a repository.
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, activityAt: i * 10 }));
  const top = R.recentFirst(many);
  assert.equal(top.length, 8);
  assert.deepEqual(top.map((w) => w.id), ["w11", "w10", "w9", "w8", "w7", "w6", "w5", "w4"]);
  assert.deepEqual(R.recentFirst([{ id: "b", activityAt: 1 }, { id: "a", activityAt: 1 }]).map((w) => w.id), ["a", "b"], "ties keep one order");
  const files = R.pairFiles([{ path: "a", kind: "content" }, { path: "a", kind: "rename" }, { path: "b", kind: "add-add" }]);
  assert.deepEqual(files.map((f) => f.path), ["a", "b"]);
  assert.equal(R.pairKind([{ path: "a", kind: "content" }, { path: "b", kind: "content" }]), "content");
  assert.equal(R.pairKind([{ path: "a", kind: "content" }, { path: "b", kind: "add-add" }]), "mixed");
  assert.equal(R.numstatLines("3\t1\ta.ts\n-\t-\timg.png\n10\t0\tb.ts\n"), 14);
}

// ── Words and the note ──
{
  assert.equal(R.minutesSince("2026-12-01T10:00:00.000Z", Date.parse("2026-12-01T10:12:30.000Z")), 12);
  assert.equal(R.minutesSince("nope", 5), 0);
  assert.deepEqual(R.ageWords(0), null);
  assert.deepEqual(R.ageWords(12), { n: 12, unit: "min" });
  assert.deepEqual(R.ageWords(185), { n: 3, unit: "h" });
  assert.deepEqual(R.ageWords(3000), { n: 2, unit: "d" });
  // The diff is cut at 120 lines, says how many it left out, and cuts a long line.
  const long = Array.from({ length: 200 }, (_, i) => `+line ${i}`).join("\n");
  const cut = R.trimDiff(long);
  assert.equal(cut.split("\n").length, 121);
  assert.match(cut, /… 80 more lines not shown\.$/);
  assert.equal(R.trimDiff("+short\n"), "+short");
  assert.equal(R.trimDiff(""), "");
  assert.ok(R.trimDiff("+" + "x".repeat(900)).length < 320);

  const files = [{ path: "src/api/session.ts", kind: "content" }, { path: "docs/a.md", kind: "modify-delete" }];
  const note = R.tellText({ other: { title: "Add cache", branch: "feature/cache", main: false }, files, diff: "-old\n+new", mergeFirst: "other" });
  assert.match(note, /conflict with feature\/cache \(“Add cache”\)/);
  assert.match(note, /- src\/api\/session\.ts \(both edit\)/);
  assert.match(note, /- docs\/a\.md \(one deletes it, the other edits it\)/);
  assert.match(note, /```diff\n-old\n\+new\n```/);
  assert.match(note, /Faro suggests feature\/cache/);
  assert.match(note, /Don't merge, rebase or push/);
  const main = R.tellText({ other: { title: "main", branch: "main", main: true }, files, diff: "", mergeFirst: "main" });
  assert.match(main, /main moved/);
  assert.match(main, /Rebase onto main or adapt/);
  assert.doesNotMatch(main, /```diff/, "no diff, no empty block");
  // A diff that carries a code fence can't close the note's own.
  assert.doesNotMatch(R.tellText({ other: { title: "x", branch: null, main: false }, files, diff: "+```\n+x", mergeFirst: null }), /\+```/);
}

// ── Settings ──
{
  const parsed = C.faroSettings.schema.parse({});
  assert.equal(parsed.radar, true);
  assert.equal(parsed.radarTell, "off", "a note wakes an agent: off until you turn it on");
  assert.equal(C.faroSettings.schema.safeParse({ radarTell: "sometimes" }).success, false);
}

// ── The workspace list: a Windows network share is a folder too ──
{
  const paseo = {
    workspaces: { list: async () => ({ entries: [{ id: "ws-unc", workspaceDirectory: "\\\\server\\share\\repo", title: "Share" }], pageInfo: { hasMore: false } }) },
    agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
  };
  assert.deepEqual((await W.readInput(paseo)).map((w) => w.id), ["ws-unc"]);
}

// A daemon that keeps answering "more" with the same cursor must not keep the radar reading for ever.
{
  let calls = 0;
  const paseo = {
    workspaces: { list: async () => (++calls, { entries: [], pageInfo: { hasMore: true, nextCursor: "same" } }) },
    agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
  };
  assert.deepEqual(await W.readInput(paseo), []);
  assert.ok(calls <= 2, `workspace pages read: ${calls}`);
}

// ── Real git: two worktrees ──
let hasGit = true;
try {
  hasGit = R.gitAtLeast(execFileSync("git", ["--version"], { encoding: "utf8" }));
} catch {
  hasGit = false;
}
if (!hasGit) console.log("radar: git 2.38 or newer not found; the real-git tests are skipped");
else {
  const dirs = [];
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const BASE = ["one", "two", "three", "four", "five", "six", "seven"].join("\n") + "\n";

  /** A repo on main with a.txt, b.txt and c.txt (and `extra` files), and two worktrees (branches w1 and w2) cut from it. */
  async function makeRepo(extra = {}) {
    const top = await mkdtemp(join(tmpdir(), "faro-radar-"));
    dirs.push(top);
    const repo = join(top, "repo");
    await mkdir(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.autocrlf", "false");
    await writeFile(join(repo, "a.txt"), BASE);
    await writeFile(join(repo, "b.txt"), BASE);
    await writeFile(join(repo, "c.txt"), BASE);
    await writeFile(join(repo, ".gitignore"), "ignored.log\n");
    for (const [name, body] of Object.entries(extra)) await writeFile(join(repo, name), body);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
    const a = join(top, "wt-a");
    const b = join(top, "wt-b");
    git(repo, "worktree", "add", "-q", "-b", "w1", a);
    git(repo, "worktree", "add", "-q", "-b", "w2", b);
    return { top, repo, a, b };
  }
  const ws = (id, dir, over = {}) => ({ id, dir, title: `Thread ${id}`, activityAt: id === "w1" ? 2 : 1, running: false, lead: { id: `agent-${id}`, title: `Thread ${id}` }, ...over });
  const edit = (dir, file, line, text) => readFile(join(dir, file), "utf8").then((s) => writeFile(join(dir, file), s.split("\n").map((l, i) => (i === line ? text : l)).join("\n")));

  /** Everything a look must not change in a worktree: its index (bytes), files (content and time), and what git says about it. */
  /** Lets git refresh each index's stat cache once, so reading it later (without writing) is stable. */
  const settle = (...dirs) => dirs.forEach((d) => git(d, "status", "--porcelain=v1"));
  async function fingerprint(dir) {
    const gitDir = git(dir, "rev-parse", "--path-format=absolute", "--git-dir").trim();

    const index = await readFile(join(gitDir, "index")).catch(() => null);
    const indexTime = (await stat(join(gitDir, "index")).catch(() => null))?.mtimeMs ?? null;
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
    return {
      index: index?.toString("hex") ?? null,
      indexTime,
      files,
      // GIT_OPTIONAL_LOCKS=0: reading the status must not itself refresh (rewrite) the index.
      status: execFileSync("git", ["status", "--porcelain=v1", "-uall"], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }),
      head: git(dir, "rev-parse", "HEAD"),
      lock: await stat(join(gitDir, "index.lock")).then(() => true, () => false),
      stash: git(dir, "stash", "list"),
    };
  }

  try {
    // Same line edited in both: one committed, one not yet. A conflict that names the file.
    {
      const { a, b } = await makeRepo();
      await edit(a, "a.txt", 1, "TWO from 1");
      await edit(b, "a.txt", 1, "TWO from 2");
      git(b, "commit", "-q", "-am", "w2 edits line two");
      settle(a, b);
      const before = [await fingerprint(a), await fingerprint(b)];
      const radar = new S.Radar();
      const state = await radar.check([ws("w1", a), ws("w2", b)]);
      assert.equal(state.needsGit, null);
      assert.equal(state.collisions.length, 1);
      const c = state.collisions[0];
      assert.deepEqual(c.conflicts, [{ path: "a.txt", kind: "content" }]);
      assert.equal(c.kind, "content");
      assert.equal(c.a.workspaceId, "w1");
      assert.equal(c.b.workspaceId, "w2");
      assert.equal(c.a.agentId, "agent-w1");
      assert.equal(state.checked, 2);
      assert.equal(c.a.lines + c.b.lines > 0, true, "each side's changed lines are counted");
      assert.deepEqual(state.appeared, [c.id]);
      // Their own index and files, and what git says about them, are exactly as they were.
      const after = [await fingerprint(a), await fingerprint(b)];
      assert.deepEqual(after, before, "the radar leaves the worktrees alone");
      // The view as the screens get it.
      const view = S.viewOf(radar, true, false);
      assert.equal(view.collisions[0].files[0].path, "a.txt");
      assert.equal(view.collisions[0].told, false);
      assert.equal(view.collisions[0].why === "tie" || view.collisions[0].why === "smaller", true);
      // A second look with nothing changed finds the same collision and keeps its time.
      const again = await radar.check([ws("w1", a), ws("w2", b)]);
      assert.equal(again.collisions[0].since, c.since);
      assert.deepEqual(again.appeared, []);
      // Edited around, the collision goes (and with it the time).
      await edit(a, "a.txt", 1, "two");
      await edit(a, "a.txt", 4, "FIVE from 1");
      const fixed = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w1"]) });
      assert.equal(fixed.collisions.length, 0);
      assert.equal(fixed.checked, 2);
      // A branch back to nothing at all has nothing to conflict, and is not counted as compared.
      await edit(a, "a.txt", 4, "five");
      assert.equal((await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w1"]) })).checked, 0);
      await edit(a, "a.txt", 1, "TWO from 1 again");
      const back = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w1"]) });
      assert.equal(back.collisions.length, 1);
      assert.deepEqual(back.appeared, [back.collisions[0].id], "a collision that came back is new");
    }

    // A pair that reaches the same state on both sides is not compared; when they diverge again, the
    // clash is new (it was not on screen in the look between) and gets a fresh time.
    {
      const { a, b } = await makeRepo();
      await edit(a, "a.txt", 1, "TWO from 1");
      git(a, "commit", "-q", "-am", "w1 moves");
      await edit(b, "a.txt", 1, "TWO from 2");
      const radar = new S.Radar();
      const first = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w1", "w2"]) });
      assert.equal(first.collisions.length, 1);
      const id = first.collisions[0].id;
      // w2 jumps to w1's commit: both states are the same, so there is nothing to merge.
      git(b, "reset", "--hard", "w1");
      const same = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w1", "w2"]) });
      assert.equal(same.collisions.length, 0);
      // Both edit the same line again, differently: the pair is back, and it is a new collision.
      await edit(a, "a.txt", 1, "TWO from 1 again");
      await edit(b, "a.txt", 1, "TWO from 2 again");
      const again = await radar.check([ws("w1", a), ws("w2", b)], { fresh: new Set(["w1", "w2"]) });
      assert.equal(again.collisions.length, 1);
      assert.deepEqual(again.appeared, [id], "the pair left the screen and came back");
      assert.ok(again.collisions[0].since >= first.collisions[0].since, "its time starts over");
    }

    // Different files: clean, and nothing to report.
    {
      const { a, b } = await makeRepo();
      await edit(a, "b.txt", 1, "TWO in b");
      await edit(b, "c.txt", 1, "TWO in c");
      const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
      assert.equal(state.collisions.length, 0);
      assert.equal(state.checked, 2, "two branches were compared and don't conflict");
      // Different lines of the same file merge too.
      await edit(a, "a.txt", 0, "ONE from 1");
      await edit(b, "a.txt", 6, "SEVEN from 2");
      assert.equal((await new S.Radar().check([ws("w1", a), ws("w2", b)])).collisions.length, 0);
    }

    // The same new file in both, untracked, with different content: add/add. An ignored file is left out.
    {
      const { a, b } = await makeRepo();
      await writeFile(join(a, "new.txt"), "from 1\n");
      await writeFile(join(b, "new.txt"), "from 2\n");
      await writeFile(join(a, "ignored.log"), "x 1\n");
      await writeFile(join(b, "ignored.log"), "x 2\n");
      settle(a, b);
      const before = [await fingerprint(a), await fingerprint(b)];
      const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
      assert.deepEqual(state.collisions.map((c) => c.conflicts), [[{ path: "new.txt", kind: "add-add" }]]);
      assert.equal(state.collisions[0].kind, "add-add");
      assert.deepEqual([await fingerprint(a), await fingerprint(b)], before, "new files stay untracked: nothing was added to their index");
      // The same file added alike in both is no conflict.
      await writeFile(join(b, "new.txt"), "from 1\n");
      assert.equal((await new S.Radar().check([ws("w1", a), ws("w2", b)])).collisions.length, 0);
    }

    // One deletes what the other edits.
    {
      const { a, b } = await makeRepo();
      await rm(join(a, "b.txt"));
      await edit(b, "b.txt", 2, "THREE edited");
      const state = await new S.Radar().check([ws("w1", a), ws("w2", b)]);
      assert.deepEqual(state.collisions[0].conflicts, [{ path: "b.txt", kind: "modify-delete" }]);
      assert.equal(state.collisions[0].kind, "modify-delete");
    }

    // The default branch is a side: a branch conflicts with main when main moved under it.
    {
      const { repo, a, b } = await makeRepo();
      await edit(repo, "a.txt", 1, "TWO on main");
      git(repo, "commit", "-q", "-am", "main moves");
      await edit(a, "a.txt", 1, "TWO from 1");
      await edit(b, "c.txt", 1, "TWO in c");
      const radar = new S.Radar();
      const state = await radar.check([ws("w1", a), ws("w2", b, { running: true })]);
      assert.equal(state.collisions.length, 1, "w2 only touched another file");
      const c = state.collisions[0];
      assert.equal(c.a.workspaceId, "w1");
      assert.equal(c.b.main, true);
      assert.equal(c.b.title, "main");
      assert.equal(c.b.workspaceId, null);
      assert.deepEqual(c.order, { first: "b", why: "main" });
      assert.equal(state.checked, 3, "w1, w2 and main were compared");
      assert.equal(state.running, true);
      // What main changed in the clashing files is what the branch is told.
      const diff = await radar.diffOf(c, "b");
      assert.match(diff, /\+TWO on main/);
      assert.match(diff, /-two/);
    }

    // Order: a finished side first, then the smaller.
    {
      const { a, b } = await makeRepo();
      await edit(a, "a.txt", 1, "TWO from 1");
      await edit(b, "a.txt", 1, "TWO from 2");
      const busy = await new S.Radar().check([ws("w1", a, { running: true }), ws("w2", b)]);
      const c = busy.collisions[0];
      const first = c[c.order.first];
      assert.equal(first.workspaceId, "w2", "the thread that is done merges before the one still working");
      assert.equal(c.order.why, "finished");
    }

    // A clean worktree is just its commit; an empty repository and a plain folder are left out.
    {
      const { top, a } = await makeRepo();
      const clean = await S.snapshot(a);
      assert.equal(clean.ok, true);
      assert.equal(clean.dirty, false);
      assert.equal(clean.sha, clean.head);
      assert.equal(clean.branch, "w1");
      await writeFile(join(a, "z.txt"), "z\n");
      const dirty = await S.snapshot(a);
      assert.equal(dirty.dirty, true);
      assert.notEqual(dirty.sha, dirty.head);
      assert.equal(git(a, "rev-parse", `${dirty.sha}^`).trim(), dirty.head, "a throwaway commit on top of HEAD");
      assert.match(git(a, "show", "--name-only", "--format=%an", dirty.sha), /faro-radar[\s\S]*z\.txt/);
      assert.equal((await S.snapshot(a)).sha, dirty.sha, "the same files make the same commit");
      const empty = join(top, "empty");
      await mkdir(empty);
      git(empty, "init", "-q");
      assert.equal((await S.snapshot(empty)).ok, false);
      const plain = join(top, "plain");
      await mkdir(plain);
      assert.equal((await S.snapshot(plain)).ok, false);
      assert.equal(await S.repoOf(plain), null);
      assert.equal(await S.repoOf(a), await S.repoOf(join(top, "wt-b")), "worktrees of one clone are one repository");
      // A tree too slow to read is left out, not waited for.
      await writeFile(join(a, "z.txt"), "z2\n");
      // Enough new files that no machine reads them in the millisecond given (a tiny tree could finish first).
      await mkdir(join(a, "bulk"));
      await Promise.all(Array.from({ length: 2000 }, (_, i) => writeFile(join(a, "bulk", `${i}.txt`), `${i}\n`)));
      const slow = await S.snapshot(a, { addTimeoutMs: 1 });
      assert.equal(slow.ok, false);
      assert.equal(slow.timedOut, true);
      // And a left-over temporary index is never left behind.
      const left = (await readdir(tmpdir())).filter((f) => f.startsWith(`faro-radar-${process.pid}-`) && (f.endsWith(".idx") || f.endsWith(".lock")));
      assert.deepEqual(left, []);
    }

    // Sweeping old temporary indexes: the name says when one was made, because a live one carries the
    // repository index's old mtime (so git's racy-clean check still sees a same-second edit).
    {
      const exists = (path) => stat(path).then(() => true, () => false);
      const name = (age) => `faro-radar-${process.pid}-sweep-${(Date.now() - age).toString(36)}.idx`;
      const oldPath = join(tmpdir(), name(20 * 60_000));
      const livePath = join(tmpdir(), name(0));
      const longAgo = new Date(Date.now() - 60 * 60_000);
      try {
        await writeFile(oldPath, "");
        await writeFile(livePath, "");
        // A snapshot copies the index's mtime; a live temporary index can look an hour old.
        await utimes(livePath, longAgo, longAgo);
        await S.sweepTemp();
        assert.equal(await exists(livePath), true, "a temporary index younger than the sweep window is kept");
        assert.equal(await exists(oldPath), false, "a crashed daemon's old temporary index goes, whatever its mtime");
      } finally {
        await rm(oldPath, { force: true });
        await rm(livePath, { force: true });
      }
    }

    // The default branch order matches the hard checks: origin's HEAD first, then main, then master.
    {
      const { repo } = await makeRepo();
      assert.equal((await S.defaultTip(repo)).ref, "main");
      git(repo, "branch", "-m", "main", "master");
      assert.equal((await S.defaultTip(repo)).ref, "master");
    }

    // ── The wire: the note to each agent ──
    {
      const { repo, a, b } = await makeRepo();
      await edit(repo, "a.txt", 1, "TWO on main");
      git(repo, "commit", "-q", "-am", "main moves");
      await edit(a, "a.txt", 1, "TWO from 1");
      await edit(b, "a.txt", 1, "TWO from 2 sk-" + "abcdefghijklmnopqrstuvwxyz0123");
      // (Not .env: a global ignore file often lists it, and the radar respects ignores.)
      await writeFile(join(a, "credentials.json"), '{"password": "hunter2hunter2"}\n');
      await writeFile(join(b, "credentials.json"), '{"password": "other0other0"}\n');

      const meta = new Map([["agent-w1", {}], ["agent-w2", {}]]);
      const status = new Map([["agent-w1", "idle"], ["agent-w2", "running"]]);
      const sent = [];
      const agentRow = (id, wsId, title) => ({ agent: { id, title, cwd: wsId === "w1" ? a : b, workspaceId: wsId, status: status.get(id), parentAgentId: null, background: false, labels: {}, metadata: meta.get(id), lastActivityAt: "2026-12-01T10:00:00.000Z" } });
      const paseo = {
        workspaces: {
          list: async () => ({
            entries: [
              { id: "w1", workspaceDirectory: a, title: "Add cache", activityAt: "2026-12-01T10:00:00.000Z" },
              { id: "w2", workspaceDirectory: b, title: "Fix session", activityAt: "2026-12-01T09:00:00.000Z" },
              { id: "gone", workspaceDirectory: join(a, "..", "nope"), title: "x", archivedAt: "2026-11-01T00:00:00.000Z" },
            ],
            pageInfo: { hasMore: false },
          }),
        },
        agents: {
          list: async (opts) => ({ entries: [agentRow("agent-w1", "w1", "Add cache"), agentRow("agent-w2", "w2", "Fix session")].filter((e) => !opts?.filter?.statuses || opts.filter.statuses.includes(e.agent.status)), pageInfo: { hasMore: false } }),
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
      let values = { radar: true, radarTell: "off" };
      const wire = W.registerRadar(server, { values: async () => values, paseo: () => paseo });
      try {
        const read = () => handlers.get("faro.radar.read")({}, { paseo });
        let view = await read();
        for (let i = 0; i < 80 && (view.computing || !view.at); i++) {
          await new Promise((done) => setTimeout(done, 250));
          view = await read();
        }
        assert.equal(view.enabled, true);
        assert.equal(view.collisions.length, 3, "w1 with w2, w1 with main, and w2 with main");
        const pair = view.collisions.find((c) => !c.b.main);
        const withMain = view.collisions.find((c) => c.b.main && c.a.workspaceId === "w1");
        assert.equal(pair.a.title, "Add cache");
        assert.equal(pair.b.title, "Fix session");
        assert.equal(pair.b.running, true);
        assert.equal(pair.first, "a", "the finished thread merges first");
        assert.equal(pair.told, false);
        assert.equal(sent.length, 0, "nothing is sent until you tap");

        const tell = handlers.get("faro.radar.tell");
        const r = await tell({ id: pair.id }, { paseo });
        assert.equal(r.told, 2);
        assert.equal(r.queued, 1, "the thread mid-turn gets it at the end of its turn");
        assert.match(r.message, /Told both/);
        assert.equal(sent.length, 1, "the idle thread was told now");
        const [toId, text] = sent[0];
        assert.equal(toId, "agent-w1");
        assert.match(text, /conflict with w2 \(“Fix session”\)/);
        assert.match(text, /a\.txt \(both edit\)/);
        assert.match(text, /TWO from 2/, "what the other side changed");
        assert.doesNotMatch(text, new RegExp("sk-" + "abcdefghijklmnopqrstuvwxyz0123"), "secrets are masked");
        assert.doesNotMatch(text, /hunter2|other0other0/, "a credentials file's lines are never sent");
        assert.match(text, /credentials\.json \(both add it, differently\)/, "the file is still named");
        assert.match(text, /# 1 file is not shown/, "and the note says why it has no lines");
        const queued = JSON.stringify(meta.get("agent-w2"));
        assert.match(queued, /conflict with w1/);
        assert.match(JSON.stringify(meta.get("agent-w1")), /faro\.radar\.told/, "what was told is kept on the thread");
        // A second tap does not send it again; the pair now reads as told.
        const again = await tell({ id: pair.id }, { paseo });
        assert.equal(again.told, 2);
        assert.equal(sent.length, 1);
        assert.equal(JSON.stringify(meta.get("agent-w2")).split("conflict with w1").length, 2, "queued once");
        view = await read();
        assert.equal(view.collisions.find((c) => c.id === pair.id).told, true);

        // Against main only the branch is told, with what main changed.
        status.set("agent-w2", "idle");
        const m = await tell({ id: withMain.id }, { paseo });
        assert.equal(m.told, 1);
        assert.equal(sent.some(([id]) => id === "agent-w2" && /main moved/.test(sent[sent.length - 1][1])), false, "main's other branch is not told about this pair");
        // The queue sent to agent-w1 a moment ago, so this one may wait its turn in the queue: either way it is there.
        const reached = [...sent.slice(1).map((x) => x[1]), JSON.stringify(meta.get("agent-w1"))].join("\n");
        assert.match(reached, /main moved/);
        assert.match(reached, /TWO on main/);
        await assert.rejects(() => tell({ id: "nope" }, { paseo }), /don't conflict any more/);

        // Off: nothing is read, nothing is said.
        values = { radar: false, radarTell: "off" };
        const off = await read();
        assert.equal(off.enabled, false);
        assert.deepEqual(off.collisions, []);
      } finally {
        wire.dispose();
      }
    }
    // ── See the conflict (1.15): two regions, read only when a file is opened ──
    {
      const { a, b } = await makeRepo();
      // Lines 1 and 7 of a.txt: far enough apart that git keeps two conflicts.
      await edit(a, "a.txt", 0, "ONE from 1");
      await edit(a, "a.txt", 6, "SEVEN from 1");
      await edit(b, "a.txt", 0, "ONE from 2");
      await edit(b, "a.txt", 6, "SEVEN from 2");
      git(b, "commit", "-q", "-am", "w2 edits both ends");
      const radar = new S.Radar();
      const state = await radar.check([ws("w1", a), ws("w2", b)]);
      assert.equal(state.collisions.length, 1);
      const c = state.collisions[0];
      assert.deepEqual(c.size, { regions: 2, lines: 4, other: 0 }, "the size comes from the markers, with nothing read in full");
      assert.equal(typeof c.tree, "string");
      const view = S.viewOf(radar, true, false);
      assert.deepEqual(view.collisions[0].size, { regions: 2, lines: 4, other: 0 });
      assert.equal(view.collisions[0].rev, S.revOf(c));
      assert.equal(view.collisions[0].updated, false);
      assert.doesNotThrow(() => RC.radarRead.output.parse(view), "the view is what the contract says");

      const h = await radar.hunks(c, "a.txt");
      assert.equal(h.status, "regions");
      assert.equal(h.total, 2);
      assert.equal(h.lines, 4);
      assert.equal(h.more, 0);
      assert.equal(h.hasBase, false);
      const [r1, r2] = h.regions;
      // `a` is the collision's first side (w1, whatever order git was asked in), `b` the second.
      assert.deepEqual(r1.a.map((l) => l.text), ["ONE from 1"]);
      assert.deepEqual(r1.b.map((l) => l.text), ["ONE from 2"]);
      assert.deepEqual(r1.a.map((l) => l.diff), [true]);
      assert.deepEqual(r2.a.map((l) => l.text), ["SEVEN from 1"]);
      assert.deepEqual(r2.b.map((l) => l.text), ["SEVEN from 2"]);
      assert.deepEqual(r1.after.map((l) => l.text), ["two", "three", "four"], "context after the first region");
      assert.deepEqual(r2.before.map((l) => l.text), ["four", "five", "six"]);
      assert.equal(r1.start, 1);
      assert.equal(r1.end, 5);
      assert.equal(r2.start, 11, "line numbers are the merged file's");
      assert.equal(JSON.stringify(h).includes(c.aSha), false, "the labels git wrote are not shown");
      assert.equal(await radar.hunks(c, "a.txt"), h, "an opened file is kept");
      await assert.rejects(() => radar.hunks(c, "b.txt"), /doesn't conflict any more/);

      // The tree git wrote can be the one for the other order of the two commits: the sides come out the same.
      // (merge-tree exits 1 when there are conflicts, which execFileSync reports as an error that carries the output.)
      const reversed = await new Promise((done) => {
        try {
          done(git(c.dir, "merge-tree", "--write-tree", c.bSha, c.aSha));
        } catch (e) {
          done(String(e.stdout));
        }
      }).then((out) => out.split("\n")[0].trim());
      const flipped = await new S.Radar().hunks({ ...c, tree: reversed, treeSwapped: true }, "a.txt");
      assert.deepEqual(flipped, h);
      // And when git no longer has it, the merge is made again.
      const lost = { ...c, tree: "0".repeat(40), treeSwapped: !c.treeSwapped };
      assert.deepEqual(await new S.Radar().hunks(lost, "a.txt"), h);
      assert.notEqual(lost.tree, "0".repeat(40), "and kept for the next open");
      // The two commits gone too (gc): a clear refusal, not a guess.
      const gone = { ...c, tree: "0".repeat(40), aSha: "1".repeat(40) };
      await assert.rejects(() => new S.Radar().hunks(gone, "a.txt"), /couldn't read that merge again/);
    }

    // See the conflict: one side deleted the file, the other edited it, in both directions.
    {
      const { a, b } = await makeRepo();
      await rm(join(a, "b.txt"));
      await edit(b, "b.txt", 2, "THREE edited");
      const radar = new S.Radar();
      const c = (await radar.check([ws("w1", a), ws("w2", b)])).collisions[0];
      assert.deepEqual(await radar.hunks(c, "b.txt"), { status: "deleted", deletedBy: "a" }, "w1 is the first side and deleted it");
      assert.deepEqual(c.size, { regions: 0, lines: 0, other: 1 }, "a file with no markers is counted apart");
      const again = await makeRepo();
      await edit(again.a, "b.txt", 2, "THREE edited");
      await rm(join(again.b, "b.txt"));
      const radar2 = new S.Radar();
      const c2 = (await radar2.check([ws("w1", again.a), ws("w2", again.b)])).collisions[0];
      assert.deepEqual(await radar2.hunks(c2, "b.txt"), { status: "deleted", deletedBy: "b" });
    }

    // See the conflict: a binary file says so; CRLF files read the same as LF ones.
    {
      const { a, b } = await makeRepo({ "bin.dat": Buffer.from([0, 1, 2, 3, 0, 255]), "win.txt": "one\r\ntwo\r\nthree\r\n" });
      await writeFile(join(a, "bin.dat"), Buffer.from([0, 9, 9, 9, 0, 255]));
      await writeFile(join(b, "bin.dat"), Buffer.from([0, 7, 7, 7, 0, 255]));
      await writeFile(join(a, "win.txt"), "one\r\nTWO a\r\nthree\r\n");
      await writeFile(join(b, "win.txt"), "one\r\nTWO b\r\nthree\r\n");
      const radar = new S.Radar();
      const c = (await radar.check([ws("w1", a), ws("w2", b)])).collisions[0];
      assert.deepEqual(c.conflicts.map((f) => f.path).sort(), ["bin.dat", "win.txt"]);
      assert.deepEqual(await radar.hunks(c, "bin.dat"), { status: "binary" }, "binary file: can't show");
      const win = await radar.hunks(c, "win.txt");
      assert.equal(win.status, "regions");
      assert.deepEqual(win.regions[0].a.map((l) => l.text), ["TWO a"], "no carriage returns");
      assert.deepEqual(win.regions[0].b.map((l) => l.text), ["TWO b"]);
      assert.deepEqual(win.regions[0].before.map((l) => l.text), ["one"]);
      assert.deepEqual(win.regions[0].after.map((l) => l.text), ["three"]);
      assert.deepEqual(c.size, { regions: 1, lines: 2, other: 1 }, "the binary file is not counted in lines");
    }

    // See the conflict, and Update from main, through the wire.
    {
      const { repo, a, b } = await makeRepo();
      await edit(repo, "a.txt", 0, "ONE on main");
      await edit(repo, "a.txt", 6, "SEVEN on main");
      git(repo, "commit", "-q", "-am", "main moves");
      await edit(a, "a.txt", 0, "ONE from 1 sk-" + "abcdefghijklmnopqrstuvwxyz0123");
      await edit(a, "a.txt", 6, "SEVEN from 1");
      await edit(b, "a.txt", 3, "FOUR from 2");
      await writeFile(join(a, "credentials.json"), '{"password": "hunter2hunter2"}\n');
      await writeFile(join(b, "credentials.json"), '{"password": "other0other0"}\n');
      await writeFile(join(repo, "credentials.json"), '{"password": "main0main0"}\n');
      git(repo, "add", "credentials.json");
      git(repo, "commit", "-q", "-m", "main adds credentials");

      const meta = new Map([["agent-m1", {}], ["agent-m2", {}]]);
      const status = new Map([["agent-m1", "idle"], ["agent-m2", "idle"]]);
      const sent = [];
      const agentRow = (id, wsId, title) => ({ agent: { id, title, cwd: wsId === "w1" ? a : b, workspaceId: wsId, status: status.get(id), parentAgentId: null, background: false, labels: {}, metadata: meta.get(id), lastActivityAt: "2026-12-01T10:00:00.000Z" } });
      const paseo = {
        workspaces: {
          list: async () => ({
            entries: [
              { id: "w1", workspaceDirectory: a, title: "Add cache", activityAt: "2026-12-01T10:00:00.000Z" },
              { id: "w2", workspaceDirectory: b, title: "Fix session", activityAt: "2026-12-01T09:00:00.000Z" },
            ],
            pageInfo: { hasMore: false },
          }),
        },
        agents: {
          list: async (opts) => ({ entries: [agentRow("agent-m1", "w1", "Add cache"), agentRow("agent-m2", "w2", "Fix session")].filter((e) => !opts?.filter?.statuses || opts.filter.statuses.includes(e.agent.status)), pageInfo: { hasMore: false } }),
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
      const wire = W.registerRadar(server, { values: async () => ({ radar: true, radarTell: "off" }), paseo: () => paseo });
      try {
        const read = () => handlers.get("faro.radar.read")({}, { paseo });
        let view = await read();
        for (let i = 0; i < 80 && (view.computing || !view.at); i++) {
          await new Promise((done) => setTimeout(done, 250));
          view = await read();
        }
        const withMain = view.collisions.find((c) => c.b.main && c.a.workspaceId === "w1");
        const pair = view.collisions.find((c) => !c.b.main);
        const w2Main = view.collisions.find((c) => c.b.main && c.a.workspaceId === "w2");
        assert.ok(withMain && pair && w2Main, "w1 with main, w1 with w2, and w2 with main");
        assert.deepEqual(withMain.size, { regions: 2, lines: 4, other: 1 }, "two regions, and the credentials file has no lines to count");
        assert.equal(withMain.updated, false);
        assert.equal(sent.length, 0, "nothing is sent until you tap");

        const hunks = handlers.get("faro.radar.hunks");
        const opened = await hunks({ id: withMain.id, path: "a.txt", rev: withMain.rev }, { paseo });
        assert.doesNotThrow(() => RC.radarHunks.output.parse(opened), "the answer is what the contract says");
        assert.equal(opened.status, "regions");
        assert.equal(opened.regions.length, 2);
        assert.deepEqual(opened.regions[0].b.map((l) => l.text), ["ONE on main"], "main is the second side");
        assert.doesNotMatch(JSON.stringify(opened), /abcdefghijklmnopqrstuvwxyz0123/, "secrets are masked");
        assert.match(JSON.stringify(opened), /\[key\]/);
        assert.equal((await hunks({ id: withMain.id, path: "credentials.json" }, { paseo })).status, "secret", "a secrets file is named but never read");
        assert.equal(sent.length, 0, "opening a file sends nothing");
        await assert.rejects(() => hunks({ id: withMain.id, path: "b.txt" }, { paseo }), /That file doesn't conflict any more/);
        await assert.rejects(() => hunks({ id: withMain.id, path: "a.txt", rev: "0".repeat(24) }, { paseo }), /changed since you opened this/);

        const update = handlers.get("faro.radar.update");
        await assert.rejects(() => update({ id: pair.id }, { paseo }), /Only a branch that conflicts with main/, "two branches have no Update: the one that merges second waits");
        assert.equal(sent.length, 0);
        const r = await update({ id: withMain.id, rev: withMain.rev }, { paseo });
        assert.doesNotThrow(() => RC.radarUpdate.output.parse(r));
        assert.deepEqual(r, { message: "Asked it to bring main in.", queued: 0 }, "the agent was idle: it got it now");
        assert.equal(sent.length, 1);
        const [toId, text] = sent[0];
        assert.equal(toId, "agent-m1", "the branch is asked, never main, and not the other branch");
        assert.match(text, /main moved, and your branch will conflict with it/);
        assert.match(text, /- a\.txt \(both edit\)/);
        assert.match(text, /- credentials\.json \(both add it, differently\)/);
        assert.match(text, /<<<<<<< your branch\nONE from 1 \[key\]\n=======\nONE on main\n>>>>>>> main/, "the regions, with the branch on top and main below");
        assert.match(text, /<<<<<<< your branch\nSEVEN from 1\n=======\nSEVEN on main\n>>>>>>> main/);
        assert.match(text, /credentials\.json: it looks like it holds secrets/);
        assert.match(text, /the way this repo usually does it \(a merge or a rebase\)/);
        assert.match(text, /keeping both intents/);
        assert.match(text, /Run the project's check/);
        assert.match(text, /Never push/);
        assert.doesNotMatch(text, /abcdefghijklmnopqrstuvwxyz0123|hunter2|other0other0|main0main0/, "secrets never go in the note");
        assert.match(JSON.stringify(meta.get("agent-m1")), /update:/, "what was asked is kept on the thread");
        view = await read();
        assert.equal(view.collisions.find((c) => c.id === withMain.id).updated, true);
        assert.equal(view.collisions.find((c) => c.id === pair.id).updated, false);
        assert.equal(sent.some(([id]) => id === "agent-m2"), false, "the other branch is not told");

        // Mid-turn: the note waits for the end of the turn, like Tell both.
        status.set("agent-m1", "running");
        const later = await update({ id: withMain.id }, { paseo });
        assert.deepEqual(later, { message: "Asked it to bring main in. It will read it when its turn ends.", queued: 1 });
        assert.equal(sent.length, 1, "nothing more sent now");
        assert.match(JSON.stringify(meta.get("agent-m1")), /Never push/, "it is in the queue");

        // A file that changed under an open card: the answer about the old files is refused.
        await edit(b, "a.txt", 5, "SIX from 2");
        await wire.radar.check(await W.readInput(paseo), { fresh: new Set(["w2"]) });
        assert.ok(wire.radar.state.collisions.find((c) => c.a.workspaceId === "w2" && c.b.main));
        await assert.rejects(() => hunks({ id: w2Main.id, path: "a.txt", rev: w2Main.rev }, { paseo }), /changed since you opened this/);
        assert.equal((await hunks({ id: w2Main.id, path: "a.txt" }, { paseo })).status, "regions", "asked again as it stands now");

        // Fixed (w1 put its files back): the collision is gone, and both calls say so.
        git(a, "checkout", "--", "a.txt");
        await rm(join(a, "credentials.json"));
        await wire.radar.check(await W.readInput(paseo), { fresh: new Set(["w1"]) });
        await assert.rejects(() => hunks({ id: withMain.id, path: "a.txt" }, { paseo }), /Those two don't conflict any more/);
        await assert.rejects(() => update({ id: withMain.id }, { paseo }), /Those two don't conflict any more/);
        await assert.rejects(() => hunks({ id: "nope", path: "a.txt" }, { paseo }), /don't conflict any more/);
      } finally {
        wire.dispose();
      }
    }
  } finally {
    for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

console.log("radar tests passed");

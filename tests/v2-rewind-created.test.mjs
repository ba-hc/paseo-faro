// 2.0 Restore can take out the files a turn created. A checkpoint lists the untracked files there were
// before the turn (one blob, pinned with it); at restore time what is untracked now and was not in the
// list is what the turn created. Those files are moved into <git dir>/faro/trash, never deleted, and Undo
// puts them back. Every test here runs against real temp git repositories.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// `git stash create` needs an identity; a CI runner may have none configured.
Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(join(root, p)).href);
const T = await load("shared/turns.ts");
const G = await load("server/guard.ts");
const C = await load("server/created.ts");
const { Rewinds } = await load("server/rewind.ts");

const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

/** A repository with one commit holding `files`. */
async function repo(files = { "a.txt": "zero\n" }) {
  const dir = await mkdtemp(join(tmpdir(), "faro-created-"));
  made.push(dir);
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  for (const [f, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, f)), { recursive: true });
    await writeFile(join(dir, f), content);
  }
  g("add", ".");
  g("commit", "-qm", "init");
  return { dir, g, put: async (f, content = f) => (await mkdir(dirname(join(dir, f)), { recursive: true }), writeFile(join(dir, f), content)), read: async (f) => (await readFile(join(dir, f), "utf8")).replace(/\r\n/g, "\n") };
}

/** The agent, a fake daemon around it, and the turns as the daemon runs them (checkpoint, edit, capture). */
function agentIn(dir) {
  const meta = {};
  const appended = [];
  const handle = (id) => ({
    id,
    refresh: async () => ({ agent: { id, cwd: dir, title: "Build it", status: "idle", provider: "claude", model: "m", metadata: JSON.parse(JSON.stringify(meta)) } }),
    setMetadata: async (patch) => {
      for (const [k, v] of Object.entries(patch)) v === null ? delete meta[k] : (meta[k] = JSON.parse(JSON.stringify(v)));
    },
    timeline: { append: async (item) => appended.push(item), refetch: async () => ({ entries: [] }) },
  });
  const paseo = { agents: { ref: handle, list: async () => ({ entries: [], pageInfo: { hasMore: false } }) } };
  const rewinds = new Rewinds();
  const agent = { id: "A", cwd: dir, title: "Build it", background: false, parentAgentId: null, metadata: meta };
  async function turn(id, ask, edit) {
    meta["faro.checkpoint"] = await G.takeCheckpoint(dir, new Date().toISOString());
    const started = Date.now() - 50;
    await edit();
    return rewinds.capture(paseo, agent, id, started, { guardTurns: true }, Date.now(), [{ turnId: id, item: { type: "user_message", text: ask } }]);
  }
  return {
    meta,
    appended,
    paseo,
    rewinds,
    turn,
    ring: () => T.readRing(meta),
    list: () => rewinds.list(paseo, "A"),
    restore: (id, removeCreated) => rewinds.restore(paseo, "A", id, "restore", false, removeCreated),
    undo: () => rewinds.restore(paseo, "A", "ignored", "undo"),
    /** Makes a checkpoint look like one an older Faro wrote: no list of untracked files. */
    forgetList: () => {
      for (const e of meta["faro.rewind"]) delete e.u;
    },
  };
}

const trashBase = (dir) => join(dir, ".git", "faro", "trash");
const trashFolders = async (dir) => (await readdir(trashBase(dir)).catch(() => [])).filter(Boolean);

// ── The checkpoint ──────────────────────────────────────────────────────────────────────────────

test("a checkpoint lists the untracked files that are not ignored, as one blob", async () => {
  const r = await repo({ "a.txt": "zero\n", ".gitignore": "ignored/\n*.log\n" });
  await r.put("mine.txt");
  await r.put("notes/draft.md");
  await r.put("ignored/x.txt");
  await r.put("debug.log");
  const cp = await G.takeCheckpoint(r.dir);
  assert.match(cp.untracked, /^[0-9a-f]{40}$/, "the id of a blob");
  assert.equal(r.g("cat-file", "-t", cp.untracked).trim(), "blob");
  assert.deepEqual([...(await C.readUntracked(r.dir, cp.untracked))].sort(), ["mine.txt", "notes/draft.md"], "tracked and ignored files are not in it");
});

test("a clean tree has a list too: known, and empty", async () => {
  const r = await repo();
  const cp = await G.takeCheckpoint(r.dir);
  assert.ok(cp.untracked, "an empty list is still a list");
  assert.equal((await C.readUntracked(r.dir, cp.untracked)).size, 0);
});

test("an undo point skips the list, and readCheckpoint keeps only a real blob id", async () => {
  const r = await repo();
  assert.equal((await G.takeCheckpoint(r.dir, undefined, { untracked: false })).untracked, undefined);
  const cp = await G.takeCheckpoint(r.dir);
  assert.equal(G.readCheckpoint(cp).untracked, cp.untracked);
  assert.equal(G.readCheckpoint({ ...cp, untracked: "; rm -rf /" }).untracked, undefined, "only a hash");
  const old = { at: cp.at, head: cp.head, stash: null, cwd: cp.cwd, branch: "main" };
  assert.equal(G.readCheckpoint(old).untracked, undefined, "a checkpoint from an older Faro has none");
});

test("the list is pinned with the checkpoint and let go with it", async () => {
  const r = await repo();
  await r.put("mine.txt");
  const cp = await G.takeCheckpoint(r.dir);
  await G.pinCheckpoint(cp, "abc/1");
  const pins = () => r.g("for-each-ref", "--format=%(refname) %(objecttype)", "refs/faro/").trim().split("\n").filter(Boolean);
  assert.ok(pins().some((p) => p.endsWith("/untracked blob")), pins().join("|"));
  await G.unpinCheckpoint(r.dir, "abc/1");
  assert.deepEqual(pins(), []);
});

test("the ring keeps the list's id, and drops one that is not a hash", () => {
  const e = { id: "t1", n: 1, at: "2026-12-01T10:00:00.000Z", p: "ask", head: "a".repeat(40), stash: null, branch: "main", cwd: "/r", files: 1 };
  assert.equal(T.readRing({ "faro.rewind": [{ ...e, u: "b".repeat(40) }] })[0].u, "b".repeat(40));
  assert.equal(T.readRing({ "faro.rewind": [{ ...e, u: "x; rm -rf /" }] })[0].u, undefined);
  assert.equal(T.readRing({ "faro.rewind": [e] })[0].u, undefined);
});

// ── What a turn created ─────────────────────────────────────────────────────────────────────────

test("created files are untracked ones that are new since the checkpoint", async () => {
  const r = await repo({ "a.txt": "zero\n", ".gitignore": "ignored/\n" });
  await r.put("mine.txt", "mine\n");
  await r.put("old.txt");
  const cp = await G.takeCheckpoint(r.dir);
  await r.put("new.txt");
  await r.put("dir with space/[1] é.txt");
  await r.put("mine.txt", "edited by the turn\n"); // an untracked file of yours that the turn edited: not created
  await r.put("ignored/new.log"); // ignored
  await r.put(".faro/plan.md"); // Faro's own folder
  await r.put("sub/.FARO/x.md"); // in any case, at any depth
  await r.put("older.txt");
  const hour = new Date(Date.now() - 3_600_000);
  await utimes(join(r.dir, "older.txt"), hour, hour); // older than the checkpoint: moved in or extracted, not made by the turn
  assert.deepEqual((await C.createdSince(r.dir, cp.at, cp.untracked)).sort(), ["dir with space/[1] é.txt", "new.txt"]);
});

test("a file the turn committed is tracked now, so it is not created", async () => {
  const r = await repo();
  const cp = await G.takeCheckpoint(r.dir);
  await r.put("committed.txt");
  await r.put("loose.txt");
  r.g("add", "committed.txt");
  r.g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "turn");
  assert.deepEqual(await C.createdSince(r.dir, cp.at, cp.untracked), ["loose.txt"]);
});

test("without a list, or with a list git can't read, the answer is unknown", async () => {
  const r = await repo();
  const cp = await G.takeCheckpoint(r.dir);
  await r.put("new.txt");
  assert.equal(await C.createdSince(r.dir, cp.at, undefined), null);
  assert.equal(await C.createdSince(r.dir, cp.at, "0".repeat(40)), null, "a blob that is gone");
  assert.equal(await C.createdSince(r.dir, "not a time", cp.untracked), null);
  assert.equal(await C.createdSince("relative/dir", cp.at, cp.untracked), null);
});

test("only plain relative paths inside the folder may be touched", () => {
  for (const ok of ["a.txt", "dir/file.txt", "dir with space/é [1].txt", ".github/x.yml"]) assert.equal(C.removable(ok), true, ok);
  for (const bad of ["", "../x", "a/../../x", "/etc/passwd", "C:/x", "C:\\x", "dir/", ".faro/plan.md", "a/.faro/x", "a/.FARO/x", ".Faro"]) assert.equal(C.removable(bad), false, bad);
});

// ── The list the screen reads ───────────────────────────────────────────────────────────────────

test("the list names what each turn created: a count, the first twenty, null when unknown", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "make a lot", async () => {
    for (let i = 0; i < 25; i++) await r.put(`gen/f${String(i).padStart(2, "0")}.txt`);
  });
  await a.turn("t2", "edit only", async () => r.put("a.txt", "one\n"));
  const rows = (await a.list()).turns;
  assert.equal(rows[0].created.count, 25);
  assert.equal(rows[0].created.paths.length, 20, "capped");
  assert.deepEqual(rows[0].created.paths.slice(0, 2), ["gen/f00.txt", "gen/f01.txt"]);
  assert.equal(rows[1].created.count, 0, "turn 2 began with those files there: it created none");
});

test("the list answers with what the contract allows, and an old checkpoint says unknown", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "one", async () => r.put("one.txt"));
  const listed = await a.list();
  assert.deepEqual(T.turnsList.output.parse(listed).turns[0].created, { count: 1, paths: ["one.txt"] });
  a.forgetList();
  const old = await a.list();
  assert.equal(old.turns[0].created, null);
  assert.equal(T.turnsList.output.parse(old).turns[0].created, null);
});

test("the restore contract takes removeCreated and answers how many were moved", () => {
  assert.equal(T.turnRestore.input.parse({ agentId: "A", turnId: "t1", action: "restore", removeCreated: true }).removeCreated, true);
  assert.equal(T.turnRestore.input.parse({ agentId: "A", turnId: "t1", action: "restore" }).removeCreated, undefined, "off unless asked");
  assert.equal(T.turnRestore.output.parse({ ok: true, message: "m", prompt: null, undo: true, removed: 3 }).removed, 3);
  assert.equal(T.turnRestore.output.parse({ ok: true, message: "m", prompt: null, undo: true }).removed, undefined);
});

// ── Restore ─────────────────────────────────────────────────────────────────────────────────────

test("a restore leaves the created files unless asked, as before", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => {
    await r.put("a.txt", "changed\n");
    await r.put("new.txt", "made by the turn\n");
  });
  const done = await a.restore("t1");
  assert.equal(done.ok, true, done.message);
  assert.equal(await r.read("a.txt"), "zero\n");
  assert.equal(await r.read("new.txt"), "made by the turn\n", "still there");
  assert.equal(done.removed, undefined);
  assert.equal(done.undo, true);
  assert.deepEqual(await trashFolders(r.dir), [], "nothing moved");
  const off = await a.restore("t1", false);
  assert.equal(off.removed, undefined, "false is the same as not asking");
});

test("removeCreated moves the files into the trash, and nothing else", async () => {
  const r = await repo({ "a.txt": "zero\n", ".gitignore": "ignored/\n" });
  await r.put("mine.txt", "mine\n");
  await r.put("keep/old.txt", "old\n");
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => {
    await r.put("a.txt", "changed\n");
    await r.put("new.txt", "new\n");
    await r.put("keep/new.txt", "in a folder that was there\n");
    await r.put("made/deep/x.txt", "deep\n");
    await r.put("ignored/y.txt", "ignored\n");
    await r.put("mine.txt", "mine, edited by the turn\n");
    await r.put(".faro/plan.md", "- [ ] task\n");
  });
  const done = await a.restore("t1", true);
  assert.equal(done.ok, true, done.message);
  assert.equal(done.removed, 3);
  assert.equal(done.undo, true);
  assert.match(done.message, /Moved 3 files the turn created to .*faro.*trash/);

  assert.equal(await r.read("a.txt"), "zero\n", "tracked files are back");
  assert.equal(existsSync(join(r.dir, "new.txt")), false);
  assert.equal(existsSync(join(r.dir, "keep", "new.txt")), false);
  assert.equal(existsSync(join(r.dir, "made")), false, "folders the turn made, now empty, go with them");
  assert.equal(await r.read("keep/old.txt"), "old\n", "a folder that held your file stays, with it");
  assert.equal(await r.read("mine.txt"), "mine, edited by the turn\n", "your untracked file is not the turn's creation, edited or not");
  assert.equal(await r.read("ignored/y.txt"), "ignored\n", "ignored files are never touched");
  assert.equal(await r.read(".faro/plan.md"), "- [ ] task\n", "nor Faro's own folder");

  const [folder, ...more] = await trashFolders(r.dir);
  assert.equal(more.length, 0);
  assert.match(folder, /^\d{8}T\d{9}Z-turn1$/);
  assert.equal((await readFile(join(trashBase(r.dir), folder, "new.txt"), "utf8")), "new\n", "the bytes are kept");
  assert.equal((await readFile(join(trashBase(r.dir), folder, "made", "deep", "x.txt"), "utf8")), "deep\n");
  assert.equal(r.g("status", "--porcelain").includes("trash"), false, "the trash is inside .git: never in the status");
  assert.equal(r.g("stash", "list").split("\n").filter(Boolean).length, 1, "git has the before-rewind stash and nothing else");
  assert.equal((await a.list()).turns[0].created.count, 0, "nothing left to remove");
});

test("Undo puts the tracked files and the created files back", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => {
    await r.put("a.txt", "changed\n");
    await r.put("new.txt", "new\n");
    await r.put("made/deep/x.txt", "deep\n");
  });
  assert.equal((await a.restore("t1", true)).removed, 2);
  const undone = await a.undo();
  assert.equal(undone.ok, true, undone.message);
  assert.equal(await r.read("a.txt"), "changed\n", "the tracked undo still works");
  assert.equal(await r.read("new.txt"), "new\n");
  assert.equal(await r.read("made/deep/x.txt"), "deep\n");
  assert.match(undone.message, /Put back 2 files the turn created/);
  assert.deepEqual(await trashFolders(r.dir), [], "the emptied trash folder is gone");
  assert.equal((await a.undo()).ok, false, "nothing left to undo");
  assert.equal((await a.list()).turns[0].created.count, 2, "and the list sees them again");
});

test("Undo never overwrites a file that is there now", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => {
    await r.put("new.txt", "the turn's\n");
    await r.put("other.txt", "other\n");
  });
  assert.equal((await a.restore("t1", true)).removed, 2);
  await r.put("new.txt", "yours, written after the restore\n");
  const undone = await a.undo();
  assert.equal(undone.ok, true, undone.message);
  assert.equal(await r.read("new.txt"), "yours, written after the restore\n", "your file wins");
  assert.equal(await r.read("other.txt"), "other\n");
  assert.match(undone.message, /Put back 1 file the turn created\. 1 of 2 couldn't come back/);
  const [folder] = await trashFolders(r.dir);
  assert.equal(await readFile(join(trashBase(r.dir), folder, "new.txt"), "utf8"), "the turn's\n", "the turn's copy is still in the trash");
});

test("a turn Faro has no list for has nothing to remove: the restore still works", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => {
    await r.put("a.txt", "changed\n");
    await r.put("new.txt", "new\n");
  });
  a.forgetList();
  const done = await a.restore("t1", true);
  assert.equal(done.ok, true, done.message);
  assert.equal(done.removed, 0);
  assert.match(done.message, /can't tell which files that turn created/);
  assert.equal(await r.read("a.txt"), "zero\n");
  assert.equal(await r.read("new.txt"), "new\n", "left alone");
  assert.deepEqual(await trashFolders(r.dir), []);
});

test("files the turn committed come back out through git, not the trash", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => {
    await r.put("committed.txt", "kept by a commit\n");
    await r.put("loose.txt", "loose\n");
    r.g("add", "committed.txt");
    r.g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "turn");
  });
  const done = await a.restore("t1", true);
  assert.equal(done.ok, true, done.message);
  assert.equal(done.removed, 1, "only the loose one");
  assert.equal(existsSync(join(r.dir, "committed.txt")), false, "the reset took it, as it always did");
  assert.equal(existsSync(join(r.dir, "loose.txt")), false);
});

test("a restore that fails halfway removes nothing", async () => {
  const r = await repo({ "a.txt": "zero\n" });
  const a = agentIn(r.dir);
  await a.turn("t1", "do it", async () => r.put("new.txt", "new\n"));
  r.g("checkout", "-qb", "other"); // the turn began on main
  const done = await a.restore("t1", true);
  assert.equal(done.ok, false);
  assert.match(done.message, /began on branch main/);
  assert.equal(await r.read("new.txt"), "new\n", "the branch guard comes first");
  assert.deepEqual(await trashFolders(r.dir), []);
});

test("a big turn is refused whole, not half removed", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "scaffold", async () => {
    await mkdir(join(r.dir, "gen"));
    for (let i = 0; i <= C.REMOVE_MAX; i++) await writeFile(join(r.dir, "gen", `f${i}.txt`), "x");
  });
  const done = await a.restore("t1", true);
  assert.equal(done.ok, true, done.message);
  assert.equal(done.removed, 0);
  assert.match(done.message, new RegExp(`at most ${C.REMOVE_MAX}`));
  assert.equal(existsSync(join(r.dir, "gen", "f0.txt")), true);
  assert.deepEqual(await trashFolders(r.dir), []);
});

test("a few hundred files move, with their folders", async () => {
  const r = await repo();
  const a = agentIn(r.dir);
  await a.turn("t1", "scaffold", async () => {
    for (let i = 0; i < 300; i++) await r.put(`src/part${i % 7}/file-${i}.txt`, `content ${i}\n`);
  });
  const done = await a.restore("t1", true);
  assert.equal(done.removed, 300, done.message);
  assert.equal(existsSync(join(r.dir, "src")), false);
  assert.equal((await a.undo()).ok, true);
  assert.equal(await r.read("src/part3/file-3.txt"), "content 3\n");
  assert.equal((await readdir(join(r.dir, "src", "part0"))).length, 43);
});

// ── Safety ──────────────────────────────────────────────────────────────────────────────────────

test("moveToTrash never touches a path outside the folder, Faro's own, a folder, or one through a link", async () => {
  const r = await repo();
  const outside = await mkdtemp(join(tmpdir(), "faro-outside-"));
  made.push(outside);
  await writeFile(join(outside, "victim.txt"), "do not touch\n");
  await r.put("real.txt", "fine\n");
  await r.put(".faro/plan.md", "plan\n");
  await mkdir(join(r.dir, "adir"));
  let linked = true;
  try {
    await symlink(outside, join(r.dir, "link"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    linked = false; // no right to make links here
  }
  const hostile = ["../" + outside.split(/[\\/]/).pop() + "/victim.txt", join(outside, "victim.txt"), ".faro/plan.md", "adir", "adir/", "missing.txt", ...(linked ? ["link/victim.txt"] : [])];
  const done = await C.moveToTrash(r.dir, [...hostile, "real.txt"], "turn1");
  assert.deepEqual(done.moved, ["real.txt"], "only the plain file in the folder moved");
  assert.equal(done.failed.length, hostile.length);
  assert.equal(await readFile(join(outside, "victim.txt"), "utf8"), "do not touch\n");
  assert.equal(existsSync(join(r.dir, ".faro", "plan.md")), true);
  assert.equal(existsSync(join(r.dir, "adir")), true);
  assert.equal(existsSync(join(r.dir, "real.txt")), false);
});

test("a link inside the folder, to a file or a folder outside it, is never followed by a restore", async () => {
  const r = await repo();
  const outside = await mkdtemp(join(tmpdir(), "faro-outside-"));
  made.push(outside);
  await writeFile(join(outside, "victim.txt"), "do not touch\n");
  const a = agentIn(r.dir);
  const links = [];
  await a.turn("t1", "link out", async () => {
    await r.put("plain.txt", "plain\n");
    // Each is tried alone: a Windows user without the right to make symlinks can still make a junction (and git follows it).
    for (const [target, name, kind] of [[join(outside, "victim.txt"), "filelink.txt", "file"], [outside, "dirlink", process.platform === "win32" ? "junction" : "dir"]]) {
      try {
        await symlink(target, join(r.dir, name), kind);
        links.push(name);
      } catch {
        // No right to make this kind of link here.
      }
    }
  });
  assert.deepEqual(await C.createdSince(r.dir, a.ring()[0].at, a.ring()[0].u), ["plain.txt"], "nothing reached through a link is listed, so none is offered for removal");
  const done = await a.restore("t1", true);
  assert.equal(done.ok, true, done.message);
  assert.equal(await readFile(join(outside, "victim.txt"), "utf8"), "do not touch\n", "the file the link points to is untouched");
  assert.equal(existsSync(join(outside, "victim.txt")), true);
  assert.equal(existsSync(join(r.dir, "plain.txt")), false, "the plain file went");
  // A machine that can't make links still ran the rest. Where they exist, the links stay as they were.
  for (const name of links) assert.equal(existsSync(join(r.dir, name)), true, name);
  assert.equal(done.removed, 1);
});

test("old trash folders are pruned, and only folders named like Faro's", async () => {
  const r = await repo();
  await r.put("new.txt");
  const base = trashBase(r.dir);
  const stale = join(base, "20200101T000000000Z-turn1");
  const fresh = join(base, `${new Date(Date.now() - 86_400_000).toISOString().replace(/[-:.]/g, "")}-turn2`);
  const other = join(base, "keep-me");
  for (const d of [stale, fresh, other]) {
    await mkdir(d, { recursive: true });
    await writeFile(join(d, "f.txt"), "x");
  }
  const done = await C.moveToTrash(r.dir, ["new.txt"], "turn3");
  assert.deepEqual(done.moved, ["new.txt"]);
  assert.equal(existsSync(stale), false, "older than 30 days: removed");
  assert.equal(existsSync(fresh), true, "a day old: kept");
  assert.equal(existsSync(other), true, "not named like Faro's: never touched");
});

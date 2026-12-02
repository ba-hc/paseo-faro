import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const F = await load("/shared/reviewfiles.ts");
const R = await load("/server/review.ts");

const f = (path, additions, deletions = 0, status = "M") => ({ path, status, additions, deletions });

// ── What kind of file ──
for (const [p, kind] of [
  ["package-lock.json", "generated"],
  ["web/pnpm-lock.yaml", "generated"],
  ["dist/app.js", "generated"],
  ["src/a.snap", "generated"],
  ["public/app.min.js", "generated"],
  ["tests/a.test.ts", "test"],
  ["src/__tests__/x.ts", "test"],
  ["README.md", "doc"],
  ["client/i18n/home.ts", "doc"],
  ["docs/a.png", "doc"],
  ["client/panel.tsx", "source"],
  ["server/pr.ts", "source"],
]) assert.equal(F.kindOf(p), kind, p);
assert.equal(F.riskHint("db/migrations/001.sql", 5), 1);
assert.equal(F.riskHint("server/auth.ts", 5), 1);
assert.equal(F.riskHint(".github/workflows/ci.yml", 1), 1);
assert.equal(F.riskHint("client/panel.tsx", 20), 0);
assert.equal(F.riskHint("client/panel.tsx", 600), 1, "a very large change deserves a closer look");

// ── Reading order without a review ──
{
  const files = [
    f("package-lock.json", 6, 6),
    f("tests/a.test.ts", 62),
    f("README.md", 8, 12),
    f("client/tokens.ts", 4, 16),
    f("client/sidebar.tsx", 120, 180),
    f("client/web.ts", 38, 74),
    f("client/picker.tsx", 22, 31),
    f("client/i18n/home.ts", 14, 9),
    f("server/a.ts", 1),
    f("server/b.ts", 1),
    f("server/c.ts", 1),
  ];
  const g = F.groupFiles(files);
  // The five largest source files lead, biggest first; the rest of the code follows with docs and strings.
  assert.deepEqual(g.start.map((x) => x.path), ["client/sidebar.tsx", "client/web.ts", "client/picker.tsx", "client/tokens.ts", "server/a.ts"]);
  assert.deepEqual(g.then.map((x) => x.path), ["client/i18n/home.ts", "README.md", "server/b.ts", "server/c.ts"].sort((a, b) => files.find((x) => x.path === b).additions + files.find((x) => x.path === b).deletions - (files.find((x) => x.path === a).additions + files.find((x) => x.path === a).deletions) || a.localeCompare(b)));
  assert.deepEqual(g.folded.map((x) => x.path), ["tests/a.test.ts", "package-lock.json"]);
  assert.equal(g.start.length + g.then.length + g.folded.length, files.length, "every file is somewhere, once");
  assert.ok(g.start.every((x) => x.group === "start"));
  assert.equal(F.groupFiles([]).start.length, 0);
}

// ── Reading order from a guided review: its order, groups and risk win ──
{
  const files = [f("a.ts", 5), f("b.ts", 50), f("c.ts", 1), f("tests/d.test.ts", 9)];
  const g = F.groupFiles(files, { order: [{ path: "c.ts", group: "start" }, { path: "a.ts", group: "start" }, { path: "b.ts", group: "then" }], risk: new Map([["c.ts", 2]]) });
  assert.deepEqual(g.start.map((x) => x.path), ["c.ts", "a.ts"]);
  assert.deepEqual(g.then.map((x) => x.path), ["b.ts"]);
  assert.deepEqual(g.folded.map((x) => x.path), ["tests/d.test.ts"], "files the review didn't place fall back to the rules");
  assert.equal(g.start[0].risk, 2);
  assert.equal(g.start[1].risk, 0);
}

// ── Viewed marks, progress and what arrived ──
{
  const groups = F.groupFiles([f("a.ts", 5), f("b.ts", 4), f("tests/a.test.ts", 3)]);
  const marks = { "a.ts": { viewed: true, changed: false, opened: true }, "tests/a.test.ts": { viewed: true, changed: false, opened: false } };
  assert.deepEqual(F.viewedProgress(groups, marks), { seen: 1, total: 2 }, "folded files don't count");
  assert.deepEqual(F.viewedProgress(groups, {}), { seen: 0, total: 2 });
  const frozen = { "a.ts": F.sigOf(f("a.ts", 5)), "b.ts": F.sigOf(f("b.ts", 4)) };
  assert.deepEqual(F.arrivals(frozen, [f("a.ts", 5), f("b.ts", 4)]), []);
  assert.deepEqual(F.arrivals(frozen, [f("a.ts", 5), f("b.ts", 9), f("new.ts", 1)]), ["b.ts", "new.ts"]);
  assert.deepEqual(F.gone(frozen, [f("a.ts", 5)]), ["b.ts"]);
  // Not looked at closely: folded files never opened, and files marked viewed without opening the diff.
  const g2 = F.groupFiles([f("a.ts", 5), f("b.ts", 4), f("package-lock.json", 3), f("tests/a.test.ts", 2)]);
  const m2 = { "a.ts": { viewed: true, changed: false, opened: false }, "b.ts": { viewed: true, changed: false, opened: true }, "tests/a.test.ts": { viewed: false, changed: false, opened: true } };
  assert.deepEqual(F.notLookedAt(g2, m2), [{ path: "package-lock.json", why: "folded" }, { path: "a.ts", why: "viewed-unopened" }]);
  assert.deepEqual(F.notLookedAt(F.groupFiles([]), {}), []);
}

// ── Safe paths ──
for (const bad of ["", "/etc/passwd", "C:/x", "../x", "a/../../b", "-rf", "a\u0000b"]) assert.equal(R.safePath(bad), null, JSON.stringify(bad));
assert.equal(R.safePath("client\\panel.tsx"), "client/panel.tsx");

// ── Marks tied to content ──
{
  // A fake git: the hash of a path is its current content; a missing file makes the whole call fail, like the real thing.
  const disk = { "a.ts": "h-a1", "b.ts": "h-b1" };
  const calls = [];
  const run = async (_cwd, args) => {
    calls.push(args);
    assert.equal(args[0], "hash-object");
    const paths = args.slice(2);
    if (paths.some((p) => !(p in disk))) throw new Error("fatal: could not open file");
    return paths.map((p) => disk[p]).join("\n") + "\n";
  };
  R.resetMarks();
  const cwd = "/work/app";
  // Nothing marked yet.
  let marks = await R.marksFor(cwd, ["a.ts", "b.ts"], run);
  assert.deepEqual(marks, { "a.ts": { viewed: false, changed: false, opened: false }, "b.ts": { viewed: false, changed: false, opened: false } });
  // Viewed: it sticks to this content.
  assert.deepEqual(await R.setMark(cwd, "a.ts", "view", run), { viewed: true, changed: false, opened: false });
  assert.equal((await R.marksFor(cwd, ["a.ts"], run))["a.ts"].viewed, true);
  // The agent edits it: no longer viewed, and it says changed.
  disk["a.ts"] = "h-a2";
  assert.deepEqual((await R.marksFor(cwd, ["a.ts"], run))["a.ts"], { viewed: false, changed: true, opened: false });
  // Viewing again takes the new text.
  await R.setMark(cwd, "a.ts", "view", run);
  assert.deepEqual((await R.marksFor(cwd, ["a.ts"], run))["a.ts"], { viewed: true, changed: false, opened: false });
  // Opening a diff is its own mark, also tied to the content.
  assert.deepEqual(await R.setMark(cwd, "b.ts", "open", run), { viewed: false, changed: false, opened: true });
  disk["b.ts"] = "h-b2";
  assert.equal((await R.marksFor(cwd, ["b.ts"], run))["b.ts"].opened, false);
  // Unviewing, and a file that is gone (deleted in the diff) can't be viewed.
  await R.setMark(cwd, "a.ts", "unview", run);
  assert.equal((await R.marksFor(cwd, ["a.ts"], run))["a.ts"].viewed, false);
  assert.deepEqual(await R.setMark(cwd, "gone.ts", "view", run), { viewed: false, changed: false, opened: false });
  // One missing path doesn't lose the others in the same chunk.
  const mixed = await R.blobHashes(cwd, ["a.ts", "gone.ts", "b.ts"], run);
  assert.deepEqual(mixed, { "a.ts": "h-a2", "gone.ts": null, "b.ts": "h-b2" });
  // Paths that aren't the repo's are refused and never reach git.
  calls.length = 0;
  assert.deepEqual(await R.blobHashes(cwd, ["../secret", "/etc/passwd"], run), {});
  assert.equal(calls.length, 0);
  await assert.rejects(R.setMark(cwd, "../secret", "view", run), /isn't a file/);
  // Another folder has its own marks.
  assert.equal((await R.marksFor("/work/other", ["a.ts"], run))["a.ts"].viewed, false);
}
// ── Since I looked: leaving keeps what you saw, entering compares against it ──
{
  R.resetLooks();
  const cwd = "/work/app";
  const take = (n) => async (_cwd, at) => ({ at, head: "a".repeat(40), stash: n ? String(n).repeat(40).slice(0, 40) : null, cwd: "/work/app", branch: "main" });
  // Never looked: nothing to compare with.
  assert.equal(R.lookEnter(cwd), null);
  assert.deepEqual(await R.sinceChanges(cwd), { at: null, base: null, files: [], additions: 0, deletions: 0 });
  await assert.rejects(R.sinceDiff(cwd, "a.ts"), /haven't looked/);
  // You leave at T1; coming back, "since" starts at T1.
  await R.lookLeave(cwd, take(1), Date.parse("2026-01-01T10:00:00Z"));
  assert.equal(R.lookEnter(cwd), "2026-01-01T10:00:00.000Z");
  // Entering again without leaving keeps the same point (a second device, a reload).
  assert.equal(R.lookEnter(cwd), "2026-01-01T10:00:00.000Z");
  // Leaving twice within 10 s keeps the first snapshot; later ones replace it.
  await R.lookLeave(cwd, take(2), Date.parse("2026-01-01T11:00:00Z"));
  await R.lookLeave(cwd, take(3), Date.parse("2026-01-01T11:00:05Z"));
  assert.equal(R.lookEnter(cwd), "2026-01-01T11:00:00.000Z");
  await R.lookLeave(cwd, take(3), Date.parse("2026-01-01T12:00:00Z"));
  assert.equal(R.lookEnter(cwd), "2026-01-01T12:00:00.000Z");
  // A folder where no checkpoint can be taken (not a repo) records nothing.
  await R.lookLeave("/work/plain", async () => null, 1);
  assert.equal(R.lookEnter("/work/plain"), null);
  R.resetLooks();
}
console.log("reviewfiles: all passed");

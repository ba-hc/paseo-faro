import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const H = await load("/shared/hunks.ts");
const { diffLines, reviewMessage } = await load("/client/logic.ts");

const diff = [
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -10,6 +10,7 @@",
  " keep one",
  "-const rowHeight = 44;",
  "+const rowHeight = ROW.height;",
  "+const gap = 4;",
  " keep two",
  " keep three",
  "-  <SearchField />",
  " keep four",
  "@@ -40,2 +41,3 @@",
  " ctx",
  "+  extra();",
  " ctx",
].join("\n");

// ── Runs of changed lines ──
const lines = diffLines(diff);
const hunks = H.changeHunks("a.ts", lines);
assert.equal(hunks.length, 3);
assert.deepEqual(hunks.map((h) => [h.n, h.plus, h.minus]), [[1, 2, 1], [2, 0, 1], [3, 1, 0]]);
assert.equal(hunks[0].first, "const rowHeight = 44;");
assert.equal(hunks[0].newNo, 11, "the note points at the first added line");
assert.equal(hunks[1].newNo, null);
assert.equal(hunks[1].oldNo, 14);
assert.ok(hunks[0].excerpt.startsWith("-const rowHeight = 44;\n+const rowHeight = ROW.height;"));
assert.ok(lines[hunks[0].from].kind === "del" && lines[hunks[0].to].kind === "add");
assert.equal(new Set(hunks.map((h) => h.key)).size, 3, "each change has its own key");
assert.deepEqual(H.changeHunks("a.ts", []), []);
assert.deepEqual(H.changeHunks("a.ts", diffLines(" only context")), []);

// ── A change's key follows its own text, not its place ──
{
  const moved = H.changeHunks("a.ts", diffLines(diff.replace("@@ -10,6 +10,7 @@", "@@ -20,6 +20,7 @@")));
  assert.equal(moved[0].key, hunks[0].key, "the same change at another line keeps its key");
  const rewritten = H.changeHunks("a.ts", diffLines(diff.replace("+const gap = 4;", "+const gap = 8;")));
  assert.notEqual(rewritten[0].key, hunks[0].key, "a rewritten change is a new one");
  assert.equal(rewritten[1].key, hunks[1].key, "the others are untouched");
  assert.notEqual(H.changeHunks("b.ts", lines)[0].key, hunks[0].key, "another file, another key");
}

// ── Undo as a note ──
{
  const note = H.undoNote("a.ts", hunks[0]);
  assert.deepEqual(note, { path: "a.ts", line: 11, side: "new", excerpt: hunks[0].excerpt, note: "Undo this change here (const rowHeight = 44;) and don't bring it back." });
  assert.equal(H.undoNote("a.ts", hunks[1]).side, "old");
  // It rides along in the review message with the change it is about.
  const msg = reviewMessage([note]);
  assert.ok(msg.includes("a.ts:11") && msg.includes("Undo this change here") && msg.includes("+const rowHeight = ROW.height;"));
}

// ── Where each change stands ──
{
  const none = {};
  const st = (h, notes, d) => H.hunkStateOf(h, "a.ts", notes, d);
  assert.equal(st(hunks[0], [], none), "pending");
  assert.equal(st(hunks[0], [], { [hunks[0].key]: "keep" }), "keep");
  // Undo queued: its note is in the review. Taking the note out puts it back to pending.
  const note = H.undoNote("a.ts", hunks[0]);
  assert.equal(st(hunks[0], [note], none), "queued");
  assert.equal(st(hunks[0], [], none), "pending");
  // A note for the same text in another file is not this change.
  assert.equal(H.hunkStateOf(hunks[0], "b.ts", [note], none), "pending");
  // Queued beats a Keep it replaced; sent beats everything.
  assert.equal(st(hunks[0], [note], { [hunks[0].key]: "keep" }), "queued");
  assert.equal(st(hunks[0], [], { [hunks[0].key]: "sent" }), "sent");
  // The file counts as viewed once every change is decided.
  assert.equal(H.allDecided(["keep", "queued", "sent"]), true);
  assert.equal(H.allDecided(["keep", "pending"]), false);
  assert.equal(H.allDecided([]), false);
  // Sending the review turns the queued Undos into sent ones, and keeps the Keeps.
  const after = H.afterSend({ [hunks[1].key]: "keep" }, [hunks[0].key]);
  assert.deepEqual(after, { [hunks[1].key]: "keep", [hunks[0].key]: "sent" });
  assert.equal(st(hunks[0], [], after), "sent");
  // The record stays small.
  const big = H.afterSend(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, "keep"])), ["new"], 200);
  assert.equal(Object.keys(big).length, 200);
  assert.equal(big.new, "sent");
}
console.log("hunks: all passed");

import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const K = await load("/shared/conflicts.ts");
const R = await load("/shared/radar.ts");

const lines = (...l) => l.join("\n") + "\n";
const texts = (side) => side.map((l) => l.text);

// ── Markers: what is one and what is only text ──
{
  assert.deepEqual(K.markOf("<<<<<<< HEAD"), { ch: "<", size: 7 });
  assert.deepEqual(K.markOf("<<<<<<<"), { ch: "<", size: 7 });
  assert.deepEqual(K.markOf(">>>>>>> feature/cache\r"), { ch: ">", size: 7 }, "a CRLF file's markers");
  assert.deepEqual(K.markOf("||||||| base"), { ch: "|", size: 7 });
  assert.deepEqual(K.markOf("======="), { ch: "=", size: 7 });
  assert.deepEqual(K.markOf("=======\r"), { ch: "=", size: 7 });
  assert.deepEqual(K.markOf("<<<<<<<<< x"), { ch: "<", size: 9 }, "a larger marker size (the conflict-marker-size attribute)");
  assert.equal(K.markOf("<<<<<< short"), null, "six is not a marker");
  assert.equal(K.markOf("<<<<<<<x"), null, "a label comes after a space");
  assert.equal(K.markOf("======= trailing text"), null, "the separator has no label");
  assert.equal(K.markOf("  <<<<<<< indented"), null, "a marker starts the line");
  assert.equal(K.markOf("Title\n======="), null);
  assert.equal(K.markOf("const s = '<<<<<<< HEAD'"), null, "markers inside a string on a code line are code");
  assert.equal(K.markOf(""), null);
}

// ── Two regions, context, numbers, and which lines differ ──
{
  const file = lines(
    "one", // 1
    "two", // 2
    "three", // 3
    "four", // 4
    "<<<<<<< a1b2c3d4", // 5
    "shared line",
    "TWO from a",
    "=======",
    "shared line",
    "TWO from b",
    "extra from b",
    ">>>>>>> e5f6", // 12
    "after one", // 13
    "after two",
    "after three",
    "after four", // 16
    "<<<<<<< a1b2c3d4", // 17
    "x",
    "=======",
    "y",
    ">>>>>>> e5f6", // 21
    "tail", // 22
  );
  const p = K.parseConflicts(file);
  assert.equal(p.ok, true);
  assert.equal(p.total, 2);
  assert.equal(p.more, 0);
  assert.equal(p.hasBase, false);
  assert.equal(p.lines, 3 + 2 + 1 + 1, "both sides' lines, all regions: 2 + 3 and 1 + 1");
  const [r1, r2] = p.regions;
  assert.equal(r1.start, 5);
  assert.equal(r1.end, 12);
  assert.deepEqual(texts(r1.before), ["two", "three", "four"], "three lines of context before");
  assert.deepEqual(r1.before.map((l) => l.n), [2, 3, 4], "numbers are the merged file's");
  assert.deepEqual(texts(r1.a), ["shared line", "TWO from a"]);
  assert.deepEqual(r1.a.map((l) => l.n), [6, 7]);
  assert.deepEqual(texts(r1.b), ["shared line", "TWO from b", "extra from b"]);
  assert.deepEqual(r1.b.map((l) => l.n), [9, 10, 11], "b's lines are numbered in the file");
  assert.deepEqual(r1.a.map((l) => l.diff), [false, true], "the shared line is not marked, the changed one is");
  assert.deepEqual(r1.b.map((l) => l.diff), [false, true, true]);
  assert.equal(r1.base, null);
  assert.deepEqual(texts(r1.after), ["after one", "after two", "after three"]);
  assert.equal(r2.start, 17);
  assert.deepEqual(texts(r2.before), ["after two", "after three", "after four"], "the context may be lines the other region also shows");
  assert.deepEqual(texts(r2.after), ["tail"], "context stops at the end of the file");
  assert.deepEqual(texts(r2.a), ["x"]);
  assert.deepEqual(texts(r2.b), ["y"]);
  // The labels git wrote (a hash, a branch) are not read: the first marker side is `a`, the second `b`.
  assert.equal(JSON.stringify(p).includes("a1b2c3d4"), false);
  // Context never runs into the neighbouring region.
  const tight = K.parseConflicts(lines("<<<<<<< x", "p", "=======", "q", ">>>>>>> y", "mid", "<<<<<<< x", "r", "=======", "s", ">>>>>>> y"));
  assert.deepEqual(texts(tight.regions[0].after), ["mid"]);
  assert.deepEqual(texts(tight.regions[1].before), ["mid"]);
  assert.deepEqual(tight.regions[0].before, []);
}

// ── diff3 style: the common ancestor ──
{
  const file = lines("head", "<<<<<<< ours", "ours line", "||||||| base", "base line", "base two", "=======", "theirs line", ">>>>>>> theirs", "foot");
  const p = K.parseConflicts(file);
  assert.equal(p.ok, true);
  assert.equal(p.hasBase, true);
  const r = p.regions[0];
  assert.deepEqual(texts(r.a), ["ours line"]);
  assert.deepEqual(texts(r.base), ["base line", "base two"]);
  assert.deepEqual(texts(r.b), ["theirs line"]);
  assert.equal(p.lines, 2, "the common ancestor's lines are not counted: they are what both started from");
  assert.deepEqual(r.base.map((l) => l.n), [5, 6]);
}

// ── CRLF: markers and lines read the same, and no carriage returns come out ──
{
  const file = ["a", "<<<<<<< w1", "x", "=======", "y", ">>>>>>> w2", "z", ""].join("\r\n");
  const p = K.parseConflicts(file);
  assert.equal(p.ok, true);
  assert.equal(p.total, 1);
  assert.deepEqual(texts(p.regions[0].a), ["x"]);
  assert.deepEqual(texts(p.regions[0].b), ["y"]);
  assert.deepEqual(texts(p.regions[0].after), ["z"]);
  assert.equal(JSON.stringify(p).includes("\\r"), false, "no carriage return in what is shown");
  assert.deepEqual(K.splitLines("a\r\nb\r\n"), ["a", "b"]);
  assert.deepEqual(K.splitLines("a\nb"), ["a", "b"]);
  assert.deepEqual(K.splitLines(""), []);
}

// ── Nested-looking markers and look-alikes ──
{
  // A Markdown title underlined with seven equals signs is not a separator outside a region.
  const md = K.parseConflicts(lines("Title", "=======", "text", "<<<<<<< a", "p", "=======", "q", ">>>>>>> b"));
  assert.equal(md.ok, true);
  assert.equal(md.total, 1);
  assert.deepEqual(texts(md.regions[0].a), ["p"]);
  assert.deepEqual(texts(md.regions[0].before), ["Title", "=======", "text"], "the underline is context, not a marker");
  // A region that holds, as text, a whole conflict (a fixture, a doc about merging) is still one region.
  const nested = K.parseConflicts(
    lines("<<<<<<< a", "const s = `", "<<<<<<< HEAD", "inner one", "=======", "inner two", ">>>>>>> topic", "`;", "=======", "other", ">>>>>>> b"),
  );
  assert.equal(nested.ok, true);
  assert.equal(nested.total, 1, "the nested block is the first side's text");
  assert.equal(nested.regions[0].a.length, 7);
  assert.deepEqual(texts(nested.regions[0].b), ["other"]);
  // Markers of another size are text, not part of the region.
  const sizes = K.parseConflicts(lines("<<<<<<< a", "<<<<<<<<< fixture", "=======", "b side", ">>>>>>> b"));
  assert.equal(sizes.ok, true);
  assert.equal(sizes.total, 1);
  assert.deepEqual(texts(sizes.regions[0].a), ["<<<<<<<<< fixture"], "a nine-character line is not a marker of a seven-character region");
  // An opener that never closes: the markers can't be trusted, so nothing is shown.
  const open = K.parseConflicts(lines("<<<<<<< a", "p", "=======", "q"));
  assert.equal(open.ok, false);
  assert.deepEqual(open.regions, []);
  // A close with no separator is not a region either.
  assert.equal(K.parseConflicts(lines("<<<<<<< a", "p", ">>>>>>> b")).ok, false);
  // An unbalanced opener inside a region swallows its close: unclear, not a wrong answer.
  assert.equal(K.parseConflicts(lines("<<<<<<< a", "<<<<<<< stray", "=======", "q", ">>>>>>> b")).ok, false);
  // Stray separators and closers outside any region are text.
  const stray = K.parseConflicts(lines("x", "=======", ">>>>>>> note", "y"));
  assert.equal(stray.ok, true);
  assert.equal(stray.total, 0);
  // Nothing in it.
  assert.deepEqual(K.parseConflicts("just text\n").regions, []);
  assert.deepEqual(K.parseConflicts("").regions, []);
}

// ── The caps ──
{
  const region = (i, n = 1) => ["<<<<<<< a", ...Array.from({ length: n }, (_, k) => `a${i}-${k}`), "=======", ...Array.from({ length: n }, (_, k) => `b${i}-${k}`), ">>>>>>> b", `gap ${i}`];
  const many = K.parseConflicts(lines(...Array.from({ length: 9 }, (_, i) => region(i)).flat()));
  assert.equal(many.total, 9);
  assert.equal(many.regions.length, 6, "at most six regions per file");
  assert.equal(many.more, 3);
  assert.equal(many.lines, 18, "the size counts every region, shown or not");
  const long = K.parseConflicts(lines(...region(0, 90)));
  assert.equal(long.regions[0].a.length, 60, "at most sixty lines a side");
  assert.equal(long.regions[0].aMore, 30);
  assert.equal(long.regions[0].b.length, 60);
  assert.equal(long.regions[0].bMore, 30);
  assert.equal(long.lines, 180);
  // A long line is cut.
  const wide = K.parseConflicts(lines("<<<<<<< a", "word ".repeat(200), "=======", "y", ">>>>>>> b"));
  assert.ok(wide.regions[0].a[0].text.length <= K.LINE_CHARS + 1);
  assert.ok(wide.regions[0].a[0].text.endsWith("…"));
}

// ── Secrets are masked, in the lines and in the context ──
{
  const key = "sk-" + "ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
  // Written in halves so this repo's own safety checks don't read the fixture as a real key.
  const pk = "PRIVATE" + " KEY";
  const pem = [`-----BEGIN RSA ${pk}-----`, "MIIEowIBAAKCAQEAabcdefghijklmnopqrstuvwxyz", "short", `-----END RSA ${pk}-----`];
  const file = lines(`API_KEY="${key}"`, "<<<<<<< a", `token = "${key}"`, ...pem, "=======", 'password = "hunter2hunter2"', ">>>>>>> b", `after ${key}`);
  const p = K.parseConflicts(file);
  const shown = JSON.stringify(p);
  assert.equal(shown.includes(key), false, "a key never shows, in a side or in the context");
  assert.equal(shown.includes("abcdefghijklmnopqrstuvwxyz0123456789"), false);
  assert.equal(shown.includes("hunter2hunter2"), false);
  assert.equal(shown.includes("MIIEow"), false, "a private key block is masked whole");
  assert.equal(shown.includes("short"), false);
  assert.equal(p.regions[0].a.length, 5, "masking keeps the lines: the numbers still match the file");
  assert.deepEqual(p.regions[0].a.map((l) => l.n), [3, 4, 5, 6, 7]);
  assert.deepEqual(texts(p.regions[0].a).slice(1), ["[private key]", "[private key]", "[private key]", "[private key]"]);
}

// ── Which lines differ ──
{
  assert.deepEqual(K.markDiff(["a", "b", "c"], ["a", "x", "c"]), [[false, true, false], [false, true, false]]);
  assert.deepEqual(K.markDiff(["a"], ["a"]), [[false], [false]]);
  assert.deepEqual(K.markDiff([], ["a"]), [[], [true]]);
  assert.deepEqual(K.markDiff(["a", "", "b"], ["a", "b"]), [[false, false, false], [false, false]], "a blank line is never marked");
  assert.deepEqual(K.markDiff(["a  "], ["a"]), [[false], [false]], "trailing space alone is not a difference");
  assert.deepEqual(K.markDiff(["a", "b"], ["b", "a"]).map((m) => m.filter(Boolean).length), [1, 1], "a swap leaves one line of each out of the common run");
}

// ── Size from marker lines alone (what git grep finds) ──
{
  const marks = (...spec) => spec.map(([i, ch, size = 7]) => ({ i, ch, size }));
  assert.deepEqual(K.sizeOfMarks(marks([1, "<"], [3, "="], [5, ">"], [10, "<"], [12, "="], [13, ">"])), { ok: true, regions: 2, lines: 2 + 1 });
  assert.deepEqual(K.sizeOfMarks(marks([1, "<"], [3, "|"], [5, "="], [7, ">"])), { ok: true, regions: 1, lines: 2 }, "diff3: the ancestor is not counted");
  assert.deepEqual(K.sizeOfMarks(marks([1, "<"], [3, "="])), { ok: false, regions: 0, lines: 0 });
  assert.deepEqual(K.sizeOfMarks([]), { ok: true, regions: 0, lines: 0 });
  // The same answer as reading the whole file.
  const file = lines("a", "<<<<<<< x", "p", "q", "=======", "r", ">>>>>>> y", "b");
  const ms = K.splitLines(file).flatMap((l, i) => {
    const m = K.markOf(l);
    return m ? [{ i, ...m }] : [];
  });
  assert.equal(K.sizeOfMarks(ms).lines, K.parseConflicts(file).lines);
}

// ── Sides exchanged ──
{
  const p = K.parseConflicts(lines("<<<<<<< x", "mine", "=======", "theirs", ">>>>>>> y"));
  const found = { status: "regions", regions: p.regions, total: 1, lines: 2, more: 0, hasBase: false };
  const swapped = K.swapHunks(found);
  assert.deepEqual(texts(swapped.regions[0].a), ["theirs"]);
  assert.deepEqual(texts(swapped.regions[0].b), ["mine"]);
  assert.deepEqual(swapped.regions[0].a.map((l) => l.n), [2], "numbered as the file would read with the new first side on top");
  assert.deepEqual(swapped.regions[0].b.map((l) => l.n), [4]);
  // With a common ancestor between them.
  const three = K.parseConflicts(lines("<<<<<<< x", "mine", "||||||| o", "old", "old2", "=======", "theirs", "theirs2", ">>>>>>> y"));
  const turned = K.swapRegion(three.regions[0]);
  assert.deepEqual(turned.a.map((l) => [l.n, l.text]), [[2, "theirs"], [3, "theirs2"]]);
  assert.deepEqual(turned.base.map((l) => [l.n, l.text]), [[5, "old"], [6, "old2"]]);
  assert.deepEqual(turned.b.map((l) => [l.n, l.text]), [[8, "mine"]]);
  assert.equal(turned.end, three.regions[0].end);
  assert.deepEqual(K.swapHunks(K.swapHunks(found)), found, "twice is as it was");
  assert.deepEqual(K.swapHunks({ status: "deleted", deletedBy: "a" }), { status: "deleted", deletedBy: "b" });
  assert.deepEqual(K.swapHunks({ status: "binary" }), { status: "binary" });
  assert.equal(K.looksBinary("a\0b"), true);
  assert.equal(K.looksBinary("plain\n"), false);
  const text = K.regionText(p.regions[0], { a: "your branch", b: "main" });
  assert.deepEqual(text, ["<<<<<<< your branch", "mine", "=======", "theirs", ">>>>>>> main"]);
}

// ── The "Update from main" note ──
{
  const regionsOf = (file) => K.parseConflicts(file);
  const p = regionsOf(lines("ctx", "<<<<<<< x", "branch line", "=======", "main line", ">>>>>>> y", "ctx2"));
  const items = [
    { path: "src/a.ts", kind: "content", hunks: { status: "regions", regions: p.regions, total: 1, lines: 2, more: 0, hasBase: false } },
    { path: "img/logo.png", kind: "content", hunks: { status: "binary" } },
    { path: "old.ts", kind: "modify-delete", hunks: { status: "deleted", deletedBy: "b" } },
    { path: "mine.ts", kind: "modify-delete", hunks: { status: "deleted", deletedBy: "a" } },
    { path: ".env", kind: "add-add", hunks: { status: "secret" } },
  ];
  const note = R.updateText({ items, total: 5 });
  assert.match(note, /main moved, and your branch will conflict with it/);
  assert.match(note, /- src\/a\.ts \(both edit\)/);
  assert.match(note, /- old\.ts \(one deletes it, the other edits it\)/);
  assert.match(note, /```text\nsrc\/a\.ts, lines 2-6\n<<<<<<< your branch\nbranch line\n=======\nmain line\n>>>>>>> main\n/);
  assert.match(note, /img\/logo\.png: binary file, no lines to show/);
  assert.match(note, /old\.ts: main deleted it and your branch changed it/);
  assert.match(note, /mine\.ts: your branch deleted it and main changed it/);
  assert.match(note, /\.env: it looks like it holds secrets/);
  assert.match(note, /the way this repo usually does it \(a merge or a rebase\)/);
  assert.match(note, /keeping both intents/);
  assert.match(note, /Run the project's check/);
  assert.match(note, /Never push/);
  assert.doesNotMatch(note, /Don't merge/, "this note is the one that asks for the merge");
  // 120 lines at most, and it says what it left out.
  const big = K.parseConflicts(lines("<<<<<<< x", ...Array.from({ length: 60 }, (_, i) => `a${i}`), "=======", ...Array.from({ length: 60 }, (_, i) => `b${i}`), ">>>>>>> y"));
  const cut = R.updateText({ items: [{ path: "big.ts", kind: "content", hunks: { status: "regions", regions: big.regions, total: 1, lines: 120, more: 0, hasBase: false } }], total: 1 });
  const block = cut.split("```text\n")[1].split("\n```")[0].split("\n");
  assert.equal(block.length, 121, "120 lines and the line that says how many are not shown");
  assert.match(block[block.length - 1], /… \d+ more lines not shown\./);
  // More files than listed, more regions than read.
  const many = R.updateText({ items: Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.ts`, kind: "content", hunks: { status: "binary" } })), total: 30 });
  assert.match(many, /- … and 22 more/);
  const more = R.updateText({ items: [{ path: "x.ts", kind: "content", hunks: { status: "regions", regions: p.regions, total: 9, lines: 20, more: 8, hasBase: false } }], total: 1 });
  assert.match(more, /x\.ts: … 8 more regions not shown\./);
  // A code fence in a line can't close the note's own.
  const fence = K.parseConflicts(lines("<<<<<<< x", "```", "=======", "y", ">>>>>>> y"));
  assert.doesNotMatch(R.updateText({ items: [{ path: "f.md", kind: "content", hunks: { status: "regions", regions: fence.regions, total: 1, lines: 2, more: 0, hasBase: false } }], total: 1 }).split("```text\n")[1].split("\n```")[0], /```/);
}

console.log("conflicts tests passed");

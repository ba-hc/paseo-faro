// Faro 2.0's Review panel, its pure half (client/review-model.ts): reading a unified diff into rows with both
// sides' line numbers, the one message a batch of line comments becomes, the message for pstack findings, the
// merge's "Held:" refusal, and which actions the PR strip offers. The calls it builds are checked against the real
// RPC schemas, so the panel and the daemon cannot drift apart.
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

// The diff view is rendered once under Node with the card tests' stand-ins for react, react-native and the SDK
// (tests/cards-stubs.mjs): nothing may throw, show text outside a <Text> or draw a list without keys.
register("./cards-loader.mjs", import.meta.url);
const { render, h } = await import("./cards-stubs.mjs");
const { DiffBlock } = await import("../client/review-changes.tsx");

const M = await import("../client/review-model.ts");
const H = await import("../shared/hardchecks.ts");
const RC = await import("../shared/review-contracts.ts");

// ── The "Held:" refusal ───────────────────────────────────────────────────────────────────────

test("heldText: a hold is read from the start of the message or after the host's own prefix, never from the middle of a sentence", () => {
  const server = H.heldWords({ skipped: 1, secrets: 2 }) + ": a.test.js:3. Unskip and fix it, or keep it skipped with a reason.";
  assert.equal(M.heldText(server), server, "the server's refusal as it is");
  assert.equal(M.HELD_PREFIX, H.HELD_PREFIX, "one spelling with the daemon");
  assert.equal(M.heldText(`Plugin RPC failed: ${server}`), server, "the host may put a prefix that ends in a colon in front");
  assert.equal(M.heldText(`  ${server}\n`), server);
  assert.equal(M.heldText("PR #7 has conflicts with its base."), null);
  assert.equal(M.heldText("The check Held: it is not a hold"), null, "in the middle of a sentence it is not a hold");
  assert.equal(M.heldText(""), null);
  for (const message of [server, "3 checks are failing.", "Held: 1 skipped test"]) assert.equal(M.heldText(message) !== null, H.isHold(message), message);
});

test("errorText: the words of whatever was thrown, with a fallback", () => {
  assert.equal(M.errorText(new Error("  gh isn't signed in ")), "gh isn't signed in");
  assert.equal(M.errorText("plain"), "plain");
  assert.equal(M.errorText(null), "Something went wrong.");
  assert.equal(M.errorText(new Error("")), "Something went wrong.");
});

test("clip ends in an ellipsis only when it cut, and never keeps trailing blanks", () => {
  assert.equal(M.clip("short  \n", 10), "short");
  assert.equal(M.clip("abcdefghij", 10), "abcdefghij");
  assert.equal(M.clip("abcdefghijk", 10), "abcdefghi…");
  assert.equal(M.clip("abcd efghijk", 6), "abcd…", "a blank before the cut goes with it");
});

// ── Reading a diff ────────────────────────────────────────────────────────────────────────────

const TRACKED = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -3,4 +3,5 @@ export function f() {",
  " keep one",
  "-old line",
  "+new line",
  "+extra line",
  " keep two",
  "\\ No newline at end of file",
  "@@ -20,2 +21,2 @@",
  "-- a removed line that starts with dashes",
  "+++ an added line that starts with pluses",
  " tail",
].join("\n");

test("parseDiff: file headers go, hunks and code rows stay, and both sides are numbered", () => {
  const rows = M.parseDiff(TRACKED);
  assert.deepEqual(
    rows.map((r) => [r.kind, r.oldNo ?? null, r.newNo ?? null, r.text]),
    [
      ["hunk", null, null, "@@ -3,4 +3,5 @@ export function f() {"],
      ["ctx", 3, 3, "keep one"],
      ["del", 4, null, "old line"],
      ["add", null, 4, "new line"],
      ["add", null, 5, "extra line"],
      ["ctx", 5, 6, "keep two"],
      ["hunk", null, null, "@@ -20,2 +21,2 @@"],
      ["del", 20, null, "- a removed line that starts with dashes"],
      ["add", null, 21, "++ an added line that starts with pluses"],
      ["ctx", 21, 22, "tail"],
    ],
    "a `--- ` or `+++ ` line inside a hunk is code, not a file header; the no-newline marker is dropped",
  );
});

test("parseDiff: a new file, a rename, a binary file and CRLF", () => {
  const added = M.parseDiff("diff --git a/n.txt b/n.txt\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n");
  assert.deepEqual(added.map((r) => [r.kind, r.newNo ?? null]), [["hunk", null], ["add", 1], ["add", 2]]);

  const renamed = M.parseDiff("diff --git a/x.js b/y.js\nsimilarity index 90%\nrename from x.js\nrename to y.js\nindex 1..2 100644\n--- a/x.js\n+++ b/y.js\n@@ -1 +1 @@\n-a\n+b");
  assert.deepEqual(renamed.map((r) => r.kind), ["hunk", "del", "add"]);

  const binary = M.parseDiff("diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ");
  assert.deepEqual(binary, [], "a binary notice from git's own headers is not a row");
  assert.deepEqual(M.parseDiff("(binary or mode change only)"), [{ kind: "note", text: "(binary or mode change only)" }], "the daemon's own notice is a note");

  const crlf = M.parseDiff("@@ -1,2 +1,2 @@\r\n a\r\n-b\r\n+c\r\n");
  assert.deepEqual(crlf.map((r) => r.text), ["@@ -1,2 +1,2 @@", "a", "b", "c"], "no stray carriage returns");
});

test("parseDiff: an untracked file arrives as bare added lines and is numbered from 1; nothing is nothing", () => {
  const rows = M.parseDiff("+first\n+\n+third");
  assert.deepEqual(rows, [
    { kind: "add", text: "first", oldNo: null, newNo: 1 },
    { kind: "add", text: "", oldNo: null, newNo: 2 },
    { kind: "add", text: "third", oldNo: null, newNo: 3 },
  ]);
  assert.deepEqual(M.parseDiff(""), []);
  assert.deepEqual(M.parseDiff("\n\n"), []);
  assert.deepEqual(M.parseDiff("(symlink: not followed)"), [{ kind: "note", text: "(symlink: not followed)" }]);
});

test("targetOf: an added or unchanged line is its new number, a removed one its old number, headers none", () => {
  const rows = M.parseDiff(TRACKED);
  const [hunk, ctx, del, add] = rows;
  assert.equal(M.targetOf(hunk), null);
  assert.deepEqual(M.targetOf(ctx), { side: "new", line: 3 });
  assert.deepEqual(M.targetOf(del), { side: "old", line: 4 });
  assert.deepEqual(M.targetOf(add), { side: "new", line: 4 });
  assert.equal(M.targetOf({ kind: "note", text: "x" }), null);
  assert.notEqual(M.targetKey({ side: "new", line: 4 }), M.targetKey({ side: "old", line: 4 }), "line 4 of each side are two lines");
});

// ── Line comments, batched ────────────────────────────────────────────────────────────────────

const comment = (o) => ({ id: "x", path: "src/a.ts", side: "new", line: 1, text: "fix", code: "", ...o });

test("commentsMessage: a short header, then `- path:line — comment` per item, the code line quoted under it", () => {
  const text = M.commentsMessage([
    comment({ id: "1", path: "src/b.ts", line: 40, text: "why was this removed?", side: "old", code: "return null;" }),
    comment({ id: "2", path: "src/a.ts", line: 12, text: "use a Map here", code: "  const seen = [];  " }),
    comment({ id: "3", path: "src/a.ts", line: 3, text: "first line\nsecond line" }),
  ]);
  assert.equal(
    text,
    [
      "Review comments on the changes (3):",
      "",
      "- src/b.ts:40 (removed line) — why was this removed?",
      "  > return null;",
      "- src/a.ts:3 — first line",
      "  second line",
      "- src/a.ts:12 — use a Map here",
      "  > const seen = [];",
    ].join("\n"),
    "files in the order of their first comment, lines ascending, a continuation line indented under its bullet",
  );
  assert.deepEqual(M.sortComments([comment({ id: "o", line: 5, side: "old" }), comment({ id: "n", line: 5 })]).map((c) => c.id), ["n", "o"], "at one number the new side comes first");
});

test("commentsMessage clips a long code line and keeps one comment's text whole", () => {
  const long = "x".repeat(500);
  const text = M.commentsMessage([comment({ code: long, text: "t".repeat(900) })]);
  const quoted = text.split("\n").find((l) => l.startsWith("  > "));
  assert.equal(quoted.length, "  > ".length + 200);
  assert.ok(quoted.endsWith("…"));
  assert.ok(text.includes("t".repeat(900)), "the comment is the user's own words: never cut");
});

// ── pstack findings ───────────────────────────────────────────────────────────────────────────

const finding = (o) => ({ id: "f1", title: "Off by one in the pager", command: "node scripts/page.mjs 10", expected: "10 items", observed: "exit 1\n9 items", files: ["src/page.ts:41", "src/list.ts:7-12"], ...o });

test("parseCite and findingWhere read path:line, ranges and Windows paths", () => {
  assert.deepEqual(M.parseCite("src/a.ts:12"), { path: "src/a.ts", line: 12 });
  assert.deepEqual(M.parseCite("src/a.ts:12-18"), { path: "src/a.ts", line: 12 });
  assert.deepEqual(M.parseCite("src/a.ts:12:5"), { path: "src/a.ts", line: 12 });
  assert.deepEqual(M.parseCite("C:\\work\\a.ts:9"), { path: "C:\\work\\a.ts", line: 9 });
  assert.deepEqual(M.parseCite("README.md"), { path: "README.md", line: null });
  assert.equal(M.findingWhere(finding()), "src/page.ts:41");
  assert.equal(M.findingWhere(finding({ files: ["notes.md"] })), "notes.md");
  assert.equal(M.findingWhere(finding({ files: [] })), null);
  assert.equal(M.findingWhere({}), null);
});

test("findingsMessage: where each points, how to reproduce it and what was observed, trimmed", () => {
  const one = M.findingsMessage([finding()]);
  assert.match(one, /^pstack found an issue in the working diff, and it reproduced when re-run\. Please fix it:\n\n1\. Off by one in the pager — src\/page\.ts:41, src\/list\.ts:7-12\n/);
  assert.match(one, /Reproduce: `node scripts\/page\.mjs 10`/);
  assert.match(one, /Expected: 10 items/);
  assert.match(one, /Observed:\n {3}```text\n {3}exit 1\n {3}9 items\n {3}```$/);

  const two = M.findingsMessage([finding(), finding({ id: "f2", title: "Second", files: undefined, observed: "" })]);
  assert.match(two, /^pstack found 2 issues in the working diff, and each reproduced when re-run\. Please fix them:/);
  assert.match(two, /\n2\. Second\n/, "no files, no dash; no observed text, no Observed block");
  assert.doesNotMatch(two.split("\n2. Second")[1], /Observed/);

  const big = M.findingsMessage([finding({ observed: "y".repeat(5000), command: "c".repeat(1000), files: Array.from({ length: 9 }, (_, i) => `f${i}.ts:1`) })]);
  assert.ok(big.length < 2000, `trimmed (${big.length})`);
  assert.match(big, /\(\+4\)/, "more than five files say how many were left out");
  assert.doesNotMatch(M.findingsMessage([finding({ observed: "a ``` b" })]).split("Observed:")[1].split("\n").slice(2, -1).join("\n"), /```/, "evidence cannot close its own fence");
});

test("findingsMessage never calls an unproven finding reproduced: each is worded for what it is", () => {
  const proven = finding({ id: "p", title: "Proven one", verified: true });
  const loose = finding({ id: "u", title: "Loose one", verified: false, observed: "" });

  const none = M.findingsMessage([loose]);
  assert.match(none, /^pstack found an issue in the working diff, but it did not reproduce when re-run\. Check it before fixing:/, "the head agrees with the tag below");
  assert.doesNotMatch(none, /it reproduced when re-run/);
  assert.doesNotMatch(none, /and it reproduced when re-run\. Please fix it/);
  assert.match(none, /Check it before fixing:/);
  assert.match(none, /1\. Loose one[^\n]*\n {3}Not reproduced, check before fixing\.\n/);
  assert.doesNotMatch(none, /Reproduced when re-run\./);

  const all = M.findingsMessage([loose, finding({ id: "u2", verified: false })]);
  assert.match(all, /^pstack found 2 issues in the working diff, but none reproduced when re-run\. Check each before fixing:/);
  assert.equal(all.match(/Not reproduced, check before fixing\./g).length, 2);

  const mixed = M.findingsMessage([proven, loose]);
  assert.match(mixed, /^pstack found 2 issues in the working diff: 1 reproduced when re-run, 1 did not\. Each is marked below\./);
  assert.match(mixed, /1\. Proven one[^\n]*\n {3}Reproduced when re-run\.\n/);
  assert.match(mixed, /\n2\. Loose one[^\n]*\n {3}Not reproduced, check before fixing\.\n/);
  assert.doesNotMatch(mixed.split("\n2. Loose one")[0], /Not reproduced/, "the proven one is not marked unproven");

  const verified = M.findingsMessage([proven, finding({ id: "p2", verified: true })]);
  assert.match(verified, /^pstack found 2 issues in the working diff, and each reproduced when re-run\. Please fix them:/, "all proven: as before");
  assert.doesNotMatch(verified, /Reproduced when re-run\.\n/, "no per-finding tag when the head already says it");
  assert.match(M.findingsMessage([finding()]), /and it reproduced when re-run\./, "a finding that does not say is worded as before");
});

test("the panel's per-row Send and Send all both go through findingsMessage with the findings' own `verified`", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../client/review.tsx", import.meta.url), "utf8");
  assert.match(src, /deliver\(findingsMessage\(list\)\)/);
  assert.match(src, /void send\(findings\)/, "Send all sends them all");
  assert.match(src, /void send\(\[f\]\)/, "a row sends its own finding, object and all");
});

// ── The batch's size ──────────────────────────────────────────────────────────────────────────

test("withComment refuses the comment that would be one past the cap, and never returns a batch the saved tab state would drop", async () => {
  const { z } = await import("zod");
  // The panel's tab schema, as review.tsx builds it from MAX_COMMENTS: a batch over the cap does not parse, and useTabState then falls back to an empty batch.
  const tab = z.object({ comments: z.array(z.object({ id: z.string(), path: z.string(), side: z.enum(["new", "old"]), line: z.number(), text: z.string(), code: z.string() })).max(M.MAX_COMMENTS) });
  assert.equal(M.MAX_COMMENTS, 200);
  let list = [];
  for (let i = 0; i < M.MAX_COMMENTS; i++) {
    list = M.withComment(list, comment({ id: `c${i}`, line: i + 1 }));
    assert.ok(list, `comment ${i + 1} is taken`);
    assert.equal(tab.safeParse({ comments: list }).success, true, `${list.length} comments still save`);
  }
  assert.equal(list.length, 200);
  assert.equal(M.withComment(list, comment({ id: "one-too-many" })), null, "the 201st is refused, not saved");
  assert.equal(list.length, 200, "the batch is as it was: nothing is wiped");
  assert.equal(M.withComment(list.slice(1), comment({ id: "after-a-remove" })).length, 200, "room again after one is removed or sent");
  assert.deepEqual(M.withComment([], comment({ id: "a" })).map((x) => x.id), ["a"]);
});

test("the panel saves with the same cap, tells you at the limit, and keeps the open comment box when an add is refused", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = async (f) => (await readFile(new URL(`../client/${f}`, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  const panel = await read("review.tsx");
  assert.match(panel, /\.max\(MAX_COMMENTS\)/, "one number for the schema and the add");
  assert.match(panel, /const next = withComment\(latest\.current, /);
  assert.match(panel, /if \(!next\) return false;/);
  assert.match(panel, /n >= MAX_COMMENTS \?[\s\S]*A batch holds up to \{count\} comments\. Send these, then add more\./);
  const changes = await read("review-changes.tsx");
  assert.match(changes, /if \(!add\(comment\)\) return;\n\s+draft\.current = "";/, "a refused add leaves the box and its text");
  const { currentLang, setLang, t } = await import("../client/i18n.ts");
  setLang("es");
  assert.match(t("A batch holds up to {count} comments. Send these, then add more.", { count: 200 }), /^Un lote admite hasta 200 comentarios/);
  setLang("en");
  assert.equal(currentLang(), "en");
});

// ── The PR strip ──────────────────────────────────────────────────────────────────────────────

const pr =(o = {}) => ({ number: 7, url: "https://github.com/o/r/pull/7", title: "Add pager", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, ...o });
const strip = (o = {}) => ({ available: true, reason: null, pr: pr(), checks: { passing: 3, failing: 0, pending: 0 }, threads: 0, care: null, ...o });

test("prPhase and prFacts: a draft or finished state, then the review's verdict and a conflict, only while it is open", () => {
  assert.equal(M.prPhase("OPEN"), "open");
  assert.equal(M.prPhase("merged"), "merged");
  assert.equal(M.prPhase("CLOSED"), "closed");
  assert.deepEqual(M.prFacts(pr()), [], "a plain open PR needs no word");
  assert.deepEqual(M.prFacts(pr({ draft: true })), ["draft"]);
  assert.deepEqual(M.prFacts(pr({ review: "APPROVED" })), ["approved"]);
  assert.deepEqual(M.prFacts(pr({ review: "CHANGES_REQUESTED", mergeable: "CONFLICTING" })), ["changes", "conflicts"]);
  assert.deepEqual(M.prFacts(pr({ review: "REVIEW_REQUIRED" })), ["required"]);
  assert.deepEqual(M.prFacts(pr({ state: "MERGED", review: "APPROVED", mergeable: "CONFLICTING" })), ["merged"]);
});

test("stripActions: Fix when something fails or a comment is open, Merge on a ready PR, the switches while an agent is there", () => {
  assert.deepEqual(M.stripActions(strip(), true), { fix: false, merge: true, toggles: true });
  assert.deepEqual(M.stripActions(strip({ checks: { passing: 1, failing: 2, pending: 0 } }), true), { fix: true, merge: true, toggles: true });
  assert.deepEqual(M.stripActions(strip({ threads: 1 }), true), { fix: true, merge: true, toggles: true });
  assert.deepEqual(M.stripActions(strip({ threads: 1 }), false), { fix: false, merge: true, toggles: false }, "Fix needs an agent to ask");
  assert.deepEqual(M.stripActions(strip({ care: { settings: { autoMerge: true }, merged: false, held: null } }), false).toggles, true, "a running watch can still be turned off");
  assert.deepEqual(M.stripActions(strip({ pr: pr({ draft: true }) }), true), { fix: false, merge: false, toggles: true }, "a draft cannot merge");
  assert.deepEqual(M.stripActions(strip({ pr: pr({ state: "MERGED" }) }), true), { fix: false, merge: false, toggles: false });
  assert.deepEqual(M.stripActions(strip({ pr: null }), true), { fix: false, merge: false, toggles: false });
  assert.deepEqual(M.stripActions(strip({ available: false, reason: "gh is missing" }), true), { fix: false, merge: false, toggles: false });
});

test("the care calls the toggles build pass faro.pr.care's own schema", () => {
  const input = RC.careAction.input;
  const base = { cwd: "/repo", agentId: "a1" };
  assert.deepEqual(M.autoFixCall(true), { action: "on", modes: { ci: "react", review: "react" } });
  assert.deepEqual(M.autoFixCall(false), { action: "off" });
  assert.deepEqual(M.mergeWhenReadyCall({ settings: { autoMerge: false }, merged: false, held: null }, true), { action: "set", autoMerge: true });
  assert.deepEqual(M.mergeWhenReadyCall({ settings: { autoMerge: true }, merged: false, held: null }, false), { action: "set", autoMerge: false });
  assert.deepEqual(M.mergeWhenReadyCall(null, true), { action: "on", autoMerge: true, modes: { ci: "react", review: "react" } }, "with no watch, the switch starts it");
  for (const call of [M.autoFixCall(true), M.autoFixCall(false), M.mergeWhenReadyCall(null, true), M.mergeWhenReadyCall({ settings: { autoMerge: false }, merged: false, held: null }, true)]) {
    assert.ok(input.safeParse({ ...base, ...call }).success, JSON.stringify(call));
  }
  assert.ok(RC.fixPr.input.safeParse({ cwd: "/repo", agentId: "a1", items: [] }).success, "Fix with no items means everything open");
  assert.ok(RC.mergePrHeld.input.safeParse({ cwd: "/repo", agentId: "a1", anyway: true }).success);
});

// ── Which changes to list ─────────────────────────────────────────────────────────────────────

const file = (path, additions = 1, deletions = 0, status = "M") => ({ path, status, additions, deletions });

test("pickSource: uncommitted changes first, the last turn when nothing is uncommitted, a choice only when the two differ", () => {
  const a = [file("a.ts")];
  const b = [file("a.ts"), file("b.ts")];
  assert.deepEqual(M.pickSource(a, [], null), { source: "work", toggle: false });
  assert.deepEqual(M.pickSource([], b, null), { source: "turn", toggle: false }, "the agent committed: its turn still lists what it did");
  assert.deepEqual(M.pickSource([], [], null), { source: "work", toggle: false });
  assert.deepEqual(M.pickSource(a, a.map((f) => ({ ...f })), "turn"), { source: "work", toggle: false }, "the same files twice need no choice");
  assert.deepEqual(M.pickSource(a, b, null), { source: "work", toggle: true });
  assert.deepEqual(M.pickSource(a, b, "turn"), { source: "turn", toggle: true });
  assert.deepEqual(M.pickSource(a, [file("a.ts", 2)], "turn"), { source: "turn", toggle: true }, "same path, different size: a different change");
  assert.equal(M.statusLetter("M"), "M");
  assert.equal(M.statusLetter("r097"), "R");
  assert.equal(M.statusLetter(""), "M");
});

// ── The diff view, rendered ───────────────────────────────────────────────────────────────────

const colors = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? (/^foreground/.test(k) ? "#e5e5e5" : "#1a1a1a") : undefined) });
const noop = () => undefined;
const block = (o = {}) => ({
  c: colors,
  path: "src/a.ts",
  dkey: "work|src/a.ts",
  state: { status: "ready", rows: M.parseDiff(TRACKED), cut: false, stamp: "s" },
  limit: 400,
  comments: [],
  editingKey: null,
  draft: { current: "" },
  onPick: noop,
  onAdd: noop,
  onCancel: noop,
  onRemove: noop,
  onRetry: noop,
  onMore: noop,
  ...o,
});

test("DiffBlock draws every row of a diff, a comment under its line and the box under the line being commented", () => {
  const plain = render(h(DiffBlock, block()));
  assert.deepEqual(plain.problems, []);
  for (const word of ["old line", "new line", "keep two", "@@ -20,2 +21,2 @@"]) assert.ok(plain.text.includes(word), word);
  assert.equal(plain.buttons, 8, "every code row is a button; the two hunk headers are not");

  const marked = render(h(DiffBlock, block({ comments: [comment({ id: "c1", line: 4, text: "rename this" })], editingKey: "new:5" })));
  assert.deepEqual(marked.problems, []);
  assert.ok(marked.text.includes("rename this"), "the comment sits under line 4");
  assert.ok(marked.buttons > plain.buttons, "its remove button, and the box's Cancel and Add");
});

test("DiffBlock: loading, an error with a retry, nothing to show, a long diff paged, and a diff the daemon cut", () => {
  const loading = render(h(DiffBlock, block({ state: null })));
  assert.deepEqual(loading.problems, []);
  assert.match(loading.text, /Loading the diff/);

  const failed = render(h(DiffBlock, block({ state: { status: "error", error: "That file has no changes.", stamp: "s" } })));
  assert.deepEqual(failed.problems, []);
  assert.match(failed.text, /That file has no changes\./);
  assert.equal(failed.buttons, 1, "Try again");

  assert.match(render(h(DiffBlock, block({ state: { status: "ready", rows: [], cut: false, stamp: "s" } }))).text, /No textual changes/);

  const long = M.parseDiff(["@@ -1,3 +1,3 @@", ...Array.from({ length: 1000 }, (_, i) => ` line ${i}`)].join("\n"));
  const paged = render(h(DiffBlock, block({ state: { status: "ready", rows: long, cut: false, stamp: "s" }, limit: 400 })));
  assert.deepEqual(paged.problems, []);
  assert.match(paged.text, /Show 400 more lines/);
  assert.match(paged.text, /400 \/ 1001/);
  assert.ok(!paged.text.includes("line 900"), "rows past the page are not drawn");

  const cut = render(h(DiffBlock, block({ state: { status: "ready", rows: M.parseDiff(TRACKED), cut: true, stamp: "s" } })));
  assert.match(cut.text, /The diff is cut here/);
});

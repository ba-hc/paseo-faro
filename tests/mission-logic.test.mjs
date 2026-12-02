import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const M = await load("/shared/mission.ts");

// ── 4.1: a card's PR is yellow while it waits, green when nothing is left, purple when merged ──
{
  const pr = (o = {}) => ({ number: 15, state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, checks: { passing: 3, failing: 0, pending: 0 }, ...o });
  assert.equal(M.prChip(pr({ state: "MERGED" }), true).tone, "merged");
  assert.equal(M.prChip(pr({ state: "MERGED" }), true).auto, false, "a merged PR no longer waits to merge");
  assert.equal(M.prChip(pr({ state: "CLOSED" }), false), null, "a closed PR has no chip");
  assert.equal(M.prChip(pr(), false).tone, "ready");
  assert.deepEqual(M.prChip(pr(), false).why, { text: "Checks green" });
  assert.deepEqual(M.prChip(pr({ review: "APPROVED" }), false).why, { text: "Checks green and approved" });
  const waiting = M.prChip(pr({ checks: { passing: 2, failing: 0, pending: 1 } }), true);
  assert.equal(waiting.tone, "waiting");
  assert.equal(waiting.auto, true, "merges when green");
  assert.deepEqual(waiting.why.vars, { done: 2, total: 3, run: 1 });
  assert.equal(M.prChip(pr({ draft: true }), false).tone, "waiting");
  assert.equal(M.prChip(pr({ mergeable: "CONFLICTING" }), false).tone, "waiting");
  assert.deepEqual(M.prChip(pr({ checks: { passing: 2, failing: 1, pending: 0 } }), false).why, { text: "1 check failing" });
  assert.deepEqual(M.prChip(pr({ checks: { passing: 0, failing: 2, pending: 0 } }), false).why, { text: "{k} checks failing", vars: { k: 2 } });
  assert.equal(M.prChip(pr({ review: "CHANGES_REQUESTED" }), false).tone, "waiting");
  assert.equal(M.prChip(pr({ review: "REVIEW_REQUIRED" }), false).tone, "waiting");
  assert.equal(M.prChip(pr({ checks: { passing: 0, failing: 0, pending: 0 } }), false).tone, "ready", "no CI and no review required: nothing to wait for");
  assert.equal(M.prChip(pr({ checks: { passing: 0, failing: 0, pending: 0 }, review: "REVIEW_REQUIRED" }), false).tone, "waiting");
  assert.equal(M.hasOwnBranch("faro/hero"), true);
  assert.equal(M.hasOwnBranch("main"), false);
  assert.equal(M.hasOwnBranch(null), false);
}

// ── 4.10: blocked first ──
{
  const kinds = ["question", "plan", "permission", "failure", "drift", "limit", "destructive"].map((type, i) => ({ type, i }));
  assert.deepEqual(M.sortNeeds(kinds).map((x) => x.type), ["failure", "limit", "drift", "destructive", "permission", "plan", "question"]);
  const same = [{ type: "question", i: 0 }, { type: "question", i: 1 }, { type: "failure", i: 2 }, { type: "question", i: 3 }];
  assert.deepEqual(M.sortNeeds(same).map((x) => x.i), [2, 0, 1, 3], "ties keep the order they came in");
  assert.deepEqual(M.sortNeeds([]), []);

  const ids = ["a", "b", "c", "d"];
  const blocked = new Set(["c"]);
  assert.deepEqual(M.laneOrder(ids, blocked, { first: true, hold: false, prev: null }), ["c", "a", "b", "d"]);
  assert.deepEqual(M.laneOrder(ids, blocked, { first: false, hold: false, prev: null }), ids, "off keeps the lane as it is");
  assert.deepEqual(M.laneOrder(ids, new Set(), { first: true, hold: false, prev: null }), ids);
  // A pointer on the lane: the order it had stays, new threads go last, gone ones drop out.
  assert.deepEqual(M.laneOrder(["a", "b", "c", "e"], blocked, { first: true, hold: true, prev: ["a", "b", "c", "d"] }), ["a", "b", "c", "e"]);
  assert.deepEqual(M.laneOrder(ids, blocked, { first: true, hold: true, prev: null }), ["c", "a", "b", "d"], "nothing to hold yet: the live order");
}

// ── 4.5: the brief ──
{
  assert.equal(M.briefKind("failure"), "block");
  assert.equal(M.briefKind("limit"), "block");
  assert.equal(M.briefKind("drift"), "block");
  assert.equal(M.briefKind("permission"), "approval");
  assert.equal(M.briefKind("destructive"), "approval");
  assert.equal(M.briefKind("plan"), "approval");
  assert.equal(M.briefKind("question"), "decision");
  const counts = M.briefCounts(["block", "block", "block", "approval", "approval", "decision"]);
  assert.deepEqual(counts, { block: 3, approval: 2, decision: 1 });
  assert.deepEqual(M.briefSummary(counts), [
    { text: "{n} blocks", vars: { n: 3 } },
    { text: "{n} approvals", vars: { n: 2 } },
    { text: "{n} decision", vars: { n: 1 } },
  ]);
  assert.deepEqual(M.briefSummary({ block: 0, approval: 0, decision: 0 }), []);

  const say = (p) => p.filter((x) => x.t === "say").map((x) => x.label.text);
  assert.deepEqual(M.briefWhat({ type: "permission", command: "npm run migrate -- --env staging" }), [
    { t: "say", label: { text: "wants to run" } },
    { t: "code", text: "npm run migrate -- --env staging" },
  ]);
  assert.deepEqual(say(M.briefWhat({ type: "permission", file: "src/db.ts" })), ["wants to change"]);
  assert.deepEqual(say(M.briefWhat({ type: "permission" })), ["asks for permission."]);
  assert.deepEqual(say(M.briefWhat({ type: "destructive", command: "rm -rf build" })), ["wants to run", "That can't be undone."]);
  assert.deepEqual(M.briefWhat({ type: "failure", failed: "ECONNREFUSED 127.0.0.1:4173\nstack…" }), [{ t: "say", label: { text: "failed:" } }, { t: "plain", text: "ECONNREFUSED 127.0.0.1:4173" }]);
  assert.deepEqual(say(M.briefWhat({ type: "failure" })), ["failed."]);
  assert.deepEqual(M.briefWhat({ type: "drift", drift: "Edited the legal pages" }), [{ t: "plain", text: "Edited the legal pages" }]);
  assert.deepEqual(M.briefWhat({ type: "question", question: "Phosphor Light or Lucide?" }), [{ t: "plain", text: "Phosphor Light or Lucide?" }]);
  assert.deepEqual(say(M.briefWhat({ type: "question" })), ["has a question."]);
  assert.ok(M.briefWhat({ type: "question", question: "x".repeat(400) })[0].text.length <= 160, "a long ask is cut");

  assert.equal(M.briefButton("plan", false), "Review plan");
  assert.equal(M.briefButton("question", false), "Choose");
  assert.equal(M.briefButton("question", true), "Your call");
  assert.equal(M.briefButton("failure", false), "Look");
  assert.equal(M.briefButton("permission", false), "Review");
}

// ── Bulk "Unblock" never settles a taste call ──
{
  assert.equal(M.unblockText([]), M.UNBLOCK_BASE);
  assert.equal(M.unblockText(["", "  "]), M.UNBLOCK_BASE);
  const withTaste = M.unblockText(["Which icon set?", "Name the product"]);
  assert.ok(withTaste.startsWith(M.UNBLOCK_BASE));
  assert.match(withTaste, /Never settle a taste call/);
  assert.match(withTaste, /"Which icon set\?", "Name the product"/);
}

// ── 4.8: orders ──
{
  const now = new Date(2026, 11, 1, 10, 0); // Tuesday 1 December 2026, 10:00
  assert.equal(M.parseOrder("   ", now), null);
  assert.deepEqual(M.parseOrder("merge #15", now), { kind: "merge", n: 15 });
  assert.deepEqual(M.parseOrder("Merge PR 15 please", now), { kind: "merge", n: 15 });
  assert.deepEqual(M.parseOrder("fusiona #212", now), { kind: "merge", n: 212 });
  assert.deepEqual(M.parseOrder("fusiona la 7", now), { kind: "merge", n: 7 });
  assert.deepEqual(M.parseOrder("approve", now), { kind: "approve" });
  assert.deepEqual(M.parseOrder("aprueba", now), { kind: "approve" });

  const monday = M.parseOrder("wait till Monday", now);
  assert.equal(monday.kind, "wait");
  const at = new Date(monday.wake.at);
  assert.equal(at.getDay(), 1);
  assert.equal(at.getHours(), 9);
  assert.ok(at.getTime() > now.getTime() && at.getTime() - now.getTime() <= 7 * 86_400_000, "the next Monday, inside a week");
  assert.deepEqual(M.parseOrder("espera al lunes", now).wake, monday.wake);
  // Today is Tuesday: "till Tuesday" is next week's, never this morning's.
  const tue = M.parseOrder("wait till tuesday", now);
  assert.equal(new Date(tue.wake.at).getDate(), 8);
  assert.equal(M.parseOrder("hold it tomorrow", now).wake.kind, "time");
  assert.equal(M.parseOrder("wait 2 hours", now).kind, "wait");
  // A "wait" with no time is not an order; it goes to the Captain.
  assert.deepEqual(M.parseOrder("wait, what happened here?", now), { kind: "note", text: "wait, what happened here?" });
  // A longer sentence that starts like an order is for the Captain: an order acts on your board.
  for (const text of ["wait for CI to finish and then tell me what failed", "wait until the checks pass", "hold on, let me think", "approve the plan and then run the tests please", "approve all of them", "merge #15, then rebase the other branches and tell me what changed", "merge the two branches"]) {
    assert.equal(M.parseOrder(text, now).kind, "note", text);
  }
  assert.equal(M.parseOrder("approve it", now).kind, "approve");
  assert.equal(M.parseOrder("Approve.", now).kind, "approve");
  assert.equal(M.parseOrder("hold it for 2 hours", now).kind, "wait");
  assert.equal(M.parseOrder("merge #15 now", now).kind, "merge");
  assert.deepEqual(M.parseOrder("Use pnpm, never npm", now), { kind: "note", text: "Use pnpm, never npm" });
  assert.equal(M.parseOrder("x".repeat(9000), now).text.length, 4000);

  const ctx = {
    prs: [
      { n: 13, tone: "waiting", auto: false, title: "Hero polish" },
      { n: 15, tone: "ready", auto: false, title: "Sidebar" },
      { n: 212, tone: "merged", auto: false, title: "zod" },
    ],
    approve: { title: "Patient form" },
    focus: { title: "Staging migration" },
  };
  const all = M.suggestions("", ctx, "en");
  assert.deepEqual(all.map((s) => s.command), ["merge #15", "merge #13", "approve", "wait till Monday"], "ready first, merged ones left out");
  assert.deepEqual(all[0].hint, { text: "Ready to merge" });
  assert.deepEqual(all[1].hint, { text: "Merges when it turns green" });
  assert.equal(all[0].about, "Sidebar");
  assert.deepEqual(M.suggestions("me", ctx, "en").map((s) => s.id), ["merge-15", "merge-13"]);
  assert.deepEqual(M.suggestions("merge #1", ctx, "en").map((s) => s.id), ["merge-15", "merge-13"]);
  assert.deepEqual(M.suggestions("merge #13", ctx, "en").map((s) => s.id), ["merge-13"]);
  assert.deepEqual(M.suggestions("zzz", ctx, "en"), []);
  assert.deepEqual(M.suggestions("", ctx, "es").map((s) => s.command), ["fusiona #15", "fusiona #13", "aprueba", "espera al lunes"]);
  assert.deepEqual(M.suggestions("fus", ctx, "en").map((s) => s.id), ["merge-15", "merge-13"], "either language narrows the list");
  assert.deepEqual(M.suggestions("", { prs: [], approve: null, focus: null }, "en"), []);
  assert.equal(M.suggestions("", { ...ctx, prs: Array.from({ length: 9 }, (_, i) => ({ n: i + 1, tone: "waiting", auto: false, title: "t" })) }, "en").length, M.SUGGESTIONS_MAX);
  assert.deepEqual(M.suggestions("", { prs: [{ n: 4, tone: "waiting", auto: true, title: "t" }], approve: null, focus: null }, "en")[0].hint, { text: "Merges when green" });
}

// ── 4.7: CREW.md ──
{
  assert.deepEqual(M.parseCrew(""), []);
  const file = ["# CREW.md", "", "Some words about it.", "", "- Never push to main.", "* Spanish copy uses tú.", "1. Retry a failed step once.", "2) Don't touch legal/.", "<!-- - hidden", "- still hidden -->", "- Last one"].join("\n");
  assert.deepEqual(M.parseCrew(file), ["Never push to main.", "Spanish copy uses tú.", "Retry a failed step once.", "Don't touch legal/.", "Last one"]);
  assert.deepEqual(M.parseCrew("- a\r\n- b\r\n"), ["a", "b"], "Windows line ends");
  assert.deepEqual(M.cleanRules(["  one   two ", "", "   ", 7, "x".repeat(400)]).map((r) => r.length), [7, 300]);
  assert.equal(M.cleanRules(Array.from({ length: 80 }, (_, i) => `rule ${i}`)).length, M.CREW_MAX_RULES);
  assert.deepEqual(M.cleanRules(["line one\nline two"]), ["line one line two"], "a rule is one line");
  const rules = ["Never push to main.", "Use pnpm."];
  assert.deepEqual(M.parseCrew(M.formatCrew(rules)), rules, "what Faro writes, it reads back");
  assert.match(M.formatCrew(rules), /^# CREW\.md/);
  assert.ok(M.formatCrew([]).endsWith("\n\n"), "an empty file still has its header");
  assert.equal(M.crewNote([]), "");
  assert.equal(M.crewNote(rules), "## Crew rules (.faro/CREW.md)\n- Never push to main.\n- Use pnpm.");
  assert.equal(M.crewNote(rules), M.crewNote([...rules]), "the same rules, the same words");
}

// ── 4.6 and 4.13: the event log ──
{
  const at = (m) => new Date(Date.UTC(2026, 11, 1, 13, m)).toISOString();
  const e = (m, from, to, text, kind = "say", extra = {}) => ({ v: 1, at: at(m), kind, from, to, text, ...extra });
  assert.equal(M.cleanEvent(null), null);
  assert.equal(M.cleanEvent({ at: "nope", kind: "say", from: "a", to: "b" }), null);
  assert.equal(M.cleanEvent({ at: at(1), kind: "shout", from: "a", to: "b" }), null);
  assert.equal(M.cleanEvent({ at: at(1), kind: "say", from: "", to: "b" }), null);
  const clean = M.cleanEvent({ at: at(1), kind: "say", from: "you", to: "cap", text: "  Ship   it\nnow  ", fn: "", extra: 1 });
  assert.deepEqual(clean, { v: 1, at: at(1), kind: "say", from: "you", to: "cap", text: "Ship it now" });
  assert.equal(M.cleanEvent({ at: at(1), kind: "say", from: "a", to: "b", text: "x".repeat(500) }).text.length, M.TALK_TEXT_MAX);

  const lines = [e(1, "you", "cap", "Ship 1.12"), e(2, "cap", "t3", "Quieter sidebar", "start", { tn: "Sidebar" })].map(M.eventToLine);
  const text = ["{ not json", "", ...lines, "[1,2]", JSON.stringify({ at: "x" })].join("\n");
  assert.deepEqual(M.parseEvents(text).map((x) => x.to), ["cap", "t3"], "a damaged line is skipped");
  assert.deepEqual(M.parseEvents(""), []);

  const now = new Date(Date.UTC(2026, 11, 1, 20, 0));
  assert.equal(M.isToday(at(1), new Date(at(30))), true);
  assert.equal(M.isToday(new Date(Date.UTC(2026, 10, 30, 12)).toISOString(), new Date(2026, 11, 1, 12)), false);
  const mixed = [e(1, "faro", "t1", "Allowed npm test", "decision", { rule: "Always npm test" }), e(2, "you", "cap", "hi"), e(3, "faro", "t2", "Allowed ls", "decision")];
  assert.deepEqual(M.decisionsOf(mixed).map((x) => x.to), ["t2", "t1"], "newest first, decisions only");
  assert.ok(now);

  // The graph: columns by who reached whom, one edge per direction with its message numbers.
  const log = [
    e(1, "you", "cap", "Ship 1.12", "say", { tn: "Captain" }),
    e(2, "cap", "t3", "Sidebar", "start", { tn: "Sidebar" }),
    e(3, "cap", "t4", "Render", "start", { tn: "Render" }),
    e(4, "t3", "cap", "Done", "report"),
    e(5, "faro", "t3", "Allowed npm test", "decision"),
    e(6, "t3", "h1", "Strings", "start", { tn: "Spanish strings" }),
  ];
  const g = M.graphOf(log);
  assert.deepEqual(g.nodes.map((n) => [n.id, n.col]), [["you", 0], ["cap", 1], ["t3", 2], ["t4", 2], ["faro", 1], ["h1", 3]]);
  assert.equal(g.cols, 4);
  assert.deepEqual(g.edges.find((x) => x.a === "cap" && x.b === "t3").ks, [2]);
  assert.deepEqual(g.edges.find((x) => x.a === "t3" && x.b === "cap").ks, [4]);
  assert.equal(g.edges.length, 6);
  const yous = g.nodes.find((n) => n.id === "you");
  assert.equal(yous.x, 0.08);
  assert.equal(g.nodes.find((n) => n.id === "h1").x, 0.92);
  const col2 = g.nodes.filter((n) => n.col === 2);
  assert.deepEqual(col2.map((n) => n.y), [0.1, 0.9], "two in a column spread top to bottom");
  assert.equal(yous.y, 0.5, "one in a column sits in the middle");
  assert.equal(g.nodes.find((n) => n.id === "t4").name, "Render", "the name the log kept");
  assert.equal(g.nodes.find((n) => n.id === "you").name, "You");
  assert.equal(g.nodes.find((n) => n.id === "faro").name, "Faro");
  assert.equal(g.nodes.find((n) => n.id === "t3").name, "Sidebar");
  assert.equal(M.graphOf(log, (id) => (id === "zz" ? "Zed" : null)).nodes.length, 6);
  assert.deepEqual(M.graphOf(log), M.graphOf(log), "the same log draws the same graph");
  assert.deepEqual(M.graphOf([]), { nodes: [], edges: [], cols: 1 });
  assert.equal(M.graphOf([e(1, "a", "b", "x")]).nodes.length, 2);
  assert.equal(M.nodeName("abcdefghij", []), "abcdefg", "no name known: a short id");
  assert.equal(M.nodeName("zz", [], (id) => `T-${id}`), "T-zz");

  // Replay: who is lit at a step, and which two the current message joins.
  const at0 = M.liveAt(log, 0);
  assert.equal(at0.live.size, 0);
  assert.equal(at0.current, null);
  const at2 = M.liveAt(log, 2);
  assert.deepEqual([...at2.live].sort(), ["cap", "t3", "you"]);
  assert.deepEqual(at2.current, ["cap", "t3"]);
  assert.equal(M.liveAt(log, 99).current, null, "past the end: nothing current");
  assert.equal(M.clampStep(0, 6), 1);
  assert.equal(M.clampStep(9, 6), 6);
  assert.equal(M.clampStep(3.4, 6), 3);
  assert.equal(M.clampStep(3, 0), 0, "an empty log has no step");

  // Hovering a node keeps it and its neighbours lit.
  assert.deepEqual([...M.neighbours(g.edges, "t3")].sort(), ["cap", "faro", "h1", "t3"]);
  assert.deepEqual([...M.neighbours(g.edges, "nobody")], ["nobody"]);

  // Mermaid: the same log, the same diagram; nothing in a message can end a line.
  const names = (id) => M.nodeName(id, log);
  const mm = M.mermaidOf([e(1, "you", "cap", "Fix #12; then rest\nplease", "say", { tn: "Captain" })], (id) => (id === "cap" ? "Captain: lead" : "You"));
  assert.equal(mm.split("\n")[0], "sequenceDiagram");
  assert.match(mm, /participant p0 as You/);
  assert.match(mm, /participant p1 as Captain lead/);
  assert.match(mm, /p0->>p1: \d\d:\d\d Fix no\.12 then rest please$/m);
  assert.equal(M.mermaidOf(log, names), M.mermaidOf(log, names));
  assert.equal(M.mermaidOf(log, names).split("\n").length, 1 + 6 + 6, "a header, a participant each, a line per message");
  assert.equal(M.mermaidOf([], names), "sequenceDiagram");
}

// ── 4.11: linked cards ──
{
  assert.equal(M.linkDue({ outcome: "completed", asks: false, waiting: false }), "start");
  assert.equal(M.linkDue({ outcome: "completed", asks: true, waiting: false }), "wait", "it asked you something: it hasn't finished");
  assert.equal(M.linkDue({ outcome: "completed", asks: false, waiting: true }), "wait");
  assert.equal(M.linkDue({ outcome: "failed", asks: false, waiting: false }), "blocked", "a failure blocks instead of starting");
  assert.equal(M.linkDue({ outcome: "canceled", asks: false, waiting: false }), "wait");
  assert.equal(M.titleFrom("Write the 1.10 release notes\nfrom the changelog"), "Write the 1.10 release notes");
  assert.equal(M.titleFrom("\n\n  Second line  "), "Second line");
  assert.equal(M.titleFrom(""), "Linked task");
  assert.equal(M.titleFrom("x".repeat(100)).length, 60);
}

// ── 4.12: two threads, the same files ──
{
  const t0 = Date.UTC(2026, 11, 1, 14, 0);
  const iso = (ms) => new Date(ms).toISOString();
  let pairs = M.notePair([], { a: "t4", b: "t6", files: ["src/Hero.tsx"] }, iso(t0));
  assert.deepEqual(pairs, [{ a: "t4", b: "t6", files: ["src/Hero.tsx"], at: iso(t0), co: false }]);
  pairs = M.notePair(pairs, { a: "t6", b: "t4", files: ["src/Hero.tsx", "public/hero.mp4"] }, iso(t0 + 60_000));
  assert.equal(pairs.length, 1, "the same two threads share one entry, whoever was first");
  assert.deepEqual(pairs[0].files, ["src/Hero.tsx", "public/hero.mp4"]);
  assert.equal(pairs[0].at, iso(t0 + 60_000));
  pairs = [{ ...pairs[0], co: true }];
  assert.equal(M.notePair(pairs, { a: "t4", b: "t6", files: ["x.ts"] }, iso(t0 + 90_000))[0].co, true, "coordinated stays coordinated");
  pairs = M.notePair(pairs, { a: "t5", b: "t1", files: ["db.ts"] }, iso(t0));
  const alive = (id) => id !== "t1";
  assert.deepEqual(M.livePairs(pairs, alive, t0 + 120_000).map((p) => M.pairKey(p.a, p.b)), ["t4|t6"], "an archived thread drops its pair");
  assert.equal(M.livePairs(pairs, () => true, t0 + 31 * 60_000).length, 1, "the half hour counts from the last overlap");
  assert.equal(M.livePairs(pairs, () => true, t0 + 200 * 60_000).length, 0);
  assert.equal(M.pairKey("b", "a"), M.pairKey("a", "b"));
  const many = Array.from({ length: 20 }, (_, i) => `f${i}`);
  assert.equal(M.notePair([], { a: "x", b: "y", files: many }, iso(t0))[0].files.length, 12, "a list that fits a popover");
}

// ── 4.3: the last steps of a working thread ──
{
  const call = (detail, status = "completed", name) => ({ type: "tool_call", status, name, detail });
  const entries = [
    { item: { type: "user_message", text: "Old question" }, timestamp: "2026-12-01T13:00:00Z" },
    { item: call({ type: "read", filePath: "C:\\proj\\client\\old.tsx" }), timestamp: "2026-12-01T13:00:05Z" },
    { item: { type: "user_message", text: "Make the sidebar quieter, then the model menu please" }, timestamp: "2026-12-01T14:00:00Z" },
    { item: call({ type: "read", filePath: "/proj/client/popover.tsx" }), timestamp: "2026-12-01T14:00:03Z" },
    { item: { type: "plugin", kind: "faro-card" }, timestamp: "2026-12-01T14:00:04Z" },
    { item: { type: "reasoning", text: "hmm" }, timestamp: "2026-12-01T14:00:05Z" },
    { item: call({ type: "edit", filePath: "/proj/client/picker.tsx" }), timestamp: "2026-12-01T14:00:09Z" },
    { item: call({ type: "shell", command: "npm run typecheck" }, "failed"), timestamp: "2026-12-01T14:00:20Z" },
    { item: call({ type: "search", query: '"BillingBadge" in client/' }), timestamp: "2026-12-01T14:00:25Z" },
    { item: call({ type: "shell", command: "npm test" }, "running"), timestamp: "2026-12-01T14:00:30Z" },
  ];
  const t = M.transcriptOf(entries, 8);
  assert.equal(t.ask, "Make the sidebar quieter, then the model menu please");
  assert.deepEqual(t.lines.map((l) => [l.kind, l.text, l.state]), [
    ["read", "client/popover.tsx", "done"],
    ["edit", "client/picker.tsx", "done"],
    ["run", "npm run typecheck", "failed"],
    ["search", '"BillingBadge" in client/', "done"],
    ["run", "npm test", "running"],
  ], "this turn only, Faro's own cards left out, paths cut to their last two parts");
  assert.equal(t.lines[0].at, "2026-12-01T14:00:03Z");
  assert.equal(M.transcriptOf(entries, 2).lines.length, 2);
  assert.deepEqual(M.transcriptOf(entries, 2).lines.map((l) => l.text), ["\"BillingBadge\" in client/", "npm test"], "the newest ones");
  assert.deepEqual(M.transcriptOf([], 8), { ask: null, lines: [] });
  assert.equal(M.transcriptOf([{ item: null }, { item: "x" }], 8).lines.length, 0, "odd items are skipped");
  assert.equal(M.transcriptOf([{ item: call({ type: "shell", command: "echo " + "y".repeat(300) }) }], 8).lines[0].text.length, 90);
}

// ── A typed line that is a standing rule gets offered to CREW.md ──
{
  for (const yes of ["Never push to main", "always use pnpm", "Don't touch legal/", "From now on, write the changelog first", "Siempre usa pnpm", "nunca toques legal/", "no hagas push a main"]) assert.equal(M.looksLikeRule(yes), true, yes);
  for (const no of ["Review what the agents in Review delivered", "Give me the status of every agent", "", "   ", "Fix the flaky test.\nAlways run it twice", "x ".repeat(100) + "never", "mevermind", "alwaysnot"]) assert.equal(M.looksLikeRule(no), false, no);
}

// ── Decisions as log lines ──
{
  const at = new Date(Date.UTC(2026, 11, 1, 13, 0)).toISOString();
  const rule = M.decisionEvent({ agentId: "t1", title: "Fix tests", what: "npm test", how: "rule", pattern: "npm test *", proj: "p1", cwd: "/w" }, at);
  assert.deepEqual({ kind: rule.kind, from: rule.from, to: rule.to, text: rule.text, rule: rule.rule, proj: rule.proj, tn: rule.tn }, { kind: "decision", from: "faro", to: "t1", text: "npm test", rule: "rule:npm test *", proj: "p1", tn: "Fix tests" });
  assert.deepEqual(M.decisionOf(rule), { how: "rule", pattern: "npm test *" });
  assert.deepEqual(M.decisionOf(M.decisionEvent({ agentId: "t1", what: "edit a.ts", how: "own" }, at)), { how: "own", pattern: null });
  assert.deepEqual(M.decisionOf({ ...rule, rule: "rule:a:b *" }), { how: "rule", pattern: "a:b *" }, "a pattern may hold a colon");
  assert.deepEqual(M.decisionOf({ ...rule, rule: undefined }), { how: "rule", pattern: null }, "an older line without one reads as a rule");
  assert.equal(M.decisionOf({ ...rule, kind: "say" }), null);
  assert.equal(M.decisionEvent({ agentId: "t1", what: "", how: "own" }, at).text, "", "an empty one is not an event worth logging");
}

// ── Settings default to today's behaviour ──
{
  const v = M.faroMission.schema.parse({});
  assert.deepEqual(v, { peek: true, blockedFirst: true, line: "live", sameFiles: false, brief: true });
}

console.log("mission logic: ok");

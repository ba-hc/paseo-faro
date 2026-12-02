import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const S = await load("/client/mission-state.ts");

// ── 4.4: which keys are Mission's ──
{
  const key = (k, over = {}) => ({ key: k, mod: false, alt: false, typing: false, dialog: false, repeat: false, ...over });
  assert.equal(S.kbAct(key("ArrowDown")), "down");
  assert.equal(S.kbAct(key("j")), "down");
  assert.equal(S.kbAct(key("ArrowUp")), "up");
  assert.equal(S.kbAct(key("k")), "up");
  assert.equal(S.kbAct(key("ArrowLeft")), "left");
  assert.equal(S.kbAct(key("ArrowRight")), "right");
  assert.equal(S.kbAct(key("Home")), "home");
  assert.equal(S.kbAct(key("End")), "end");
  assert.equal(S.kbAct(key(" ")), "look");
  assert.equal(S.kbAct(key("Enter")), "open");
  assert.equal(S.kbAct(key("Escape")), "leave");
  assert.equal(S.kbAct(key("x")), null);
  assert.equal(S.kbAct(key("/")), null, "the search keeps its slash");
  assert.equal(S.kbAct(key("ArrowDown", { typing: true })), null, "a field keeps its keys");
  assert.equal(S.kbAct(key("j", { typing: true })), null);
  assert.equal(S.kbAct(key("ArrowDown", { dialog: true })), null, "a dialog on top keeps its keys");
  assert.equal(S.kbAct(key("ArrowDown", { mod: true })), null);
  assert.equal(S.kbAct(key("j", { alt: true })), null);
  assert.equal(S.kbAct(key("ArrowDown", { repeat: true })), "down", "a held arrow keeps moving");
  assert.equal(S.kbAct(key(" ", { repeat: true })), null, "a held Space looks once");
  assert.equal(S.kbAct(key("Enter", { repeat: true })), null, "a held Enter opens once");
  assert.equal(S.kbStarts("down"), true);
  assert.equal(S.kbStarts("end"), true);
  assert.equal(S.kbStarts("open"), false, "Enter on nothing opens nothing");
  assert.equal(S.kbStarts("leave"), false);
  assert.equal(S.kbStarts(null), false);
}

// ── 4.4: moving through the board ──
{
  const lanes = [["n1", "n2"], ["w1", "w2", "w3"], ["d1"]];
  assert.equal(S.kbMove(lanes, null, "down"), "n1", "nothing focused: down takes the first");
  assert.equal(S.kbMove(lanes, null, "up"), "d1", "and up the last");
  assert.equal(S.kbMove(lanes, null, "home"), "n1");
  assert.equal(S.kbMove(lanes, null, "end"), "d1");
  assert.equal(S.kbMove(lanes, "n2", "down"), "w1", "down walks on into the next lane");
  assert.equal(S.kbMove(lanes, "w1", "up"), "n2");
  assert.equal(S.kbMove(lanes, "d1", "down"), "d1", "it stops at the end");
  assert.equal(S.kbMove(lanes, "n1", "up"), "n1");
  assert.equal(S.kbMove(lanes, "w3", "home"), "n1");
  assert.equal(S.kbMove(lanes, "n1", "end"), "d1");
  assert.equal(S.kbMove(lanes, "w3", "right"), "d1", "across: the same row, or the last in the lane");
  assert.equal(S.kbMove(lanes, "n2", "right"), "w2");
  assert.equal(S.kbMove(lanes, "w2", "left"), "n2");
  assert.equal(S.kbMove(lanes, "d1", "left"), "w1");
  assert.equal(S.kbMove(lanes, "n1", "left"), "n1", "no lane to the left");
  assert.equal(S.kbMove(lanes, "d1", "right"), "d1");
  assert.equal(S.kbMove([["n1"], [], ["d1", "d2"]], "n1", "right"), "d1", "an empty lane is skipped");
  assert.equal(S.kbMove([["n1"], [], []], "n1", "right"), "n1");
  assert.equal(S.kbMove(lanes, null, "right"), "n1");
  assert.equal(S.kbMove(lanes, null, "left"), "d1");
  assert.equal(S.kbMove(lanes, "gone", "down"), "n1", "a card that left: start over");
  assert.equal(S.kbMove([], "n1", "down"), null);
  assert.equal(S.kbMove([[], []], null, "down"), null);
  assert.equal(S.kbMove([["a", "b"]], "a", "down"), "b", "a list is one lane");
  assert.equal(S.kbMove([["a", "b"]], "a", "right"), "a");
  assert.equal(S.kbMove(lanes, "n1", "look"), "n1", "other acts don't move");
}

// ── 4.3: what each row opens ──
{
  assert.equal(S.peekKindOf("needs"), "ask");
  assert.equal(S.peekKindOf("running"), "work");
  assert.equal(S.peekKindOf("rest"), "done");
}

// ── 4.2: the line on a working card ──
{
  const now = Date.UTC(2026, 11, 1, 14, 5, 0);
  const iso = (s) => new Date(now - s * 1000).toISOString();
  assert.deepEqual(S.liveLine(null, true, now), { kind: "none" }, "the feed doesn't know it: say nothing");
  assert.deepEqual(S.liveLine({ phase: "run", tool: "npm test", toolSince: iso(130), lastOutputAt: iso(5) }, false, now), { kind: "none" }, "not working");
  assert.deepEqual(S.liveLine({ phase: "run", tool: "npm test", toolSince: iso(130), lastOutputAt: iso(5) }, true, now), { kind: "tool", text: "npm test", secs: 130 });
  assert.deepEqual(S.liveLine({ phase: "run", tool: "npm test", toolSince: null, lastOutputAt: iso(40) }, true, now), { kind: "tool", text: "npm test", secs: 40 }, "no start time: since its last output");
  assert.deepEqual(S.liveLine({ phase: "think", tool: null, toolSince: null, lastOutputAt: iso(3) }, true, now), { kind: "think" });
  assert.deepEqual(S.liveLine({ phase: "compact", tool: null, toolSince: null, lastOutputAt: iso(3) }, true, now), { kind: "compact" });
  assert.deepEqual(S.liveLine({ phase: "idle", tool: null, toolSince: null, lastOutputAt: null }, true, now), { kind: "none" });
  assert.equal(S.liveLine({ phase: "run", tool: "x", toolSince: "garbage", lastOutputAt: null }, true, now).secs, 0);
}

// ── 4.6: decisions in words ──
{
  assert.equal(S.decisionWords("rule"), "Allowed {what}");
  assert.equal(S.decisionWords("own"), "Allowed {what}");
  assert.equal(S.decisionWords("default"), "Used the default for {what}");
  assert.equal(S.decisionWords("approve"), "Approved {what}");
  assert.equal(S.decisionWords("merge"), "Merged {what}");
  assert.deepEqual(S.decisionWhy("rule", "npm test *"), { text: "Always {rule}", vars: { rule: "npm test *" } });
  assert.deepEqual(S.decisionWhy("rule", null), { text: "An Always rule" });
  assert.deepEqual(S.decisionWhy("own", null), { text: "Files this thread made" });
  assert.deepEqual(S.decisionWhy("merge", null), { text: "Merge when ready" });
  const at = "2026-12-01T13:00:00.000Z";
  const base = { v: 1, at, from: "faro", to: "t1" };
  assert.deepEqual(S.eventCaption({ ...base, kind: "decision", text: "npm test", rule: "rule:npm test *" }), { say: { text: "Allowed {what}", vars: { what: "npm test" } }, plain: "" });
  assert.equal(S.eventCaption({ ...base, kind: "decision", text: "gh pr merge", rule: "merge" }).say.text, "Merged {what}");
  assert.equal(S.eventCaption({ ...base, kind: "decision", text: "x", rule: "nonsense" }).say.text, "Allowed {what}", "an unknown how reads as a rule");
  assert.deepEqual(S.eventCaption({ ...base, kind: "say", from: "you", text: "Ship it" }), { say: null, plain: "Ship it" });
  assert.ok(S.eventCaption({ ...base, kind: "coordinate", text: "x" }).say.text.startsWith("Asked both"));
  const day = new Date(2026, 11, 1, 20, 0);
  const e = (when, kind = "decision") => ({ ...base, at: when.toISOString(), kind, text: "x" });
  const events = [e(new Date(2026, 11, 1, 9, 0)), e(new Date(2026, 10, 30, 9, 0)), e(new Date(2026, 11, 1, 12, 0)), e(new Date(2026, 11, 1, 13, 0), "say")];
  assert.deepEqual(S.resolvedToday(events, day).map((x) => x.at), [new Date(2026, 11, 1, 12, 0).toISOString(), new Date(2026, 11, 1, 9, 0).toISOString()], "today's, newest first, decisions only");
}

// ── The one line under a card ──
{
  const drift = (state = "open") => ({ "faro.drift": { at: "2026-12-01T13:00:00Z", state, source: "files", did: "Edited legal/terms.md" } });
  const wait = (what = "checks") => ({ "faro.prwait": { pr: 13, what, wakes: [], at: "2026-12-01T13:00:00Z", turnAt: null, timerAt: null } });
  const evidence = (o = {}) => ({ "faro.evidence": { v: 1, at: "2026-12-01T13:00:00Z", edited: 3, ran: 0, proofs: [], verdict: "none", notCovered: null, ...o } });
  assert.equal(S.statusLine(null, "rest"), null);
  assert.equal(S.statusLine({}, "rest"), null);
  assert.deepEqual(S.statusLine(drift(), "needs"), { kind: "drift", did: "Edited legal/terms.md" });
  assert.deepEqual(S.statusLine(drift(), "running"), { kind: "drift", did: "Edited legal/terms.md" }, "off the plan outranks everything");
  assert.equal(S.statusLine(drift("back"), "rest"), null, "a drift you settled is no longer said");
  assert.deepEqual(S.statusLine({ ...drift(), ...wait(), ...evidence() }, "rest"), { kind: "drift", did: "Edited legal/terms.md" });
  assert.deepEqual(S.statusLine({ ...wait("review"), ...evidence() }, "rest"), { kind: "wait", what: "review", pr: 13 }, "waiting on its PR outranks the verdict");
  assert.deepEqual(S.statusLine({ ...wait("you") }, "needs"), { kind: "wait", what: "you", pr: 13 });
  assert.equal(S.statusLine({ ...wait() }, "running"), null, "a working thread says what it does now, not what it waits on");
  assert.deepEqual(S.statusLine(evidence(), "rest"), { kind: "verdict", title: "No checks ran", ran: 0, tone: "warn" });
  assert.deepEqual(S.statusLine(evidence({ verdict: "verified", ran: 2, proofs: [{ kind: "check", label: "npm test", ok: true, exit: 0, result: null }] }), "rest"), { kind: "verdict", title: "Verified", ran: 2, tone: "ok" });
  assert.deepEqual(S.statusLine(evidence({ verdict: "failed", ran: 1 }), "rest"), { kind: "verdict", title: "A check failed", ran: 1, tone: "bad" });
  assert.equal(S.statusLine(evidence({ verdict: "commands", ran: 3 }), "rest").title, "{n} commands ran, none was a check");
  assert.equal(S.statusLine(evidence({ edited: 0 }), "rest"), null, "no files changed: nothing to prove");
  assert.equal(S.statusLine(evidence(), "running"), null, "only a finished thread shows its verdict");
  assert.equal(S.statusLine(evidence(), "needs"), null);
}

// ── What a thread that needs you waits on, and the order they go in ──
{
  const agent = (o = {}) => ({ id: "x", status: "idle", attentionReason: null, lastActivityAt: "2026-12-01T10:00:00Z", title: "t", metadata: {}, ...o });
  const failed = agent({ id: "f", status: "error", attentionReason: "error" });
  const limit = agent({ id: "l", status: "error", attentionReason: "error", metadata: { "faro.limit.open": "2026-12-01T10:00:00Z" } });
  const drift = agent({ id: "d", metadata: { "faro.drift": { at: "2026-12-01T09:00:00Z", state: "open", did: "x" } } });
  const settledDrift = agent({ id: "s", attentionReason: "permission", metadata: { "faro.drift": { at: "2026-12-01T09:00:00Z", state: "back", did: "x" } } });
  const plan = agent({ id: "p", metadata: { "faro.waiting": { kind: "plan", title: "Plan", at: "2026-12-01T09:00:00Z" } } });
  const permission = agent({ id: "m", attentionReason: "permission", lastActivityAt: "2026-12-01T11:00:00Z" });
  const permission2 = agent({ id: "m2", attentionReason: "permission", lastActivityAt: "2026-12-01T12:00:00Z" });
  assert.equal(S.needTypeOf(failed), "failure");
  assert.equal(S.needTypeOf(limit), "limit");
  assert.equal(S.needTypeOf(drift), "drift");
  assert.equal(S.needTypeOf(settledDrift), "permission", "a drift you settled no longer outranks");
  assert.equal(S.needTypeOf(plan), "plan");
  assert.equal(S.needTypeOf(permission), "permission");
  const sorted = [plan, permission, drift, failed, permission2, limit].sort(S.needsOrder).map((a) => a.id);
  assert.deepEqual(sorted, ["f", "l", "d", "m2", "m", "p"], "failures, limits, drifts, approvals (newest first), plans");
  // The whole board in one order: needs you (blocked first), then working, then done, newest first inside each.
  const working = agent({ id: "w", status: "running", lastActivityAt: "2026-12-01T13:00:00Z" });
  const working2 = agent({ id: "w2", status: "running", lastActivityAt: "2026-12-01T14:00:00Z" });
  const done = agent({ id: "x", lastActivityAt: "2026-12-01T15:00:00Z" });
  const done2 = agent({ id: "x2", lastActivityAt: "2026-12-01T16:00:00Z" });
  const board = [done, working, plan, done2, failed, working2, permission].sort(S.byNeedRank).map((a) => a.id);
  assert.deepEqual(board, ["f", "m", "p", "w2", "w", "x2", "x"]);
  const shuffled = [...board].reverse().map((id) => [done, working, plan, done2, failed, working2, permission].find((a) => a.id === id));
  assert.deepEqual(shuffled.sort(S.byNeedRank).map((a) => a.id), board, "the same order whichever way it starts");
}

console.log("mission client: ok");

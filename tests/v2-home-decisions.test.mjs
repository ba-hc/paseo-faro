// 2.0 Home's decisions and the main agent: what waits on you besides a permission (a PR to merge or fix, findings to
// send), the keys that answer those rows, the main agent that keeps its tools in Chats, routing by mode and folder, and
// the project menu's search. Pure where it can be; a real temporary git repository where git decides.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(join(root, p)).href);
const Q = await load("client/queue-keys.ts");
const D = await load("server/decisions.ts");
const W = await load("server/watchpr.ts");
const C = await load("shared/contracts.ts");
const RC = await load("shared/review-contracts.ts");
const { faroState } = await load("server/state.ts");
const { normPath } = await load("shared/path.ts");

// ── The keys on a decision row ───────────────────────────────────────────────────────────────

test("a merges a ready PR, f fixes a red one or sends findings, d dismisses findings; nothing else answers", () => {
  const row = (kind) => ({ kind, choices: 0 });
  assert.deepEqual(Q.keyAction("a", row("merge")), { type: "allow" });
  assert.deepEqual(Q.keyAction("f", row("fix")), { type: "fix" });
  assert.deepEqual(Q.keyAction("f", row("finding")), { type: "fix" });
  assert.deepEqual(Q.keyAction("d", row("finding")), { type: "deny" });
  // A key that means nothing on that row reaches the page untouched.
  assert.equal(Q.keyAction("d", row("merge")), null, "a ready PR has nothing to deny");
  assert.equal(Q.keyAction("a", row("fix")), null, "a red PR is never merged by a");
  assert.equal(Q.keyAction("a", row("finding")), null);
  assert.equal(Q.keyAction("f", row("merge")), null);
  assert.equal(Q.keyAction("f", row("permission")), null, "f is not a permission answer");
  assert.equal(Q.keyAction("A", row("merge")), null, "letters as typed: Shift never merges");
  // Moving and opening work the same on every kind.
  for (const kind of ["merge", "fix", "finding"]) {
    assert.deepEqual(Q.keyAction("Enter", row(kind)), { type: "open" });
    assert.deepEqual(Q.keyAction("j", row(kind)), { type: "move", by: 1 });
  }
});

// ── A folder's PR as a decision ──────────────────────────────────────────────────────────────

const pr = (extra = {}) => ({ number: 12, title: "Add the thing", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: "APPROVED", ...extra });
const checks = (extra = {}) => ({ passing: 3, failing: 0, pending: 0, failed: [], ...extra });
const status = (prExtra = {}, checksExtra = {}, threads = []) => ({ pr: pr(prExtra), checks: checks(checksExtra), threads });

test("a PR is red with a failing check or an open comment, ready when green and clear, and no decision while it runs", () => {
  const ready = D.prDecision("/w/app", status());
  assert.equal(ready.state, "ready");
  assert.deepEqual({ ...ready }, { cwd: "/w/app", agentId: null, number: 12, title: "Add the thing", failed: [], threads: 0, held: null, state: "ready" });
  assert.equal(D.prDecision("/w/app", status({}, { passing: 0 })).state, "ready", "no checks at all is ready too");

  const red = D.prDecision("/w/app", status({}, { failing: 1, failed: ["test (ubuntu)"] }));
  assert.equal(red.state, "red");
  assert.deepEqual(red.failed, ["test (ubuntu)"]);
  assert.equal(D.prDecision("/w/app", status({}, {}, [{ id: "t1" }, { id: "t2" }])).threads, 2);
  assert.equal(D.prDecision("/w/app", status({}, {}, [{ id: "t1" }])).state, "red", "an open comment is red");
  assert.equal(D.prDecision("/w/app", status({ draft: true }, { failing: 2 })).state, "red", "red wins even on a draft: the agent can still fix it");

  // Not a decision yet, or not yours.
  assert.equal(D.prDecision("/w/app", status({}, { pending: 1 })), null, "checks still running");
  assert.equal(D.prDecision("/w/app", status({ draft: true })), null, "a draft");
  assert.equal(D.prDecision("/w/app", status({ mergeable: "CONFLICTING" })), null, "a conflict is not ready");
  assert.equal(D.prDecision("/w/app", status({ mergeable: "UNKNOWN" })), null);
  assert.equal(D.prDecision("/w/app", status({ review: "CHANGES_REQUESTED" })), null);
  assert.equal(D.prDecision("/w/app", status({ state: "MERGED" })), null);
  assert.equal(D.prDecision("/w/app", { pr: null, checks: checks(), threads: [] }), null, "no PR");
  // The wire contract accepts what it builds.
  RC.decisionPr.parse(ready);
  RC.decisionPr.parse(red);
});

test("a folder is read at most every two minutes, a folder under care never, a folder outside git without calling GitHub", async () => {
  const repo = mkdtempSync(join(tmpdir(), "faro-decide-repo-"));
  const loose = mkdtempSync(join(tmpdir(), "faro-decide-loose-"));
  const cared = mkdtempSync(join(tmpdir(), "faro-decide-cared-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  D.resetDecisions();
  let now = 1_000_000;
  const asked = [];
  const deps = {
    waiting: () => [{ cwd: cared, agentId: "A9", number: 4, state: "held", failed: [], threads: 0, held: "Branch protection" }],
    status: async (cwd) => (asked.push(cwd), status()),
    now: () => now,
  };
  try {
    const first = await D.decisions([repo, loose, cared, repo, "  "], deps);
    assert.deepEqual(asked, [repo], "the repo once; not the loose folder, not the cared one, not a blank");
    assert.deepEqual(first.prs.map((p) => [p.state, p.number]), [["held", 4], ["ready", 12]], "the cared PR first, from its last look");
    assert.equal(first.prs[0].agentId, "A9");
    RC.homeDecisions.output.parse(first);

    now += D.DECISION_TTL_MS - 1;
    await D.decisions([repo], deps);
    assert.equal(asked.length, 1, "inside two minutes the last read stands");

    // The cache is stamped with the wall clock when the read finished, so the next read needs real time to pass.
    const realNow = Date.now;
    Date.now = () => realNow() - D.DECISION_TTL_MS - 5;
    D.resetDecisions();
    await D.decisions([repo], { ...deps, now: realNow });
    Date.now = realNow;
    await D.decisions([repo], { ...deps, now: realNow });
    assert.equal(asked.length, 3, "a read older than two minutes is read again");

    // Two Home windows asking at once share one read.
    D.resetDecisions();
    let release;
    const slow = new Promise((r) => (release = r));
    const both = Promise.all([D.decisions([repo], { ...deps, status: async (cwd) => (asked.push(cwd), await slow, status()) }), D.decisions([repo], { ...deps, status: async (cwd) => (asked.push(cwd), status()) })]);
    await new Promise((r) => setTimeout(r, 50));
    release();
    await both;
    assert.equal(asked.length, 4, "one read in flight serves both");
  } finally {
    D.resetDecisions();
    for (const d of [repo, loose, cared]) rmSync(d, { recursive: true, force: true });
  }
});

// ── PRs under care that wait on you ──────────────────────────────────────────────────────────

test("a cared PR waits on you when ready with Merge when ready off, when a merge is held, or when red and nobody fixes it", () => {
  const settings = (extra = {}) => ({ modes: { ci: "react", review: "react", timer: "context" }, timerMin: 30, autoMerge: false, archiveOnMerge: false, ...extra });
  const snap = (extra = {}) => ({ number: 7, state: "OPEN", draft: false, mergeable: "MERGEABLE", review: "APPROVED", checks: "pass", failed: [], threads: [], threadsKnown: true, ...extra });
  const care = (cwd, extra = {}) => ({ cwd, agentId: `A-${cwd}`, pr: 7, settings: settings(), token: cwd, startedAt: "2026-12-05T10:00:00.000Z", seen: snap(), timerAt: 0, turnAt: null, wakes: 0, merged: false, archiveAt: null, held: null, lastTickAt: 0, ...extra });
  const all = [
    care("/ready"),
    care("/auto", { settings: settings({ autoMerge: true }) }),
    care("/held", { settings: settings({ autoMerge: true }), held: "Required review missing" }),
    care("/red-fixing", { seen: snap({ checks: "fail", failed: ["lint"] }), wakes: 1 }),
    care("/red-out", { seen: snap({ checks: "fail", failed: ["lint"] }), wakes: 3 }),
    care("/red-ignored", { settings: settings({ modes: { ci: "ignore", review: "react", timer: "context" } }), seen: snap({ checks: "fail", failed: ["e2e"] }) }),
    care("/comments-capped", { seen: snap({ threads: [{ id: "c1" }] }), commentWakes: W.COMMENT_WAKE_CAP }),
    care("/comments-live", { seen: snap({ threads: [{ id: "c1" }] }), commentWakes: 1 }),
    care("/pending", { seen: snap({ checks: "pending" }) }),
    care("/draft", { seen: snap({ draft: true }) }),
    care("/unknown-threads", { seen: snap({ threadsKnown: false }) }),
    care("/merged", { merged: true }),
    care("/closed", { seen: snap({ state: "CLOSED" }) }),
    care("/unseen", { seen: null }),
  ];
  faroState.set("prCare", Object.fromEntries(all.map((c) => [normPath(c.cwd), c])));
  try {
    const pc = new W.PrCare(() => ({}));
    const got = Object.fromEntries(pc.waiting(3).map((w) => [w.cwd, w]));
    assert.deepEqual(Object.keys(got).sort(), ["/comments-capped", "/held", "/ready", "/red-ignored", "/red-out"]);
    assert.equal(got["/ready"].state, "ready");
    assert.equal(got["/held"].state, "held");
    assert.equal(got["/held"].held, "Required review missing");
    assert.equal(got["/red-out"].state, "red", "its CI wakes ran out");
    assert.deepEqual(got["/red-out"].failed, ["lint"]);
    assert.equal(got["/red-ignored"].state, "red", "CI doesn't wake this agent");
    assert.equal(got["/comments-capped"].state, "red");
    assert.equal(got["/comments-capped"].threads, 1);
    assert.equal(got["/ready"].agentId, "A-/ready");
  } finally {
    faroState.set("prCare", {});
  }
});

// ── The main agent ───────────────────────────────────────────────────────────────────────────

test("a main agent keeps its tools in Chats: open.ts never makes it a plain chat or a lite turn", async () => {
  assert.equal(C.isMainAgent({ [C.MAIN_META]: "1" }), true);
  assert.equal(C.isMainAgent({ [C.MAIN_META]: "0" }), false);
  assert.equal(C.isMainAgent({}), false);
  assert.equal(C.isMainAgent(null), false);
  assert.equal(C.isMainAgent(undefined), false);
  const open = (await readFile(join(root, "server/hooks/open.ts"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(open, /const main = isMainAgent\(request\.metadata\);/);
  assert.match(open, /const plainChat = !main && inChatsFolder\(request\.cwd, current\);/);
  assert.match(open, /const fastlane = !role && !main && !plainChat/);
  assert.match(open, /const lite = !role && !main && \(plainChat/);
});

// ── Routing by mode and folder ───────────────────────────────────────────────────────────────

test("the route call takes the mode and the folder: an Orchestrator routes as a plan, a chat stays under the top tier", async () => {
  const input = C.routeTask.input.parse({ text: "fix the login", mode: "orchestrator", cwd: "/w/app" });
  assert.equal(input.mode, "orchestrator");
  assert.equal(input.cwd, "/w/app");
  assert.throws(() => C.routeTask.input.parse({ text: "x", mode: "swarm" }), "only the three modes");
  const fleet = (await readFile(join(root, "server/rpc/fleet.ts"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(fleet, /kind: mode === "orchestrator" \? "plan" : decided/, "an Orchestrator plans first");
  assert.match(fleet, /mode === "chat" \? \{ ceiling: "std" as const \} : \{\}/, "a chat never takes the top tier");
  assert.match(fleet, /, cwd \|\| null\);/, "the folder's .faro route rules apply");
  assert.match(fleet, /return \{ kind: mode === "orchestrator" \? decided : result\.kind,/, "but reports the task's own kind, so its checks track still runs");
  const compose = (await readFile(join(root, "client/compose.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(compose, /mode: routeMode/, "the New thread screen sends its mode");
});

// ── The project menu ─────────────────────────────────────────────────────────────────────────

test("the project search matches every typed word anywhere in the name, case ignored", async () => {
  await import("./daily-harness.mjs");
  const { nameMatches } = await load("client/project-menu.tsx");
  assert.equal(nameMatches("paseo-faro", ""), true, "an empty search keeps everything");
  assert.equal(nameMatches("paseo-faro", "   "), true);
  assert.equal(nameMatches("paseo-faro", "FARO"), true);
  assert.equal(nameMatches("paseo-faro", "faro paseo"), true, "word order doesn't matter");
  assert.equal(nameMatches("paseo-faro", "faro web"), false, "every word has to match");
  assert.equal(nameMatches("Serafín Salud", "serafín"), true);
});

// ── Checkpoints: the files a turn created ────────────────────────────────────────────────────

test("Restore moves the turn's new files only when the armed row's box is ticked, and a forced retry keeps the choice", async () => {
  const src = (await readFile(join(root, "client/checkpoints.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(src, /const removeCreated = alsoNew && !!turn\.created\?\.count;/, "only when ticked, and only when the turn created any");
  assert.match(src, /\.\.\.\(removeCreated \? \{ removeCreated: true \} : \{\}\)/, "the default restore sends nothing new");
  assert.match(src, /if \(tap === "arm"\) return arm\(turn\.id, force === turn\.id && lastNew\.current\?\.id === turn\.id && lastNew\.current\.on\);/, "arming to force a refused restore keeps the box as it was");
  assert.match(src, /setArmed\(null\);\n\s+setAlsoNew\(false\);/, "disarming clears it");
  assert.match(src, /\{armed && turn\.created && turn\.created\.count > 0 \? <NewFiles/, "the box shows on the armed row only, for a turn that created files");
  assert.match(src, /accessibilityRole="checkbox"\n\s+accessibilityState=\{\{ checked: on \}\}/);
});

test("the main agent's project menu opens over the box below it and the cards after it", async () => {
  const home = (await readFile(join(root, "client/home.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(home, /<Card c=\{c\} pad=\{18\} style=\{\{ gap: 14, zIndex: menu \|\| modelMenu \? 5 : 0 \}\}>\n\s+<View style=\{\{ flexDirection: "row", alignItems: "center", gap: 12, zIndex: 2 \}\}>/);
});

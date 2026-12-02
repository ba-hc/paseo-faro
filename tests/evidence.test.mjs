import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const E = await load("/shared/evidence.ts");
const S = await load("/server/evidence.ts");

// ── Result parsing: a few words about what a command's output said ──
assert.equal(E.resultOf("Test Files  12 passed (12)\n Tests  212 passed (212)", true), "212 passed");
assert.equal(E.resultOf(" Tests  1 failed | 211 passed (212)", false), "1 failed · 211 passed");
assert.equal(E.resultOf("Tests: 2 failed, 10 passed, 12 total", false), "2 failed · 10 passed");
assert.equal(E.resultOf("ℹ tests 66\nℹ pass 66\nℹ fail 0\nℹ cancelled 0", true), "66 passed");
assert.equal(E.resultOf("ℹ pass 63\nℹ fail 3", false), "3 failed · 63 passed");
assert.equal(E.resultOf("=== 2 failed, 210 passed in 3.20s ===", false), "2 failed · 210 passed");
assert.equal(E.resultOf("test result: ok. 12 passed; 0 failed; 0 ignored", true), "12 passed");
assert.equal(E.resultOf(" 3 pass\n 0 fail", true), "3 passed");
assert.equal(E.resultOf("", true), "clean");
assert.equal(E.resultOf("(no output)", true), "clean");
assert.equal(E.resultOf("src/a.ts(3,1): error TS2304: Cannot find name 'x'.\nFound 2 errors in 1 file.", false), "2 errors");
assert.equal(E.resultOf("✖ 5 problems (3 errors, 2 warnings)", false), "3 errors");
assert.equal(E.resultOf("vite v5\n✓ built in 4.17s", true), "built");
assert.equal(E.resultOf("something unrecognised happened", true), null);
assert.equal(E.resultOf("\u001b[32m12 passed\u001b[0m", true), "12 passed");

// ── Which commands are checks ──
assert.equal(E.checkPart("npm test -- --run  2>&1 | tail -20"), "npm test -- --run");
assert.equal(E.checkPart("cd app && pnpm run typecheck"), "pnpm run typecheck");
assert.equal(E.checkPart("node --no-warnings --import ./x.mjs --test tests/*.test.mjs"), "node --no-warnings --import ./x.mjs --test tests/*.test.mjs");
assert.equal(E.isCheck("git status"), false);
assert.equal(E.isCheck("ls -la"), false);
assert.equal(E.isCheck("npx vitest run"), true);
assert.equal(E.isCheck("npm run test:api"), true);
assert.equal(E.shortCommand("cd /repo && git log --oneline | head -5"), "git log --oneline");
assert.equal(E.shortCommand("x".repeat(100)).length, 60);

const run = (command, o = {}) => ({ command, ok: true, exit: 0, output: "", afterEdit: true, ...o });

// ── Verdicts ──
// A check that passed after the last edit verifies; its chip says what it printed.
{
  const ev = E.buildEvidence({ edited: 2, runs: [run("npm test", { output: "Tests  212 passed (212)" })], at: "T" });
  assert.equal(ev.verdict, "verified");
  assert.deepEqual(ev.proofs[0], { kind: "check", label: "npm test", ok: true, exit: 0, result: "212 passed" });
  assert.equal(E.verdictWords(ev).title, "Verified");
}
// Three runs of the same check are one check, in the state it ended in.
{
  const ev = E.buildEvidence({ edited: 1, runs: [run("npm test", { ok: false, exit: 1, output: "1 failed" }), run("npm test", { output: "3 passed" })] });
  assert.equal(ev.proofs.filter((p) => p.kind === "check").length, 1);
  assert.equal(ev.verdict, "verified");
}
// The last run failed: failed, whatever else passed.
{
  const ev = E.buildEvidence({ edited: 1, runs: [run("npm run typecheck"), run("npm test", { ok: false, exit: 1, output: "2 failed" })] });
  assert.equal(ev.verdict, "failed");
  assert.equal(E.verdictWords(ev).title, "A check failed");
}
// A pass before the last edit says nothing about the edit: stale, not Verified.
{
  const ev = E.buildEvidence({ edited: 1, runs: [run("npm test", { afterEdit: false })] });
  assert.equal(ev.verdict, "stale");
  assert.equal(E.notProven(ev), true);
}
// Commands that aren't checks never verify, and the title counts them.
{
  const ev = E.buildEvidence({ edited: 1, runs: [run("git status"), run("ls"), run("cat a.txt")] });
  assert.equal(ev.verdict, "commands");
  assert.equal(E.verdictWords(ev).title, "{n} commands ran, none was a check");
  assert.equal(E.verdictWords({ verdict: "commands", ran: 1 }).title, "1 command ran, none was a check");
  assert.equal(ev.proofs.every((p) => p.kind === "command"), true);
}
// Nothing ran: "No checks ran".
{
  const ev = E.buildEvidence({ edited: 3, runs: [] });
  assert.equal(ev.verdict, "none");
  assert.equal(E.verdictWords(ev).title, "No checks ran");
}
// A chat-only turn has nothing to prove: no record at all.
assert.equal(E.buildEvidence({ edited: 0, runs: [run("npm test")] }), null);
// Screenshots and a helper's claim that holds count as evidence, a helper that doesn't hold doesn't.
{
  const shots = E.buildEvidence({ edited: 1, runs: [], extras: { shots: true } });
  assert.equal(shots.verdict, "verified");
  assert.equal(shots.proofs[0].kind, "shots");
  const helper = E.buildEvidence({ edited: 1, runs: [], extras: { helpers: [{ label: "Faro checked a helper's claim", holds: true }] } });
  assert.equal(helper.verdict, "verified");
  const bad = E.buildEvidence({ edited: 1, runs: [], extras: { helpers: [{ label: "Faro checked a helper's claim", holds: false }] } });
  assert.equal(bad.verdict, "none");
}
// A failing check still fails when a screenshot exists.
assert.equal(E.buildEvidence({ edited: 1, runs: [run("npm test", { ok: false, exit: 1 })], extras: { shots: true } }).verdict, "failed");
// At most six proofs, checks first.
{
  const ev = E.buildEvidence({ edited: 1, runs: [run("a1"), run("a2"), run("a3"), run("a4"), run("a5"), run("npm test"), run("a6")] });
  assert.equal(ev.proofs.length, 6);
  assert.equal(ev.proofs[0].kind, "check");
  assert.equal(ev.ran, 7);
}

// ── "Not covered:" ──
assert.equal(E.notCoveredOf("All good.\nNot covered: Safari 15 and the mobile layout."), "Safari 15 and the mobile layout.");
assert.equal(E.notCoveredOf("- **Not covered:** the Windows path"), "the Windows path");
assert.equal(E.notCoveredOf("Sin cubrir: el modo oscuro"), "el modo oscuro");
assert.equal(E.notCoveredOf("Everything is covered."), null);
assert.equal(E.notCoveredOf(null), null);

// ── Reading it back from metadata, tolerating junk ──
{
  const ev = E.buildEvidence({ edited: 1, runs: [run("npm test", { output: "5 passed" })], notCovered: "x", at: "T" });
  assert.deepEqual(E.readEvidence({ [E.EVIDENCE_META]: JSON.parse(JSON.stringify(ev)) }), ev);
  assert.equal(E.readEvidence({}), null);
  assert.equal(E.readEvidence(null), null);
  assert.equal(E.readEvidence({ [E.EVIDENCE_META]: { at: "T", proofs: "no" } }), null);
  const junk = E.readEvidence({ [E.EVIDENCE_META]: { at: "T", verdict: "bogus", proofs: [{ label: "x", ok: true, kind: "weird" }, 7, null] } });
  assert.equal(junk.verdict, "none");
  assert.equal(junk.proofs.length, 1);
  assert.equal(junk.proofs[0].kind, "command");
}

// ── The trust card: Verify on the host and the agent's own run, newest wins ──
{
  const evVerified = E.buildEvidence({ edited: 1, runs: [run("npm test")], at: "2026-01-02T00:00:00Z" });
  const evNone = E.buildEvidence({ edited: 1, runs: [], at: "2026-01-02T00:00:00Z" });
  const evFailed = E.buildEvidence({ edited: 1, runs: [run("npm test", { ok: false, exit: 1 })], at: "2026-01-02T00:00:00Z" });
  const noDaemon = { kind: "none", command: null, at: null };
  assert.equal(E.trustView(noDaemon, null).kind, "none");
  assert.equal(E.trustView(noDaemon, evVerified).kind, "ok");
  assert.equal(E.trustView(noDaemon, evVerified).source, "turn");
  assert.equal(E.trustView(noDaemon, evVerified).command, "npm test");
  assert.equal(E.trustView(noDaemon, evNone).kind, "unproven");
  assert.equal(E.trustView(noDaemon, evNone).verdict, "none");
  assert.equal(E.trustView(noDaemon, evFailed).kind, "failed");
  assert.equal(E.trustView(noDaemon, evFailed).command, "npm test");
  // A Verify run newer than the turn wins, passed or failed.
  const verifyPass = { kind: "ok", command: "npm run verify", at: "2026-01-03T00:00:00Z" };
  assert.equal(E.trustView(verifyPass, evNone).source, "verify");
  assert.equal(E.trustView(verifyPass, evNone).kind, "ok");
  assert.equal(E.trustView({ ...verifyPass, kind: "failed" }, evVerified).kind, "failed");
  // A turn that ended after the Verify run: the run no longer speaks for it, and without proof it is unproven.
  const old = { kind: "ok", command: "npm run verify", at: "2026-01-01T00:00:00Z" };
  assert.equal(E.trustView(old, evNone).kind, "unproven");
  assert.equal(E.trustView(old, evVerified).source, "turn");
  // No turn evidence at all: the host's answer stands as it was.
  assert.equal(E.trustView(verifyPass, null).kind, "ok");
  assert.equal(E.trustView({ kind: "stale", command: "x", at: "T" }, null).kind, "stale");
  // Not covered rides along.
  assert.equal(E.trustView(noDaemon, E.buildEvidence({ edited: 1, runs: [], notCovered: "Safari 15", at: "T" })).notCovered, "Safari 15");
}

// ── From a real turn's entries ──
{
  const edit = (path) => ({ item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: path } } });
  const shell = (command, o = {}) => ({ item: { type: "tool_call", status: "completed", detail: { type: "shell", command, exitCode: 0, output: "", ...o } } });
  const say = (text) => ({ item: { type: "assistant_message", text } });
  // Edited, then ran the check: verified, with the result.
  let ev = S.evidenceOf([edit("src/a.ts"), shell("npm test 2>&1 | tail -5", { output: "Tests  9 passed (9)" }), say("Done. Not covered: Windows.")], "T");
  assert.equal(ev.verdict, "verified");
  assert.equal(ev.edited, 1);
  assert.equal(ev.proofs[0].result, "9 passed");
  assert.equal(ev.notCovered, "Windows.");
  // Ran the check, then edited again: stale.
  ev = S.evidenceOf([edit("a.ts"), shell("npm test"), edit("b.ts")], "T");
  assert.equal(ev.verdict, "stale");
  // A failed tool call (status failed) and a non-zero exit both fail the check.
  ev = S.evidenceOf([edit("a.ts"), { item: { type: "tool_call", status: "failed", detail: { type: "shell", command: "npm test", output: "boom" } } }], "T");
  assert.equal(ev.verdict, "failed");
  ev = S.evidenceOf([edit("a.ts"), shell("npm test", { exitCode: 2 })], "T");
  assert.equal(ev.verdict, "failed");
  assert.equal(ev.proofs[0].exit, 2);
  // A turn that only read and talked has no evidence; same file twice counts once; a failed edit doesn't count.
  assert.equal(S.evidenceOf([say("Here is how it works."), shell("ls")], "T"), null);
  assert.equal(S.evidenceOf([edit("a.ts"), edit("a.ts")], "T").edited, 1);
  assert.equal(S.evidenceOf([{ item: { type: "tool_call", status: "failed", detail: { type: "edit", filePath: "a.ts" } } }], "T"), null);
  // A command still running is not evidence yet.
  assert.equal(S.evidenceOf([edit("a.ts"), { item: { type: "tool_call", status: "running", detail: { type: "shell", command: "npm test" } } }], "T").ran, 0);
  // A helper's result that Faro verified.
  ev = S.evidenceOf([edit("a.ts"), { item: { type: "tool_call", status: "completed", name: "faro_result", detail: { type: "unknown", input: {}, output: "Subagent x: done.\nFaro verified: DONE." } } }], "T");
  assert.equal(ev.verdict, "verified");
  assert.equal(ev.proofs[0].kind, "helper");
  ev = S.evidenceOf([edit("a.ts"), { item: { type: "tool_call", status: "completed", name: "faro_result", detail: { type: "unknown", input: {}, output: [{ type: "text", text: "Faro verified: UNVERIFIED (it said DONE)" }] } } }], "T");
  assert.equal(ev.verdict, "none");
  assert.equal(ev.proofs[0].ok, false);
  // A commit message that mentions the word screenshot is not a screenshot.
  ev = S.evidenceOf([edit("a.ts"), shell('git commit -m "fix screenshot test"')], "T");
  assert.equal(ev.proofs.some((p) => p.kind === "shots"), false);
  ev = S.evidenceOf([edit("a.ts"), shell("npx playwright screenshot http://localhost:3000 out.png")], "T");
  assert.equal(ev.proofs.some((p) => p.kind === "shots"), true);
}

// ── Appending the card ──
{
  const calls = { meta: [], appended: [] };
  const paseo = { agents: { ref: () => ({ setMetadata: async (m) => void calls.meta.push(m), timeline: { append: async (i) => void calls.appended.push(i) } }) } };
  const entries = [
    { item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: "a.ts" } } },
    { item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0, output: "3 passed" } } },
  ];
  const ev = await S.recordEvidence(paseo, { id: "a1", background: false }, "turn-1", entries, true);
  assert.equal(ev.verdict, "verified");
  assert.equal(calls.meta.length, 1);
  assert.equal(calls.appended.length, 1);
  assert.equal(calls.appended[0].kind, "faro-evidence");
  assert.equal(calls.appended[0].id, "evidence-turn-1");
  assert.equal(calls.appended[0].data.turnId, "turn-1");
  // Cards off: the metadata is still kept (Mission and pushes read it), no card is added.
  calls.meta.length = 0;
  calls.appended.length = 0;
  await S.recordEvidence(paseo, { id: "a1", background: false }, "turn-2", entries, false);
  assert.equal(calls.meta.length, 1);
  assert.equal(calls.appended.length, 0);
  // Background helpers and chat-only turns write nothing.
  assert.equal(await S.recordEvidence(paseo, { id: "a1", background: true }, "t", entries, true), null);
  assert.equal(await S.recordEvidence(paseo, { id: "a1", background: false }, "t", [], true), null);
  assert.equal(calls.meta.length, 1);
}
console.log("evidence: all passed");

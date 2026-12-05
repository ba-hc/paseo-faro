// 2.0 Checkpoints: the screen that restores or branches from a turn Faro kept. The rules are pure
// (client/checkpoint-flow.ts); the rest is checked in the source: what it asks the server, and where it
// is registered.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const F = await import(pathToFileURL(join(root, "client/checkpoint-flow.ts")).href);

const turn = (n, at = `2026-12-0${n}T10:00:00.000Z`) => ({ id: `t${n}`, n, at });

test("turns come newest first whatever order the server sends them in", () => {
  assert.deepEqual(F.newestFirst([turn(1), turn(2), turn(3)]).map((x) => x.n), [3, 2, 1]);
  assert.deepEqual(F.newestFirst([turn(3), turn(1), turn(2)]).map((x) => x.n), [3, 2, 1]);
  assert.deepEqual(F.newestFirst([]), []);
});

test("the time breaks a tie and a bad time never throws", () => {
  const a = { id: "a", n: 4, at: "2026-12-04T09:00:00.000Z" };
  const b = { id: "b", n: 4, at: "2026-12-04T11:00:00.000Z" };
  assert.deepEqual(F.newestFirst([a, b]).map((x) => x.id), ["b", "a"]);
  assert.equal(F.newestFirst([{ id: "x", n: 1, at: "not a date" }, { id: "y", n: 1, at: "also not" }]).length, 2);
});

test("newestFirst leaves the list it was given as it was", () => {
  const list = [turn(1), turn(2)];
  F.newestFirst(list);
  assert.deepEqual(list.map((x) => x.n), [1, 2]);
});

test("the first tap on Restore asks, the second runs it", () => {
  assert.equal(F.tapRestore(null, null, "t1"), "arm");
  assert.equal(F.tapRestore("t1", null, "t1"), "run");
});

test("a tap on another row only asks about that row: an armed row never confirms its neighbour", () => {
  assert.equal(F.tapRestore("t1", null, "t2"), "arm");
  assert.equal(F.tapRestore("t2", null, "t1"), "arm");
});

test("after the timer forgets the question, the next tap asks again", () => {
  assert.equal(F.tapRestore(null, null, "t1"), "arm", "armed is cleared by the 4 s timer");
});

test("a restore the server refused for another agent's sake is forced only on its own second tap", () => {
  const forceFor = F.forceAfter({ ok: false, needsForce: true }, "t2");
  assert.equal(forceFor, "t2");
  assert.equal(F.tapRestore(null, forceFor, "t2"), "arm", "the first tap still only asks");
  assert.equal(F.tapRestore("t2", forceFor, "t2"), "force", "the second forces");
  assert.equal(F.tapRestore("t3", forceFor, "t3"), "run", "another row's second tap restores normally, never forced by t2's refusal");
});

test("any other answer clears the force", () => {
  assert.equal(F.forceAfter({ ok: true }, "t2"), null);
  assert.equal(F.forceAfter({ ok: false, needsForce: false }, "t2"), null);
  assert.equal(F.forceAfter({ ok: false }, "t2"), null);
});

test("Restore is off while the agent works, while something runs, and for a turn on another branch", () => {
  assert.equal(F.restoreOff({ elsewhere: false }, false, false), false);
  assert.equal(F.restoreOff({ elsewhere: false }, true, false), true, "mid-turn");
  assert.equal(F.restoreOff({ elsewhere: false }, false, true), true, "a restore or branch in flight");
  assert.equal(F.restoreOff({ elsewhere: true }, false, false), true, "the server would refuse it");
});

test("an Undo is offered only after a restore that left one", () => {
  assert.deepEqual(F.undoAfter({ ok: true, undo: true }, "t2", "fix the bug"), { turnId: "t2", prompt: "fix the bug" });
  assert.deepEqual(F.undoAfter({ ok: true, undo: true }, "t2", null), { turnId: "t2", prompt: null });
  assert.equal(F.undoAfter({ ok: true, undo: false }, "t2", null), null);
  assert.equal(F.undoAfter({ ok: false, undo: true }, "t2", null), null, "a failed restore has nothing to undo");
});

// ── The list read and the stale words ────────────────────────────────────────────────────────

test("only the newest read of the list may be used: a slow answer for the thread you left, or an older one, is dropped", async () => {
  const reads = F.newestRead();
  const first = reads.start();
  assert.equal(reads.isNewest(first), true);
  const second = reads.start(); // another thread opened, or the ring moved
  assert.equal(reads.isNewest(first), false, "the first answer arrives late: for the previous thread, not shown");
  assert.equal(reads.isNewest(second), true);
  reads.start(); // a thread with no agent still asks, which outdates what was in flight
  assert.equal(reads.isNewest(second), false);

  // The race itself: two reads in flight, the answers coming back in the other order.
  const shown = [];
  const answers = new Map();
  const ask = (thread) => {
    const mine = reads.start();
    return new Promise((resolve) => answers.set(thread, () => resolve(void (reads.isNewest(mine) && shown.push(thread)))));
  };
  const a = ask("agent-A");
  const b = ask("agent-B");
  answers.get("agent-B")();
  answers.get("agent-A")();
  await Promise.all([a, b]);
  assert.deepEqual(shown, ["agent-B"], "A's late answer never lands under B");
});

test("the screen guards its read, and a refused restore may be forced for a short while only", async () => {
  const src = (await readFile(join(root, "client/checkpoints.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(src, /const mine = reads\.start\(\);\n\s+if \(!agentId\) return;/, "every read, even for no thread, outdates the one in flight");
  assert.match(src, /if \(!alive\.current \|\| !reads\.isNewest\(mine\)\) return;/);
  assert.match(src, /if \(alive\.current && reads\.isNewest\(mine\)\) setError/);
  assert.match(src, /const FORCE_MS = 15_000/, "like the question, the force is forgotten");
  assert.match(src, /allowForce\(forceAfter\(r, turn\.id\)\)/);
  assert.doesNotMatch(src, /setForce\(forceAfter/, "no force that never expires");
  assert.match(src, /listSignature\(data\.turns\)/);
  assert.match(src, /setNote\(null\);\n\s+allowForce\(null\);/, "a changed list clears the note and the force");
});

test("listSignature changes when a turn begins or ages out, and not when a turn is only restored", () => {
  const turns = [turn(1), turn(2), turn(3)];
  assert.equal(F.listSignature(turns), "t1,t2,t3");
  assert.equal(F.listSignature([...turns, turn(4)]), "t1,t2,t3,t4", "a new turn");
  assert.notEqual(F.listSignature(turns.slice(1)), F.listSignature(turns), "the oldest aged out");
  assert.equal(F.listSignature(turns.map((x) => ({ ...x, restored: true }))), F.listSignature(turns), "a restore marks turns; the restore's own note stays");
  assert.equal(F.listSignature([]), "");
});

// ── The screen and where it is registered ────────────────────────────────────────────────────

test("the screen asks the server's three turn RPCs with the agent and the turn", async () => {
  const src = (await readFile(join(root, "client/checkpoints.tsx"), "utf8")).replaceAll("\r\n", "\n");
  for (const rpc of ["turnsList", "turnRestore", "turnBranch"]) assert.match(src, new RegExp(`useRpc\\(${rpc}\\)`), rpc);
  assert.match(src, /restore\(\{ agentId, turnId: turn\.id, action: "restore"/);
  assert.match(src, /action: "undo"/);
  assert.match(src, /branch\(\{ agentId, turnId: turn\.id \}\)/);
  assert.match(src, /const ARMED_MS = 4_000/, "the question lasts four seconds");
  assert.match(src, /navigation\?\.openAgent\(\{ agentId: r\.agentId/, "a branch opens the new thread");
});

test("a prompt is put back only into an empty composer, never over a draft", async () => {
  const src = (await readFile(join(root, "client/checkpoints.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(src, /composer\.prompt\.trim\(\)\) return false/);
});

test("main.tsx registers the screen, a Command Center item and /rewind for an agent", async () => {
  const src = (await readFile(join(root, "client/main.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(src, /client\.addScreen\(\{ id: "checkpoints", title: "Checkpoints", Component: guarded\("Checkpoints", CheckpointsScreen\) \}\)/);
  const at = src.indexOf('id: "checkpoints",\n      title: "Checkpoints"');
  assert.ok(at > 0, "the Command Center item");
  const item = src.slice(at, at + 420);
  assert.match(item, /icon: "History"/);
  assert.match(item, /context: "agent"/);
  for (const k of ["checkpoint", "rewind", "restore", "undo", "turn", "punto de control", "restaurar"]) assert.ok(item.includes(`"${k}"`), k);
  assert.match(src, /addSlashCommand\(\{ name: "rewind", .*context: "agent"/);
  assert.match(src, /screenId: "checkpoints", params: \{ agentId: agent\.id/);
});

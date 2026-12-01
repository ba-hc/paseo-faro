import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { createPillRegistry } = await load("/client/pillreg.ts");
const { nextAfter } = await load("/shared/nextwait.ts");
const { undoVerb } = await load("/shared/interrupt.ts");

/** A Paseo that records the pills it was given. */
function fakeHost({ refuse = false } = {}) {
  const added = [];
  return {
    added,
    host: {
      addComposerPill(pill) {
        if (refuse) throw new Error("Duplicate plugin button");
        const entry = { pill, updates: [], removed: 0 };
        added.push(entry);
        return {
          update: (patch) => entry.updates.push(patch),
          remove: () => {
            entry.removed += 1;
          },
        };
      },
    },
  };
}
const spec = (id, key, title = key) => ({ id, key, button: { title, icon: "X", behavior: { kind: "action", onPress: () => undefined } } });
const target = { agentId: "a1", workspaceId: "w1" };

// 1. A pill is added once for its chat, with the chat's ids, and removed when its composer goes.
{
  const { host, added } = fakeHost();
  const reg = createPillRegistry();
  assert.equal(reg.acquire(host, target, spec("faro-steer", "k1")), true);
  assert.equal(added.length, 1);
  assert.equal(added[0].pill.id, "faro-steer");
  assert.equal(added[0].pill.agentId, "a1");
  assert.equal(added[0].pill.workspaceId, "w1");
  assert.equal(reg.size(), 1);
  reg.release("a1", "faro-steer");
  assert.equal(added[0].removed, 1);
  assert.equal(reg.size(), 0);
  reg.release("a1", "faro-steer");
  assert.equal(added[0].removed, 1, "releasing what isn't there does nothing");
}

// 2. Two composers of one chat share one pill; it goes with the last one.
{
  const { host, added } = fakeHost();
  const reg = createPillRegistry();
  reg.acquire(host, target, spec("faro-capsule", "2 helpers"));
  reg.acquire(host, target, spec("faro-capsule", "2 helpers"));
  assert.equal(added.length, 1, "Paseo refuses a duplicate, so there is only one");
  reg.release("a1", "faro-capsule");
  assert.equal(added[0].removed, 0, "still in use by the other composer");
  reg.release("a1", "faro-capsule");
  assert.equal(added[0].removed, 1);
}

// 3. A changed title updates the pill in place; an unchanged one doesn't touch it.
{
  const { host, added } = fakeHost();
  const reg = createPillRegistry();
  reg.acquire(host, target, spec("faro-steer", "3 s", "Steers in 3 s"));
  reg.revise("a1", spec("faro-steer", "3 s", "Steers in 3 s"));
  assert.equal(added[0].updates.length, 0);
  reg.revise("a1", spec("faro-steer", "2 s", "Steers in 2 s"));
  assert.equal(added[0].updates.length, 1);
  assert.equal(added[0].updates[0].title, "Steers in 2 s");
  reg.acquire(host, target, spec("faro-steer", "1 s", "Steers in 1 s"));
  assert.equal(added[0].updates.length, 2, "a second composer with newer words updates it too");
  reg.revise("a1", spec("nope", "x"));
  reg.revise("other", spec("faro-steer", "x"));
  assert.equal(added[0].updates.length, 2, "nothing for a pill or chat it doesn't have");
}

// 4. Chats don't share pills, and a pill Paseo refuses is just not there.
{
  const { host, added } = fakeHost();
  const reg = createPillRegistry();
  reg.acquire(host, target, spec("faro-next", "k"));
  reg.acquire(host, { agentId: "a2", workspaceId: "w1" }, spec("faro-next", "k"));
  assert.equal(added.length, 2);
  assert.equal(reg.size(), 2);

  const bad = fakeHost({ refuse: true });
  const errors = [];
  const quiet = createPillRegistry((e) => errors.push(e.message));
  assert.equal(quiet.acquire(bad.host, target, spec("faro-next", "k")), false);
  assert.equal(quiet.size(), 0);
  assert.deepEqual(errors, ["Duplicate plugin button"]);
}

// 5. A removal that throws (the plugin already stopped) is swallowed.
{
  const reg = createPillRegistry();
  reg.acquire({ addComposerPill: () => ({ update: () => undefined, remove: () => { throw new Error("gone"); } }) }, target, spec("faro-next", "k"));
  assert.doesNotThrow(() => reg.release("a1", "faro-next"));
  assert.equal(reg.size(), 0);
}

// 6. "Open the next one" goes to the longest-waiting agent that isn't the one just answered or already answered.
{
  const queue = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(nextAfter(queue, "a", new Set())?.id, "b");
  assert.equal(nextAfter(queue, "b", new Set())?.id, "a", "the longest waiting first, not the one after");
  assert.equal(nextAfter(queue, "a", new Set(["b"]))?.id, "c", "one you answered a moment ago is skipped");
  assert.equal(nextAfter(queue, "a", new Set(["b", "c"])), null);
  assert.equal(nextAfter([{ id: "a" }], "a", new Set()), null, "the last one waiting has no next");
  assert.equal(nextAfter([], "a", new Set()), null);
}

// 7. The toast for it offers to stay put, not an "Undo".
{
  assert.equal(undoVerb("Opening the next one"), "Stay here");
  assert.equal(undoVerb("Abriendo el siguiente"), "Stay here");
  assert.equal(undoVerb("Allowed once"), "Undo allow", "the others are as they were");
  assert.equal(undoVerb("Snoozed"), "Undo snooze");
}

console.log("composer client: ok");

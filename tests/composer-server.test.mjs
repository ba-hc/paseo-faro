import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { createSteer } = await load("/server/steer.ts");
const { whoIs, stampSelf, findAgent } = await load("/server/self.ts");

/** A daemon with a few agents, recording what was sent and appended. */
function fakePaseo(initial) {
  const agents = new Map(Object.entries(initial).map(([id, a]) => [id, { status: "running", metadata: {}, ...a }]));
  const log = { sent: [], appended: [], failSend: null, replaces: false };
  const paseo = {
    agents: {
      ref(id) {
        return {
          refresh: async () => null,
          current: () => {
            const a = agents.get(id);
            return a ? { id, status: a.status, metadata: { ...a.metadata }, activeTurn: a.turn ? { turnId: a.turn } : null } : null;
          },
          setMetadata: async (patch) => {
            const a = agents.get(id);
            for (const [k, v] of Object.entries(patch)) {
              if (v === null) delete a.metadata[k];
              else a.metadata[k] = v;
            }
          },
          send: async (text, opts) => {
            if (log.failSend) throw new Error(log.failSend);
            log.sent.push({ id, text, opts });
            // A provider that can't steer replaces the running turn with a new one.
            if (log.replaces) agents.get(id).turn = "t-new";
          },
          timeline: {
            append: async (item) => {
              log.appended.push({ id, item });
            },
          },
        };
      },
      list: async () => ({ entries: [...agents].map(([id, a]) => ({ agent: { id, metadata: a.metadata } })), pageInfo: { hasMore: false } }),
    },
  };
  return { paseo, agents, log };
}

/** Timers we move by hand. */
function fakeClock() {
  let now = 1_000_000;
  const timers = [];
  return {
    deps: {
      now: () => now,
      schedule: (fn, ms) => {
        const t = { fn, at: now + ms, off: false };
        timers.push(t);
        return t;
      },
      cancel: (t) => {
        t.off = true;
      },
      log: () => undefined,
    },
    async advance(ms) {
      now += ms;
      for (const t of timers.filter((x) => !x.off && x.at <= now)) {
        t.off = true;
        t.fn();
      }
      // Let the send finish: it takes a few awaits.
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

// 1. A steer waits on the agent, then goes as a steer and leaves a mark.
{
  const { paseo, agents, log } = fakePaseo({ a: {} });
  const clock = fakeClock();
  const s = createSteer(clock.deps);
  const out = await s.send(paseo, { agentId: "a", text: "Use the shared clock", mode: "steer", hold: true }, 3);
  assert.deepEqual(out, { held: true });
  assert.equal(log.sent.length, 0, "nothing goes yet");
  const hold = agents.get("a").metadata["faro.steer"];
  assert.equal(hold.text, "Use the shared clock");
  assert.equal(hold.until, 1_003_000);
  await clock.advance(2_000);
  assert.equal(log.sent.length, 0, "still inside the window");
  await clock.advance(1_200);
  assert.deepEqual(log.sent, [{ id: "a", text: "Use the shared clock", opts: { activeTurnBehavior: "steer" } }]);
  assert.equal(agents.get("a").metadata["faro.steer"], undefined, "the hold is cleared");
  assert.equal(log.appended.length, 1);
  assert.equal(log.appended[0].item.kind, "faro-mark");
  assert.deepEqual(log.appended[0].item.data, { mode: "steer" });
  assert.equal(log.appended[0].item.type, "plugin");
}

// 2. An interrupt goes at once, as an interrupt, with its mark. The steer window doesn't apply.
{
  const { paseo, log } = fakePaseo({ a: {} });
  const s = createSteer(fakeClock().deps);
  assert.deepEqual(await s.send(paseo, { agentId: "a", text: "Stop and do this", mode: "interrupt", hold: true }, 3), { held: false });
  assert.deepEqual(log.sent, [{ id: "a", text: "Stop and do this", opts: { activeTurnBehavior: "interrupt" } }]);
  assert.deepEqual(log.appended[0].item.data, { mode: "interrupt" });
  assert.equal(s.pending(), 0);
}

// 3. An agent that has gone idle gets a plain message: no "Steered" under something that steered nothing.
{
  const { paseo, log } = fakePaseo({ a: { status: "idle" } });
  const s = createSteer(fakeClock().deps);
  await s.send(paseo, { agentId: "a", text: "Go on", mode: "interrupt", hold: false }, 3);
  assert.equal(log.sent.length, 1);
  assert.equal(log.appended.length, 0);
}

// 4. A window of 0 seconds sends at once.
{
  const { paseo, log } = fakePaseo({ a: {} });
  const s = createSteer(fakeClock().deps);
  assert.deepEqual(await s.send(paseo, { agentId: "a", text: "Now please", mode: "steer", hold: true }, 0), { held: false });
  assert.equal(log.sent.length, 1);
}

// 5. Cancel hands the text back and the timer finds nothing to send.
{
  const { paseo, agents, log } = fakePaseo({ a: {} });
  const clock = fakeClock();
  const s = createSteer(clock.deps);
  await s.send(paseo, { agentId: "a", text: "Oops, wrong", mode: "steer", hold: true }, 3);
  assert.deepEqual(await s.act(paseo, { agentId: "a", action: "cancel" }), { text: "Oops, wrong" });
  assert.equal(agents.get("a").metadata["faro.steer"], undefined);
  await clock.advance(5_000);
  assert.equal(log.sent.length, 0, "a cancelled steer never goes");
  assert.deepEqual(await s.act(paseo, { agentId: "a", action: "cancel" }), { text: null }, "cancelling nothing is fine");
}

// 6. Now sends at once and the timer doesn't send it again.
{
  const { paseo, log } = fakePaseo({ a: {} });
  const clock = fakeClock();
  const s = createSteer(clock.deps);
  await s.send(paseo, { agentId: "a", text: "Hurry", mode: "steer", hold: true }, 3);
  await s.act(paseo, { agentId: "a", action: "now" });
  assert.equal(log.sent.length, 1);
  await clock.advance(5_000);
  assert.equal(log.sent.length, 1, "once, not twice");
  assert.equal(log.appended.length, 1);
}

// 7. A second message inside the window joins the first, with a fresh window; the old timer doesn't send half of it.
{
  const { paseo, agents, log } = fakePaseo({ a: {} });
  const clock = fakeClock();
  const s = createSteer(clock.deps);
  await s.send(paseo, { agentId: "a", text: "First.", mode: "steer", hold: true }, 3);
  await clock.advance(2_000);
  await s.send(paseo, { agentId: "a", text: "Second.", mode: "steer", hold: true }, 3);
  assert.equal(agents.get("a").metadata["faro.steer"].text, "First.\n\nSecond.");
  await clock.advance(1_500);
  assert.equal(log.sent.length, 0, "the first window's end doesn't send the merged text early");
  await clock.advance(2_000);
  assert.equal(log.sent.length, 1);
  assert.equal(log.sent[0].text, "First.\n\nSecond.");
}

// 8. An interrupt while a steer waits takes the held text with it, as one interrupt.
{
  const { paseo, log } = fakePaseo({ a: {} });
  const clock = fakeClock();
  const s = createSteer(clock.deps);
  await s.send(paseo, { agentId: "a", text: "Small tweak.", mode: "steer", hold: true }, 3);
  await s.send(paseo, { agentId: "a", text: "Actually, stop.", mode: "interrupt", hold: true }, 3);
  assert.equal(log.sent.length, 1);
  assert.equal(log.sent[0].text, "Small tweak.\n\nActually, stop.");
  assert.equal(log.sent[0].opts.activeTurnBehavior, "interrupt");
  await clock.advance(5_000);
  assert.equal(log.sent.length, 1);
}

// 9. A send that fails keeps the message, waiting for you, and says why; Now can try again.
{
  const { paseo, agents, log } = fakePaseo({ a: {} });
  const clock = fakeClock();
  const s = createSteer(clock.deps);
  await s.send(paseo, { agentId: "a", text: "Please retry me", mode: "steer", hold: true }, 3);
  log.failSend = "host offline";
  await clock.advance(3_500);
  const kept = agents.get("a").metadata["faro.steer"];
  assert.equal(kept.text, "Please retry me");
  assert.equal(kept.error, "host offline");
  assert.equal(kept.until, 0, "it no longer counts down");
  await assert.rejects(() => s.act(paseo, { agentId: "a", action: "now" }), /host offline/);
  log.failSend = null;
  await s.act(paseo, { agentId: "a", action: "now" });
  assert.equal(log.sent.length, 1);
  assert.equal(agents.get("a").metadata["faro.steer"], undefined);
}

// 10. After a restart, holds count down again; stale ones go; it happens once.
{
  const clock = fakeClock();
  const fresh = new Date(clock.deps.now() - 1_000).toISOString();
  const stale = new Date(clock.deps.now() - 30 * 60_000).toISOString();
  const { paseo, agents, log } = fakePaseo({
    a: { metadata: { "faro.steer": { id: "x1", text: "Pending", mode: "steer", at: fresh, until: clock.deps.now() + 1_000 } } },
    b: { metadata: { "faro.steer": { id: "x2", text: "Ancient", mode: "steer", at: stale, until: 1 } } },
    c: { metadata: { "faro.steer": { id: "x3", text: "Broken", mode: "steer", at: fresh, until: 0, error: "offline" } } },
  });
  const s = createSteer(clock.deps);
  await s.recover(paseo);
  assert.equal(s.pending(), 1, "only the fresh one is armed");
  assert.equal(agents.get("b").metadata["faro.steer"], undefined, "the stale one is dropped");
  assert.ok(agents.get("c").metadata["faro.steer"], "one waiting on you is left alone");
  await clock.advance(1_500);
  assert.deepEqual(log.sent.map((x) => x.id), ["a"]);
  await s.recover(paseo);
  assert.equal(s.pending(), 0, "a second recover does nothing");
}

// 11. Nothing to send, or no such agent, is an error rather than a silent no-op.
{
  const { paseo } = fakePaseo({ a: {} });
  const s = createSteer(fakeClock().deps);
  await assert.rejects(() => s.send(paseo, { agentId: "a", text: "   ", mode: "steer", hold: true }, 3), /Nothing to send/);
  await assert.rejects(() => s.send(paseo, { agentId: "nope", text: "hi", mode: "steer", hold: true }, 3), /Agent not found/);
}

// 12. A composer finds its agent by its tag, which is then replaced by the agent's own id.
{
  const { paseo, agents } = fakePaseo({ a: {}, b: { metadata: { "faro.who": "tag-12345" } } });
  assert.equal(await findAgent(paseo, (x) => x.metadata?.["faro.who"] === "tag-12345"), "b");
  assert.equal(await whoIs(paseo, "tag-12345"), "b");
  assert.equal(agents.get("b").metadata["faro.me"], "b");
  assert.equal(agents.get("b").metadata["faro.who"], undefined, "the tag is gone");
  await assert.rejects(() => whoIs(paseo, "tag-12345"), /wasn't found/);
}

// 13. A new agent is stamped with its own id, even when it copied another's metadata; helpers are left alone.
{
  const { paseo, agents } = fakePaseo({ a: { metadata: { "faro.me": "other" } }, b: {}, c: {} });
  stampSelf(paseo, { id: "a", metadata: { "faro.me": "other" } });
  stampSelf(paseo, { id: "b", metadata: {} });
  stampSelf(paseo, { id: "c", background: true, metadata: {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(agents.get("a").metadata["faro.me"], "a", "a copied stamp is corrected");
  assert.equal(agents.get("b").metadata["faro.me"], "b");
  assert.equal(agents.get("c").metadata["faro.me"], undefined, "a hidden helper has no composer");
}

// 14. A steer a provider couldn't take (it replaced the turn) is marked as the interrupt it was; one it took stays a steer.
{
  const { paseo, log } = fakePaseo({ a: { turn: "t-old" } });
  log.replaces = true;
  const s = createSteer(fakeClock().deps);
  await s.send(paseo, { agentId: "a", text: "Change course", mode: "steer", hold: false }, 3);
  assert.deepEqual(log.appended[0].item.data, { mode: "interrupt" }, "the turn changed, so it did not join");

  const kept = fakePaseo({ a: { turn: "t-old" } });
  await createSteer(fakeClock().deps).send(kept.paseo, { agentId: "a", text: "Change course", mode: "steer", hold: false }, 3);
  assert.deepEqual(kept.log.appended[0].item.data, { mode: "steer" }, "the same turn carried on: it joined");

  const unknown = fakePaseo({ a: {} });
  await createSteer(fakeClock().deps).send(unknown.paseo, { agentId: "a", text: "x", mode: "steer", hold: false }, 3);
  assert.deepEqual(unknown.log.appended[0].item.data, { mode: "steer" }, "no turn id to compare: the mark says what was asked");
}

console.log("composer server: ok");

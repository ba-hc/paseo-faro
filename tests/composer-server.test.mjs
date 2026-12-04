import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { createSteer } = await load("/server/steer.ts");
const { whoIs, stampSelf, findAgent } = await load("/server/self.ts");
const { createBtw } = await load("/server/btw.ts");
const peek = await load("/server/peek.ts");
const { Visual, captureLine } = await load("/server/visual.ts");
const { COMMAND_FILE_MAX_BYTES, oversizedCommandFiles, readCommandFiles, resetTrust, trustRepo, trustState } = await load("/server/trust.ts");
const { configureRepo } = await load("/server/repofiles.ts");
const SP = await load("/server/profile.ts");
const { ROUTE_META } = await load("/shared/contracts.ts");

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

// 15. A command file over 64 KB is never read whole and never trusted; the same read decides both.
{
  resetTrust();
  const dir = await mkdtemp(join(tmpdir(), "faro-trust-cap-"));
  try {
    await mkdir(join(dir, ".faro"));
    await writeFile(join(dir, ".faro", "check"), "npm test\n" + "#".repeat(COMMAND_FILE_MAX_BYTES));
    assert.deepEqual(await readCommandFiles(dir), [], "a file over the cap is not read as a command file");
    assert.deepEqual(await oversizedCommandFiles(dir), [".faro/check"]);
    const state = await trustState(dir);
    assert.deepEqual(state.files, []);
    assert.deepEqual(state.oversized, [".faro/check"]);
    assert.equal(state.trusted, false, "the hash can't cover it, so it is never trusted");
    await writeFile(join(dir, ".faro", "check"), "npm test\n");
    assert.equal((await readCommandFiles(dir)).length, 1, "under the cap the bytes are read");
    assert.deepEqual(await oversizedCommandFiles(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
    resetTrust();
  }
}

// 16. A before shot still in flight when the turn ends is part of that turn's card; forgetting the
//     agent while it runs leaves no card and no pending entry behind.
{
  resetTrust();
  const dir = await mkdtemp(join(tmpdir(), "faro-visual-race-"));
  try {
    await mkdir(join(dir, ".faro"), { recursive: true });
    await writeFile(join(dir, ".faro", "config.json"), JSON.stringify({ preview: { url: "http://127.0.0.1:1/", capture: "node -e 0 {url} {out}" } }));
    assert.deepEqual(await trustRepo(dir), [".faro/config.json"]);
    const agent = { id: "abcdef01-2345-6789", cwd: dir, metadata: { [ROUTE_META.kind]: "ui" } };
    const appended = [];
    const paseo = { agents: { ref: () => ({ timeline: { append: async (item) => void appended.push(item) } }) } };
    const visual = new Visual();

    const shot = visual.before(agent, true);
    await visual.after(paseo, agent);
    await shot;
    assert.equal(appended.length, 1, "the turn's card is written even when its before shot was still running");
    assert.equal(appended[0].kind, "faro-visual");
    assert.equal(appended[0].data.before, null);
    assert.equal(appended[0].data.after, null);
    assert.match(String(appended[0].data.error), /Nothing answers/);

    const forgotten = visual.before(agent, true);
    visual.forget(agent.id);
    await forgotten;
    await visual.after(paseo, agent);
    assert.equal(appended.length, 1, "an archived agent's in-flight shot leaves no card");
  } finally {
    await rm(dir, { recursive: true, force: true });
    resetTrust();
  }
}

// 16b. A preview URL is data, not shell syntax: on a POSIX shell `$(…)` and backticks in it are
//      quoted, while ordinary URLs are unchanged.
{
  const plain = captureLine({ url: "http://localhost:{port}/app", capture: "npx playwright screenshot {url} {out}" }, "/r/.faro/shots/a.png", "4130");
  assert.equal(plain.command, 'npx playwright screenshot "http://localhost:4130/app" "/r/.faro/shots/a.png"', "ordinary URLs keep their exact shape");
  if (process.platform !== "win32") {
    const evil = captureLine({ url: "http://localhost:3000/$(touch /tmp/faro-pwn)`id`", capture: "npx playwright screenshot {url} {out}" }, "/r/out.png", null);
    assert.match(evil.command, /\\\$\(touch/, "command substitution is quoted");
    assert.match(evil.command, /\\`id\\`/, "backticks are quoted");
  }
}

// 17. A peek that opens on a closed card subscribes to nothing; a failed pulse subscription takes
//     its seed back; an archived thread releases its pulse subscription.
{
  let refetched = 0;
  let subscribed = 0;
  const paseo = {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => {
            refetched++;
            return { entries: [] };
          },
          subscribe: () => {
            subscribed++;
            return () => undefined;
          },
        },
      }),
    },
  };
  const closed = new AbortController();
  closed.abort();
  peek.servePeek(paseo, "a", async () => undefined, closed.signal, 20);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(refetched, 0, "a closed card never reads the timeline");
  assert.equal(subscribed, 0, "and never leaves a subscription");

  const throwing = {
    agents: { ref: () => ({ timeline: { subscribe: () => { throw new Error("gone"); } } }) },
  };
  const pulses = new peek.Pulses(() => "2026-12-01T10:00:00.000Z");
  const snapshots = [];
  pulses.onChange(() => snapshots.push(pulses.snapshot()));
  const stop = pulses.listen(throwing, async () => []);
  const logged = console.error;
  console.error = () => undefined;
  try {
    pulses.turnStarted(throwing, { id: "a" });
  } finally {
    console.error = logged;
  }
  assert.deepEqual(pulses.snapshot(), {});
  assert.deepEqual(snapshots.at(-1), {}, "the row that appeared is taken back");
  stop();

  const hooks = new Map();
  const handlers = new Map();
  const server = {
    addHook(name, fn) {
      hooks.set(name, [...(hooks.get(name) ?? []), fn]);
      return () => hooks.set(name, (hooks.get(name) ?? []).filter((x) => x !== fn));
    },
    handle(contract, fn) {
      handlers.set(contract.name, fn);
    },
  };
  const subs = new Map();
  const live = {
    agents: {
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      ref: (id) => ({
        timeline: {
          subscribe: () => {
            subs.set(id, true);
            return () => subs.delete(id);
          },
        },
      }),
    },
  };
  const peekWire = peek.registerPeek(server);
  const ctl = new AbortController();
  handlers.get("faro.pulse")({}, { paseo: live, push: async () => undefined, signal: ctl.signal });
  await new Promise((r) => setTimeout(r, 5));
  await hooks.get("agent.turn.before")[0]({ agent: { id: "a" } }, { paseo: live });
  assert.equal(subs.has("a"), true, "a working thread is watched");
  assert.ok(hooks.get("agent.archive.after")?.length, "an archived thread is watched too");
  await hooks.get("agent.archive.after")[0]({ agent: { id: "a" } }, { paseo: live });
  assert.equal(subs.has("a"), false, "and its subscription is released at once");
  ctl.abort();
  peekWire.dispose();
}

// 18. Two side-chat questions at once reuse one helper; a helper that fails on reuse is dropped.
{
  const btwLane = (provider, vendor) => ({ key: provider, provider, providerLabel: provider, vendor, model: null, modelLabel: null, tier: "fast", thinkingOptions: [], defaultThinking: null, isDefault: true });
  const btwPick = (provider, vendor) => ({ lane: btwLane(provider, vendor), thinking: null, score: 10, reasons: ["cheap"], quota: null });
  const btwDeps = () => ({
    thread: async () => [],
    answer: async () => "",
    route: async (_paseo, _values, req) => {
      const picks = [btwPick("claude/haiku", "anthropic")];
      return { kind: req.kind, picks, ranked: picks, blocked: [] };
    },
    schedule: (fn, ms) => ({ fn, ms, off: false }),
    cancel: (timer) => {
      timer.off = true;
    },
  });
  const btwDaemon = ({ runStatus = "idle", leftover = null } = {}) => {
    const created = [];
    const archived = [];
    const helpers = new Map();
    let n = 0;
    const handleFor = (id) => ({
      id,
      refresh: async () => null,
      current: () => helpers.get(id) ?? null,
      archive: async () => {
        archived.push(id);
        const helper = helpers.get(id);
        if (helper) helper.archivedAt = "now";
      },
      run: async (text) => ({ status: runStatus, lastMessage: runStatus === "idle" ? `reply: ${text}` : null, error: runStatus === "error" ? "boom" : null }),
      waitForFinish: async () => ({ status: "idle", lastMessage: "first answer", error: null }),
    });
    const main = { refresh: async () => null, current: () => ({ id: "main", cwd: "/repo", workspaceId: "w1", provider: "claude", model: "sonnet", status: "running", metadata: {} }) };
    const paseo = {
      agents: {
        ref: (id) => (id === "main" ? main : handleFor(id)),
        list: async () => ({
          entries: leftover ? [{ agent: { id: leftover, archivedAt: null, metadata: { "faro.role": "btw" } } }] : [],
          pageInfo: { hasMore: false },
        }),
      },
      workspaces: {
        ref: () => ({
          agents: {
            create: async (options) => {
              const id = `h${++n}`;
              created.push(id);
              helpers.set(id, { id, status: "idle", archivedAt: null, metadata: options.metadata });
              return handleFor(id);
            },
          },
        }),
      },
    };
    return { paseo, created, archived };
  };

  const d = btwDaemon();
  const btw = createBtw(btwDeps());
  const [first, second] = await Promise.all([
    btw.ask(d.paseo, null, { agentId: "main", question: "one" }),
    btw.ask(d.paseo, null, { agentId: "main", question: "two" }),
  ]);
  assert.equal(first.answer, "first answer");
  assert.match(second.answer, /reply:/);
  assert.match(second.answer, /two/);
  assert.deepEqual(d.created, ["h1"], "two questions at once start one helper, not two");
  assert.equal(btw.alive(), 1);
  assert.deepEqual(await btw.close(d.paseo, "main"), { closed: true });
  assert.deepEqual(d.archived, ["h1"]);

  const leftover = btwDaemon({ leftover: "h0" });
  const resumed = createBtw(btwDeps());
  await resumed.ask(leftover.paseo, null, { agentId: "main", question: "after a restart" });
  assert.deepEqual(leftover.archived, ["h0"], "a helper a previous daemon left is closed before a new one starts");
  assert.deepEqual(leftover.created, ["h1"]);
  await resumed.close(leftover.paseo, "main");

  const failing = btwDaemon({ runStatus: "timeout" });
  const failingBtw = createBtw(btwDeps());
  await failingBtw.ask(failing.paseo, null, { agentId: "main", question: "one" });
  await assert.rejects(() => failingBtw.ask(failing.paseo, null, { agentId: "main", question: "two" }), /took too long/);
  assert.equal(failingBtw.alive(), 0, "a helper that timed out is not handed the next question");
  assert.deepEqual(failing.archived, ["h1"]);
}

// 19. Profiles: an archive clears the waits in flight; two turns finishing out of order keep the
//     newer summary on the agent and reach the project's record in order.
{
  const T0 = Date.parse("2026-12-01T10:00:00.000Z");
  const at = (s) => new Date(T0 + s * 1000).toISOString();
  const agent = () => ({ id: "a1", cwd: "/w/app", background: false, parentAgentId: null, metadata: {} });
  const profileRows = (s, id) => [
    { timestamp: at(s), item: { type: "user_message", text: "go" }, turnId: id },
    { timestamp: at(s + 5), item: { type: "reasoning" }, turnId: id },
    { timestamp: at(s + 10), item: { type: "reasoning" }, turnId: id },
    { timestamp: at(s + 20), item: { type: "tool_call", callId: "c1", status: "running", detail: { type: "shell", command: "echo hi" } }, turnId: id },
    { timestamp: at(s + 30), item: { type: "tool_call", callId: "c1", status: "completed", detail: { type: "shell", command: "echo hi" } }, turnId: id },
    { timestamp: at(s + 40), item: { type: "assistant_message", text: "done" }, turnId: id },
  ];
  const harness = (read, now) => {
    const hooks = new Map();
    const writes = [];
    const server = {
      addHook(name, fn) {
        hooks.set(name, [...(hooks.get(name) ?? []), fn]);
        return () => hooks.set(name, (hooks.get(name) ?? []).filter((x) => x !== fn));
      },
      handle() {},
    };
    const paseo = { agents: { ref: () => ({ setMetadata: async (patch) => void writes.push(patch), timeline: { refetch: async () => ({ entries: [] }) } }) } };
    const wire = SP.registerProfile(server, {
      values: async () => ({}),
      plainChat: () => false,
      store: new SP.Profiles(),
      now,
      read,
      project: async () => ({ project: "/w/app", root: "/w/app" }),
      checks: async () => [],
      hasFullCheck: async () => false,
    });
    const fire = async (name, payload) => {
      for (const fn of hooks.get(name) ?? []) await fn(payload, { paseo });
    };
    return { fire, writes, wire };
  };

  let clock = T0;
  const rows = [
    { timestamp: at(0), item: { type: "user_message", text: "go" } },
    { timestamp: at(5), item: { type: "reasoning" } },
    { timestamp: at(10), item: { type: "reasoning" } },
    { timestamp: at(100), item: { type: "tool_call", callId: "g1", status: "running", detail: { type: "shell", command: "git push" } } },
    { timestamp: at(400), item: { type: "tool_call", callId: "g1", status: "completed", detail: { type: "shell", command: "git push" } } },
    { timestamp: at(410), item: { type: "assistant_message", text: "done" } },
  ];
  const archived = harness(async () => rows, () => clock);
  await archived.fire("agent.turn.before", { agent: agent(), turnId: "t1" });
  clock = T0;
  await archived.fire("agent.permission.before", { agent: agent(), request: { id: "r1" } });
  await archived.fire("agent.archive.after", { agent: agent() });
  clock = T0 + 100_000;
  await archived.fire("agent.permission.after", { agent: agent(), requestId: "r1" });
  clock = T0 + 410_000;
  await archived.fire("agent.turn.after", { agent: agent(), turnId: "t1", outcome: { kind: "completed" } });
  await archived.wire.settled();
  const profile = archived.writes.at(-1)?.["faro.profile"];
  assert.ok(profile, "the completed turn still gets a profile");
  assert.equal(profile.ms.waiting, 0, "an archived thread's open permission is not a wait");
  assert.equal(profile.ms.command, 300_000);
  archived.wire.dispose();

  let release;
  const slow = new Promise((resolve) => (release = resolve));
  const ordered = harness(async (_paseo, _agentId, turnId) => {
    if (turnId === "t1") await slow;
    return profileRows(0, turnId ?? "t");
  }, () => clock);
  clock = T0;
  await ordered.fire("agent.turn.before", { agent: agent(), turnId: "t1" });
  await ordered.fire("agent.turn.after", { agent: agent(), turnId: "t1", outcome: { kind: "completed" } });
  await ordered.fire("agent.turn.before", { agent: agent(), turnId: "t2" });
  await ordered.fire("agent.turn.after", { agent: agent(), turnId: "t2", outcome: { kind: "completed" } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ordered.writes.length, 0, "the newer turn's summary waits for the one that ended first");
  release();
  await ordered.wire.settled();
  assert.equal(ordered.writes.at(-1)?.["faro.profile"]?.turnId, "t2", "the newest turn is the one left on the agent");
  ordered.wire.dispose();
}

// 20. A worktree whose own .faro/check is byte for byte the trusted one in its main checkout can
//     still be configured: that copy is trusted, so making the config beside it keeps it trusted.
{
  let hasGit = true;
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    hasGit = false;
  }
  if (hasGit) {
    resetTrust();
    const main = await mkdtemp(join(tmpdir(), "faro-configure-tree-"));
    const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: main, encoding: "utf8" });
    let tree = null;
    try {
      g("init", "-q");
      await writeFile(join(main, "a.txt"), "a\n");
      g("add", ".");
      g("commit", "-qm", "base");
      await mkdir(join(main, ".faro"));
      await writeFile(join(main, ".faro", "check"), "echo shared\n");
      await trustRepo(main);
      tree = join(main, "..", `${basename(main)}-tree`);
      g("worktree", "add", "-q", "-b", "side", tree);
      await mkdir(join(tree, ".faro"));
      await writeFile(join(tree, ".faro", "check"), "echo shared\n");
      assert.equal((await trustState(tree)).trusted, true, "the copy matches the trusted bytes");
      const done = await configureRepo(tree);
      assert.deepEqual(done.trusted, [".faro/check", ".faro/config.json"]);
      assert.equal((await trustState(tree)).trusted, true);
      assert.match(await readFile(join(tree, ".faro", "config.json"), "utf8"), /"echo shared"/);
    } finally {
      if (tree) {
        try {
          g("worktree", "remove", "--force", tree);
        } catch {
          // Already gone.
        }
      }
      await rm(main, { recursive: true, force: true });
      resetTrust();
    }
  }
}

console.log("composer server: ok");

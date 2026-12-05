// Faro 2.0 PR care wire: the five faro.pr.* RPCs are registered (and live in the full plugin), the care clock stops on
// dispose, and the care loop's wake rules: archived threads never wake, bots don't wake by default, comment-only wakes are capped.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { registerPrCare, CARE_TICK_MS } = await load("/server/pr-wire.ts");
const RC = await load("/shared/review-contracts.ts");
const W = await load("/server/watchpr.ts");
const { faroState } = await load("/server/state.ts");
const { GH_MISSING } = await load("/server/shell.ts");
const { normPath } = await load("/shared/path.ts");

const PR_RPCS = [RC.readPrFull, RC.prStrip, RC.fixPr, RC.mergePrHeld, RC.careAction];

/** A host that only records what is registered on it. */
function fakeHost() {
  const handlers = new Map();
  const counts = new Map();
  const hooks = [];
  return {
    handlers,
    counts,
    hooks,
    host: {
      handle(contract, handler) {
        assert.ok(contract && typeof contract.name === "string", "every RPC has a name");
        counts.set(contract.name, (counts.get(contract.name) ?? 0) + 1);
        handlers.set(contract.name, handler);
      },
      addHook(name) {
        hooks.push(name);
        return () => undefined;
      },
    },
  };
}
const call = (h, contract, input, ctx = { paseo: {} }) => h.handlers.get(contract.name)(contract.input.parse(input), ctx);

// ── The wire registers exactly the PR RPCs, and no hook ──
{
  assert.deepEqual(PR_RPCS.map((c) => c.name), ["faro.pr.read", "faro.pr.strip", "faro.pr.fix", "faro.pr.merge", "faro.pr.care"]);
  const h = fakeHost();
  const wire = registerPrCare(h.host, { values: async () => null, push: async () => undefined, paseo: () => null });
  try {
    assert.deepEqual([...h.handlers.keys()].sort(), PR_RPCS.map((c) => c.name).sort());
    assert.deepEqual(h.hooks, [], "no hook: the turn-after hook calls wire.afterTurn itself");
    assert.equal(typeof wire.afterTurn, "function");
    assert.ok(wire.care instanceof W.PrCare);
  } finally {
    wire.dispose();
  }
}

// ── The care clock: one minute timer, stopped by dispose, idle without a Paseo API ──
{
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const set = [];
  const cleared = [];
  globalThis.setInterval = (fn, ms) => {
    const handle = { unref() {} };
    set.push({ fn, ms, handle });
    return handle;
  };
  globalThis.clearInterval = (handle) => void cleared.push(handle);
  let wire;
  try {
    let paseo = null;
    let valuesCalls = 0;
    wire = registerPrCare(fakeHost().host, { values: async () => (valuesCalls++, { prWatchMax: 2 }), push: async () => undefined, paseo: () => paseo });
    assert.equal(set.length, 1, "one timer");
    assert.equal(set[0].ms, CARE_TICK_MS);
    assert.equal(CARE_TICK_MS, 60_000);
    // No API from a hook, an RPC or the boot connection yet: nothing is read.
    set[0].fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(valuesCalls, 0);
    // With one, the settings are read and the care ticks (nothing is looked after here, so nothing else happens).
    faroState.set("prCare", {});
    paseo = {};
    set[0].fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(valuesCalls, 1);
    assert.deepEqual(cleared, []);
    wire.dispose();
    assert.deepEqual(cleared, [set[0].handle], "dispose clears the care clock");
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    wire?.dispose();
  }
}

// ── The handlers, with no GitHub CLI on the host (the one answer that doesn't depend on a network) ──
{
  const CWD = join(tmpdir(), "faro-pr-wire-none");
  const realPath = process.env.PATH;
  const empty = mkdtempSync(join(tmpdir(), "faro-pr-nogh-"));
  const h = fakeHost();
  const wire = registerPrCare(h.host, { values: async () => ({ prWatchMax: 2 }), push: async () => undefined, paseo: () => null });
  faroState.set("prCare", {});
  process.env.PATH = empty;
  try {
    const none = { available: false, reason: GH_MISSING, pr: null };
    const read = await call(h, RC.readPrFull, { cwd: CWD });
    assert.deepEqual({ available: read.available, reason: read.reason, pr: read.pr, care: read.care, hold: read.hold, threads: read.threads, failedChecks: read.failedChecks }, { ...none, care: null, hold: { n: 0, items: [] }, threads: [], failedChecks: [] });
    RC.prFull.parse(read);

    const strip = await call(h, RC.prStrip, { cwd: CWD });
    assert.deepEqual(strip, { ...none, checks: { passing: 0, failing: 0, pending: 0 }, threads: 0, care: null });
    RC.prStrip.output.parse(strip);

    assert.deepEqual(await call(h, RC.fixPr, { cwd: CWD, agentId: "A1", items: [] }), { message: GH_MISSING, queued: false, sent: 0 });
    assert.deepEqual(await call(h, RC.mergePrHeld, { cwd: CWD, agentId: "A1" }), { message: GH_MISSING, merged: false });

    // Look after this PR: it needs an agent and a PR; turning it off or checking with nothing on is harmless.
    await assert.rejects(call(h, RC.careAction, { cwd: CWD, action: "on" }), /No agent here/);
    await assert.rejects(call(h, RC.careAction, { cwd: CWD, agentId: "A1", action: "on" }), /GitHub CLI/);
    assert.deepEqual(await call(h, RC.careAction, { cwd: CWD, action: "off" }), { message: "It wasn't being looked after.", care: null });
    assert.deepEqual(await call(h, RC.careAction, { cwd: CWD, action: "check" }), { message: "Looked at it now.", care: null });
    assert.deepEqual(await call(h, RC.careAction, { cwd: CWD, action: "cancel-archive" }), { message: "Nothing was waiting to archive.", care: null });
    await assert.rejects(call(h, RC.careAction, { cwd: CWD, action: "set", autoMerge: true }), /Nobody is looking after this PR/);

    // A care that is on shows in the panel and the strip, in the shape the contracts say. Merging and archiving stay off until turned on.
    const settings = { modes: { ci: "react", review: "react", timer: "context" }, timerMin: 30, autoMerge: false, archiveOnMerge: false };
    faroState.set("prCare", { [normPath(CWD)]: { cwd: CWD, agentId: "A1", pr: 7, settings, token: "t", startedAt: "2026-12-05T10:00:00.000Z", seen: null, timerAt: 0, turnAt: null, wakes: 0, merged: false, archiveAt: null, held: null, lastTickAt: Date.parse("2026-12-05T10:02:00.000Z") } });
    const view = { agentId: "A1", settings, merged: false, archiveAt: null, held: null, checkedAt: "2026-12-05T10:02:00.000Z" };
    assert.deepEqual((await call(h, RC.prStrip, { cwd: CWD })).care, view);
    assert.deepEqual((await call(h, RC.readPrFull, { cwd: CWD })).care, view);
    // Stopping it removes it.
    assert.deepEqual(await call(h, RC.careAction, { cwd: CWD, action: "off" }, { paseo: { agents: { ref: () => ({ setMetadata: async () => undefined }) } } }), { message: "Stopped looking after it.", care: null });
    assert.equal((await call(h, RC.prStrip, { cwd: CWD })).care, null);
  } finally {
    process.env.PATH = realPath;
    wire.dispose();
    rmSync(empty, { recursive: true, force: true });
    faroState.set("prCare", {});
  }
}

// ── Wake rules of the care loop ──
const HEAD = "a".repeat(40);
const status = (o = {}) => ({
  available: true,
  reason: null,
  pr: { number: 13, url: "https://github.com/acme/app/pull/13", title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: HEAD, ...(o.pr ?? {}) },
  checks: { passing: 2, failing: 0, pending: 0, failed: [], ...(o.checks ?? {}) },
  threads: o.threads ?? [],
  watching: null,
  failedChecks: o.failedChecks ?? [],
});
const thread = (id, author, body = "please change this") => ({ id, path: `src/${id}.ts`, line: 3, author, body });

function world(over = {}) {
  const w = {
    now: 10_000_000,
    status: status(),
    agent: { status: "idle", metadata: {} },
    queue: [],
    sent: [],
    cards: [],
    meta: [],
    pushes: [],
    archivedAgent: false,
    /** Reads of the agent after which it is archived (the thread gets archived while a look is under way). */
    archiveAfterReads: null,
    reads: 0,
    /** A promise the next GitHub read waits for: the care changes under a look or a turn that is waiting on it. */
    gate: null,
    merges: 0,
    ...over,
  };
  const deps = {
    status: async () => {
      if (w.gate) await w.gate;
      return w.status;
    },
    excerpts: async () => ({}),
    fix: {
      agent: async () => {
        w.reads++;
        const archived = w.archivedAgent || (w.archiveAfterReads !== null && w.reads > w.archiveAfterReads);
        return { ...w.agent, archived };
      },
      send: async (_id, text) => void w.sent.push(text),
      queue: { read: async () => [...w.queue], add: async (_id, text) => void w.queue.push(text), remove: async (_id, i) => void w.queue.splice(i, 1) },
      setPending: async (_id, v) => void (w.agent.metadata = { ...w.agent.metadata, "faro.prfix": v }),
    },
    append: async (_id, id, kind, data) => void w.cards.push({ id, kind, data }),
    setMeta: async (_id, patch) => {
      w.meta.push(patch);
      w.agent.metadata = { ...w.agent.metadata, ...patch };
    },
    push: async (title, body) => void w.pushes.push([title, body]),
    merge: async () => {
      w.merges++;
      return { message: "Merged.", merged: true, anyway: false, held: 0, number: 13 };
    },
    archive: async () => undefined,
    wakeCap: () => 2,
    now: () => w.now,
    clock: (ms) => `T${ms}`,
  };
  return { w, care: new W.PrCare(() => deps) };
}
const CWD = "/work/app";
const codes = (w) => w.cards.filter((c) => c.kind === "faro-pr-event").map((c) => c.data.code);
const tickIn = async (care, w, ms = 60_000) => {
  w.now += ms;
  await care.tick({}, { force: true });
};
const record = () => faroState.get("prCare")[normPath(CWD)];
/** A care on a green PR, already looked at once (the first look only records). */
async function started(patch = null, over = {}) {
  faroState.set("prCare", {});
  const made = world(over);
  await made.care.start({}, CWD, "A1", patch);
  return made;
}

// Who is a bot: GitHub's GraphQL names apps without "[bot]".
{
  for (const bot of ["github-actions[bot]", "dependabot[bot]", "renovate-bot", "snyk-bot", "bot-reviewer", "copilot-pull-request-reviewer", "coderabbitai", "Copilot", "gemini-code-assist", "chatgpt-codex-connector", "github-actions"]) assert.equal(W.isBotAuthor(bot), true, bot);
  for (const human of ["rev", "robert", "abbot", "talbot", "someone", "alice", "bo", "x", ""]) assert.equal(W.isBotAuthor(human), false, `"${human}"`);
  assert.equal(W.COMMENT_WAKE_CAP, 10);
}

// Archived threads never wake: not at the look, and not when the thread is archived between the look and the send.
{
  let { w, care } = await started(null, { archivedAgent: true });
  w.status = status({ threads: [thread("T1", "rev")] });
  await tickIn(care, w);
  assert.deepEqual([w.sent, w.queue, codes(w)], [[], [], []], "an archived thread gets nothing");
  assert.equal(care.view(CWD), null, "and it is not looked after any more");
  assert.ok(w.pushes.some(([t]) => /Stopped looking/.test(t)));

  // Archived after the look read it (the first read is the look's, the next is the send's).
  ({ w, care } = await started(null, { archiveAfterReads: 1 }));
  w.reads = 0;
  w.status = status({ threads: [thread("T1", "rev")] });
  const realError = console.error;
  console.error = () => undefined; // the refused send is logged, and tried again at the next look
  try {
    await tickIn(care, w);
  } finally {
    console.error = realError;
  }
  assert.deepEqual([w.sent, w.queue], [[], []], "the send refuses an archived thread");
  assert.deepEqual(codes(w), [], "and no card claims a wake that did not happen");
  assert.equal(record().commentWakes, 0, "a wake that did not happen is not counted");
  w.archivedAgent = true;
  await tickIn(care, w);
  assert.equal(care.view(CWD), null, "the next look drops the care");
  assert.deepEqual(w.sent, []);
}

// Bots don't wake the thread by default: their comments are kept for its next turn, and the card says so.
{
  const { w, care } = await started();
  w.status = status({ threads: [thread("T1", "coderabbitai"), thread("T2", "github-actions[bot]")] });
  await tickIn(care, w);
  assert.deepEqual(w.sent, [], "nothing is sent");
  assert.deepEqual(w.queue, []);
  assert.deepEqual(codes(w), ["review-comments"]);
  assert.equal(w.cards[0].data.how, "context");
  assert.deepEqual(w.cards[0].data.vars, { n: 13, k: 2 });
  assert.equal(w.agent.metadata["faro.prContext"].items.length, 1, "kept for the next turn");
  assert.equal(record().commentWakes, 0, "no wake, nothing counted");
  // The panel still shows them, and Fix there sends them (that is the fixPr RPC, untouched): the watch's own state keeps them.
  assert.equal(w.meta.at(-1)["faro.prwait"].what, "you", "the thread still waits on you for them");
}

// A person's comment wakes the thread, and takes a bot's comment along in the same message.
{
  const { w, care } = await started();
  w.status = status({ threads: [thread("T1", "coderabbitai", "nit one"), thread("T2", "rev", "rename this")] });
  await tickIn(care, w);
  assert.equal(w.sent.length, 1);
  assert.ok(w.sent[0].includes("nit one") && w.sent[0].includes("rename this"));
  assert.equal(w.cards.at(-1).data.how, "woke");
  assert.equal(record().commentWakes, 1);
  assert.equal(record().wakes, 0, "a comment wake is not a CI fix wake");
}

// A person asking for changes wakes the thread even if only a bot commented in the same look; a standing "changes requested" does not make a bot's comment wake it.
{
  let { w, care } = await started();
  w.status = status({ pr: { review: "CHANGES_REQUESTED" }, threads: [thread("T1", "coderabbitai")] });
  await tickIn(care, w);
  assert.equal(w.sent.length, 1, "new changes requested wakes");
  ({ w, care } = await started());
  w.status = status({ pr: { review: "CHANGES_REQUESTED" } });
  await tickIn(care, w);
  const sentBefore = w.sent.length;
  w.status = status({ pr: { review: "CHANGES_REQUESTED" }, threads: [thread("T9", "copilot-pull-request-reviewer")] });
  await tickIn(care, w);
  assert.equal(w.sent.length, sentBefore, "a bot's new comment on a PR already waiting for changes stays context");
  assert.equal(w.cards.at(-1).data.how, "context");
}

// The timer (when set to react) doesn't wake the thread for a bot's open comment alone.
{
  const { w, care } = await started({ modes: { timer: "react" }, timerMin: 15 });
  w.status = status({ threads: [thread("T1", "coderabbitai")] });
  await tickIn(care, w, 1_000); // the bot's thread arrives (a review event: context)
  const cards = w.cards.length;
  await tickIn(care, w, 16 * 60_000); // the 15-minute timer is due
  assert.deepEqual(w.sent, [], "no wake for a bot's comment");
  assert.equal(w.cards.length, cards + 1);
  assert.equal(w.cards.at(-1).data.code, "timer");
  assert.equal(w.cards.at(-1).data.how, null);
  // A person's comment wakes it (a review event); and with it open, the timer wakes it again.
  w.status = status({ threads: [thread("T1", "coderabbitai"), thread("T2", "rev")] });
  await tickIn(care, w, 1_000);
  assert.equal(w.sent.length, 1, "the person's new comment woke it");
  await tickIn(care, w, 16 * 60_000);
  assert.equal(w.sent.length, 2, "an open comment of a person lets the timer wake it");
  assert.equal(w.cards.at(-1).data.code, "timer");
  assert.equal(w.cards.at(-1).data.how, "woke");
}

// Wakes that only bring comments are capped at 10; after that the thread isn't woken, one push says so, and each comment leaves a card.
{
  const { w, care } = await started();
  const open = [];
  for (let i = 1; i <= 10; i++) {
    open.push(thread(`T${i}`, "rev"));
    w.status = status({ threads: [...open] });
    await tickIn(care, w);
    assert.equal(w.sent.length, i, `wake ${i}`);
  }
  assert.equal(record().commentWakes, 10);
  assert.equal(w.pushes.filter(([t]) => /keeps getting comments/.test(t)).length, 0);
  open.push(thread("T11", "rev"));
  w.status = status({ threads: [...open] });
  await tickIn(care, w);
  assert.equal(w.sent.length, 10, "the 11th comment does not wake it");
  assert.equal(codes(w).at(-1), "comments-capped");
  assert.equal(w.cards.at(-1).data.how, "you");
  assert.deepEqual(w.cards.at(-1).data.vars, { n: 13, k: 10 });
  assert.equal(w.pushes.filter(([t]) => /keeps getting comments/.test(t)).length, 1);
  open.push(thread("T12", "rev"));
  w.status = status({ threads: [...open] });
  await tickIn(care, w);
  assert.equal(w.sent.length, 10);
  assert.equal(codes(w).at(-1), "comments-capped", "each comment past the cap still leaves a card");
  assert.equal(w.pushes.filter(([t]) => /keeps getting comments/.test(t)).length, 1, "but only one push");
  // CI is not under this cap: a red check still wakes it (its own cap is the Watch setting's).
  w.status = status({ pr: { head: "b".repeat(40) }, threads: [...open], checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }] });
  await tickIn(care, w);
  assert.equal(w.sent.length, 11, "CI still wakes it");
  assert.equal(record().wakes, 1);
  // Turning the care off and on again starts the count over.
  await care.stop({}, CWD);
  await care.start({}, CWD, "A1");
  assert.equal(record().commentWakes, 0);
}

// A change you make while a turn's banner waits on GitHub is not written back as it was before.
{
  const { w, care } = await started({ autoMerge: true }, { status: status({ pr: { review: "REVIEW_REQUIRED" } }) });
  assert.equal(record().settings.autoMerge, true);
  let release;
  w.gate = new Promise((r) => (release = r));
  const turn = care.afterTurn({}, { id: "A1", cwd: CWD }); // reads the care, then waits on GitHub
  await new Promise((r) => setImmediate(r));
  await care.set({}, CWD, { timerMin: 60 });
  await care.set({}, CWD, { autoMerge: false });
  release();
  await turn;
  assert.equal(record().settings.autoMerge, false, "the switch you turned off stays off");
  assert.equal(record().settings.timerMin, 60, "and so does the timer you chose");
  assert.ok(record().turnAt, "what the turn did is kept");
  assert.equal(w.meta.at(-1)["faro.prwait"].pr, 13);
  // Ready and approved at the next look: nothing merges, because you said no.
  w.gate = null;
  w.status = status({ pr: { review: "APPROVED" } });
  await tickIn(care, w, 130_000);
  assert.equal(w.merges, 0, "Merge when ready was turned off");
}

// The same for a look: settings changed while it waits on GitHub or on the thread are the ones it merges and saves by.
{
  const { w, care } = await started({ autoMerge: true, archiveOnMerge: true }, { status: status({ pr: { review: "REVIEW_REQUIRED" } }) });
  w.status = status({ pr: { review: "APPROVED" } });
  let release;
  w.gate = new Promise((r) => (release = r));
  const look = care.tick({}, { force: true }); // reads GitHub: green and approved, so it would merge
  await new Promise((r) => setImmediate(r));
  await care.set({}, CWD, { autoMerge: false, timerMin: 120, modes: { ci: "ignore", review: "context", timer: "ignore" } });
  w.now += 130_000;
  release();
  await look;
  assert.equal(w.merges, 0, "the look did not merge by the switch it read before you turned it off");
  assert.deepEqual(record().settings, { modes: { ci: "ignore", review: "context", timer: "ignore" }, timerMin: 120, autoMerge: false, archiveOnMerge: true }, "and it saved your settings, not its copy");
  assert.equal(record().held, null);

  // Archive on merge turned off while the merge is under way: the thread is not archived after it.
  w.gate = null;
  await care.set({}, CWD, { autoMerge: true });
  w.status = status({ pr: { review: "APPROVED" } });
  w.gate = new Promise((r) => (release = r));
  const merging = care.tick({}, { force: true });
  await new Promise((r) => setImmediate(r));
  await care.set({}, CWD, { archiveOnMerge: false });
  release();
  w.now += 130_000;
  await merging;
  assert.equal(w.merges, 1, "it merged (you left that on)");
  assert.equal(record(), undefined, "and with Archive on merge off nothing is left to wait for");
}

// Timer wakes have a cap of their own: nudges about an open comment don't use up the CI fixes a later red check is owed.
{
  const { w, care } = await started({ modes: { ci: "react", review: "react", timer: "react" }, timerMin: 15 });
  w.status = status({ threads: [thread("T1", "rev")] });
  await tickIn(care, w, 1_000); // the comment arrives: a review wake
  assert.equal(w.sent.length, 1);
  for (let i = 1; i <= 2; i++) {
    await tickIn(care, w, 16 * 60_000); // the 15-minute timer is due, the comment is still open
    assert.equal(w.sent.length, 1 + i, `timer wake ${i}`);
  }
  assert.equal(record().wakes, 0, "timer wakes are not CI fix wakes");
  assert.equal(record().timerWakes, 2);
  // The timer's own cap (the same number, 2 here) stops a third nudge, with a card and a push.
  await tickIn(care, w, 16 * 60_000);
  assert.equal(w.sent.length, 3, "a third timer wake is held back");
  assert.equal(codes(w).at(-1), "capped");
  assert.ok(w.pushes.some(([t]) => /still red/.test(t)));
  // The comment is resolved and a new commit really breaks CI: the thread is woken for it.
  w.status = status({ threads: [], pr: { head: "b".repeat(40) }, checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: "CI", url: null }] });
  await tickIn(care, w, 60_000);
  assert.equal(w.sent.length, 4, "a red check still wakes it");
  assert.equal(codes(w).at(-1), "ci-failed");
  assert.equal(record().wakes, 1);
  // A green run starts both counts over.
  w.status = status({ pr: { head: "c".repeat(40) } });
  await tickIn(care, w, 60_000);
  assert.equal(codes(w).at(-1), "ci-passed");
  assert.deepEqual([record().wakes, record().timerWakes], [0, 0]);
}

// A read of the thread that never answers can't hold the care's one queue for ever (a call has 30 s, tests give it 25 ms).
{
  assert.equal(W.CARE_CALL_MS, 30_000);
  const hung = { agents: { ref: () => ({ refresh: () => new Promise(() => undefined), current: () => null }) } };
  const queue = { read: async () => [], add: async () => undefined, remove: async () => undefined };
  const deps = W.careDeps(hung, { push: async () => undefined, wakeCap: () => 3, queue, callMs: 25 });
  await assert.rejects(deps.fix.agent("A1"), /the thread read took more than 25 ms/);
  // And a look that hits it ends (the error is logged), so the next tick runs.
  faroState.set("prCare", {});
  const care = new W.PrCare((paseo) => W.careDeps(paseo, { push: async () => undefined, wakeCap: () => 3, queue, callMs: 25 }));
  const realError = console.error;
  const logged = [];
  console.error = (...a) => void logged.push(a.join(" "));
  try {
    const t0 = Date.now();
    await care.start(hung, CWD, "A1");
    await care.tick(hung, { cwd: CWD, force: true });
    assert.ok(Date.now() - t0 < 5000, "neither call waited for ever");
  } finally {
    console.error = realError;
  }
  assert.ok(logged.some((l) => /the thread read took more than/.test(l)), "the stall is logged");
  assert.ok(care.view(CWD), "the care is still on: a slow read is not a gone thread");
  faroState.set("prCare", {});
}

// ── The whole plugin: createWires registers the PR RPCs, and unloading it disposes the wire ──
{
  const home = await mkdtemp(join(tmpdir(), "faro-pr-wire-plugin-"));
  const before = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanups = null;
  try {
    const h = fakeHost();
    const host = {
      ...h.host,
      registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: {} }), subscribe: () => () => undefined }),
      notifications: { send: async () => ({}) },
    };
    const plugin = await load("/server/main.ts");
    cleanups = plugin.default(host);
    for (const c of PR_RPCS) assert.equal(h.counts.get(c.name), 1, `the plugin registers ${c.name} once`);
    await cleanups();
    cleanups = null;
  } finally {
    if (cleanups) await cleanups();
    if (before === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = before;
    // State and profile stores debounce their writes; let them land before the folder goes.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

console.log("v2-pr-wire: ok");

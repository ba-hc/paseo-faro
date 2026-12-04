import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const T = await load("/shared/turns.ts");
const { isOutageError, outageWho, ownFlow, Outages, CONTINUE_TEXT } = await load("/server/outage.ts");
const { isLimitError, Limits } = await load("/server/limits.ts");
const { recordSwitch, switchWhy } = await load("/server/modellog.ts");
const { goalLine, doneLines, nextLine } = await load("/server/handoff.ts");

// ── What counts as an outage ──
for (const m of [
  '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  "API Error: 500 {\"type\":\"error\",\"error\":{\"type\":\"api_error\",\"message\":\"Internal server error\"}}",
  "503 Service Unavailable",
  "502 Bad Gateway",
  "request to https://api.anthropic.com failed, reason: socket hang up",
  "connect ETIMEDOUT 160.79.104.10:443",
  "getaddrinfo ENOTFOUND api.openai.com",
  "fetch failed",
  "Anthropic's API is overloaded",
]) assert.equal(isOutageError(m), true, m);
for (const m of [
  "",
  null,
  "You've hit your usage limit. Try again at 4:20 PM.",
  "429 Too Many Requests rate limit",
  "AssertionError: expected 3 to equal 4",
  "ReferenceError: x is not defined\n    at foo (/app/a.js:1:2)",
  "The model refused to continue",
  "context length exceeded",
]) assert.equal(isOutageError(m), false, String(m));
assert.equal(isOutageError("429 rate limit overloaded"), false, "a quota error is the limit card's");
assert.equal(isLimitError("429 rate limit overloaded"), true);
assert.equal(outageWho("claude", "claude-opus-5-5"), "Anthropic");
assert.equal(outageWho("codex", "gpt-6"), "OpenAI");
assert.equal(outageWho("opencode", "opencode-go/deepseek-v4-flash"), "DeepSeek");

assert.deepEqual(T.OUTAGE_WAITS, [10, 20, 40, 80, 160, 320]);
assert.equal(T.outageWait(1), 10);
assert.equal(T.outageWait(6), 320);
assert.equal(T.outageWait(7), null);
assert.equal(ownFlow({ labels: { "faro/role": "council" }, metadata: {} }), true, "a council seat fails into its council");
assert.equal(ownFlow({ metadata: { "faro.swarm.id": "s" } }), true);
assert.equal(ownFlow({ background: true, metadata: {} }), true);
assert.equal(ownFlow({ metadata: {} }), false);

// ── The state on the agent ──
assert.equal(T.readOutage({}), null);
assert.equal(T.readOutage({ "faro.outage": { who: 3 } }), null);
const state = T.readOutage({ "faro.outage": { who: "Anthropic", att: 3, max: 6, nextAt: "2026-12-01T10:00:00.000Z", since: "2026-12-01T09:00:00.000Z", state: "waiting", alt: "GPT-6", message: "x" } });
assert.deepEqual(T.outageLine(state), { key: "retrying", who: "Anthropic", att: 3, max: 6 });
assert.equal(T.outageLine({ ...state, state: "down" }).key, "down");
assert.equal(T.readOutage({ "faro.outage": { who: "A", since: "s", state: "weird", att: -4 } }).att, 0, "never trusts a field");

// ── A fake daemon and clock ──
function world(initial) {
  const agents = new Map(Object.entries(initial));
  const log = { sends: [], appended: [], handoffs: [] };
  const handle = (id) => ({
    async refresh() {
      const a = agents.get(id);
      return a ? { agent: { ...a, id, metadata: JSON.parse(JSON.stringify(a.metadata ?? {})) } } : null;
    },
    async setMetadata(patch) {
      const a = agents.get(id);
      a.metadata ??= {};
      for (const [k, v] of Object.entries(patch)) (v === null ? delete a.metadata[k] : (a.metadata[k] = JSON.parse(JSON.stringify(v))));
    },
    async send(text) {
      log.sends.push({ id, text });
    },
    timeline: { append: async (item) => log.appended.push({ id, item }) },
  });
  const paseo = { agents: { ref: handle, list: async () => ({ entries: [...agents].map(([id, agent]) => ({ agent: { ...agent, id } })), pageInfo: { hasMore: false } }) } };
  return { agents, log, paseo };
}
let clock = Date.parse("2026-12-01T10:00:00.000Z");
const timers = [];
const mk = (w, extra = {}) =>
  new Outages({
    values: async () => ({ outage: "retry" }),
    alternative: async () => "GPT-6 Astra",
    handoff: async (_p, agent, automatic) => {
      w.log.handoffs.push({ id: agent.id, automatic });
      return { agentId: "NEW", lane: "GPT-6 Astra" };
    },
    now: () => clock,
    jitter: () => 0,
    setTimer: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    ...extra,
  });
const err = "529 overloaded_error";
const agentOf = (w, id = "A") => ({ id, provider: "claude", model: "claude-opus-5-5", metadata: w.agents.get(id).metadata });

// Retry mode: 10 s, 20 s, 40 s, 80 s, 160 s, 320 s, then it asks.
let w = world({ A: { title: "Build", provider: "claude", model: "claude-opus-5-5", status: "error", metadata: {} } });
let o = mk(w);
const retry = { outage: "retry" };
assert.equal(await o.onFailed(w.paseo, agentOf(w), err, retry), true, "handled quietly: no ping per retry");
let st = T.readOutage(w.agents.get("A").metadata);
assert.deepEqual([st.who, st.att, st.state, st.alt], ["Anthropic", 1, "waiting", "GPT-6 Astra"]);
assert.equal(Date.parse(st.nextAt) - clock, 10_000);
assert.equal(timers.at(-1).ms, 10_000);
assert.equal(w.log.appended.length, 1, "one card for the episode");
assert.equal(w.log.appended[0].item.kind, "faro-outage");
for (let tryNo = 1; tryNo <= 6; tryNo++) {
  clock += 1000;
  w.agents.get("A").lastUserMessageAt = "2026-12-01T08:00:00.000Z";
  const fired = timers.at(-1);
  fired.fn();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(w.log.sends.length, tryNo, `try ${tryNo} sends once`);
  assert.equal(w.log.sends.at(-1).text, CONTINUE_TEXT);
  st = T.readOutage(w.agents.get("A").metadata);
  assert.equal(st.nextAt, null, "the try is under way");
  // The try fails too.
  const handled = await o.onFailed(w.paseo, agentOf(w), err, retry);
  st = T.readOutage(w.agents.get("A").metadata);
  if (tryNo < 6) {
    assert.equal(handled, true);
    assert.equal(st.att, tryNo + 1);
    assert.equal(timers.at(-1).ms, T.OUTAGE_WAITS[tryNo] * 1000, "the wait grows");
  } else {
    assert.equal(handled, false, "after the sixth it is raised as a failure");
    assert.equal(st.state, "down");
    assert.equal(st.att, 6);
    assert.equal(w.log.appended.at(-1).item.data.kind, "down");
  }
}
assert.equal(w.log.appended.length, 2, "the card at the start, one when it gave up");
assert.equal(o.scheduled("A"), false);

// A completed turn clears it and says the vendor is back.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
await o.onFailed(w.paseo, agentOf(w), err, retry);
clock += 11_000;
timers.at(-1).fn();
await new Promise((r) => setTimeout(r, 5));
await o.onCompleted(w.paseo, agentOf(w));
assert.equal(T.readOutage(w.agents.get("A").metadata), null);
assert.equal(w.log.appended.at(-1).item.data.kind, "back");
assert.equal(o.scheduled("A"), false);

// Never retries over you: a message since the failure, or an agent that is working.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
await o.onFailed(w.paseo, agentOf(w), err, retry);
w.agents.get("A").lastUserMessageAt = new Date(clock + 5000).toISOString();
let r = await o.tryNow(w.paseo, "A");
assert.equal(r.sent, false);
assert.equal(w.log.sends.length, 0);
assert.equal(T.readOutage(w.agents.get("A").metadata), null, "you took over: the wait is over");
await o.onFailed(w.paseo, agentOf(w), err, retry);
w.agents.get("A").status = "running";
r = await o.tryNow(w.paseo, "A");
assert.equal(r.sent, false);
assert.equal(w.log.sends.length, 0);

// A turn that you started ends the wait; the one Faro's retry started does not.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
await o.onFailed(w.paseo, agentOf(w), err, retry);
o.turnStarted(w.paseo, agentOf(w));
await new Promise((r2) => setTimeout(r2, 5));
assert.equal(T.readOutage(w.agents.get("A").metadata), null, "you started a turn");
assert.equal(o.scheduled("A"), false);
await o.onFailed(w.paseo, agentOf(w), err, retry);
clock += 11_000;
timers.at(-1).fn();
await new Promise((r2) => setTimeout(r2, 5));
o.turnStarted(w.paseo, agentOf(w));
await new Promise((r2) => setTimeout(r2, 5));
assert.equal(T.readOutage(w.agents.get("A").metadata).att, 1, "its own retry's turn keeps the state");

// Off (the default): a card with buttons, nothing sent, and the failure is raised as before.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
assert.equal(await o.onFailed(w.paseo, agentOf(w), err, { outage: "off" }), false);
assert.equal(T.readOutage(w.agents.get("A").metadata).state, "held");
assert.equal(o.scheduled("A"), false);
assert.equal(w.log.sends.length, 0);
assert.equal(await o.onFailed(w.paseo, agentOf(w), err, null), false, "no settings: off");
assert.equal(w.log.appended.length, 1, "one card per episode");
// Retry now from the card is the one tap that sends.
let acted = await o.act(w.paseo, "A", "retry");
assert.equal(acted.ok, true);
assert.equal(w.log.sends.length, 1);
// Not an outage, or a seat of a council: left to the usual failure.
assert.equal(await o.onFailed(w.paseo, agentOf(w), "AssertionError: nope", retry), false);
w = world({ C: { title: "Seat", provider: "claude", status: "error", labels: { "faro/role": "council" }, metadata: {} } });
o = mk(w);
assert.equal(await o.onFailed(w.paseo, { ...agentOf(w, "C"), labels: { "faro/role": "council" } }, err, retry), false);
assert.equal(w.agents.get("C").metadata["faro.outage"], undefined);

// Hand off at once: the thread continues elsewhere and no failure is raised. Without a vendor, it is held.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
assert.equal(await o.onFailed(w.paseo, agentOf(w), err, { outage: "handoff" }), true);
assert.deepEqual(w.log.handoffs, [{ id: "A", automatic: true }]);
o = mk(w, {
  handoff: async () => {
    throw new Error("No other provider has quota.");
  },
});
assert.equal(await o.onFailed(w.paseo, agentOf(w), err, { outage: "handoff" }), false);
assert.equal(T.readOutage(w.agents.get("A").metadata).state, "held");
acted = await mk(world({})).act(w.paseo, "A", "handoff");
assert.equal(acted.ok, true);
assert.equal(acted.agentId, "NEW");
assert.equal(T.readOutage(w.agents.get("A").metadata), null);

// Cancel stops the automatic tries and holds it for you.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
await o.onFailed(w.paseo, agentOf(w), err, retry);
await o.act(w.paseo, "A", "cancel");
assert.equal(o.scheduled("A"), false);
assert.equal(T.readOutage(w.agents.get("A").metadata).state, "held");

// After a daemon restart the waiting tries are armed again, once.
w = world({
  A: { title: "Build", provider: "claude", status: "error", metadata: { "faro.outage": { who: "Anthropic", att: 2, max: 6, nextAt: new Date(clock + 20_000).toISOString(), since: new Date(clock - 1000).toISOString(), state: "waiting", alt: null, message: "" } } },
  B: { title: "Done", provider: "claude", status: "running", metadata: { "faro.outage": { who: "Anthropic", att: 1, max: 6, nextAt: new Date(clock).toISOString(), since: "2026-12-01T09:00:00.000Z", state: "waiting", alt: null, message: "" } } },
});
o = mk(w);
assert.equal(await o.recover(w.paseo), 1, "one waiting; the other ran again since");
assert.equal(await o.recover(w.paseo), 0, "once");
assert.equal(o.scheduled("A"), true);
assert.equal(w.agents.get("B").metadata["faro.outage"], undefined);
assert.ok(timers.at(-1).ms <= 20_000 && timers.at(-1).ms > 15_000);

// A retry pressed on a card whose state is gone must not message an agent that is still initializing.
w = world({ A: { title: "Build", provider: "claude", status: "initializing", metadata: {} } });
o = mk(w);
let early = await o.act(w.paseo, "A", "retry");
assert.equal(early.ok, false);
assert.equal(w.log.sends.length, 0, "an initializing thread is working");

// Cancel or archive drops the queued try and the mark a restart would re-arm.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
await o.onFailed(w.paseo, agentOf(w), err, retry);
assert.equal(o.scheduled("A"), true);
await o.abandon(w.paseo, agentOf(w));
assert.equal(o.scheduled("A"), false);
assert.equal(T.readOutage(w.agents.get("A").metadata), null, "no retry is left to wake");

// A quota limit and a vendor outage are two resumes over one thread: the later one clears the other.
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: {} } });
o = mk(w);
const lim = new Limits(async () => undefined);
await o.onFailed(w.paseo, agentOf(w), err, retry);
assert.equal(o.scheduled("A"), true);
const wasError = console.error;
console.error = () => undefined;
try {
  await lim.onLimit(w.paseo, agentOf(w), "You've hit your usage limit. Try again at 4:20 PM.", null);
} finally {
  console.error = wasError;
}
assert.equal(o.scheduled("A"), false, "the limit owns the thread now");
assert.equal(T.readOutage(w.agents.get("A").metadata), null, "the outage timer and mark are gone");
// The other order: a quota resume is armed, then an outage failure supersedes it.
await lim.schedule(w.paseo, "A", new Date(clock + 3_600_000).toISOString());
assert.equal(lim.scheduled("A"), true);
await o.onFailed(w.paseo, agentOf(w), err, retry);
assert.equal(lim.scheduled("A"), false, "the outage owns the thread now");
assert.equal(w.agents.get("A").metadata["faro.limit"], undefined, "no quota mark is left to re-arm");
assert.equal(T.readOutage(w.agents.get("A").metadata).state, "waiting");
lim.dispose();
o.dispose();

// After a restart both marks can be on one agent: recovery must leave one timer and one mark.
const bothMarks = {
  "faro.limit": { resumeAt: new Date(clock + 3_600_000).toISOString() },
  "faro.outage": { who: "Anthropic", att: 1, max: 6, nextAt: new Date(clock + 20_000).toISOString(), since: new Date(clock - 1000).toISOString(), state: "waiting", alt: null, message: "" },
};
w = world({ A: { title: "Build", provider: "claude", status: "error", metadata: bothMarks } });
o = mk(w);
const recovering = new Limits(async () => undefined);
await Promise.all([recovering.recover(w.paseo), o.recover(w.paseo)]);
const armed = [recovering.scheduled("A"), o.scheduled("A")].filter(Boolean).length;
assert.equal(armed, 1, "one resume, not two");
const left = T.readOutage(w.agents.get("A").metadata) ? w.agents.get("A").metadata["faro.limit"] : recovering.scheduled("A") ? w.agents.get("A").metadata["faro.outage"] : null;
assert.equal(left, undefined, "the losing module's mark is gone");
recovering.dispose();
o.dispose();

// ── The line on a model change ──
assert.deepEqual(T.rereadOf({ contextWindowUsedTokens: 38_000, contextWindowMaxTokens: 1_000_000 }), { tokens: 38_000, share: 0.038 });
assert.equal(T.rereadOf({}), null);
assert.equal(T.rereadOf({ contextWindowUsedTokens: 5 }).share, null);
w = world({ A: { title: "Build", provider: "claude", metadata: {}, lastUsage: { contextWindowUsedTokens: 60_000, contextWindowMaxTokens: 1_000_000 } } });
assert.equal(await recordSwitch(w.paseo, "A", { from: "Opus 5.5", to: "Sonnet 5.5", why: "you switched" }, { logSwitches: true }, 1000), true);
const line = w.log.appended[0].item;
assert.equal(line.kind, "faro-switch");
assert.deepEqual(line.data.reread, { tokens: 60_000, share: 0.06 });
assert.equal(line.data.why, "you switched");
assert.equal(await recordSwitch(w.paseo, "A", { from: "a", to: "b", why: "w" }, { logSwitches: false }), false, "off: no line");
assert.equal(await recordSwitch(w.paseo, "A", { from: "a", to: "b", why: "w" }, { chatCards: false }), false);
assert.equal(w.log.appended.length, 1);
await recordSwitch(w.paseo, "A", { from: "a", to: "b", why: "w", startTokens: 1800 }, null, 2000);
assert.deepEqual(w.log.appended[1].item.data.reread, { tokens: 1800, share: null }, "a new thread reads its note, not the whole context");
assert.equal(switchWhy("quota", true), "its quota ran out");
assert.equal(switchWhy("outage", false), "you moved it while its vendor was down");
assert.equal(switchWhy("sheet", false), "you handed it off");

// ── The handoff sheet reads what is already there ──
assert.equal(goalLine("  Fix the login bug\non mobile.\n\nSecond paragraph"), "Fix the login bug on mobile.");
assert.equal(goalLine(null), "");
assert.equal(goalLine("x".repeat(400)).length, 300);
const plan = "# Plan\n- [x] Read the code\n- [x] Add the form\n- [ ] Wire the API\n- [ ] Write tests\n";
assert.deepEqual(doneLines(plan, null, null), ["Read the code", "Add the form"]);
assert.equal(nextLine(plan, null), "Wire the API");
const recap = { gist: "Added the form. Validation still missing.", next: "Add validation.", at: "x", agentId: "a" };
assert.deepEqual(doneLines(null, recap, null), ["Added the form.", "Validation still missing."]);
assert.equal(nextLine(plan, recap), "Add validation.", "the agent's own Next line wins");
assert.deepEqual(doneLines(null, null, "# Heading\n\nI changed the router to handle the new path.\nShort\n"), ["I changed the router to handle the new path."]);
assert.deepEqual(doneLines(null, null, null), []);
assert.equal(nextLine(null, null), "");
const sheet = { goal: "Fix login", done: ["Read the code"], next: "Wire it", files: ["a.ts"] };
assert.ok(T.handoffTokens(sheet) > 100 && T.handoffTokens(sheet) < 400);
assert.ok(T.handoffTokens({ ...sheet, files: Array.from({ length: 20 }, (_, i) => `src/some/long/path/file${i}.ts`) }) > T.handoffTokens(sheet));
const prompt = T.handoffPromptFrom({ title: "Fix login", cwd: "/r", ...sheet });
assert.match(prompt, /## Goal\nFix login/);
assert.match(prompt, /## Done so far\n- Read the code/);
assert.match(prompt, /## Read these first\n- a\.ts/);
assert.doesNotMatch(T.handoffPromptFrom({ title: "t", cwd: "/r", goal: "g", done: [], next: "", files: [] }), /## Next|## Done|## Read/);

// ── What the transcript hides ──
const call = (status, detail) => ({ type: "tool_call", status, detail });
assert.equal(T.hidesStep("full", call("completed"), "complete"), false);
assert.equal(T.hidesStep("quiet", call("completed"), "complete"), true, "a passing step");
assert.equal(T.hidesStep("quiet", call("failed"), "complete"), false, "failures always show");
assert.equal(T.hidesStep("quiet", call("completed", { type: "shell", exitCode: 1 }), "complete"), false, "a shell command that exited non-zero is a failure");
assert.equal(T.hidesStep("quiet", call("completed", { type: "shell", exitCode: 0 }), "complete"), true);
assert.equal(T.hidesStep("quiet", call("running"), "streaming"), false, "a running step stays: a row that vanished would look like a stall");
assert.equal(T.hidesStep("zen", call("running"), "streaming"), false);
assert.equal(T.hidesStep("quiet", call("canceled"), "complete"), false, "an interrupted step shows");
assert.equal(T.hidesStep("quiet", { type: "reasoning", status: "completed" }, "complete"), false);
assert.equal(T.hidesStep("zen", { type: "reasoning", status: "completed" }, "complete"), true);
assert.equal(T.hidesStep("zen", { type: "reasoning", status: "loading" }, "streaming"), false, "thinking that is under way stays");
assert.equal(T.hidesStep("zen", { type: "todo" }, "complete"), false);

console.log("ok: turns outage, switch log and handoff");

// The client's daily path, from the second review: the prompt typed for a thread whose agent failed to start, the model
// remembered per host, the Limit and Choices cards, Enter with a mouse, settings saved from a stale render, the fleet
// cache's age, the keyboard cursor in the model picker, a project the sidebar named that this host lacks. Each case
// renders the real screen or card under Node (tests/daily-harness.mjs) and presses what a hand would press.
// Desktop here (a page with a mouse); tests/v2-daily-touch.test.mjs is the same screens on a touch screen.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { component, find, findAll, settle, stubs, texts, theme, toast, world } from "./daily-harness.mjs";

globalThis.document = { hidden: false, hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.matchMedia = () => ({ matches: true });

const { state } = stubs;
const D = await import("../client/data.ts");
const K = await import("../client/kit.tsx");
const P = await import("../client/picker.tsx");
const S = await import("../client/start.ts");
const { setLang } = await import("../client/i18n.ts");
const { ComposeScreen } = await import("../client/compose.tsx");
const { addCards, resetLabel } = await import("../client/cards.tsx");
const { SettingsScreen } = await import("../client/settings.tsx");
const { NeedsRow } = await import("../client/live.tsx");
const { HomeScreen } = await import("../client/home.tsx");
const C = await import("../shared/contracts.ts");
const R = await import("../shared/recap.ts");
const { ROUTE_PRESETS } = await import("../shared/route-presets.ts");

setLang("en");

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────

const model = (id, thinking = ["low", "high"]) => ({ id, label: id, thinking, defaultThinking: "high", isDefault: false, selectable: true });
const provider = (id, models) => ({ provider: id, label: id, status: "ready", enabled: true, models });
const GEMINI = "antigravity/gemini-neon";
const fleetOf = (providers) => ({ providers, quotas: [], fetchedAt: new Date().toISOString() });
const withGemini = fleetOf([provider("claude", [model("claude-opus-5-5")]), provider("antigravity", [model("gemini-neon")])]);
const claudeOnly = fleetOf([provider("claude", [model("claude-opus-5-5")])]);
const gemini = { kind: "lane", key: GEMINI, label: "Gemini Neon", thinking: "high" };

/** Puts a host's fleet in the client's cache the way a real read does. */
async function loadFleet(hostId, fleet) {
  const before = state.answer;
  state.answer = (contract, input) => (contract.name === C.readFleet.name ? Promise.resolve(fleet) : before(contract, input));
  const host = component(() => D.useFleet(hostId));
  host.render({}).refresh(true);
  await settle();
  state.answer = before;
}

const routed = { kind: "build", picks: [{ key: "claude/claude-opus-5-5", label: "Opus 5.5", thinking: "high", reasons: ["best"] }], ranked: [], blocked: [] };
state.answer = (contract) => (contract.name === C.routeTask.name ? routed : contract.name === C.prepareFolder.name ? { path: "/chats", created: false } : undefined);

const navigation = { calls: [], openWorkspace: (o) => void navigation.calls.push(o), openAgent: (o) => void navigation.calls.push(o) };

function reset() {
  D.setPrefs({ mode: "single", models: {}, project: {}, recent: [], worktree: false });
  world.toasts.length = 0;
  world.projects = [];
  world.project = null;
  world.agent = null;
  world.settings = { status: "ready", values: {}, revision: "1", saving: false, saveError: null, save: async () => true };
  navigation.calls.length = 0;
  D.setClient(null);
}

/** The New thread screen with the daemon's create call faked: `fail` says whether it throws, and after the workspace exists. */
function compose({ prompt = "refactor the parser", params = {}, hostId = "host-A", fail = null } = {}) {
  const creates = [];
  world.paseo = {
    workspaces: {
      create: async (o) => {
        creates.push(o);
        if (fail === "before") throw new Error("Daemon is busy");
        o.onEvent?.({ workspaceId: "w1" }); // the workspace exists, and the thread opens
        if (fail === "after") throw new Error("Unknown provider: antigravity/gemini-neon");
        return { id: "w1", agents: { create: async () => ({}) } };
      },
    },
  };
  const screen = component(ComposeScreen);
  const props = { theme, host: { id: hostId }, params: { n: "1", prompt, ...params }, navigation, layout: { compact: false } };
  const view = () => screen.render(props);
  return {
    creates,
    view,
    box: () => find(view(), (e) => e.type === "ui.TextInput").props.value,
    send: () => find(view(), (e) => e.type === K.Btn && e.props.kind === "primary"),
    chips: () => findAll(view(), (e) => e.type === K.Chip).map((e) => e.props.label),
    pressEnter: (extra = {}) => {
      let prevented = false;
      find(view(), (e) => e.type === "ui.TextInput").props.onKeyPress({ nativeEvent: { key: "Enter", ...extra }, preventDefault: () => void (prevented = true) });
      return prevented;
    },
  };
}

// ── 1. A prompt is never lost when the agent fails to start ──────────────────────────────────

test("keepPrompt: back in the box before the thread opened, in the thread's composer after, else only in history", () => {
  const got = [];
  const put = (composerOk) => ({ box: (t) => got.push(["box", t]), composer: (t) => (got.push(["composer", t]), composerOk) });
  assert.equal(S.keepPrompt(false, "p", put(true)), "box");
  assert.deepEqual(got.splice(0), [["box", "p"]], "before the open the composer is not touched");
  assert.equal(S.keepPrompt(true, "p", put(true)), "composer");
  assert.deepEqual(got.splice(0), [["composer", "p"]]);
  assert.equal(S.keepPrompt(true, "p", put(false)), "history");
  assert.deepEqual(got.splice(0), [["composer", "p"]], "tried, and said so");
});

test("a failure after the thread opened puts the prompt in the new workspace's composer and says so", async () => {
  reset();
  const draft = { context: "draft", prompt: "", sets: [], setPrompt(t) { this.sets.push(t); this.prompt = t; } };
  D.setClient({ composers: (sel) => (sel.focused ? [draft] : []) });
  const screen = compose({ fail: "after" });
  await screen.send().props.onPress();
  await settle();
  assert.equal(navigation.calls.length, 1, "the thread opened");
  assert.deepEqual(draft.sets, ["refactor the parser"], "the prompt is in the composer of the workspace that opened");
  assert.equal(screen.box(), "", "the New thread box is gone with the screen: it is not refilled behind it");
  const last = world.toasts.at(-1);
  assert.equal(last.kind, "error");
  assert.match(last.message, /Unknown provider: antigravity\/gemini-neon\. Your prompt is in the new thread's box\./);
});

test("...never over what is already typed there, nor in a running agent's composer: then the toast points at the history", async () => {
  for (const composer of [{ context: "draft", prompt: "something typed", setPrompt: () => assert.fail("overwrote the box") }, { context: "agent", prompt: "", setPrompt: () => assert.fail("wrote into an agent") }, null]) {
    reset();
    D.setClient({ composers: () => (composer ? [composer] : []) });
    const screen = compose({ fail: "after" });
    await screen.send().props.onPress();
    await settle();
    assert.match(world.toasts.at(-1).message, /Your prompt is in history: press ↑ in a new thread\.$/);
  }
  reset();
  D.setClient(null); // no client at all
  const screen = compose({ fail: "after" });
  await screen.send().props.onPress();
  await settle();
  assert.match(world.toasts.at(-1).message, /press ↑/);
});

test("a failure before the thread opened still restores the box, with the plain error", async () => {
  reset();
  D.setClient({ composers: () => assert.fail("the composer is for after the open") });
  const screen = compose({ fail: "before" });
  await screen.send().props.onPress();
  await settle();
  assert.equal(navigation.calls.length, 0);
  assert.equal(screen.box(), "refactor the parser");
  assert.deepEqual(world.toasts.at(-1), { kind: "error", message: "Daemon is busy" });
});

test("the toast about a kept prompt is in Spanish too", async () => {
  reset();
  setLang("es");
  try {
    D.setClient(null);
    const screen = compose({ fail: "after" });
    await screen.send().props.onPress();
    await settle();
    assert.match(world.toasts.at(-1).message, /Tu mensaje está en el historial: pulsa ↑ en un hilo nuevo\.$/);
  } finally {
    setLang("en");
  }
});

// ── 2. The remembered model belongs to a host, and is checked against what the host offers ───

test("usableChoice: Auto stays; a lane the host lists stays; a lane it does not list is Auto; an effort it lacks is the lane's default", () => {
  const lanes = [{ key: "claude/opus", thinkingOptions: ["low", "high"], defaultThinking: "high" }];
  assert.deepEqual(P.usableChoice({ kind: "auto" }, lanes, true), { kind: "auto" });
  const keep = { kind: "lane", key: "claude/opus", label: "Opus", thinking: "low" };
  assert.equal(P.usableChoice(keep, lanes, true), keep);
  assert.deepEqual(P.usableChoice(gemini, lanes, true), { kind: "auto" }, "this host has no Gemini lane");
  assert.deepEqual(P.usableChoice({ ...keep, thinking: "xhigh" }, lanes, true), { ...keep, thinking: "high" });
  assert.deepEqual(P.usableChoice({ ...keep, thinking: null }, lanes, true), { ...keep, thinking: null });
  assert.equal(P.usableChoice(gemini, [], false), gemini, "lanes not known yet: nothing to check against, the choice stays");
});

test("the model is remembered per host: another host starts on Auto", () => {
  reset();
  D.setModelFor("host-A", gemini);
  assert.deepEqual(D.modelFor(D.usePrefs(), "host-A"), gemini);
  assert.deepEqual(D.modelFor(D.usePrefs(), "host-B"), { kind: "auto" });
  D.setModelFor("host-B", { kind: "auto" });
  assert.deepEqual(D.modelFor(D.usePrefs(), "host-A"), gemini, "picking on B leaves A's choice alone");
});

test("New thread: a lane the host lists is used and shown; on a host that does not list it the thread starts on Auto's route", async () => {
  reset();
  await loadFleet("host-A", withGemini);
  await loadFleet("host-B", claudeOnly);
  D.setModelFor("host-A", gemini);

  const onA = compose({ hostId: "host-A" });
  assert.ok(onA.chips().includes("Gemini Neon · high"), onA.chips().join(", "));
  state.asked.clear();
  await onA.send().props.onPress();
  await settle();
  assert.equal(onA.creates[0].agent.config.provider, GEMINI);
  assert.equal(state.asked.has(C.routeTask.name), false, "no route is asked for a model picked by hand");

  reset();
  D.setModelFor("host-A", gemini);
  const onB = compose({ hostId: "host-B" });
  assert.ok(onB.chips().includes("Auto"), onB.chips().join(", "));
  await onB.send().props.onPress();
  await settle();
  assert.equal(onB.creates[0].agent.config.provider, "claude/claude-opus-5-5", "Auto's pick for this host, not the other machine's Gemini");
});

test("New thread: a remembered lane that the spend rule now hides, or that a newer model replaced, is Auto", async () => {
  reset();
  await loadFleet("host-S", fleetOf([provider("opencode", [model("opencode-go/deepseek-v4.1-flash", []), model("opencode/some-paid-model", [])])]));
  const paid = { kind: "lane", key: "opencode/opencode/some-paid-model", label: "Some paid", thinking: null };
  world.settings = { ...world.settings, values: { routeSpend: "any", routeOpencode: "all" } };
  D.setModelFor("host-S", paid);
  assert.ok(compose({ hostId: "host-S" }).chips().includes("Some paid"), "allowed while spend is any");
  world.settings = { ...world.settings, values: { routeSpend: "free", routeOpencode: "all" } };
  assert.ok(compose({ hostId: "host-S" }).chips().includes("Auto"), "free only: the paid lane is not offered, so not used");

  await loadFleet("host-N", fleetOf([provider("claude", [model("claude-opus-5-5"), model("claude-opus-5-4")])]));
  world.settings = { ...world.settings, values: {} };
  D.setModelFor("host-N", { kind: "lane", key: "claude/claude-opus-5-4", label: "claude-opus-5-4", thinking: "high" });
  assert.ok(compose({ hostId: "host-N" }).chips().includes("Auto"), "the picker lists only the newest of a family");
});

test("Home's main agent always starts on Auto, whatever New thread remembered", async () => {
  reset();
  await loadFleet("host-A", withGemini);
  D.setModelFor("host-A", gemini);
  const created = [];
  world.paseo = { workspaces: { create: async (o) => (created.push(o), { id: "w9" }) } };
  const home = component(HomeScreen).render({ theme, host: { id: "host-A" }, navigation, layout: { compact: false } });
  const main = findAll(home, (e) => typeof e.type === "function" && e.type.name === "MainAgent")[0];
  const screen = component(main.type);
  const props = { ...main.props };
  const box = () => find(screen.render(props), (e) => e.type === "ui.TextInput");
  box().props.onChangeText("plan the release");
  state.asked.clear();
  await find(screen.render(props), (e) => e.type === K.Btn && e.props.title === "Send").props.onPress();
  await settle();
  assert.equal(state.asked.has(C.routeTask.name), true, "Auto's route was asked");
  assert.equal(created[0].agent.config.provider, "claude/claude-opus-5-5");
});

// ── 5. Enter sends with a mouse; Shift+Enter and an input method's Enter never do ──────────

test("with a mouse Enter sends, Shift+Enter and an input method's Enter do not, and the hint says so", async () => {
  reset();
  assert.equal(K.enterSends, true);
  const shift = compose();
  assert.equal(shift.pressEnter({ shiftKey: true }), false);
  const ime = compose();
  assert.equal(ime.pressEnter({ isComposing: true }), false);
  await settle();
  assert.equal(shift.creates.length + ime.creates.length, 0);

  const plain = compose();
  assert.equal(plain.pressEnter(), true, "Enter is taken from the box");
  await settle();
  assert.equal(plain.creates.length, 1);
  assert.match(texts(plain.view()), /Enter to send · Shift\+Enter for a new line/);
});

// ── 8. A project the sidebar's + named that this host does not have ──────────────────────────

test("a named project this host lacks: the chip says so, Send is off, nothing starts; another project clears it", async () => {
  reset();
  const here = { id: "p-here", key: "host-A:p-here", hostId: "host-A", kind: "project" };
  world.projects = [here];
  world.project = { displayName: "Here", rootPath: "/work/here", kind: "git", ref: here };
  const gone = compose({ params: { project: "p-elsewhere" } });
  assert.deepEqual(gone.chips().slice(0, 1), ["Project not on this host"]);
  assert.equal(gone.send().props.disabled, true);
  await gone.pressEnter();
  await settle();
  assert.equal(gone.creates.length, 0, "no thread in the fallback project");
  assert.deepEqual(world.toasts.at(-1), { kind: "show", message: "Project not on this host." });

  const found = compose({ params: { project: "p-here" } });
  assert.deepEqual(found.chips().slice(0, 1), ["Here"]);
  assert.equal(found.send().props.disabled, false);
});

// ── 10. Arena routes its own models ──────────────────────────────────────────────────────────

test("Arena hides the model chip: it routes its own models", () => {
  reset();
  const arena = compose({ params: { mode: "arena" } });
  assert.equal(findAll(arena.view(), (e) => e.type === P.ModelPicker).length, 0);
  assert.equal(findAll(compose({ params: { mode: "single" } }).view(), (e) => e.type === P.ModelPicker).length, 1);
});

// ── 3. The Limit card ────────────────────────────────────────────────────────────────────────

const renderers = new Map();
addCards({ addTimelineRenderer: (r) => (renderers.set(r.kind, r), () => undefined) });
const btns = (tree) => findAll(tree, (e) => e.props?.onPress && typeof e.props.label === "string");
const limit = (over = {}) => ({ type: "plugin", kind: "faro-limit", version: 1, data: { agentId: "a1", provider: "claude", message: "m", resetsAt: null, alternative: "GPT-6.2 Sol", autoResume: true, ...over } });

test("Limit card: one action at a time, the buttons off while it is in flight", async () => {
  const calls = [];
  state.answer = (contract, input) => (calls.push(input.action), new Promise(() => undefined));
  const card = component(renderers.get("faro-limit").Component);
  const [handoff, start] = btns(card.render({ theme, item: limit() }));
  start.props.onPress();
  start.props.onPress();
  handoff.props.onPress();
  assert.deepEqual(calls, ["resume"], "a second tap, or the other button, sends nothing");
  assert.deepEqual(btns(card.render({ theme, item: limit() })).map((b) => b.props.disabled), [true, true]);
});

test("Limit card: a refused or failed tap keeps the buttons and shows why; a good answer ends them", async () => {
  state.answer = () => Promise.reject(new Error("No other provider has quota."));
  const card = component(renderers.get("faro-limit").Component);
  btns(card.render({ theme, item: limit() }))[0].props.onPress();
  await settle();
  let tree = card.render({ theme, item: limit() });
  assert.match(texts(tree), /Quota limit · claude\nNo other provider has quota\./, "the card keeps its context and adds the reason");
  assert.deepEqual(btns(tree).map((b) => [b.props.label, b.props.disabled]), [["GPT-6.2 Sol", false], ["Start", false]], "both buttons stay, ready for another try");

  state.answer = async () => ({ ok: true, agentId: "a1", message: "Resumed." });
  btns(tree)[1].props.onPress();
  await settle();
  tree = card.render({ theme, item: limit() });
  assert.equal(texts(tree), "Resumed.");
  assert.equal(btns(tree).length, 0, "answered: no more buttons");
});

test("Limit card: the card's own words and the daemon's answers go through t()", async () => {
  setLang("es");
  try {
    state.answer = async () => ({ ok: true, agentId: "a2", message: "Handoff to Sonnet 5.5." });
    const card = component(renderers.get("faro-limit").Component);
    assert.match(texts(card.render({ theme, item: limit() })), /^Límite de cuota · claude/);
    btns(card.render({ theme, item: limit() }))[0].props.onPress();
    await settle();
    assert.equal(texts(card.render({ theme, item: limit() })), "Traspaso a Sonnet 5.5.");
  } finally {
    setLang("en");
  }
});

test("Limit card: the reset shows its date when it is not today, and nothing for a date that is not one", () => {
  const now = Date.parse("2026-12-05T10:00:00");
  const clock = new Date("2026-12-05T14:30:00").toLocaleString([], { hour: "2-digit", minute: "2-digit" });
  const today = resetLabel(new Date("2026-12-05T14:30:00").toISOString(), now);
  assert.equal(today, `↻ ${clock}`, "today: the time alone, as the device writes it");
  const later = resetLabel(new Date("2026-12-09T14:30:00").toISOString(), now);
  assert.ok(later.startsWith("↻ ") && later.endsWith(clock) && /\b9\b/.test(later), later);
  assert.notEqual(later, today);
  assert.equal(resetLabel("garbage", now), null);
  assert.equal(resetLabel("", now), null);
  assert.equal(resetLabel(null, now), null);
  const tree = component(renderers.get("faro-limit").Component).render({ theme, item: limit({ resetsAt: "garbage" }) });
  assert.equal(texts(tree).includes("↻"), false, "no clock for an invalid date");
});

test("Limit card: a paid hand-off asks for a second tap, and only that tap carries `confirmed`", async () => {
  assert.equal(C.limitAction.input.safeParse({ agentId: "a1", action: "handoff", confirmed: true }).data.confirmed, true);
  const calls = [];
  state.answer = async (contract, input) => {
    calls.push(input);
    return input.confirmed
      ? { ok: true, agentId: "a2", message: "Handoff to GPT-6.2 Sol." }
      : { ok: false, agentId: null, message: "That model bills extra credits. It needs your tap first.", confirm: true };
  };
  const card = component(renderers.get("faro-limit").Component);
  btns(card.render({ theme, item: limit() }))[0].props.onPress();
  await settle();
  let tree = card.render({ theme, item: limit() });
  assert.equal(btns(tree)[0].props.label, "Spend credits: GPT-6.2 Sol", "the hand-off button now says it spends credits");
  assert.match(texts(tree), /It needs your tap first\./);
  btns(tree)[0].props.onPress();
  await settle();
  assert.deepEqual(calls.map((c) => c.confirmed ?? false), [false, true], "the first tap asks, the second confirms");
  tree = card.render({ theme, item: limit() });
  assert.equal(texts(tree), "Handoff to GPT-6.2 Sol.");

  // Start after a refused paid hand-off never carries the confirmation, and a plain error clears the offer.
  calls.length = 0;
  state.answer = async (contract, input) => (calls.push(input), input.action === "handoff" ? { ok: false, agentId: null, message: "That model bills extra credits. It needs your tap first.", confirm: true } : { ok: false, agentId: null, message: "Nothing pending." });
  const again = component(renderers.get("faro-limit").Component);
  btns(again.render({ theme, item: limit() }))[0].props.onPress();
  await settle();
  btns(again.render({ theme, item: limit() }))[1].props.onPress();
  await settle();
  assert.equal(calls[1].action, "resume");
  assert.equal(calls[1].confirmed, undefined);
});

// ── 4. The Choices card and Home's option buttons ────────────────────────────────────────────

const choicesItem = (at) => ({ data: { at, question: "Which?", choices: [{ letter: "A", text: "first", recommended: true }, { letter: "B", text: "second", recommended: false }] } });
const agentWith = (recap) => ({ id: "a1", hostId: "host-A", title: "t", status: "idle", requiresAttention: true, attentionReason: "finished", metadata: recap ? { [R.RECAP_META]: recap } : {}, labels: {}, model: "m", provider: "claude", lastActivityAt: "2026-12-05T08:00:00.000Z", updatedAt: "2026-12-05T08:00:00.000Z", workspaceId: "w1", cwd: "/p", background: false, parentAgentId: null });
const recapAt = (at) => ({ at, agentId: "a1", gist: null, next: null, question: "Which?", choices: [{ letter: "A", text: "first", recommended: true }, { letter: "B", text: "second", recommended: false }], context: null });

test("Choices card: live only while its question is the agent's current one", async () => {
  const Choices = renderers.get("faro-choices").Component;
  const sends = [];
  world.paseo = { agents: { ref: () => ({ send: async (t) => void sends.push(t) }) } };

  // The agent has moved on: its recap now has a newer time (or none).
  for (const recap of [recapAt("2026-12-05T09:00:00.000Z"), null]) {
    world.agent = agentWith(recap);
    const tree = component(Choices).render({ agentId: "a1", item: choicesItem("2026-12-05T08:00:00.000Z"), theme });
    assert.deepEqual(btns(tree).map((b) => b.props.disabled), [true, true]);
    btns(tree)[1].props.onPress();
    await settle();
    assert.deepEqual(sends, [], "a closed question is not answered");
  }

  // Still the question on the table: one tap sends, and a second sends nothing.
  world.agent = agentWith(recapAt("2026-12-05T10:00:00.000Z"));
  const card = component(Choices);
  const item = choicesItem("2026-12-05T10:00:00.000Z");
  btns(card.render({ agentId: "a1", item, theme }))[1].props.onPress();
  btns(card.render({ agentId: "a1", item, theme }))[0].props.onPress();
  await settle();
  assert.deepEqual(sends, ["B"]);
  // Drawn again (a list that remounts its rows): still sent.
  const again = component(Choices).render({ agentId: "a1", item, theme });
  assert.deepEqual(btns(again).map((b) => b.props.disabled), [true, true]);
});

test("Choices card: a send that fails frees the buttons for another try", async () => {
  const Choices = renderers.get("faro-choices").Component;
  world.paseo = { agents: { ref: () => ({ send: async () => Promise.reject(new Error("offline")) }) } };
  world.agent = agentWith(recapAt("2026-12-05T11:00:00.000Z"));
  const card = component(Choices);
  const item = choicesItem("2026-12-05T11:00:00.000Z");
  btns(card.render({ agentId: "a1", item, theme }))[0].props.onPress();
  await settle();
  assert.deepEqual(btns(card.render({ agentId: "a1", item, theme })).map((b) => b.props.disabled), [false, false]);
  assert.deepEqual(btns(component(Choices).render({ agentId: "a1", item, theme })).map((b) => b.props.disabled), [false, false], "and not remembered as sent");
});

test("Home's option buttons stay off after the send resolved, until the agent's recap moves on", async () => {
  const sends = [];
  world.paseo = { agents: { ref: () => ({ send: async (t) => void sends.push(t) }) } };
  world.agent = agentWith(recapAt("2026-12-05T12:00:00.000Z"));
  const row = component(NeedsRow);
  const props = { c: theme.colors, agentRef: { kind: "agent", key: "host-A:a1", hostId: "host-A", id: "a1" }, open: () => undefined };
  const options = () => findAll(row.render(props), (e) => e.type === K.Btn && /^[AB]\./.test(e.props.label ?? ""));
  assert.deepEqual(options().map((b) => b.props.disabled), [false, false]);
  options()[0].props.onPress();
  await settle(); // the send resolved, the recap has not moved
  assert.deepEqual(options().map((b) => b.props.disabled), [true, true], "a second tap would send the answer twice");
  options()[0].props.onPress();
  await settle();
  assert.deepEqual(sends, ["A"]);
  // The keyboard path closes too: a digit picks nothing now.
  row.render(props);
  assert.equal(row.inst.slots.length > 0, true);

  // The agent asks again (a new recap): the buttons are live for the new question.
  world.agent = agentWith(recapAt("2026-12-05T12:30:00.000Z"));
  assert.deepEqual(options().map((b) => b.props.disabled), [false, false]);
});

// ── 6. Settings ──────────────────────────────────────────────────────────────────────────────

function settingsStore(over = {}) {
  const store = {
    values: { autoArchive: false, projectsDir: "", bypassByDefault: false, autoResume: true, guardTurns: true, safetyHolds: true, notifyNeedsYou: true, notifyDone: false, routeSpend: "free", ...over },
    revision: "1",
    saves: [],
  };
  const view = (extra = {}) => ({
    status: "ready",
    values: store.values,
    revision: store.revision,
    saving: false,
    saveError: null,
    save: async (values, revision) => {
      const ok = revision === store.revision;
      store.saves.push({ revision, accepted: ok, values });
      if (ok) {
        store.values = values;
        store.revision = String(Number(store.revision) + 1);
      }
      return ok;
    },
    ...extra,
  });
  return { store, view };
}

test("Settings: a typed field saves with the values and revision of the latest render, so a switch flipped meanwhile survives", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { store, view } = settingsStore();
    world.settings = view();
    const screen = component(SettingsScreen);
    const tree = screen.render({ theme });
    find(tree, (e) => e.type === "ui.SettingsInput").props.onChangeText("~/Code");
    mock.timers.tick(150);
    find(tree, (e) => e.type === "ui.SettingsSwitch" && e.props.label === "Archive finished threads automatically").props.onValueChange(true);
    world.settings = view(); // the app re-rendered with the new revision
    screen.render({ theme });
    mock.timers.tick(500);
    assert.equal(store.saves.length, 2);
    assert.equal(store.saves[1].accepted, true, "the typed folder is not refused for a stale revision");
    assert.equal(store.values.projectsDir, "~/Code");
    assert.equal(store.values.autoArchive, true, "and it did not put the switch back");
  } finally {
    mock.timers.reset();
  }
});

test("Settings: a pause that ends while a write is in flight waits for it; leaving the screen saves what was typed", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { store, view } = settingsStore();
    world.settings = view({ saving: true });
    const screen = component(SettingsScreen);
    screen.render({ theme });
    screen.runEffects();
    find(screen.render({ theme }), (e) => e.type === "ui.SettingsInput").props.onChangeText("~/A");
    mock.timers.tick(500);
    assert.equal(store.saves.length, 0, "the revision is about to change: not yet");
    world.settings = view({ saving: false });
    screen.render({ theme });
    mock.timers.tick(250);
    assert.equal(store.saves.length, 1);
    assert.equal(store.values.projectsDir, "~/A");

    find(screen.render({ theme }), (e) => e.type === "ui.SettingsInput").props.onChangeText("~/B");
    world.settings = view();
    screen.render({ theme });
    screen.unmount(); // closed before the pause ended
    assert.equal(store.values.projectsDir, "~/B");
  } finally {
    mock.timers.reset();
  }
});

test("Settings: a save that failed is shown", () => {
  const { view } = settingsStore();
  world.settings = view({ saveError: "Settings changed elsewhere" });
  const tree = component(SettingsScreen).render({ theme });
  assert.match(texts(tree), /Couldn't save: Settings changed elsewhere/);
  world.settings = view();
  assert.doesNotMatch(texts(component(SettingsScreen).render({ theme })), /Couldn't save/);
});

// ── 10. A preset keeps the spend rule you set; its hint is in your language ──────────────────

test("Settings: picking a preset leaves 'Free models only' as it was", () => {
  for (const spend of ["free", "cheap", "any"]) {
    const { store, view } = settingsStore({ routeSpend: spend });
    world.settings = view();
    const select = find(component(SettingsScreen).render({ theme }), (e) => e.type === "ui.SettingsSelect" && e.props.label === "Routing preset");
    for (const preset of ["all-subs", "balanced", "neon-opus", "save-claude", "no-claude-delegates", "quality-first", "go-fast"]) {
      store.values = { ...store.values, routeSpend: spend };
      store.revision = String(Number(store.revision) + 1);
      world.settings = view();
      find(component(SettingsScreen).render({ theme }), (e) => e.type === "ui.SettingsSelect" && e.props.label === "Routing preset").props.onValueChange(preset);
      assert.equal(store.saves.at(-1).values.routeSpend, spend, `${preset} left routeSpend ${spend} alone`);
    }
    assert.ok(select);
  }
});

test("Settings: the menu offers four presets, plus the one you run under its own name; spend reads back 'any'", () => {
  const options = (values) => {
    const { view } = settingsStore(values);
    world.settings = view();
    const tree = component(SettingsScreen).render({ theme });
    return {
      presets: find(tree, (e) => e.type === "ui.SettingsSelect" && e.props.label === "Routing preset").props.options.map((o) => o.value),
      spend: find(tree, (e) => e.type === "ui.SettingsSelect" && e.props.label === "Spend on OpenCode").props.value,
    };
  };
  assert.deepEqual(options(ROUTE_PRESETS[0].patch).presets, ["all-subs", "neon-opus", "save-claude", "quality-first"]);
  const goFast = ROUTE_PRESETS.find((p) => p.id === "go-fast");
  assert.deepEqual(options(goFast.patch).presets, ["all-subs", "neon-opus", "save-claude", "quality-first", "go-fast"], "a hidden preset you run is still named");
  assert.equal(options({ routeSpend: "any" }).spend, "any", "not shown as 'Free and cheap'");
});

test("Settings: the preset hint goes through t() (Spanish)", () => {
  setLang("es");
  try {
    const { view } = settingsStore(ROUTE_PRESETS[0].patch);
    world.settings = view();
    const select = find(component(SettingsScreen).render({ theme }), (e) => e.type === "ui.SettingsSelect" && e.props.label === "Preset de routing");
    assert.ok(select, "the label is Spanish too");
    assert.notEqual(select.props.hint, ROUTE_PRESETS[0].hint, "not the English text");
    assert.match(select.props.hint, /planifica/);
  } finally {
    setLang("en");
  }
});

// ── 9. The fleet cache is as old as the numbers in it ────────────────────────────────────────

test("the fleet cache counts from the snapshot's own time: numbers the daemon kept for 14 minutes are not fresh", async () => {
  const realNow = Date.now;
  let now = Date.parse("2026-12-05T10:00:00Z");
  Date.now = () => now;
  try {
    const calls = [];
    state.answer = async (contract) => {
      assert.equal(contract.name, C.readFleet.name);
      calls.push(now);
      now += 300; // the usage read takes 300 ms
      return { providers: [], quotas: [], fetchedAt: new Date(now - 14 * 60_000).toISOString() };
    };
    const host = component(() => D.useFleet("host-stale"));
    host.render({}).refresh(false);
    await settle();
    assert.equal(calls.length, 1);
    now += 30_000;
    host.render({}).refresh(false);
    await settle();
    assert.equal(calls.length, 2, "30 s later the 14-minute-old numbers are asked for again");
  } finally {
    Date.now = realNow;
  }
});

test("a fresh snapshot is kept for the minute, and Home's 60 s tick lands after it ends (59.7 s is old enough)", async () => {
  const realNow = Date.now;
  let now = Date.parse("2026-12-05T10:00:00Z");
  Date.now = () => now;
  try {
    const calls = [];
    // No snapshot time (an older daemon): counted from when the answer arrived.
    state.answer = async () => {
      calls.push(now);
      now += 300;
      return { providers: [], quotas: [] };
    };
    const host = component(() => D.useFleet("host-fresh"));
    host.render({}).refresh(false);
    await settle();
    const t0 = calls[0];
    now = t0 + 20_000;
    host.render({}).refresh(false);
    await settle();
    assert.equal(calls.length, 1, "20 s: still fresh");
    now = t0 + 60_000; // Home's interval tick: 59.7 s after the answer
    host.render({}).refresh(false);
    await settle();
    assert.equal(calls.length, 2, "the tick is not skipped");

    // An answer stamped in the future (a daemon clock ahead of ours) never counts as newer than now.
    state.answer = async () => ({ providers: [], quotas: [], fetchedAt: new Date(now + 10 * 60_000).toISOString() });
    now += 60_000;
    host.render({}).refresh(false);
    await settle();
    now += 61_000;
    host.render({}).refresh(false);
    await settle();
    assert.equal(calls.length, 2);
  } finally {
    Date.now = realNow;
  }
});

// ── 7. The model picker keeps its keyboard cursor in view ────────────────────────────────────

test("the picker scrolls the row under the arrow cursor into view", async () => {
  reset();
  await loadFleet("host-P", fleetOf([provider("claude", [model("claude-opus-5-5"), model("claude-sonnet-5-5")]), provider("antigravity", [model("gemini-neon")])]));
  const picker = P.ModelPicker({ c: theme.colors, hostId: "host-P", open: true, onClose: () => undefined, value: { kind: "auto" }, onChange: () => undefined, autoHint: null });
  const body = find(picker, (e) => typeof e.type === "function" && e.type.name === "PickerBody");
  const screen = component(body.type);
  const scrolled = [];
  const render = () => screen.render(body.props);
  /** The row wrapper that holds the ref: the one the cursor is on. */
  const cursorRow = (tree) => find(tree, (e) => e.type === "View" && e.props.ref);
  const rowLabel = (row) => row.props.children.props.label;

  let tree = render();
  const first = cursorRow(tree);
  assert.ok(first, "the row under the cursor holds the ref");
  first.props.ref.current = { scrollIntoView: (o) => scrolled.push(["auto", o]) };
  screen.runEffects();
  assert.deepEqual(scrolled.at(-1), ["auto", { block: "nearest" }]);

  find(tree, (e) => e.type === "ui.TextInput").props.onKeyPress({ nativeEvent: { key: "ArrowDown" }, preventDefault() {} });
  tree = render();
  const second = cursorRow(tree);
  assert.notEqual(rowLabel(second), "Auto");
  second.props.ref.current = { scrollIntoView: (o) => scrolled.push([rowLabel(second), o]) };
  screen.runEffects();
  assert.deepEqual(scrolled.at(-1), [rowLabel(second), { block: "nearest" }], "the next row is brought into view");
  assert.equal(scrolled.length, 2);
});

test("the picker stays open on a model with levels, closes on a level, and says when a model has none (2.0.4)", async () => {
  reset();
  await loadFleet("host-L", fleetOf([provider("claude", [model("claude-opus-5-5", ["low", "medium", "high"])]), provider("antigravity", [model("gemini-orchestrator-neon", [])])]));
  let closed = 0;
  const changes = [];
  let value = { kind: "auto" };
  const picker = P.ModelPicker({ c: theme.colors, hostId: "host-L", open: true, onClose: () => closed++, value, onChange: (m) => changes.push(m), autoHint: null });
  const body = find(picker, (e) => typeof e.type === "function" && e.type.name === "PickerBody");
  const screen = component(body.type);
  const render = (props = body.props) => screen.render(props);

  let tree = render();
  const rows = () => findAll(tree, (e) => e.props && typeof e.props.onPress === "function" && "selected" in e.props && typeof e.props.label === "string");
  const opus = rows().find((e) => /opus/i.test(e.props.label));
  assert.ok(opus, `Opus is listed among ${rows().map((e) => e.props.label).join(", ")}`);
  opus.props.onPress();
  assert.equal(closed, 0, "a model with levels keeps the picker open");
  assert.equal(changes.at(-1).key, "claude/claude-opus-5-5");

  value = changes.at(-1);
  tree = render({ ...body.props, value });
  assert.match(String(texts(tree)), /Thinking/, "the levels have a heading naming the model");
  const medium = find(tree, (e) => e.props && e.props.label === "medium" && "on" in e.props && typeof e.props.onPress === "function");
  assert.ok(medium, "each level is a button");
  medium.props.onPress();
  assert.equal(closed, 1, "a level picks and closes");
  assert.equal(changes.at(-1).thinking, "medium");

  // A model with no levels picks and closes at once, and says why there is nothing to choose.
  tree = render({ ...body.props, value: { kind: "auto" } });
  const neon = rows().find((e) => /neon/i.test(e.props.label));
  assert.ok(neon, "the Neon orchestrator is listed");
  neon.props.onHover?.(true);
  tree = render({ ...body.props, value: { kind: "auto" } });
  assert.match(String(texts(tree)), /no thinking levels/, "the picker says the model has no levels");
  neon.props.onPress();
  assert.equal(closed, 2);
});

// ── The outage card: Retry now and Another model, while the outage lasts ─────────────────────────

test("Outage card: two buttons while the agent carries the outage, one action at a time, none once it is over", async () => {
  const Tn = await import("../shared/turns.ts");
  const Outage = renderers.get(Tn.OUTAGE_KIND).Component;
  const down = { type: "plugin", kind: Tn.OUTAGE_KIND, version: 1, data: { at: "2026-12-05T08:00:00.000Z", kind: "down" } };
  const outage = { who: "Anthropic", att: 2, max: 5, nextAt: null, since: "2026-12-05T08:00:00.000Z", state: "down" };

  // Over (the daemon cleared the mark): the card is a line with no buttons.
  world.agent = { ...agentWith(null), metadata: {} };
  assert.equal(btns(component(Outage).render({ agentId: "a1", item: down, theme })).length, 0);

  // Still down: Retry now and Another model; a second tap while one runs sends nothing.
  world.agent = { ...agentWith(null), metadata: { [Tn.OUTAGE_META]: outage } };
  const calls = [];
  state.answer = (contract, input) => (calls.push(input.action), new Promise(() => undefined));
  const card = component(Outage);
  const [retry, other] = btns(card.render({ agentId: "a1", item: down, theme }));
  assert.deepEqual([retry.props.label, other.props.label], ["Retry now", "Another model"]);
  retry.props.onPress();
  other.props.onPress();
  assert.deepEqual(calls, ["retry"]);

  // A hand-off's answer is said in the app's language, and ends the buttons.
  setLang("es");
  try {
    state.answer = async () => ({ ok: true, message: "Continued on Sonnet 5.5.", agentId: "a2" });
    const next = component(Outage);
    btns(next.render({ agentId: "a1", item: down, theme }))[1].props.onPress();
    await settle();
    const tree = next.render({ agentId: "a1", item: down, theme });
    assert.equal(texts(tree), "Continúa en Sonnet 5.5.");
    assert.equal(btns(tree).length, 0);
  } finally {
    setLang("en");
  }
});

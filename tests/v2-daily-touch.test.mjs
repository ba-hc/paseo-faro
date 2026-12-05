// The daily screens on a touch device with a browser (a tablet): a page, but no pointer that hovers. Enter is a new line
// in the New thread box and in Home's main agent box, the Send button sends, and the "Enter to send" hint is not shown.
// tests/v2-daily-client.test.mjs is the same screens with a mouse. Separate file: what hovers is decided once, when
// client/kit.tsx loads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { component, find, findAll, settle, stubs, texts, theme, world } from "./daily-harness.mjs";

globalThis.document = { hidden: false, hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
// No matchMedia: nothing here can hover.

const K = await import("../client/kit.tsx");
const D = await import("../client/data.ts");
const { ComposeScreen } = await import("../client/compose.tsx");
const { HomeScreen } = await import("../client/home.tsx");
const C = await import("../shared/contracts.ts");

const routed = { kind: "build", picks: [{ key: "claude/claude-opus-5-5", label: "Opus 5.5", thinking: "high", reasons: ["best"] }], ranked: [], blocked: [] };
stubs.state.answer = (contract) => (contract.name === C.routeTask.name ? routed : contract.name === C.prepareFolder.name ? { path: "/chats", created: false } : undefined);

const enter = (props) => {
  let prevented = false;
  props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: () => void (prevented = true) });
  return prevented;
};

test("touch: Enter is a new line in the New thread box, the Send button sends, and no hint promises Enter", async () => {
  assert.equal(K.enterSends, false);
  D.setPrefs({ mode: "single", models: {}, project: {}, recent: [], worktree: false });
  const creates = [];
  world.paseo = { workspaces: { create: async (o) => (creates.push(o), { id: "w1", agents: { create: async () => ({}) } }) } };
  const screen = component(ComposeScreen);
  const props = { theme, host: { id: "host-A" }, params: { n: "1", prompt: "line one" }, navigation: { openWorkspace() {}, openAgent() {} }, layout: { compact: true } };
  const view = () => screen.render(props);

  assert.equal(enter(find(view(), (e) => e.type === "ui.TextInput").props), false, "Enter is left to the text field: a new line");
  await settle();
  assert.equal(creates.length, 0);

  assert.doesNotMatch(texts(view()), /Enter to send/, "the hint is for a keyboard");
  assert.match(texts(view()), /One agent, no extras/, "the mode's own hint stays");

  await find(view(), (e) => e.type === K.Btn && e.props.kind === "primary").props.onPress();
  await settle();
  assert.equal(creates.length, 1, "the Send button sends");
});

test("touch: Enter is a new line in Home's main agent box, the Send button sends", async () => {
  const created = [];
  world.paseo = { workspaces: { create: async (o) => (created.push(o), { id: "w9" }) } };
  const home = component(HomeScreen).render({ theme, host: { id: "host-A" }, navigation: {}, layout: { compact: true } });
  const main = findAll(home, (e) => typeof e.type === "function" && e.type.name === "MainAgent")[0];
  const screen = component(main.type);
  const box = () => find(screen.render(main.props), (e) => e.type === "ui.TextInput");
  box().props.onChangeText("plan the release");
  assert.equal(enter(box().props), false);
  await settle();
  assert.equal(created.length, 0, "Enter did not send");
  await find(screen.render(main.props), (e) => e.type === K.Btn && e.props.kind === "primary").props.onPress();
  await settle();
  assert.equal(created.length, 1, "the Send button did");
});

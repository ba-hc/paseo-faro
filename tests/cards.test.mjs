// The Changes and Checks tabs' cards, rendered under Node (tests/cards-stubs.mjs) with answers made up from each
// RPC's own output schema: every field filled, two items per list, both ends of every enum and union, nullables filled
// and empty, everything folded and everything open. Nothing may throw, show text outside a <Text>, or make a list
// whose items have no key or share one. A typecheck can't see any of these; Paseo shows a blank panel for the first.
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./cards-loader.mjs", import.meta.url);
const { state, render, h, madeUp } = await import("./cards-stubs.mjs");

const colors = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? (/^foreground/.test(k) ? "#e5e5e5" : "#1a1a1a") : undefined) });
const deepSet = (o, key, value) => {
  if (Array.isArray(o)) o.forEach((x) => deepSet(x, key, value));
  else if (o && typeof o === "object") for (const k of Object.keys(o)) k === key ? (o[k] = value) : deepSet(o[k], key, value);
  return o;
};

/** [component, module, extra props, what to change in a made-up answer so the card has something to show]. */
const CARDS = [
  ["TwiceCard", "twice", { agentId: "a1" }],
  ["EnvsCard", "envs", { agentId: "a1" }],
  ["StackCard", "stack", {}, (d, v) => ({ ...d, enabled: true, status: v ? "toobig" : "stack" })],
  ["BenchSection", "bench", { workspaceId: "w1", agentId: "a1" }],
  ["BreakingCard", "breaking", { agentId: "a1" }],
  ["HouseCard", "house", { agentId: "a1" }],
  ["FragileCard", "fragile", { agentId: "a1" }],
  ["SizeSection", "size", { workspaceId: "w1", agentId: "a1" }],
  ["BootSection", "boot", { workspaceId: "w1", agentId: "a1" }],
  ["CoverageSection", "coverage", { workspaceId: "w1", agentId: "a1" }],
  ["ProblemsSection", "problems", { workspaceId: "w1", agentId: "a1" }],
  ["AffectedSection", "affected", { workspaceId: "w1", agentId: "a1" }],
  ["RippleCard", "ripple", { agentId: "a1" }],
  ["RadarCard", "radar", { workspaceId: "w1" }, (d) => ({ ...deepSet(d, "workspaceId", "w1"), enabled: true })],
  ["LabSection", "lab", { workspaceId: "w1", agentId: "a1" }],
];

for (const [name, file, extra, tweak] of CARDS) {
  test(`${name} renders every made-up answer`, async () => {
    const mod = await import(`../client/${file}.tsx`);
    const Card = mod[name];
    assert.equal(typeof Card, "function", `${name} is exported from client/${file}.tsx`);
    for (const variant of [0, 1]) {
      for (const open of [false, true]) {
        const unfit = [];
        state.open = open;
        state.asked = new Set();
        state.answer = (contract) => {
          let answer = madeUp(contract.output, variant);
          if (tweak) answer = tweak(answer, variant);
          const parsed = contract.output.safeParse(answer);
          if (!parsed.success) unfit.push(`${contract.name}: ${parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
          return parsed.success ? parsed.data : answer;
        };
        const how = `${name}, variant ${variant}${open ? ", everything open" : ""}`;
        let out;
        try {
          out = render(h(Card, { c: colors, cwd: "/repo", hostId: "h1", ...extra }));
        } catch (error) {
          assert.fail(`${how}: ${error.message}${error.where ? ` (in ${error.where})` : ""}`);
        }
        assert.deepEqual(unfit, [], `${how}: a made-up answer that doesn't fit its schema`);
        assert.ok(state.asked.size > 0, `${how}: asked the daemon for nothing`);
        assert.deepEqual(out.problems, [], `${how}: what React Native would complain about`);
        if (variant === 0) assert.ok(out.views > 0 && out.text.length > 0, `${how}: showed nothing`);
      }
    }
  });
}

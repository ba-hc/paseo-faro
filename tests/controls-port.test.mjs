// 1.12 controls port: the pure looks behind Button, Chip, Switch, Segmented and the status pill
// (client/ui.tsx), the plan card's state (client/timeline.tsx), and the Overview panel's ship and
// trust steps (client/panel.tsx). A .tsx file can't load in Node, so each marked block is cut out,
// its types stripped, and run against tokens.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tokensUrl = pathToFileURL(`${root}client/tokens.ts`).href;

/** The text between two marker comments, run as a module that can import tokens.ts. */
async function block(file, start, end) {
  const src = readFileSync(`${root}${file}`, "utf8");
  const from = src.indexOf(start);
  const to = src.indexOf(end);
  assert.ok(from >= 0 && to > from, `${file}: markers "${start}" … "${end}"`);
  const body = stripTypeScriptTypes(src.slice(from, to));
  const code = `import { R, alpha, channels, inkOn, isLight, neutral } from ${JSON.stringify(tokensUrl)};\n${body}`;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

const ui = await block("client/ui/looks.ts", "// ── Control looks", "// ── End of control looks");
const plan = await block("client/timeline.tsx", "// ── Plan state", "// ── End of plan state");
const panel = await block("client/panel.tsx", "// ── Panel steps", "// ── End of panel steps");

const base = {
  foreground: "#1A1A1A",
  foregroundMuted: "#6B6B6B",
  accent: "#C2456A",
  accentForeground: "#FFFFFF",
  border: "#E5E5E5",
  statusSuccess: "#2E9E5B",
  statusWarning: "#C98A1A",
  statusDanger: "#D64545",
};
const light = { ...base, surface0: "#FFFFFF", surface1: "#F7F7F7", surface2: "#F0F0F0" };
const dark = { ...base, foreground: "#F2F2F2", foregroundMuted: "#A0A0A0", surface0: "#111111", surface1: "#1A1A1A", surface2: "#222222" };

test("button sizes follow the prototype: 30, 26 and 22 px pills", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(ui.BUTTON_SIZE).map(([k, v]) => [k, v.height])),
    { md: 30, sm: 26, xs: 22 },
  );
  // A big pill gives a little more under the finger than a small one.
  assert.ok(ui.BUTTON_SIZE.md.press < ui.BUTTON_SIZE.sm.press);
  assert.equal(ui.BUTTON_SIZE.sm.press, ui.BUTTON_SIZE.xs.press);
});

test("button looks: each variant has its own fill, hover changes it, armed turns red", () => {
  for (const c of [light, dark]) {
    const fills = ["primary", "accent", "secondary", "ghost", "danger"].map((v) => ui.buttonLook(c, v).fill);
    assert.equal(new Set(fills).size, 5, "five distinct resting fills");
    for (const v of ["primary", "accent", "secondary", "ghost", "danger"]) {
      assert.notEqual(ui.buttonLook(c, v, true).fill, ui.buttonLook(c, v, false).fill, `${v} hover moves its fill`);
    }
    assert.equal(ui.buttonLook(c, "secondary", false, true).fill, c.statusDanger);
    assert.equal(ui.buttonLook(c, "ghost").fill, "transparent");
    assert.equal(ui.buttonLook(c, "primary").fill, c.foreground);
    assert.equal(ui.buttonLook(c, "accent").ink, c.accentForeground);
  }
});

test("chip looks: on is accent, flat is bare until hovered, plain is neutral", () => {
  assert.equal(ui.chipLook(light, { active: true }).ink, light.accent);
  assert.equal(ui.chipLook(light, { flat: true }).fill, "transparent");
  assert.notEqual(ui.chipLook(light, { flat: true, hovered: true }).fill, "transparent");
  const h = ui.hv(light);
  assert.equal(ui.chipLook(light, {}).fill, h.rest);
  assert.equal(ui.chipLook(light, { hovered: true }).fill, h.hover);
});

test("neutral control fills grow with emphasis, and the thumb is white in light mode", () => {
  for (const c of [light, dark]) {
    const h = ui.hv(c);
    const share = (x) => Number(/,\s*([\d.]+)\)$/.exec(x)?.[1]);
    assert.ok(share(h.rest) < share(h.hover) && share(h.hover) < share(h.track) && share(h.track) < share(h.trackHover));
  }
  assert.equal(ui.hv(light).thumb, "#FFFFFF");
  assert.notEqual(ui.hv(dark).thumb, "#FFFFFF");
});

test("soft fills: amber and red at their own strengths", () => {
  assert.notEqual(ui.soft(light, light.statusWarning), ui.soft(light, light.statusDanger));
  assert.match(ui.soft(light, light.statusSuccess), /0\.1\)$/);
  assert.match(ui.soft(dark, dark.statusSuccess), /0\.12\)$/);
});

test("blend mixes in rgb, ends included", () => {
  assert.equal(ui.blend("#000000", "#FFFFFF", 0), "rgb(255, 255, 255)");
  assert.equal(ui.blend("#000000", "#FFFFFF", 1), "rgb(0, 0, 0)");
  assert.equal(ui.blend("#000000", "#FFFFFF", 0.5), "rgb(128, 128, 128)");
});

test("status pills: needs amber, failed red, done green, working neutral with a hairline", () => {
  assert.equal(ui.pillKind("needs"), "needs");
  assert.equal(ui.pillKind("needs", true), "failed");
  assert.equal(ui.pillKind("running"), "working");
  assert.equal(ui.pillKind("rest"), "done");
  assert.equal(ui.pillLook(light, "needs").ink, light.statusWarning);
  assert.equal(ui.pillLook(light, "failed").ink, light.statusDanger);
  assert.equal(ui.pillLook(light, "done").ink, light.statusSuccess);
  assert.ok(ui.pillLook(light, "working").ring);
});

test("switch thumb: 2 px from either edge of the 40 px track, wider while held", () => {
  assert.deepEqual(ui.switchThumb(false, false), { x: 2, width: 22 });
  assert.deepEqual(ui.switchThumb(true, false), { x: 16, width: 22 });
  assert.deepEqual(ui.switchThumb(false, true), { x: 2, width: 26 });
  // Held on, it grows toward the left so its right edge stays put.
  assert.deepEqual(ui.switchThumb(true, true), { x: 12, width: 26 });
});

test("segmented separators only sit between two quiet segments", () => {
  assert.deepEqual(ui.separators(3, 0), [false, false, true]);
  assert.deepEqual(ui.separators(3, 1), [false, false, false]);
  assert.deepEqual(ui.separators(4, 3), [false, true, true, false]);
  assert.deepEqual(ui.separators(3, -1), [false, true, true]);
});

test("plan state counts steps and finds the one under way", () => {
  assert.deepEqual(plan.planState([]), { done: 0, total: 0, finished: false, now: -1 });
  assert.deepEqual(
    plan.planState([{ status: "completed" }, { status: "in_progress" }, { status: "pending" }]),
    { done: 1, total: 3, finished: false, now: 1 },
  );
  assert.equal(plan.planState([{ status: "completed" }, { status: "completed" }]).finished, true);
});

test("ship step: commit while dirty, a PR once clean and ahead, nothing otherwise", () => {
  const s = (o) => panel.shipStep({ isRepo: true, files: 0, ahead: 0, lead: true, commitWithLead: false, ...o });
  assert.deepEqual(s({ files: 3 }), { kind: "commit", files: 3 });
  assert.deepEqual(s({ files: 3, ahead: 2 }), { kind: "commit", files: 3 });
  assert.deepEqual(s({ ahead: 2 }), { kind: "pr", ahead: 2 });
  assert.equal(s({}), null);
  assert.equal(s({ isRepo: false, files: 3 }), null);
  // Commit through the main agent needs one; a PR always does.
  assert.equal(s({ files: 3, lead: false, commitWithLead: true }), null);
  assert.deepEqual(s({ files: 3, lead: false }), { kind: "commit", files: 3 });
  assert.equal(s({ ahead: 2, lead: false }), null);
});

test("trust state: a pass counts only if it came after the last turn began", () => {
  const at = "2026-12-01T10:00:00.000Z";
  assert.deepEqual(panel.trustState(null, null), { kind: "none", command: null, at: null });
  assert.equal(panel.trustState({ ok: true }, null).kind, "none");
  assert.deepEqual(panel.trustState({ ok: true, command: "npm test", at }, null), { kind: "ok", command: "npm test", at });
  assert.equal(panel.trustState({ ok: true, command: "npm test", at }, "2026-12-01T09:00:00.000Z").kind, "ok");
  assert.equal(panel.trustState({ ok: true, command: "npm test", at }, "2026-12-01T11:00:00.000Z").kind, "stale");
  assert.equal(panel.trustState({ ok: false, command: "npm test", at }, null).kind, "failed");
  assert.equal(panel.trustState({ ok: "yes", at }, null).kind, "failed");
  assert.equal(panel.trustState({ ok: true, command: "", at }, null).command, null);
});

test("the shared Card carries the cursor-light mark, and the live plan card the beam mark", () => {
  const src = readFileSync(`${root}client/ui/glass.tsx`, "utf8");
  const card = src.slice(src.indexOf("export function Card("));
  assert.match(card.slice(0, 4000), /dataAttr\("data-faro-glow", ""\)/);
  const timeline = readFileSync(`${root}client/timeline.tsx`, "utf8");
  assert.match(timeline, /dataAttr\("data-faro-beam", ""\)/);
  assert.match(timeline, /data-faro-shimmer/);
});

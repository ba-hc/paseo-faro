// 1.25 Swimlane UI (client/mission/Swimlane.tsx) and the panel's pre-ship rigor strip (client/panel/widgets.tsx):
// the bar math stays inside [0%, 100%], the components render with React Native primitives only, every new
// useQuery sets staleTime, and every new string has its Spanish. JSX loads through tests/cards-loader.mjs.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

register("./cards-loader.mjs", import.meta.url);
const stubs = await import("./cards-stubs.mjs");
const S = await import("../client/mission/Swimlane.tsx");
const W = await import("../client/panel/widgets.tsx");
const P = await import("../shared/pstack.ts");

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const src = (rel) => readFileSync(`${root}/${rel}`, "utf8").replace(/\r\n/g, "\n");

const FILES = ["client/mission/Swimlane.tsx", "client/mission/swimlane-parts.tsx", "client/mission/swimlane-math.ts", "client/mission/body.tsx", "client/mission/header.tsx", "client/mission/screen.tsx", "client/mission/use-mission-data.ts", "client/panel.tsx", "client/panel/widgets.tsx"];

const ES = {};
for (const f of readdirSync(`${root}/client/i18n`)) {
  if (f === "pack.ts") continue;
  const m = await import(pathToFileURL(`${root}/client/i18n/${f}`).href);
  for (const v of Object.values(m)) if (v && typeof v === "object") Object.assign(ES, v);
}

const c = {
  surface0: "#FFFFFF",
  surface1: "#F7F7F7",
  surface2: "#EFEFEF",
  foreground: "#1A1A1A",
  foregroundMuted: "#5F5F5F",
  border: "#E5E5E5",
  accent: "#2F6FEB",
  statusSuccess: "#1F9D55",
  statusWarning: "#C27C0E",
  statusDanger: "#D64545",
};
const dark = { ...c, surface0: "#111113", surface1: "#18181B", surface2: "#202024", foreground: "#EDEDED", foregroundMuted: "#A0A0A8", border: "#2A2A2E" };

const MIN = 60_000;
const T0 = 1_700_000_000_000;
function job({ live = false } = {}) {
  const at = (m) => T0 + m * MIN;
  const orchEnd = live ? null : at(20);
  const spans = [
    { id: "user:m1", parentId: null, layer: "user", label: "You", phase: "brief", startMs: at(0), endMs: at(1), status: "done" },
    { id: "m1", parentId: "user:m1", layer: "main", label: "Ship the swimlane", phase: live ? "wait" : "done", startMs: at(0), endMs: orchEnd, status: live ? "running" : "done" },
    { id: "o1", parentId: "m1", layer: "orchestrator", label: "Orchestrator", kind: "orchestrate", phase: live ? "check" : "done", startMs: at(1), endMs: orchEnd, status: live ? "running" : "done", fixCount: 1 },
    ...[0, 1, 2, 3].map((i) => ({ id: `w${i}`, parentId: "o1", layer: "worker", label: `Build part ${i}`, model: "deepseek/v4.1-flash", phase: "done", startMs: at(2 + i * 0.5), endMs: at(9 + i * 0.25), status: "done", files: ["client/a.tsx"] })),
    { id: "w4", parentId: "o1", layer: "worker", label: "Run checks", model: "sonnet", phase: "done", startMs: at(10), endMs: at(12), status: "done" },
    { id: "w5", parentId: "o1", layer: "worker", label: "Review diff", kind: "review", model: "opus", phase: "done", startMs: at(12), endMs: at(15), status: "done" },
    { id: "w6", parentId: "o1", layer: "worker", label: "Fix lint", model: "haiku", phase: live ? "fix" : "done", startMs: at(15), endMs: live ? null : at(18), status: live ? "running" : "done" },
  ];
  if (!live) spans.push({ id: "wake:o1", parentId: "m1", layer: "main", label: "Wake-up: final summary", phase: "done", startMs: at(20), endMs: at(21), status: "done", wakeup: true });
  return { rootId: "o1", title: "Ship the swimlane", startedAt: at(0), nowMs: live ? at(16) : at(21), elapsedMs: live ? 16 * MIN : 21 * MIN, workerCount: 7, wakeups: live ? 0 : 1, spans };
}

// ── Pure layout math ─────────────────────────────────────────────────────────────────────────────

test("barFrac keeps every bar inside [0, 1], with a visible minimum width", () => {
  const cases = [
    [0, 100, 0, 100],
    [50, 60, 0, 100],
    [-50, 20, 0, 100], // starts before the window
    [90, 400, 0, 100], // ends after it
    [100, 100, 0, 100], // zero-length at the very end
    [120, 130, 0, 100], // wholly after
    [10, null, 0, 100], // still running: ends now
    [5, 5, 0, 0], // a zero total never divides by zero
    [Number.NaN, 5, 0, 100],
  ];
  for (const [a, b, t0, total] of cases) {
    const { left, width } = S.barFrac(a, b, t0, total);
    assert.ok(left >= 0 && left <= 1, `left ${left} for ${a}..${b}`);
    assert.ok(width >= S.MIN_BAR - 1e-12 && width <= 1, `width ${width} for ${a}..${b}`);
    assert.ok(left + width <= 1 + 1e-9, `right edge ${left + width} for ${a}..${b}`);
  }
  assert.deepEqual(S.barFrac(25, 75, 0, 100), { left: 0.25, width: 0.5 });
});

test("pct renders a clamped percentage and fmtDur reads calmly", () => {
  assert.equal(S.pct(0.5), "50%");
  assert.equal(S.pct(-1), "0%");
  assert.equal(S.pct(2), "100%");
  assert.equal(S.pct(1 / 3), "33.33%");
  assert.equal(S.fmtDur(42_000), "42 s");
  assert.equal(S.fmtDur(20 * MIN), "20 min");
  assert.equal(S.fmtDur(65 * MIN), "1 h 05");
  assert.equal(S.fmtDur(-5), "0 s");
});

test("every span of a job lands inside the track", () => {
  for (const s of [job(), job({ live: true })]) {
    const { t0, total } = S.swimlaneWindow(s);
    for (const span of s.spans) {
      const f = S.barFrac(span.startMs, span.endMs, t0, total, s.nowMs);
      assert.ok(f.left >= 0 && f.left + f.width <= 1 + 1e-9, span.id);
    }
  }
});

test("orchestratorSegments splits the one turn by phase, in order, without gaps", () => {
  const segs = S.orchestratorSegments(job());
  assert.deepEqual(segs.map((x) => x.phase), ["brief", "wait", "check", "review", "fix", "check"]);
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i].startMs, segs[i - 1].endMs, "contiguous");
  assert.equal(segs[0].startMs, T0 + MIN);
  assert.equal(segs.at(-1).endMs, T0 + 20 * MIN);
  const live = S.orchestratorSegments(job({ live: true }));
  assert.equal(live.at(-1).phase, "fix", "a running fix worker tints the open end amber");
  assert.equal(live.at(-1).endMs, T0 + 16 * MIN, "a live turn ends at now");
});

test("workerRole remembers what a finished worker did", () => {
  assert.equal(S.workerRole({ phase: "done", kind: "review", label: "x" }), "review");
  assert.equal(S.workerRole({ phase: "done", label: "Fix lint" }), "fix");
  assert.equal(S.workerRole({ phase: "done", label: "Run checks" }), "check");
  assert.equal(S.workerRole({ phase: "done", label: "Build part 1" }), "build");
  assert.equal(S.workerRole({ phase: "check", label: "Build" }), "check");
});

test("swimlaneMetric and swimlaneVisible", () => {
  assert.deepEqual(S.swimlaneMetric(job()), { duration: "21 min", workers: 7, wakeups: 1 });
  assert.equal(S.swimlaneVisible(null, T0), false);
  assert.equal(S.swimlaneVisible(job(), T0 + 30 * MIN), true, "a job that just ended shows");
  assert.equal(S.swimlaneVisible(job(), T0 + 21 * MIN + S.SWIMLANE_FRESH_MS + 1), false, "a day later it folds away");
  assert.equal(S.swimlaneVisible(job({ live: true }), T0 + 10 * S.SWIMLANE_FRESH_MS), true, "a live job always shows");
});

// ── Rendering ────────────────────────────────────────────────────────────────────────────────────

test("Swimlane renders nothing without a snapshot: no height on an empty Mission Control", () => {
  const out = stubs.render(stubs.h(S.Swimlane, { c, snapshot: null }));
  assert.equal(out.views, 0);
  assert.equal(out.text, "");
});

test("a live job renders four tracks, the axis and the metric pill", () => {
  stubs.state.open = false;
  for (const colors of [c, dark]) {
    const out = stubs.render(stubs.h(S.Swimlane, { c: colors, snapshot: job({ live: true }) }));
    assert.deepEqual(out.problems, []);
    for (const label of ["You", "Main session", "Orchestrator", "Workers", "16 min · 7 workers · No wake-up yet", "Fix lint", "0", "8 min", "16 min"]) assert.ok(out.text.includes(label), `shows ${label}: ${out.text}`);
    assert.ok(out.buttons >= 8, "the header and every worker take a tap or focus");
  }
});

test("a finished job collapses to its header with the single wake-up in the pill", () => {
  stubs.state.open = false;
  const out = stubs.render(stubs.h(S.Swimlane, { c, snapshot: job(), now: T0 + 22 * MIN }));
  assert.deepEqual(out.problems, []);
  assert.ok(out.text.includes("21 min · 7 workers · 1 wake-up"), out.text);
  assert.ok(!out.text.includes("Main session"), "collapsed: the tracks wait behind the header");
});

test("PreShipRigor counts only proven findings and shows the proof level", () => {
  stubs.state.open = true; // unfold the rows
  const interrogate = {
    ranAt: Date.now() - 60_000,
    droppedCount: 3,
    findings: [
      { id: "f1", title: "Null cwd crashes blast read", vendor: "anthropic", command: "node -e \"x()\"", observed: "TypeError: cwd", verified: true },
      { id: "f2", title: "Unproven claim", vendor: "openai", command: "true", observed: "", verified: false },
    ],
  };
  const blast = { ranAt: Date.now(), safeBecause: "Only UI files changed and the full check passed.", proofLevel: 4, proofCommand: "npm test", boundariesChecked: ["ui", "wire"], risks: [{ title: "UI changed", location: "client/panel.tsx", boundary: "ui", likelihood: "medium", impact: "low" }], cleared: ["Wire schema unchanged"] };
  const out = stubs.render(stubs.h(W.PreShipRigor, { c, interrogate, blast, busy: null, onInterrogate() {}, onBlast() {}, onVerifySetup() {} }));
  stubs.state.open = false;
  assert.deepEqual(out.problems, []);
  for (const s of ["Pre-ship rigor", "Interrogate", "1 proven finding", "3 unproven dropped", "Null cwd crashes blast read", "TypeError: cwd", "L4", "Safe because:", "Executed proof · npm test", "Boundaries checked", "Cleared invariants", "Wire schema unchanged"]) assert.ok(out.text.includes(s), `shows ${s}`);
  assert.ok(!out.text.includes("Unproven claim"), "an unproven finding is never listed");
  assert.equal(W.provenFindings(interrogate).length, 1);
  assert.deepEqual(W.provenFindings(null), []);
});

test("PreShipRigor before any run, and ShipBar with its proof chip", () => {
  const empty = stubs.render(stubs.h(W.PreShipRigor, { c: dark, interrogate: null, blast: null, busy: null, onInterrogate() {}, onBlast() {} }));
  assert.deepEqual(empty.problems, []);
  assert.ok(empty.text.includes("Not run yet"));
  const bar = stubs.render(stubs.h(W.ShipBar, { c, icon: "GitCommitHorizontal", title: "Commit 2 files", sub: "Then open a pull request", busy: false, disabled: false, onPress() {}, proof: { level: 3, findings: 0 } }));
  assert.deepEqual(bar.problems, []);
  assert.ok(bar.text.includes("L3 · 0 findings"), bar.text);
});

// ── Source contracts ─────────────────────────────────────────────────────────────────────────────

test("React Native primitives only: no HTML elements, no node:* or server/ imports", () => {
  const HTML = /<\/?(?:div|span|p|button|a|img|ul|li|svg|section|header|footer|input|h[1-6])[\s>/]/;
  for (const f of FILES) {
    const text = src(f);
    assert.doesNotMatch(text, HTML, `${f} has an HTML element`);
    assert.doesNotMatch(text, /from\s+["'](?:node:|(?:\.\.\/)+server\/)/, `${f} imports node or server code`);
  }
  assert.match(src("client/mission/Swimlane.tsx"), /from "react-native"/);
  assert.doesNotMatch(src("client/mission/swimlane-math.ts"), /from "react/, "the math stays pure");
});

test("every useQuery in the new surfaces sets staleTime", () => {
  for (const f of ["client/mission/use-mission-data.ts", "client/panel.tsx"]) {
    const source = ts.createSourceFile(f, src(f), ts.ScriptTarget.Latest, true, f.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let n = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useQuery") {
        n++;
        const opts = node.arguments[0];
        assert.ok(opts && ts.isObjectLiteralExpression(opts) && opts.properties.some((p) => p.name?.getText(source) === "staleTime"), `${f}: a useQuery without staleTime`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.ok(n > 0, `${f} has a useQuery`);
  }
  assert.match(src("client/mission/use-mission-data.ts"), /useRpc\(swimlaneRead\)/);
  const panel = src("client/panel.tsx");
  for (const rpc of ["interrogateRead", "blastRead", "interrogateRun", "blastRun"]) assert.match(panel, new RegExp(`useRpc\\(${rpc}\\)`), rpc);
});

test("motion and depth: spring attributes, reduced motion respected, tabular numbers", () => {
  const lane = ["client/mission/Swimlane.tsx", "client/mission/swimlane-parts.tsx"].map(src).join("\n");
  const widgets = src("client/panel/widgets.tsx");
  for (const [name, text] of [["Swimlane", lane], ["widgets", widgets]]) {
    assert.match(text, /data-faro-press/, `${name} presses`);
    assert.match(text, /data-faro-depth/, `${name} sits at a depth`);
    assert.match(text, /useReducedMotion\(\)/, `${name} hears reduced motion`);
    assert.match(text, /tabular-nums/, `${name} uses tabular numbers`);
    assert.match(text, /letterSpacing: 0\.07 \* 10\.5/, `${name} micro-labels track +0.07em`);
    assert.doesNotMatch(text, /[\u{1F300}-\u{1FAFF}]/u, `${name} has no emoji`);
  }
  assert.match(src("client/mission/body.tsx"), /<Swimlane c=\{c\} snapshot=\{m\.swimlane\}/);
});

test("i18n parity: every new string has Spanish with the same placeholders", () => {
  const CALL = /\bt\(\s*"((?:[^"\\]|\\.)*)"/g;
  const missing = [];
  for (const f of FILES) for (const m of src(f).matchAll(CALL)) {
    const key = JSON.parse(`"${m[1]}"`);
    if (!(key in ES)) missing.push(`${f}: ${key}`);
  }
  // Labels passed to t() through a lookup table.
  for (const key of [...Object.values(P.PROOF_LABELS), "Briefing", "Waiting", "Checks", "Review", "Fix", "Build", "Low", "Medium", "High", "Running", "Done", "Failed"]) if (!(key in ES)) missing.push(`table: ${key}`);
  assert.deepEqual(missing, []);
  for (const f of ["client/i18n/mission.ts", "client/i18n/panel.ts"]) {
    for (const m of src(f).matchAll(/^\s+(?:"((?:[^"\\]|\\.)*)"|(\w+)):\s*"((?:[^"\\]|\\.)*)",?$/gm)) {
      const en = m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2];
      const es = JSON.parse(`"${m[3]}"`);
      assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), `${f}: placeholders of "${en}"`);
    }
  }
  for (const key of ["Orchestration", "1 wake-up", "waiting · turn stays open", "Main session"]) assert.ok(key in ES, key);
  for (const key of ["Interrogate", "Blast radius", "Safe because:", "{n} unproven dropped", "Verify setup", "Pre-ship rigor"]) assert.ok(key in ES, key);
});

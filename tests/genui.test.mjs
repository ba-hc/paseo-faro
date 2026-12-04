// 1.26 Generative UI: the pure parser in shared/genui.ts (fast exit, GFM tables, checklists, the six
// ```faro-ui widget kinds, graceful fallback), the timeline transformer in client/genui.tsx (a streaming
// answer is never touched), the widgets rendered under Node with React Native primitives only, and the
// 180 Hz CSS contract in client/web/chrome-css.ts and client/ui/depth.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

register("./cards-loader.mjs", import.meta.url);
const { state, render, h } = await import("./cards-stubs.mjs");

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const src = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const mod = (rel) => import(pathToFileURL(join(root, rel)).href);

const G = await mod("shared/genui.ts");

const DARK = { surface0: "#141416", surface1: "#1B1B1E", surface2: "#232327", border: "#2E2E33", foreground: "#ECECEE", foregroundMuted: "#A1A1AA", accent: "#3B82F6", accentForeground: "#FFFFFF", statusSuccess: "#22C55E", statusWarning: "#F59E0B", statusDanger: "#EF4444" };
const LIGHT = { surface0: "#FFFFFF", surface1: "#F7F7F8", surface2: "#EFEFF1", border: "#E4E4E7", foreground: "#18181B", foregroundMuted: "#52525B", accent: "#2563EB", accentForeground: "#FFFFFF", statusSuccess: "#16A34A", statusWarning: "#B45309", statusDanger: "#DC2626" };

const widgets = (card) => card.segments.filter((s) => s.kind === "widget").map((s) => s.widget);
const prose = (card) => card.segments.filter((s) => s.kind === "prose").map((s) => s.text);

const SIX = {
  kpi: { kind: "kpi", title: "Latency", items: [{ label: "P50", value: "42 ms", delta: "-8%", tone: "good" }, { label: "P95", value: 120, tone: "warn" }] },
  table: { kind: "table", title: "Files", columns: ["File", "Lines"], rows: [["a.ts", "10"], ["b.ts", "200"]], alignRight: [1] },
  chart: { kind: "chart", title: "Tokens", subtitle: "per turn", unit: "k", items: [{ label: "Turn 1", value: 12.5 }, { label: "Turn 2", value: -3, tone: "danger" }, { label: "Turn 3", value: 4, max: 20 }] },
  steps: { kind: "steps", title: "Release", items: [{ title: "Build", status: "done" }, { title: "Test", detail: "966 tests", status: "running" }, { title: "Ship", status: "pending" }, { title: "Lint", status: "error" }] },
  compare: { kind: "compare", title: "Options", columns: [{ name: "Redis", badge: "fast", recommended: true, rows: [{ label: "Latency", value: "1 ms" }] }, { name: "Postgres", rows: [{ label: "Latency", value: "4 ms" }] }] },
  callout: { kind: "callout", title: "Next", tone: "warn", text: "Run the migration first.", command: "npm run migrate" },
};

// ── Parser ────────────────────────────────────────────────────────────────────────────────────

test("parseGenUi: plain prose leaves at once with null, well under 0.05 ms", () => {
  const plain = "Here is what I changed in the router. It now reads the setting once and caches it.\n\n- one\n- two\n\n**Done.** ".repeat(12);
  assert.equal(G.mayHoldGenUi(plain), false);
  assert.equal(G.parseGenUi(plain), null);
  assert.equal(G.parseGenUi(""), null);
  const N = 20_000;
  for (let i = 0; i < 2_000; i++) G.parseGenUi(plain);
  const t0 = performance.now();
  for (let i = 0; i < N; i++) G.parseGenUi(plain);
  const per = (performance.now() - t0) / N;
  assert.ok(per < 0.05, `plain prose: ${per.toFixed(5)} ms per parse`);
  // A pipe in prose with no table under it, or a lone checkbox, is still just prose.
  assert.equal(G.parseGenUi("Use a | b to pipe.\nNothing else."), null);
  assert.equal(G.parseGenUi("- [x] only one item"), null);
});

test("parseGenUi: a GFM table becomes a table widget, prose kept in order around it", () => {
  const md = "Before the table.\n\n| Name | Score | Note |\n| --- | ---: | :--- |\n| **alpha** | 1,200 | `fast` |\n| beta | 3 | a \\| b |\n| gamma | 45.5 | |\n\nAfter the table.";
  const card = G.parseGenUi(md);
  assert.ok(card);
  assert.deepEqual(card.segments.map((s) => s.kind), ["prose", "widget", "prose"]);
  assert.deepEqual(prose(card), ["Before the table.", "After the table."]);
  const [t] = widgets(card);
  assert.equal(t.kind, "table");
  assert.deepEqual(t.columns, ["Name", "Score", "Note"]);
  assert.deepEqual(t.rows, [["alpha", "1,200", "fast"], ["beta", "3", "a | b"], ["gamma", "45.5", ""]]);
  assert.deepEqual(t.alignRight, [1], "the ---: column and the numeric column are right-aligned");
  assert.ok(G.genuiCard.safeParse(card).success, "the card matches the renderer's schema");
});

test("parseGenUi: checklists and status lines become steps; code fences are left alone", () => {
  const md = "Plan:\n- [x] Build — bundles written\n- [~] Test\n- [ ] Ship\n- [!] Lint\n\n1. ✅ Parse\n2. 🔄 Render\n3. ❌ Deploy\n\n```md\n| a | b |\n| - | - |\n| 1 | 2 |\n- [x] not a step\n- [ ] inside code\n```\nTail.";
  const card = G.parseGenUi(md);
  assert.ok(card);
  const w = widgets(card);
  assert.equal(w.length, 2, "two step runs; nothing inside the code fence");
  assert.deepEqual(w[0].items, [
    { title: "Build", detail: "bundles written", status: "done" },
    { title: "Test", status: "running" },
    { title: "Ship", status: "pending" },
    { title: "Lint", status: "error" },
  ]);
  assert.deepEqual(w[1].items.map((i) => i.status), ["done", "running", "error"]);
  const last = prose(card).at(-1);
  assert.ok(last.includes("```md") && last.includes("- [x] not a step") && last.endsWith("Tail."), "the code fence survives verbatim");
  assert.deepEqual(G.stepProgress(w[0].items), { done: 1, total: 4 });
});

test("parseGenUi: ```faro-ui blocks carry all six widget kinds", () => {
  for (const [kind, spec] of Object.entries(SIX)) {
    const card = G.parseGenUi(`Intro for ${kind}.\n\n\`\`\`faro-ui\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\nOutro.`);
    assert.ok(card, kind);
    assert.deepEqual(card.segments.map((s) => s.kind), ["prose", "widget", "prose"], kind);
    assert.deepEqual(widgets(card)[0], spec, `${kind} round-trips`);
    assert.ok(G.genuiCard.safeParse(card).success);
  }
  // An array of widgets in one block.
  const many = G.parseGenUi("```faro-ui\n" + JSON.stringify([SIX.kpi, SIX.callout]) + "\n```");
  assert.deepEqual(widgets(many).map((w) => w.kind), ["kpi", "callout"]);
});

test("parseGenUi: a malformed or unknown faro-ui block falls back to prose, nothing lost", () => {
  const bad = "Intro.\n\n```faro-ui\n{ \"kind\": \"kpi\", items: [oops\n```\n\nOutro.";
  assert.equal(G.parseGenUi(bad), null, "no widget, so Paseo draws the answer as written");
  const unknown = "```faro-ui\n{\"kind\":\"pie\",\"items\":[]}\n```\n| A | B |\n| - | - |\n| 1 | 2 |";
  const card = G.parseGenUi(unknown);
  assert.ok(card);
  assert.ok(prose(card)[0].includes('"kind":"pie"'), "the unknown block stays in the prose verbatim");
  assert.equal(widgets(card)[0].kind, "table");
  const open = G.parseGenUi("```faro-ui\n{\"kind\":\"callout\",\"text\":\"x\"}\n| A | B |\n| - | - |");
  assert.equal(open, null, "an unclosed fence is prose to the end");
});

test("table helpers: CSV export, numeric-aware sort, filter", () => {
  assert.equal(G.tableToCsv(["a", "b"], [["1,5", 'say "hi"'], ["x", "line\nbreak"]]), 'a,b\n"1,5","say ""hi"""\nx,"line\nbreak"');
  const rows = [["b", "10"], ["a", "9"], ["c", "1,000"]];
  assert.deepEqual(G.sortRows(rows, 1, "asc").map((r) => r[0]), ["a", "b", "c"], "numbers by value, not text");
  assert.deepEqual(G.sortRows(rows, 0, "desc").map((r) => r[0]), ["c", "b", "a"]);
  assert.deepEqual(G.sortRows(rows, 0, "none"), rows);
  assert.deepEqual(["none", "asc", "desc"].map(G.nextSort), ["asc", "desc", "none"]);
  assert.deepEqual(G.filterRows(rows, "A"), [["a", "9"]]);
  assert.equal(G.numberOf("−4.5%"), -4.5);
  assert.equal(G.numberOf("$1,234"), 1234);
  assert.equal(G.numberOf("v1.2"), null);
});

test("shared/genui.ts is pure: no node:*, client/ or server/ imports", () => {
  const text = src("shared/genui.ts");
  for (const m of text.matchAll(/from\s+"([^"]+)"/g)) assert.ok(m[1] === "zod", `shared/genui.ts imports ${m[1]}`);
  assert.equal(G.GENUI_KIND, "faro-genui");
});

// ── Transformer ───────────────────────────────────────────────────────────────────────────────

function fakeClient() {
  const got = { renderers: [], transformers: [], items: [], removed: 0 };
  const off = () => () => void got.removed++;
  return {
    got,
    addTimelineRenderer: (r) => (got.renderers.push(r), off()),
    addTimelineTransformer: (t) => (got.transformers.push(t), () => {
      got.removed++;
      got.transformers.splice(got.transformers.indexOf(t), 1);
    }),
    addComposerItem: (i) => (got.items.push(i), off()),
  };
}

test("addGenUi: renderer + transformer; streaming untouched, complete with a table becomes GENUI_KIND", async () => {
  const UI = await mod("client/genui.tsx");
  const client = fakeClient();
  const cleanups = UI.addGenUi(client);
  const { renderers, transformers } = client.got;
  assert.equal(renderers.length, 1);
  assert.equal(renderers[0].kind, G.GENUI_KIND);
  assert.equal(renderers[0].version, 1);
  assert.equal(renderers[0].schema, G.genuiCard);
  assert.equal(transformers.length, 1);
  const tr = transformers[0];
  assert.equal(tr.id, "faro-genui");
  assert.deepEqual(tr.query, { itemType: "assistant_message" });

  const text = "Results:\n\n| Test | ms |\n| --- | --- |\n| a | 12 |\n| b | 30 |";
  assert.equal(tr.transform({ item: { type: "assistant_message", text }, phase: "streaming" }), undefined, "a streaming answer stays raw text");
  const out = tr.transform({ item: { type: "assistant_message", text }, phase: "complete" });
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].type, "plugin");
  assert.equal(out.items[0].kind, G.GENUI_KIND);
  assert.equal(out.items[0].version, 1);
  assert.ok(G.genuiCard.safeParse(out.items[0].data).success);
  assert.equal(tr.transform({ item: { type: "assistant_message", text: "Just prose." }, phase: "complete" }), undefined);

  // Off removes the transformer (Paseo re-projects); on adds it back.
  UI.setGenUiEnabled(false);
  assert.equal(client.got.transformers.length, 0);
  assert.equal(UI.genUiTransform({ item: { text }, phase: "complete" }), undefined, "off: nothing transforms");
  UI.setGenUiEnabled(true);
  assert.equal(client.got.transformers.length, 1);
  for (const c of cleanups) c();
  assert.equal(client.got.transformers.length, 0, "clean-up removes the transformer");

  const timeline = src("client/timeline.tsx");
  assert.match(timeline, /import \{ addGenUi \} from "\.\/genui";/);
  assert.match(timeline, /return \[\s*\.\.\.addGenUi\(client\),/);
  assert.match(src("client/genui.tsx"), /\(settings\.values as \{ genUi\?: boolean; chatCompact\?: boolean \}\)/, "reads the settings safely");
});

// ── Rendering ─────────────────────────────────────────────────────────────────────────────────

test("GenUiMessage renders every widget kind, light and dark, with React Native primitives only", async () => {
  const UI = await mod("client/genui.tsx");
  const segments = [
    { kind: "prose", text: "# Title\n\nSome **prose** with `code`.\n\n```ts\nconst x = 1;\n```\n\n> quote" },
    ...Object.values(SIX).map((widget) => ({ kind: "widget", widget })),
    { kind: "widget", widget: { kind: "table", columns: ["k", "v"], rows: Array.from({ length: 80 }, (_, i) => [`row ${i}`, String(i)]) } },
  ];
  for (const colors of [LIGHT, DARK]) {
    for (const open of [false, true]) {
      state.open = open;
      const out = render(h(UI.GenUiMessage, { agentId: "a1", item: { type: "plugin", kind: G.GENUI_KIND, version: 1, data: { segments } }, timestamp: new Date(), theme: { colors } }));
      assert.deepEqual(out.problems, [], `no React Native problems (${colors === LIGHT ? "light" : "dark"}${open ? ", open" : ""})`);
      for (const want of ["Latency", "42 ms", "Files", "a.ts", "Tokens", "Release", "Build", "Redis", "Postgres", "Run the migration first.", "npm run migrate", "const x = 1;"]) {
        assert.ok(out.text.includes(want), `shows ${want}`);
      }
    }
  }
  state.open = false;
  for (const f of ["client/genui.tsx", "client/genui-widgets.tsx"]) {
    const text = src(f);
    assert.doesNotMatch(text, /<(?:div|span|table|tr|td|button|input|p|ul|li)\b/, `${f}: no DOM elements in JSX`);
    for (const m of text.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(!m[1].startsWith("node:") && !/(^|\/)server\//.test(m[1]), `${f}: ${m[1]}`);
      assert.ok(["react", "react-native", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui"].includes(m[1]) || m[1].startsWith("."), `${f}: ${m[1]}`);
    }
  }
  const w = src("client/genui-widgets.tsx");
  assert.match(w, /fontVariant: \["tabular-nums"\]/);
  assert.match(w, /createElement\(\s*"svg"/, "crisp SVG bars on web");
  assert.match(w, /rows\.length > 5/, "search appears past five rows");
});

test("splitProse cuts fenced code out of the prose", async () => {
  const UI = await mod("client/genui.tsx");
  assert.deepEqual(UI.splitProse("a\n```js\nx()\n```\nb"), [
    { kind: "md", text: "a" },
    { kind: "code", lang: "js", code: "x()" },
    { kind: "md", text: "b" },
  ]);
  assert.deepEqual(UI.splitProse("no code"), [{ kind: "md", text: "no code" }]);
});

// ── 180 Hz CSS ────────────────────────────────────────────────────────────────────────────────

test("180 Hz: no stepped animations, no box-shadow transitions on hot nodes, containment on", async () => {
  const D = await mod("client/ui/depth.ts");
  const chrome = src("client/web/chrome-css.ts");
  assert.equal(D.MOTION_HZ, 180);
  assert.equal(D.FRAME_BUDGET_MS, 5.55);
  for (const [name, text] of [["chrome-css.ts", chrome], ["depthCss", D.depthCss("#FFFFFF", "#C53426")], ["depthCss dark", D.depthCss("#141416", "#3B82F6")]]) {
    assert.doesNotMatch(text, /steps\(/, `${name}: no steps() animations`);
    assert.doesNotMatch(text, /transition:[^;]*\bbox-shadow \d+ms/, `${name}: no box-shadow transitions`);
  }
  assert.match(chrome, /faro-beam 6s linear infinite/);
  assert.match(chrome, /faro-shimmer 2\.2s linear infinite/);
  assert.match(chrome, /\[data-testid="user-message"\], \[data-testid="assistant-message"\] \{ content-visibility: auto; contain-intrinsic-size: auto 96px; \}/);
  assert.match(chrome, /\[data-faro-genui\][^{]*\{ contain: layout style paint; \}/);
  assert.match(chrome, /\[data-testid="message-input-root"\]:focus-within::before \{ opacity: 1; \}/, "the composer's focus shadow fades in on a pseudo-element");
  // Reduced motion stays safe: the beam, shimmer and composer fade stop.
  const media = chrome.slice(chrome.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(media, /\[data-testid="message-input-root"\]::before \{ transition: none !important; \}/);
  assert.match(media, /\[data-faro-beam\]::after \{ animation: none; \}/);
  assert.match(media, /\[data-faro-shimmer\] \{ animation: none;/);
  const css = D.depthCss("#181B1A", "#20744A");
  assert.match(css, /\[data-faro-depth\] \{ transition: transform 220ms cubic-bezier\(0\.22, 1, 0\.36, 1\), opacity 220ms/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{ --faro-spring: linear; \}\s*\[data-faro-depth\] \{ transition: none !important; \}/);
});

test("chrome CSS builds with the compact chat scoped under the roomy switch", async () => {
  const C = await mod("client/web/chrome-css.ts");
  for (const colors of [LIGHT, DARK]) {
    const css = C.buildChromeCss(colors, true, false, "#000");
    assert.doesNotMatch(css, /steps\(/);
    assert.ok(css.includes(`:root:not([${C.ROOMY_ATTR}]) [data-testid="assistant-message"] p`), "compact rules scoped");
    assert.ok(css.includes("[data-faro-genui] [data-faro-genui-prose] p"), "GenUI prose reads at the chat scale");
    assert.ok(!css.includes("undefined"), "no missing token");
  }
});

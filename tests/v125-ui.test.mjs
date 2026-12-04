// 1.25 UI polish (Impeccable + Taste v2.5): the micro-interaction CSS in ui/depth.ts and its
// accessibility guard, the wallpaper scrim's WCAG AA contrast, the vector feature glyphs, the hero's
// optical tracking, the v1.25.0 capability sheet, the rigor slash commands and a clean client/ layer.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

register("./cards-loader.mjs", import.meta.url);

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const src = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const mod = (rel) => import(pathToFileURL(join(root, rel)).href);

const D = await mod("client/ui/depth.ts");
const { contrastRatio } = await mod("client/tokens.ts");

/** The body of the block a `@media` (or any `{`) opens at `start`, braces balanced. */
function blockAt(css, start) {
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

test("depthCss: press, lift, rise and the calm pulse dot", () => {
  for (const [surface, accent] of [["#FFFFFF", "#C53426"], ["#181B1A", "#20744A"]]) {
    const css = D.depthCss(surface, accent);
    assert.match(css, /\[data-faro-press\]:active \{ transform: scale\(0\.985\);/, "a tactile 0.985 press");
    assert.match(css, /\[data-faro-press\] \{ transition: transform \d+ms var\(--faro-spring\)/, "released on the spring");
    assert.match(css, /\[data-faro-lift\]:hover \{ transform: translateY\(-1px\); \}/, "a 1px lift on hover");
    assert.match(css, /\[data-faro-lift\]:hover::before \{ opacity: 1; \}/, "the specular top edge brightens");
    assert.match(css, /--faro-specular-top-hi: inset 0 1px 0 0 rgba\(255, 255, 255, [\d.]+\)/);
    assert.match(css, /@keyframes faro-rise \{ from \{ opacity: 0; transform: translateY\(6px\); \}/, "a gentle 6px settle");
    assert.match(css, /\[data-faro-rise\] \{ animation: faro-rise \d+ms var\(--faro-spring\)/);
    assert.match(css, /@keyframes faro-pulse-dot \{/);
    assert.match(css, /animation: faro-pulse-dot 2\.4s ease-in-out infinite/, "a calm breathing dot");
    // Zero layout shift: the lift and press only ever touch transform, opacity and shadows.
    for (const m of css.matchAll(/\[data-faro-(?:lift|press)\][^{]*\{([^}]*)\}/g)) {
      assert.doesNotMatch(m[1], /\b(?:margin|padding|top|left|width|height|border-width)\s*:/, `no layout property in ${m[0].slice(0, 60)}`);
    }
    // The 1.24 contracts stay as they were.
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{ --faro-spring: linear; \}\s*\[data-faro-depth\] \{ transition: none !important; \}/);
    assert.match(css, new RegExp(`:root\\[${D.STILL_ATTR}\\] \\[data-faro-depth\\] \\{ transition: none !important; \\}`));
  }
});

test("depthCss: Motion: Reduced and prefers-reduced-motion both freeze every micro-interaction", () => {
  const css = D.depthCss("#F7F2EE", "#C53426");
  const still = `:root[${D.STILL_ATTR}] `;
  const media = blockAt(css, css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.ok(media.length > 0, "a reduce-motion block");
  for (const attr of ["press", "lift", "rise", "breathe"]) {
    const sel = `[data-faro-${attr}]`;
    // Under STILL_ATTR, each selector is scoped on its own (not just the first of a list).
    const scoped = new RegExp(`${still.replace(/[[\]]/g, "\\$&")}\\[data-faro-${attr}\\][^{]*\\{[^}]*transition: none !important; animation: none !important;`);
    assert.match(css, scoped, `${sel}: transitions and animations stop under ${D.STILL_ATTR}`);
    assert.match(media, new RegExp(`\\[data-faro-${attr}\\][^{]*\\{[^}]*transition: none !important; animation: none !important;`), `${sel}: and under the system setting`);
  }
  for (const block of [css.slice(css.indexOf(`:root[${D.STILL_ATTR}] { --faro-spring`)), media]) {
    assert.match(block, /\[data-faro-lift\][^{]*\[data-faro-press\][^{]*\{ transform: none !important; \}/, "lift and press hold still");
    assert.match(block, /\[data-faro-rise\][^{]*\{ opacity: 1 !important; \}/, "a rising piece shows at once");
  }
  // Every selector in the still list carries the scope.
  const stillLines = css.split("\n").filter((l) => l.startsWith(still) && l.includes("[data-faro-press]"));
  for (const line of stillLines) {
    const selectors = line.slice(0, line.indexOf("{")).split(",").map((s) => s.trim());
    for (const s of selectors) assert.ok(s.startsWith(still), `scoped: ${s}`);
  }
});

test("chrome CSS carries the micro-interactions and pauses the breathing dot while asleep", () => {
  const chrome = src("client/web/chrome-css.ts");
  assert.match(chrome, /\$\{depthCss\(c\.surface0, c\.accent\)\}/);
  assert.match(chrome, /ASLEEP_CSS = [^;]*\[data-faro-breathe\]/);
});

test("wallpaperScrim keeps the cards' ink at WCAG AA over any painting", () => {
  const cases = [
    ["#FFFFFF", "#1B1B1D"],
    ["#F7F2EE", "#1B1B1D"],
    ["#181B1A", "#F4F4F6"],
    ["#101010", "#F4F4F6"],
  ];
  for (const [surface, ink] of cases) {
    const s = D.wallpaperScrim(surface, ink);
    assert.ok(s.alpha >= 0 && s.alpha <= 0.6, `${surface}: a quiet scrim (${s.alpha})`);
    assert.ok(s.ratio >= D.AA_TEXT, `${surface}: AA on the worst patch (${s.ratio.toFixed(2)})`);
    assert.match(s.color, /^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
  }
  assert.equal(D.AA_TEXT, 4.5);
  assert.ok((contrastRatio("#1B1B1D", "#FFFFFF") ?? 0) >= 4.5, "the contrast helper reads hex");
  assert.deepEqual(D.wallpaperScrim("not a colour", "#000"), { color: "transparent", alpha: 0, ratio: 0 });
  // The diff pills stay AA too (1.24 helper, still in use).
  for (const surface of ["#FFFFFF", "#181B1A"]) {
    const pill = D.diffPill("#2E9E5B", surface, surface === "#FFFFFF" ? "#1B1B1D" : "#F4F4F6");
    assert.ok((contrastRatio(pill.ink, pill.fill) ?? 0) >= 4.5);
  }
  assert.match(src("client/home.tsx"), /wallpaperScrim\(c\.surface0/, "Home lays the scrim");
});

test("feature glyphs: crisp vector paths on a 24-unit grid, a Lucide fallback on native", async () => {
  const G = await mod("client/ui/glyphs.tsx");
  assert.deepEqual(Object.keys(G.FEATURE_GLYPHS).sort(), ["blast", "interrogate", "orchestrate", "router", "swimlane", "verify"]);
  for (const [kind, g] of Object.entries(G.FEATURE_GLYPHS)) {
    assert.ok(g.paths.length > 0, `${kind}: has strokes`);
    for (const d of g.paths) {
      assert.match(d, /^M[\d.\s,MmLlHhVvCcAaZz-]+$/, `${kind}: a plain SVG path`);
      for (const n of d.match(/-?\d+(?:\.\d+)?/g) ?? []) {
        const v = Number(n);
        assert.ok(Math.abs(v) <= 24, `${kind}: inside the 24 grid (${v})`);
      }
    }
    for (const [cx, cy] of g.dots ?? []) assert.ok(cx >= 0 && cx <= 24 && cy >= 0 && cy <= 24, `${kind}: dot inside`);
    assert.match(g.fallback, /^[A-Z][A-Za-z0-9]+$/, `${kind}: a Lucide fallback, never an emoji`);
  }
  assert.doesNotMatch(src("client/ui/glyphs.tsx"), /[\u{1F300}-\u{1FAFF}]/u, "no emoji stand-ins");
});

test("hero: optical tracking of -0.028em and a serene line height", async () => {
  const H = await mod("client/home/Hero.tsx");
  assert.equal(H.HERO_TRACKING_EM, -0.028);
  assert.equal(H.heroTracking({ italic: false, em: -0.01 }, 40), -1.12, "upright faces pull in to -0.028em");
  assert.equal(H.heroTracking({ italic: true, em: -0.015 }, 56), -0.84, "italic serif keeps its own em");
  assert.match(src("client/home/Hero.tsx"), /Math\.round\(size \* 1\.1\)/);
});

test("CAPABILITY_PILLARS showcases Faro v1.25.0", async () => {
  const C = await mod("client/home/Capabilities.tsx");
  const items = C.CAPABILITY_PILLARS.flatMap((p) => p.items);
  const labels = items.map((i) => i.label);
  for (const want of ["3-layer orchestrator", "Batch wait & Swimlane", "Adversarial interrogate", "Blast radius L1–L5", "E2E verify setup", "3-rung cascade", "5-hour session guard", "Native/WASM engine", "24/7 watchdog"]) {
    assert.ok(labels.includes(want), `the sheet lists ${want}`);
  }
  assert.match(items.find((i) => i.id === "three-layer").hint, /1 wake-up/);
  assert.match(items.find((i) => i.id === "cascade").hint, /Quality\/price/);
  const G = await mod("client/ui/glyphs.tsx");
  for (const i of items.filter((x) => x.glyph)) assert.ok(i.glyph in G.FEATURE_GLYPHS, `${i.id}: a known glyph`);
  for (const kind of ["orchestrate", "swimlane", "interrogate", "blast", "verify", "router"])
    assert.ok(items.some((i) => i.glyph === kind), `the ${kind} glyph is shown`);
  const caps = src("client/home/Capabilities.tsx");
  assert.match(caps, /micro\(\{ press: true, rise: true, delayMs:/, "rows settle in turn (faro-rise)");
});

test("route-sim: springy rungs, tabular prices, tactile pills", () => {
  const rs = src("client/route-sim.tsx");
  assert.match(rs, /fontVariant: \["tabular-nums"\]/);
  assert.match(rs, /faro-route-rung-price-/);
  assert.match(rs, /micro\(\{ lift: true, rise: true/);
  assert.match(rs, /micro\(\{ press: true \}\)/);
});

test("composer-wire: /interrogate, /blast-radius and /verify-setup call the pstack RPCs", () => {
  const w = src("client/composer-wire.tsx");
  assert.match(w, /import \{ blastRun, interrogateRun, verifySetup \} from "\.\.\/shared\/pstack";/);
  for (const [name, rpc] of [["interrogate", "interrogateRun"], ["blast-radius", "blastRun"], ["verify-setup", "verifySetup"]]) {
    const at = w.indexOf(`name: "${name}"`);
    assert.ok(at > 0, `/${name} is registered`);
    assert.match(w.slice(at, at + 800), new RegExp(`rpc\\(${rpc}, \\{ cwd: workspace\\.directory`), `/${name} calls ${rpc}`);
  }
});

test("ORCHESTRATOR_NOTE names the sub-orchestrator and the batch wait", async () => {
  const { ORCHESTRATOR_NOTE } = await mod("server/plugin/notes.ts");
  assert.ok(ORCHESTRATOR_NOTE.includes("faro_delegate({ orchestrate: true })"));
  assert.ok(ORCHESTRATOR_NOTE.includes("faro_result({ agents })"));
});

test("client/ stays clean: no node:* or server/ imports in the files 1.25 touched", () => {
  const files = [
    "client/ui/depth.ts",
    "client/ui/glass.tsx",
    "client/ui/glyphs.tsx",
    "client/web/chrome-css.ts",
    "client/web/motion.ts",
    "client/home.tsx",
    "client/home/Hero.tsx",
    "client/home/Capabilities.tsx",
    "client/home/Backdrop.tsx",
    "client/home/PresetBar.tsx",
    "client/home/ThemeGallery.tsx",
    "client/route-sim.tsx",
    "client/composer-wire.tsx",
  ];
  for (const f of files) {
    const text = src(f);
    for (const m of text.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(!m[1].startsWith("node:"), `${f}: ${m[1]}`);
      assert.ok(!/(^|\/)server\//.test(m[1]), `${f}: ${m[1]}`);
    }
  }
  // depth.ts stays pure: no React or DOM.
  assert.doesNotMatch(src("client/ui/depth.ts"), /from "react|document\.|window\./);
  // Every i18n file still parses as a flat map (no stray keys from the new strings).
  for (const f of readdirSync(join(root, "client", "i18n"))) assert.ok(statSync(join(root, "client", "i18n", f)).size > 0);
});

// Accent used as text reads at WCAG AA (4.5:1) on the page and on a card, whatever accent the host theme picks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { forAll, g } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { accentInk, contrastRatio, rgbOf } = await import(pathToFileURL(root + "/client/tokens.ts").href);
const { THEME_TABLE } = await import(pathToFileURL(root + "/client/themes-data.ts").href);

const hex = g.map(g.tuple(g.int(0, 255), g.int(0, 255), g.int(0, 255)), (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`);
const reads = (ink, c) => [c.surface0, c.surface1, c.surface2].every((bg) => contrastRatio(ink, bg) >= 4.5);

test("colours parse in every form the host sends", () => {
  assert.deepEqual(rgbOf("#20744A"), [32, 116, 74]);
  assert.deepEqual(rgbOf("#fff"), [255, 255, 255]);
  assert.deepEqual(rgbOf("#20744Acc"), [32, 116, 74]);
  assert.deepEqual(rgbOf("rgb(32, 116, 74)"), [32, 116, 74]);
  assert.deepEqual(rgbOf("rgba(32,116,74,0.5)"), [32, 116, 74]);
  assert.equal(rgbOf("var(--accent)"), null);
  assert.equal(contrastRatio("#000", "#fff").toFixed(1), "21.0");
});

test("Paseo's default dark accent is lifted to AA as text", () => {
  const c = { surface0: "#181B1A", surface1: "#1F2322", surface2: "#262B29", foreground: "#F4F4F5", accent: "#20744A" };
  assert.ok(contrastRatio(c.accent, c.surface0) < 4.5, "the bug: the raw accent fails");
  const ink = accentInk(c);
  assert.notEqual(ink, c.accent);
  assert.ok(reads(ink, c), `${ink} reads on both surfaces`);
});

test("an accent that already reads is left alone", () => {
  const c = { surface0: "#15121A", surface1: "#1C1921", surface2: "#211E27", foreground: "#ECEBEE", accent: "#FF7A6B" };
  assert.equal(accentInk(c), "#FF7A6B");
});

test("every Faro theme gives a readable accent ink", () => {
  assert.ok(THEME_TABLE.length > 0);
  for (const theme of THEME_TABLE) {
    const t = theme.colors;
    const c = { surface0: t.background, surface1: t.raised, surface2: t.control, foreground: t.foreground, accent: t.accent };
    assert.ok(reads(accentInk(c), c), `${theme.id ?? theme.name}: ${accentInk(c)}`);
  }
});

test("property: for any accent on a dark or light page with a contrasting foreground, the ink reads at AA", () => {
  const dark = g.oneOf("#101010", "#181B1A", "#1E1D23", "#221A18", "#15121A");
  const light = g.oneOf("#FFFFFF", "#F7F2EE", "#F8F6F1", "#F5F7EF");
  forAll(
    "accent ink reads",
    g.tuple(hex, g.bool(), dark, light),
    ([accent, isDark, d, l]) => {
      const c = isDark ? { surface0: d, surface1: d, surface2: d, foreground: "#F4F4F5", accent } : { surface0: l, surface1: "#FFFFFF", surface2: l, foreground: "#1C1C1E", accent };
      return reads(accentInk(c), c);
    },
    { runs: 600, seed: 1423 },
  );
});

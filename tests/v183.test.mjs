import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { R, setStepped, isStepped, setDarkLook, markFor, isLight } = await load("/client/tokens.ts");
const { FARO_THEMES } = await load("/client/themes.ts");
const { syncLook } = await load("/client/web.ts");

// 1. One radius scale, read live: Pixel steps every corner down, and back.
{
  setStepped(false);
  assert.deepEqual([R.float, R.composer, R.card, R.control, R.chip], [20, 18, 14, 12, 999]);
  assert.equal(setStepped(true), true);
  assert.equal(isStepped(), true);
  assert.deepEqual([R.float, R.card, R.control, R.badge, R.chip], [10, 6, 4, 2, 4]);
  assert.equal(setStepped(true), false);
  setStepped(false);
  assert.equal(R.card, 14);
  console.log("ok: stepped radii");
}

// 2. Marks: pastels on light themes; deep shades with pastel eyes and a ring on dark ones.
{
  setDarkLook(false);
  const light = markFor("agent-1");
  assert.equal(light.ring, null);
  assert.equal(isLight(light.bg), true);
  setDarkLook(true);
  const dark = markFor("agent-1");
  assert.equal(isLight(dark.bg), false);
  assert.equal(dark.fg, light.bg);
  assert.match(dark.ring ?? "", /^rgba\(/);
  setDarkLook(false);
  console.log("ok: dark marks");
}

// 3. The theme's surface sets the look: Pixel steps, dark themes darken marks.
{
  const pixel = FARO_THEMES.find((t) => t.key === "pixel");
  const sunset = FARO_THEMES.find((t) => t.key === "atardecer");
  syncLook({ surface0: pixel.colors.background });
  assert.equal(isStepped(), true);
  assert.equal(markFor("x").ring !== null, !isLight(pixel.colors.background));
  syncLook({ surface0: sunset.colors.background });
  assert.equal(isStepped(), false);
  assert.equal(markFor("x").ring, null);
  console.log("ok: look follows the theme");
}

// 4. Every painting has a small WebP thumbnail for the theme strip.
{
  for (const theme of FARO_THEMES) {
    if (!theme.scenery) continue;
    const path = `${root}/assets/wallpapers/${theme.scenery}-thumb.webp`;
    const size = statSync(path).size;
    assert.ok(size > 200 && size < 8_000, `${theme.scenery}-thumb.webp is ${size} bytes`);
    const head = readFileSync(path).subarray(0, 12).toString("latin1");
    assert.ok(head.startsWith("RIFF") && head.endsWith("WEBP"), `${theme.scenery}-thumb.webp is WebP`);
  }
  console.log("ok: painting thumbnails");
}

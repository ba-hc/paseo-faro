import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const { FARO_THEMES, themeForSurface } = await import(pathToFileURL(root + "/client/themes.ts").href);

// Every theme finds itself, whatever the notation.
for (const t of FARO_THEMES) {
  const bg = t.colors.background;
  assert.equal(themeForSurface(bg)?.key, t.key);
  assert.equal(themeForSurface(bg.toLowerCase() + "ff")?.key, t.key, "alpha suffix");
  const n = parseInt(bg.slice(1), 16);
  assert.equal(themeForSurface(`rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`)?.key, t.key, "rgb()");
  assert.equal(themeForSurface(`rgb(${((n >> 16) & 255) + 1}, ${(n >> 8) & 255}, ${n & 255})`)?.key, t.key, "off by one");
}
// The backgrounds stay far enough apart for the tolerance.
const ch = (hex) => { const n = parseInt(hex.slice(1, 7), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
for (const a of FARO_THEMES) for (const b of FARO_THEMES) {
  if (a === b) continue;
  const [x, y] = [ch(a.colors.background), ch(b.colors.background)];
  assert.ok(Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) > 3.6, `${a.key} and ${b.key} are too close for the tolerance`);
}
// The faintest text stays readable: at least 3:1 on its own background, and muted text 4.5:1.
const lum = (hex) => ch(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
for (const t of FARO_THEMES) {
  assert.ok(contrast(t.colors.foregroundExtraMuted, t.colors.background) >= 3, `${t.key}: foregroundExtraMuted under 3:1`);
  assert.ok(contrast(t.colors.mutedForeground ?? t.colors.foregroundMuted, t.colors.background) >= 4.5, `${t.key}: muted text under 4.5:1`);
}
assert.equal(themeForSurface("#ffffff"), null);
assert.equal(themeForSurface("transparent"), null);
console.log("ok: theme detection");

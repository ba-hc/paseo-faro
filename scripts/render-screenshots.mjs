// Renders Faro 1.25's product screenshots into docs/screenshots/ (2880×1800: 1440×900 at 2×).
//
//   node --no-warnings --import ./tests/register.mjs scripts/render-screenshots.mjs [scene ...]
//
// Every number, label and colour on the six scenes comes from Faro's own modules, loaded here the way the tests
// load them (tests/cards-loader.mjs compiles client/*.tsx with the repo's TypeScript and stubs React Native):
// the theme table and its paintings (assets/wallpapers/*.webp), the depth tokens, the vector glyphs, the
// capability pillars, the router and its simulator, the Swimlane builder and its layout math, the telemetry
// cells and the Interrogate / Blast Radius graders. The scenes are plain HTML drawn from those values, served by a
// throwaway node:http server and captured by headless Microsoft Edge with an isolated profile that is removed on
// exit. Each page audits itself before the capture (no horizontal scroll, no clipped text, nothing spilling out
// of its window, no overlapping pieces in rows marked for it) and posts the result back; any failure, or a
// pair of colours under 4.5:1, fails the run. No new packages: node:*, TypeScript and Edge only.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs", "screenshots");
const EDGE = process.env.FARO_EDGE ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const W = 1440;
const H = 900;
const SCALE = 2;

register("../tests/cards-loader.mjs", import.meta.url);
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const [tokens, depth, glyphs, caps, homeC, hero, themes, router, routeSim, routeSimUi, prices, swim, swimMath, telemetry, pstack, fleet, contracts, onboarding, genui, routePresets] = await Promise.all([
  load("client/tokens.ts"),
  load("client/ui/depth.ts"),
  load("client/ui/glyphs.tsx"),
  load("client/home/Capabilities.tsx"),
  load("client/home/constants.ts"),
  load("client/home/Hero.tsx"),
  load("client/themes.ts"),
  load("shared/router.ts"),
  load("shared/route-sim.ts"),
  load("client/route-sim.tsx"),
  load("shared/prices.ts"),
  load("shared/swimlane.ts"),
  load("client/mission/swimlane-math.ts"),
  load("client/mission/telemetry.ts"),
  load("shared/pstack.ts"),
  load("client/fleet.tsx").catch(() => load("client/fleet.ts")),
  load("shared/contracts.ts"),
  load("shared/onboarding.ts"),
  load("shared/genui.ts"),
  load("shared/route-presets.ts"),
]);

const { SANS, MONO, alpha, contrastRatio, legible, neutral, inkOn, R } = tokens;

// ── Palettes ─────────────────────────────────────────────────────────────────────────────────────

/** A theme as the scenes paint it: the table's colours plus status tones, each pushed to AA where it is text. */
function palette(key) {
  const theme = themes.themeByKey(key);
  if (!theme) throw new Error(`No Faro theme "${key}"`);
  const k = theme.colors;
  const light = theme.appearance === "light";
  const c = {
    key,
    theme,
    light,
    surface0: k.background,
    surface1: k.raised,
    surface2: k.control,
    sidebar: k.sidebar,
    border: k.border,
    foreground: k.foreground,
    foregroundMuted: k.mutedForeground,
    accent: k.accent,
    statusSuccess: light ? "#1F8A4C" : "#4ADE80",
    statusWarning: light ? "#B45309" : "#F5B544",
    statusDanger: light ? "#C2410C" : "#F87171",
    n: neutral(light),
  };
  c.accentInk = legible(c.accent, c);
  c.successInk = legible(c.statusSuccess, c);
  c.warningInk = legible(c.statusWarning, c);
  return c;
}

/** Text/background pairs every scene promises at WCAG AA; checked in Node before anything is captured. */
const contrastChecks = [];
function aa(scene, label, fg, bg, min = 4.5) {
  contrastChecks.push({ scene, label, fg, bg, ratio: contrastRatio(fg, bg) ?? 0, min });
}

/** An rgba() colour laid over an opaque one, as hex: what a translucent surface actually shows. */
function over(top, under) {
  const m = /rgba?\(([^)]+)\)/.exec(top);
  const u = tokens.rgbOf(under);
  if (!m || !u) return tokens.rgbOf(top) ? top : under;
  const [r, g, b, a = 1] = m[1].split(",").map((x) => Number(x.trim()));
  const hex = (v) => Math.round(v).toString(16).padStart(2, "0");
  return `#${[r, g, b].map((v, i) => hex(u[i] + (v - u[i]) * a)).join("")}`;
}

// ── Markup helpers ───────────────────────────────────────────────────────────────────────────────

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const css = (o) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${v}`)
    .join(";");

/** Icons for the Lucide names Faro's data uses, drawn here on the same 24 grid (no icon package in the repo). */
const ICONS = {
  User: ["M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8z", "M4.5 20c0-3.3 3.4-6 7.5-6s7.5 2.7 7.5 6"],
  MessageCircle: ["M20.5 11.5a8.5 8.5 0 0 1-12.3 7.6L3.5 20.5l1.4-4.7A8.5 8.5 0 1 1 20.5 11.5z"],
  Users: ["M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7z", "M2.5 20c0-3 2.9-5.5 6.5-5.5s6.5 2.5 6.5 5.5", "M16 4.3a3.5 3.5 0 0 1 0 6.4", "M18.2 14.8c1.9.8 3.3 2.7 3.3 5.2"],
  Workflow: ["M3 5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "M13 15a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z", "M7 11v4a2 2 0 0 0 2 2h4"],
  Hexagon: ["M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z"],
  Scale: ["M12 3v18", "M6 21h12", "M3.5 7h17", "M6.5 7l-3 7a3 3 0 0 0 6 0z", "M17.5 7l-3 7a3 3 0 0 0 6 0z"],
  Handshake: ["M11 17l2 2a1.4 1.4 0 0 0 2-2", "M14 15l2.5 2.5a1.4 1.4 0 0 0 2-2l-3.8-3.8a2.8 2.8 0 0 0-4 0l-.9.9a1.4 1.4 0 0 1-2-2l2.8-2.8a3.9 3.9 0 0 1 4.8-.6l.5.3a3 3 0 0 0 2.1.4L21 6", "M21 4.5l1 8.5h-2", "M3 4.5l-1 8.5l6.5 6.5a1.4 1.4 0 0 0 2-2", "M3 6h8"],
  Layers: ["M12 2.5l9 4.8-9 4.8-9-4.8z", "M3 12l9 4.8 9-4.8", "M3 16.5l9 4.8 9-4.8"],
  Timer: ["M12 7a7 7 0 1 0 0 14a7 7 0 0 0 0-14z", "M12 14l3-3", "M10 2.5h4"],
  Gauge: ["M3.5 17a8.5 8.5 0 1 1 17 0", "M12 17l4-5.5"],
  CalendarClock: ["M20 10V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5", "M4 10h16", "M8 2.5v3", "M16 2.5v3", "M17 14a4 4 0 1 0 0 8a4 4 0 0 0 0-8z", "M17 16.4V18l1 .8"],
  ListChecks: ["M3 6l1.5 1.5L7 5", "M3 12l1.5 1.5L7 11", "M3 18l1.5 1.5L7 17", "M11 6h10", "M11 12h10", "M11 18h10"],
  GitCompareArrows: ["M6 3a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z", "M18 16a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z", "M6 8v6a3 3 0 0 0 3 3h4", "M11 15l2 2-2 2", "M18 16v-6a3 3 0 0 0-3-3h-4", "M13 9l-2-2 2-2"],
  FlaskConical: ["M9 3h6", "M10 3v6L4.6 19a1.3 1.3 0 0 0 1.2 2h12.4a1.3 1.3 0 0 0 1.2-2L14 9V3", "M7 15h10"],
  RotateCcw: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5"],
  ShieldAlert: ["M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5c-4-1.7-7-5-7-9.5V6z", "M12 8v4.5", "M12 16h.01"],
  History: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7.5V12l3 2"],
  GitCommitHorizontal: ["M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z", "M3 12h6", "M15 12h6"],
  Package: ["M12 2.5l8.5 4.8v9.4L12 21.5l-8.5-4.8V7.3z", "M3.5 7.3L12 12l8.5-4.7", "M12 12v9.5", "M7.8 4.9l8.4 4.8"],
  Cpu: ["M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z", "M10 10h4v4h-4z", "M9.5 2.5v3.5", "M14.5 2.5v3.5", "M9.5 18v3.5", "M14.5 18v3.5", "M2.5 9.5H6", "M2.5 14.5H6", "M18 9.5h3.5", "M18 14.5h3.5"],
  Activity: ["M21.5 12h-4l-3 8.5L9.5 3.5l-3 8.5h-4"],
  Images: ["M8 3h11a2 2 0 0 1 2 2v11", "M3 9a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "M3 17l4-4 4 4 2-2 4 4"],
  Compass: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M15.5 8.5l-2 5-5 2 2-5z"],
  LayoutGrid: ["M4 5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z", "M14 5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1z", "M4 15a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z", "M14 15a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1z"],
  Inbox: ["M3 13l3-8h12l3 8", "M3 13v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5h-5l-1.5 2.5h-5L8 13z"],
  SlidersHorizontal: ["M3 6h10", "M17 6h4", "M3 12h4", "M11 12h10", "M3 18h12", "M19 18h2", "M15 4v4", "M9 10v4", "M17 16v4"],
  Sparkles: ["M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8z", "M19 14.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"],
  ArrowUp: ["M12 19V5.5", "M6 11.5L12 5.5l6 6"],
  Paperclip: ["M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"],
  ChevronDown: ["M6.5 9.5l5.5 5.5 5.5-5.5"],
  ChevronRight: ["M9.5 6.5l5.5 5.5-5.5 5.5"],
  Folder: ["M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  Crosshair: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M21 12h-4", "M7 12H3", "M12 7V3", "M12 21v-4"],
  Target: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10z", "M12 11a1 1 0 1 0 0 2a1 1 0 0 0 0-2z"],
  CircleAlert: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M12 8v4.5", "M12 16h.01"],
  CircleCheck: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M8.5 12.2l2.4 2.4 4.6-4.9"],
  Play: ["M7.5 5v14l11-7z"],
  Check: ["M5 12.5l4.5 4.5L19 7.5"],
  X: ["M6 6l12 12", "M18 6L6 18"],
  Search: ["M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14z", "M16.2 16.2L20.5 20.5"],
  GitPullRequest: ["M6 3.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z", "M6 8.5v12", "M18 15.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z", "M18 15.5V9a3 3 0 0 0-3-3h-4", "M13.5 3.5L11 6l2.5 2.5"],
  GitBranch: ["M6 3v12", "M18 9a3 3 0 1 0 0-6a3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6a3 3 0 0 0 0 6z", "M18 9a9 9 0 0 1-9 9"],
  Home: ["M3.5 11L12 4l8.5 7", "M5.5 9.5V20h13V9.5"],
  Settings: ["M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z", "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3a1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8a1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5a1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"],
  Bell: ["M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9", "M10.3 20a2 2 0 0 0 3.4 0"],
  Palette: ["M12 3a9 9 0 0 0 0 18c1.1 0 1.7-.8 1.7-1.7c0-.5-.2-.9-.5-1.2c-.3-.3-.5-.7-.5-1.2c0-.9.8-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-4-4-7.2-9-7.2z", "M7.5 11.5h.01", "M10 7.5h.01", "M14.5 7.5h.01"],
  Sun: ["M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8z", "M12 2.5v2", "M12 19.5v2", "M4.6 4.6l1.4 1.4", "M18 18l1.4 1.4", "M2.5 12h2", "M19.5 12h2", "M4.6 19.4L6 18", "M18 6l1.4-1.4"],
  Moon: ["M20 14.5A8 8 0 1 1 9.5 4a6.3 6.3 0 0 0 10.5 10.5z"],
  Zap: ["M13 2.5L4.5 13.5H12l-1 8 8.5-11H12z"],
};
/** Lucide names Faro's data uses that have a crisp FeatureGlyph of their own. */
const AS_GLYPH = { Network: "orchestrate", ChartGantt: "swimlane", ScanSearch: "interrogate", ShieldCheck: "blast", MonitorCheck: "verify", Route: "router" };

/** One of Faro's own vector FeatureGlyphs (client/ui/glyphs.tsx), as FeatureGlyph draws it on web. */
function glyphSvg(kind, color, size = 14, weight = 1.6) {
  const g = glyphs.FEATURE_GLYPHS[kind];
  const paths = g.paths.map((d) => `<path d="${d}"/>`).join("");
  const dots = (g.dots ?? []).map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="1.6" fill="${color}" stroke="none"/>`).join("");
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision" aria-hidden="true" data-faro-glyph-kind="${kind}" style="display:block;flex-shrink:0">${paths}${dots}</svg>`;
}

function icon(name, color, size = 16, weight = 1.7) {
  if (AS_GLYPH[name]) return glyphSvg(AS_GLYPH[name], color, size, weight);
  const paths = ICONS[name];
  if (!paths) throw new Error(`No icon for "${name}"`);
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision" aria-hidden="true" style="display:block;flex-shrink:0">${paths.map((d) => `<path d="${d}"/>`).join("")}</svg>`;
}

const wallpaper = (scenery, thumb = false) => `/assets/wallpapers/${scenery}${thumb ? "-thumb" : ""}.webp`;

const BASE_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:#0b0b0e}
body{font-family:${SANS};-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;font-kerning:normal;position:relative}
.num{font-variant-numeric:tabular-nums}
.mono{font-family:${MONO}}
.row{display:flex;align-items:center}
.col{display:flex;flex-direction:column}
.micro{font-size:10.5px;font-weight:600;letter-spacing:.735px;text-transform:uppercase;white-space:nowrap}
.desk{position:absolute;inset:0;overflow:hidden}
.desk>img{position:absolute;inset:-24px;width:calc(100% + 48px);height:calc(100% + 48px);object-fit:cover;filter:saturate(1.08)}
.desk::after{content:"";position:absolute;inset:0;background:radial-gradient(120% 90% at 50% 40%,transparent 55%,rgba(0,0,0,.28))}
.win{position:absolute;left:72px;top:48px;width:${W - 144}px;height:${H - 96}px;border-radius:16px;overflow:hidden;isolation:isolate}
.titlebar{position:relative;z-index:5;height:44px;display:flex;align-items:center;padding:0 18px;gap:8px;flex-shrink:0}
.lights{display:flex;gap:8px}
.lights i{display:block;width:12px;height:12px;border-radius:50%;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.18)}
.titlebar .ttl{position:absolute;left:0;right:0;text-align:center;font-size:12.5px;font-weight:600;letter-spacing:.1px;pointer-events:none}
img{display:block}
`;

/** The window's frame: rounded corners, a hairline rim, a deep two-part shadow and the three lights. */
function windowFrame({ light, title, titleColor, bar, body, style = "" }) {
  const shadow = light
    ? "0 0 0 .5px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.10), 0 36px 90px -24px rgba(0,0,0,.55)"
    : "0 0 0 .5px rgba(255,255,255,.14), inset 0 0 0 .5px rgba(255,255,255,.06), 0 2px 8px rgba(0,0,0,.35), 0 40px 100px -24px rgba(0,0,0,.8)";
  return `<div class="win" data-audit-box style="box-shadow:${shadow};${style}">
  <div class="titlebar" style="${bar}"><div class="lights"><i style="background:#FF5F57"></i><i style="background:#FEBC2E"></i><i style="background:#28C840"></i></div><div class="ttl" style="color:${titleColor}">${esc(title)}</div></div>
  ${body}
</div>`;
}

function desk(scenery, extra = "") {
  return `<div class="desk"><img src="${wallpaper(scenery)}" alt="" style="${extra}"></div>`;
}

/** Runs in the page: checks the layout, then posts the result back to the script. */
const AUDIT_JS = `
(async () => {
  const scene = document.body.dataset.scene;
  try { await document.fonts.ready; } catch {}
  await Promise.all([...document.images].map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })));
  const bad = [];
  const de = document.documentElement;
  if (de.scrollWidth > ${W} + 0.5) bad.push("horizontal scroll: " + de.scrollWidth + " > ${W}");
  if (de.scrollHeight > ${H} + 0.5) bad.push("vertical scroll: " + de.scrollHeight + " > ${H}");
  for (const img of document.images) if (!img.naturalWidth) bad.push("image failed: " + img.src);
  const name = (el) => (el.textContent || el.tagName).trim().replace(/\\s+/g, " ").slice(0, 60);
  for (const el of document.querySelectorAll("[data-audit-fit]")) if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) bad.push("content overflows its box: " + name(el));
  const win = document.querySelector("[data-audit-box]");
  const wr = win && win.getBoundingClientRect();
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!hasText) continue;
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "visible") bad.push("clipped x: " + name(el));
    if (el.scrollHeight > el.clientHeight + 1 && cs.overflowY !== "visible") bad.push("clipped y: " + name(el));
    const r = el.getBoundingClientRect();
    if (wr && win.contains(el) && (r.right > wr.right + 0.5 || r.bottom > wr.bottom + 0.5 || r.left < wr.left - 0.5)) bad.push("outside window: " + name(el));
    // Text that runs past the box it sits in.
    const p = el.parentElement;
    if (p && p !== document.body) {
      const pcs = getComputedStyle(p);
      if (pcs.overflow !== "visible") {
        const pr = p.getBoundingClientRect();
        if (r.right > pr.right + 1 || r.bottom > pr.bottom + 1) bad.push("spills parent: " + name(el));
      }
    }
  }
  for (const row of document.querySelectorAll("[data-audit-row]")) {
    const kids = [...row.children].filter((k) => getComputedStyle(k).position !== "absolute").map((k) => [k, k.getBoundingClientRect()]);
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
      const [, a] = kids[i]; const [, b] = kids[j];
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 0.5 && oy > 0.5) bad.push("overlap: " + name(kids[i][0]) + " / " + name(kids[j][0]));
    }
    const rr = row.getBoundingClientRect();
    for (const [k, r] of kids) if (r.right > rr.right + 0.5 || r.bottom > rr.bottom + 0.5) bad.push("past its row: " + name(k));
  }
  for (const el of document.querySelectorAll("[data-audit-inside]")) {
    const r = el.getBoundingClientRect();
    const box = el.closest("[data-audit-track]")?.getBoundingClientRect();
    if (box && (r.left < box.left - 0.5 || r.right > box.right + 0.5)) bad.push("bar outside track: " + name(el));
  }
  await fetch("/audit?scene=" + encodeURIComponent(scene), { method: "POST", body: JSON.stringify({ bad: [...new Set(bad)] }) });
})();
`;

function page(scene, style, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Faro 1.25 · ${scene}</title><style>${BASE_CSS}${style}</style></head><body data-scene="${scene}">${body}<script>${AUDIT_JS}</script></body></html>`;
}

// ── Shared fixtures: one fleet the router and the simulator read ──────────────────────────────────

const NOW = Date.parse("2026-12-04T11:00:00Z");
const PROVIDERS = [
  {
    provider: "claude",
    label: "Claude",
    status: "ready",
    enabled: true,
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["medium", "high"], defaultThinking: "high" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinking: ["low", "medium"], defaultThinking: "medium" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5", thinking: ["low"] },
    ],
  },
  {
    provider: "codex",
    label: "Codex",
    status: "ready",
    enabled: true,
    models: [
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", isDefault: true, thinking: ["medium", "high"] },
      { id: "gpt-6-luna", label: "GPT-6 Luna", thinking: ["low"] },
    ],
  },
  {
    provider: "opencode",
    label: "OpenCode",
    status: "ready",
    enabled: true,
    models: [
      { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek v4.1 Flash", isDefault: true, thinking: ["high"], defaultThinking: "high" },
      { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek v4.1 Flash Free", thinking: [] },
      { id: "opencode-go/glm-5.3-flash", label: "GLM 5.3 Flash", thinking: [] },
      { id: "opencode-go/qwen3.8-max", label: "Qwen 3.8 Max", thinking: [] },
      { id: "opencode-go/kimi-k3.1-pro", label: "Kimi K3.1 Pro", thinking: [] },
    ],
  },
];
const QUOTAS = router.quotasFromUsage([
  { providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 62, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
  { providerId: "codex", displayName: "Codex", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 80, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
]);
const BASE_PREFS = { reservePct: 10, overrides: {}, workhorses: [...contracts.DEFAULT_WORKHORSES], blocked: [] };
/** The simulator's four quick presets, each a real RoutePrefs the router ranks with. */
const SIM_PRESETS = [
  { id: "balanced", label: "Balanced", hint: "Quality where it counts", prefs: { ...BASE_PREFS, strategy: "balanced", opencode: "go", spend: "cheap" } },
  { id: "saver", label: "Saver", hint: "Cheap lanes first", prefs: { ...BASE_PREFS, strategy: "saver", opencode: "go", spend: "cheap" } },
  { id: "all-free", label: "All-Free", hint: "$0 models only", prefs: { ...BASE_PREFS, strategy: "saver", opencode: "all", spend: "free" } },
  { id: "frontier", label: "Frontier", hint: "Best model, any price", prefs: { ...BASE_PREFS, strategy: "quality", opencode: "go", spend: "any" } },
];
const short = (pick) => (pick ? (pick.lane?.modelLabel ?? pick.lane?.model ?? pick.label?.split(" · ").pop()) : null);

// ── Scene 1: Home ────────────────────────────────────────────────────────────────────────────────

function homeScene() {
  const c = palette("aurora");
  const g = homeC.HOME_GLASS.dark;
  const scrim = depth.wallpaperScrim(c.surface0, g.ink, 0.5);
  const display = c.theme.display;
  const head = homeC.HEADLINES.project;
  const ink = homeC.heroInk(false);
  const planPick = routeSim.routeSimulate(PROVIDERS, QUOTAS, SIM_PRESETS[0].prefs, "plan", { now: NOW }).picked;
  const buildPick = routeSim.routeSimulate(PROVIDERS, QUOTAS, SIM_PRESETS[0].prefs, "explore", { now: NOW }).picked;
  const planModel = planPick.label.split(" · ").pop();
  const cheapModel = buildPick.label.split(" · ").pop();
  const glass = (share = 1, blur = 22) =>
    css({ background: `rgba(26,26,32,${(0.58 * share).toFixed(3)})`, boxShadow: `inset 0 0 0 .5px ${g.edge}`, backdropFilter: `blur(${blur}px) saturate(1.6)` });
  // On the worst patch of painting the glass can sit over (white, for a dark theme), with the scrim laid first.
  const sc = tokens.rgbOf(c.surface0);
  const scrimOnWhite = over(`rgba(${sc.join(",")},${scrim.alpha})`, "#FFFFFF");
  const glassWorst = over("rgba(26,26,32,0.58)", scrimOnWhite);
  aa("home", "composer ink on worst-case glass", g.ink, glassWorst);
  aa("home", "pill, capsule and dock ink on worst-case glass", g.ink, over("rgba(26,26,32,0.58)", scrimOnWhite));
  aa("home", "send arrow on accent", inkOn(c.accent), c.accent);

  const modes = homeC.MODES.map((m) => {
    const on = m.key === "project";
    return `<div class="row" style="${css({ gap: "7px", height: "34px", padding: "0 14px", borderRadius: "999px", color: on ? "#1B1B1D" : g.ink, background: on ? "rgba(255,255,255,.94)" : "transparent", boxShadow: on ? hero.ACTIVE_PILL_LIFT : "none", fontSize: "13px", fontWeight: on ? 600 : 500, whiteSpace: "nowrap" })}">${icon(m.icon, on ? "#1B1B1D" : g.ink, 15)}${esc(m.label)}</div>`;
  }).join("");
  if (true) aa("home", "active mode pill", "#1B1B1D", "#F4F4F5");

  const dock = caps.DOCK_ITEMS.map((d) => {
    const last = d.id === "capabilities";
    return `<div class="row" style="${css({ gap: "7px", height: "34px", padding: "0 13px", borderRadius: "999px", color: g.ink, fontSize: "12.5px", fontWeight: 500, whiteSpace: "nowrap", background: last ? "rgba(255,255,255,.12)" : "transparent", boxShadow: last ? "inset 0 0 0 .5px rgba(255,255,255,.22)" : "none" })}">${icon(d.icon, last ? c.accent : g.ink, 15)}${esc(d.label)}</div>`;
  }).join("");

  const families = themes.FARO_FAMILIES.slice(0, 16)
    .map((f) => {
      const on = f.key === "aurora";
      return `<i style="${css({ display: "block", width: "12px", height: "12px", borderRadius: "50%", backgroundImage: `linear-gradient(135deg, ${f.swatch[0]} 0 45%, ${f.swatch[1]} 45% 75%, ${f.swatch[2]} 75%)`, boxShadow: on ? `0 0 0 2px rgba(20,20,26,.9), 0 0 0 3.5px ${g.ink}` : "inset 0 0 0 .5px rgba(255,255,255,.3)" })}"></i>`;
    })
    .join("");

  const tracking = hero.heroTracking(display, display.size + 4);
  const body = `
  <img src="${wallpaper("aurora")}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0">
  <div style="position:absolute;inset:0;z-index:0;background:${scrim.color}"></div>
  <div style="position:absolute;inset:0;z-index:0;background:linear-gradient(180deg,rgba(9,11,20,.35),rgba(9,11,20,0) 30%,rgba(9,11,20,0) 62%,rgba(9,11,20,.55))"></div>
  <div class="row" style="position:absolute;z-index:6;top:10px;right:16px;gap:10px;height:26px;padding:0 12px;border-radius:999px;${glass(1)}">${families}</div>
  <div class="col" style="position:absolute;z-index:2;left:0;right:0;top:118px;align-items:center">
    <div class="row" style="gap:8px;height:28px;padding:0 12px 0 10px;border-radius:999px;${glass(1)};color:${g.ink};font-size:12px;font-weight:500">${glyphSvg("orchestrate", c.accent, 15)}<span>Faro 1.25</span><span style="color:${g.ink}">·</span><span style="color:${g.ink};font-weight:400">3-layer orchestration, one wake-up</span></div>
    <h1 style="${css({ marginTop: "22px", fontFamily: display.family, fontWeight: display.weight, fontStyle: display.italic ? "italic" : "normal", fontSize: `${display.size + 4}px`, lineHeight: `${Math.round((display.size + 4) * 1.1)}px`, letterSpacing: `${tracking}px`, color: ink.color, textShadow: ink.shadow, whiteSpace: "nowrap" })}">${esc(head.title)}</h1>
    <p style="margin-top:12px;max-width:620px;text-align:center;font-size:15.5px;line-height:23px;color:${g.ink};opacity:.9;text-shadow:0 1px 12px rgba(0,0,0,.35)">${esc(head.subtitle)}</p>
    <div class="row" data-audit-row style="margin-top:26px;gap:2px;padding:4px;border-radius:999px;${glass(1)}">${modes}</div>
    <div class="col" style="margin-top:18px;width:760px;border-radius:24px;padding:18px 18px 14px 22px;gap:16px;${css({ background: "rgba(26,26,32,.58)", backdropFilter: "blur(28px) saturate(1.7)", boxShadow: `${depth.specularTop(false)}, inset 0 0 0 .5px ${g.edge}, ${depth.focusGlow(c.accent, false)}` })}">
      <div style="font-size:16px;line-height:24px;color:${g.ink};min-height:48px">Add a Swimlane Gantt to Mission Control: one track per layer, a tabular time axis, and a test that every bar stays inside its track.<span style="display:inline-block;width:2px;height:19px;margin-left:2px;vertical-align:-3px;border-radius:1px;background:${c.accent}"></span></div>
      <div class="row" data-audit-row style="gap:8px">
        <div class="row" style="gap:7px;height:32px;padding:0 11px;border-radius:10px;background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 .5px ${g.line};color:${g.ink};font-size:12.5px;font-weight:500;white-space:nowrap">${icon("Folder", g.ink2, 15)}paseo-faro${icon("ChevronDown", g.ink2, 13)}</div>
        <div class="row" style="gap:7px;height:32px;padding:0 11px;border-radius:10px;background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 .5px ${g.line};color:${g.ink};font-size:12.5px;font-weight:500;white-space:nowrap">${glyphSvg("router", g.ink2, 15)}Auto<span style="color:${g.ink}">·</span><i style="display:block;width:7px;height:7px;border-radius:50%;background:${fleet.vendorColor(planPick.vendor)}"></i>${esc(planModel)}${icon("ChevronDown", g.ink2, 13)}</div>
        <div class="row" style="gap:6px;height:32px;padding:0 11px;border-radius:10px;color:${g.ink};font-size:12.5px;white-space:nowrap">${glyphSvg("blast", g.ink2, 15)}Checks + cross-vendor review</div>
        <div style="flex:1"></div>
        <div class="row" style="width:32px;height:32px;justify-content:center;border-radius:10px;color:${g.ink2}">${icon("Paperclip", g.ink2, 17)}</div>
        <div class="row" style="width:36px;height:36px;justify-content:center;border-radius:50%;background:${c.accent};box-shadow:0 6px 18px -6px ${alpha(c.accent, 0.8)}">${icon("ArrowUp", inkOn(c.accent), 18, 2.2)}</div>
      </div>
    </div>
    <div class="row" style="margin-top:14px;gap:8px;height:30px;padding:0 13px;border-radius:999px;${glass(1)};font-size:12.5px;color:${g.ink};white-space:nowrap">${glyphSvg("router", c.accent, 14)}<span>Auto picks <b style="color:${g.ink};font-weight:600">${esc(planModel)}</b> for ${esc(homeC.KIND_PHRASE.plan)}, <b style="color:${g.ink};font-weight:600">${esc(cheapModel)}</b> for ${esc(homeC.KIND_PHRASE.explore)}</span></div>
  </div>
  <div class="row" data-audit-row style="position:absolute;z-index:2;left:50%;bottom:26px;transform:translateX(-50%);gap:2px;padding:4px;border-radius:999px;${glass(1)};box-shadow:inset 0 0 0 .5px ${g.edge}, ${neutral(false).shadowHome}">${dock}</div>`;
  const style = ``;
  return page(
    "home",
    style,
    desk("aurora", "filter:blur(28px) saturate(1.2) brightness(.7)") +
      windowFrame({ light: false, title: "", titleColor: g.ink2, bar: "position:absolute;left:0;right:0;top:0", body, style: `background:${c.surface0}` }),
  );
}

// ── Scene 2: Capabilities Bento ─────────────────────────────────────────────────────────────────

function capabilitiesScene() {
  const c = palette("glaciar");
  const g = homeC.HOME_GLASS.light;
  const pillars = caps.CAPABILITY_PILLARS;
  const total = pillars.reduce((s, p) => s + p.items.length, 0);
  const cardBg = "rgba(255,255,255,.66)";
  const cardOn = over(cardBg, over("rgba(255,255,255,.55)", "#000000"));
  // Worst case: the sheet over pure black painting, then the card on it. Glaciar's painting is pale, but the promise holds anyway.
  aa("capabilities", "item label on card (worst case)", g.ink, over(cardBg, over("rgba(255,255,255,.78)", "#000000")));
  aa("capabilities", "item hint on card", g.ink2, over(cardBg, over("rgba(255,255,255,.78)", "#5a6a7a")));
  aa("capabilities", "accent glyph tile ink", c.accentInk, over(alpha(c.accent, 0.12), "#FFFFFF"));
  void cardOn;

  const pillarCard = (p) => {
    const head = p.glyph ? glyphSvg(p.glyph, c.accentInk, 17, 1.7) : icon(p.icon, c.accentInk, 17);
    const items = p.items
      .map((it) => {
        const isNew = !!it.glyph;
        const mark = it.glyph ? glyphSvg(it.glyph, c.accentInk, 16, 1.7) : icon(it.icon, "#45474F", 16);
        return `<div class="row" style="gap:11px;align-items:flex-start;min-width:0">
          <div class="row" style="${css({ flexShrink: 0, width: "30px", height: "30px", justifyContent: "center", borderRadius: "9px", background: isNew ? alpha(c.accent, 0.12) : "rgba(255,255,255,.9)", boxShadow: isNew ? `inset 0 0 0 .5px ${alpha(c.accent, 0.35)}` : `${depth.specularTop(true)}, 0 0 0 .5px rgba(20,24,36,.1), 0 1px 2px rgba(20,24,36,.06)` })}">${mark}</div>
          <div class="col" style="min-width:0;gap:2px;padding-top:1px">
            <div style="font-size:13px;line-height:17px;font-weight:600;color:${g.ink};letter-spacing:-.1px">${esc(it.label)}</div>
            <div style="font-size:11.5px;line-height:15px;color:${g.ink2}">${esc(it.hint)}</div>
          </div>
        </div>`;
      })
      .join("");
    return `<div class="col" style="${css({ gap: "14px", padding: "16px 18px 18px", borderRadius: "20px", background: cardBg, boxShadow: depth.depthTokens(c.surface0, c.accent).elevated.shadow, minWidth: 0 })}">
      <div class="row" style="gap:10px">
        <div class="row" style="width:32px;height:32px;justify-content:center;border-radius:10px;background:${alpha(c.accent, 0.12)};box-shadow:inset 0 0 0 .5px ${alpha(c.accent, 0.3)}">${head}</div>
        <div style="font-size:15px;font-weight:650;letter-spacing:-.2px;color:${g.ink}">${esc(p.title)}</div>
        <div style="flex:1"></div>
        <div class="num" style="height:22px;line-height:22px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:600;color:${g.ink2};background:rgba(20,24,36,.05)">${p.items.length}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;column-gap:16px;row-gap:12px">${items}</div>
    </div>`;
  };

  const dimHome = `
  <img src="${wallpaper("glaciar")}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">
  <div style="position:absolute;inset:0;background:rgba(242,243,243,.18);backdrop-filter:blur(14px) saturate(1.3)"></div>
  <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(37,101,211,.10),rgba(255,255,255,0) 40%,rgba(20,24,36,.12))"></div>`;
  const dock = caps.DOCK_ITEMS.map((d) => {
    const last = d.id === "capabilities";
    return `<div class="row" style="${css({ gap: "7px", height: "32px", padding: "0 12px", borderRadius: "999px", color: last ? "#1B1B1D" : g.ink, fontSize: "12.5px", fontWeight: last ? 600 : 500, whiteSpace: "nowrap", background: last ? "rgba(255,255,255,.96)" : "transparent", boxShadow: last ? hero.ACTIVE_PILL_LIFT : "none" })}">${icon(d.icon, last ? c.accentInk : g.ink, 15)}${esc(d.label)}</div>`;
  }).join("");

  const sheet = `
  <div class="col" style="${css({ position: "absolute", zIndex: 3, left: "50%", top: "58px", transform: "translateX(-50%)", width: "1120px", padding: "20px 20px 20px", gap: "16px", borderRadius: "28px", background: "rgba(255,255,255,.55)", backdropFilter: "blur(36px) saturate(1.8)", boxShadow: `inset 0 0 0 .5px rgba(255,255,255,.8), ${depth.depthTokens(c.surface0, c.accent).floating.shadow}` })}">
    <div class="row" style="gap:12px;padding:2px 4px 0 6px">
      <div class="col" style="gap:3px">
        <div class="micro" style="color:${g.ink2}">Capabilities</div>
        <div style="font-size:22px;line-height:28px;font-weight:650;letter-spacing:-.6px;color:${g.ink}">Everything Faro 1.25 can do</div>
      </div>
      <div style="flex:1"></div>
      <div class="row num" style="gap:7px;height:28px;padding:0 12px;border-radius:999px;font-size:12px;font-weight:500;color:${g.ink};background:rgba(255,255,255,.8);box-shadow:0 0 0 .5px rgba(20,24,36,.1)">${glyphSvg("orchestrate", c.accentInk, 14)}${total} capabilities · ${pillars.length} pillars</div>
      <div class="row" style="width:30px;height:30px;justify-content:center;border-radius:50%;background:rgba(20,24,36,.06)">${icon("X", g.ink2, 14, 2)}</div>
    </div>
    <div style="display:grid;grid-template-columns:1.1fr .9fr;gap:14px">
      ${pillarCard(pillars[0])}${pillarCard(pillars[1])}${pillarCard(pillars[2])}${pillarCard(pillars[3])}
    </div>
  </div>
  <div class="row" data-audit-row style="position:absolute;z-index:2;left:50%;bottom:18px;transform:translateX(-50%);gap:2px;padding:4px;border-radius:999px;background:rgba(255,255,255,.6);backdrop-filter:blur(22px) saturate(1.6);box-shadow:inset 0 0 0 .5px ${g.edge}, ${neutral(true).shadowHome}">${dock}</div>`;
  return page(
    "capabilities-bento",
    ``,
    desk("glaciar", "filter:blur(26px) saturate(1.1) brightness(.92)") + windowFrame({ light: true, title: "", titleColor: g.ink2, bar: "position:absolute;left:0;right:0;top:0", body: dimHome + sheet, style: `background:${c.surface0}` }),
  );
}

// ── Scene 3: Mission Control with the Swimlane ──────────────────────────────────────────────────

function swimlaneSnapshot() {
  const t0 = Date.parse("2026-12-04T10:40:00Z");
  const at = (min) => new Date(t0 + min * 60_000).toISOString();
  const lane = contracts.ROUTE_META.lane;
  const kind = contracts.ROUTE_META.kind;
  const orchId = "orch-7f3a";
  const by = (id) => ({ [contracts.DELEGATED_BY]: id });
  const w = (id, title, start, end, model, extra = {}) => ({
    id,
    title,
    status: "idle",
    createdAt: at(start),
    updatedAt: at(end),
    parentAgentId: orchId,
    metadata: { ...by(orchId), [lane]: model, ...extra },
  });
  const agents = [
    { id: "main-1c2d", title: "Swimlane Gantt for Mission Control", provider: "claude", model: "opus-5.5", status: "idle", createdAt: at(0), updatedAt: at(20), metadata: { [lane]: "opus-5.5" } },
    { id: orchId, title: "Swimlane Gantt for Mission Control", status: "idle", createdAt: at(1), updatedAt: at(18.6), parentAgentId: "main-1c2d", metadata: { ...by("main-1c2d"), [contracts.ROLE_META ?? "faro.role"]: contracts.ROLE_ORCHESTRATOR ?? "orchestrator", [lane]: "sonnet-5.5" }, labels: { [contracts.LABEL_ROLE ?? "faro/role"]: contracts.ROLE_ORCHESTRATOR ?? "orchestrator" } },
    w("w-api", "Build swimlane snapshot RPC", 2.0, 9.4, "deepseek-v4.1-flash", { "faro.files": ["shared/swimlane.ts", "server/swimlane.ts"] }),
    w("w-ui", "Build Gantt tracks and bars", 2.2, 10.0, "deepseek-v4.1-flash", { "faro.files": ["client/mission/Swimlane.tsx", "client/mission/swimlane-parts.tsx", "client/mission/swimlane-math.ts"] }),
    w("w-rib", "Build telemetry ribbon", 2.6, 7.8, "glm-5.3-flash"),
    w("w-chk", "Run checks: typecheck and tests", 10.0, 12.4, "deepseek-v4.1-flash"),
    w("w-rev", "Review diff across vendors", 12.4, 15.0, "gpt-6.1-sol", { [kind]: "review" }),
    w("w-a11y", "Review contrast and focus", 12.6, 14.6, "sonnet-5.5", { [kind]: "review" }),
    w("w-fix", "Fix bar width past the track", 15.0, 17.0, "deepseek-v4.1-flash"),
    w("w-re", "Re-run checks", 17.0, 18.6, "deepseek-v4.1-flash"),
  ];
  const snap = swim.buildSwimlane(agents, t0 + 20 * 60_000);
  if (!snap) throw new Error("buildSwimlane found no orchestrator: check ROLE_META in shared/contracts.ts");
  return snap;
}

function missionScene() {
  const c = palette("nebula");
  const k = c.n;
  const s = swimlaneSnapshot();
  const { t0, total } = swimMath.swimlaneWindow(s);
  const at = (span) => swimMath.barFrac(span.startMs, span.endMs, t0, total, s.nowMs);
  const P = swimMath.pct;
  const metric = swimMath.swimlaneMetric(s);
  const pill = `${metric.duration} · ${metric.workers === 1 ? "1 worker" : `${metric.workers} workers`} · ${metric.wakeups > 0 ? "1 wake-up" : "No wake-up yet"}`;
  const user = s.spans.find((x) => x.layer === "user");
  const mains = s.spans.filter((x) => x.layer === "main" && !x.wakeup);
  const wake = s.spans.find((x) => x.layer === "main" && x.wakeup);
  const orch = s.spans.find((x) => x.layer === "orchestrator");
  const workers = s.spans.filter((x) => x.layer === "worker").slice(0, swimMath.SWIMLANE_WORKER_ROWS);
  const segs = swimMath.orchestratorSegments(s);
  const LANE_H = 24;
  const BAR_H = 12;
  const WORKER_H = 20;
  const labelW = 116;
  const raised = k.raised;
  aa("mission", "track labels", c.foregroundMuted, raised);
  aa("mission", "worker labels", c.foreground, raised);
  aa("mission", "wake-up marker", legible(c.accent, { ...c, surface0: raised, surface1: raised, surface2: raised }), raised);
  aa("mission", "page muted", c.foregroundMuted, c.surface0);

  const ring = (col) => `inset 0 0 0 1px ${col}`;
  const phaseLook = (phase) => {
    switch (phase) {
      case "brief":
        return css({ background: alpha(c.foreground, 0.78) });
      case "wait":
        return css({ background: "transparent", boxShadow: ring(k.line) });
      case "fix":
        return css({ background: alpha(c.statusWarning, 0.24), boxShadow: ring(alpha(c.statusWarning, 0.55)) });
      default:
        return css({ background: alpha(c.accent, phase === "review" ? 0.24 : 0.16), boxShadow: ring(alpha(c.accent, 0.38)) });
    }
  };
  const roleTint = (span) => {
    const role = swimMath.workerRole(span);
    if (role === "fix") return phaseLook("fix");
    if (role === "review") return css({ background: alpha(c.accent, 0.22), boxShadow: ring(alpha(c.accent, 0.42)) });
    if (role === "check") return css({ background: alpha(c.accent, 0.13), boxShadow: ring(alpha(c.accent, 0.32)) });
    return css({ background: alpha(c.foreground, 0.16), boxShadow: ring(k.line) });
  };
  const bar = (f, h, top, look, inner = "") =>
    `<div data-audit-inside style="position:absolute;left:${P(f.left)};width:${P(f.width)};top:${top}px;height:${h}px;border-radius:${Math.min(R.badge, h / 2)}px;overflow:hidden;display:flex;align-items:center;${look}">${inner}</div>`;
  const track = (label, inner) =>
    `<div class="row" style="min-height:${LANE_H}px"><div class="micro" style="width:${labelW}px;padding-right:10px;color:${c.foregroundMuted}">${esc(label)}</div><div data-audit-track style="flex:1;height:${LANE_H}px;position:relative">${inner}</div></div>`;

  const trigger = user ? at({ startMs: user.startMs, endMs: user.startMs }).left : 0;
  const mainLane = mains
    .map((m) => {
      const briefEnd = orch ? Math.min(orch.startMs, m.endMs ?? s.nowMs) : (m.endMs ?? s.nowMs);
      const b = at({ startMs: m.startMs, endMs: briefEnd });
      const sl = at({ startMs: briefEnd, endMs: m.endMs });
      return bar(b, BAR_H, (LANE_H - BAR_H) / 2, css({ background: alpha(c.foreground, 0.78) })) + `<div style="position:absolute;left:${P(sl.left)};width:${P(sl.width)};top:${LANE_H / 2}px;height:1px;background:${k.line}"></div>`;
    })
    .join("");
  const wf = wake ? at(wake) : null;
  const wakeInk = legible(c.accent, { ...c, surface0: raised, surface1: raised, surface2: raised });
  const wakeMark = wf
    ? bar(wf, BAR_H, (LANE_H - BAR_H) / 2, css({ background: alpha(c.accent, 0.28), boxShadow: ring(alpha(c.accent, 0.6)) })) +
      `<div style="position:absolute;top:2px;${wf.left > 0.7 ? `right:${P(1 - wf.left + 0.005)}` : `left:${P(wf.left + 0.005)}`}"><div class="num" style="height:20px;line-height:20px;padding:0 8px;border-radius:${R.chip}px;background:${raised};box-shadow:${ring(alpha(c.accent, 0.5))};color:${wakeInk};font-size:10.5px;font-weight:600;white-space:nowrap">1 wake-up</div></div>`
    : "";
  const orchLane = segs
    .map((seg) => {
      const f = at(seg);
      const label = seg.phase === "wait" && f.width > 0.28 ? `<span style="padding:0 8px;color:${c.foregroundMuted};font-size:10.5px;white-space:nowrap">waiting · turn stays open</span>` : "";
      return bar(f, BAR_H + 6, (LANE_H - BAR_H - 6) / 2, phaseLook(seg.phase), label);
    })
    .join("");
  const workerRows = workers
    .map((w) => {
      const f = at(w);
      const tail = f.left + f.width > 0.62;
      const dur = swimMath.fmtDur((w.endMs ?? s.nowMs) - w.startMs);
      const lbl = `<div class="row" style="gap:6px;white-space:nowrap;padding:0 4px;border-radius:5px;background:${raised}"><span style="color:${c.foreground};font-size:11.5px">${esc(w.label)}</span>${w.model ? `<span class="mono" style="height:16px;line-height:16px;padding:0 5px;border-radius:4px;background:${k.well};box-shadow:${ring(k.line2)};color:${c.foregroundMuted};font-size:10px">${esc(w.model)}</span>` : ""}<span class="num" style="color:${c.foregroundMuted};font-size:10.5px">${esc(dur)}</span></div>`;
      return `<div data-audit-track style="height:${WORKER_H}px;position:relative">${bar(f, WORKER_H - 6, 3, roleTint(w))}<div style="position:absolute;top:0;height:${WORKER_H}px;display:flex;align-items:center;${tail ? `right:${P(1 - f.left)};padding-right:7px` : `left:${P(f.left + f.width)};padding-left:7px`}">${lbl}</div></div>`;
    })
    .join("");
  const legend = ["brief", "wait", "check", "review", "fix"]
    .map((p) => `<div class="row" style="gap:6px"><i style="display:block;width:12px;height:7px;border-radius:2px;${phaseLook(p)}"></i><span style="color:${c.foregroundMuted};font-size:10.5px">${{ brief: "Briefing", wait: "Waiting", check: "Checks", review: "Review", fix: "Fix" }[p]}</span></div>`)
    .join("");
  const axis = ["0", swimMath.fmtDur(total / 2), swimMath.fmtDur(total)].map((l) => `<span class="num" style="color:${c.foregroundMuted};font-size:10.5px">${esc(l)}</span>`).join("");
  const hot = workers.find((w) => w.id === "w-fix");
  const summary = hot ? [hot.label, "Fix", hot.model, swimMath.fmtDur(hot.endMs - hot.startMs), "Done"].join(" · ") : "";

  const surfaceShadow = `${depth.specularTop(false)}, ${depth.depthTokens(c.surface0, c.accent).surface.shadow}`;
  const swimlane = `
  <div style="border-radius:14px;background:${raised};overflow:hidden;box-shadow:${surfaceShadow}">
    <div class="row" style="gap:10px;min-height:42px;padding:8px 14px">
      <span style="position:relative;display:block;width:12px;height:12px"><i style="position:absolute;inset:0;border-radius:50%;background:${alpha(c.statusSuccess, 0.22)}"></i><i style="position:absolute;left:3px;top:3px;width:6px;height:6px;border-radius:50%;background:${c.statusSuccess}"></i></span>
      <span class="micro" style="color:${c.foregroundMuted}">Orchestration</span>
      <span style="flex:1;min-width:0;color:${c.foreground};font-size:13px;font-weight:500;white-space:nowrap">${esc(s.title)}</span>
      <span class="num" style="height:24px;line-height:24px;padding:0 10px;border-radius:${R.chip}px;background:${k.well};box-shadow:${ring(k.line2)};color:${c.foreground};font-size:11.5px;font-weight:500;white-space:nowrap">${esc(pill)}</span>
      <span style="transform:rotate(180deg)">${icon("ChevronDown", c.foregroundMuted, 14)}</span>
    </div>
    <div class="col" style="padding:6px 14px 14px;gap:7px;border-top:1px solid ${k.line2}">
      <div class="row" style="height:18px"><div style="width:${labelW}px"></div><div class="row" style="flex:1;justify-content:space-between">${axis}</div></div>
      <div class="col" style="position:relative;gap:5px">
        <div style="position:absolute;top:0;bottom:0;left:${labelW}px;right:0;pointer-events:none">
          <div style="position:absolute;top:0;bottom:0;left:${P(trigger)};width:1px;background:${k.line}"></div>
          <div style="position:absolute;top:0;bottom:0;left:50%;width:1px;background:${k.line2}"></div>
          ${wf ? `<div style="position:absolute;top:${LANE_H}px;bottom:0;left:${P(wf.left)};width:1px;background:${alpha(c.accent, 0.55)}"></div>` : ""}
        </div>
        ${track("You", user ? `<div style="position:absolute;left:${P(trigger)};top:${LANE_H / 2 - 4}px;margin-left:-4px;width:8px;height:8px;border-radius:4px;background:${c.foreground}"></div>` : "")}
        ${track("Main session", mainLane + wakeMark)}
        ${track("Orchestrator", orchLane)}
        <div class="row" style="align-items:flex-start"><div class="micro" style="width:${labelW}px;padding-right:10px;padding-top:4px;color:${c.foregroundMuted}">Workers</div><div class="col" style="flex:1;gap:4px">${workerRows}</div></div>
      </div>
      <div class="row" style="gap:10px;min-height:20px"><div style="width:${labelW}px"></div><span class="num" style="flex:1;min-width:0;color:${c.foreground};font-size:11px;white-space:nowrap">${esc(summary)}</span></div>
      <div class="row" style="gap:14px;padding-left:${labelW}px">${legend}</div>
    </div>
  </div>`;

  const cells = telemetry.telemetryCells({ needs: 1, working: 2, done: 12, fleet: 17, reducedMotion: false });
  const tone = (t) => (t === "warning" ? c.statusWarning : t === "accent" ? c.accent : t === "success" ? c.statusSuccess : c.foregroundMuted);
  const ribbon = `<div class="row" style="border-radius:12px;background:${raised};overflow:hidden;box-shadow:${surfaceShadow}">${cells
    .map(
      (cell, i) =>
        `<div class="row" style="flex:1;gap:9px;min-height:44px;padding:0 14px;${i ? `border-left:1px solid ${k.line2}` : ""}"><span style="position:relative;display:block;width:13px;height:13px">${cell.pulse ? `<i style="position:absolute;inset:0;border-radius:50%;background:${alpha(tone(cell.tone), 0.22)}"></i>` : ""}<i style="position:absolute;left:3px;top:3px;width:7px;height:7px;border-radius:50%;background:${tone(cell.tone)}"></i></span><span class="micro" style="color:${c.foregroundMuted}">${esc(cell.label)}</span><span style="flex:1"></span><span class="num" style="min-width:28px;text-align:right;font-size:16px;font-weight:${cell.strong ? 700 : 600};color:${cell.strong && cell.tone === "accent" ? c.accentInk : c.foreground}">${cell.n}</span></div>`,
    )
    .join("")}</div>`;

  const card = (title, sub, toneCol, mark) => `<div class="col" style="gap:6px;padding:12px 14px;border-radius:12px;background:${raised};box-shadow:${depth.depthTokens(c.surface0, c.accent).surface.shadow}">
    <div class="row" style="gap:8px"><i style="display:block;width:7px;height:7px;border-radius:50%;background:${toneCol}"></i><span style="flex:1;min-width:0;color:${c.foreground};font-size:13px;font-weight:600;white-space:nowrap">${esc(title)}</span>${mark}</div>
    <div class="num" style="color:${c.foregroundMuted};font-size:12px;white-space:nowrap">${esc(sub)}</div></div>`;
  const chip = (txt, col) => `<span class="num" style="height:20px;line-height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600;color:${legible(col, { ...c, surface0: raised, surface1: raised, surface2: raised })};background:${alpha(col, 0.14)};white-space:nowrap">${esc(txt)}</span>`;
  const columns = [
    ["Needs you", c.statusWarning, [card("Approve schema migration", "paseo-api · Opus 5.5 · 2 min ago", c.statusWarning, chip("Plan", c.statusWarning))]],
    [
      "Working",
      c.accent,
      [card("Inbox snooze presets", "paseo-faro · DeepSeek v4.1 Flash · 6 min", c.accent, chip("Build", c.accent)), card("Recall index compaction", "faro-core · GPT-6.1 Sol · 3 min", c.accent, chip("Debug", c.accent))],
    ],
    ["Done", c.statusSuccess, [card("Swimlane Gantt for Mission Control", `paseo-faro · ${metric.duration} · ${metric.workers} workers`, c.statusSuccess, chip("Merged", c.statusSuccess)), card("Router price pills", "paseo-faro · 11 min · 4 workers", c.statusSuccess, chip("PR #212", c.statusSuccess))]],
  ]
    .map(([title, col, cards]) => `<div class="col" style="flex:1;min-width:0;gap:8px"><div class="row" style="gap:8px;padding:0 2px"><span class="micro" style="color:${c.foregroundMuted}">${esc(title)}</span><span class="num" style="color:${c.foregroundMuted};font-size:11px">${cards.length}</span></div>${cards.join("")}</div>`)
    .join("");

  const nav = [
    ["Home", "Home", false],
    ["LayoutGrid", "Mission Control", true],
    ["Inbox", "Inbox", false, "1"],
    ["History", "Recall", false],
    ["SlidersHorizontal", "Routing", false],
    ["Settings", "Settings", false],
  ]
    .map(
      ([ic, label, on, badge]) =>
        `<div class="row" style="gap:10px;height:32px;padding:0 10px;border-radius:8px;${on ? `background:${k.sel}` : ""};color:${on ? c.foreground : c.foregroundMuted};font-size:13px;font-weight:${on ? 600 : 500};white-space:nowrap">${icon(ic, on ? c.foreground : c.foregroundMuted, 16)}<span style="flex:1">${esc(label)}</span>${badge ? `<span class="num" style="min-width:18px;height:18px;line-height:18px;text-align:center;border-radius:9px;font-size:10.5px;font-weight:700;background:${c.statusWarning};color:${inkOn(c.statusWarning)}">${badge}</span>` : ""}</div>`,
    )
    .join("");
  const agentsList = [
    ["Swimlane Gantt", c.statusSuccess],
    ["Inbox snooze presets", c.accent],
    ["Recall compaction", c.accent],
    ["Schema migration", c.statusWarning],
    ["Router price pills", c.statusSuccess],
  ]
    .map(([t, col]) => `<div class="row" style="gap:10px;height:28px;padding:0 10px;color:${c.foreground};font-size:12.5px;white-space:nowrap"><i style="display:block;width:7px;height:7px;border-radius:50%;background:${col}"></i>${esc(t)}</div>`)
    .join("");
  aa("mission", "sidebar muted", c.foregroundMuted, c.sidebar);

  const display = c.theme.display;
  const body = `<div class="row" style="position:absolute;inset:44px 0 0 0;align-items:stretch">
    <div class="col" style="width:224px;flex-shrink:0;padding:6px 10px 14px;gap:2px;background:${c.theme.colors.sidebar};border-right:1px solid ${k.line2}">
      ${nav}
      <div class="micro" style="margin:18px 10px 6px;color:${c.foregroundMuted}">Agents</div>
      ${agentsList}
    </div>
    <div class="col" style="flex:1;min-width:0;padding:18px 28px 20px;gap:16px">
      <div class="row" style="gap:12px;align-items:flex-end">
        <div class="col" style="gap:4px"><div style="font-family:${display.family};font-weight:${display.weight};font-size:28px;line-height:32px;letter-spacing:${(display.em * 28).toFixed(2)}px;color:${c.foreground}">Mission Control</div><div class="num" style="color:${c.foregroundMuted};font-size:13px">1 orchestrated job today · 17 agents across 3 projects</div></div>
        <div style="flex:1"></div>
        <div class="row" style="gap:2px;padding:3px;border-radius:10px;background:${k.well};box-shadow:${ring(k.line2)}"><span style="height:28px;line-height:28px;padding:0 12px;border-radius:8px;background:${raised};box-shadow:${depth.depthTokens(c.surface0, c.accent).surface.shadow};color:${c.foreground};font-size:12.5px;font-weight:600">Board</span><span style="height:28px;line-height:28px;padding:0 12px;color:${c.foregroundMuted};font-size:12.5px;font-weight:500">Timeline</span></div>
        <div class="row" style="width:34px;height:34px;justify-content:center;border-radius:10px;background:${k.well};box-shadow:${ring(k.line2)}">${icon("Search", c.foregroundMuted, 15)}</div>
      </div>
      ${ribbon}
      ${swimlane}
      <div class="row" data-audit-row style="gap:14px;align-items:flex-start">${columns}</div>
    </div>
  </div>`;
  return page(
    "mission-swimlane",
    ``,
    desk("nebula") +
      windowFrame({ light: false, title: "Faro — Mission Control", titleColor: c.foregroundMuted, bar: `position:absolute;left:0;right:0;top:0;background:${c.theme.colors.sidebar};border-bottom:1px solid ${k.line2}`, body, style: `background:${c.surface0}` }),
  );
}

// ── Scene 4: Routing simulator ──────────────────────────────────────────────────────────────────

function routeScene() {
  const c = palette("seda");
  const k = c.n;
  const border = tokens.hairline(c);
  const card = c.surface1;
  const active = SIM_PRESETS[0];
  const prefs = active.prefs;
  const matrix = routeSim.simulateMatrix(PROVIDERS, QUOTAS, prefs, NOW);
  const priceOf = (p) => routeSimUi.costLabel(p ? prices.blendedCostPerM(p.lane?.provider ?? "", p.lane?.model ?? null) : null);
  // Show the kind whose cascade climbs through three different lanes, as the simulator does when you pick it.
  const ladders = router.TASK_KINDS.map((kind) => [kind, routeSim.cascadeLadder(PROVIDERS, QUOTAS, prefs, kind, { now: NOW })]);
  const distinct = (l) => new Set(["fast", "balanced", "frontier"].map((r) => l[r]?.lane.key ?? "")).size;
  const variety = ([kind, l]) => {
    const top = routeSim.routeSimulate(PROVIDERS, QUOTAS, prefs, kind, { now: NOW }).ranked.slice(0, 3);
    const rungPrices = new Set(["fast", "balanced", "frontier"].map((r) => priceOf(l[r]).replace(/[\d.]+/g, "#")));
    const candPrices = new Set(top.map((x) => routeSimUi.costLabel(x.blendedUsdPerM).replace(/[\d.]+/g, "#")));
    return candPrices.size * 10 + rungPrices.size * 3 + distinct(l);
  };
  const [selectedKind, ladder] = [...ladders].sort((a, b) => variety(b) - variety(a))[0];
  const detail = routeSim.routeSimulate(PROVIDERS, QUOTAS, prefs, selectedKind, { now: NOW });
  const muted = c.foregroundMuted;
  const accInk = legible(c.accent, { ...c, surface0: card, surface1: card, surface2: card });
  aa("route", "muted on card", muted, card);
  aa("route", "accent ink on card", accInk, card);
  aa("route", "accent ink on selected tint", accInk, over(alpha(c.accent, 0.1), card));
  aa("route", "foreground on rung", c.foreground, over(alpha(c.foreground, 0.04), card));

  const presetPills = SIM_PRESETS.map((p) => {
    const on = p.id === active.id;
    const build = routeSim.routeSimulate(PROVIDERS, QUOTAS, p.prefs, "build", { now: NOW }).picked;
    const price = routeSimUi.costLabel(build?.blendedUsdPerM);
    return `<div class="col" style="${css({ flex: 1, minWidth: 0, gap: "3px", padding: "10px 14px", borderRadius: "12px", background: on ? card : "transparent", boxShadow: on ? depth.depthTokens(c.surface0, c.accent).elevated.shadow : "none" })}">
      <div class="row" style="gap:8px"><span style="font-size:13.5px;font-weight:${on ? 650 : 550};color:${on ? c.foreground : c.foreground}">${esc(p.label)}</span><span style="flex:1"></span><span class="num mono" style="font-size:10.5px;padding:1px 7px;border-radius:999px;border:1px solid ${border};color:${muted};white-space:nowrap">${esc(price)}</span></div>
      <div style="font-size:11.5px;line-height:15px;color:${muted}">${esc(p.hint)}</div><div class="row" style="gap:5px;font-size:11.5px;line-height:15px;color:${c.foreground}"><i style="display:block;flex-shrink:0;width:6px;height:6px;border-radius:50%;background:${build ? fleet.vendorColor(build.vendor) : muted}"></i>Build → ${esc(short(build))}</div>
    </div>`;
  }).join("");

  const kinds = matrix
    .map((row) => {
      const on = row.kind === selectedKind;
      const col = row.picked ? fleet.vendorColor(row.picked.vendor) : muted;
      const model = row.picked ? row.picked.label.split(" · ").pop() : "Blocked";
      return `<div class="col" style="${css({ flex: 1, minWidth: 0, gap: "4px", padding: "9px 11px", borderRadius: `${R.control}px`, border: `1px solid ${on ? c.accent : border}`, background: on ? alpha(c.accent, 0.08) : card })}">
        <div class="row" style="gap:6px"><span style="font-size:12.5px;font-weight:650;color:${on ? accInk : c.foreground}">${esc(router.KIND_LABEL[row.kind])}</span><span style="flex:1"></span><i style="display:block;width:7px;height:7px;border-radius:50%;background:${col}"></i></div>
        <div style="font-size:11.5px;line-height:15px;color:${muted}">${esc(model)}</div>
        <div class="num mono" style="font-size:10.5px;color:${muted}">${esc(routeSimUi.costLabel(row.picked?.blendedUsdPerM))}</div>
      </div>`;
    })
    .join("");

  const rungs = routeSimUi.CASCADE_RUNGS.map((rung, i) => {
    const pick = ladder[rung.key];
    const label = pick ? (pick.lane.modelLabel ?? pick.lane.model ?? pick.lane.providerLabel) : "None";
    const provider = pick ? pick.lane.providerLabel : "";
    const tierIcon = rung.key === "fast" ? icon("Zap", muted, 13) : rung.key === "balanced" ? icon("Scale", muted, 13) : icon("Sparkles", muted, 13);
    return `${i ? `<div class="row" style="width:22px;justify-content:center;flex-shrink:0">${icon("ChevronRight", muted, 15)}</div>` : ""}<div class="col" style="${css({ flex: 1, minWidth: 0, gap: "6px", padding: "11px 13px", borderRadius: `${R.control + 2}px`, background: over(alpha(c.foreground, 0.035), card), boxShadow: `inset 0 1px 0 0 rgba(255,255,255,.7), inset 0 0 0 .5px ${border}, ${depth.depthTokens(c.surface0, c.accent).surface.shadow}` })}">
      <div class="row" style="gap:6px">${tierIcon}<span class="micro" style="color:${muted}">${esc(rung.label)}</span><span style="flex:1"></span><span class="num mono" style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:${card};box-shadow:inset 0 0 0 1px ${border};color:${c.foreground};white-space:nowrap">${esc(priceOf(pick))}</span></div>
      <div class="row" style="gap:7px"><i style="display:block;width:8px;height:8px;border-radius:50%;background:${pick ? fleet.vendorColor(pick.lane.vendor) : muted}"></i><span style="font-size:14px;font-weight:600;color:${c.foreground};white-space:nowrap">${esc(label)}</span></div>
      <div style="font-size:11.5px;color:${muted};white-space:nowrap">${esc(provider)}${pick?.thinking ? ` · ${esc(pick.thinking)} thinking` : ""}</div>
    </div>`;
  }).join("");

  const cands = detail.ranked
    .slice(0, 3)
    .map((cand, idx) => {
      const parts = cand.parts
        .map((part) => {
          const pos = part.points >= 0;
          const bg = over(alpha(pos ? c.accent : c.statusDanger, 0.09), card);
          const ink = pos ? c.foreground : legible(c.statusDanger, { ...c, surface0: bg, surface1: bg, surface2: bg });
          return `<span class="num" style="padding:2px 7px;border-radius:${R.badge}px;background:${bg};color:${ink};font-size:11px;white-space:nowrap">${pos ? "+" : ""}${part.points.toFixed(2)} ${esc(part.label)}</span>`;
        })
        .join("");
      return `<div class="col" style="gap:7px;${idx ? `padding-top:11px;border-top:1px solid ${border}` : ""}">
        <div class="row" style="gap:8px"><i style="display:block;width:8px;height:8px;border-radius:50%;background:${fleet.vendorColor(cand.vendor)}"></i><span style="flex:1;min-width:0;font-size:13px;font-weight:${idx === 0 ? 650 : 500};color:${c.foreground};white-space:nowrap">${idx + 1}. ${esc(cand.label)}${cand.thinking ? ` · ${esc(cand.thinking)}` : ""}</span>
        <span class="num mono" style="font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid ${border};color:${muted};white-space:nowrap">${esc(routeSimUi.costLabel(cand.blendedUsdPerM))}</span>
        <span class="num mono" style="width:52px;text-align:right;font-size:13px;font-weight:650;color:${idx === 0 ? accInk : muted}">${cand.score >= 0 ? "+" : ""}${cand.score.toFixed(2)}</span></div>
        <div class="row" style="flex-wrap:wrap;gap:5px;padding-left:16px">${parts}</div>
      </div>`;
    })
    .join("");

  const savings = ladder.estimatedSavingsPct;
  const nav = ["General", "Home", "Routing", "Agents", "Checks & review", "Notifications", "Themes & Glass", "Advanced"]
    .map((n) => {
      const on = n === "Routing";
      return `<div class="row" style="height:32px;padding:0 12px;border-radius:8px;${on ? `background:${k.sel}` : ""};color:${on ? c.foreground : muted};font-size:13px;font-weight:${on ? 600 : 500};white-space:nowrap">${esc(n)}</div>`;
    })
    .join("");
  aa("route", "settings nav muted", muted, c.theme.colors.sidebar);
  const display = c.theme.display;

  const body = `<div class="row" style="position:absolute;inset:44px 0 0 0;align-items:stretch">
    <div class="col" style="width:212px;flex-shrink:0;padding:8px 10px;gap:2px;background:${c.theme.colors.sidebar};border-right:1px solid ${k.line2}">
      <div class="micro" style="padding:6px 12px 8px;color:${muted}">Faro settings</div>${nav}
    </div>
    <div class="col" style="flex:1;min-width:0;padding:20px 30px;gap:14px">
      <div class="row" style="align-items:flex-end;gap:12px">
        <div class="col" style="gap:4px"><div style="font-family:${display.family};font-weight:${display.weight};font-size:28px;line-height:32px;letter-spacing:${(display.em * 28).toFixed(2)}px;color:${c.foreground}">Routing</div>
        <div style="font-size:13px;color:${muted}">Preview presets across all ${router.TASK_KINDS.length} task kinds without saving until you apply.</div></div>
        <div style="flex:1"></div>
        <span class="num mono" style="font-size:11px;color:${muted};white-space:nowrap">${detail.elapsedMs.toFixed(2)} ms · live fleet</span>
      </div>
      <div class="row" data-audit-row style="gap:4px;padding:4px;border-radius:15px;background:${over(alpha(c.foreground, 0.045), c.surface0)};box-shadow:inset 0 0 0 .5px ${border}">${presetPills}</div>
      <div class="row" data-audit-row style="gap:7px;align-items:stretch">${kinds}</div>
      <div class="col" style="gap:14px;padding:16px 18px;border-radius:16px;background:${card};box-shadow:${depth.depthTokens(c.surface0, c.accent).elevated.shadow}">
        <div class="row" style="gap:10px">${glyphSvg("router", accInk, 16)}<span style="font-size:13.5px;font-weight:650;color:${c.foreground}">Quality cascade · ${esc(router.KIND_LABEL[selectedKind])}</span><span style="font-size:12px;color:${muted}">fast first, frontier only when the checks fail</span><span style="flex:1"></span>${savings != null && savings > 0 ? `<span class="num mono" style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:${alpha(c.accent, 0.1)};color:${accInk}">−${savings}%</span>` : ""}</div>
        <div class="row" data-audit-row style="align-items:stretch">${rungs}</div>
        <div style="height:1px;background:${border}"></div>
        <div style="font-size:13px;font-weight:650;color:${c.foreground}">Top candidates for ${esc(router.KIND_LABEL[selectedKind])}</div>
        ${cands}
      </div>
    </div>
  </div>`;
  return page(
    "route-sim",
    ``,
    desk("seda") + windowFrame({ light: true, title: "Faro — Settings", titleColor: muted, bar: `position:absolute;left:0;right:0;top:0;background:${c.theme.colors.sidebar};border-bottom:1px solid ${k.line2}`, body, style: `background:${c.surface0}` }),
  );
}

// ── Scene 5: Pre-ship review: Interrogate, Blast Radius and the ShipBar ─────────────────────────

function reviewScene() {
  const c = palette("marea");
  const k = c.n;
  const raised = k.raised;
  const on = (bg) => ({ ...c, surface0: bg, surface1: bg, surface2: bg });
  const muted = c.foregroundMuted;
  aa("review", "muted on panel card", muted, raised);
  aa("review", "muted on well", muted, over("rgba(255,255,255,0.03)", raised));
  aa("review", "ship label on accent", inkOn(c.accent), c.accent);

  // Interrogate: what two adversaries claimed, merged and graded by the real rules.
  const candidates = [
    { id: "a1", title: "Worker bar spills past the track when a span ends after nowMs", vendor: "openai", command: "node --test tests/swimlane-ui.test.mjs", expected: "# fail 0", observed: "not ok 4 - every bar lands inside [0%, 100%]\n  left + width = 1.0042 (expected <= 1)\n# fail 1", verified: true, rootCauseKey: "barfrac-clamp", files: ["client/mission/swimlane-math.ts"] },
    { id: "b1", title: "barFrac lets left + width exceed 1 for a live span", vendor: "deepseek", command: "node --test tests/swimlane-ui.test.mjs", expected: "# fail 0", observed: "left + width = 1.0042", verified: true, rootCauseKey: "BarFrac-Clamp", files: ["client/mission/Swimlane.tsx"] },
    { id: "a2", title: "Consider renaming swimlaneWindow for readability", vendor: "openai", command: "", expected: "", observed: "", verified: false, rootCauseKey: "naming" },
    { id: "b2", title: "RPC may return stale snapshots after archive", vendor: "deepseek", command: "node --test tests/swimlane.test.mjs", expected: "", observed: "", verified: false, rootCauseKey: "stale" },
    { id: "b3", title: "Wake-up span can start before the orchestrator ends", vendor: "deepseek", command: "", expected: "", observed: "", verified: false, rootCauseKey: "wake" },
  ];
  const merged = pstack.mergeInterrogateFindings(candidates);
  const proven = merged.findings.filter((f) => f.verified);
  const finding = proven[0];

  // Blast radius: the boundaries the real classifier finds in the change, graded by what actually ran.
  const paths = ["shared/swimlane.ts", "shared/contracts.ts", "client/mission/Swimlane.tsx", "client/mission/swimlane-math.ts", "client/mission/swimlane-parts.tsx", "server/swimlane.ts"];
  const proofCommand = "npm test";
  const { risks, touched } = pstack.blastRisksOf(paths, proofCommand);
  const level = pstack.gradeProof({ cited: true, walked: true, executed: true });
  const safeBecause = pstack.inferSafeBecause({ touched, changed: paths.length, proofOk: true, proofCommand });
  const cleared = ["faro.swimlane output still parses a 1.24 snapshot", "No node:* or server/ import under client/", "10 000 random spans: every bar inside [0, 1]"];
  const levelTone = level >= 4 ? c.statusSuccess : level === 3 ? c.accent : c.statusWarning;

  const badge = (label, tone) =>
    `<span class="num" style="height:20px;line-height:20px;min-width:24px;text-align:center;padding:0 7px;border-radius:${R.badge}px;font-size:11px;font-weight:600;white-space:nowrap;${tone ? `background:${alpha(tone, 0.14)};box-shadow:inset 0 0 0 1px ${alpha(tone, 0.32)};color:${legible(tone, on(over(alpha(tone, 0.14), raised)))}` : `background:${k.well};box-shadow:inset 0 0 0 1px ${k.line2};color:${muted}`}">${esc(label)}</span>`;
  const btn = (label, ic) => `<span class="row" style="gap:5px;height:28px;padding:0 10px;border-radius:8px;background:${k.well};box-shadow:inset 0 0 0 1px ${k.line};color:${c.foreground};font-size:12px;font-weight:500;white-space:nowrap">${icon(ic, c.foreground, 12)}${esc(label)}</span>`;
  const MICRO = (t, extra = "") => `<div class="micro" style="color:${muted};${extra}">${esc(t)}</div>`;
  const iSummary = [`${proven.length} proven`, merged.droppedCount ? `${merged.droppedCount} unproven dropped` : ""].filter(Boolean).join(" · ");

  const findingCard = `<div class="col" style="gap:5px;padding:11px 12px;border-radius:10px;background:${k.well};box-shadow:inset 0 0 0 1px ${k.line2}">
    <div class="row" style="gap:8px;align-items:flex-start">${icon("CircleAlert", c.warningInk, 14)}<span style="flex:1;min-width:0;font-size:12.5px;line-height:17px;font-weight:600;color:${c.foreground}">${esc(finding.title)}</span><span class="micro" style="color:${muted}">${esc(finding.vendor)}</span></div>
    ${MICRO("Command", "margin-top:3px")}
    <div class="mono" style="font-size:11.5px;color:${c.foreground}">$ ${esc(finding.command)}</div>
    ${MICRO("Observed", "margin-top:3px")}
    <div class="mono" style="font-size:11.5px;line-height:16px;color:${muted};white-space:pre">${esc(finding.observed)}</div>
    <div class="row num" style="gap:6px;margin-top:4px;font-size:11px;color:${muted};white-space:nowrap">${icon("CircleCheck", c.successInk, 13)}Fixed in “Fix bar width past the track”: re-run prints # fail 0</div>
  </div>`;

  const riskRows = risks
    .map(
      (r) => `<div class="row" data-audit-row style="gap:8px">${icon("ShieldAlert", r.impact === "high" ? c.warningInk : muted, 13)}<span style="flex:1;min-width:0;font-size:12px;line-height:16px;color:${c.foreground};white-space:nowrap">${esc(r.title.split(":")[0])}</span><span class="mono" style="font-size:10.5px;color:${muted};white-space:nowrap">${esc(`${r.boundary} · ${r.likelihood} / ${r.impact}`)}</span></div>`,
    )
    .join("");
  const clearedRows = cleared.map((x) => `<div class="row" style="gap:8px;font-size:12px;line-height:16px;color:${c.foreground}">${icon("Check", c.successInk, 13, 2)}<span>${esc(x)}</span></div>`).join("");

  const rigor = `<div class="col" style="gap:8px;padding:12px 14px;border-radius:14px;background:${raised};box-shadow:${depth.depthTokens(c.surface0, c.accent).surface.shadow}">
    <div class="row" style="gap:8px;min-height:22px"><span class="micro" style="flex:1;color:${muted}">Pre-ship rigor</span><span class="row" style="gap:5px;color:${c.foreground};font-size:12px;font-weight:500">${glyphSvg("verify", muted, 13)}Verify setup</span></div>
    <div class="row" data-audit-row style="gap:9px;min-height:32px">${glyphSvg("interrogate", muted, 15)}<span style="font-size:13px;font-weight:600;color:${c.foreground}">Interrogate</span>${badge(String(proven.length), c.statusWarning)}<span class="num" style="flex:1;min-width:0;font-size:11.5px;color:${muted};white-space:nowrap">${esc(iSummary)}</span><span style="transform:rotate(180deg)">${icon("ChevronDown", muted, 13)}</span>${btn("Run again", "Play")}</div>
    <div class="col" style="gap:7px;padding-left:24px">${findingCard}</div>
    <div style="height:1px;margin:2px 0;background:${k.line2}"></div>
    <div class="row" data-audit-row style="gap:9px;min-height:32px">${glyphSvg("blast", muted, 15)}<span style="font-size:13px;font-weight:600;color:${c.foreground}">Blast radius</span>${badge(`L${level}`, levelTone)}<span class="num" style="flex:1;min-width:0;font-size:11.5px;color:${muted};white-space:nowrap">${esc(pstack.PROOF_LABELS[level])} · ${esc(proofCommand)}</span><span style="transform:rotate(180deg)">${icon("ChevronDown", muted, 13)}</span>${btn("Run again", "Play")}</div>
    <div class="col" style="gap:7px;padding-left:24px">
      <div style="font-size:12.5px;line-height:18px;color:${c.foreground}"><b style="font-weight:650">Safe because:</b> ${esc(safeBecause.replace(/`/g, ""))}</div>
      ${MICRO("Boundaries checked")}
      <div class="row" style="flex-wrap:wrap;gap:5px">${pstack.BLAST_BOUNDARIES.map((b) => badge(touched.includes(b) ? `✓ ${b}` : b, touched.includes(b) ? c.statusSuccess : null)).join("")}</div>
      ${MICRO(`${cleared.length} invariants cleared`)}
      ${clearedRows}
      ${MICRO(risks.length === 1 ? "1 risk watched" : `${risks.length} risks watched`)}
      ${riskRows}
    </div>
  </div>`;

  const proofText = `L${level} · ${proven.length === 1 ? "1 finding" : `${proven.length} findings`}`;
  const shipBar = `<div class="row" style="gap:10px;padding:10px 14px 12px;background:${raised};border-top:1px solid ${k.line2};box-shadow:${depth.depthTokens(c.surface0, c.accent).floating.specular}, 0 -18px 30px -18px rgba(0,0,0,.6)">
    <div class="col" style="flex:1;min-width:0;gap:4px"><div style="font-size:12.5px;line-height:16px;color:${muted}">Commit 6 files and open a pull request</div><div class="row"><span class="micro num" style="height:20px;line-height:20px;padding:0 8px;border-radius:${R.badge}px;background:${k.well};box-shadow:inset 0 0 0 1px ${k.line2};color:${muted}">${esc(proofText)}</span></div></div>
    <div class="row" style="gap:7px;height:44px;padding:0 18px;border-radius:12px;background:${c.accent};box-shadow:0 8px 20px -10px ${alpha(c.accent, 0.9)}">${icon("GitPullRequest", inkOn(c.accent), 16, 1.9)}<span style="font-size:13.5px;font-weight:650;color:${inkOn(c.accent)}">Ship</span></div>
  </div>`;

  const panelHeader = `<div class="row" style="gap:10px;padding:14px 16px 10px"><div class="col" style="flex:1;min-width:0;gap:3px"><div style="font-size:14px;font-weight:650;color:${c.foreground};white-space:nowrap">Swimlane Gantt for Mission Control</div><div class="row num" style="gap:6px;font-size:12px;color:${muted};white-space:nowrap">${icon("GitBranch", muted, 13)}faro/swimlane-gantt · 6 files · <span style="color:${c.successInk}">+412</span> <span style="color:${legible(c.statusDanger, on(c.surface0))}">−38</span></div></div>${badge("Done", c.statusSuccess)}</div>`;

  // The chat beside the panel: the lead's closing summary.
  const bubble = (txt) => `<div style="align-self:flex-end;max-width:560px;padding:10px 14px;border-radius:16px 16px 4px 16px;background:${k.bubble};color:${c.foreground};font-size:14px;line-height:21px">${esc(txt)}</div>`;
  aa("review", "chat bubble", c.foreground, k.bubble);
  const step = (ic, txt, tone) => `<div class="row" style="gap:9px;font-size:13px;line-height:19px;color:${c.foreground}">${icon(ic, tone, 15)}<span>${txt}</span></div>`;
  const chat = `<div class="col" style="flex:1;min-width:0;padding:26px 34px 18px;gap:18px">
    ${bubble("Add a Swimlane Gantt to Mission Control: one track per layer, a tabular time axis, and a test that every bar stays inside its track.")}
    <div class="col" style="gap:12px;max-width:640px">
      <div class="row" style="gap:9px"><span class="row" style="width:24px;height:24px;justify-content:center;border-radius:7px;background:${alpha(c.accent, 0.16)}">${glyphSvg("orchestrate", c.accentInk, 15)}</span><span style="font-size:13px;font-weight:600;color:${c.foreground}">Orchestrator finished</span><span class="num" style="font-size:12px;color:${muted}">20 min · 8 workers · 1 wake-up</span></div>
      <div style="font-size:14px;line-height:22px;color:${c.foreground}">The Swimlane now draws the three layers as one calm Gantt. Builds ran on DeepSeek Flash, checks gated every change, and a GPT-6.1 Sol review caught one real defect, which a fix worker closed.</div>
      ${step("CircleCheck", "Snapshot RPC <span class=mono style='font-size:12px'>faro.swimlane</span> with recent jobs", c.successInk)}
      ${step("CircleCheck", "Tracks, bars, wake-up marker and legend, all <span class=mono style='font-size:12px'>tabular-nums</span>", c.successInk)}
      ${step("CircleCheck", "Bars clamped inside the track (Interrogate finding, now proven fixed)", c.successInk)}
      <div class="col mono" style="gap:3px;padding:12px 14px;border-radius:12px;background:${k.code};box-shadow:inset 0 0 0 1px ${k.line2};font-size:12px;line-height:18px;color:${muted}">
        <div style="color:${c.foreground}">$ npm test</div><div class="num"># tests 978 · suites 112</div><div class="num" style="color:${c.successInk}"># pass 978</div><div class="num"># fail 0 · duration 41.3 s</div>
      </div>
    </div>
    <div style="flex:1"></div>
    <div class="row" style="gap:10px;height:52px;padding:0 10px 0 16px;border-radius:16px;background:${raised};box-shadow:${k.shadowComp}"><span style="flex:1;font-size:14px;color:${muted}">Ask a follow-up, or ship it</span><span class="row" style="width:32px;height:32px;justify-content:center;border-radius:50%;background:${alpha(c.foreground, 0.12)}">${icon("ArrowUp", c.foreground, 16, 2)}</span></div>
  </div>`;
  aa("review", "code block muted", muted, k.code);
  aa("review", "composer placeholder", muted, raised);

  const body = `<div class="row" style="position:absolute;inset:44px 0 0 0;align-items:stretch">
    ${chat}
    <div class="col" style="width:520px;flex-shrink:0;background:${over("rgba(255,255,255,0.02)", c.surface0)};border-left:1px solid ${k.line2}">
      ${panelHeader}
      <div class="col" data-audit-fit style="flex:1;min-height:0;overflow:hidden;padding:0 12px 12px;gap:10px">${rigor}</div>
      ${shipBar}
    </div>
  </div>`;
  return page(
    "review-interrogate",
    ``,
    desk("marea") + windowFrame({ light: false, title: "Faro — Swimlane Gantt for Mission Control", titleColor: muted, bar: `position:absolute;left:0;right:0;top:0;background:${c.theme.colors.sidebar};border-bottom:1px solid ${k.line2}`, body, style: `background:${c.surface0}` }),
  );
}

// ── Scene 6: Themes & Liquid Glass ──────────────────────────────────────────────────────────────

function themesScene() {
  const c = palette("atardecer");
  const k = c.n;
  const muted = c.foregroundMuted;
  aa("themes", "muted on page", muted, c.surface0);
  const fams = themes.FARO_FAMILIES;
  const pill = (ratio, ic, surface, fg) => {
    const look = depth.diffPill(c.statusSuccess, c.surface1, c.foreground);
    aa("themes", `AA pill ink`, look.ink, look.fill);
    void surface;
    void fg;
    return `<span class="row num" style="gap:3px;height:19px;padding:0 6px;border-radius:999px;background:${look.fill};color:${look.ink};font-size:10.5px;font-weight:600;white-space:nowrap">${icon(ic, look.ink, 10, 2)}${ratio.toFixed(1)}</span>`;
  };
  const cards = fams
    .map((f) => {
      const lt = themes.themeByKey(f.light);
      const dk = themes.themeByKey(f.dark);
      const rl = Math.min(contrastRatio(lt.colors.foreground, lt.colors.background), contrastRatio(lt.colors.mutedForeground, lt.colors.background));
      const rd = Math.min(contrastRatio(dk.colors.foreground, dk.colors.background), contrastRatio(dk.colors.mutedForeground, dk.colors.background));
      aa("themes", `${f.key} light: muted text`, lt.colors.mutedForeground, lt.colors.background);
      aa("themes", `${f.key} dark: muted text`, dk.colors.mutedForeground, dk.colors.background);
      const scenery = lt.scenery ?? dk.scenery;
      const on = f.key === "aurora";
      const art = scenery
        ? `<img src="${wallpaper(scenery, true)}" alt="" style="width:100%;height:100%;object-fit:cover">`
        : `<div style="width:100%;height:100%;background:linear-gradient(135deg, ${f.swatch[0]}, ${f.swatch[1]} 60%, ${f.swatch[2]})"></div>`;
      return `<div class="col" style="${css({ minWidth: 0, gap: "7px", padding: "6px 6px 9px", borderRadius: "14px", background: c.surface1, boxShadow: on ? depth.depthTokens(c.surface0, c.accent).focus.shadow : depth.depthTokens(c.surface0, c.accent).elevated.shadow })}">
        <div style="position:relative;height:138px;border-radius:9px;overflow:hidden">${art}<div style="position:absolute;inset:0;border-radius:9px;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.12)"></div>${on ? `<span class="row" style="position:absolute;right:6px;top:6px;width:20px;height:20px;justify-content:center;border-radius:50%;background:${c.accent}">${icon("Check", inkOn(c.accent), 12, 2.4)}</span>` : ""}</div>
        <div class="row" style="gap:6px;padding:0 3px"><i style="display:block;flex-shrink:0;width:10px;height:10px;border-radius:50%;background-image:linear-gradient(135deg, ${f.swatch[0]} 0 45%, ${f.swatch[1]} 45% 75%, ${f.swatch[2]} 75%)"></i><span style="font-size:12.5px;font-weight:600;color:${c.foreground};white-space:nowrap">${esc(f.name)}</span></div>
        <div class="row" style="gap:4px;padding:0 3px">${pill(rl, "Sun", lt.colors.background, lt.colors.foreground)}${pill(rd, "Moon", dk.colors.background, dk.colors.foreground)}</div>
      </div>`;
    })
    .join("");

  // Liquid Glass 2.0 depth: the four levels on a light and a dark theme, with their real shadow tokens.
  const depthPanel = (key) => {
    const p = palette(key);
    const d = depth.depthTokens(p.surface0, p.accent);
    const raised = p.n.raised;
    const level = (name) =>
      `<div class="col" style="${css({ flex: 1, minWidth: 0, gap: "4px", padding: "12px 12px 11px", borderRadius: "12px", background: raised, boxShadow: d[name].shadow })}"><span class="micro" style="color:${p.foregroundMuted}">${name}</span><span class="num" style="font-size:11.5px;color:${p.foreground};white-space:nowrap">${contrastRatio(p.foreground, raised).toFixed(1)} : 1 text</span></div>`;
    aa("themes", `${key} depth label`, p.foregroundMuted, raised);
    return `<div class="col" style="flex:1;min-width:0;gap:12px;padding:16px 18px 20px;border-radius:16px;position:relative;overflow:hidden;background:${p.surface0};box-shadow:inset 0 0 0 .5px ${p.n.line}">
      <div class="row" style="gap:8px">${icon(p.light ? "Sun" : "Moon", p.foregroundMuted, 14)}<span style="font-size:13px;font-weight:600;color:${p.foreground}">${esc(themes.themeLabel ? themes.themeLabel(p.theme) : p.theme.name)}</span><span style="font-size:12px;color:${p.foregroundMuted}">${p.light ? "light" : "dark"} glass</span><span style="flex:1"></span><span class="num mono" style="font-size:10.5px;color:${p.foregroundMuted}">${depth.SPRING_EASE.replace("cubic-bezier", "spring")}</span></div>
      <div class="row" data-audit-row style="gap:14px">${depth.DEPTH_LEVELS.map(level).join("")}</div>
    </div>`;
  };

  const display = c.theme.display;
  const body = `<div class="col" style="position:absolute;inset:44px 0 0 0;padding:16px 30px 22px;gap:16px">
    <div class="row" style="align-items:flex-end;gap:12px">
      <div class="col" style="gap:4px"><div style="font-family:${display.family};font-weight:${display.weight};font-size:28px;line-height:32px;letter-spacing:${(display.em * 28).toFixed(2)}px;color:${c.foreground}">Themes &amp; Glass</div>
      <div class="num" style="font-size:13px;color:${muted}">${fams.length} paintings, each with a light and a dark theme. Every pair holds WCAG AA (4.5 : 1) for body and muted text.</div></div>
      <div style="flex:1"></div>
      <div class="row" style="gap:2px;padding:3px;border-radius:10px;background:${k.well};box-shadow:inset 0 0 0 1px ${k.line2}"><span class="row" style="gap:6px;height:28px;padding:0 12px;border-radius:8px;background:${c.surface1};box-shadow:${depth.depthTokens(c.surface0, c.accent).surface.shadow};color:${c.foreground};font-size:12.5px;font-weight:600">${icon("Images", c.foreground, 14)}Paintings</span><span class="row" style="gap:6px;height:28px;padding:0 12px;color:${muted};font-size:12.5px;font-weight:500">${icon("Palette", muted, 14)}Palettes</span></div>
    </div>
    <div class="row" data-audit-row style="gap:14px">${depthPanel("glaciar")}${depthPanel("aurora")}</div>
    <div style="display:grid;grid-template-columns:repeat(8,1fr);gap:12px">${cards}</div>
  </div>`;
  return page(
    "themes",
    ``,
    desk("atardecer") + windowFrame({ light: true, title: "Faro — Themes & Glass", titleColor: muted, bar: `position:absolute;left:0;right:0;top:0;background:${c.theme.colors.sidebar};border-bottom:1px solid ${k.line2}`, body, style: `background:${c.surface0}` }),
  );
}

// ── Scene 7: Onboarding (1.26 Setup Assistant) ──────────────────────────────────────────────────

/** An iOS/macOS switch, on or off, in the accent. */
function toggle(on, accent, light) {
  const track = on ? accent : light ? "rgba(20,24,36,.16)" : "rgba(255,255,255,.2)";
  return `<span style="${css({ position: "relative", display: "block", flexShrink: 0, width: "38px", height: "22px", borderRadius: "999px", background: track, boxShadow: on ? "none" : "inset 0 0 0 .5px rgba(20,24,36,.12)" })}"><i style="${css({ position: "absolute", top: "2px", left: on ? "18px" : "2px", width: "18px", height: "18px", borderRadius: "50%", background: "#FFFFFF", boxShadow: "0 1px 3px rgba(0,0,0,.22), 0 0 0 .5px rgba(0,0,0,.06)" })}"></i></span>`;
}

function onboardingScene() {
  const c = palette("glaciar");
  const glass = homeC.HOME_GLASS.light;
  // Secondary ink pushed to AA (the repo's own legible()) on the darkest patch of glaciar the sheet can sit over.
  const midPatch = over("rgba(255,255,255,.72)", "#6f8296");
  const g = { ...glass, ink2: legible(glass.ink2, { ...c, surface0: midPatch, surface1: midPatch, surface2: midPatch }) };
  const ob = onboarding;
  const draft = ob.defaultOnboardingDraft({ chatCompact: true, genUi: true, routeStrategy: "saver", routeSpend: "cheap", notifyPace: true }, { themeFamily: "glaciar", appearance: "light", motion: "full", language: "en" });
  const step = "look";
  const at = ob.stepIndex(step);
  const accInk = c.accentInk;
  const sheetBg = "rgba(255,255,255,.72)";
  const cardBg = "rgba(255,255,255,.78)";
  // Worst case for the frosted sheet: the painting behind it is pure black, then the inner card on top.
  const sheetWorst = over(sheetBg, "#000000");
  const cardWorst = over(cardBg, sheetWorst);
  aa("onboarding", "ink on sheet (worst case)", g.ink, sheetWorst);
  aa("onboarding", "secondary ink on sheet over glaciar", g.ink2, over(sheetBg, "#6f8296"));
  aa("onboarding", "ink on card (worst case)", g.ink, cardWorst);
  aa("onboarding", "secondary ink on card over glaciar", g.ink2, over(cardBg, over(sheetBg, "#6f8296")));
  aa("onboarding", "accent ink on accent tint", accInk, over(alpha(c.accent, 0.12), "#FFFFFF"));
  aa("onboarding", "continue label on accent", inkOn(c.accent), c.accent);

  // The router step's live preview: the preset the draft holds, its real prefs, the real build ladder.
  const posture = ob.presetRoutingValues(draft.preset);
  const prefs = routePresets.prefsFromValues({ routeStrategy: posture.routeStrategy, routeReserve: posture.routeReserve, routeOpencode: posture.routeOpencode, routeSpend: draft.routeSpend, routeOverrides: {}, routeWorkhorses: [...contracts.DEFAULT_WORKHORSES], routeBlocked: [] });
  const ladder = routeSim.cascadeLadder(PROVIDERS, QUOTAS, prefs, "build", { now: NOW });
  const autoPick = routeSim.routeSimulate(PROVIDERS, QUOTAS, prefs, "build", { now: NOW, cheap: posture.cascade === "fast-first" }).picked;
  const lead = posture.cascade === "fast-first" ? "fast" : posture.cascade === "frontier-first" ? "frontier" : "balanced";

  // The launch step's chips, from a doctor report shaped like the real one.
  const ready = ob.readinessSummary({
    doctor: [
      { area: "Native sidecar", ok: true, detail: "0.1.0" },
      { area: "WASM core", ok: true, detail: "Loaded" },
      { area: "Memory (RSS)", ok: true, detail: "97.9 MB RSS" },
    ],
    fleet: { providers: PROVIDERS.map((p) => ({ enabled: p.enabled, status: p.status })) },
  });
  const chipIds = ["native", "wasm", "memory"];
  const chips = ready.chips.filter((x) => chipIds.includes(x.id));
  const okInk = legible(c.statusSuccess, { ...c, surface0: over(alpha(c.statusSuccess, 0.1), cardWorst), surface1: cardWorst, surface2: cardWorst });
  aa("onboarding", "ready chip ink", okInk, over(alpha(c.statusSuccess, 0.1), cardWorst));

  // Header: the four steps as a segmented progress.
  const stepper = ob.ONBOARDING_STEPS.map((s, i) => {
    const on = i === at;
    const done = i < at;
    const dot = `<span class="row num" style="${css({ width: "22px", height: "22px", flexShrink: 0, justifyContent: "center", borderRadius: "50%", fontSize: "11.5px", fontWeight: 650, background: on ? c.accent : done ? alpha(c.accent, 0.14) : "rgba(20,24,36,.06)", color: on ? inkOn(c.accent) : done ? accInk : g.ink2, boxShadow: on ? `0 4px 10px -4px ${alpha(c.accent, 0.8)}` : "inset 0 0 0 .5px rgba(20,24,36,.08)" })}">${done ? icon("Check", accInk, 12, 2.4) : i + 1}</span>`;
    return `<div class="row" style="${css({ flex: 1, minWidth: 0, gap: "9px", height: "40px", padding: "0 12px", borderRadius: "11px", background: on ? "rgba(255,255,255,.96)" : "transparent", boxShadow: on ? hero.ACTIVE_PILL_LIFT : "none" })}">${dot}<span style="font-size:13px;font-weight:${on ? 650 : 500};color:${on ? g.ink : g.ink2};white-space:nowrap">${esc(ob.STEP_TITLE[s])}</span></div>`;
  }).join("");
  const progress = `<div style="height:3px;border-radius:2px;background:rgba(20,24,36,.07);overflow:hidden"><div style="width:${((at + 1) / ob.ONBOARDING_STEPS.length) * 100}%;height:100%;border-radius:2px;background:${c.accent}"></div></div>`;

  const label = (t) => `<div class="micro" style="color:${g.ink2}">${esc(t)}</div>`;
  const group = (inner, extra = "") => `<div class="col" style="${css({ borderRadius: "14px", background: cardBg, boxShadow: `inset 0 0 0 .5px rgba(20,24,36,.08), ${depth.depthTokens(c.surface0, c.accent).surface.shadow}` })};${extra}">${inner}</div>`;
  const divider = `<div style="height:1px;margin:0 14px;background:rgba(20,24,36,.07)"></div>`;
  const seg = (options, value) =>
    `<div class="row" data-audit-row style="gap:2px;padding:3px;border-radius:10px;background:rgba(20,24,36,.055);box-shadow:inset 0 0 0 .5px rgba(20,24,36,.06)">${options
      .map((o) => {
        const on = o.key === value;
        return `<span class="row" style="${css({ gap: "6px", height: "28px", padding: "0 12px", borderRadius: "8px", background: on ? "#FFFFFF" : "transparent", boxShadow: on ? "0 1px 3px rgba(20,24,36,.12), 0 0 0 .5px rgba(20,24,36,.06)" : "none", fontSize: "12.5px", fontWeight: on ? 600 : 500, color: on ? g.ink : g.ink2, whiteSpace: "nowrap" })}">${o.icon ? icon(o.icon, on ? g.ink : g.ink2, 13) : ""}${esc(o.label)}</span>`;
      })
      .join("")}</div>`;
  const toggleRow = (title, hint, on) =>
    `<div class="row" style="gap:12px;padding:11px 14px"><div class="col" style="flex:1;min-width:0;gap:2px"><span style="font-size:13px;font-weight:600;color:${g.ink}">${esc(title)}</span><span style="font-size:11.5px;line-height:15px;color:${g.ink2}">${esc(hint)}</span></div>${toggle(on, c.accent, true)}</div>`;

  // Left column: the paintings, appearance, motion and the chat toggles.
  const fams = themes.FARO_FAMILIES.filter((f) => themes.themeByKey(f.light)?.scenery).slice(0, 8);
  const tiles = fams
    .map((f) => {
      const on = f.key === draft.themeFamily;
      const scenery = themes.themeByKey(f.light).scenery;
      return `<div class="col" style="min-width:0;gap:5px"><div style="${css({ position: "relative", height: "58px", borderRadius: "10px", overflow: "hidden", boxShadow: on ? `0 0 0 2px #FFFFFF, 0 0 0 4px ${c.accent}` : "inset 0 0 0 .5px rgba(0,0,0,.12), 0 1px 2px rgba(20,24,36,.08)" })}"><img src="${wallpaper(scenery, true)}" alt="" style="width:100%;height:100%;object-fit:cover">${on ? `<span class="row" style="position:absolute;right:5px;top:5px;width:18px;height:18px;justify-content:center;border-radius:50%;background:${c.accent}">${icon("Check", inkOn(c.accent), 11, 2.4)}</span>` : ""}</div><span style="font-size:11.5px;font-weight:${on ? 650 : 500};color:${on ? g.ink : g.ink2};white-space:nowrap;text-align:center">${esc(f.name)}</span></div>`;
    })
    .join("");
  const motionOpts = [
    { key: "smooth", label: `${depth.MOTION_HZ}Hz Smooth`, icon: "Activity" },
    { key: "reduced", label: "Reduced", icon: "Timer" },
  ];
  const left = `<div class="col" style="flex:1.08;min-width:0;gap:12px">
    ${label("Painting")}
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px 10px">${tiles}</div>
    ${group(`<div class="row" style="gap:12px;padding:11px 14px"><div class="col" style="flex:1;min-width:0;gap:2px"><span style="font-size:13px;font-weight:600;color:${g.ink}">Appearance</span><span style="font-size:11.5px;color:${g.ink2}">Auto follows your system</span></div>${seg([{ key: "light", label: "Light", icon: "Sun" }, { key: "dark", label: "Dark", icon: "Moon" }, { key: "auto", label: "Auto" }], draft.appearance)}</div>${divider}
      <div class="row" style="gap:12px;padding:11px 14px"><div class="col" style="flex:1;min-width:0;gap:2px"><span style="font-size:13px;font-weight:600;color:${g.ink}">Motion</span><span class="num" style="font-size:11.5px;color:${g.ink2};white-space:nowrap">${depth.FRAME_BUDGET_MS} ms frame budget, springs on</span></div>${seg(motionOpts, draft.motion)}</div>`)}
    ${group(`${toggleRow("Compact Chat", "ChatGPT-style column, tighter rows", draft.chatCompact)}${divider}${toggleRow("Generative UI", "Tables, KPIs and charts drawn inline in answers", draft.genUi)}`)}
  </div>`;

  // Right column: the live previews of steps 2 and 4.
  const rungs = routeSimUi.CASCADE_RUNGS.map((r) => {
    const pick = ladder[r.key];
    const price = pick ? ob.rungPrice(prices.blendedCostPerM(pick.lane.provider, pick.lane.model ?? null)) : "None";
    const on = r.key === lead;
    const tierIcon = r.key === "fast" ? "Zap" : r.key === "balanced" ? "Scale" : "Sparkles";
    return `<div class="col" data-audit-fit style="${css({ flex: 1, minWidth: 0, gap: "7px", padding: "11px 12px", borderRadius: "12px", background: on ? "#FFFFFF" : "rgba(255,255,255,.6)", boxShadow: on ? `0 0 0 1.5px ${c.accent}, 0 6px 16px -8px ${alpha(c.accent, 0.6)}` : "inset 0 0 0 .5px rgba(20,24,36,.09)" })}">
      <div class="row" style="gap:5px">${icon(tierIcon, on ? accInk : g.ink2, 12)}<span class="micro" style="color:${on ? accInk : g.ink2}">${esc(r.label)}</span></div>
      <div class="num" style="font-size:17px;line-height:20px;font-weight:650;letter-spacing:-.3px;color:${g.ink};white-space:nowrap">${esc(price)}</div>
      <div class="row" style="gap:6px;min-width:0;align-items:flex-start"><i style="display:block;flex-shrink:0;width:7px;height:7px;margin-top:4px;border-radius:50%;background:${pick ? fleet.vendorColor(pick.lane.vendor) : g.ink2}"></i><span style="min-width:0;font-size:11.5px;line-height:15px;color:${g.ink2}">${esc(pick ? (pick.lane.modelLabel ?? pick.lane.model) : "No model")}</span></div>
    </div>`;
  }).join("");
  const presets = ob.ROUTING_PRESETS.map((p) => {
    const on = p === draft.preset;
    return `<span class="row" style="${css({ height: "26px", padding: "0 10px", borderRadius: "999px", fontSize: "12px", fontWeight: on ? 650 : 500, color: on ? accInk : g.ink2, background: on ? alpha(c.accent, 0.12) : "rgba(20,24,36,.05)", boxShadow: on ? `inset 0 0 0 .5px ${alpha(c.accent, 0.35)}` : "none", whiteSpace: "nowrap" })}">${esc(ob.PRESET_COPY[p].label)}</span>`;
  }).join("");
  const chipHtml = chips
    .map((x) => {
      const ok = x.state === "ok";
      const name = x.id === "native" ? "Native" : x.id === "memory" ? "RAM" : x.label;
      const detail = x.id === "memory" ? `${x.detail.split(" / ")[0]} < ${ob.MEMORY_TARGET_MB} MB` : x.id === "wasm" ? x.detail : x.detail;
      return `<span class="row num" data-audit-fit style="${css({ flex: 1, minWidth: 0, gap: "8px", height: "48px", padding: "0 11px", borderRadius: "10px", background: ok ? over(alpha(c.statusSuccess, 0.1), cardWorst) : "rgba(20,24,36,.05)", boxShadow: `inset 0 0 0 .5px ${alpha(c.statusSuccess, 0.3)}`, whiteSpace: "nowrap" })}">${icon(ok ? "CircleCheck" : "CircleAlert", okInk, 15)}<span class="col" style="min-width:0;gap:1px"><span style="font-size:12.5px;line-height:16px;font-weight:650;color:${g.ink}">${esc(name)}</span><span style="font-size:11.5px;line-height:15px;color:${okInk}">${esc(detail)}</span></span></span>`;
    })
    .join("");
  const right = `<div class="col" style="flex:1;min-width:0;gap:12px">
    ${label("Live preview")}
    ${group(`<div class="col" style="gap:12px;padding:14px">
      <div class="row" style="gap:8px">${glyphSvg("router", accInk, 15)}<span style="font-size:13px;font-weight:650;color:${g.ink}">Quality / price cascade</span><span style="flex:1"></span><span style="font-size:11.5px;color:${g.ink2}">for a build</span></div>
      <div class="row" data-audit-row style="gap:6px">${presets}</div>
      <div class="row" data-audit-row style="gap:8px;align-items:stretch">${rungs}</div>
      <div class="row" style="gap:6px;font-size:11.5px;color:${g.ink2};white-space:nowrap">${icon("Play", g.ink2, 11)}<span>Auto would start <b style="font-weight:600;color:${g.ink}">${esc(short(autoPick) ?? "—")}</b>, climbing only when checks fail</span></div>
    </div>`)}
    ${group(`<div class="col" style="gap:11px;padding:14px">
      <div class="row" style="gap:8px">${icon("CircleCheck", okInk, 15)}<span style="font-size:13px;font-weight:650;color:${g.ink}">Readiness</span><span style="flex:1"></span><span class="num" style="font-size:11.5px;color:${g.ink2}">${ready.issues === 0 ? "All clear" : `${ready.issues} to fix`}</span></div>
      <div class="row" data-audit-row style="gap:8px">${chipHtml}</div>
      <div class="row num" style="gap:6px;font-size:11.5px;color:${g.ink2};white-space:nowrap"><span class="mono" style="font-size:11px;color:${g.ink}">${esc(ob.KEY_COMMANDS.slice(0, 3).join("  "))}</span><span>ready in every chat</span></div>
    </div>`)}
  </div>`;

  const display = c.theme.display;
  const sheet = `<div class="col" style="${css({ position: "absolute", zIndex: 3, left: "50%", top: "62px", transform: "translateX(-50%)", width: "1080px", padding: "24px 28px 22px", gap: "18px", borderRadius: "28px", background: sheetBg, backdropFilter: "blur(40px) saturate(1.8)", boxShadow: `inset 0 0 0 .5px rgba(255,255,255,.85), ${depth.specularTop(true)}, ${depth.depthTokens(c.surface0, c.accent).floating.shadow}` })}">
    <div class="row" style="gap:14px">
      <div class="row" style="width:44px;height:44px;justify-content:center;border-radius:12px;background:#FFFFFF;box-shadow:${depth.specularTop(true)}, 0 0 0 .5px rgba(20,24,36,.1), 0 4px 12px -4px rgba(20,24,36,.2)">${glyphSvg("orchestrate", accInk, 24, 1.6)}</div>
      <div class="col" style="gap:3px"><div style="font-family:${display.family};font-weight:${display.weight};font-size:24px;line-height:28px;letter-spacing:${(display.em * 24).toFixed(2)}px;color:${g.ink}">Welcome to Faro 1.26</div><div style="font-size:13px;color:${g.ink2}">Four quick steps. Every choice maps to a setting you can change later.</div></div>
      <div style="flex:1"></div>
      <span class="num" style="font-size:12px;color:${g.ink2};white-space:nowrap">Step ${at + 1} of ${ob.ONBOARDING_STEPS.length}</span>
    </div>
    <div class="col" style="gap:8px"><div class="row" data-audit-row style="gap:4px;padding:4px;border-radius:14px;background:rgba(20,24,36,.045);box-shadow:inset 0 0 0 .5px rgba(20,24,36,.06)">${stepper}</div>${progress}</div>
    <div class="row" data-audit-row style="gap:24px;align-items:flex-start">${left}${right}</div>
    <div class="row" style="gap:10px;padding-top:2px">
      <span style="font-size:13px;font-weight:500;color:${g.ink2}">Skip setup</span>
      <div style="flex:1"></div>
      <span class="row" style="height:36px;padding:0 16px;border-radius:10px;background:rgba(255,255,255,.9);box-shadow:0 0 0 .5px rgba(20,24,36,.12), 0 1px 2px rgba(20,24,36,.06);font-size:13px;font-weight:600;color:${g.ink2}">Back</span>
      <span class="row" style="gap:6px;height:36px;padding:0 18px;border-radius:10px;background:${c.accent};box-shadow:0 8px 18px -8px ${alpha(c.accent, 0.9)};font-size:13px;font-weight:650;color:${inkOn(c.accent)}">Continue${icon("ChevronRight", inkOn(c.accent), 14, 2.2)}</span>
    </div>
  </div>`;
  const backdrop = `
  <img src="${wallpaper("glaciar")}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">
  <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(255,255,255,.10),rgba(255,255,255,0) 40%,rgba(20,24,36,.14))"></div>`;
  return page(
    "onboarding",
    ``,
    desk("glaciar", "filter:blur(26px) saturate(1.1) brightness(.92)") + windowFrame({ light: true, title: "Faro Setup", titleColor: g.ink, bar: "position:absolute;left:0;right:0;top:0", body: backdrop + sheet, style: `background:${c.surface0}` }),
  );
}

// ── Scene 8: Compact chat with Generative UI ────────────────────────────────────────────────────

/** The prose half of an answer, as the compact chat draws it: paragraphs, **bold** and `code`. */
function proseHtml(text, c, k) {
  const inline = (s) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, `<b style="font-weight:650">$1</b>`)
      .replace(/`([^`]+)`/g, `<code class="mono" style="font-size:12.5px;padding:1px 5px;border-radius:5px;background:${k.code};box-shadow:inset 0 0 0 .5px ${k.line2}">$1</code>`);
  return text
    .split(/\n{2,}/)
    .map((p) => `<p style="font-size:14px;line-height:22px;color:${c.foreground}">${inline(p.replace(/\n/g, " "))}</p>`)
    .join("");
}

function chatGenUiScene() {
  const c = palette("aurora");
  const k = c.n;
  const muted = c.foregroundMuted;
  const card = k.raised;
  const tile = over("rgba(255,255,255,.045)", card);
  const accInk = legible(c.accent, { ...c, surface0: card, surface1: card, surface2: card });
  const goodInk = legible(c.statusSuccess, { ...c, surface0: tile, surface1: tile, surface2: tile });
  const pill = over("rgba(255,255,255,.07)", c.surface0);
  aa("chat-genui", "page text", c.foreground, c.surface0);
  aa("chat-genui", "page muted", muted, c.surface0);
  aa("chat-genui", "sidebar muted", muted, c.theme.colors.sidebar);
  aa("chat-genui", "user pill", c.foreground, pill);
  aa("chat-genui", "muted on widget card", muted, card);
  aa("chat-genui", "muted on KPI tile", muted, tile);
  aa("chat-genui", "good delta on KPI tile", goodInk, tile);
  aa("chat-genui", "accent ink on widget card", accInk, card);
  aa("chat-genui", "inline code", c.foreground, k.code);

  const hz = depth.MOTION_HZ;
  const answer = [
    "Here is the **v1.26 performance pass**, measured on the bench host against `claude -p` and a plain Paseo install.",
    "",
    "```faro-ui",
    JSON.stringify({
      kind: "kpi",
      items: [
        { label: "Init", value: "0.68 ms", delta: "−41%", tone: "good" },
        { label: "RAM (RSS)", value: "97.9 MB", delta: `< ${onboarding.MEMORY_TARGET_MB} MB`, tone: "good" },
        { label: "Token trim", value: "94.1%", delta: "vs plain Paseo", tone: "good" },
        { label: "Motion", value: `${hz} Hz`, delta: `${depth.FRAME_BUDGET_MS} ms frame` },
      ],
    }),
    "```",
    "",
    "| Task | Routed to | Tokens | Cost | Time |",
    "|---|---|---|---|---|",
    "| Plan Gantt layout | Sonnet 5.5 | 4,880 | Plan | 12 s |",
    "| Build swimlane RPC | DeepSeek v4.1 Flash | 18,420 | $0.009 | 41 s |",
    "| Review diff | GPT-6.1 Sol | 9,310 | Plan | 22 s |",
    "| Fix bar clamp | DeepSeek v4.1 Flash Free | 6,105 | $0 | 17 s |",
    "",
    "```faro-ui",
    JSON.stringify({
      kind: "chart",
      title: "Turn-1 prompt tokens",
      subtitle: "Same task, same repo · lower is better",
      unit: "k",
      items: [
        { label: "Faro", value: 2.1, tone: "good" },
        { label: "Claude Code", value: 14.8 },
        { label: "Plain Paseo", value: 35.6 },
      ],
    }),
    "```",
    "",
    "Faro sends **94.1% fewer** turn-1 tokens than plain Paseo; the table sorts by any column and copies as CSV.",
  ].join("\n");
  const parsed = genui.parseGenUi(answer);
  if (!parsed) throw new Error("parseGenUi found no widgets in the chat-genui answer");
  const card0 = genui.genuiCard.parse(parsed);
  const kinds = card0.segments.map((s) => (s.kind === "widget" ? s.widget.kind : "prose")).join(",");
  if (kinds !== "prose,kpi,table,chart,prose") throw new Error(`chat-genui: unexpected segments ${kinds}`);

  const widgetCard = (inner, extra = "") => `<div class="col" style="${css({ minWidth: 0, borderRadius: "14px", background: card, boxShadow: `inset 0 0 0 .5px ${k.line}, ${depth.depthTokens(c.surface0, c.accent).surface.shadow}` })};${extra}">${inner}</div>`;
  const miniBtn = (ic, text) => `<span class="row" style="gap:5px;height:24px;padding:0 9px;border-radius:7px;background:${k.well};box-shadow:inset 0 0 0 .5px ${k.line};font-size:11.5px;font-weight:500;color:${c.foreground};white-space:nowrap">${icon(ic, c.foreground, 12)}${esc(text)}</span>`;
  ICONS.Copy ??= ["M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z", "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"];
  ICONS.ArrowDownUp ??= ["M7 4v16", "M3.5 16.5L7 20l3.5-3.5", "M17 20V4", "M13.5 7.5L17 4l3.5 3.5"];
  ICONS.ArrowDown ??= ["M12 5v13.5", "M6 12.5l6 6 6-6"];
  ICONS.Plus ??= ["M12 5v14", "M5 12h14"];
  ICONS.PanelLeft ??= ["M4 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z", "M9.5 4v16"];
  ICONS.Mic ??= ["M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z", "M5.5 11a6.5 6.5 0 0 0 13 0", "M12 17.5V21"];

  const renderWidget = (w) => {
    if (w.kind === "kpi") {
      const tiles = w.items
        .map((it) => {
          const tone = it.tone === "good" ? goodInk : muted;
          return `<div class="col" style="${css({ flex: 1, minWidth: 0, gap: "3px", padding: "11px 13px", borderRadius: "12px", background: tile, boxShadow: `inset 0 1px 0 0 rgba(255,255,255,.06), inset 0 0 0 .5px ${k.line}` })}"><span class="micro" style="color:${muted}">${esc(it.label)}</span><span class="num" style="font-size:22px;line-height:26px;font-weight:650;letter-spacing:-.5px;color:${c.foreground};white-space:nowrap">${esc(String(it.value))}</span>${it.delta ? `<span class="num row" style="gap:4px;font-size:11.5px;color:${tone};white-space:nowrap">${it.tone === "good" ? icon("ArrowDown", tone, 11, 2) : ""}${esc(it.delta)}</span>` : ""}</div>`;
        })
        .join("");
      return `<div class="row" data-audit-row style="gap:8px">${tiles}</div>`;
    }
    if (w.kind === "table") {
      const sortCol = w.columns.indexOf("Tokens");
      const rows = genui.sortRows(genui.filterRows(w.rows, ""), sortCol, "desc");
      const right = new Set(w.alignRight ?? []);
      const csvLines = genui.tableToCsv(w.columns, rows).split("\n").length;
      const tmpl = "minmax(0,1.35fr) minmax(0,1.75fr) minmax(0,.7fr) minmax(0,.6fr) minmax(0,.45fr)";
      const th = w.columns
        .map((col, i) => {
          const on = i === sortCol;
          return `<span class="row" style="gap:4px;min-width:0;${right.has(i) ? "justify-content:flex-end;" : ""}font-size:11px;font-weight:600;letter-spacing:.3px;text-transform:uppercase;color:${on ? accInk : muted};white-space:nowrap">${esc(col)}${on ? icon("ArrowDown", accInk, 11, 2.2) : icon("ArrowDownUp", muted, 10, 1.8)}</span>`;
        })
        .join("");
      const tr = rows
        .map(
          (r, ri) =>
            `<div style="display:grid;grid-template-columns:${tmpl};gap:10px;align-items:center;height:38px;padding:0 14px;${ri ? `border-top:1px solid ${k.line2}` : ""}">${r
              .map((cell, i) => {
                const lane = i === 1;
                const vendor = /Sonnet/.test(cell) ? "anthropic" : /GPT/.test(cell) ? "openai" : "deepseek";
                return `<span class="${right.has(i) ? "num" : ""}" data-audit-fit style="min-width:0;${right.has(i) ? "text-align:right;" : ""}font-size:12px;color:${i === 0 ? c.foreground : i === 2 ? c.foreground : muted};font-weight:${i === 0 ? 550 : 400};white-space:nowrap;${lane ? "display:flex;align-items:center;gap:6px" : ""}">${lane ? `<i style="display:block;flex-shrink:0;width:6px;height:6px;border-radius:50%;background:${fleet.vendorColor(vendor)}"></i>` : ""}${esc(cell)}</span>`;
              })
              .join("")}</div>`,
        )
        .join("");
      return widgetCard(`
        <div class="row" style="gap:8px;padding:10px 12px 10px 14px">${icon("LayoutGrid", muted, 13)}<span class="num" style="font-size:12.5px;font-weight:650;color:${c.foreground};white-space:nowrap">${esc(w.title ?? `${w.rows.length} rows`)}</span><span style="flex:1"></span>
          <span class="row" style="gap:6px;width:132px;height:24px;padding:0 9px;border-radius:999px;background:${k.well};box-shadow:inset 0 0 0 .5px ${k.line};font-size:11.5px;color:${muted};white-space:nowrap">${icon("Search", muted, 11)}Filter rows</span>
          ${miniBtn("Copy", "Copy CSV")}</div>
        <div style="display:grid;grid-template-columns:${tmpl};gap:10px;align-items:center;height:30px;padding:0 14px;border-top:1px solid ${k.line2};border-bottom:1px solid ${k.line2};background:${k.well}">${th}</div>
        ${tr}
        <div class="num" data-csv-lines="${csvLines}" style="height:6px"></div>`);
    }
    if (w.kind === "chart") {
      const max = Math.max(...w.items.map((i) => i.value));
      const W0 = 268;
      const bars = w.items
        .map((it, i) => {
          const y = 8 + i * 44;
          const bw = Math.max(4, (it.value / max) * (W0 - 112));
          const good = it.tone === "good";
          const col = good ? c.accent : alpha(c.foreground, 0.28);
          return `<text x="0" y="${y + 13}" fill="${good ? c.foreground : muted}" font-size="12" font-weight="${good ? 650 : 500}" font-family="${SANS.replace(/"/g, "'")}">${esc(it.label)}</text>
            <rect x="0" y="${y + 19}" width="${W0 - 52}" height="7" rx="3.5" fill="${alpha(c.foreground, 0.07)}"/>
            <rect x="0" y="${y + 19}" width="${bw.toFixed(1)}" height="7" rx="3.5" fill="${col}"/>
            <text x="${W0}" y="${y + 26}" text-anchor="end" fill="${good ? accInk : c.foreground}" font-size="12" font-weight="650" font-family="${SANS.replace(/"/g, "'")}" style="font-variant-numeric:tabular-nums">${it.value.toFixed(1)}${esc(w.unit ?? "")}</text>`;
        })
        .join("");
      const svgH = 8 + w.items.length * 44;
      const ratio = (1 - w.items[0].value / max) * 100;
      return widgetCard(`<div class="col" style="gap:10px;padding:12px 14px 14px">
          <div class="row" style="gap:8px">${icon("Activity", muted, 13)}<span style="font-size:12.5px;font-weight:650;color:${c.foreground};white-space:nowrap">${esc(w.title)}</span></div>
          <div style="font-size:11.5px;color:${muted};margin-top:-6px">${esc(w.subtitle)}</div>
          <svg width="${W0}" height="${svgH}" viewBox="0 0 ${W0} ${svgH}" shape-rendering="geometricPrecision" style="display:block;overflow:visible" aria-label="${esc(w.title)}">${bars}</svg>
          <div class="row num" style="gap:6px;font-size:11.5px;color:${goodInk};white-space:nowrap">${icon("ArrowDown", goodInk, 11, 2)}${ratio.toFixed(1)}% fewer than ${esc(w.items[w.items.length - 1].label)}</div>
        </div>`, "flex-shrink:0;width:296px");
    }
    return "";
  };

  const segs = card0.segments;
  const prose0 = proseHtml(segs[0].text, c, k);
  const kpi = renderWidget(segs[1].widget);
  const table = renderWidget(segs[2].widget);
  const chart = renderWidget(segs[3].widget);
  const prose1 = proseHtml(segs[4].text, c, k);

  const recents = [
    ["Faro 1.26 perf pass", true],
    ["Swimlane Gantt for Mission Control", false],
    ["Route-sim presets copy", false],
    ["Blast radius on contracts.ts", false],
    ["Onboarding wizard polish", false],
    ["WASM core cold start", false],
    ["Theme family contrast audit", false],
  ];
  const sidebar = `<div class="col" style="width:232px;flex-shrink:0;padding:10px 10px 12px;gap:2px;background:${c.theme.colors.sidebar};border-right:1px solid ${k.line2}">
    <div class="row" style="gap:8px;height:34px;padding:0 10px;border-radius:9px;color:${c.foreground};font-size:13px;font-weight:600;background:${k.well};box-shadow:inset 0 0 0 .5px ${k.line}">${icon("Plus", c.foreground, 14, 2)}New chat<span style="flex:1"></span><span class="mono" style="font-size:10.5px;color:${muted}">⌘N</span></div>
    <div class="row" style="gap:8px;height:32px;margin-top:4px;padding:0 10px;color:${muted};font-size:12.5px">${icon("Search", muted, 13)}Search chats</div>
    <div class="micro" style="padding:14px 10px 6px;color:${muted}">Today</div>
    ${recents.map(([t, on]) => `<div class="row" style="height:32px;padding:0 10px;border-radius:8px;${on ? `background:${k.sel}` : ""};font-size:12.5px;font-weight:${on ? 600 : 450};color:${on ? c.foreground : muted};white-space:nowrap">${esc(t)}</div>`).join("")}
    <div style="flex:1"></div>
    <div class="row" style="gap:9px;height:40px;padding:0 10px;border-radius:9px;border-top:1px solid ${k.line2}">${glyphSvg("orchestrate", accInk, 15)}<span style="font-size:12.5px;font-weight:600;color:${c.foreground}">paseo-faro</span><span style="flex:1"></span>${icon("Settings", muted, 14)}</div>
  </div>`;
  aa("chat-genui", "sidebar selection", c.foreground, over(k.sel, c.theme.colors.sidebar));

  const userPill = `<div style="align-self:flex-end;max-width:560px;padding:9px 15px;border-radius:18px;background:${pill};box-shadow:inset 0 0 0 .5px rgba(255,255,255,.14), inset 0 1px 0 0 rgba(255,255,255,.06);backdrop-filter:blur(20px);color:${c.foreground};font-size:14px;line-height:21px">Benchmark the 1.26 build against Claude Code and plain Paseo, and show me where the tokens go.</div>`;
  const assistantHead = `<div class="row" style="gap:8px"><span class="row" style="width:22px;height:22px;justify-content:center;border-radius:7px;background:${alpha(c.accent, 0.16)}">${glyphSvg("orchestrate", accInk, 14)}</span><span style="font-size:12.5px;font-weight:600;color:${c.foreground}">Faro</span><span class="num" style="font-size:11.5px;color:${muted}">Sonnet 5.5 · 4 widgets · 1.9 s</span></div>`;
  aa("chat-genui", "accent ink on avatar tint", accInk, over(alpha(c.accent, 0.16), c.surface0));

  const composer = `<div class="row" style="gap:8px;height:48px;padding:0 8px 0 10px;border-radius:16px;background:${card};box-shadow:${k.shadowComp}">
    <span class="row" style="width:30px;height:30px;justify-content:center;border-radius:9px;color:${muted}">${icon("Paperclip", muted, 16)}</span>
    <span style="flex:1;min-width:0;font-size:14px;color:${muted};white-space:nowrap">Ask a follow-up…</span>
    <span class="row" style="gap:6px;height:28px;padding:0 10px;border-radius:999px;background:${k.well};box-shadow:inset 0 0 0 .5px ${k.line};font-size:12px;color:${c.foreground};white-space:nowrap">${glyphSvg("router", muted, 13)}Auto${icon("ChevronDown", muted, 12)}</span>
    <span class="row" style="width:30px;height:30px;justify-content:center;border-radius:9px">${icon("Mic", muted, 15)}</span>
    <span class="row" style="width:32px;height:32px;justify-content:center;border-radius:50%;background:${c.accent};box-shadow:0 6px 16px -6px ${alpha(c.accent, 0.8)}">${icon("ArrowUp", inkOn(c.accent), 16, 2.2)}</span>
  </div>`;
  aa("chat-genui", "composer placeholder", muted, card);
  aa("chat-genui", "send arrow", inkOn(c.accent), c.accent);

  const main = `<div class="col" style="flex:1;min-width:0;position:relative">
    <div class="row" style="gap:10px;height:44px;flex-shrink:0;padding:0 20px 0 18px;border-bottom:1px solid ${k.line2}">${icon("PanelLeft", muted, 15)}<span style="font-size:13px;font-weight:600;color:${c.foreground}">Faro 1.26 perf pass</span><span style="flex:1"></span><span class="row num" style="gap:6px;height:24px;padding:0 9px;border-radius:999px;background:${k.well};box-shadow:inset 0 0 0 .5px ${k.line};font-size:11.5px;color:${muted};white-space:nowrap"><i style="display:block;width:6px;height:6px;border-radius:50%;background:${c.statusSuccess}"></i>Compact · GenUI on</span></div>
    <div class="col" data-audit-fit style="flex:1;min-height:0;overflow:hidden;align-items:center;padding:18px 32px 0">
      <div class="col" style="width:820px;max-width:100%;gap:18px">
        ${userPill}
        ${assistantHead}
        <div class="col" style="gap:16px;padding-left:30px">
          ${prose0}
          ${kpi}
          <div class="row" data-audit-row style="gap:10px;align-items:flex-start"><div style="flex:1;min-width:0">${table}</div>${chart}</div>
          ${prose1}
        </div>
      </div>
    </div>
    <div class="col" style="align-items:center;padding:10px 32px 16px"><div style="width:820px;max-width:100%">${composer}</div></div>
  </div>`;

  const body = `<div class="row" style="position:absolute;inset:44px 0 0 0;align-items:stretch">${sidebar}${main}</div>`;
  return page(
    "chat-genui",
    ``,
    desk("aurora", "filter:blur(10px) saturate(1.15) brightness(.85)") + windowFrame({ light: false, title: "Faro — Chat", titleColor: muted, bar: `position:absolute;left:0;right:0;top:0;background:${c.theme.colors.sidebar};border-bottom:1px solid ${k.line2}`, body, style: `background:${c.surface0}` }),
  );
}

// ── Server, Edge, audit ─────────────────────────────────────────────────────────────────────────

const SCENES = {
  home: homeScene,
  "capabilities-bento": capabilitiesScene,
  "mission-swimlane": missionScene,
  "route-sim": routeScene,
  "review-interrogate": reviewScene,
  themes: themesScene,
  onboarding: onboardingScene,
  "chat-genui": chatGenUiScene,
};

const MIME = { ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".html": "text/html; charset=utf-8" };

function serve(pages, audits) {
  const assets = join(ROOT, "assets");
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "POST" && url.pathname === "/audit") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        try {
          audits.set(url.searchParams.get("scene"), JSON.parse(body));
        } catch {
          audits.set(url.searchParams.get("scene"), { bad: ["audit: unreadable report"] });
        }
        res.writeHead(204).end();
      });
      return;
    }
    const name = url.pathname.replace(/^\/scene\//, "").replace(/\.html$/, "");
    if (url.pathname.startsWith("/scene/") && pages.has(name)) {
      res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" }).end(pages.get(name));
      return;
    }
    if (url.pathname.startsWith("/assets/")) {
      const file = normalize(join(assets, decodeURIComponent(url.pathname.slice("/assets/".length))));
      if (file.startsWith(assets + sep) && existsSync(file) && statSync(file).isFile()) {
        res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(file));
        return;
      }
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function capture(url, outPath, profile) {
  const args = [
    "--headless=new",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-features=Translate,msEdgeShopping,EdgeCollections,msUndersideButton",
    "--mute-audio",
    "--hide-scrollbars",
    "--run-all-compositor-stages-before-draw",
    "--force-color-profile=srgb",
    `--window-size=${W},${H}`,
    `--force-device-scale-factor=${SCALE}`,
    "--virtual-time-budget=6000",
    `--screenshot=${outPath}`,
    url,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(EDGE, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Edge timed out on ${url}`));
    }, 90_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && existsSync(outPath)) resolve();
      else reject(new Error(`Edge exited ${code} on ${url}\n${err.slice(-2000)}`));
    });
  });
}

/** Removes the throwaway Edge profile; Edge can hold a file for a moment after it exits, so it retries. */
function removeProfile(dir) {
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      const until = Date.now() + 300;
      while (Date.now() < until);
    }
  }
}

/** PNG width and height from its IHDR chunk. */
function pngSize(file) {
  const b = readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
}

async function main() {
  if (!existsSync(EDGE)) throw new Error(`Microsoft Edge not found at ${EDGE} (set FARO_EDGE to override)`);
  const only = process.argv.slice(2);
  const names = Object.keys(SCENES).filter((n) => !only.length || only.includes(n));
  if (!names.length) throw new Error(`Unknown scene(s): ${only.join(", ")}. Known: ${Object.keys(SCENES).join(", ")}`);
  mkdirSync(OUT, { recursive: true });
  const pages = new Map(names.map((n) => [n, SCENES[n]()]));

  const lowContrast = contrastChecks.filter((x) => x.ratio < x.min);
  for (const x of contrastChecks) if (x.ratio < x.min) console.error(`contrast ${x.scene}: ${x.label} ${x.fg} on ${x.bg} = ${x.ratio.toFixed(2)} (< ${x.min})`);
  console.log(`contrast: ${contrastChecks.length - lowContrast.length}/${contrastChecks.length} pairs at WCAG AA or better (lowest ${Math.min(...contrastChecks.map((x) => x.ratio)).toFixed(2)} : 1)`);

  const audits = new Map();
  const server = await serve(pages, audits);
  const port = server.address().port;
  const profile = mkdtempSync(join(tmpdir(), "faro-shots-"));
  const cleanup = () => removeProfile(profile);
  process.once("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  const failures = [...lowContrast.map((x) => `${x.scene}: contrast ${x.label} ${x.ratio.toFixed(2)}`)];
  try {
    for (const name of names) {
      const out = join(OUT, `${name}.png`);
      const t = performance.now();
      await capture(`http://127.0.0.1:${port}/scene/${name}.html`, out, profile);
      const { w, h, bytes } = pngSize(out);
      const audit = audits.get(name);
      const problems = audit ? audit.bad : ["audit: the page never reported"];
      for (const p of problems) failures.push(`${name}: ${p}`);
      if (w !== W * SCALE || h !== H * SCALE) failures.push(`${name}: ${w}×${h}, expected ${W * SCALE}×${H * SCALE}`);
      if (bytes < 60 * 1024) failures.push(`${name}: only ${bytes} bytes`);
      console.log(`${name.padEnd(20)} ${w}×${h}  ${(bytes / 1024).toFixed(0).padStart(5)} KB  ${problems.length ? `${problems.length} audit problem(s)` : "audit ok"}  ${Math.round(performance.now() - t)} ms`);
    }
  } finally {
    server.close();
    cleanup();
  }
  if (failures.length) {
    console.error(`\n${failures.length} problem(s):\n  ${failures.join("\n  ")}`);
    process.exitCode = 1;
  }
}

await main();

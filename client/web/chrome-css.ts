import type { Colors } from "../tokens";
import { EASE_FLUID, EASE_OUT, MONO, R, SANS, alpha, isLight, isStepped, neutral } from "../tokens";
import { ASLEEP_ATTR, LOOK_MARK, PANE, SIDE_MARK } from "./types";
import { depthCss } from "../ui/depth";

/** Set on <html> when Compact chat is off (client/genui.tsx mirrors the `chatCompact` setting). */
export const ROOMY_ATTR = "data-faro-chat-roomy";

export const ASLEEP_CSS = `:root[${ASLEEP_ATTR}] :is([data-faro-pulse], [data-faro-breathe], [data-faro-logo], [data-faro-px], [data-faro-flow], [data-faro-glyph], [data-faro-ping], [data-faro-wave], [data-faro-lane], [data-faro-sk], [data-faro-shimmer], [data-testid="turn-working-indicator"] div[dir="auto"]),
:root[${ASLEEP_ATTR}] :is([data-testid="message-input-root"], [data-faro-beam])::after { animation-play-state: paused !important; }`;

export function buildChromeCss(c: Colors, glassy: boolean, lite: boolean, gap: string): string {
  const light = isLight(c.surface0);
  const k = neutral(light);
  const lineStrong = light ? "rgba(0, 0, 0, 0.12)" : "rgba(255, 255, 255, 0.13)";
  const rComposer = `${R.composer}px`;
  const rCard = `${R.card}px`;
  const rControl = `${R.control}px`;
  const rChip = `${R.chip}px`;
  const rPane = isStepped() ? "6px" : "16px";
  const rPalette = isStepped() ? "10px" : "22px";
  const beam = light
    ? `conic-gradient(from var(--faro-beam), transparent 0deg 200deg, color-mix(in srgb, ${c.accent} 40%, transparent) 280deg, ${c.accent} 345deg, transparent 360deg)`
    : `conic-gradient(from var(--faro-beam), transparent 0deg 200deg, color-mix(in srgb, ${c.accent} 45%, transparent) 280deg, color-mix(in srgb, ${c.accent} 70%, #fff) 335deg, #fff 350deg, transparent 360deg)`;
  const glowFill = light ? `color-mix(in srgb, ${c.accent} 9%, transparent)` : `color-mix(in srgb, ${c.accent} 12%, rgba(255, 255, 255, 0.05))`;

  return `${LOOK_MARK}
:root { --faro-bubble-glass: ${k.bubble}; }
${depthCss(c.surface0, c.accent)}
html, body {
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  font-optical-sizing: auto;
  font-feature-settings: "ss01", "cv11";
  letter-spacing: -0.006em;
}
::selection { background: color-mix(in srgb, ${c.accent} 26%, transparent); }
[data-faro-glass="clear"] { background-color: transparent !important; }
@media (min-width: 900px) {
  [${PANE}="row"] { padding: 8px !important; gap: 8px !important; box-sizing: border-box !important; background-color: ${gap} !important; }
  [${PANE}="side"] { border-radius: ${rPane} !important; box-shadow: ${k.shadowSide} !important; }
  [${PANE}="main"] { border-radius: ${rPane} !important; overflow: hidden !important; box-shadow: ${k.shadowWin} !important; }
  ${glassy ? `[${PANE}="main"][data-faro-screen="home"] { box-shadow: none !important; }` : ""}
}
@property --faro-beam { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
@keyframes faro-beam { to { --faro-beam: 360deg; } }
[data-testid="message-input-root"], [data-faro-beam] { position: relative; }
[data-testid="message-input-root"] {
  border-radius: ${rComposer} !important;
  border-color: transparent !important;
  background-color: ${k.raised} !important;
  background-image: none !important;
  box-shadow: ${k.shadowComp} !important;
  transition: none !important;
}
[data-testid="message-input-root"]::before {
  content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  box-shadow: ${k.shadowCompFocus}; opacity: 0; transition: opacity 180ms var(--faro-spring, ${EASE_OUT});
}
[data-testid="message-input-root"]:focus-within::before { opacity: 1; }
[data-testid="message-input-root"]::after, [data-faro-beam]::after {
  content: ""; position: absolute; inset: -1px; border-radius: inherit; padding: 1.5px; pointer-events: none;
  background: ${beam};
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor; mask-composite: exclude; opacity: 0;
  transition: opacity 600ms ${EASE_FLUID};
}
[data-faro-beam]::after { opacity: .9; animation: faro-beam 6s linear infinite; }
[data-testid="message-input-root"]:focus-within::after, [data-faro-beam]:focus-within::after { opacity: 1; animation: faro-beam 3.6s linear infinite; }
[data-testid="message-input-root"] textarea { font-size: 14px !important; line-height: 20px !important; letter-spacing: -0.006em; }
[data-testid="message-input-root"] textarea::placeholder { color: ${c.foregroundMuted}; opacity: .85; }
[data-testid="user-message"] { --colors-surface3: ${k.bubble}; }
[data-testid="user-message"] [dir="auto"] { font-size: 14.5px !important; line-height: 1.55 !important; letter-spacing: -0.006em; }
[data-testid="user-message-timestamp"], [data-testid="user-message-trailing-row"] { opacity: 0; transition: opacity 180ms ${EASE_OUT}; }
[data-testid="user-message"]:hover [data-testid="user-message-timestamp"],
[data-testid="user-message"]:hover [data-testid="user-message-trailing-row"] { opacity: 1; }
[data-testid="assistant-message"] { letter-spacing: -0.006em; }
[data-testid="assistant-message"] pre { border-radius: ${rControl} !important; background-color: ${k.code} !important; box-shadow: 0 0 0 1px ${k.line2}; }
[data-testid="assistant-message"] h1, [data-testid="assistant-message"] h2, [data-testid="assistant-message"] h3 { letter-spacing: -0.022em; font-weight: 600 !important; }
[data-testid="assistant-message"] p, [data-testid="assistant-message"] li { font-size: 14.5px !important; line-height: 1.7 !important; }
[data-testid="assistant-message"] p { margin-bottom: 12px !important; }
[data-testid="assistant-message"] li + li { margin-top: 3px; }
[data-testid="assistant-message"] ul, [data-testid="assistant-message"] ol { padding-left: 18px !important; }
[data-testid="assistant-message"] li::marker { color: ${c.foregroundMuted}; }
[data-testid="assistant-message"] strong, [data-testid="assistant-message"] b { font-weight: 600 !important; }
[data-testid="assistant-message"] a { text-decoration: underline !important; text-decoration-color: ${alpha(c.accent, 0.35)} !important; text-underline-offset: 3px; }
[data-testid="assistant-message"] a:hover { text-decoration-color: ${c.accent} !important; }
[data-testid="assistant-message"] :not(pre) > code {
  color: ${alpha(c.foreground, 0.92)} !important; background-color: ${k.well} !important;
  box-shadow: 0 0 0 1px ${k.line2}; font-family: ${MONO} !important; font-size: 12.5px !important; padding: 1px 5px !important; border-radius: 5px;
}
[data-testid="assistant-message"] a > code { color: inherit !important; }
[data-testid="assistant-message"] blockquote { border-left: 3px solid ${alpha(c.accent, 0.35)} !important; padding-left: 12px !important; color: ${c.foregroundMuted} !important; }
${frameCss()}
${compactChatCss(c, k.code, k.line2, k.well)}
${genUiCss(c, k.line2, k.well)}
[data-faro-hide] { display: none !important; }
[data-testid="tool-call-group"], [data-testid="tool-call-badge"], [data-testid="turn-summary"] { opacity: .62; transition: opacity 180ms ${EASE_OUT}; }
[data-testid="tool-call-group"]:hover, [data-testid="tool-call-badge"]:hover, [data-testid="turn-summary"]:hover { opacity: 1; }
[data-testid="turn-footer"] { opacity: .45; transition: opacity 180ms ${EASE_OUT}; }
@media (hover: hover) {
  [data-testid="turn-footer"] { opacity: 0; }
  [data-testid="turn-footer"]:hover, [data-testid="turn-footer"]:focus-within { opacity: .9; }
}
@keyframes faro-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
[data-testid="turn-working-indicator"] div[dir="auto"], [data-faro-shimmer] {
  background: linear-gradient(90deg, ${c.foregroundMuted} 0%, ${c.foregroundMuted} 40%, ${c.foreground} 50%, ${c.foregroundMuted} 60%, ${c.foregroundMuted} 100%);
  background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent !important;
  animation: faro-shimmer 2.2s linear infinite;
}
[data-testid="timeline-plan-card"], [data-testid="permission-plan-card"], [data-testid="permission-request-question"], [data-testid="turn-changes-card"] {
  border-radius: ${rCard} !important; border-color: transparent !important;
  background-color: ${k.raised} !important; background-image: none !important; box-shadow: ${k.shadowCard} !important;
}
[data-faro-glow] { position: relative; }
[data-faro-glow]::after, [data-faro-glow]::before { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; opacity: 0; transition: opacity 350ms ${EASE_FLUID}; }
[data-faro-glow]::after { background: radial-gradient(240px circle at var(--faro-mx, 50%) var(--faro-my, 50%), ${glowFill}, transparent 62%); }
[data-faro-glow]::before {
  padding: 1px; background: radial-gradient(160px circle at var(--faro-mx, 50%) var(--faro-my, 50%), color-mix(in srgb, ${c.accent} 75%, #fff), transparent 70%);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude;
}
@media (hover: hover) { [data-faro-glow]:hover::after, [data-faro-glow]:hover::before { opacity: 1; } }
[data-testid="floating-header"] { -webkit-backdrop-filter: saturate(1.4) blur(16px); backdrop-filter: saturate(1.4) blur(16px); }
[data-testid="workspace-tabs-row"] [role="tab"], [data-testid="workspace-tabs-row"] [role="button"] { border-radius: 8px !important; }
[data-testid="sidebar-nav-scroll"] [role="button"], [data-testid="sidebar-pinned-list"] [role="button"],
[data-testid="sidebar-project-list"] [role="button"], [data-testid="sidebar-status-list-scroll"] [role="button"] { border-radius: 10px !important; }
[data-testid="sidebar-nav-scroll"] { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent); }
[data-testid="command-center-panel"] {
  border-radius: ${rPalette} !important; border-color: transparent !important;
  background-color: ${k.pop} !important; background-image: none !important;
  -webkit-backdrop-filter: blur(40px) saturate(1.8); backdrop-filter: blur(40px) saturate(1.8);
  box-shadow: ${k.shadowPop}, 0 50px 100px -40px rgba(0, 0, 0, 0.45) !important;
  width: 600px !important; max-width: calc(100vw - 32px) !important;
}
div:has(> [data-testid="command-center-panel"]) > div:not([data-testid]) { background-color: ${light ? "rgba(20, 14, 10, 0.12)" : "rgba(0, 0, 0, 0.38)"} !important; }
[data-testid="command-center-results"] button { border-radius: 9px !important; margin: 0 8px !important; padding-left: 8px !important; padding-right: 8px !important; }
[data-testid="command-center-input"] { font-size: 15px !important; letter-spacing: -0.01em; }
[data-testid="scroll-to-bottom-button"] { border-radius: ${rChip} !important; box-shadow: ${k.shadowPop} !important; }
[data-testid="context-window-meter"] { opacity: .8; }
[role="button"] { transition: background-color 180ms ${EASE_OUT}, border-color 180ms ${EASE_OUT}, opacity 150ms ${EASE_OUT}, transform 200ms ${EASE_FLUID} !important; }
:focus-visible:not(input):not(textarea):not([contenteditable="true"]) { outline: 2px solid ${c.accent} !important; outline-offset: 2px !important; }
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: transparent; border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; }
*:hover::-webkit-scrollbar-thumb { background-color: ${lineStrong}; }
::-webkit-scrollbar-thumb:hover { background-color: ${alpha(c.foregroundMuted, 0.55)} !important; }
@media (prefers-reduced-motion: reduce) {
  [data-testid="turn-working-indicator"] div[dir="auto"], [data-faro-shimmer] { animation: none; color: ${c.foregroundMuted} !important; background: none; }
  [role="button"], [data-testid="message-input-root"], [data-testid="message-input-root"]::before { transition: none !important; }
  [data-testid="message-input-root"]::after, [data-faro-beam]::after { animation: none; }
  [data-faro-glow]::after, [data-faro-glow]::before { display: none; }
}
${lite ? `*, *::before, *::after { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
[data-testid="message-input-root"]::after, [data-faro-beam]::after { animation: none !important; }
[data-testid="turn-working-indicator"] div[dir="auto"], [data-faro-shimmer] { animation: none !important; color: ${c.foregroundMuted} !important; background: none !important; }
[data-testid="command-center-panel"] { background-color: ${light ? "#FCFCFC" : "#232328"} !important; }` : ""}
${ASLEEP_CSS}
`;
}

/**
 * 1.26 frame budget (5.55 ms at 180 Hz): long transcripts skip layout and paint for turns off screen
 * (`content-visibility: auto`, with a 96px placeholder height the browser then remembers), and each
 * GenUI answer and glass card is its own containment island, so a sort or a hover inside one never
 * re-lays the transcript around it.
 */
export function frameCss(): string {
  return `[data-testid="user-message"], [data-testid="assistant-message"] { content-visibility: auto; contain-intrinsic-size: auto 96px; }
[data-faro-genui], [data-faro-genui-card], [data-testid="timeline-plan-card"] { contain: layout style paint; }
[data-testid="message-input-root"]::after, [data-faro-beam]::after, [data-faro-breathe], [data-faro-rise] { backface-visibility: hidden; }`;
}

/**
 * Compact chat (on by default; off sets ROOMY_ATTR on <html>): the ChatGPT-web rhythm. Tighter
 * paragraphs and list items, slim one-line tool chips, rounded code chrome with a hairline rim.
 * Every rule is scoped under `:root:not([ROOMY_ATTR])`, so Off falls back to the roomier base rules.
 */
export function compactChatCss(c: Colors, code: string, line: string, well: string): string {
  const on = `:root:not([${ROOMY_ATTR}])`;
  const A = `${on} [data-testid="assistant-message"]`;
  return `${A} p, ${A} li { font-size: 14.5px !important; line-height: 1.62 !important; }
${A} p { margin-top: 0 !important; margin-bottom: 8px !important; }
${A} li + li { margin-top: 2px; }
${A} h1, ${A} h2, ${A} h3 { margin-top: 14px !important; margin-bottom: 6px !important; line-height: 1.3 !important; }
${A} pre { border-radius: 10px !important; background-color: ${code} !important; box-shadow: 0 0 0 1px ${line}, inset 0 1px 0 0 rgba(255, 255, 255, ${isLight(c.surface0) ? 0.6 : 0.04}); padding: 10px 12px !important; margin: 6px 0 10px !important; font-size: 12.5px !important; line-height: 1.55 !important; }
${A} blockquote { margin: 6px 0 10px !important; }
${on} [data-testid="user-message"] [dir="auto"] { line-height: 1.5 !important; }
${on} :is([data-testid="tool-call-group"], [data-testid="tool-call-badge"]) { min-height: 26px; border-radius: 8px !important; background-color: ${well}; }
${on} [data-testid="tool-call-badge"] [dir="auto"] { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 12.5px !important; }`;
}

/** GenUI answers: the same reading scale as an assistant message (14.5px, ~72ch measure). */
export function genUiCss(c: Colors, line: string, well: string): string {
  const G = "[data-faro-genui]";
  return `${G} { letter-spacing: -0.006em; font-variant-numeric: tabular-nums; }
${G} [data-faro-genui-prose] p, ${G} [data-faro-genui-prose] li { font-size: 14.5px !important; line-height: 1.62 !important; }
${G} [data-faro-genui-prose] p { margin-top: 0 !important; margin-bottom: 8px !important; }
${G} [data-faro-genui-prose] h1, ${G} [data-faro-genui-prose] h2, ${G} [data-faro-genui-prose] h3 { letter-spacing: -0.022em; font-weight: 600 !important; margin-top: 12px !important; margin-bottom: 6px !important; }
${G} [data-faro-genui-prose] :not(pre) > code { background-color: ${well} !important; box-shadow: 0 0 0 1px ${line}; font-family: ${MONO} !important; font-size: 12.5px !important; padding: 1px 5px !important; border-radius: 5px; }
${G} [data-faro-genui-prose] blockquote { border-left: 3px solid ${alpha(c.accent, 0.35)} !important; padding-left: 12px !important; color: ${c.foregroundMuted} !important; }
${G} input::placeholder { color: ${c.foregroundMuted}; }`;
}

export function buildHeaderLookCss(): string {
  const HB = (kind: string) => `button:has([data-testid="faro-hb-${kind}"])`;
  const HB_WRAP = (kind: string) => `[role="toolbar"] > div:has([data-testid="faro-hb-${kind}"])`;
  const quiet = [HB("tx"), HB("side")].join(", ");
  const pills = [HB("state"), HB("island"), HB("diff")].join(", ");
  return `
${quiet}, ${pills} { height: 28px !important; border-radius: 8px !important; transition: background-color 160ms ease, border-color 160ms ease, transform 120ms ease !important; }
${quiet} { width: 28px !important; padding: 0 !important; justify-content: center !important; border-color: transparent !important; background-color: transparent !important; }
${quiet.split(", ").map((s) => `${s}:hover`).join(", ")} { background-color: rgba(127, 127, 127, 0.14) !important; }
${pills} { padding: 0 10px !important; }
${pills.split(", ").map((s) => `${s}:hover`).join(", ")} { background-color: rgba(127, 127, 127, 0.10) !important; }
${HB("island")} { border-radius: 999px !important; padding: 0 12px !important; }
${[HB("state"), HB("diff")].map((s) => `${s} > div:has(> [data-testid^="faro-hb-"])`).join(", ")} { width: auto !important; height: auto !important; overflow: visible !important; }
${[HB("state"), HB("diff"), HB("island")].join(", ")} { max-width: 420px !important; }
${HB("tx")} [data-testid="plugin-button-chevron"] { display: none !important; }
${[HB("tx"), HB("side"), HB("state"), HB("island"), HB("diff")].map((s) => `${s}:active`).join(", ")} { transform: scale(0.96); }
${HB_WRAP("state")} { order: -2; }
div:has(> [data-testid="workspace-header-subtitle"]) { order: -1; margin-right: 4px; }
[data-testid="workspace-header-title"][data-faro-title] { font-size: 0 !important; }
[data-testid="workspace-header-title"][data-faro-title]::before { content: attr(data-faro-title); display: block; max-width: 420px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--faro-crumb-size, 14px); }
[data-testid="workspace-header-subtitle"] { display: inline-flex !important; align-items: center; gap: 8px; }
[data-testid="workspace-header-subtitle"][data-faro-mono]::before { content: attr(data-faro-mono); display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 5px; background: var(--faro-mono-bg, rgba(127,127,127,.25)); color: var(--faro-mono-fg, inherit); font: 700 11px/18px ${SANS}; }
[data-testid="workspace-header-subtitle"]::after { content: "/"; margin: 0 2px 0 2px; opacity: 0.45; }
[data-testid="workspace-header-title"] { font-weight: 600 !important; letter-spacing: -0.1px; }
body:has([data-testid="${SIDE_MARK}"]) [data-testid="composer-dock-header"] [data-testid="menu-button"][aria-label="Close menu"] { display: none !important; }
${HB_WRAP("island")} { order: -1; margin-right: 6px; }
[data-testid^="workspace-deck-entry-"]:has([data-testid="faro-hb-diff"]) [data-testid="composer-diff-stat-pill"] { display: none !important; }
`;
}

export const SOLO = "data-faro-solo";

export function buildSideChromeCss(browser: boolean): string {
  const SIDE = `div:has(> [data-testid="plugin-sidebar-view"] [data-testid="${SIDE_MARK}"])`;
  const FARO_SCREEN = `:is([data-faro-screen="home"], [data-faro-screen="mission"], [data-faro-screen="inbox"])`;
  return `
${SIDE} { position: relative; }
${SIDE} > [data-testid="sidebar-nav-scroll"], ${SIDE} > [data-testid="sidebar-footer"] {
  position: absolute !important; left: 0 !important; right: 0 !important; z-index: -1 !important;
  visibility: hidden !important; pointer-events: none !important;
}
${SIDE} > [data-testid="sidebar-nav-scroll"] { top: 52px !important; max-height: calc(100% - 110px) !important; -webkit-mask-image: none !important; mask-image: none !important; }
${SIDE} > [data-testid="sidebar-footer"] { bottom: 0 !important; }
${SIDE} > [data-testid="sidebar-nav-separator"], ${SIDE} > .pws-history-spacer { display: none !important; }
body:has([data-testid="${SIDE_MARK}"]) .pws-history { display: none !important; }
[data-testid="faro-side-list"] { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent); }
${FARO_SCREEN} [data-testid="composer-dock-header"] :is([data-testid="plugin-surface-title"], [data-testid="plugin-host-filter-trigger"], [data-testid="plugin-surface-close"]) { visibility: hidden !important; }
${FARO_SCREEN} [data-testid="composer-dock-header"] > div > div { border-bottom-color: transparent !important; }
body:has([data-testid="${SIDE_MARK}"]) ${FARO_SCREEN} [data-testid="composer-dock-header"] [data-testid="menu-button"][aria-label="Close menu"] { visibility: hidden !important; }
${browser ? `body:has([data-testid="${SIDE_MARK}"]):not(:has([data-testid="desktop-window-controls"])) ${FARO_SCREEN} [data-testid="composer-dock-header"]:has([data-testid="menu-button"][aria-label="Close menu"]) { height: 0 !important; min-height: 0 !important; overflow: hidden !important; }` : ""}
[data-testid="workspace-tabs-row"][${SOLO}] { height: 0 !important; min-height: 0 !important; overflow: hidden !important; opacity: 0 !important; border-width: 0 !important; padding-top: 0 !important; padding-bottom: 0 !important; }
`;
}

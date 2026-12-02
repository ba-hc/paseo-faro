/**
 * The activity capsule above the composer: what is running beside the agent's own turn. Helpers
 * (agents it started), terminals and the shells or monitors it left behind. Pure formatting here;
 * the sources are read by the client (hooks) and the daemon (terminal output).
 */

export type Counts = { helpers: number; terminals: number; background: number };

/** The pill's words, in English with the numbers apart so each language can say them its way. */
export function capsuleParts(c: Counts): Array<{ one: string; many: string; n: number }> {
  const parts = [
    { one: "{n} helper", many: "{n} helpers", n: c.helpers },
    { one: "{n} terminal", many: "{n} terminals", n: c.terminals },
    // Shells and monitors an agent left running count with the terminals' kind: things still going.
    { one: "{n} running task", many: "{n} running tasks", n: c.background },
  ];
  return parts.filter((p) => p.n > 0);
}

export const capsuleTotal = (c: Counts): number => c.helpers + c.terminals + c.background;

/** m:ss, or h:mm:ss past an hour. */
export function elapsedText(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The last `n` lines with something on them, each cut to `width`, oldest first. */
export function lastLines(lines: readonly string[], n = 3, width = 160): string[] {
  const kept = lines.map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  return kept.slice(-n).map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l));
}

/** A port a dev server or listener printed: `localhost:5173`, `http://127.0.0.1:3000`, `port 8080`. */
export function portOf(text: string): number | null {
  const m = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|::):(\d{2,5})\b|\bport\s+(\d{2,5})\b/i.exec(text);
  const n = Number(m?.[1] ?? m?.[2]);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/** A terminal's name: the command it ran when it has one, else what Paseo calls it. */
export function terminalName(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  return (flat.length > 48 ? `${flat.slice(0, 47)}…` : flat) || "Terminal";
}

/**
 * Tool output trimmed before it reaches a model: terminal colour codes, progress bars redrawn
 * with carriage returns, the same line printed a hundred times and the long tail of passing tests
 * cost context and say nothing. Pure functions, shared by the daemon and the client.
 */

const NL = "\n";
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
/** A line that is only a bar, a spinner or a percentage. */
const BAR = /^[\s[\]()|=#>\-.:·•*█▉▊▋▌▍▎▏░▒▓■□⣿⠁-⠿0-9%/]+$/;
/** A passing test or a check mark: worth counting, not reading. */
const PASS =
  /^\s*(?:✓|✔|√|ok \d+\b|PASS(?:ED)?\b|\[PASS\]|\(pass\)|test .+ \.\.\. ok$|.+ \.\.\. ok$|✓ .+|\d+ passing\b)|^\s*(?:ℹ |#\s)(?:pass|tests?|suites|duration_ms|cancelled|skipped|todo)\b/i;
/** Lines that make a failure readable. */
const SIGNAL =
  /error|fail|✕|✖|×|✗|not ok|assert|expected|received|exception|panic|traceback|cannot|can't|unable|undefined|missing|denied|timeout|timed out|segfault|ERR!|warning TS|TS\d{4}|:\d+:\d+|\bat .+\(.+:\d+\)|^\s*>\s|^\s*\|\s*\^|^\s*-\s|^\s*\+\s/i;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** Keeps only what a carriage return left on screen: the last redraw of each line. */
function lastRedraw(line: string): string {
  if (!line.includes("\r")) return line;
  const parts = line.split("\r").filter((p) => p.length > 0);
  return parts.at(-1) ?? "";
}

/**
 * Output as a reader of the terminal would see it, without the noise: no colour codes, no
 * progress bars, repeated lines folded to one with a count, and runs of passing tests folded to
 * a single "(N passing lines)" note.
 */
export function cleanOutput(text: string): string {
  const lines = stripAnsi(text.replace(/\r\n/g, NL)).split(NL).map(lastRedraw);
  const out: string[] = [];
  let passing = 0;
  let last: string | null = null;
  let repeats = 0;
  const pendingPass: string[] = [];
  const flushPass = () => {
    if (passing > 2) out.push(`(${passing} passing lines)`);
    else if (passing > 0) out.push(...pendingPass);
    passing = 0;
    pendingPass.length = 0;
  };
  const flushRepeat = () => {
    if (repeats > 0) out[out.length - 1] = `${out[out.length - 1]}  (×${repeats + 1})`;
    repeats = 0;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (line.trim() && line.trim().length > 3 && BAR.test(line) && /[█▉▊▋▌▍▎▏░▒▓■□⣿=#]{3,}|\d+%/.test(line)) continue;
    if (line.trim() && PASS.test(line)) {
      flushRepeat();
      last = null;
      passing++;
      pendingPass.push(line);
      continue;
    }
    flushPass();
    if (line === last && line.trim()) {
      repeats++;
      continue;
    }
    flushRepeat();
    // Collapse runs of blank lines to one.
    if (!line.trim() && out.length && !out[out.length - 1]!.trim()) continue;
    out.push(line);
    last = line;
  }
  flushPass();
  flushRepeat();
  return out.join(NL).trim();
}

/**
 * The part of a failed check worth sending to an agent: the lines that name the error, with a
 * little context around each, and the summary at the end. Under `max` characters.
 */
export function failureExcerpt(output: string, max = 2500): string {
  const clean = cleanOutput(output);
  if (clean.length <= max) return clean;
  const lines = clean.split(NL);
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (!SIGNAL.test(line)) return;
    for (let j = Math.max(0, i - 1); j <= Math.min(lines.length - 1, i + 2); j++) keep.add(j);
  });
  // The last lines usually hold the summary ("2 failed, 40 passed").
  for (let j = Math.max(0, lines.length - 6); j < lines.length; j++) keep.add(j);
  const picked: string[] = [];
  let prev = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i > prev + 1 && picked.length) picked.push("…");
    picked.push(lines[i]!);
    prev = i;
  }
  let text = picked.join(NL);
  if (text.length > max) {
    // Keep the head (first errors) and the tail (summary).
    const head = text.slice(0, Math.floor(max * 0.6));
    const tail = text.slice(-Math.floor(max * 0.35));
    text = `${head.slice(0, head.lastIndexOf(NL) > 0 ? head.lastIndexOf(NL) : head.length)}${NL}…${NL}${tail.slice(tail.indexOf(NL) + 1)}`;
  }
  return text;
}

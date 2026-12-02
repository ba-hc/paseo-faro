/**
 * Faro 1.15 B, "Where the time went". A turn that took twelve minutes says nothing about why:
 * six runs of a two-minute test suite, the same big file read five times, three minutes waiting
 * for a permission answer. Faro sees every item of the turn with its time, so it can split the
 * turn's wall time into what the agent was doing and name the few things that cost the most.
 *
 * Pure arithmetic over a turn's timeline entries (and the permission waits the daemon saw), shared
 * by the daemon, the cards and the tests. No model is called and nothing leaves the machine. A
 * command that is shown has gone through `redactSecrets` first, and is cut.
 *
 * Each moment of the turn belongs to exactly one kind of work, so the parts add up to the turn:
 * parallel calls count once (the wall time, not the sum), and when kinds overlap the one that says
 * more wins (waiting for you, then checks, other commands, web, editing, reading, subagents).
 * Whatever is left, the gaps between items and the assistant's own text, is thinking and writing.
 */
import { ETA_MAX_MS, ETA_SHOW_MIN_MS } from "./eta";
import { checkPart, shortCommand } from "./evidence";
import { redactSecrets } from "./redact";
import { splitCommands } from "./taint";

/** Agent metadata, plain JSON: the summary of the last turn that had one. */
export const PROFILE_META = "faro.profile";

export const CATEGORIES = ["check", "command", "read", "edit", "web", "agents", "waiting", "thinking"] as const;
export type Category = (typeof CATEGORIES)[number];

/** In English; the screens translate them. */
export const CATEGORY_LABEL: Readonly<Record<Category, string>> = {
  check: "Running checks",
  command: "Other commands",
  read: "Reading",
  edit: "Editing",
  web: "Web",
  agents: "Subagents",
  waiting: "Waiting for you",
  thinking: "Thinking and writing",
};

export type Millis = Record<Category, number>;
export const emptyMillis = (): Millis => ({ check: 0, command: 0, read: 0, edit: 0, web: 0, agents: 0, waiting: 0, thinking: 0 });

/** Below this a turn is over before anyone asks where it went (the same bar as "Usually about"). */
export const PROFILE_MIN_MS = ETA_SHOW_MIN_MS;
/** A turn open longer than this was left open, not worked on. */
export const PROFILE_MAX_MS = ETA_MAX_MS;
/** Items (calls count once, whatever rows they took) a turn needs before there is anything to split. */
export const PROFILE_MIN_ITEMS = 4;
export const MAX_SINKS = 3;

/** Where a sink starts to be worth a line. Counts and shares of the turn, so a long turn needs more. */
export const SINK = {
  testsMin: 3,
  testsMs: 60_000,
  testsShare: 0.25,
  sameMin: 4,
  sameMs: 30_000,
  sameShare: 0.1,
  readsMin: 4,
  waitMs: 90_000,
  waitShare: 0.1,
  longMs: 180_000,
  longShare: 0.3,
} as const;

// ── What comes in ──────────────────────────────────────────────────────────────────────────────

/** A timeline entry as `turnEntries` returns it; only the item and its time are read. */
export type ProfileEntry = { item?: unknown; timestamp?: string | number | null };
/** A stretch of time (milliseconds since the epoch) the agent waited for your answer. */
export type Wait = { from: number; to: number };

export type ProfileOptions = {
  /** Permission requests the daemon saw open and close: no timeline item says it, so the hooks do. */
  waits?: readonly Wait[];
  /** The project's own check commands (`check` and `fullCheck`): a run of one is a check even when it isn't a known runner. */
  checks?: readonly string[];
  turnId?: string | null;
};

type Item = { type?: unknown; status?: unknown; name?: unknown; callId?: unknown; detail?: unknown; input?: unknown };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const timeOf = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN);

type Row = { t: number; i: number; item: Item };

/** The agent's own rows, oldest first. Faro's cards ("plugin" items) are not the agent's work and arrive after the turn. */
function rowsOf(entries: readonly ProfileEntry[]): Row[] {
  const out: Row[] = [];
  entries.forEach((entry, i) => {
    const t = timeOf(entry?.timestamp);
    const item = entry?.item;
    if (!Number.isFinite(t) || !item || typeof item !== "object") return;
    const type = (item as Item).type;
    if (typeof type !== "string" || type === "plugin") return;
    out.push({ t, i, item: item as Item });
  });
  return out.sort((a, b) => a.t - b.t || a.i - b.i);
}

// ── Reading a shell line ───────────────────────────────────────────────────────────────────────

/** The program a word names: no folder, no `.exe`, lower case. */
const program = (word: string): string => (word.split(/[\\/]/).pop() ?? word).replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();

/** Programs that only show something: a command made of them is reading. */
const READERS = new Set([
  "cat", "bat", "batcat", "head", "tail", "less", "more", "ls", "dir", "ll", "tree", "pwd", "wc", "stat", "file", "du", "df", "which", "where", "type",
  "rg", "grep", "egrep", "fgrep", "ag", "ack", "fd", "fdfind", "awk", "gawk", "cut", "sort", "uniq", "tr", "jq", "yq", "diff", "cmp", "readlink",
  "realpath", "basename", "dirname", "date", "whoami", "hostname", "printenv", "get-content", "gc", "get-childitem", "gci", "get-item", "get-location",
  "select-string", "sls", "test-path", "resolve-path", "measure-object",
]);
/** Words that take no time: moving about, setting a variable, printing a line. */
const NEUTRAL = new Set(["cd", "pushd", "popd", "set", "export", "unset", "true", "false", ":", "echo", "printf", "write-host", "write-output", "source", ".", "clear", "cls", "alias", "exit"]);
/** git subcommands that only look. */
const GIT_READS = new Set(["status", "log", "diff", "show", "blame", "rev-parse", "ls-files", "ls-tree", "grep", "describe", "shortlog", "cat-file", "rev-list", "name-rev", "reflog", "diff-tree", "merge-base", "show-ref", "check-ignore"]);
/** Programs that can have a runner's name in their arguments without running it. */
const NOT_RUNNERS = new Set(["git", "gh", "grep", "egrep", "fgrep", "rg", "ag", "ack", "echo", "printf", "cat", "bat", "head", "tail", "less", "more", "sed", "awk", "man", "ls", "dir", "find", "type"]);
const WRAPPERS = new Set(["sudo", "doas", "nohup", "time", "command", "builtin", "exec", "nice", "ionice", "stdbuf", "setsid", "timeout", "env", "caffeinate", "then", "do", "else", "if", "while", "until", "!"]);

/** The command's words with its wrappers (`sudo`, `time`, `timeout 5`, `VAR=x`) taken off. */
function leadWords(segment: string): string[] {
  const tokens = segment.replace(/^[\s({!]+/, "").split(/\s+/).filter(Boolean);
  let i = 0;
  for (let guard = 0; guard < 8 && i < tokens.length; guard++) {
    const w = tokens[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    if (!WRAPPERS.has(program(w))) break;
    const wrapper = program(w);
    i++;
    while (i < tokens.length && (tokens[i]!.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!) || (wrapper === "timeout" && /^\d/.test(tokens[i]!)))) i++;
  }
  return tokens.slice(i);
}

/** The script a shell is handed (`bash -c "…"`, `cmd /c …`, `powershell -Command …`), or null. */
function scriptOf(segment: string): string | null {
  const bash = /^(?:\S*[\\/])?(?:bash|sh|zsh|dash|fish)(?:\.exe)?\s+(?:-\w+\s+)*-\w*c\s+(["'])([\s\S]*)\1\s*$/i.exec(segment);
  if (bash) return bash[2]!;
  const ps = /^(?:\S*[\\/])?(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-(?:command|c)\s+(["']?)([\s\S]*?)\1\s*$/i.exec(segment);
  if (ps) return ps[2]!;
  const cmd = /^(?:\S*[\\/])?cmd(?:\.exe)?\s+\/[ck]\s+([\s\S]*)$/i.exec(segment);
  return cmd ? cmd[1]!.replace(/^"([\s\S]*)"$/, "$1") : null;
}

/** Test runners among the checks: "Ran the tests" and not just "Ran the checks". */
const TEST_RUNNER =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|ci)\b|\b(?:vitest|jest|mocha|pytest|playwright|cypress|phpunit|rspec)\b|\b(?:cargo|go|dotnet|flutter|dart|deno|composer)\s+test\b|\bmake\s+test\b|\b(?:mvn|gradlew?)\b[^|;&]*\btest\b|\bnode\b[^|;&]*?\s--test\b/i;

const normal = (s: string): string => s.replace(/\s+\d?>\S*/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** The pieces of the project's own check commands, to tell a run of one from any other command. */
function checkKeys(checks: readonly string[] | undefined): string[] {
  return (checks ?? []).flatMap((c) => splitCommands(c)).map(normal).filter(Boolean);
}

type Shell = { cat: "check" | "command" | "read"; test: boolean };

/**
 * What a shell line is doing: a check (a known runner, or the project's own command), reading
 * (`cat`, `rg`, `git status`, and the pipes and `cd x &&` around them), or any other command. It
 * reads through `&&`, pipes and `bash -c "…"`; a line with a check anywhere in it is a check.
 */
function shellOf(command: string, own: readonly string[], depth = 0): Shell {
  let check = false;
  let test = false;
  let other = false;
  let read = false;
  for (const raw of splitCommands(command)) {
    const segment = raw.trim();
    if (!segment) continue;
    const inner = depth < 3 ? scriptOf(segment) : null;
    if (inner !== null) {
      const s = shellOf(inner, own, depth + 1);
      if (s.cat === "check") {
        check = true;
        test ||= s.test;
      } else if (s.cat === "read") read = true;
      else other = true;
      continue;
    }
    const words = leadWords(segment);
    const p = program(words[0] ?? "");
    if (!p || NEUTRAL.has(p)) continue;
    const key = normal(segment);
    const isOwn = own.some((k) => key === k || key.startsWith(`${k} `));
    if (isOwn || (!NOT_RUNNERS.has(p) && checkPart(segment) !== "")) {
      check = true;
      test ||= TEST_RUNNER.test(segment);
      continue;
    }
    let reading = READERS.has(p);
    if (p === "find") reading = !/\s-(?:exec|execdir|ok|delete)\b/.test(segment);
    else if (p === "sed") reading = !/\s(?:-[A-Za-z]*i\b|--in-place)/.test(segment);
    else if (p === "git") {
      let sub = "";
      for (let i = 1; i < words.length; i++) {
        const w = words[i]!;
        if (w === "-C" || w === "-c") i++;
        else if (!w.startsWith("-")) {
          sub = w;
          break;
        }
      }
      reading = GIT_READS.has(sub);
    }
    if (reading) read = true;
    else other = true;
  }
  if (check) return { cat: "check", test };
  if (other) return { cat: "command", test: false };
  return { cat: read ? "read" : "command", test: false };
}

// ── What a call is doing ───────────────────────────────────────────────────────────────────────

type Kind = { cat: Exclude<Category, "waiting" | "thinking"> | null; command?: string; test?: boolean; path?: string; slice?: string };

const AGENT_TOOL = /^(?:task|agent|subagent|dispatch_agent|spawn_agent)$|faro_(?:delegate|result|council|swarm)|(?:create|wait_for|spawn)_agent|agent_prompt/i;
const WEB_TOOL = /browser|playwright|puppeteer|chrome|web[_-]?(?:fetch|search)|fetch|navigate|screenshot/i;
const EDIT_TOOL = /^(?:edit|write|multiedit|notebookedit|apply_patch|str_replace\w*|create_file|replace_in_file|insert)$/i;
const READ_TOOL = /^(?:read|grep|glob|ls|view|notebookread|search|find|list_dir|lsp|faro_recall|faro_context|faro_why|faro_board)$/i;

/** A path with forward slashes: one file is one key whichever way a provider spelled it. */
const slashed = (path: string): string => path.replace(/\\/g, "/");

/** Which kind of work one tool call is, from what the provider says it did and, failing that, its name. */
function kindOf(item: Item, own: readonly string[]): Kind {
  const d = obj(item.detail);
  switch (str(d.type)) {
    case "shell": {
      const command = str(d.command);
      const s = shellOf(command, own);
      return { cat: s.cat, command, test: s.test };
    }
    case "read":
      return { cat: "read", path: slashed(str(d.filePath)), slice: `${num(d.offset)}:${num(d.limit)}` };
    case "edit":
    case "write":
      return { cat: "edit", path: slashed(str(d.filePath)) };
    case "search":
      return { cat: str(d.toolName) === "web_search" || (Array.isArray(d.webResults) && d.webResults.length > 0) ? "web" : "read" };
    case "fetch":
      return { cat: "web" };
    case "sub_agent":
      return { cat: "agents" };
    case "worktree_setup":
      return { cat: "command" };
    case "plan":
    case "plain_text":
      return { cat: null };
    default: {
      const name = str(item.name);
      const base = name.replace(/^mcp__.+?__/, "").replace(/^mcp[:.][^/:.]+[/:.]/, "");
      const input = obj(item.input);
      if (str(input.command) && /bash|shell|exec|command|terminal/i.test(name)) {
        const s = shellOf(str(input.command), own);
        return { cat: s.cat, command: str(input.command), test: s.test };
      }
      if (AGENT_TOOL.test(base)) return { cat: "agents" };
      if (WEB_TOOL.test(name)) return { cat: "web" };
      if (EDIT_TOOL.test(base)) return { cat: "edit", path: slashed(str(input.file_path) || str(input.path)) };
      if (READ_TOOL.test(base)) return { cat: "read" };
      return { cat: "command" };
    }
  }
}

type Call = Kind & { from: number; to: number; seen: boolean };

/**
 * One call per `callId`: it starts at its first row (running) and ends at its last (completed or
 * failed). A call with no end row lasted until the next thing the agent did; a call with only an
 * end row has no start Faro could see, unless its detail reports how long it took.
 */
function callsOf(rows: readonly Row[], own: readonly string[]): Call[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.item.type !== "tool_call") continue;
    const id = str(r.item.callId) || `row${r.i}`;
    const g = groups.get(id);
    if (g) g.push(r);
    else groups.set(id, [r]);
  }
  const calls: Call[] = [];
  for (const g of groups.values()) {
    const first = g[0]!;
    const last = g[g.length - 1]!;
    const carrier = [...g].reverse().find((r) => r.item.detail) ?? last;
    let from = first.t;
    let to = last.t;
    if (str(last.item.status) === "running") {
      to = rows.find((r) => r.t > last.t)?.t ?? last.t;
    } else if (g.length === 1) {
      const d = obj(carrier.item.detail);
      const dur = num(d.durationMs) || num(d.durationSeconds) * 1000;
      if (dur > 0) from = Math.max(0, to - dur);
    }
    calls.push({ ...kindOf(carrier.item, own), from, to, seen: to > from });
  }
  return calls;
}

// ── The profile ────────────────────────────────────────────────────────────────────────────────

export type SinkKind = "tests" | "checks" | "same" | "reads" | "waiting" | "long";
/** One thing that cost time: how many times, how much, and what (a masked command or a file's tail). */
export type Sink = { kind: SinkKind; n: number; ms: number; what: string | null };

export type Profile = {
  v: 1;
  /** When the turn's last item was written. */
  at: string;
  turnId: string | null;
  totalMs: number;
  /** The turn's wall time by kind of work; the eight add up to `totalMs`. */
  ms: Millis;
  /** Tool calls in the turn, and how many of them were checks. */
  calls: number;
  checks: number;
  /** The check the agent ran most, masked and short: the aggregate names it in its advice. */
  checkWhat: string | null;
  sinks: Sink[];
};

/** The order a moment's work is named when kinds overlap: the first one that is going on wins. */
const PRIORITY = ["waiting", "check", "command", "web", "edit", "read", "agents"] as const;

/** A path as its last two parts: `src/big.ts`, wherever the checkout is. */
const tail = (path: string): string => path.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/");

/** One line, secrets masked first and then cut: the text a sink shows for a command. */
const commandText = (command: string, max = 60): string => shortCommand(redactSecrets(command), max);

const merged = (spans: readonly Wait[]): Wait[] => {
  const out: Wait[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
};

/**
 * Where a turn's time went, or null when there is nothing worth saying: a turn under 30 s, one
 * left open for hours, one with fewer than four items, or one whose tool calls arrive without a
 * start Faro can see (so every minute would read as thinking).
 */
export function profileOf(entries: readonly ProfileEntry[], opts: ProfileOptions = {}): Profile | null {
  const rows = rowsOf(entries);
  if (rows.length < 2) return null;
  const start = rows[0]!.t;
  const end = rows[rows.length - 1]!.t;
  const total = end - start;
  if (total < PROFILE_MIN_MS || total > PROFILE_MAX_MS) return null;

  const own = checkKeys(opts.checks);
  const calls = callsOf(rows, own);
  const loose = rows.filter((r) => r.item.type !== "tool_call" && r.item.type !== "user_message").length;
  if (loose + calls.length < PROFILE_MIN_ITEMS) return null;
  // Calls that say nothing about when they started would make every minute read as thinking: no profile is better than that one.
  const timed = calls.filter((c) => c.cat);
  if (timed.length > 0 && !timed.some((c) => c.seen)) return null;

  // Everything is clipped to the turn: a wait that opened before the first row or ran past the last counts from or to there.
  const clip = (from: number, to: number): Wait | null => {
    const a = Math.max(from, start);
    const b = Math.min(to, end);
    return b > a ? { from: a, to: b } : null;
  };
  const waits = merged((opts.waits ?? []).map((w) => clip(w.from, w.to)).filter((w): w is Wait => !!w));
  const spans: Array<Wait & { cat: (typeof PRIORITY)[number] }> = waits.map((w) => ({ ...w, cat: "waiting" as const }));
  for (const c of calls) {
    const w = c.cat ? clip(c.from, c.to) : null;
    if (w && c.cat) spans.push({ ...w, cat: c.cat });
  }

  // Sweep the turn: between two cuts the same calls are going on, and the moment goes to the one that wins.
  const ms = emptyMillis();
  const cuts = [...new Set([start, end, ...spans.flatMap((s) => [s.from, s.to])])].sort((a, b) => a - b);
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!;
    const b = cuts[k + 1]!;
    let best: number = PRIORITY.length;
    for (const s of spans) if (s.from <= a && s.to >= b) best = Math.min(best, PRIORITY.indexOf(s.cat));
    ms[best < PRIORITY.length ? PRIORITY[best]! : "thinking"] += b - a;
  }

  // What a call cost on its own: its time without the stretches you were being waited on.
  const net = (c: Call): number => {
    const w = clip(c.from, c.to);
    if (!w) return 0;
    let n = w.to - w.from;
    for (const x of waits) n -= Math.max(0, Math.min(w.to, x.to) - Math.max(w.from, x.from));
    return Math.max(0, n);
  };

  const sinks = sinksOf(calls, ms, total, net);
  const counts = new Map<string, number>();
  for (const c of calls) {
    if (c.cat !== "check" || !c.command) continue;
    const label = commandText(c.command);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const checkWhat = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return {
    v: 1,
    at: new Date(end).toISOString(),
    turnId: opts.turnId ?? null,
    totalMs: total,
    ms,
    calls: calls.length,
    checks: calls.filter((c) => c.cat === "check").length,
    checkWhat,
    sinks,
  };
}

/** The few things that cost the most, each only above its threshold, biggest first. */
function sinksOf(calls: readonly Call[], ms: Millis, total: number, net: (c: Call) => number): Sink[] {
  const found: Sink[] = [];
  let usedKey: string | null = null;

  // 1. Checks run again and again.
  const checks = calls.filter((c) => c.cat === "check" && c.seen);
  if (checks.length >= SINK.testsMin && ms.check >= SINK.testsMs && ms.check >= total * SINK.testsShare) {
    const tests = checks.filter((c) => c.test).length;
    found.push({ kind: tests * 2 >= checks.length ? "tests" : "checks", n: checks.length, ms: ms.check, what: null });
  }

  // 2. The same command, not a check, again and again.
  const same = new Map<string, { n: number; ms: number; label: string }>();
  for (const c of calls) {
    if (c.cat !== "command" || !c.command || !c.seen) continue;
    const label = commandText(c.command, 80);
    const key = label.replace(/\s+/g, " ");
    const g = same.get(key) ?? { n: 0, ms: 0, label };
    g.n++;
    g.ms += net(c);
    same.set(key, g);
  }
  const worst = [...same.entries()].filter(([, g]) => g.n >= SINK.sameMin && g.ms >= SINK.sameMs && g.ms >= total * SINK.sameShare).sort((a, b) => b[1].ms - a[1].ms)[0];
  if (worst) {
    usedKey = worst[0];
    found.push({ kind: "same", n: worst[1].n, ms: Math.min(worst[1].ms, total), what: worst[1].label.slice(0, 60) });
  }

  // 3. The same file read again with nothing changed in between.
  const seenReads = new Map<string, { n: number; ms: number; path: string }>();
  for (const c of [...calls].sort((a, b) => a.from - b.from)) {
    if (!c.path) continue;
    // A file that was edited is new to the agent: reading it again is not waste.
    if (c.cat === "edit") {
      for (const k of [...seenReads.keys()]) if (k.startsWith(`${c.path}\u0000`)) seenReads.delete(k);
    } else if (c.cat === "read") {
      const key = `${c.path}\u0000${c.slice ?? ""}`;
      const g = seenReads.get(key) ?? { n: 0, ms: 0, path: c.path };
      g.n++;
      g.ms += net(c);
      seenReads.set(key, g);
    }
  }
  const reread = [...seenReads.values()].filter((g) => g.n >= SINK.readsMin).sort((a, b) => b.n - a.n || b.ms - a.ms)[0];
  if (reread) found.push({ kind: "reads", n: reread.n, ms: Math.min(reread.ms, total), what: redactSecrets(tail(reread.path)).slice(0, 60) });

  // 4. Waiting for an answer.
  if (ms.waiting >= SINK.waitMs && ms.waiting >= total * SINK.waitShare) found.push({ kind: "waiting", n: 1, ms: ms.waiting, what: null });

  // 5. One command that took very long, unless a sink above already counts it.
  const sunk = found.some((s) => s.kind === "tests" || s.kind === "checks");
  const longest = calls
    .filter((c) => c.command && c.seen && (c.cat === "command" || c.cat === "check"))
    .filter((c) => !(c.cat === "check" && sunk) && commandText(c.command!, 80).replace(/\s+/g, " ") !== usedKey)
    .map((c) => ({ c, ms: net(c) }))
    .sort((a, b) => b.ms - a.ms)[0];
  if (longest && longest.ms >= Math.max(SINK.longMs, total * SINK.longShare)) found.push({ kind: "long", n: 1, ms: longest.ms, what: commandText(longest.c.command!) });

  return found.sort((a, b) => b.ms - a.ms || b.n - a.n).slice(0, MAX_SINKS);
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

/** "45 s", "2 min", "2 min 30 s", "12 min", "1 h 05 min": calm and short, the same in every language. */
export function durText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 600) {
    let m = Math.floor(s / 60);
    let r = Math.round((s % 60) / 10) * 10;
    if (r === 60) {
      m++;
      r = 0;
    }
    return r ? `${m} min ${r} s` : `${m} min`;
  }
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${String(r).padStart(2, "0")} min` : `${h} h`;
}

/** "4 min" of "12": the unit is said once when both are minutes. */
export function ofText(ms: number, total: number): { spent: string; total: string } {
  const a = durText(ms);
  const b = durText(total);
  return a.endsWith(" min") && b.endsWith(" min") ? { spent: a, total: b.slice(0, -4) } : { spent: a, total: b };
}

/** A share of the turn as a whole percent; under one percent is "<1". */
export function percentText(ms: number, total: number): string {
  if (total <= 0 || ms <= 0) return "0%";
  const p = (ms / total) * 100;
  return p < 1 ? "<1%" : `${Math.round(p)}%`;
}

export type Say = (en: string, vars?: Readonly<Record<string, string | number>>) => string;
const plain: Say = (en, vars) => (vars ? en.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : en);

/** Every sentence a sink can be, in English: the screens translate these exact strings. */
export const SINK_WORDS = {
  tests: "Ran the tests {n} times ({spent} of {total})",
  checks: "Ran the checks {n} times ({spent} of {total})",
  same: "The same command {n} times: {what}",
  reads: "Read {what} {n} times",
  waiting: "Waited {spent} for your answer",
  long: "One command took {spent}: {what}",
} as const satisfies Readonly<Record<SinkKind, string>>;

/** One sink as a calm sentence with its numbers. `say` is the screen's translator; English when omitted. */
export function sinkText(sink: Sink, totalMs: number, say: Say = plain): string {
  const { spent, total } = ofText(sink.ms, totalMs);
  switch (sink.kind) {
    case "tests":
      return say(SINK_WORDS.tests, { n: sink.n, spent, total });
    case "checks":
      return say(SINK_WORDS.checks, { n: sink.n, spent, total });
    case "same":
      return say(SINK_WORDS.same, { n: sink.n, what: sink.what ?? "" });
    case "reads":
      return say(SINK_WORDS.reads, { n: sink.n, what: sink.what ?? "" });
    case "waiting":
      return say(SINK_WORDS.waiting, { spent });
    default:
      return say(SINK_WORDS.long, { spent: durText(sink.ms), what: sink.what ?? "" });
  }
}

// ── Reading it back from the agent ─────────────────────────────────────────────────────────────

const SINK_KINDS = new Set<string>(["tests", "checks", "same", "reads", "waiting", "long"]);

const millis = (raw: unknown): Millis => {
  const r = obj(raw);
  const out = emptyMillis();
  for (const k of CATEGORIES) out[k] = Math.max(0, Math.round(num(r[k])));
  return out;
};

/** `faro.profile` from agent metadata, or null when it is missing or not what Faro writes. */
export function readProfile(metadata: Readonly<Record<string, unknown>> | null | undefined): Profile | null {
  const raw = metadata?.[PROFILE_META];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const at = str(r.at);
  const totalMs = num(r.totalMs);
  if (!at || Number.isNaN(Date.parse(at)) || totalMs <= 0) return null;
  const sinks: Sink[] = [];
  if (Array.isArray(r.sinks)) {
    for (const s of r.sinks.slice(0, 12)) {
      if (sinks.length >= MAX_SINKS) break;
      const o = obj(s);
      if (!SINK_KINDS.has(str(o.kind))) continue;
      sinks.push({ kind: str(o.kind) as SinkKind, n: Math.max(0, Math.round(num(o.n))), ms: Math.max(0, Math.round(num(o.ms))), what: typeof o.what === "string" ? o.what.slice(0, 80) : null });
    }
  }
  return {
    v: 1,
    at,
    turnId: typeof r.turnId === "string" ? r.turnId : null,
    totalMs,
    ms: millis(r.ms),
    calls: Math.max(0, Math.round(num(r.calls))),
    checks: Math.max(0, Math.round(num(r.checks))),
    checkWhat: typeof r.checkWhat === "string" ? r.checkWhat.slice(0, 80) : null,
    sinks,
  };
}

// ── The project's record: the last turns, and advice from them ─────────────────────────────────

/** Turns kept per project, and projects kept (the ones used longest ago fall off). */
export const KEEP_TURNS = 200;
export const KEEP_PROJECTS = 60;
/** The advice reads only the newest turns, so it goes away soon after the cause does. */
export const ADVICE_TURNS = 40;

/** One turn as the project's record keeps it: small, and without any command text beyond the check's name. */
export type TurnRecord = { at: string; ms: number; c: Millis; runs: number; what: string | null };
export type ProjectRecord = { root: string; name: string; turns: TurnRecord[] };
export type Store = Record<string, ProjectRecord>;

export const recordOf = (p: Profile): TurnRecord => ({ at: p.at, ms: p.totalMs, c: { ...p.ms }, runs: p.checks, what: p.checkWhat });

const readTurn = (raw: unknown): TurnRecord | null => {
  const r = obj(raw);
  const at = str(r.at);
  const ms = num(r.ms);
  if (!at || Number.isNaN(Date.parse(at)) || ms <= 0 || ms > PROFILE_MAX_MS) return null;
  const c = Array.isArray(r.c) ? Object.fromEntries(CATEGORIES.map((k, i) => [k, num((r.c as unknown[])[i])])) : obj(r.c);
  return { at, ms, c: millis(c), runs: Math.max(0, Math.round(num(r.runs))), what: typeof r.what === "string" ? r.what.slice(0, 80) : null };
};

/** The stored record, tolerating anything (a first run has none, a hand-edited file may have junk). */
export function readStore(raw: unknown): Store {
  const out: Store = {};
  for (const [key, value] of Object.entries(obj(raw))) {
    const v = obj(value);
    const turns = Array.isArray(v.turns) ? v.turns.map(readTurn).filter((t): t is TurnRecord => !!t).slice(-KEEP_TURNS) : [];
    if (turns.length && key) out[key.slice(0, 500)] = { root: str(v.root).slice(0, 500) || key, name: str(v.name).slice(0, 120) || key, turns };
  }
  return capProjects(out);
}

function capProjects(store: Store): Store {
  const keys = Object.keys(store);
  if (keys.length <= KEEP_PROJECTS) return store;
  const byUse = keys.sort((a, b) => (store[b]!.turns.at(-1)?.at ?? "").localeCompare(store[a]!.turns.at(-1)?.at ?? ""));
  return Object.fromEntries(byUse.slice(0, KEEP_PROJECTS).map((k) => [k, store[k]!]));
}

/** The record with one more turn for a project; the oldest turns, and then the projects used longest ago, fall off. */
export function addTurn(store: Store, project: { key: string; root: string; name: string }, turn: TurnRecord): Store {
  const next: Store = {};
  for (const [k, v] of Object.entries(store)) if (k !== project.key) next[k] = v;
  const turns = [...(store[project.key]?.turns ?? []), turn].slice(-KEEP_TURNS);
  next[project.key] = { root: project.root, name: project.name, turns };
  return capProjects(next);
}

/** The record as it is written to disk: each turn's eight times as one list, in `CATEGORIES` order. */
export const storable = (store: Store): unknown =>
  Object.fromEntries(Object.entries(store).map(([k, v]) => [k, { root: v.root, name: v.name, turns: v.turns.map((t) => ({ at: t.at, ms: t.ms, c: CATEGORIES.map((c) => t.c[c]), runs: t.runs, what: t.what })) }]));

export type Advice = {
  kind: "check";
  /** Whole percent of the agents' working time (without waiting for you) spent in checks. */
  share: number;
  /** A run of the check, on average, and runs in a turn that ran it. */
  runMs: number;
  runs: number;
  /** What a quicker check would save in a turn that ran it, in whole minutes. */
  savedMs: number;
  what: string | null;
};

export type Summary = { project: string; name: string; root: string; turns: number; totalMs: number; ms: Millis; last: string; advice: Advice | null };

/** What a quicker per-turn check costs against the full one, as a share of it: "a third of the time". */
export const QUICK_CHECK = 1 / 3;
const ADVICE = { turns: 6, withChecks: 4, runMs: 60_000, runs: 3, share: 0.25, savedMs: 180_000 } as const;

/**
 * The one suggestion a project's numbers support, or null. The check kind: agents run a slow check
 * again and again each turn and it is a large share of their working time, and the project has not
 * split a quick `check` from a `fullCheck` yet (`hasFullCheck`). Only the newest turns count.
 */
export function adviceOf(turns: readonly TurnRecord[], hasFullCheck: boolean): Advice | null {
  if (hasFullCheck) return null;
  const recent = turns.slice(-ADVICE_TURNS);
  if (recent.length < ADVICE.turns) return null;
  const withChecks = recent.filter((t) => t.runs > 0 && t.c.check > 0);
  if (withChecks.length < ADVICE.withChecks) return null;
  const runs = withChecks.reduce((n, t) => n + t.runs, 0);
  const checkMs = withChecks.reduce((n, t) => n + t.c.check, 0);
  const runMs = checkMs / runs;
  const perTurn = runs / withChecks.length;
  const working = recent.reduce((n, t) => n + Math.max(0, t.ms - t.c.waiting), 0);
  const share = working > 0 ? recent.reduce((n, t) => n + t.c.check, 0) / working : 0;
  // A quicker check would cost a third of the time: the rest of what the checks take in a turn is what it saves.
  const saved = (checkMs / withChecks.length) * (1 - QUICK_CHECK);
  if (runMs < ADVICE.runMs || perTurn < ADVICE.runs || share < ADVICE.share || saved < ADVICE.savedMs) return null;
  const names = new Map<string, number>();
  for (const t of withChecks) if (t.what) names.set(t.what, (names.get(t.what) ?? 0) + 1);
  const what = [...names].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { kind: "check", share: Math.round(share * 100), runMs: Math.round(runMs), runs: Math.round(perTurn), savedMs: Math.floor(saved / 60_000) * 60_000, what };
}

/** A project's newest turns summed, with its advice. */
export function summarize(project: string, record: ProjectRecord, hasFullCheck: boolean): Summary {
  const ms = emptyMillis();
  let totalMs = 0;
  for (const t of record.turns) {
    totalMs += t.ms;
    for (const k of CATEGORIES) ms[k] += t.c[k];
  }
  return { project, name: record.name, root: record.root, turns: record.turns.length, totalMs, ms, last: record.turns.at(-1)?.at ?? "", advice: adviceOf(record.turns, hasFullCheck) };
}

/** The advice as one calm sentence, in English; the screens translate these exact strings. */
export const ADVICE_WORDS = {
  check:
    "Agents here spend {share}% of their time running a check that takes {run}, {runs} times a turn. A quicker `check` for agents in .faro/config.json, with this one as `fullCheck`, would save about {saved} a turn.",
  checkNamed:
    "Agents here spend {share}% of their time running {what}, which takes {run}, {runs} times a turn. A quicker `check` for agents in .faro/config.json, with this one as `fullCheck`, would save about {saved} a turn.",
} as const;

export function adviceText(a: Advice, say: Say = plain): string {
  const vars = { share: a.share, run: durText(a.runMs), runs: a.runs, saved: durText(a.savedMs), what: a.what ?? "" };
  return say(a.what ? ADVICE_WORDS.checkNamed : ADVICE_WORDS.check, vars);
}

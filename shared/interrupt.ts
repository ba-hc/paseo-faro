/**
 * Interrupt less, and better: how loud each thing that waits on you is, what a command really
 * does before you allow it, and when a snoozed item comes back. Pure, so both runtimes and the
 * tests share it.
 */
import { redactSecrets } from "./redact";

// ── Levels ────────────────────────────────────────────────────────────────────────────────────

/** passive never pings · active pings at your next pause · urgent breaks through Quiet · critical always. */
export type Level = "passive" | "active" | "urgent" | "critical";
export const LEVELS: readonly Level[] = ["passive", "active", "urgent", "critical"];
export const levelRank = (level: Level): number => LEVELS.indexOf(level);

/** What waits on you, by the decision it asks for. `destructive` is a permission that can't be undone. */
export type AlertType = "destructive" | "permission" | "plan" | "question" | "failure" | "limit" | "finished";
export const ALERT_TYPES: readonly AlertType[] = ["permission", "plan", "question", "failure", "limit", "finished", "destructive"];

export const ALERT_TYPE_LABEL: Record<AlertType, string> = {
  destructive: "Destructive commands",
  permission: "Permissions",
  plan: "Plans",
  question: "Questions",
  failure: "Failures",
  limit: "Limits",
  finished: "Finished threads",
};

export const LEVEL_LABEL: Record<Level, string> = { passive: "Passive", active: "Active", urgent: "Urgent", critical: "Critical" };
export const LEVEL_HINT: Record<Level, string> = {
  passive: "Silent. It shows up, but never pings.",
  active: "A notice and a sound at your next pause.",
  urgent: "Breaks through Quiet.",
  critical: "Always breaks through.",
};

/** The level each type starts at, and the reason shown under its card. */
export const BASE_LEVEL: Record<AlertType, { level: Level; reason: string }> = {
  destructive: { level: "critical", reason: "Deletes data that can't be undone" },
  permission: { level: "urgent", reason: "Blocked mid-turn until you answer" },
  failure: { level: "urgent", reason: "It stopped with an error" },
  plan: { level: "active", reason: "Nothing runs until you approve" },
  question: { level: "active", reason: "A judgement call. It waits for yours" },
  limit: { level: "active", reason: "Out of quota. It can wait for the reset" },
  finished: { level: "active", reason: "Finished. Review when you have a moment" },
};

/** A correction you made: this type, in this project, at this level from now on. */
export type LevelRule = { type: AlertType; project: string; name?: string; level: Level; at: string };

/** `reason` is an English template; `vars` fill its `{placeholders}` (the client translates it). */
export type LevelPick = { level: Level; reason: string; vars?: Record<string, string>; mine: boolean };

/** Your per-type choice in Settings → Levels, for every project. */
export type LevelDefaults = Partial<Record<AlertType, Level>>;

/**
 * The level for one item. A rule for this project wins, then your per-type setting, then the
 * base level. A destructive command stays critical whatever you set. `name` is the project as
 * you know it, for the reason line.
 */
export function levelFor(type: AlertType, project: string | null | undefined, rules: readonly LevelRule[], defaults: LevelDefaults = {}, name?: string | null): LevelPick {
  const base = BASE_LEVEL[type];
  if (type === "destructive") return { level: base.level, reason: base.reason, mine: false };
  const rule = project ? rules.find((r) => r.type === type && r.project === project) : undefined;
  if (rule && rule.level !== "critical") return { level: rule.level, reason: "Your rule for {project}", vars: { project: name || rule.name || project! }, mine: true };
  const set = defaults[type];
  if (set && set !== "critical" && set !== base.level) return { level: set, reason: "Your setting in Levels", mine: true };
  return { level: base.level, reason: base.reason, mine: false };
}

/** Sets (or, back at the base level, removes) the rule for this type in this project. */
export function setLevelRule(rules: readonly LevelRule[], type: AlertType, project: string, level: Level, at: string, name?: string): LevelRule[] {
  const rest = rules.filter((r) => !(r.type === type && r.project === project));
  if (type === "destructive" || level === "critical" || level === BASE_LEVEL[type].level) return rest;
  return [...rest, { type, project, ...(name ? { name } : {}), level, at }];
}

/** Where you are, as far as Faro can tell. */
export type Presence = {
  /** Quiet is on: only urgent and critical break through. */
  quiet: boolean;
  /** You're typing or reviewing and asked Faro to hold notices for a pause. */
  busy: boolean;
  /** No Faro window has you. */
  away: boolean;
};
export type PhoneMode = "away" | "always" | "never";

/** What a new item does: ping now, wait for your next pause, or only show up in the inbox. */
export type Delivery = { ping: "now" | "pause" | "inbox"; phone: boolean };

export function deliver(level: Level, presence: Presence, phone: PhoneMode): Delivery {
  const rank = levelRank(level);
  if (rank === 0) return { ping: "inbox", phone: false };
  if (presence.quiet && rank < 2) return { ping: "inbox", phone: false };
  const toPhone = phone === "never" ? false : phone === "always" ? true : presence.away;
  if (rank === 3) return { ping: "now", phone: toPhone };
  if (presence.busy && !presence.away) return { ping: "pause", phone: false };
  return { ping: "now", phone: toPhone };
}

// ── What a command really runs ────────────────────────────────────────────────────────────────

export type Risk = "read" | "write" | "destructive";
export type RiskNote = { text: string; tone: "info" | "warn" | "bad" | "ok"; vars?: Record<string, string> };
export type CommandRisk = { risk: Risk; command: string; notes: RiskNote[] };

const DESTRUCTIVE: ReadonlyArray<[RegExp, string]> = [
  [/\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/, "Deletes files and folders"],
  [/\b(?:rmdir|shred|unlink)\b/, "Deletes files"],
  [/\bfind\b[^|;&]*\s-delete\b/, "Deletes the files it finds"],
  [/\bgit\s+reset\s+--hard\b/, "Throws away uncommitted work"],
  [/\bgit\s+clean\s+-[a-zA-Z]*f/, "Deletes untracked files"],
  [/\bgit\s+(?:checkout|restore)\s+(?:--\s+)?\.(?:\s|$)/, "Throws away uncommitted changes"],
  [/\bgit\s+push\b[^|;&]*(?:\s--force(?:-with-lease)?\b|\s-f\b)/, "Rewrites history on the remote"],
  [/\bgit\s+branch\s+-D\b/, "Deletes a branch that may not be merged"],
  [/\bgit\s+stash\s+(?:drop|clear)\b/, "Throws away stashed work"],
  [/\b(?:prisma\s+migrate\s+reset|db:drop|db:reset|migrate:fresh)\b/, "Wipes the database"],
  [/\b(?:mkfs(?:\.\w+)?|fdisk|wipefs)\b/, "Formats a disk"],
  [/\bdd\b[^|;&]*\bof=\/dev\//, "Writes straight to a device"],
  [/\b(?:terraform|tofu)\s+destroy\b/, "Destroys infrastructure"],
  [/\bkubectl\s+delete\b/, "Deletes cluster resources"],
  [/\bdocker\s+(?:system|volume|image)\s+prune\b/, "Deletes Docker data"],
  [/\bgh\s+(?:repo|release)\s+delete\b/, "Deletes on GitHub"],
  [/\bnpm\s+unpublish\b/, "Unpublishes a package"],
  [/(?:^|[\s;&|])>\s*\/dev\/(?:sd|nvme|disk)/, "Writes straight to a device"],
];

/** SQL travels inside quotes (psql -c "DROP TABLE …"), so these are checked on the whole line. */
const DESTRUCTIVE_SQL: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE(?:\s+TABLE)?\s+\w)/i, "Drops data from the database"],
  [/\bDELETE\s+FROM\s+[\w."]+\s*(?:;|$|"|')/i, "Deletes every row in a table"],
];

const READ_ONLY = /^(?:ls|ll|cat|head|tail|less|more|wc|stat|file|du|df|pwd|which|whoami|echo|printf|env|date|uname|tree|rg|grep|ag|fd|find|jq|yq|diff|cmp|sort|uniq|cut|realpath|basename|dirname|git\s+(?:status|log|diff|show|branch|remote|rev-parse|ls-files|blame|describe|tag\s*$)|npm\s+(?:ls|view|outdated)|node\s+--version|python3?\s+--version)\b/;

/**
 * Splits a shell line into its commands, so `cd x && rm -rf y` is judged by its worst part. A new
 * line and a lone `&` (run in the background) start a command too; `2>&1` and `&>` are redirects.
 */
export function commandParts(command: string): string[] {
  // The separators alone: every part is trimmed below, and `\s*` around them made a long run of
  // spaces quadratic (each start rescanned the whole run).
  return command
    .split(/&&|\|\||;|\||\r?\n|\r|(?<![<>&])&(?![&>])/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** A command on more than one line. No Always rule covers one: a rule is a single line. */
export const spansLines = (command: string): boolean => /[\r\n]/.test(command.trim());

/** Targets that take a whole folder: the project itself, its parent, home, the root, or "everything here". */
const WHOLE = new Set([".", "./", "..", "../", "*", "./*", "~", "~/", "/", "/*", "$HOME"]);

/** The first whole-folder target of a recursive rm, if any: "rm -rf dist ." takes the project with it. */
function wholeFolder(part: string): string | null {
  const words = part.split(/\s+/);
  if (words[0] !== "rm" || !words.some((w) => /^-[a-zA-Z]*[rR]/.test(w) || w === "--recursive")) return null;
  return words.slice(1).find((w) => !w.startsWith("-") && WHOLE.has(w.replace(/^["']|["']$/g, ""))) ?? null;
}

function stripEnv(part: string): string {
  return part.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "").replace(/^(?:sudo|doas|env|nohup|time)\s+/, "");
}

/** Absolute paths a command touches outside `cwd` (and outside /tmp, which is scratch). */
export function pathsOutside(command: string, cwd: string | null | undefined): string[] {
  if (!cwd) return [];
  const root = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const out = new Set<string>();
  for (const m of command.matchAll(/(?:^|\s|=)((?:\/|~\/)[^\s;&|"'`]+)/g)) {
    const p = m[1]!.replace(/\\/g, "/");
    if (p.startsWith("/dev/null") || p.startsWith("/tmp/") || p === "/tmp") continue;
    if (p === root || p.startsWith(`${root}/`)) continue;
    out.add(p);
  }
  return [...out].slice(0, 4);
}

/** How risky a command is, and why, in plain words. */
export function classifyCommand(command: string, cwd?: string | null): CommandRisk {
  const clean = command.trim();
  const notes: RiskNote[] = [];
  let risk: Risk = "write";
  const parts = commandParts(clean).map(stripEnv);
  const hits = new Set<string>();
  for (const part of parts) for (const [re, why] of DESTRUCTIVE) if (re.test(part)) hits.add(why);
  for (const [re, why] of DESTRUCTIVE_SQL) if (re.test(clean)) hits.add(why);
  if (hits.size) {
    risk = "destructive";
    for (const why of hits) notes.push({ text: why, tone: "warn" });
    const whole = parts.map(wholeFolder).find(Boolean);
    if (whole) notes.push({ text: "Includes “{target}”: the whole folder", vars: { target: whole }, tone: "bad" });
    notes.push({ text: "Can't be undone", tone: "bad" });
  } else if (parts.length && parts.every((p) => READ_ONLY.test(p) && !/\s-delete\b|\s-exec\b|>/.test(p))) {
    risk = "read";
    notes.push({ text: "Only reads. Changes nothing", tone: "ok" });
  }
  const outside = pathsOutside(clean, cwd);
  if (outside.length && risk !== "read") notes.push({ text: "Outside the project: {paths}", vars: { paths: outside.join(", ") }, tone: "warn" });
  if (/\b(?:curl|wget)\b[^|]*\|\s*(?:ba|z)?sh\b/.test(clean)) notes.push({ text: "Downloads a script and runs it", tone: "warn" });
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add)\b|\bpip3?\s+install\b|\bcargo\s+add\b/.test(clean)) notes.push({ text: "Installs packages", tone: "info" });
  if (/\bgit\s+push\b/.test(clean) && risk !== "destructive") notes.push({ text: "Pushes to the remote", tone: "info" });
  if (redactSecrets(clean) !== clean) notes.push({ text: "Carries a secret. It stays out of any rule", tone: "info" });
  return { risk, command: clean, notes };
}

// ── Always allow: a rule you can read, with no secret in it ───────────────────────────────────

export type AllowRule = { project: string; name?: string; pattern: string; at: string };

/** The command as a rule would store it: secrets out, values of secret-named variables dropped. */
export function rulePattern(command: string, broad = false): string {
  const clean = redactSecrets(command.trim().replace(/\s+/g, " "));
  if (!broad) return clean;
  const parts = clean.split(" ");
  // The program and its first word (`npm run`, `git push`, `cargo test`) plus anything after it.
  const keep = parts.length > 2 && !parts[1]!.startsWith("-") ? 2 : 1;
  return `${parts.slice(0, keep).join(" ")} *`;
}

/** Programs whose next word can still be anything at all: a broad rule for them allows everything. */
const NO_BROAD = /^(?:sudo|doas|su|env|eval|exec|xargs|ssh|scp|rsync|bash|sh|zsh|fish|pwsh|powershell|cmd|python3?|node|deno|bun|ruby|perl|php|curl|wget|docker|kubectl|git)$/;

/**
 * The broader rule to offer ("npm run *"), or null when there is none worth offering: a bare
 * program, a shell or interpreter, a chain of commands, or anything destructive.
 */
export function broadPattern(command: string): string | null {
  if (commandParts(command).length !== 1 || classifyCommand(command).risk === "destructive") return null;
  const p = rulePattern(command, true);
  const words = p.slice(0, -2).split(" ");
  // An operator glued to a word ("npm run>out") would make a rule that `ruleCovers` never matches.
  if (words.length < 2 || NO_BROAD.test(words[0]!) || /[$`(<>;&|]/.test(p)) return null;
  return p === rulePattern(command) ? null : p;
}

/**
 * Does an Always rule cover this command? Never a destructive one, never one on several lines,
 * and a broad rule never covers a chain (`npm run x && curl … | sh`, `npm run x & npm publish`),
 * a redirect or a command substitution.
 */
export function ruleCovers(pattern: string, command: string): boolean {
  if (classifyCommand(command).risk === "destructive" || spansLines(command)) return false;
  const cmd = redactSecrets(command.trim().replace(/\s+/g, " "));
  if (!pattern.endsWith(" *")) return pattern === cmd;
  // `commandParts` drops the empty part after a trailing operator, so "npm run x &" (sent to the
  // background, out of the turn's sight) or "npm run x |" counted as one command: any control
  // operator at all keeps a broad rule out.
  if (commandParts(cmd).length !== 1 || /[`<>;&|]|\$\(/.test(cmd)) return false;
  const head = pattern.slice(0, -2);
  return cmd === head || cmd.startsWith(`${head} `);
}

/** Past commands a pattern would have covered, for "matches 3 requests from the last week". */
export const ruleMatches = (pattern: string, past: readonly string[]): number => past.filter((c) => ruleCovers(pattern, c)).length;

/**
 * A permission about files the thread itself created during this run needs no question: it is
 * cleaning up after itself. Only when every path it touches is one the thread wrote.
 */
export function ownFilesOnly(paths: readonly string[], created: ReadonlySet<string>): boolean {
  if (!paths.length) return false;
  const mine = [...created].map(foldPath).filter((c): c is string => c !== null);
  return paths.every((p) => {
    const n = foldPath(p);
    return n !== null && mine.some((c) => n === c || n.startsWith(`${c}/`));
  });
}

/**
 * A path with `/`, no `.` segments and every `..` folded, or null when it climbs above its start.
 * A permission can name a path nobody resolved: "<made>/../../src/a.ts" starts with a folder the
 * thread made but is not inside it. Pure string work, so the client can share it.
 */
export function foldPath(path: string): string | null {
  const slashed = path.replace(/\\/g, "/");
  const lead = /^(?:[A-Za-z]:)?\//.exec(slashed)?.[0] ?? "";
  const parts: string[] = [];
  for (const part of slashed.slice(lead.length).split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (!parts.length) return null;
    else parts.pop();
  }
  return lead + parts.join("/");
}

// ── Snooze until something happens ────────────────────────────────────────────────────────────

/** When a snoozed item wakes: a time, its next turn, your return, or a pull request. */
export type Wake =
  | { kind: "time"; at: string }
  | { kind: "turn" }
  | { kind: "back" }
  | { kind: "merge"; pr: number }
  | { kind: "checks"; pr: number | null };

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Reads "in 45 min", "2h", "tomorrow 9:00", "after CI", "when #212 merges", "when I'm back", in English or Spanish. */
export function parseWake(text: string, now: Date, pr: number | null = null): Wake | null {
  const s = text.toLowerCase().trim();
  // An invalid clock would make toISOString throw below: no wake rather than a crash.
  if (!s || !(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/#\s?(\d+)/)) && /merg|land|fusion|se fusione|se mezcle/.test(s)) return { kind: "merge", pr: Number(m[1]) };
  if (/\bci\b|checks?|pipeline|tests? pass|pasen|chequeos?/.test(s)) {
    const n = s.match(/#\s?(\d+)/);
    return { kind: "checks", pr: n ? Number(n[1]) : pr };
  }
  if (/\b(?:back|desk|return)\b|vuelva|vuelvo|escritorio/.test(s)) return { kind: "back" };
  if (/\bturn\b|turno/.test(s)) return { kind: "turn" };
  if ((m = s.match(/(\d+(?:[.,]\d+)?)\s*(?:m|min|mins|minutes?|minutos?)\b/))) return inMinutes(now, Number(m[1]!.replace(",", ".")));
  if ((m = s.match(/(\d+(?:[.,]\d+)?)\s*(?:h|hr|hrs|hours?|horas?)\b/))) return inMinutes(now, 60 * Number(m[1]!.replace(",", ".")));
  if ((m = s.match(/(?:tomorrow|mañana)(?:\s+(?:at|a las)?\s*(\d{1,2})(?::(\d{2}))?)?/))) {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(m[1] ? Number(m[1]) : 9, m[2] ? Number(m[2]) : 0, 0, 0);
    return { kind: "time", at: d.toISOString() };
  }
  if ((m = s.match(/(?:^|at |a las )(\d{1,2}):(\d{2})\b/))) {
    const d = new Date(now);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return { kind: "time", at: d.toISOString() };
  }
  return null;
}

function inMinutes(now: Date, minutes: number): Wake | null {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 24 * 14) return null;
  return { kind: "time", at: new Date(now.getTime() + Math.round(minutes * 60_000)).toISOString() };
}

/** An English template and its `{placeholders}`, for the client to translate. */
export type Label = { text: string; vars?: Record<string, string | number> };

/** The wake as a short line: "At 16:20", "Tomorrow, 9:00", "When #212 merges". */
export function wakeLabel(wake: Wake, now: Date = new Date()): Label {
  switch (wake.kind) {
    case "time": {
      const d = new Date(wake.at);
      const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
      if (days <= 0) return { text: "At {time}", vars: { time: hhmm(d) } };
      if (days === 1) return { text: "Tomorrow, {time}", vars: { time: hhmm(d) } };
      return { text: "{date}, {time}", vars: { date: `${d.getDate()}/${d.getMonth() + 1}`, time: hhmm(d) } };
    }
    case "turn":
      return { text: "When its next turn ends" };
    case "back":
      return { text: "When you're back" };
    case "merge":
      return { text: "When #{pr} merges", vars: { pr: wake.pr } };
    case "checks":
      return wake.pr ? { text: "After the checks on #{pr}", vars: { pr: wake.pr } } : { text: "After the checks" };
  }
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The fixed choices under "Snooze": times first, then events. */
export type SnoozePreset = Label & { wake: Wake; event: boolean };

export function snoozePresets(now: Date, pr: number | null): SnoozePreset[] {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const at = (min: number) => new Date(now.getTime() + min * 60_000).toISOString();
  const time = (text: string, iso: string): SnoozePreset => ({ text, wake: { kind: "time", at: iso }, event: false });
  return [
    time("30 minutes", at(30)),
    time("1 hour", at(60)),
    time("3 hours", at(180)),
    time("Tomorrow, 9:00", tomorrow.toISOString()),
    { text: "When its next turn ends", wake: { kind: "turn" }, event: true },
    { text: "When I'm back", wake: { kind: "back" }, event: true },
    ...(pr
      ? [
          { text: "After the checks on #{pr}", vars: { pr }, wake: { kind: "checks", pr } as Wake, event: true },
          { text: "When #{pr} merges", vars: { pr }, wake: { kind: "merge", pr } as Wake, event: true },
        ]
      : []),
  ];
}

// ── The inbox ─────────────────────────────────────────────────────────────────────────────────

export type InboxGroup = "approvals" | "questions" | "failures";
export const INBOX_GROUP_LABEL: Record<InboxGroup, string> = { approvals: "Approvals", questions: "Questions", failures: "Failures" };

export function inboxGroup(type: AlertType): InboxGroup {
  return type === "permission" || type === "plan" || type === "destructive" ? "approvals" : type === "question" ? "questions" : "failures";
}

/** Loudest first, then oldest first: what has waited longest at the same level goes ahead. */
export function inboxOrder<T extends { level: Level; since?: string | null }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => levelRank(b.level) - levelRank(a.level) || (a.since ?? "").localeCompare(b.since ?? ""));
}

/** The verb an undo names: "Allowed once" → "Undo allow". Falls back to "Undo". */
export function undoVerb(label: string): string {
  const l = label.trim().toLowerCase();
  if (/^allow|^permitid|^approved|^aprob/.test(l)) return "Undo allow";
  if (/^den(y|ied)|^deneg/.test(l)) return "Undo deny";
  if (/^snooz|^pospu/.test(l)) return "Undo snooze";
  if (/^archiv/.test(l)) return "Undo archive";
  if (/^retr|^reintent/.test(l)) return "Undo retry";
  if (/^rule|^regla/.test(l)) return "Undo rule";
  if (/^repl|^answer|^respond|^sent/.test(l)) return "Undo reply";
  // "Opening the next one" can be undone by staying where you are.
  if (/^opening|^abriendo/.test(l)) return "Stay here";
  return "Undo";
}

/**
 * The mission contract, as plain data and pure functions shared by the daemon and the client.
 *
 * A contract is what you agree before long work starts: a goal, the milestones and who does each,
 * the criteria that say "done" and how each is checked, the limits it may not cross, and a checker
 * from another vendor. It lives on the lead agent's metadata (`faro.contract`) and, readable and
 * editable, in `.faro/mission.md` beside `plan.md`. Progress (`faro.mission`) is separate: the
 * contract never changes while it runs, except a limit you lift for the mission.
 *
 * Nothing here calls a model, a shell or git; the daemon's `server/contract.ts` does, with these.
 */

export const CONTRACT_META = "faro.contract";
export const MISSION_META = "faro.mission";
export const DRIFT_META = "faro.drift";
export const MISSION_EVIDENCE_META = "faro.mission.evidence";
/** Written by the budget watcher: `{ tokens?, usd? }` spent so far on this mission. */
export const BUDGET_META = "faro.budget";

export const MISSION_FILE = ".faro/mission.md";

// ── The contract ──────────────────────────────────────────────────────────────────────────────

export type DoneBy = "test" | "checker" | "log" | "you";
export const DONE_BY: readonly DoneBy[] = ["test", "checker", "log", "you"];
export const DONE_BY_LABEL: Record<DoneBy, string> = { test: "Test", checker: "Checker", log: "Run log", you: "You" };

export type Milestone = {
  text: string;
  /** The model that does it, as a label ("Sonnet 5.5"). */
  owner: string;
  /** Milestones (0-based) this one waits for. */
  needs: number[];
  /** Files or folders it works in. */
  files: string[];
  minutes: number | null;
};

export type DoneWhen = { text: string; by: DoneBy; /** A command that proves it, for `test`. */ command?: string };

export type LimitKind = "folders" | "network" | "merge" | "messages" | "env" | "custom";
export const LIMIT_KINDS: readonly LimitKind[] = ["folders", "network", "merge", "messages", "env", "custom"];
export const LIMIT_ICON: Record<LimitKind, string> = { folders: "Folder", network: "Globe", merge: "GitMerge", messages: "Mail", env: "KeyRound", custom: "Lock" };

export type Limit = {
  kind: LimitKind;
  /** What the limit says, in the user's words. */
  text: string;
  /** Off means lifted: a tap on the chip toggles it. */
  on: boolean;
  /** `folders`: where it may write, from the project root; a folder ends in "/". */
  paths?: string[];
  /** Commands, hosts or paths you allowed for this mission through a drift card. */
  except?: string[];
  /** `network`: "registries" lets package managers through. */
  allow?: string[];
};

export type Budget = { kind: "tokens" | "usd"; /** Millions of tokens, or dollars. */ amount: number };

export type Contract = {
  v: 1;
  id: string;
  goal: string;
  lead: string;
  /** A Captain splits the work across threads instead of one lead doing all of it. */
  captain: boolean;
  /** The checker's model label ("GPT-6 Astra"), from a vendor other than the lead's. */
  checker: string | null;
  /** The router's lane key for the checker, so the daemon can start it. */
  checkerLane: string | null;
  milestones: Milestone[];
  doneWhen: DoneWhen[];
  limits: Limit[];
  budget: Budget | null;
  /** A checker reads each milestone against the contract. */
  checkEach: boolean;
  /** Off the plan or past a limit, the work pauses and asks. */
  stopOnDrift: boolean;
  /** Commit after each milestone, so the work can be split into PRs later. */
  commitEach: boolean;
  /** When you confirmed it. */
  at: string;
};

const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strs = (v: unknown, max = 300, count = 40): string[] => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, count) : []);

/** Milestones named with a number ("needs 2") must point at an earlier or later real step, never itself. */
function cleanNeeds(v: unknown, self: number, count: number): number[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<number>();
  for (const x of v) if (typeof x === "number" && Number.isInteger(x) && x >= 0 && x < count && x !== self) out.add(x);
  return [...out].sort((a, b) => a - b);
}

/** A contract read back from metadata or a request, or null when it isn't one. Never trusts a field. */
export function readContract(raw: unknown): Contract | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const goal = str(r.goal, 300);
  const msRaw = Array.isArray(r.milestones) ? r.milestones.slice(0, 12) : [];
  const milestones: Milestone[] = msRaw
    .map((m, i): Milestone | null => {
      const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
      const text = str(o.text, 300);
      if (!text) return null;
      const min = typeof o.minutes === "number" && Number.isFinite(o.minutes) && o.minutes > 0 ? Math.min(600, Math.round(o.minutes)) : null;
      return { text, owner: str(o.owner, 60), needs: cleanNeeds(o.needs, i, msRaw.length), files: strs(o.files, 200, 12), minutes: min };
    })
    .filter((m): m is Milestone => !!m);
  if (!goal || !milestones.length) return null;
  const doneWhen: DoneWhen[] = (Array.isArray(r.doneWhen) ? r.doneWhen.slice(0, 12) : [])
    .map((d): DoneWhen | null => {
      const o = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
      const text = str(o.text, 300);
      if (!text) return null;
      const by = DONE_BY.includes(o.by as DoneBy) ? (o.by as DoneBy) : "you";
      const command = str(o.command, 300);
      return { text, by, ...(command && by === "test" ? { command } : {}) };
    })
    .filter((d): d is DoneWhen => !!d);
  const limits: Limit[] = (Array.isArray(r.limits) ? r.limits.slice(0, 12) : [])
    .map((l): Limit | null => {
      const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
      const text = str(o.text, 200);
      if (!text) return null;
      const kind = LIMIT_KINDS.includes(o.kind as LimitKind) ? (o.kind as LimitKind) : "custom";
      const paths = strs(o.paths, 200, 30);
      const except = strs(o.except, 200, 30);
      const allow = strs(o.allow, 60, 10);
      return { kind, text, on: o.on !== false, ...(paths.length ? { paths } : {}), ...(except.length ? { except } : {}), ...(allow.length ? { allow } : {}) };
    })
    .filter((l): l is Limit => !!l);
  const b = r.budget && typeof r.budget === "object" ? (r.budget as Record<string, unknown>) : null;
  const budget: Budget | null =
    b && (b.kind === "tokens" || b.kind === "usd") && typeof b.amount === "number" && b.amount > 0 && Number.isFinite(b.amount) ? { kind: b.kind, amount: Math.min(b.kind === "usd" ? 10_000 : 1_000, b.amount) } : null;
  return {
    v: 1,
    id: str(r.id, 60) || `m${Date.now().toString(36)}`,
    goal,
    lead: str(r.lead, 60),
    captain: r.captain === true,
    checker: str(r.checker, 60) || null,
    checkerLane: str(r.checkerLane, 120) || null,
    milestones,
    doneWhen,
    limits,
    budget,
    checkEach: r.checkEach !== false,
    stopOnDrift: r.stopOnDrift !== false,
    commitEach: r.commitEach === true,
    at: str(r.at, 40) || new Date(0).toISOString(),
  };
}

/** The contract on an agent's metadata. */
export const contractOf = (metadata: Readonly<Record<string, unknown>> | null | undefined): Contract | null => readContract(metadata?.[CONTRACT_META]);

/** The limits that still bind. */
export const activeLimits = (c: Contract): Limit[] => c.limits.filter((l) => l.on);

/** Whether the contract is worth offering for a task: the setting says so, or it looks long. */
export type ContractWhen = "long" | "always" | "never";
export function offerContract(when: ContractWhen, prompt: string): boolean {
  if (when === "always") return prompt.trim().length > 0;
  if (when === "never") return false;
  return looksLong(prompt);
}

/**
 * A rough read of "this will take more than 30 minutes": a long brief, a numbered list of steps,
 * or the words people use for large work. Wrong sometimes; it only decides whether to offer.
 */
export function looksLong(prompt: string): boolean {
  const text = prompt.trim();
  if (text.length < 40) return false;
  const steps = (text.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) ?? []).length;
  if (steps >= 3 || text.length > 500) return true;
  return /\b(?:migrate|refactor|rewrite|redesign|overhaul|implement|build|ship|release|end[- ]to[- ]end|across the (?:app|codebase|repo)|everything|migrar|refactoriza|reescrib|rediseñ|implementa|construye|publicar)\b/i.test(text) && text.length > 160;
}

// ── .faro/mission.md ──────────────────────────────────────────────────────────────────────────

const BUDGET_TEXT = (b: Budget) => (b.kind === "usd" ? `$${b.amount}` : `${b.amount}M tokens`);

/** The contract as a file people read and edit; `parseMission` reads it back. */
export function formatMission(c: Contract): string {
  const yes = (v: boolean) => (v ? "yes" : "no");
  const lines = [
    "# Mission contract",
    "",
    `**Goal:** ${c.goal}`,
    `**Lead:** ${c.captain ? "Captain" : c.lead || "the lead agent"}`,
    ...(c.checker ? [`**Checker:** ${c.checker} (another vendor)`] : []),
    `**Check each milestone:** ${yes(c.checkEach)}`,
    `**Stop on drift:** ${yes(c.stopOnDrift)}`,
    `**Commit each milestone:** ${yes(c.commitEach)}`,
    ...(c.budget ? [`**Budget:** ${BUDGET_TEXT(c.budget)}`] : []),
    `**Confirmed:** ${c.at}`,
    "",
    "## Milestones",
    ...c.milestones.map((m, i) => {
      const meta = [m.needs.length ? `needs: ${m.needs.map((n) => n + 1).join(", ")}` : "", m.files.length ? `files: ${m.files.join(", ")}` : "", m.minutes ? `min: ${m.minutes}` : ""].filter(Boolean);
      return `- [ ] ${m.text}${m.owner ? ` (${m.owner})` : ""}${meta.length ? ` [${meta.join("; ")}]` : ""}`;
    }),
    "",
    "## Done when",
    ...c.doneWhen.map((d) => `- ${d.text} — ${d.by}${d.command ? `: \`${d.command}\`` : ""}`),
    "",
    "## Limits",
    ...c.limits.map((l) => {
      const meta = [l.kind, l.paths?.length ? `paths: ${l.paths.join(", ")}` : "", l.except?.length ? `except: ${l.except.join(", ")}` : "", l.allow?.length ? `allow: ${l.allow.join(", ")}` : ""].filter(Boolean);
      return `- [${l.on ? "x" : " "}] ${l.text} (${meta.join("; ")})`;
    }),
    "",
  ];
  return lines.join("\n");
}

const FIELD = (md: string, name: string): string | null => {
  const m = new RegExp(`^\\*\\*${name}:\\*\\*\\s*(.+?)\\s*$`, "im").exec(md);
  return m ? m[1]! : null;
};

/** The lines under a "## name" heading, up to the next heading. */
function section(md: string, name: string): string[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${name}\\s*$`, "i").test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(l)) break;
    out.push(l);
  }
  return out;
}

/** What `parseMission` needs besides the file: nothing in the file names the lane or the id. */
export function parseMission(md: string, base?: Pick<Contract, "id" | "checkerLane">): Contract | null {
  const goal = FIELD(md, "Goal");
  if (!goal) return null;
  const lead = FIELD(md, "Lead") ?? "";
  const checkerRaw = FIELD(md, "Checker");
  const budgetRaw = FIELD(md, "Budget");
  const budget = budgetRaw ? (/^\$\s*([\d.]+)/.exec(budgetRaw) ? { kind: "usd" as const, amount: Number(/^\$\s*([\d.]+)/.exec(budgetRaw)![1]) } : /^([\d.]+)\s*M/i.exec(budgetRaw) ? { kind: "tokens" as const, amount: Number(/^([\d.]+)\s*M/i.exec(budgetRaw)![1]) } : null) : null;
  const milestones = section(md, "Milestones")
    .map((l) => /^\s*[-*]\s+\[[ xX]\]\s+(.+?)\s*$/.exec(l)?.[1])
    .filter((x): x is string => !!x)
    .map((raw) => {
      let text = raw;
      let needs: number[] = [];
      let files: string[] = [];
      let minutes: number | null = null;
      const tail = /\s\[((?:needs|files|min):[^\]]*)\]$/.exec(text);
      if (tail) {
        text = text.slice(0, tail.index).trim();
        for (const part of tail[1]!.split(";")) {
          const [k, ...rest] = part.split(":");
          const v = rest.join(":").trim();
          if (k!.trim() === "needs") needs = v.split(",").map((n) => Number(n.trim()) - 1).filter((n) => Number.isInteger(n) && n >= 0);
          else if (k!.trim() === "files") files = v.split(",").map((f) => f.trim()).filter(Boolean);
          else if (k!.trim() === "min") minutes = Number(v) || null;
        }
      }
      const own = /\s\(([^()]+)\)$/.exec(text);
      const owner = own ? own[1]! : "";
      if (own) text = text.slice(0, own.index).trim();
      return { text, owner, needs, files, minutes };
    });
  const doneWhen = section(md, "Done when")
    .map((l) => /^\s*[-*]\s+(.+?)\s*$/.exec(l)?.[1])
    .filter((x): x is string => !!x)
    .map((raw): DoneWhen => {
      const m = /^(.*?)\s+—\s+(test|checker|log|you)(?::\s*`([^`]+)`)?$/.exec(raw);
      return m ? { text: m[1]!, by: m[2] as DoneBy, ...(m[3] ? { command: m[3] } : {}) } : { text: raw, by: "you" };
    });
  const limits = section(md, "Limits")
    .map((l) => /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m): Limit => {
      const raw = m[2]!;
      const tail = /\s\(([^()]*)\)$/.exec(raw);
      const text = tail ? raw.slice(0, tail.index).trim() : raw;
      let kind: LimitKind = "custom";
      let paths: string[] = [];
      let except: string[] = [];
      let allow: string[] = [];
      for (const part of (tail?.[1] ?? "").split(";")) {
        const [k, ...rest] = part.split(":");
        const key = k!.trim();
        const v = rest.join(":").trim();
        if (LIMIT_KINDS.includes(key as LimitKind)) kind = key as LimitKind;
        else if (key === "paths") paths = v.split(",").map((p) => p.trim()).filter(Boolean);
        else if (key === "except") except = v.split(",").map((p) => p.trim()).filter(Boolean);
        else if (key === "allow") allow = v.split(",").map((p) => p.trim()).filter(Boolean);
      }
      return { kind, text, on: m[1] !== " ", ...(paths.length ? { paths } : {}), ...(except.length ? { except } : {}), ...(allow.length ? { allow } : {}) };
    });
  return readContract({
    id: base?.id,
    goal,
    lead: /^captain$/i.test(lead) ? "" : lead,
    captain: /^captain$/i.test(lead),
    checker: checkerRaw ? checkerRaw.replace(/\s*\(.*\)\s*$/, "") : null,
    checkerLane: base?.checkerLane ?? null,
    milestones,
    doneWhen,
    limits,
    budget,
    checkEach: (FIELD(md, "Check each milestone") ?? "yes").toLowerCase() !== "no",
    stopOnDrift: (FIELD(md, "Stop on drift") ?? "yes").toLowerCase() !== "no",
    commitEach: (FIELD(md, "Commit each milestone") ?? "no").toLowerCase() === "yes",
    at: FIELD(md, "Confirmed") ?? undefined,
  });
}

// ── Limits ────────────────────────────────────────────────────────────────────────────────────

/** A request an agent asks permission for, reduced to what limits judge. */
export type LimitRequest = { shell?: { command: string; cwd: string | null } | null; file?: string | null; tool?: string | null };
export type LimitHit = { index: number; limit: Limit; /** "edited src/billing/x.ts" */ did: string; /** Why, in one line. */ reason: string; /** What "Allow X for this mission" would add. */ allow: string | null };

const slash = (p: string) => p.replace(/\\/g, "/");
const trimSlash = (p: string) => slash(p).replace(/\/+$/, "");

/** `path` relative to `root`, forward slashes; null when it is outside. */
export function relativeTo(root: string, path: string): string | null {
  const r = trimSlash(root);
  const p = slash(path);
  const norm = (s: string) => (/^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s);
  if (/^(?:\/|[a-zA-Z]:)/.test(p)) {
    if (norm(p) === norm(r)) return "";
    if (norm(p).startsWith(`${norm(r)}/`)) return p.slice(r.length + 1);
    return null;
  }
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

/** Is `rel` under one of `paths` (a folder ends in "/", a file is exact)? */
export function coveredBy(rel: string, paths: readonly string[]): boolean {
  return paths.some((raw) => {
    const p = slash(raw).replace(/^\.\//, "");
    if (!p || p === "." || p === "./") return true;
    return p.endsWith("/") ? rel === p.slice(0, -1) || rel.startsWith(p) : rel === p || rel.startsWith(`${p}/`);
  });
}

const ENV_BEFORE = /[\s"'=/\\<>]/;
const ENV_AFTER = /[\s"';|&<>)]/;
/**
 * The `.env*` names in a command or path. The pattern has no nested quantifier followed by a
 * lookahead (the old one could backtrack quadratically on `.env.a.a.a…`), and the boundaries are
 * checked by hand instead.
 */
const ENV_FILE = /\.env(?:\.[A-Za-z0-9_-]+)*/g;
function envNames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ENV_FILE)) {
    const at = m.index ?? 0;
    const before = at > 0 ? text[at - 1]! : "";
    const after = text[at + m[0].length] ?? "";
    if ((!before || ENV_BEFORE.test(before)) && (!after || ENV_AFTER.test(after))) out.push(m[0]);
  }
  return out;
}
const ENV_SAFE = /\.(?:example|sample|template|dist|defaults)$/i;
const READERS = /^(?:cat|type|head|tail|less|more|bat|nl|grep|egrep|rg|ag|sed|awk|cut|sort|source|\.|Get-Content|gc|cp|copy|mv|scp|base64|xxd|od|strings|jq|yq|dotenv|env)\b/i;

const NETWORK = /^(?:curl|wget|http|https|xh|nc|ncat|netcat|telnet|ssh|scp|sftp|ftp|rsync|ping|nslookup|dig|traceroute|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|Test-NetConnection)\b/i;
const NETWORK_NPM = /^(?:npm\s+publish|npm\s+login|npm\s+adduser|yarn\s+publish|pnpm\s+publish|cargo\s+publish|twine\s+upload|docker\s+push)\b/i;
const REGISTRY = /^(?:npm|npx|pnpm|yarn|bun|bunx|pip3?|pipx|uv|poetry|cargo|go|composer|bundle|gem|dotnet|nuget|apt(?:-get)?|brew)\b/i;
const LOCAL_HOST = /(?:^|[/@\s])(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/\s]|$)/i;
const MERGE = /^git\s+(?:-[Cc]\s+\S+\s+)*(?:push|merge)\b|^gh\s+pr\s+merge\b|^gh\s+api\b.*\bmerge\b/i;
const MESSAGES = /^(?:sendmail|mail|mailx|mutt|msmtp|swaks|twilio|slack|gh\s+(?:issue|pr)\s+(?:comment|create|review|edit)|gh\s+release\s+create)\b/i;
const MESSAGE_API = /\b(?:api\.twilio\.com|hooks\.slack\.com|slack\.com\/api|discord(?:app)?\.com\/api|api\.sendgrid\.com|api\.mailgun\.net|api\.telegram\.org|api\.postmarkapp\.com|graph\.facebook\.com)\b/i;
/** Commands whose every path argument is touched: mv removes its source as well as writing its target. */
const WRITES_ALL = /^(?:rm|rmdir|unlink|touch|mkdir|tee|truncate|mv|Remove-Item|Move-Item)\b/i;
/** Commands that only write their last path: cp reads its sources, and sed -i edits the file after its script. */
const WRITES_LAST = /^(?:cp|Copy-Item|sed\s+-[a-zA-Z]*i)\b/i;
/** Commands that write the first path they are given: Set-Content out.txt -Value x. */
const WRITES_FIRST = /^(?:Set-Content|Add-Content|Out-File|New-Item)\b/i;

/** Splits a shell line into commands, like `commandParts` in shared/interrupt.ts (kept apart: no import cycle). */
export function shellParts(command: string): string[] {
  return command
    .split(/\s*(?:&&|\|\||;|\||\r?\n|\r|(?<![<>&])&(?![&>]))\s*/)
    .map((p) => p.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "").replace(/^(?:sudo|doas|nohup|time)\s+/, ""))
    .filter(Boolean);
}

const unquote = (w: string) => w.replace(/^["']|["']$/g, "");

/**
 * Paths a command writes to: redirect targets and the path arguments of the usual file commands.
 * Best effort, and it errs toward saying nothing: a script, a mode or a flag's value is not a path.
 */
export function writeTargets(command: string): string[] {
  const out = new Set<string>();
  for (const part of shellParts(command)) {
    for (const m of part.matchAll(/(?:^|\s)\d?>{1,2}\s*([^\s&|;<>]+)/g)) out.add(unquote(m[1]!));
    const all = WRITES_ALL.test(part);
    const last = WRITES_LAST.test(part);
    const first = WRITES_FIRST.test(part);
    if (!all && !last && !first) continue;
    const words = part
      .split(/\s+/)
      .slice(1)
      .map(unquote)
      .filter((w) => w && !w.startsWith("-") && !/[*?$`{}<>|;&]/.test(w));
    if (all) for (const w of words) out.add(w);
    else if (last && words.length) out.add(words[words.length - 1]!);
    else if (first && words.length) out.add(words[0]!);
  }
  return [...out].filter((p) => !/^(?:\/dev\/null|nul|\/tmp(?:\/|$))/i.test(p));
}

/** The folder that would cover `rel`: its first two segments, or its folder when that is shallower. */
function folderFor(rel: string): string {
  const parts = rel.split("/");
  if (parts.length <= 1) return rel;
  return `${parts.slice(0, Math.min(2, parts.length - 1)).join("/")}/`;
}

const short = (text: string, max = 120) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/**
 * Whether a request crosses a limit of the contract. `root` is the project folder. Only the limits
 * that are on count, and an exception you allowed lifts a hit. Null when nothing is crossed.
 */
export function limitVerdict(limits: readonly Limit[], req: LimitRequest, root: string): LimitHit | null {
  const shell = req.shell?.command ?? null;
  const cwd = req.shell?.cwd || root;
  const parts = shell ? shellParts(shell) : [];
  for (const [index, limit] of limits.entries()) {
    if (!limit.on) continue;
    const except = limit.except ?? [];
    const excused = (what: string) => except.some((e) => what === e || what.startsWith(e) || (e.endsWith("/") && what.startsWith(e)));
    if (limit.kind === "folders") {
      const allowed = [...(limit.paths ?? []), ...except];
      if (!(limit.paths ?? []).length) continue;
      const targets = [...(req.file ? [req.file] : []), ...writeTargets(shell ?? "").map((t) => (/^(?:\/|[a-zA-Z]:)/.test(t) ? t : `${trimSlash(cwd)}/${slash(t)}`))];
      for (const target of targets) {
        const rel = relativeTo(root, target);
        if (rel !== null && (rel.startsWith(".faro/") || rel === ".faro")) continue;
        if (rel !== null && coveredBy(rel, allowed)) continue;
        const shown = rel ?? slash(target);
        return {
          index,
          limit,
          did: req.file ? `edited ${shown}` : `wrote ${shown}`,
          reason: rel === null ? `${shown} is outside the project.` : `${shown} is outside ${(limit.paths ?? []).join(", ")}.`,
          allow: rel === null ? null : folderFor(rel),
        };
      }
    } else if (limit.kind === "env") {
      const files = new Set<string>();
      if (req.file) for (const f of envNames(slash(req.file))) files.add(f);
      const base = req.file ? slash(req.file).split("/").pop() ?? "" : "";
      if (/^\.env(?:\.[A-Za-z0-9_-]+)*$/.test(base)) files.add(base);
      for (const part of parts) if (READERS.test(part)) for (const f of envNames(part)) files.add(f);
      const bad = [...files].find((f) => !ENV_SAFE.test(f) && !excused(f));
      if (bad) return { index, limit, did: `read ${bad}`, reason: `${bad} holds secrets; only .env.example may be read.`, allow: bad };
    } else if (limit.kind === "merge") {
      const hit = parts.find((p) => MERGE.test(p));
      if (hit && !excused(hit)) return { index, limit, did: `ran ${short(hit)}`, reason: "Merging and pushing are yours to do.", allow: short(hit, 60) };
    } else if (limit.kind === "network") {
      const registries = (limit.allow ?? []).includes("registries");
      for (const p of parts) {
        const net = NETWORK.test(p) || NETWORK_NPM.test(p);
        if (!net || LOCAL_HOST.test(p) || excused(p)) continue;
        if (registries && REGISTRY.test(p) && !NETWORK_NPM.test(p)) continue;
        return { index, limit, did: `ran ${short(p)}`, reason: "It reaches the network, which the contract limits.", allow: short(p.split(/\s+/)[0] ?? p, 40) };
      }
    } else if (limit.kind === "messages") {
      for (const p of parts) {
        if ((MESSAGES.test(p) || (NETWORK.test(p) && MESSAGE_API.test(p)) || MESSAGE_API.test(p)) && !excused(p)) {
          return { index, limit, did: `ran ${short(p)}`, reason: "It would send a real message.", allow: short(p.split(/\s+/)[0] ?? p, 40) };
        }
      }
    }
  }
  return null;
}

/** Changed paths that a folders limit forbids: the after-the-fact check for modes that never ask. */
export function filesOutside(limits: readonly Limit[], changed: readonly string[]): LimitHit[] {
  const hits: LimitHit[] = [];
  for (const [index, limit] of limits.entries()) {
    if (!limit.on || limit.kind !== "folders" || !(limit.paths ?? []).length) continue;
    const allowed = [...(limit.paths ?? []), ...(limit.except ?? [])];
    for (const raw of changed) {
      const rel = trimSlash(raw).replace(/^\.\//, "");
      if (!rel || rel.startsWith(".faro/")) continue;
      if (coveredBy(rel, allowed)) continue;
      hits.push({ index, limit, did: `changed ${rel}`, reason: `${rel} is outside ${(limit.paths ?? []).join(", ")}.`, allow: folderFor(rel) });
    }
  }
  return hits;
}

/** The contract with a limit lifted for this mission: "Allow X for this mission". */
export function allowForMission(c: Contract, index: number, what: string): Contract {
  const limit = c.limits[index];
  if (!limit || !what.trim()) return c;
  const except = [...new Set([...(limit.except ?? []), what.trim()])].slice(0, 30);
  return { ...c, limits: c.limits.map((l, i) => (i === index ? { ...l, except } : l)) };
}

// ── Progress ──────────────────────────────────────────────────────────────────────────────────

export type MsStatus = "wait" | "run" | "check" | "done" | "drift";
export type Verdict = { v: "ok" | "note" | "drift"; text: string; /** The note was fixed, or the drift was resolved. */ fixed?: boolean };
export type MsProgress = { s: MsStatus; v?: Verdict; evidence?: string; at?: string; /** The tree when it started: what the checker reads the diff against. */ base?: string };
export type Progress = { v: 1; id: string; st: "run" | "drift" | "done" | "stopped"; ms: MsProgress[]; startedAt: string; finishedAt?: string };

/** A fresh progress: the first milestone is running. */
export function startProgress(c: Contract, at = new Date().toISOString()): Progress {
  return { v: 1, id: c.id, st: "run", ms: c.milestones.map((_, i) => ({ s: i === 0 ? ("run" as const) : ("wait" as const) })), startedAt: at };
}

export function readProgress(raw: unknown): Progress | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.ms) || typeof r.id !== "string") return null;
  const st = r.st === "drift" || r.st === "done" || r.st === "stopped" ? r.st : "run";
  const ms = r.ms.slice(0, 12).map((m): MsProgress => {
    const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
    const s = o.s === "run" || o.s === "check" || o.s === "done" || o.s === "drift" ? o.s : "wait";
    const v = o.v && typeof o.v === "object" ? (o.v as Record<string, unknown>) : null;
    const verdict: Verdict | undefined = v && (v.v === "ok" || v.v === "note" || v.v === "drift") && typeof v.text === "string" ? { v: v.v, text: v.text.slice(0, 600), ...(v.fixed === true ? { fixed: true } : {}) } : undefined;
    return { s, ...(verdict ? { v: verdict } : {}), ...(typeof o.evidence === "string" ? { evidence: o.evidence.slice(0, 400) } : {}), ...(typeof o.at === "string" ? { at: o.at } : {}), ...(typeof o.base === "string" ? { base: o.base } : {}) };
  });
  return { v: 1, id: r.id, st, ms, startedAt: typeof r.startedAt === "string" ? r.startedAt : "", ...(typeof r.finishedAt === "string" ? { finishedAt: r.finishedAt } : {}) };
}

export const progressOf = (metadata: Readonly<Record<string, unknown>> | null | undefined): Progress | null => readProgress(metadata?.[MISSION_META]);

export function counts(p: Progress): { done: number; total: number; checking: number; drifted: number } {
  return { done: p.ms.filter((m) => m.s === "done").length, total: p.ms.length, checking: p.ms.filter((m) => m.s === "check").length, drifted: p.ms.filter((m) => m.s === "drift").length };
}

/** The milestone running or being checked right now, if any. */
export const currentMilestone = (p: Progress): number => p.ms.findIndex((m) => m.s === "run" || m.s === "check" || m.s === "drift");

/**
 * An agent says milestone `i` starts or is done. Done goes to the checker when the contract has
 * one and "check each" is on; otherwise it is done at once. The next waiting milestone starts.
 * Out-of-order claims are honoured (agents skip around), but never move a finished step back.
 */
export function advance(c: Contract, p: Progress, i: number, status: "start" | "done" | "blocked", evidence: string | null, at = new Date().toISOString()): { progress: Progress; needsCheck: boolean } {
  if (i < 0 || i >= p.ms.length || p.st === "stopped" || p.st === "done") return { progress: p, needsCheck: false };
  const ms = p.ms.map((m) => ({ ...m }));
  const cur = ms[i]!;
  if (cur.s === "done" || cur.s === "check") return { progress: p, needsCheck: false };
  if (status === "start") {
    if (cur.s === "wait") cur.s = "run";
    return { progress: { ...p, ms }, needsCheck: false };
  }
  if (status === "blocked") {
    cur.s = "run";
    if (evidence) cur.evidence = evidence.slice(0, 400);
    return { progress: { ...p, ms }, needsCheck: false };
  }
  if (evidence) cur.evidence = evidence.slice(0, 400);
  cur.at = at;
  const check = c.checkEach && !!c.checker;
  cur.s = check ? "check" : "done";
  if (!check) startNext(ms);
  return { progress: settle({ ...p, ms }, at), needsCheck: check };
}

function startNext(ms: MsProgress[]): void {
  const next = ms.findIndex((m) => m.s === "wait");
  if (next >= 0 && !ms.some((m) => m.s === "run")) ms[next]!.s = "run";
}

function settle(p: Progress, at: string): Progress {
  if (p.ms.length && p.ms.every((m) => m.s === "done")) return { ...p, st: "done", finishedAt: p.finishedAt ?? at };
  return p;
}

/** The checker's verdict on milestone `i`. A drift stops the mission when the contract says so. */
export function settleCheck(c: Contract, p: Progress, i: number, verdict: Verdict, at = new Date().toISOString()): Progress {
  if (i < 0 || i >= p.ms.length || p.ms[i]!.s !== "check") return p;
  const ms = p.ms.map((m) => ({ ...m }));
  const cur = ms[i]!;
  cur.v = verdict;
  if (verdict.v === "drift" && c.stopOnDrift) {
    cur.s = "drift";
    return { ...p, ms, st: "drift" };
  }
  cur.s = "done";
  startNext(ms);
  return settle({ ...p, ms }, at);
}

/** What you chose on a drift card. `back` and `allow` carry on from the same milestone; `stop` ends the mission. */
export function resolveDrift(p: Progress, action: "back" | "allow" | "stop", at = new Date().toISOString()): Progress {
  if (action === "stop") return { ...p, st: "stopped", finishedAt: at };
  const ms = p.ms.map((m) => ({ ...m }));
  const i = ms.findIndex((m) => m.s === "drift");
  if (i >= 0) {
    ms[i] = { ...ms[i]!, s: "run", v: ms[i]!.v ? { ...ms[i]!.v!, fixed: true } : undefined };
    if (!ms[i]!.v) delete ms[i]!.v;
  }
  return { ...p, ms, st: "run" };
}

/** Budget share used, 0–1+, or null when there is no budget or no spend on record. */
export function budgetShare(budget: Budget | null, spent: { tokens?: number; usd?: number } | null): number | null {
  if (!budget || !spent) return null;
  const used = budget.kind === "usd" ? spent.usd : typeof spent.tokens === "number" ? spent.tokens / 1_000_000 : undefined;
  return typeof used === "number" && Number.isFinite(used) ? used / budget.amount : null;
}

export function readSpent(metadata: Readonly<Record<string, unknown>> | null | undefined): { tokens?: number; usd?: number } | null {
  const raw = metadata?.[BUDGET_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tokens = typeof r.tokens === "number" && r.tokens >= 0 ? r.tokens : undefined;
  const usd = typeof r.usd === "number" && r.usd >= 0 ? r.usd : undefined;
  return tokens === undefined && usd === undefined ? null : { ...(tokens !== undefined ? { tokens } : {}), ...(usd !== undefined ? { usd } : {}) };
}

export function budgetText(b: Budget): string {
  return BUDGET_TEXT(b);
}

// ── The checker ───────────────────────────────────────────────────────────────────────────────

/** What the checker is asked, with the contract and the diff; it answers in one JSON object. */
export function checkerPrompt(c: Contract, i: number, diff: string, files: readonly string[]): string {
  const m = c.milestones[i];
  return [
    "You are Faro's checker. Read one milestone of a mission against its contract. You don't write code, run commands that change anything, or talk to the user.",
    "",
    `## Contract`,
    `Goal: ${c.goal}`,
    `Milestones:\n${c.milestones.map((x, j) => `${j + 1}. ${x.text}`).join("\n")}`,
    `Done when:\n${c.doneWhen.map((d) => `- ${d.text}`).join("\n")}`,
    `Limits:\n${c.limits.filter((l) => l.on).map((l) => `- ${l.text}${l.paths?.length ? ` (${l.paths.join(", ")})` : ""}`).join("\n") || "- none"}`,
    "",
    `## Milestone ${i + 1}`,
    m?.text ?? "",
    "",
    `## What changed (${files.length} file${files.length === 1 ? "" : "s"})`,
    files.slice(0, 40).join("\n") || "(nothing changed)",
    "",
    "```diff",
    diff.length > 9000 ? `${diff.slice(0, 9000)}\n…(clipped)` : diff,
    "```",
    "",
    'Answer with one JSON object and nothing else: {"verdict":"ok"|"note"|"drift","text":"one or two plain sentences","fixed":false}.',
    "ok: it matches the plan. note: a small gap you would fix. drift: it crossed a limit or left the plan.",
    "Say what you saw, with a file name when it helps. No style opinions.",
  ].join("\n");
}

/** The checker's answer as a verdict; a reply with no verdict at all is a note, never a silent ok. */
export function parseVerdict(text: string | null | undefined): Verdict | null {
  const body = (text ?? "").trim();
  if (!body) return null;
  const json = /\{[\s\S]*\}/.exec(body);
  if (json) {
    try {
      const o = JSON.parse(json[0]) as { verdict?: unknown; text?: unknown; fixed?: unknown };
      const v = typeof o.verdict === "string" ? o.verdict.toLowerCase() : "";
      if ((v === "ok" || v === "note" || v === "drift") && typeof o.text === "string" && o.text.trim()) {
        return { v, text: o.text.trim().slice(0, 600), ...(o.fixed === true ? { fixed: true } : {}) };
      }
    } catch {
      // Fall through to the line reading.
    }
  }
  const m = /^\W*(ok|note|drift)\b[\s:—–-]*(.*)$/im.exec(body);
  if (m) return { v: m[1]!.toLowerCase() as Verdict["v"], text: (m[2] || body).trim().slice(0, 600) };
  return { v: "note", text: body.replace(/\s+/g, " ").slice(0, 300) };
}

// ── Drift ─────────────────────────────────────────────────────────────────────────────────────

export type DriftState = "open" | "back" | "allowed" | "stopped";
export type Drift = {
  v: 1;
  at: string;
  state: DriftState;
  /** Where it came from: a permission the contract refused, a file outside the folders, or the checker. */
  source: "limit" | "files" | "checker";
  /** 0-based milestone it happened in, when known. */
  milestone: number | null;
  /** Contract says … */
  says: string;
  /** It did … */
  did: string;
  /** Changed … */
  changed: string;
  /** What "Allow X for this mission" adds, and to which limit. */
  allow: string | null;
  limit: number | null;
};

export function readDrift(metadata: Readonly<Record<string, unknown>> | null | undefined): Drift | null {
  const raw = metadata?.[DRIFT_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== "string") return null;
  const state: DriftState = r.state === "back" || r.state === "allowed" || r.state === "stopped" ? r.state : "open";
  const source = r.source === "files" || r.source === "checker" ? r.source : "limit";
  return {
    v: 1,
    at: r.at,
    state,
    source,
    milestone: typeof r.milestone === "number" ? r.milestone : null,
    says: str(r.says, 300),
    did: str(r.did, 300),
    changed: str(r.changed, 300),
    allow: str(r.allow, 200) || null,
    limit: typeof r.limit === "number" ? r.limit : null,
  };
}

/** Off the plan and waiting on you. */
export const driftOpen = (metadata: Readonly<Record<string, unknown>> | null | undefined): boolean => readDrift(metadata)?.state === "open";

export function driftFromHit(hit: LimitHit, milestone: number | null, at = new Date().toISOString()): Drift {
  return { v: 1, at, state: "open", source: "limit", milestone, says: hit.limit.text, did: hit.did, changed: "Nothing yet: it was stopped before it ran.", allow: hit.allow, limit: hit.index };
}

export function driftFromFiles(hits: readonly LimitHit[], milestone: number | null, at = new Date().toISOString()): Drift | null {
  const first = hits[0];
  if (!first) return null;
  const names = hits.map((h) => h.did.replace(/^changed /, "")).slice(0, 4);
  return { v: 1, at, state: "open", source: "files", milestone, says: first.limit.text, did: hits.length === 1 ? first.did : `changed ${hits.length} files outside the limit`, changed: names.join(", ") + (hits.length > 4 ? ` and ${hits.length - 4} more` : ""), allow: first.allow, limit: first.index };
}

export function driftFromVerdict(c: Contract, v: Verdict, milestone: number, at = new Date().toISOString()): Drift {
  const limit = activeLimits(c)[0];
  return { v: 1, at, state: "open", source: "checker", milestone, says: limit?.text ?? c.milestones[milestone]?.text ?? c.goal, did: v.text, changed: "See the checker's note.", allow: null, limit: limit ? c.limits.indexOf(limit) : null };
}

export const STEER_BACK = "Back to the plan. You went off the contract (see .faro/mission.md). Undo what crossed it, and carry on inside the limits. If you can't, say what blocks you.";
export const STEER_STOP = "Stop here and write a short summary of what is done and what is left. Don't change anything else.";
export function steerAllowed(what: string): string {
  return `You may now use ${what} for this mission. Carry on from where you stopped, still inside the other limits.`;
}

// ── The evidence report ───────────────────────────────────────────────────────────────────────

export type EvState = "ok" | "no" | "you";
export type EvItem = { state: EvState; by: DoneBy; /** What proves it, or why nothing does. */ detail: string; /** Whether Ask for proof makes sense. */ askable: boolean };
export type EvidenceFacts = {
  /** The project's own check, if Faro ran it: the last result. */
  check: { ok: boolean; command: string; at: string } | null;
  /** Commands the agent ran with their exit codes, newest last. */
  ran: ReadonlyArray<{ command: string; ok: boolean; note?: string }>;
  /** What the agent wrote as evidence at each milestone. */
  evidence: readonly string[];
  /** Done-when items you confirmed (0-based). */
  confirmed: readonly number[];
};

/**
 * Each done-when against what is on record. "Confirmed" is only ever something that ran or was
 * read: a test needs a result, a checker needs a verdict that held, a run log needs the command
 * that made it. Anything else is "not confirmed" with the way to get proof, or yours to check.
 */
export function evidenceOf(c: Contract, p: Progress | null, facts: EvidenceFacts): EvItem[] {
  const verdicts = (p?.ms ?? []).map((m) => m.v).filter((v): v is Verdict => !!v);
  const unresolved = (p?.ms ?? []).some((m) => m.v?.v === "drift" && !m.v.fixed);
  const checked = verdicts.length > 0 && p?.ms.every((m) => m.s === "done" && !!m.v);
  return c.doneWhen.map((d, i): EvItem => {
    if (facts.confirmed.includes(i)) return { state: "ok", by: d.by, detail: "You confirmed it.", askable: false };
    if (d.by === "you") return { state: "you", by: d.by, detail: "Yours to check.", askable: false };
    if (d.by === "test") {
      const cmd = d.command?.trim();
      const hit = cmd ? facts.ran.filter((r) => r.command.includes(cmd) || cmd.includes(r.command)).at(-1) : null;
      if (hit) return hit.ok ? { state: "ok", by: d.by, detail: `${hit.command}${hit.note ? ` · ${hit.note}` : " · exit 0"}`, askable: false } : { state: "no", by: d.by, detail: `${hit.command} failed.`, askable: true };
      if (!cmd && facts.check) return facts.check.ok ? { state: "ok", by: d.by, detail: `${facts.check.command} · exit 0`, askable: false } : { state: "no", by: d.by, detail: `${facts.check.command} failed.`, askable: true };
      return { state: "no", by: d.by, detail: cmd ? `Nothing ran ${cmd}.` : "No test run is on record for this.", askable: true };
    }
    if (d.by === "checker") {
      if (unresolved) return { state: "no", by: d.by, detail: "The checker flagged a drift that is still open.", askable: true };
      if (!checked) return { state: "no", by: d.by, detail: c.checker ? "The checker didn't read every milestone." : "No checker was set.", askable: true };
      const note = verdicts.filter((v) => v.v === "note" && !v.fixed).length;
      return { state: "ok", by: d.by, detail: note ? `${c.checker ?? "The checker"} read every milestone · ${note} note${note === 1 ? "" : "s"} left open.` : `${c.checker ?? "The checker"} read every milestone.`, askable: false };
    }
    const log = facts.evidence.find((e) => e && /log|\.txt|output|dry[- ]run|ran /i.test(e)) ?? null;
    return log ? { state: "ok", by: d.by, detail: log, askable: false } : { state: "no", by: d.by, detail: "No run log was kept for this.", askable: true };
  });
}

export function evidenceCounts(items: readonly EvItem[]): { ok: number; no: number; you: number; total: number } {
  return { ok: items.filter((x) => x.state === "ok").length, no: items.filter((x) => x.state === "no").length, you: items.filter((x) => x.state === "you").length, total: items.length };
}

/** "Prove: …" for the agent, from one not-confirmed item. */
export function proofRequest(c: Contract, i: number): string {
  const d = c.doneWhen[i];
  if (!d) return "Show me the proof for the contract's done-when criteria.";
  return d.by === "test" && d.command ? `Prove this: "${d.text}". Run \`${d.command}\` and show me the output.` : `Prove this: "${d.text}". Run or open whatever shows it and show me the result.`;
}

// ── What every agent on a mission is told ─────────────────────────────────────────────────────

/** The agent's instructions: static for the life of the mission, so the prompt cache stays warm. */
export function missionNote(c: Contract): string {
  const limits = activeLimits(c);
  return [
    "## Faro mission",
    `You work under a contract you and the user confirmed. It is in ${MISSION_FILE}: read it before anything else.`,
    `Goal: ${c.goal}`,
    "Milestones, in order:",
    ...c.milestones.map((m, i) => `${i + 1}. ${m.text}${m.needs.length ? ` (after ${m.needs.map((n) => n + 1).join(", ")})` : ""}`),
    "Done when:",
    ...c.doneWhen.map((d) => `- ${d.text}`),
    ...(limits.length ? ["Limits (Faro enforces what it can; if one blocks you, say so instead of working around it):", ...limits.map((l) => `- ${l.text}`)] : []),
    "Call `faro_milestone` when you start a milestone and when it is done, with the evidence (a command and its result, a file, a log). Don't call it done without evidence.",
    ...(c.commitEach ? ["Commit your work at the end of each milestone (git commit, never push)."] : []),
    ...(c.checkEach && c.checker ? ["Another model checks each milestone against this contract."] : []),
    "If something is unclear, state the default you assume and keep going; stop only before push, merge, delete, migrations or paid APIs.",
  ].join("\n");
}

/** The vendor a model label belongs to, for "another vendor" and the vendor mark: by the words in it. */
export function vendorFromLabel(label: string): string | null {
  const l = label.toLowerCase();
  if (/opus|sonnet|haiku|claude|fable/.test(l)) return "anthropic";
  if (/gpt|codex|\bo\d\b|openai/.test(l)) return "openai";
  if (/gemini|google/.test(l)) return "google";
  if (/deepseek/.test(l)) return "deepseek";
  return null;
}

/** What a thread says in Needs you while it waits on a drift. */
export const DRIFT_LABEL = "Off the plan";

/** "Off the plan: ran git push origin main", for a row's second line and a push. */
export function driftLine(d: Drift): string {
  return `${DRIFT_LABEL}: ${d.did}`;
}

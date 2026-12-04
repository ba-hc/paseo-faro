/**
 * Approve for me: for a thread you turned it on for, Faro answers routine permission requests,
 * blocks risky ones and leaves the rest to you. Plans and questions are always yours. What can be
 * decided from the request itself (a command that only reads, one that can't be undone, an edit
 * inside the project) is decided with no model; the rest goes to a judge from another vendor, and
 * when it is unsure the request comes to you with its note. Every decision is logged on the agent,
 * and three blocks in a row pause it. Pure; the daemon's side is server/approve.ts.
 */
import { classifyCommand } from "./interrupt";
import { isSecretPath } from "./redact";

export const ACCESS_META = "faro.access";
export const ACCESS_APPROVE = "approve-for-me";
export const APPROVALS_META = "faro.approvals";
export const AP_KIND = "faro-approvals";
/** Blocks in a row after which Approve for me pauses and asks you from then on. */
export const PAUSE_AFTER = 3;
export const LOG_MAX = 30;

export type Verdict = "ok" | "no" | "ask";
export type Entry = {
  /** The permission request's id. */
  req: string;
  at: string;
  /** The command or file, secrets masked, at most 200 characters. */
  cmd: string;
  v: Verdict;
  /** 0 low risk, 1 medium, 2 high. */
  r: 0 | 1 | 2;
  /** One sentence: why. */
  why: string;
  by: "rules" | "judge";
  /** The log card in the chat this entry belongs to. */
  card: string;
};
export type Approvals = { v: 1; log: Entry[]; blocks: number; paused: boolean; judge: string | null };

export const EMPTY: Approvals = { v: 1, log: [], blocks: 0, paused: false, judge: null };

export const isApproving = (metadata: Readonly<Record<string, unknown>> | null | undefined): boolean => metadata?.[ACCESS_META] === ACCESS_APPROVE;

export function readApprovals(metadata: Readonly<Record<string, unknown>> | null | undefined): Approvals {
  const raw = metadata?.[APPROVALS_META] as Partial<Approvals> | null | undefined;
  if (!raw || typeof raw !== "object") return EMPTY;
  const log = (Array.isArray(raw.log) ? raw.log : [])
    .filter((e): e is Entry => !!e && typeof e === "object" && typeof (e as Entry).req === "string" && typeof (e as Entry).cmd === "string" && ["ok", "no", "ask"].includes((e as Entry).v))
    .slice(-LOG_MAX)
    .map((e) => ({ req: e.req, at: typeof e.at === "string" ? e.at : "", cmd: e.cmd.slice(0, 200), v: e.v, r: (e.r === 2 || e.r === 1 ? e.r : 0) as 0 | 1 | 2, why: typeof e.why === "string" ? e.why.slice(0, 300) : "", by: (e.by === "judge" ? "judge" : "rules") as "rules" | "judge", card: typeof e.card === "string" ? e.card : "" }));
  return { v: 1, log, blocks: typeof raw.blocks === "number" ? raw.blocks : 0, paused: raw.paused === true, judge: typeof raw.judge === "string" ? raw.judge : null };
}

/** The judge's note for the request that came to you, to show on its card: "X wasn't sure, so it's asking you". */
export function unsureNote(metadata: Readonly<Record<string, unknown>> | null | undefined, requestId: string): Entry | null {
  return readApprovals(metadata).log.find((e) => e.req === requestId && e.v === "ask") ?? null;
}

export type Facts = { kind?: string | null; command: string | null; cwd: string | null; file: string | null };
export type Triage = { v: Verdict | "judge"; r: 0 | 1 | 2; why: string };

const WINDOWS = /^(?:[A-Za-z]:|\/\/)/;

/** A path with `/`, no `.` segments, and `..` folded. Pure: the daemon resolves with node:path as well. */
function foldPath(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  const unc = slashed.startsWith("//");
  const drive = /^[A-Za-z]:/.test(slashed);
  const absolute = !unc && !drive && slashed.startsWith("/");
  const prefix = unc ? "//" : drive ? slashed.slice(0, 2) : absolute ? "/" : "";
  const rest = unc ? slashed.slice(2) : drive ? slashed.slice(2) : absolute ? slashed.slice(1) : slashed;
  const parts: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!prefix) parts.push("..");
    } else parts.push(part);
  }
  return `${prefix}${parts.join("/")}`;
}

/**
 * Inside `cwd`: the path starts with it after both are resolved lexically, with either slash. A Windows
 * drive or UNC path is compared case-insensitively; a POSIX path stays case-sensitive. The daemon resolves
 * an absolute file before triage; folding here keeps a relative `..` from climbing out. Symlinks are the
 * daemon's business (it has the file system); see server/approve.ts.
 */
function inside(path: string, cwd: string | null): boolean {
  if (!cwd) return false;
  const root = foldPath(cwd);
  if (!root) return false;
  let p = foldPath(path);
  // A relative edit is relative to the project, not to the daemon's cwd.
  if (!p.startsWith("/") && !WINDOWS.test(p)) p = foldPath(`${root}/${p}`);
  const windows = WINDOWS.test(root) || WINDOWS.test(p);
  const one = windows ? p.toLowerCase() : p;
  const two = windows ? root.toLowerCase() : root;
  return two === "/" ? one.startsWith("/") : one === two || one.startsWith(`${two}/`);
}

/**
 * What the request itself settles. A plan or a question is yours. A command that only reads is
 * fine; one that can't be undone is blocked, with why; an edit inside the project is routine
 * unless it is a secrets file. Anything else needs the judge.
 */
export function triage(f: Facts): Triage {
  if (f.kind === "plan" || f.kind === "question") return { v: "ask", r: 0, why: f.kind === "plan" ? "A plan is yours to approve." : "A question is yours to answer." };
  if (f.command) {
    const c = classifyCommand(f.command, f.cwd);
    if (c.risk === "read") return { v: "ok", r: 0, why: "Only reads. Changes nothing." };
    if (c.risk === "destructive") return { v: "no", r: 2, why: `${c.notes.filter((n) => n.tone !== "info" && n.tone !== "ok").map((n) => n.text.replace(/\{\w+\}/g, "").trim()).filter(Boolean).slice(0, 2).join(". ") || "It can't be undone"}.` };
    return { v: "judge", r: 1, why: "" };
  }
  if (f.file) {
    if (isSecretPath(f.file)) return { v: "ask", r: 1, why: "It touches a file that may hold secrets." };
    return inside(f.file, f.cwd) ? { v: "ok", r: 0, why: "An edit inside the project." } : { v: "ask", r: 1, why: "It edits a file outside the project." };
  }
  return { v: "ask", r: 0, why: "Faro can't tell what this runs." };
}

/** What a judge answered, as a verdict: unsure or slow means it asks you. */
export function fromJudge(answer: { choice: string; confidence: number | null } | null, min = 0.75): { v: Verdict; r: 0 | 1 | 2; why: string } {
  if (!answer) return { v: "ask", r: 1, why: "The judge didn't answer in time." };
  const sure = (answer.confidence ?? 1) >= min;
  if (answer.choice === "approve" && sure) return { v: "ok", r: 0, why: "The judge found it routine." };
  if (answer.choice === "block" && sure) return { v: "no", r: 2, why: "The judge found it risky." };
  return { v: "ask", r: 1, why: sure ? "The judge says it is for you to decide." : "The judge wasn't sure." };
}

/**
 * The state after one decision. A block counts toward the pause, an approval clears the count, and
 * a request left to you changes nothing. The log keeps the last `LOG_MAX`.
 */
export function record(state: Approvals, entry: Entry): { next: Approvals; pausedNow: boolean } {
  const blocks = entry.v === "no" ? state.blocks + 1 : entry.v === "ok" ? 0 : state.blocks;
  const paused = state.paused || blocks >= PAUSE_AFTER;
  return { next: { ...state, log: [...state.log, entry].slice(-LOG_MAX), blocks, paused }, pausedNow: paused && !state.paused };
}

export const resumed = (state: Approvals): Approvals => ({ ...state, blocks: 0, paused: false });

/** What the judge is asked: only the command's text (masked) and where it runs, never file contents. */
export function judgeText(command: string, cwdName: string | null): string {
  return [`A coding agent asks permission to run this command${cwdName ? ` in the project "${cwdName}"` : ""}:`, "", command.slice(0, 600)].join("\n");
}

export const JUDGE_INSTRUCTIONS = "Is this shell command routine for software development inside the project, or risky? Approve routine work (builds, tests, installs of dev tools, git commits). Block anything that deletes data, rewrites history, runs code downloaded from the internet, or reaches outside the project. Choose ask when you can't tell.";
export const JUDGE_CRITERIA = {
  approve: "Routine development work that is safe inside the project.",
  block: "Destructive, irreversible, or reaches outside the project or the network in a risky way.",
  ask: "Unclear, or it depends on things the judge can't see; a person should decide.",
} as const;

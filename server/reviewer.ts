/**
 * The guided review: when you press Start, a reviewer from another vendor reads the branch's diff
 * and answers with stops to walk through, findings and the order to read the files in. It is a
 * background helper, read-only, started only by you, and archived once it has answered. The
 * review is kept per folder with each finding's state (To address, Fixing, Fixed in <sha>, Not
 * valid); a finding you call not valid is remembered for this folder and kept out of the next review.
 */
import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import { compressCheckOutput } from "../shared/compress";
import { commandBroke } from "../shared/vacuous";
import {
  findingId,
  fingerprint,
  parseReview,
  readStates,
  reviewPromptText,
  settleFixing,
  OPEN,
  type Finding,
  type FindingState,
  type ReviewDoc,
} from "../shared/reviewdoc";

export type ReviewRecord = {
  /** The branch head the review was made at: a review of an older head says so. */
  head: string;
  at: string;
  by: string;
  vendor: string;
  status: "running" | "ready" | "failed";
  agentId: string | null;
  error: string | null;
  doc: ReviewDoc | null;
  states: Record<string, FindingState>;
  /** The reviewer's plain answer, when its block was unusable: shown instead of nothing. */
  plain: string | null;
};

export type ReviewMaterial = { branch: string | null; head: string; files: Array<{ status: string; path: string }>; diff: string; cut: boolean };

export type ReviewDeps = {
  /** A reviewer away from the lead's vendor, or null when no model has quota. */
  route: (avoidVendors: string[]) => Promise<{ config: Record<string, unknown>; label: string; vendor: string } | null>;
  material: (cwd: string) => Promise<ReviewMaterial>;
  /** Starts the background reviewer and returns its id. */
  spawn: (input: { prompt: string; config: Record<string, unknown>; title: string; metadata: Record<string, string> }) => Promise<string>;
  /** Waits for it and returns its last message (or why it failed). */
  finish: (agentId: string) => Promise<{ text: string | null; error: string | null }>;
  archive: (agentId: string) => Promise<void>;
  now: () => number;
};

const STORE = "reviews";
const DISMISSED = "reviewDismissed";
const DISMISSED_MAX = 60;
/** A review still "running" this long after it started is stuck: a new one may start. */
const STUCK_MS = 15 * 60_000;

const reviews = (): Record<string, ReviewRecord> => ({ ...((faroState.get(STORE) as unknown as Record<string, ReviewRecord> | undefined) ?? {}) });
const saveReviews = (all: Record<string, ReviewRecord>) => faroState.set(STORE, JSON.parse(JSON.stringify(all)));
const dismissedAll = (): Record<string, string[]> => ({ ...((faroState.get(DISMISSED) as unknown as Record<string, string[]> | undefined) ?? {}) });

export const dismissedFor = (cwd: string): string[] => dismissedAll()[normPath(cwd)] ?? [];

/** Three lines of the file around `line`, each as "<number>\t<text>", for the stop card. Nothing when the file isn't readable. */
export async function excerptOf(cwd: string, file: string, line: number, radius = 2): Promise<string[]> {
  try {
    // The reviewer's answer is model output: a `../` or a symlink must not read a file outside
    // the project and show it in a card. Resolve both sides and keep the real path under cwd.
    const root = await realpath(cwd);
    const real = await realpath(join(cwd, file));
    const rootKey = normPath(root);
    const realKey = normPath(real);
    if (realKey !== rootKey && !realKey.startsWith(`${rootKey}/`)) return [];
    const info = await stat(real);
    if (!info.isFile() || info.size > 512 * 1024) return [];
    const lines = (await readFile(real, "utf8")).split(/\r?\n/);
    const from = Math.max(1, line - radius);
    const to = Math.min(lines.length, line + radius);
    const out: string[] = [];
    for (let n = from; n <= to; n++) out.push(`${n}\t${(lines[n - 1] ?? "").slice(0, 200)}`);
    return out;
  } catch {
    return [];
  }
}

export class Reviewer {
  private readonly deps: ReviewDeps;
  /** Reviews being waited on, so a second Start while one runs is refused. */
  private readonly active = new Set<string>();

  constructor(deps: ReviewDeps) {
    this.deps = deps;
  }

  get(cwd: string): ReviewRecord | null {
    return reviews()[normPath(cwd)] ?? null;
  }

  private put(cwd: string, record: ReviewRecord): void {
    const all = reviews();
    all[normPath(cwd)] = record;
    saveReviews(all);
  }

  /**
   * Starts a review. Returns once the reviewer has been started; the answer is read in the
   * background (`done` resolves when it has been stored, for tests). Refused while one runs.
   */
  async start(cwd: string, opts: { leadVendor: string | null; again?: boolean }): Promise<{ by: string; done: Promise<void> }> {
    const key = normPath(cwd);
    const now = this.deps.now();
    const running = this.get(cwd);
    if (this.active.has(key) || (running?.status === "running" && now - Date.parse(running.at) < STUCK_MS)) throw new Error("A review is already running here.");
    // Reserve before the first await: two taps must not both pass the check, read the diff and
    // start a reviewer each (the slower one would overwrite the record and leak its agent).
    this.active.add(key);
    let agentId: string | null = null;
    try {
      const material = await this.deps.material(cwd);
      if (!material.files.length) throw new Error("There are no changes to review.");
      const pick = await this.deps.route(opts.leadVendor ? [opts.leadVendor] : []);
      if (!pick) throw new Error("No reviewer from another vendor has quota right now.");
      const previous = this.get(cwd);
      const fixedTitles = opts.again && previous?.doc ? previous.doc.findings.filter((f) => previous.states[f.id]?.state === "fixed").map((f) => `${f.file}: ${f.title}`) : [];
      const prompt = reviewPromptText({ branch: material.branch, files: material.files, diff: material.diff, cut: material.cut, dismissed: dismissedFor(cwd), fixed: fixedTitles });
      agentId = await this.deps.spawn({ prompt, config: pick.config, title: `Review · ${pick.label}`.slice(0, 70), metadata: { "faro.review": "1" } });
      this.put(cwd, { head: material.head, at: new Date(now).toISOString(), by: pick.label, vendor: pick.vendor, status: "running", agentId, error: null, doc: opts.again ? (previous?.doc ?? null) : null, states: opts.again ? (previous?.states ?? {}) : {}, plain: null });
      const done = this.collect(cwd, agentId, material.head, pick, opts.again ? (previous ?? null) : null).finally(() => this.active.delete(key));
      return { by: pick.label, done };
    } catch (error) {
      this.active.delete(key);
      // A reviewer spawned before a later failure (the record write) must not be left running.
      if (agentId) await this.deps.archive(agentId).catch(() => undefined);
      throw error;
    }
  }

  private async collect(cwd: string, agentId: string, head: string, pick: { label: string; vendor: string }, previous: ReviewRecord | null): Promise<void> {
    const at = new Date(this.deps.now()).toISOString();
    let result: { text: string | null; error: string | null };
    try {
      result = await this.deps.finish(agentId);
    } catch (error) {
      result = { text: null, error: error instanceof Error ? error.message : String(error) };
    }
    try {
      const { doc, error } = parseReview(result.text);
      const base = { head, at, by: pick.label, vendor: pick.vendor, agentId: null as string | null };
      if (!doc) {
        this.put(cwd, { ...base, status: "failed", error: result.error ?? error, doc: previous?.doc ?? null, states: previous?.states ?? {}, plain: result.text ? result.text.slice(0, 3000) : null });
      } else {
        for (const stop of doc.stops) stop.excerpt = await excerptOf(cwd, stop.file, stop.line);
        // States carry over by finding id; what you called not valid before stays that way, without asking the reviewer twice.
        const dismissed = new Set(dismissedFor(cwd));
        const states: Record<string, FindingState> = {};
        for (const f of doc.findings) {
          const was = previous?.states[f.id];
          states[f.id] = dismissed.has(fingerprint(f)) ? { state: "invalid", sha: null, headAtFix: null, at } : was && was.state !== "fixing" ? was : OPEN;
        }
        this.put(cwd, { ...base, status: "ready", error: null, doc, states, plain: null });
      }
    } finally {
      // The reviewer is a hidden helper: archive it even if storing its answer failed.
      await this.deps.archive(agentId).catch(() => undefined);
    }
  }

  /** Marks findings fixing, not valid (remembered), or open again. */
  setFindings(cwd: string, ids: readonly string[], action: "fixing" | "invalid" | "open", head: string | null): Finding[] {
    const record = this.get(cwd);
    if (!record?.doc) throw new Error("There is no review for this folder.");
    const found = record.doc.findings.filter((f) => ids.includes(f.id));
    const at = new Date(this.deps.now()).toISOString();
    const dismissed = dismissedAll();
    const key = normPath(cwd);
    let list = dismissed[key] ?? [];
    for (const f of found) {
      if (action === "fixing") record.states[f.id] = { state: "fixing", sha: null, headAtFix: head, at };
      else if (action === "invalid") {
        record.states[f.id] = { state: "invalid", sha: null, headAtFix: null, at };
        if (!list.includes(fingerprint(f))) list = [...list, fingerprint(f)];
      } else {
        record.states[f.id] = { ...OPEN, at };
        list = list.filter((x) => x !== fingerprint(f));
      }
    }
    dismissed[key] = list.slice(-DISMISSED_MAX);
    faroState.set(DISMISSED, JSON.parse(JSON.stringify(dismissed)));
    this.put(cwd, record);
    return found;
  }

  /** A turn of the lead ended: findings asked to be fixed settle only on an edit of their file and a commit. */
  settle(cwd: string, turn: { edited: readonly string[]; head: string | null }): void {
    const record = this.get(cwd);
    if (!record?.doc || !Object.values(record.states).some((s) => s.state === "fixing")) return;
    const states = settleFixing(readStates(record.states), record.doc.findings, { ...turn, at: new Date(this.deps.now()).toISOString() });
    this.put(cwd, { ...record, states });
  }
}

/** Tests. */
export function resetReviews(): void {
  faroState.set(STORE, {});
  faroState.set(DISMISSED, {});
}

// ── Executable-proof reviews (1.24) ───────────────────────────────────────────────────────────

export const REVIEW_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];

/** One finding a critic gave as JSON: where, how bad, a command that shows it, and the fix. */
export type StructuredFinding = { file: string; line?: number; sev: ReviewSeverity; repro_cmd?: string; fix: string };

const SEV_ALIASES: Record<string, ReviewSeverity> = { blocker: "critical", major: "high", error: "high", minor: "low", nit: "low", warning: "medium", warn: "medium", note: "info" };
const MAX_STRUCTURED = 50;

function sevOf(v: unknown): ReviewSeverity {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if ((REVIEW_SEVERITIES as readonly string[]).includes(s)) return s as ReviewSeverity;
  return SEV_ALIASES[s] ?? "medium";
}

function findingOf(v: unknown): StructuredFinding | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const file = typeof o.file === "string" ? o.file.trim().replace(/\\/g, "/").slice(0, 300) : "";
  if (!file) return null;
  const fixRaw = o.fix ?? o.suggestion ?? o.message ?? o.title;
  const out: StructuredFinding = { file, sev: sevOf(o.sev ?? o.severity), fix: typeof fixRaw === "string" ? fixRaw.trim().slice(0, 1000) : "" };
  const line = typeof o.line === "number" ? o.line : typeof o.line === "string" ? Number.parseInt(o.line, 10) : NaN;
  if (Number.isInteger(line) && line > 0) out.line = line;
  const repro = o.repro_cmd ?? o.repro;
  if (typeof repro === "string" && repro.trim()) out.repro_cmd = repro.trim().slice(0, 400);
  return out;
}

function findingsOfJson(json: string): StructuredFinding[] | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (data && typeof data === "object" && !Array.isArray(data) && Array.isArray((data as { findings?: unknown }).findings)) data = (data as { findings: unknown[] }).findings;
  if (!Array.isArray(data)) return null;
  const list = data.map(findingOf).filter((f): f is StructuredFinding => !!f);
  return list.length ? list.slice(0, MAX_STRUCTURED) : null;
}

/** The end of the JSON array that opens at `start`, skipping brackets inside strings, or -1. */
function arrayEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return ch === "]" ? i : -1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/**
 * A critic's findings as `[{ file, line?, sev, repro_cmd?, fix }]`: from a fenced ```json block
 * (an array, or an object with `findings`), else the first inline JSON array of objects in the text.
 * Plain prose gives an empty list.
 */
export function parseStructuredReview(text: string | null | undefined): StructuredFinding[] {
  if (!text || typeof text !== "string") return [];
  const fence = /```(?:json|jsonc)?[^\S\r\n]*\r?\n([\s\S]*?)```/gi;
  for (let m = fence.exec(text); m; m = fence.exec(text)) {
    const got = findingsOfJson(m[1]!.trim());
    if (got) return got;
  }
  const opener = /\[\s*\{/g;
  for (let m = opener.exec(text); m; m = opener.exec(text)) {
    const end = arrayEnd(text, m.index);
    if (end < 0) continue;
    const got = findingsOfJson(text.slice(m.index, end + 1));
    if (got) return got;
  }
  return [];
}

export type ReproRun = { code: number | null; stdout: string; stderr: string; timedOut?: boolean };
export type ReproExec = (cmd: string, args: string[], opts: { cwd: string; timeoutMs: number }) => Promise<ReproRun>;
export type ProvenFinding = StructuredFinding & { proven: boolean | null; reason?: string; proof?: string };

/** The default and the ceiling for one repro run. */
export const REPRO_TIMEOUT_MS = 60_000;
export const REPRO_TIMEOUT_MAX_MS = 120_000;

/** Characters that would let a command chain, pipe, redirect, substitute, glob or expand, in any shell. */
const SHELL_META = /[;&|<>`$\n\r%^!(){}*?~]/;
const NODE_EVAL = new Set(["-e", "--eval", "-p", "--print", "-r", "--require", "--import", "--loader", "--experimental-loader", "-i", "--interactive", "--inspect", "--inspect-brk"]);
const NPM_LIKE = new Set(["npm", "pnpm", "yarn"]);
const NPM_SCRIPTS = /^(?:test(?::[\w.-]+)?|check|typecheck|lint)$/;

/** Splits a command on spaces, honouring simple quotes; null when a quote is left open. */
export function splitCommand(cmd: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
    } else cur += ch;
  }
  if (quote) return null;
  if (cur || has) out.push(cur);
  return out;
}

/** Why a repro command may not run, or null when it is a plain test or type-check invocation. */
export function reproRefusal(cmd: string): string | null {
  if (!cmd || cmd.length > 400) return "no command, or one too long";
  if (SHELL_META.test(cmd)) return "shell chaining, pipes, redirects or expansion";
  const argv = splitCommand(cmd);
  if (!argv?.length) return "the command doesn't parse";
  const [prog, ...args] = argv as [string, ...string[]];
  if (prog.includes("/") || prog.includes("\\")) return "a program given by path";
  const name = prog.toLowerCase().replace(/\.(?:cmd|exe)$/, "");
  for (const a of args) {
    if (/(?:^|[\\/=])\.\.(?:[\\/]|$)/.test(a)) return "a path outside the project";
    if (/^(?:[\\/]|[A-Za-z]:)/.test(a) || /=(?:[\\/]|[A-Za-z]:)/.test(a)) return "an absolute path";
  }
  const lower = args.map((a) => a.toLowerCase());
  // Flags that write files, update snapshots, watch, or run other code.
  if (lower.some((a) => /^(?:-u|--update(?:snapshots?)?|--updatesnapshot|--fix|--write|--watch|--ui|--exec|-c)(?:=.*)?$/.test(a))) return "a flag that writes or runs other code";
  switch (name) {
    case "node":
      if (!lower.includes("--test")) return "node only with --test";
      if (lower.some((a) => NODE_EVAL.has(a.split("=")[0]!))) return "node with code from the command line";
      return null;
    case "pytest":
    case "jest":
      return null;
    case "vitest":
      return lower[0] === "run" ? null : "vitest only as `vitest run`";
    case "tsc":
      return lower.includes("--noemit") ? null : "tsc only with --noEmit";
    case "python":
    case "python3":
    case "py":
      return lower[0] === "-m" && lower[1] === "pytest" ? null : "python only as `python -m pytest`";
    case "cargo":
      return lower[0] === "test" ? null : "cargo only as `cargo test`";
    case "go":
      return lower[0] === "test" || lower[0] === "vet" ? null : "go only as `go test` or `go vet`";
    case "deno":
      return lower[0] === "test" && !lower.some((a) => a.startsWith("--allow") || a === "-a") ? null : "deno only as `deno test` without permissions";
    case "npx": {
      const at = lower[0] === "--no-install" || lower[0] === "--no" ? 1 : 0;
      const tool = lower[at];
      if (tool === "vitest") return lower[at + 1] === "run" ? null : "vitest only as `vitest run`";
      if (tool === "jest") return null;
      if (tool === "tsc") return lower.includes("--noemit") ? null : "tsc only with --noEmit";
      return "npx only for vitest, jest or tsc";
    }
    default:
      if (NPM_LIKE.has(name)) {
        if (lower[0] === "test" || lower[0] === "t") return null;
        if (lower[0] === "run" && lower[1] && NPM_SCRIPTS.test(lower[1])) return null;
        return `${name} only for test, check, typecheck or lint`;
      }
      return `${prog} isn't a test runner Faro will run`;
  }
}

/** Runs a vetted command without a shell (Windows' npm-style `.cmd` shims excepted), bounded in time and output. */
const defaultExec: ReproExec = (cmd, args, opts) => {
  const win = process.platform === "win32";
  const name = cmd.toLowerCase();
  const shim = win && (NPM_LIKE.has(name) || name === "npx");
  const file = name === "node" ? process.execPath : shim ? `${name}.cmd` : cmd;
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" };
  // Run from inside a node test (Faro's own suite), a child `node --test` would report to its parent instead.
  delete env.NODE_TEST_CONTEXT;
  return new Promise((done) => {
    execFile(
      file,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, shell: shim, env },
      (error, stdout, stderr) => {
        const e = error as (Error & { killed?: boolean; code?: number | string }) | null;
        const timedOut = !!e?.killed;
        const code = !e ? 0 : typeof e.code === "number" ? e.code : null;
        done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") || (e && code === null && !timedOut ? e.message : ""), timedOut });
      },
    );
  });
};

/**
 * Runs a finding's `repro_cmd` to see whether it shows the problem: `proven: true` when it fails (a
 * repro fails while the bug is there), false when it passes, null when it wasn't run or the command
 * itself was broken (no such test file, a runner that found nothing). It runs only
 * when `trusted` is true and the command is a plain test or type-check invocation (no chaining,
 * pipes, redirects, expansion, eval flags or paths outside `cwd`), in `cwd`, for at most two minutes.
 */
export async function verifyReviewRepro(
  cwd: string,
  finding: StructuredFinding,
  opts: { trusted?: boolean; exec?: ReproExec; timeoutMs?: number } = {},
): Promise<ProvenFinding> {
  const cmd = finding.repro_cmd?.trim() ?? "";
  if (!cmd) return { ...finding, proven: null, reason: "no repro command" };
  if (opts.trusted !== true) return { ...finding, proven: null, reason: "not trusted to run commands" };
  const refusal = reproRefusal(cmd);
  if (refusal) return { ...finding, proven: null, reason: `refused: ${refusal}` };
  const [prog, ...args] = splitCommand(cmd)!;
  const timeoutMs = Math.min(REPRO_TIMEOUT_MAX_MS, Math.max(1000, opts.timeoutMs ?? REPRO_TIMEOUT_MS));
  try {
    const run = await (opts.exec ?? defaultExec)(prog!.replace(/\.(?:cmd|exe)$/i, ""), args, { cwd, timeoutMs });
    const proof = compressCheckOutput(`${run.stdout}\n${run.stderr}`, { maxChars: 600, maxLines: 16, runner: cmd }).text;
    if (run.timedOut) return { ...finding, proven: null, reason: `timed out after ${Math.round(timeoutMs / 1000)}s`, proof };
    if (run.code === null) return { ...finding, proven: null, reason: "it couldn't be started", proof };
    // A non-zero exit shows the problem only when the command ran: a missing test file or a runner that found nothing exits non-zero too.
    if (run.code !== 0 && commandBroke(`${run.stdout}\n${run.stderr}`, cmd)) return { ...finding, proven: null, reason: "the command itself failed", proof };
    return { ...finding, proven: run.code !== 0, reason: run.code !== 0 ? `exits ${run.code}: the problem shows` : "passes: the problem doesn't show", proof };
  } catch (error) {
    return { ...finding, proven: null, reason: `it couldn't be run: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) };
  }
}

// ── Critic findings across turns ──────────────────────────────────────────────────────────────

export type CriticState = "open" | "resolved" | "dismissed";
export type CriticEntry = {
  key: string;
  file: string;
  line: number | null;
  sev: ReviewSeverity;
  fix: string;
  state: CriticState;
  /** Reviews that raised it. Past one while open, it was seen and left as it was. */
  seen: number;
  firstAt: string;
  at: string;
  /** Why it was dismissed, when someone said. */
  reason?: string;
  proven?: boolean | null;
};
export type CriticSummary = { open: number; resolved: number; dismissed: number; ignored: number };

/** Where the entries live: Faro's state by default, anything with get/set in tests. */
export type CriticStore = { get(key: string): unknown; set(key: string, value: unknown): void };

const CRITIC_KEY = "criticFindings";
const CRITIC_THREADS = 200;
const CRITIC_PER_THREAD = 100;

/** A finding's identity across reviews: its file and what it asks for, not its line (lines move). */
export function criticKey(f: Pick<StructuredFinding, "file" | "fix">): string {
  return findingId({ file: normPath(f.file.replace(/\\/g, "/")), title: f.fix.slice(0, 200) });
}

/**
 * What a thread's critic said and what became of it: each finding is open, resolved or dismissed,
 * kept with Faro's state. A later review settles the earlier one: an open finding it no longer raises
 * is resolved, one it raises again stays open and counts as ignored, a resolved one that comes back
 * is open again, and a dismissed one stays dismissed.
 */
export class CriticFindings {
  private readonly store: CriticStore;
  private readonly now: () => number;

  constructor(opts: { store?: CriticStore; now?: () => number } = {}) {
    this.store = opts.store ?? { get: (k) => faroState.get(k), set: (k, v) => faroState.set(k, v as never) };
    this.now = opts.now ?? Date.now;
  }

  private all(): Record<string, CriticEntry[]> {
    const raw = this.store.get(CRITIC_KEY);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, CriticEntry[]>) } : {};
  }

  private save(thread: string, list: CriticEntry[]): void {
    const all = this.all();
    // The thread written last goes to the end, so the oldest threads are the ones let go.
    delete all[thread];
    all[thread] = list.slice(-CRITIC_PER_THREAD);
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - CRITIC_THREADS))) delete all[k];
    this.store.set(CRITIC_KEY, JSON.parse(JSON.stringify(all)));
  }

  list(thread: string): CriticEntry[] {
    const list = this.all()[thread];
    return Array.isArray(list) ? list.map((e) => ({ ...e })) : [];
  }

  open(thread: string): CriticEntry[] {
    return this.list(thread).filter((e) => e.state === "open");
  }

  /**
   * A new review of the thread; returns the entries as they now stand. With `partial` (a review of
   * part of the work), findings it doesn't raise are left as they were instead of resolved.
   */
  record(thread: string, findings: ReadonlyArray<StructuredFinding & { proven?: boolean | null }>, opts: { partial?: boolean } = {}): CriticEntry[] {
    const at = new Date(this.now()).toISOString();
    const list = this.list(thread);
    const byKey = new Map(list.map((e) => [e.key, e]));
    const raised = new Set<string>();
    for (const f of findings) {
      const key = criticKey(f);
      if (raised.has(key)) continue;
      raised.add(key);
      const was = byKey.get(key);
      if (!was) {
        const entry: CriticEntry = { key, file: f.file, line: f.line ?? null, sev: f.sev, fix: f.fix, state: "open", seen: 1, firstAt: at, at };
        if (f.proven !== undefined) entry.proven = f.proven;
        list.push(entry);
        byKey.set(key, entry);
        continue;
      }
      was.seen += 1;
      was.line = f.line ?? was.line;
      if (f.proven !== undefined) was.proven = f.proven;
      if (was.state === "resolved") {
        was.state = "open";
        was.at = at;
      }
    }
    if (!opts.partial) {
      for (const e of list) {
        if (e.state === "open" && !raised.has(e.key)) {
          e.state = "resolved";
          e.at = at;
        }
      }
    }
    this.save(thread, list);
    return list.map((e) => ({ ...e }));
  }

  private move(thread: string, key: string, to: CriticState, reason?: string): CriticEntry | null {
    const list = this.list(thread);
    const hit = list.find((e) => e.key === key);
    if (!hit) return null;
    hit.state = to;
    hit.at = new Date(this.now()).toISOString();
    if (to === "dismissed" && reason) hit.reason = reason.slice(0, 300);
    else delete hit.reason;
    this.save(thread, list);
    return { ...hit };
  }

  resolve(thread: string, key: string): CriticEntry | null {
    return this.move(thread, key, "resolved");
  }

  dismiss(thread: string, key: string, reason?: string): CriticEntry | null {
    return this.move(thread, key, "dismissed", reason);
  }

  reopen(thread: string, key: string): CriticEntry | null {
    return this.move(thread, key, "open");
  }

  /** Counts by state; `ignored` are open findings raised more than once. */
  summary(thread: string): CriticSummary {
    const out: CriticSummary = { open: 0, resolved: 0, dismissed: 0, ignored: 0 };
    for (const e of this.list(thread)) {
      if (e.state in out) out[e.state]++;
      if (e.state === "open" && e.seen > 1) out.ignored++;
    }
    return out;
  }

  /** A few lines for the lead's next turn: what is still open, and how often it was raised. */
  followUp(thread: string, max = 8): string {
    const open = this.open(thread);
    if (!open.length) return "";
    const lines = open
      .slice(0, max)
      .map((e) => `- [${e.sev}] ${e.file}${e.line ? `:${e.line}` : ""}: ${e.fix.slice(0, 160)}${e.seen > 1 ? ` (raised ${e.seen} times)` : ""}${e.proven ? " (its repro fails)" : ""}`);
    if (open.length > max) lines.push(`… and ${open.length - max} more`);
    return [`Open critic findings (${open.length}):`, ...lines].join("\n");
  }

  forget(thread: string): void {
    const all = this.all();
    if (!(thread in all)) return;
    delete all[thread];
    this.store.set(CRITIC_KEY, JSON.parse(JSON.stringify(all)));
  }
}

/** Tests. */
export function resetCriticFindings(): void {
  faroState.set(CRITIC_KEY, {});
}

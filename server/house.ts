/**
 * House checks (Faro 1.17 D), read with git and nothing else: no model, no network. Your team's own pattern checks
 * (`checks` in the trusted .faro/config.json) run on the lines the branch adds: since it forked from the default
 * branch plus what isn't committed or tracked yet, read the way the hard checks read it. The answer is kept per
 * commit and per state of the folder, so a Changes tab that polls doesn't read again until something changes.
 *
 * Faro also keeps the review notes you send the lead (`faro-house.jsonl` in Faro's own folder: the last 200 per
 * repository and 4,000 in all, secrets masked) and notices when you've left the same kind of note several times,
 * on different days or in different threads: it offers to turn that into a rule for agents (and a check). Accepting
 * writes `.faro/config.json` and trusts it again; nothing is written without your tap.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { READ_ONLY_ROLES, type FaroValues } from "../shared/contracts";
import {
  DONE_PER_REPO,
  DONE_TOTAL,
  MAX_MESSAGE,
  MAX_NAME,
  MAX_NOTES_IN,
  NOTES_PER_REPO,
  NOTES_TOTAL,
  checkPattern,
  cleanNote,
  codeSpans,
  commonPaths,
  capNewest,
  dayOf,
  doneLine,
  groupFindings,
  houseLine,
  houseNote,
  noteLine,
  parseStore,
  runChecks,
  sameKey,
  sentenceOf,
  signatureOf,
  suggest,
  tellText,
  type HouseCheck,
  type HouseFinding,
  type NoteIn,
  type ProposedCheck,
  type StoredDone,
  type StoredNote,
  type Suggestion,
} from "../shared/house";
import { houseAccept, houseDismiss, houseNote as houseNoteRpc, houseRead, houseTell, type HouseView } from "../shared/house-contracts";
import { parseDiff, type FileDiff } from "../shared/hardchecks";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { writeFileAtomic } from "./atomic";
import { git, parseStatus } from "./git";
import { baseRef } from "./hardchecks";
import { repoTop } from "./lab";
import { projectConfig, type ProjectConfig } from "./project";
import { addRuleToConfig, ruleTarget } from "./repofiles";
import { fixDepsOf } from "./review-wire";
import { mainCheckout } from "./trust";

type Run = typeof git;
/** NUL, written as an escape so this file stays text. */
const NUL = "\u0000";
const TOLD_META = "faro.house.told";

/** A resolved file inside the resolved project folder: a symlinked parent can't point outside. */
const within = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

// ── The notes you wrote, kept ──────────────────────────────────────────────────────────────────

/**
 * Every review note Faro was sent, and which suggestions you answered. Loaded the first time something asks,
 * and written whole (to a temp file, then renamed over the file) after each change, so a crash leaves the old
 * file and never half of a new one. Until `enable` is called (tests) they are kept in memory only.
 */
export class HouseStore {
  private file: string | null = null;
  private notes: StoredNote[] = [];
  private done: StoredDone[] = [];
  private loading: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** A load already in flight must not restore the old file's notes after `enable`. */
  private generation = 0;

  /** Keep the notes in `file`. */
  enable(file: string | null): void {
    this.generation++;
    this.file = file;
    this.notes = [];
    this.done = [];
    this.loading = null;
  }

  get path(): string {
    return this.file ?? "";
  }

  private ready(): Promise<void> {
    if (!this.loading) this.loading = this.load();
    return this.loading;
  }

  private async load(): Promise<void> {
    if (!this.file) return;
    const generation = this.generation;
    let content = "";
    try {
      content = await readFile(this.file, "utf8");
    } catch {
      return;
    }
    if (generation !== this.generation) return;
    // Over the limits or hand edited: what is kept is what the limits allow.
    const parsed = parseStore(content);
    this.notes = capNewest(parsed.notes, NOTES_PER_REPO, NOTES_TOTAL);
    this.done = capNewest(parsed.done, DONE_PER_REPO, DONE_TOTAL);
  }

  /** The repository's notes, oldest first (at most 200). */
  async notesOf(repo: string): Promise<StoredNote[]> {
    await this.ready();
    return this.notes.filter((n) => n.repo === repo);
  }

  /** The keys of the suggestions you dismissed or accepted for this repository. */
  async doneKeys(repo: string): Promise<string[]> {
    await this.ready();
    return this.done.filter((d) => d.repo === repo).map((d) => d.key);
  }

  /** Waits for what is queued to reach the disk. */
  async flush(): Promise<void> {
    for (let last: Promise<void> | null = null; last !== this.writing; ) {
      last = this.writing;
      await last;
    }
  }

  private save(): void {
    const file = this.file;
    if (!file) return;
    const text = [...this.notes.map(noteLine), ...this.done.map(doneLine)].join("\n");
    this.writing = this.writing.then(() => writeFileAtomic(file, text ? `${text}\n` : "")).catch((error) => console.error("Faro: house notes:", error));
  }

  /** Keeps notes written in `thread` on `day`; a note already kept for that line, thread and day isn't kept twice. Returns how many were new. */
  async add(repo: string, incoming: readonly NoteIn[], ctx: { thread: string; day: string; at: string }): Promise<number> {
    const generation = this.generation;
    await this.ready();
    // `enable` changed the file while the old one was loading: this batch belongs nowhere.
    if (generation !== this.generation) return 0;
    const fresh: StoredNote[] = [];
    for (const n of incoming) {
      const same = (o: StoredNote) => o.repo === repo && o.path === n.path && o.line === n.line && o.note === n.note && o.thread === ctx.thread && o.day === ctx.day;
      if (this.notes.some(same) || fresh.some(same)) continue;
      fresh.push({ repo, path: n.path, line: n.line, note: n.note, excerpt: n.excerpt, thread: ctx.thread, day: ctx.day, at: ctx.at });
    }
    if (!fresh.length) return 0;
    this.notes = capNewest([...this.notes, ...fresh], NOTES_PER_REPO, NOTES_TOTAL);
    this.save();
    return fresh.length;
  }

  /** Remembers that a suggestion was dismissed or accepted, so it never comes back. */
  async markDone(repo: string, key: string, how: StoredDone["how"], at = new Date().toISOString()): Promise<void> {
    const generation = this.generation;
    await this.ready();
    if (generation !== this.generation) return;
    const k = redactSecrets(key).slice(0, 300);
    this.done = capNewest([...this.done.filter((d) => !(d.repo === repo && d.key === k)), { repo, key: k, how, at }], DONE_PER_REPO, DONE_TOTAL);
    this.save();
  }
}

export const houseStore = new HouseStore();

/** The repository a folder is in as notes are kept: its main checkout, so every worktree of a repository shares one history. Null outside a repository. */
export async function repoKeyOf(cwd: string): Promise<{ key: string; prefix: string } | null> {
  const at = await repoTop(cwd).catch(() => null);
  if (!at) return null;
  const main = await mainCheckout(at.top).catch(() => null);
  return { key: normPath(main ?? at.top), prefix: at.prefix };
}

// ── The lines a branch adds ────────────────────────────────────────────────────────────────────

const MAX_UNTRACKED = 60;
const MAX_UNTRACKED_BYTES = 200 * 1024;
const LOCK_NAMES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.lock"]);
const LOCKS = [...LOCK_NAMES].map((n) => `:(exclude)${n}`);

/** New files git doesn't track yet, as additions: a branch isn't clean just because nothing is added. */
async function untrackedDiffs(cwd: string, run: Run): Promise<FileDiff[]> {
  const raw = await run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]).catch(() => "");
  const out: FileDiff[] = [];
  const base = await realpath(cwd).catch(() => null);
  for (const path of raw.split(NUL).filter(Boolean).slice(0, MAX_UNTRACKED)) {
    if (LOCK_NAMES.has(path.split("/").pop() ?? "")) continue;
    try {
      const full = join(cwd, path);
      // lstat, not stat: an untracked symlink must not make Faro read what it points at.
      const info = await lstat(full);
      if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES) continue;
      const real = base ? await realpath(full).catch(() => null) : null;
      if (!base || !real || !within(base, real)) continue;
      const text = await readFile(real, "utf8");
      if (text.includes(NUL)) continue;
      const lines = text.split(/\r?\n/);
      if (lines[lines.length - 1] === "") lines.pop();
      const added = lines.map((t, i) => ({ line: i + 1, text: t }));
      out.push({ path: path.replace(/\\/g, "/"), from: null, status: "A", added, removed: [], blocks: [{ removed: [], added }] });
    } catch {
      // Unreadable: skip it.
    }
  }
  return out;
}

/**
 * The changes a PR from this branch would carry, as parsed diffs, with paths relative to the folder: since the branch
 * forked from the default branch (`baseRef`, as the hard checks read it), the working tree, and the new files git
 * doesn't track. Lock files aren't read.
 */
export async function addedLines(cwd: string, run: Run = git): Promise<FileDiff[]> {
  const base = await baseRef(cwd, run);
  const target = base ?? (await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null));
  // The prefixes are named so a git set to `diff.mnemonicPrefix` or `diff.noprefix` reads the same as any other.
  const text = target ? await run(cwd, ["diff", "--no-color", "--no-ext-diff", "--unified=0", "-M", "--relative", "--src-prefix=a/", "--dst-prefix=b/", target, "--", ".", ...LOCKS], { timeout: 20_000 }).catch(() => "") : "";
  const files = parseDiff(text);
  const seen = new Set(files.map((f) => f.path));
  return [...files, ...(await untrackedDiffs(cwd, run)).filter((f) => !seen.has(f.path))];
}

/** The line above an added line, read from the folder, for a `faro-allow:` that was there before the branch. Read only for lines that matched. */
function lineAbove(cwd: string): (path: string, line: number) => string | null {
  const files = new Map<string, string[] | null>();
  let base: string | null = null;
  try {
    base = realpathSync(cwd);
  } catch {
    // A folder that is gone reads nothing, as before.
  }
  return (path, line) => {
    let lines = files.get(path);
    if (lines === undefined) {
      try {
        const full = join(cwd, path);
        // A tracked symlink is a path, not permission to read outside the repository; nor may a
        // symlinked parent folder point elsewhere.
        const info = lstatSync(full);
        const real = info.isFile() && base ? realpathSync(full) : null;
        lines = !real || !base || !within(base, real) || info.size > 400 * 1024 ? null : readFileSync(real, "utf8").split(/\r?\n/);
      } catch {
        lines = null;
      }
      files.set(path, lines);
    }
    return lines?.[line - 1] ?? null;
  };
}

/**
 * A fingerprint of the folder's state: the commit, the branches the base is taken from (`baseRef` looks at these),
 * and what git lists as changed, each with its size and time. Cheap (git's own stat cache answers) and it changes
 * whenever a changed file is written to. Null when git can't say.
 */
async function fingerprint(cwd: string, run: Run): Promise<string | null> {
  const [at, head, refs, status] = await Promise.all([
    repoTop(cwd).catch(() => null),
    run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim(), () => ""),
    run(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]).catch(() => ""),
    // -uall lists the files inside a new untracked folder; -unormal lists only the folder, whose
    // mtime does not change when one of its files is edited.
    run(cwd, ["status", "--porcelain=v1", "-z", "-uall"], { timeout: 10_000 }).catch(() => null),
  ]);
  if (!at || status === null) return null;
  const hash = createHash("sha1").update(`${head}${NUL}${refs}${NUL}`);
  for (const e of parseStatus(status).entries.slice(0, 400)) {
    // `git status` in a subfolder lists paths relative to that folder; a repository with
    // status.relativePaths=false lists them from the top. Try both, never follow a symlink.
    const info = (await lstat(join(cwd, e.path)).catch(() => null)) ?? (await lstat(join(at.top, e.path)).catch(() => null));
    hash.update(`${e.code}${NUL}${e.path}${NUL}${info ? `${info.size}:${info.mtimeMs}` : "gone"}\n`);
  }
  return hash.digest("hex");
}

const CACHE_MAX = 30;
const cache = new Map<string, Promise<HouseFinding[]>>();

const checksId = (checks: readonly HouseCheck[]): string => createHash("sha1").update(JSON.stringify(checks)).digest("hex");

/**
 * The house checks' findings for the lines this branch adds. Kept per commit and per state of the folder (and per
 * set of checks), so asking again changes nothing until a file does. Never throws: a folder that isn't a repository,
 * or a git that fails, has none. `fresh` reads again.
 */
export async function houseFindings(cwd: string, checks: readonly HouseCheck[], opts: { run?: Run; fresh?: boolean } = {}): Promise<HouseFinding[]> {
  if (!checks.length || !isAbsolute(cwd)) return [];
  const run = opts.run ?? git;
  const compute = async (): Promise<HouseFinding[]> => runChecks(await addedLines(cwd, run), checks, { above: lineAbove(cwd) });
  try {
    const state = opts.fresh ? null : await fingerprint(cwd, run);
    const key = state ? `${normPath(cwd)}${NUL}${state}${NUL}${checksId(checks)}` : null;
    let pending = key ? cache.get(key) : undefined;
    if (key && pending) {
      // Most recently used goes last.
      cache.delete(key);
      cache.set(key, pending);
    } else {
      pending = compute();
      if (key) {
        cache.set(key, pending);
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
        // A failure isn't worth remembering.
        pending.catch(() => cache.delete(key));
      }
    }
    return await pending;
  } catch {
    return [];
  }
}

// ── What the card shows ────────────────────────────────────────────────────────────────────────

const OFF: Omit<HouseView, "at"> = { enabled: false, checks: [], groups: [], refused: [], suggestion: null, canAdd: { ok: false, why: null } };

/** The rule the notes suggest for this folder's repository, with the repository's key. */
export async function currentSuggestion(cwd: string, config: ProjectConfig | null, store: HouseStore = houseStore): Promise<{ repo: string; suggestion: Suggestion } | null> {
  const repo = await repoKeyOf(cwd);
  if (!repo) return null;
  const notes = await store.notesOf(repo.key);
  if (!notes.length) return null;
  const suggestion = suggest(notes, { done: await store.doneKeys(repo.key), rules: config?.rules ?? [], checks: config?.checks ?? [], prefix: repo.prefix });
  return suggestion ? { repo: repo.key, suggestion } : null;
}

/**
 * The card's answer: the findings by check, the checks, what the config refused, and the suggestion. Never throws.
 * `enabled` is Faro's setting; an untrusted config has no checks (it is not read), and a folder that isn't a repository has no findings.
 */
export async function readHouse(cwd: string, opts: { enabled?: boolean; store?: HouseStore; run?: Run; fresh?: boolean; now?: number } = {}): Promise<HouseView> {
  const at = new Date(opts.now ?? Date.now()).toISOString();
  if (opts.enabled === false) return { ...OFF, at };
  try {
    const config = isAbsolute(cwd) ? await projectConfig(cwd).catch(() => null) : null;
    const checks = config?.checks ?? [];
    const findings = await houseFindings(cwd, checks, { run: opts.run, fresh: opts.fresh });
    const found = isAbsolute(cwd) ? await currentSuggestion(cwd, config, opts.store).catch(() => null) : null;
    const target = found ? await ruleTarget(cwd).catch(() => null) : null;
    return {
      enabled: true,
      checks: checks.map((c) => ({ name: c.name, message: c.message, paths: c.paths, exclude: c.exclude })),
      groups: groupFindings(findings, checks),
      refused: (config?.refused ?? []).filter((r) => r.startsWith("checks")).slice(0, 40),
      suggestion: found?.suggestion ?? null,
      canAdd: target ? (target.ok ? { ok: true, why: null } : { ok: false, why: target.why }) : { ok: false, why: null },
      at,
    };
  } catch {
    return { ...OFF, enabled: true, at };
  }
}

// ── For Checked by Faro ────────────────────────────────────────────────────────────────────────

let evidenceOn: (() => Promise<boolean>) | null = null;

/**
 * "House checks: 2 found (No console.log in src: 2)" for the pull request's description, or null when no check is set,
 * the setting is off, or nothing was found. Read from the folder as it is now (kept per state of the folder), so it
 * is about the files the description is written for. Never throws.
 */
export async function houseEvidence(cwd: string, opts: { run?: Run; fresh?: boolean } = {}): Promise<string | null> {
  try {
    if (evidenceOn && !(await evidenceOn())) return null;
    const config = await projectConfig(cwd);
    if (!config?.checks.length) return null;
    return houseLine(await houseFindings(cwd, config.checks, opts));
  } catch {
    return null;
  }
}

// ── The note an agent gets ─────────────────────────────────────────────────────────────────────

/** Whether an agent opening like this gets the note: not a chat with no project, not a council seat or another read-only helper, not a quick look or an explore task. */
export function wantsHouseNote(a: { role: unknown; kind: string | null; plainChat: boolean }): boolean {
  if (a.plainChat) return false;
  if (typeof a.role === "string" && READ_ONLY_ROLES.has(a.role)) return false;
  return a.kind !== "explore" && a.kind !== "quick";
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => String(error instanceof Error ? error.message : error).split(/\r?\n/)[0]!.trim();

export type HouseDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
  /** Where the notes are kept: `faro-house.jsonl` in Faro's own folder. */
  file: string;
  /** For tests. */
  store?: HouseStore;
};

export type HouseWire = {
  /**
   * The one line for an agent opening in `cwd`: which house rules Faro checks its diff for (the trusted config's `checks`).
   * Null for a chat with no project, a folder that isn't a git project, or no checks. The caller checks the setting.
   */
  note(a: { cwd: string; role: unknown; kind: string | null; plainChat: boolean; checks: readonly HouseCheck[] | undefined }): Promise<string | null>;
  dispose(): void;
};

export function registerHouse(server: PluginServerContext, deps: HouseDeps): HouseWire {
  const store = deps.store ?? houseStore;
  if (!deps.store) store.enable(deps.file);
  const on = async (): Promise<boolean> => (await deps.values().catch(() => null))?.houseChecks !== false;
  evidenceOn = on;

  server.handle(houseRead, async ({ cwd }) => readHouse(cwd, { enabled: await on(), store }));

  // Fire and forget from the Changes tab when you send a review: the notes are kept to learn from, with the thread and the day.
  server.handle(houseNoteRpc, async ({ cwd, agentId, notes }) => {
    if (!(await on())) return { stored: 0 };
    const repo = await repoKeyOf(cwd);
    if (!repo) return { stored: 0 };
    const clean = notes.slice(0, MAX_NOTES_IN).map(cleanNote).filter((n): n is NoteIn => !!n);
    const now = new Date();
    return { stored: await store.add(repo.key, clean, { thread: agentId ?? "", day: dayOf(now), at: now.toISOString() }) };
  });

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and queue Fix uses. Built here
  // from a fresh read, never taken from the client; once for each list of findings.
  server.handle(houseTell, async ({ cwd, agentId }, { paseo }) => {
    if (!(await on())) return { ok: false, message: "House checks are turned off in Faro's settings.", queued: false };
    const send = fixDepsOf(paseo);
    try {
      const agent = await send.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      const config = await projectConfig(cwd).catch(() => null);
      const findings = config?.checks.length ? await houseFindings(cwd, config.checks, { fresh: true }) : [];
      const text = tellText(findings);
      if (!text) return { ok: false, message: "Nothing to send: no added line breaks a house rule.", queued: false };
      const sig = createHash("sha1").update(signatureOf(findings)).digest("hex").slice(0, 16);
      if (agent.metadata?.[TOLD_META] === sig) return { ok: true, queued: false, message: "The agent already has this list." };
      const mark = (): Promise<void> => paseo.agents.ref(agentId).setMetadata({ [TOLD_META]: sig } as never).then(() => undefined, () => undefined);
      const message = redactSecrets(text);
      if (!busy(agent.status)) {
        await send.send(agentId, message);
        await mark();
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await send.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await send.queue.add(agentId, message);
      await mark();
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });

  // The rule and the check are rebuilt here from the notes: the client sends only which suggestion and whether to add the check.
  server.handle(houseAccept, async ({ cwd, key, withCheck }) => {
    if (!(await on())) return { ok: false, message: "House checks are turned off in Faro's settings.", trusted: false };
    try {
      const config = await projectConfig(cwd).catch(() => null);
      const found = await currentSuggestion(cwd, config, store);
      if (!found || !sameKey(found.suggestion.key, key)) return { ok: false, message: "That suggestion has changed. Look at the card again.", trusted: false };
      const r = await addRuleToConfig(cwd, { rule: found.suggestion.rule, check: withCheck ? found.suggestion.check : null });
      if (r.ok) await store.markDone(found.repo, found.suggestion.key, "accepted");
      return { ok: r.ok, message: r.message, trusted: r.trusted };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't write .faro/config.json.", trusted: false };
    }
  });

  server.handle(houseDismiss, async ({ cwd, key }) => {
    if (!(await on())) return { ok: false };
    const repo = await repoKeyOf(cwd);
    if (!repo) return { ok: false };
    await store.markDone(repo.key, key.trim(), "dismissed");
    return { ok: true };
  });

  return {
    note: async ({ cwd, role, kind, plainChat, checks }) => {
      if (!checks?.length || !wantsHouseNote({ role, kind, plainChat })) return null;
      return (await repoTop(cwd).catch(() => null)) ? houseNote(checks) : null;
    },
    dispose() {
      evidenceOn = null;
    },
  };
}

/** Waits for the notes to reach the disk (tests). */
export async function houseIdle(): Promise<void> {
  await houseStore.flush();
}

/** Tests. */
export function resetHouse(): void {
  cache.clear();
}

// ── Faro 1.24, loop 3: lessons in memory become a House Check ──────────────────────────────────

export type LessonNote = { id?: string; text: string; kind?: string; files?: string[] };

export type HouseRuleCandidate = {
  /** Stable for the same pattern: `house-<slug>-<hash>`. */
  id: string;
  name: string;
  pattern: string;
  /** The files the notes named, once each (at most 12). */
  files: string[];
  reason: string;
  /** How many notes share the pattern. */
  count: number;
  /** The ids of those notes, when they had any. */
  notes: string[];
  /** Ready for `.faro/config.json` `checks` (and for `addToConfig`): `paths` are the folders the files share. */
  check: ProposedCheck;
};

/** Kinds that are lessons by what they are; any other note is one only when it reads like one. */
const LESSON_KINDS = new Set(["failure", "fail", "failed", "review", "lesson", "bug", "regression", "mistake", "gotcha", "fix", "note", "rule"]);
const LESSON_WORDS = /\b(?:fail(?:s|ed|ing|ure)?|broke(?:n)?|breaks?|bug|review(?:er)?|avoid|never|don'?t|do not|instead of|regress\w*|crash\w*|nunca|evita\w*|no uses|falla\w*|rompe\w*)\b/i;
/** Just before a span, these say it is what to write, not what to avoid. */
const USE_BEFORE = /\b(?:use|prefer|call|usa|utiliza|prefiere)\s+$/i;
/** ...unless it is "never use", "don't call", "no uses". */
const NOT_BEFORE = /\b(?:never|don'?t|do not|not|no|nunca)\s+(?:use|prefer|call|usa|uses|utiliza|prefiere)\s+$/i;
const saysUse = (before: string): boolean => USE_BEFORE.test(before) && !NOT_BEFORE.test(before);
const REGEX_SPAN = /^\/((?:\\.|[^/\\\n])+)\/([ims]*)$/;
const REGEX_WORD = /\b(?:regex|regexp|pattern|patr[oó]n)\s*:?\s*\/((?:\\.|[^/\\\n])+)\/([ims]*)/gi;
const DOTTED = /(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(\(\))?/g;
const CALLED = /(?<![\w$.])([A-Za-z_$][\w$]{2,})\(\)/g;
const PATH_LIKE = /^[\w./-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|md|json|ya?ml|toml|lock|txt)$/i;
const CANDIDATE_FILES = 12;

type Topic = { key: string; pattern: string; flags: string; shown: string; rank: number };

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** A symbol as a pattern: escaped, with a word boundary where it starts or ends with a word character. */
function symbolTopic(raw: string, rank: number): Topic | null {
  const shown = raw.trim().replace(/\(\s*\)$/, "()");
  if (shown.length < 3 || shown.length > 50 || PATH_LIKE.test(shown) || !/[A-Za-z0-9_$]/.test(shown) || /[\r\n`]/.test(shown)) return null;
  const body = shown.endsWith("()") ? shown.slice(0, -1) : shown;
  const pattern = `${/^\w/.test(body) ? "\\b" : ""}${escapeRe(body)}${/\w$/.test(body) ? "\\b" : ""}`;
  return { key: `sym:${body.toLowerCase().replace(/\s+/g, " ")}`, pattern, flags: "", shown, rank };
}

/** What a note says to avoid: regexes it gives, code spans, then dotted names and calls in its words. */
function topicsOf(text: string): Topic[] {
  const out = new Map<string, Topic>();
  const add = (t: Topic | null): void => {
    if (t && !out.has(t.key)) out.set(t.key, t);
  };
  const regex = (src: string, flags: string): Topic => ({ key: `re:${src}/${[...new Set(flags)].sort().join("")}`, pattern: src, flags: [...new Set(flags)].sort().join(""), shown: `/${src}/${flags}`, rank: 0 });
  for (const m of text.matchAll(REGEX_WORD)) add(regex(m[1]!, m[2] ?? ""));
  for (const span of codeSpans(text)) {
    const re = REGEX_SPAN.exec(span);
    if (re) {
      add(regex(re[1]!, re[2] ?? ""));
      continue;
    }
    const at = text.indexOf(`\`${span}`);
    if (at >= 0 && saysUse(text.slice(Math.max(0, at - 30), at))) continue;
    add(symbolTopic(span, 1));
  }
  const words = text.replace(/`[^`\n]*`/g, " ");
  for (const m of words.matchAll(DOTTED)) {
    if (saysUse(words.slice(Math.max(0, m.index - 30), m.index))) continue;
    add(symbolTopic(m[1]! + (m[2] ?? ""), 2));
  }
  for (const m of words.matchAll(CALLED)) {
    if (saysUse(words.slice(Math.max(0, m.index - 30), m.index))) continue;
    add(symbolTopic(`${m[1]!}()`, 2));
  }
  return [...out.values()];
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "rule";

const clipTo = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Loop 3: the House Check that repeated lessons ask for. Notes that read as failures or review findings are read
 * for what they say to avoid (a regex they give, a code span, a dotted name or a call); a topic two or more of them
 * share becomes a candidate check, the most shared first. Patterns go through the same guard every House Check
 * does (no ReDoS shapes, valid, never matching an empty line), and one that a rule in `existingRules` has already
 * (same id or same pattern) isn't offered again. Deterministic: the same notes always give the same candidate.
 */
export function suggestHouseRuleFromNotes(notes: readonly LessonNote[], existingRules: readonly { id?: string; pattern?: string }[] = []): HouseRuleCandidate | null {
  const takenIds = new Set(existingRules.map((r) => (typeof r?.id === "string" ? r.id.toLowerCase() : "")).filter(Boolean));
  const takenPatterns = new Set(existingRules.map((r) => (typeof r?.pattern === "string" ? r.pattern : "")).filter(Boolean));
  const groups = new Map<string, { topic: Topic; members: number[] }>();
  const lessons = notes.slice(0, 2000);
  lessons.forEach((n, i) => {
    const text = typeof n?.text === "string" ? n.text.slice(0, 4000) : "";
    if (!text.trim()) return;
    const kind = typeof n.kind === "string" ? n.kind.toLowerCase() : "";
    if (!(kind && LESSON_KINDS.has(kind)) && !LESSON_WORDS.test(text)) return;
    for (const topic of topicsOf(text)) {
      const g = groups.get(topic.key) ?? { topic, members: [] };
      g.topic = g.topic.rank <= topic.rank ? g.topic : topic;
      if (!g.members.includes(i)) g.members.push(i);
      groups.set(topic.key, g);
    }
  });
  const ranked = [...groups.values()]
    .filter((g) => g.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length || a.topic.rank - b.topic.rank || (a.topic.key < b.topic.key ? -1 : a.topic.key > b.topic.key ? 1 : 0));
  for (const { topic, members } of ranked) {
    if (!checkPattern(topic.pattern, topic.flags).ok) continue;
    // A proposed check (`addToConfig`) carries no flags: a regex that needs them isn't proposed as one.
    if (topic.flags) continue;
    if (takenPatterns.has(topic.pattern) || takenPatterns.has(escapeRe(topic.shown))) continue;
    const id = `house-${slug(topic.shown)}-${createHash("sha1").update(`${topic.pattern}/${topic.flags}`).digest("hex").slice(0, 6)}`;
    if (takenIds.has(id)) continue;
    const name = clipTo(`Avoid ${topic.shown}`, MAX_NAME);
    const files: string[] = [];
    for (const i of members) {
      for (const f of lessons[i]!.files ?? []) {
        const clean = typeof f === "string" ? f.replace(/\\/g, "/").replace(/^\.\//, "").trim() : "";
        if (clean && !clean.startsWith("/") && !/^[A-Za-z]:/.test(clean) && !clean.split("/").includes("..") && !files.includes(clean)) files.push(clean);
      }
    }
    const first = lessons[members[0]!]!.text;
    const reason = clipTo(`${members.length} notes: ${sentenceOf(first, MAX_MESSAGE)}`, MAX_MESSAGE);
    const ids = members.map((i) => lessons[i]!.id).filter((v): v is string => typeof v === "string" && !!v);
    const shownFiles = files.slice(0, CANDIDATE_FILES);
    return { id, name, pattern: topic.pattern, files: shownFiles, reason, count: members.length, notes: ids, check: { name, pattern: topic.pattern, paths: commonPaths(files), message: reason } };
  }
  return null;
}

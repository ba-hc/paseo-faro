/**
 * Shell commands in answers, and running them. When a turn ends with an answer that has shell code
 * blocks, a card under it lists the commands; a tap on Run starts one in a terminal in the agent's
 * own folder, where Paseo shows it (and the capsule above the composer lists it). Nothing runs
 * without that tap, a command that can't be undone needs a press and hold, and the command is
 * shown in full: it comes from model text, so Faro never runs it on its own.
 */
import { posix, win32 } from "node:path";
import type { PaseoApi } from "./paseo";
import { COMMANDS_KIND, type FaroValues } from "../shared/contracts";
import { classifyCommand } from "../shared/interrupt";
import { exitCodeOf, outputOf, runnable, shellCommands, withExit } from "../shared/blocks";
import { lastLines } from "../shared/capsule";
import { readFile, readdir } from "node:fs/promises";
import { partnersOf, type CoIndex } from "../shared/cochange";
import { estimateTokens } from "../shared/token-pack";
import { readCoHistory } from "./cochange";
import { projectPath } from "./context-tool";
import { latestFragile } from "./fragile";

type Entry = { item: { type: string; text?: string }; turnId?: string | null };

/** This turn's final answer, or null when a newer turn already started. */
async function finalAnswer(paseo: PaseoApi, agentId: string, turnId: string | null): Promise<string | null> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const entries = (page.entries as Entry[]).filter((e) => !turnId || e.turnId === undefined || e.turnId === turnId);
  const last = [...entries].reverse().find((e) => e.item.type === "assistant_message" && !!e.item.text?.trim());
  return last?.item.text?.trim() ?? null;
}

/** The card's data for an answer: each command with how risky it is. Empty when there is nothing to offer. */
export function commandsFor(answer: string, cwd: string | null) {
  return shellCommands(answer)
    .filter((c) => runnable(c.command))
    .map((c) => {
      const r = classifyCommand(c.command, cwd);
      return { command: c.command, risk: r.risk, notes: r.notes.slice(0, 6).map((n) => ({ text: n.text, tone: n.tone, ...(n.vars ? { vars: n.vars } : {}) })) };
    });
}

/** From `agent.turn.after` when the turn completed: a card under the answer if it offers commands. */
export async function offerCommands(
  paseo: PaseoApi,
  agent: { id: string; cwd?: string | null; background?: boolean },
  turnId: string | null,
  values: FaroValues | null,
): Promise<boolean> {
  if (agent.background || !values?.runBlocks) return false;
  const answer = await finalAnswer(paseo, agent.id, turnId);
  if (!answer) return false;
  const commands = commandsFor(answer, agent.cwd ?? null);
  if (!commands.length) return false;
  await paseo.agents.ref(agent.id).timeline.append({ type: "plugin", id: `cmds-${turnId ?? Date.now().toString(36)}`, kind: COMMANDS_KIND, version: 1, data: { commands } });
  return true;
}

const short = (command: string) => {
  const flat = command.replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 39)}…` : flat;
};

export type RunDeps = { windows: boolean };

export function createRuns(deps: RunDeps = { windows: process.platform === "win32" }) {
  return {
    /** Starts `command` in a terminal in the agent's folder and types it. Returns the terminal. */
    async start(paseo: PaseoApi, input: { agentId: string; command: string; held?: boolean }): Promise<{ terminalId: string; name: string }> {
      const command = input.command.trim();
      if (!runnable(command)) throw new Error("That command can't be run from here.");
      const handle = paseo.agents.ref(input.agentId);
      await handle.refresh();
      const snap = handle.current();
      if (!snap) throw new Error("Agent not found.");
      // The folder is judged by the rules of the system the terminal runs on.
      const isAbsolute = deps.windows ? win32.isAbsolute : posix.isAbsolute;
      if (!snap.workspaceId || !snap.cwd || !isAbsolute(snap.cwd)) throw new Error("This agent has no folder to run in.");
      const risk = classifyCommand(command, snap.cwd).risk;
      if (risk === "destructive" && !input.held) throw new Error("That one can't be undone: press and hold to run it.");
      const name = `Faro · ${short(command)}`;
      const terminal = await paseo.workspaces.ref(snap.workspaceId).terminals.create({ cwd: snap.cwd, name });
      // A terminal wants Enter as a carriage return, on every shell.
      terminal.write(`${withExit(command, deps.windows).replace(/\r?\n/g, "\r")}\r`);
      return { terminalId: terminal.id, name };
    },

    /** The terminal's latest lines and, once the command ended, its exit code. */
    async read(paseo: PaseoApi, input: { terminalId: string; command: string }): Promise<{ lines: string[]; exit: number | null; alive: boolean }> {
      let screen: string;
      try {
        const cap = await paseo.terminals.ref(input.terminalId).capture({ start: -120, stripAnsi: true });
        screen = cap.lines.join("\n");
      } catch {
        return { lines: [], exit: null, alive: false };
      }
      return { lines: lastLines(outputOf(screen, input.command).split("\n"), 14, 200), exit: exitCodeOf(screen), alive: true };
    },
  };
}

export const runs = createRuns();

// ── 1.24 Zero-exploration context capsule ─────────────────────────────────────────────────────────
//
// `buildCapsule`: the files an agent most likely needs for a query (or a few seed files), each with a
// compact outline of what it exports, plus the project notes about them. Local only: git's co-change
// history and file list when there is one, a bounded walk of the folder when there isn't, a lexical
// (BM25) read of the likeliest files and regex outlines. No model, no network, no timestamps, and a
// stable order, so the same question at the same commit gives byte-identical text (prompt-cache friendly).

/** Default and hard ceiling for the capsule's size, in estimated tokens. */
export const CAPSULE_TOKENS = 2000;
export const CAPSULE_TOKENS_MAX = 8000;
/** At most this many files are outlined. */
export const CAPSULE_FILES = 8;
const SYMBOLS_PER_FILE = 24;
/** Files whose text is read for the lexical score, and the largest one read. */
const CONTENT_POOL = 240;
const CONTENT_MAX_BYTES = 200_000;
/** The folder walk for when git can't list the files. */
const WALK_MAX = 4000;
const WALK_DEPTH = 8;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "vendor", "__pycache__", "venv"]);
const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|c|h|cc|cpp|hpp|swift|scala|vue|svelte|sql|sh|md|json|ya?ml|toml|css|scss|html)$/i;
const NOISE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|poetry\.lock)$|\.min\.[jc]ss?$|\.bundle\.js$|\.map$/i;
const STOP = new Set(["the", "and", "for", "with", "from", "this", "that", "into", "what", "when", "where", "which", "how", "why", "are", "was", "does", "use", "uses", "file", "files", "code"]);

export type CapsuleSymbol = { kind: string; name: string; line: number; sig: string };
export type CapsuleFile = { path: string; score: number; reasons: string[]; symbols: CapsuleSymbol[] };
export type CapsuleNote = { text: string; files?: string[] };
export type CapsuleInput = { cwd: string; query?: string; files?: string[]; maxTokens?: number; memoryNotes?: CapsuleNote[] };
export type Capsule = { text: string; tokens: number; files: CapsuleFile[]; notes: string[]; git: boolean; skipped: string[] };

const splitWords = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));

/** Words of a query or a name: camelCase and snake_case split, lower-cased, short and common words dropped. Sorted, unique. */
export function termsOf(text: string): string[] {
  return [...new Set(splitWords(text))].sort();
}

type OutlineRule = { test: RegExp; re: RegExp };
/** Group 1 is the kind, group 2 the name. */
const OUTLINE: OutlineRule[] = [
  {
    test: /\.(?:[cm]?[jt]sx?|vue|svelte)$/i,
    re: /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|const|let|var|enum|namespace)\s+([A-Za-z_$][\w$]*)/,
  },
  { test: /\.py$/i, re: /^(?:async\s+)?(def|class)\s+([A-Za-z]\w*)/ },
  { test: /\.go$/i, re: /^(func|type)\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/ },
  { test: /\.rs$/i, re: /^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(fn|struct|enum|trait|type|const|mod)\s+(\w+)/ },
  { test: /\.(?:java|kt|cs|scala|swift)$/i, re: /^\s*(?:public|export|open)\s+(?:[\w<>]+\s+)*?(class|interface|enum|record|struct|fun|func|object|trait)\s+(\w+)/ },
];

/** The exported functions, classes, types, interfaces and consts of a file, by regex (no parser): one line each, in file order. */
export function outlineOf(path: string, text: string, max = SYMBOLS_PER_FILE): CapsuleSymbol[] {
  const rule = OUTLINE.find((r) => r.test.test(path));
  if (!rule) return [];
  const out: CapsuleSymbol[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const m = lines[i]!.match(rule.re);
    if (!m) continue;
    const name = m[2]!;
    if (name.startsWith("_")) continue; // private by convention
    const sig = lines[i]!.trim().replace(/\s*[{=]\s*$/, "").replace(/\s+/g, " ");
    out.push({ kind: m[1]!.replace("*", ""), name, line: i + 1, sig: sig.length > 140 ? `${sig.slice(0, 139)}…` : sig });
  }
  return out;
}

/** Relative import specifiers of a file, resolved against its folder (as written, extension or not). */
function importsOf(path: string, text: string): string[] {
  const dir = posix.dirname(path);
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)["'](\.{1,2}\/[^"']+)["']/gm)) {
    out.add(posix.normalize(posix.join(dir, m[1]!)));
  }
  return [...out];
}

const cmpPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const round = (n: number) => Math.round(n * 100) / 100;
const inFolder = (cwd: string, rel: string) => (rel ? `${cwd.replace(/[\\/]+$/, "")}/${rel}` : cwd);

/** A bounded walk of the folder, in name order, for when git can't list it. */
async function walkFiles(cwd: string): Promise<string[]> {
  const out: string[] = [];
  const queue: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  while (queue.length && out.length < WALK_MAX) {
    const { rel, depth } = queue.shift()!;
    let names: Array<{ name: string; dir: boolean; file: boolean }>;
    try {
      names = (await readdir(inFolder(cwd, rel), { withFileTypes: true })).map((e) => ({ name: String(e.name), dir: e.isDirectory(), file: e.isFile() }));
    } catch {
      continue;
    }
    names.sort((a, b) => cmpPath(a.name, b.name));
    for (const e of names) {
      if (e.name.startsWith(".")) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.dir) {
        if (depth < WALK_DEPTH && !SKIP_DIRS.has(e.name)) queue.push({ rel: child, depth: depth + 1 });
      } else if (e.file) out.push(child);
      if (out.length >= WALK_MAX) break;
    }
  }
  return out;
}

/** Term frequencies of a text, by the same word split as queries. */
function termsCount(text: string): { tf: Map<string, number>; total: number } {
  const tf = new Map<string, number>();
  const words = splitWords(text);
  for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
  return { tf, total: words.length };
}

/**
 * The capsule for a query and/or seed files. Never throws: a folder that isn't a repository is
 * walked, an empty one gives a one-line capsule. Seed paths outside the folder are skipped (listed in
 * `skipped`). The text's estimated tokens never exceed `maxTokens` (default 2,000).
 */
export async function buildCapsule(input: CapsuleInput): Promise<Capsule> {
  const cwd = input.cwd;
  const maxTokens = Math.max(32, Math.min(CAPSULE_TOKENS_MAX, Math.floor(Number(input.maxTokens) || CAPSULE_TOKENS)));
  const query = (input.query ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const terms = termsOf(query);
  const skipped: string[] = [];
  const seeds: string[] = [];
  for (const raw of input.files ?? []) {
    const rel = typeof raw === "string" ? projectPath(raw, cwd) : null;
    if (!rel) skipped.push(String(raw).slice(0, 200));
    else if (!seeds.includes(rel)) seeds.push(rel);
  }
  seeds.sort(cmpPath);

  let index: CoIndex | null = null;
  let listed: string[] | null = null;
  try {
    const history = await readCoHistory(cwd);
    if (history) {
      index = history.index;
      listed = history.tracked;
    }
  } catch {
    // Not a repository: walked below.
  }
  const fromGit = !!listed;
  const all = (listed ?? (await walkFiles(cwd).catch(() => [] as string[]))).filter((p) => SOURCE.test(p) && !NOISE.test(p)).sort(cmpPath);
  const known = new Set([...all, ...seeds]);

  const score = new Map<string, number>();
  const reasons = new Map<string, Set<string>>();
  const add = (path: string, n: number, why: string) => {
    if (!known.has(path) || !(n > 0)) return;
    score.set(path, (score.get(path) ?? 0) + n);
    let set = reasons.get(path);
    if (!set) reasons.set(path, (set = new Set()));
    set.add(why);
  };

  // 1. Paths: a query word in the file's own name counts most, anywhere in its path less.
  if (terms.length) {
    for (const path of all) {
      const base = termsOf(posix.basename(path).replace(/\.[^.]+$/, ""));
      const whole = path.toLowerCase();
      let s = 0;
      for (const t of terms) s += base.includes(t) ? 3 : whole.includes(t) ? 1.5 : 0;
      add(path, s, "name");
    }
  }
  // 2. Seeds, their co-change partners and their folder.
  for (const seed of seeds) {
    add(seed, 10, "seed");
    if (index) for (const p of partnersOf(index, seed, { max: 8, minCommits: 2, minShare: 0.3 })) add(p.partner, 4 * (p.n / Math.max(1, p.of)), "co-change");
    const dir = posix.dirname(seed);
    for (const path of all) if (path !== seed && posix.dirname(path) === dir) add(path, 0.5, "same folder");
  }

  // 3. Text: BM25 over the likeliest files, then the rest in path order up to the pool's size.
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || cmpPath(a[0], b[0])).map(([p]) => p);
  const pool = [...new Set([...seeds, ...ranked, ...(terms.length ? all : [])])].slice(0, CONTENT_POOL);
  const read = await Promise.all(
    pool.map(async (path): Promise<string | null> => {
      try {
        const buf = await readFile(inFolder(cwd, path));
        return buf.length <= CONTENT_MAX_BYTES && !buf.subarray(0, 4096).includes(0) ? buf.toString("utf8") : null;
      } catch {
        return null; // gone or unreadable: scored by name only
      }
    }),
  );
  const texts = new Map<string, string>();
  pool.forEach((path, i) => {
    const text = read[i];
    if (typeof text === "string") texts.set(path, text);
  });
  const outlines = new Map<string, CapsuleSymbol[]>();
  for (const [path, text] of texts) outlines.set(path, outlineOf(path, text));
  if (terms.length && texts.size) {
    const docs = [...texts].map(([path, text]) => ({ path, words: termsCount(text) }));
    const avg = docs.reduce((n, d) => n + d.words.total, 0) / Math.max(1, docs.length);
    for (const t of terms) {
      const df = docs.filter((d) => d.words.tf.has(t)).length;
      if (!df) continue;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      for (const d of docs) {
        const tf = d.words.tf.get(t) ?? 0;
        if (tf) add(d.path, 2 * idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (d.words.total / Math.max(1, avg))))), "text");
      }
    }
    // A query word in an exported symbol's name is the strongest text signal.
    for (const [path, symbols] of outlines) {
      const hits = symbols.filter((s) => termsOf(s.name).some((w) => terms.includes(w))).length;
      add(path, Math.min(6, 2 * hits), "symbol");
    }
  }
  // 4. Imports: what a seed imports, and what imports a seed.
  if (seeds.length) {
    const strip = (p: string) => p.replace(/\.(?:[cm]?[jt]sx?|py)$/i, "").replace(/\/index$/, "");
    const seedKeys = new Set(seeds.map(strip));
    const byKey = new Map<string, string>();
    for (const path of all) if (!byKey.has(strip(path))) byKey.set(strip(path), path);
    for (const seed of seeds) {
      const text = texts.get(seed);
      for (const spec of text ? importsOf(seed, text) : []) {
        const hit = byKey.get(strip(spec));
        if (hit && hit !== seed) add(hit, 3, "imported by seed");
      }
    }
    for (const [path, text] of texts) {
      if (!seeds.includes(path) && importsOf(path, text).some((spec) => seedKeys.has(strip(spec)))) add(path, 2, "imports seed");
    }
  }
  // 5. Files that broke often here, from what is already kept (no git call, no wait).
  if (score.size) {
    try {
      for (const f of latestFragile(cwd, [...score.keys()])?.files ?? []) {
        const rel = projectPath(f.path, cwd);
        if (rel) add(rel, f.level === "fragile" ? 1 : 0.5, "fragile");
      }
    } catch {
      // No fragile history kept: no boost.
    }
  }

  const files: CapsuleFile[] = [...score.entries()]
    .map(([path, s]) => ({ path, score: round(s) }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || cmpPath(a.path, b.path))
    .slice(0, CAPSULE_FILES)
    .map((f) => ({ ...f, reasons: [...(reasons.get(f.path) ?? [])].sort(), symbols: outlines.get(f.path) ?? [] }));

  // Notes about these files, or about the query's words.
  const topSet = new Set(files.map((f) => f.path));
  const notes = (input.memoryNotes ?? [])
    .map((n) => {
      const flat = String(n?.text ?? "").replace(/\s+/g, " ").trim();
      const on = (n?.files ?? []).map((f) => (typeof f === "string" ? projectPath(f, cwd) : null)).filter((f): f is string => !!f && topSet.has(f));
      const words = termsOf(flat);
      const rank = new Set(on).size * 10 + terms.filter((t) => words.includes(t)).length;
      return { text: flat.length > 240 ? `${flat.slice(0, 239)}…` : flat, files: [...new Set(on)].sort(cmpPath), rank };
    })
    .filter((n) => n.text && n.rank > 0)
    .sort((a, b) => b.rank - a.rank || cmpPath(a.text, b.text))
    .filter((n, i, list) => list.findIndex((m) => m.text === n.text) === i)
    .slice(0, 5)
    .map((n) => (n.files.length ? `[${n.files.join(", ")}] ${n.text}` : n.text));

  // The text, grown a line at a time while the whole still fits.
  const lines: string[] = ["## Faro capsule"];
  if (query) lines.push(`Query: ${query}`);
  if (seeds.length) lines.push(`Seeds: ${seeds.join(", ")}`);
  if (!files.length) lines.push(all.length ? "No file matched." : "No source files found in this folder.");
  const fits = (extra: string) => estimateTokens(`${lines.join("\n")}\n${extra}`).tokens <= maxTokens;
  const shown: CapsuleFile[] = [];
  let full = false;
  for (const f of files) {
    const head = `### ${f.path} (${f.reasons.join(", ")})`;
    if (!fits(head)) break;
    lines.push(head);
    const kept: CapsuleSymbol[] = [];
    for (const s of f.symbols) {
      const line = `- L${s.line} ${s.sig}`;
      if (!fits(line)) {
        full = true;
        break;
      }
      lines.push(line);
      kept.push(s);
    }
    shown.push({ ...f, symbols: kept });
    if (full) break;
  }
  const shownNotes: string[] = [];
  if (notes.length && fits("### Notes")) {
    lines.push("### Notes");
    for (const n of notes) {
      if (!fits(`- ${n}`)) break;
      lines.push(`- ${n}`);
      shownNotes.push(n);
    }
    if (!shownNotes.length) lines.pop();
  }
  // The guarantee holds for the whole text, whatever the estimate of its parts.
  while (lines.length > 1 && estimateTokens(lines.join("\n")).tokens > maxTokens) lines.pop();
  const text = estimateTokens(lines.join("\n")).tokens <= maxTokens ? lines.join("\n") : "";
  return { text, tokens: estimateTokens(text).tokens, files: shown, notes: shownNotes, git: fromGit, skipped };
}

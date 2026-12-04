/**
 * `.faro/config.json`: optional per-repo settings, read from the project with no model call.
 *
 *   {
 *     "check": "pnpm typecheck",            // per-turn check (beats .faro/check and package.json)
 *     "fullCheck": "pnpm test && pnpm e2e", // before a PR
 *     "rules": ["Never use WooCommerce; Next.js + Supabase.", "Don't touch main."],
 *     "checks": [{ "name": "No console.log in src", "pattern": "console\\.log\\(", "paths": ["src/**"], "message": "Use log() from src/log.ts" }],
 *     "route": { "overrides": { "ui": "claude/claude-opus-*" }, "workhorses": ["claude/claude-sonnet-*"] },
 *     "snippets": [{ "label": "Release notes", "text": "Write release notes for…", "steer": false }],
 *     "worktree": { "copyFiles": [".env.local"], "setup": "pnpm install --prefer-offline", "teardown": "docker compose down", "ports": true },
 *     "hooks": { "onTurnAfter": "pnpm gen:types", "onVerifyFail": "…", "onCouncilDone": "…", "onArenaDone": "…", "onLimit": "…", "webhook": "https://…" },
 *     "preview": { "url": "http://localhost:$FARO_PORT", "capture": "npx playwright screenshot --full-page $FARO_URL $FARO_OUT" },
 *     "coverage": { "command": "npx --no-install vitest run --coverage --coverage.reporter=lcov", "report": "coverage/lcov.info" },
 *     "problems": ["npx --no-install tsc --noEmit --pretty false", "npx --no-install eslint -f json src"],
 *     "boot": { "command": "pnpm dev", "url": "http://localhost:$PORT/", "ready": "ready in", "seconds": 60, "paths": ["/", "/api/health"] },
 *     "size": { "command": "pnpm build", "dirs": ["dist"] },
 *     "bench": { "command": "go test -bench=. ./...", "rounds": 5, "minChange": 5 }
 *   }
 *
 * Every field is optional and anything malformed is dropped, never thrown: a typo in a repo file
 * must not stop an agent from opening.
 */
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { readBoot, type BootConfig } from "../shared/boot";
import { readChecks, type HouseCheck } from "../shared/house";
import { readSize, type SizeConfig } from "../shared/size";
import { readBench, type BenchConfig } from "../shared/bench";
import { DEFAULT_REPORT as DEFAULT_COVERAGE_REPORT } from "../shared/coverage";
import { safeCommand, trustState } from "./trust";

export type ProjectSnippet = { label: string; text: string; steer: boolean };
/** What a new worktree of this repo needs before an agent can run it. */
export type WorktreeSetup = { copyFiles: string[]; setup: string | null; teardown: string | null; ports: boolean };
export const HOOK_EVENTS = ["onTurnAfter", "onVerifyFail", "onCouncilDone", "onArenaDone", "onLimit"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export type ProjectHooks = Partial<Record<HookEvent, string>> & { webhook?: string };
/** How to look at a UI change: the dev server's address and a command that saves a screenshot. */
export type PreviewConfig = { url: string; capture: string };
/**
 * The command "Lines no test ran" runs in a throwaway copy, and the report it leaves (LCOV or Go's
 * cover profile), relative to the folder it runs in.
 */
export type CoverageConfig = { command: string; report: string };
/** The most commands "New problems" runs from a config, each on the old code and on yours. */
export const MAX_PROBLEM_COMMANDS = 4;
export type { BootConfig, SizeConfig, BenchConfig };
export type ProjectConfig = {
  check: string | null;
  fullCheck: string | null;
  rules: string[];
  route: { overrides: Record<string, string>; workhorses: string[] | null };
  snippets: ProjectSnippet[];
  worktree: WorktreeSetup | null;
  hooks: ProjectHooks;
  preview: PreviewConfig | null;
  coverage: CoverageConfig | null;
  /** Type checkers and linters "New problems" runs in throwaway copies (up to 4), instead of the ones Faro finds in the repo. */
  problems: string[];
  /** How "Does it start?" starts the app in a throwaway copy, and the loopback address and pages it asks (shared/boot.ts). */
  boot: BootConfig | null;
  /** How "Build size" builds the project in throwaway copies, and up to 4 folders inside the repo the build writes (none: Faro finds them). */
  size: SizeConfig | null;
  /** How "Faster or slower" times the benchmarks in throwaway copies, how many rounds (3 to 15) and what counts as a change, in percent. Refused whole when a number is out of range. */
  bench: BenchConfig | null;
  /** House checks: patterns Faro looks for in the lines a branch adds (shared/house.ts). Entries it won't run are in `refused` as `checks[1].pattern`. */
  checks: HouseCheck[];
  /** Commands left out because they aren't one safe line (`worktree.setup`, `hooks.onLimit`…). */
  refused: string[];
};

/** A path inside the repo: relative, no "..", no drive letter. Exported for tests. */
export function insideRepo(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return !!p && !p.startsWith("/") && !/^[a-zA-Z]:/.test(p) && !p.split("/").includes("..") && !p.includes("\0");
}

/** An http(s) URL, or null. */
function url(v: unknown): string | null {
  const s = str(v, 500);
  return s && /^https?:\/\/[^\s]+$/.test(s) ? s : null;
}

export const CONFIG_FILE = ".faro/config.json";
/** Where a coverage command's report is when the config names none: where vitest, jest and c8 put theirs. */
const MAX_BYTES = 64 * 1024;
const cache = new Map<string, { mtimeMs: number; size: number; value: ProjectConfig | null }>();

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/**
 * A command the config would run: one line of at most 400 characters, no backticks or control
 * characters, the rule `safeCommand` applies before anything runs. Anything else is refused and
 * named in `refused`, never cut: a cut command is a different command, and the cut one is what
 * you'd trust and Faro would run.
 */
function command(v: unknown, field: string, refused: string[]): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const line = safeCommand(v);
  if (!line) refused.push(field);
  return line;
}

/** The config from raw JSON text; null when it isn't an object. Exported for tests. */
export function parseProjectConfig(raw: string): ProjectConfig | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const refused: string[] = [];
  const rules = Array.isArray(d.rules) ? d.rules.map((r) => str(r, 400)).filter((r): r is string => !!r).slice(0, 20) : [];
  const route = d.route && typeof d.route === "object" ? (d.route as Record<string, unknown>) : {};
  const overrides: Record<string, string> = {};
  if (route.overrides && typeof route.overrides === "object") {
    for (const [k, v] of Object.entries(route.overrides as Record<string, unknown>)) {
      const value = str(v, 120);
      if (value && /^[a-z]+$/.test(k)) overrides[k] = value;
    }
  }
  const workhorses = Array.isArray(route.workhorses)
    ? route.workhorses.map((w) => str(w, 120)).filter((w): w is string => !!w).slice(0, 8)
    : null;
  const snippets = Array.isArray(d.snippets)
    ? d.snippets
        .map((s) => {
          if (!s || typeof s !== "object") return null;
          const o = s as Record<string, unknown>;
          const label = str(o.label, 60);
          const text = str(o.text, 4000);
          return label && text ? { label, text, steer: o.steer === true } : null;
        })
        .filter((s): s is ProjectSnippet => !!s)
        .slice(0, 20)
    : [];
  const wt = d.worktree && typeof d.worktree === "object" ? (d.worktree as Record<string, unknown>) : null;
  const worktree: WorktreeSetup | null = wt
    ? {
        copyFiles: Array.isArray(wt.copyFiles) ? wt.copyFiles.map((f) => str(f, 200)).filter((f): f is string => !!f && insideRepo(f)).slice(0, 30) : [],
        setup: command(wt.setup, "worktree.setup", refused),
        teardown: command(wt.teardown, "worktree.teardown", refused),
        ports: wt.ports === true,
      }
    : null;
  const rawHooks = d.hooks && typeof d.hooks === "object" ? (d.hooks as Record<string, unknown>) : {};
  const hooks: ProjectHooks = {};
  for (const name of HOOK_EVENTS) {
    const line = command(rawHooks[name], `hooks.${name}`, refused);
    if (line) hooks[name] = line;
  }
  const webhook = url(rawHooks.webhook);
  if (webhook) hooks.webhook = webhook;
  const pv = d.preview && typeof d.preview === "object" ? (d.preview as Record<string, unknown>) : null;
  const previewUrl = pv ? str(pv.url, 300) : null;
  const capture = pv ? command(pv.capture, "preview.capture", refused) : null;
  const cov = d.coverage && typeof d.coverage === "object" && !Array.isArray(d.coverage) ? (d.coverage as Record<string, unknown>) : null;
  const covCommand = cov ? command(cov.command, "coverage.command", refused) : null;
  // A report path that leaves the folder, or is cut short, is refused, not mended: it would read something the file didn't name.
  const named = cov && cov.report !== undefined ? (typeof cov.report === "string" ? cov.report.trim().replace(/\\/g, "/") : "") : DEFAULT_COVERAGE_REPORT;
  const covReport = named.length > 0 && named.length <= 200 && insideRepo(named) ? named : null;
  if (covCommand && !covReport) refused.push("coverage.report");
  // Each is one safe line or refused whole; a fifth is ignored, not run.
  const problems: string[] = [];
  if (Array.isArray(d.problems)) {
    d.problems.forEach((entry, i) => {
      const line = command(entry, `problems[${i}]`, refused);
      if (line && !problems.includes(line) && problems.length < MAX_PROBLEM_COMMANDS) problems.push(line);
    });
  }
  // An address off this computer, a command that isn't one safe line or a pattern that is too long is refused whole, never mended.
  const bt = d.boot && typeof d.boot === "object" && !Array.isArray(d.boot) ? (d.boot as Record<string, unknown>) : null;
  const boot = bt ? readBoot(bt, command(bt.command, "boot.command", refused), refused) : null;
  // The same for the build: one safe line, and folders inside the repo (at most 4) or none of it.
  const sz = d.size && typeof d.size === "object" && !Array.isArray(d.size) ? (d.size as Record<string, unknown>) : null;
  const size = sz ? readSize(sz, command(sz.command, "size.command", refused), refused) : null;
  // The same for the benchmarks: one safe line, 3 to 15 rounds and a limit of 1 to 50 %, or none of it.
  const bn = d.bench && typeof d.bench === "object" && !Array.isArray(d.bench) ? (d.bench as Record<string, unknown>) : null;
  const bench = bn ? readBench(bn, command(bn.command, "bench.command", refused), refused) : null;
  return {
    worktree: worktree && (worktree.copyFiles.length || worktree.setup || worktree.teardown || worktree.ports) ? worktree : null,
    hooks,
    preview: previewUrl && capture ? { url: previewUrl, capture } : null,
    coverage: covCommand && covReport ? { command: covCommand, report: covReport } : null,
    problems,
    boot,
    size,
    bench,
    check: command(d.check, "check", refused),
    fullCheck: command(d.fullCheck, "fullCheck", refused),
    rules,
    // A pattern that could run away on a long line, a bad glob or flag is refused whole, never mended (shared/house.ts).
    checks: readChecks(d.checks, refused),
    route: { overrides, workhorses: workhorses?.length ? workhorses : null },
    snippets,
    refused,
  };
}

/**
 * The project's `.faro/config.json` once you trusted it (see trust.ts). Null when absent or not
 * trusted: an untrusted repo's rules, routes and snippets are ignored, not half-applied.
 */
export async function projectConfig(cwd: string): Promise<ProjectConfig | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  // One read decides trust and is what gets parsed: no cache keyed on size or mtime in between.
  const state = await trustState(cwd);
  if (!state.trusted) return null;
  const body = state.files.find((f) => f.name === CONFIG_FILE)?.body;
  if (!body) return null;
  const digest = createHash("sha256").update(body).digest("hex");
  const hit = parsed.get(digest);
  if (hit !== undefined) return hit;
  let value: ProjectConfig | null = null;
  try {
    value = parseProjectConfig(body.toString("utf8"));
  } catch {
    value = null;
  }
  parsed.set(digest, value);
  if (parsed.size > 200) parsed.delete(parsed.keys().next().value as string);
  return value;
}

/** Parsed configs by the SHA-256 of their bytes: the same content parses the same. */
const parsed = new Map<string, ProjectConfig | null>();

/** The file as written, trusted or not. For Doctor and the trust card only. */
export async function readProjectConfig(cwd: string): Promise<ProjectConfig | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const path = join(cwd, CONFIG_FILE);
  let info;
  try {
    info = await stat(path);
  } catch {
    cache.delete(cwd);
    return null;
  }
  if (!info.isFile() || info.size > MAX_BYTES) return null;
  const hit = cache.get(cwd);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.value;
  let value: ProjectConfig | null = null;
  try {
    value = parseProjectConfig(await readFile(path, "utf8"));
  } catch {
    value = null;
  }
  cache.set(cwd, { mtimeMs: info.mtimeMs, size: info.size, value });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return value;
}

/** The system prompt section with the repo's own rules. */
export function rulesNote(rules: string[]): string {
  return rules.length ? ["## Repo rules (from .faro/config.json)", ...rules.map((r) => `- ${r}`)].join("\n") : "";
}

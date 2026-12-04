/**
 * Engineering-rigor capabilities (Faro 1.25, after pstack's interrogate, blast-radius and create-verification-skill skills), run only when
 * you ask: nothing here is in an always-on prompt or a lead's tool list, so a normal lead pays 0 Turn-1 tokens for them.
 *
 * - Interrogate: adversarial findings on the working diff. A finding counts only with an executable command and the output that proves
 *   it; style nits and unproven claims are dropped (and counted), and findings that share a root cause are merged across vendors.
 * - Blast radius: which boundaries a grep can't see the change crosses (wire contracts, types, WASM/FFI, the sidecar, hooks, config, UI),
 *   the one fact it is safe because of, and how strong the proof is (1 asserted … 5 live repro).
 * - Verify setup: how to launch, check, drive, collect evidence from and clean up the app, written to `.faro/verify.md`.
 *
 * Pure: no `node:*`, no server or client code. The daemon side is `server/interrogate.ts`, `server/blast-radius.ts`, `server/verify-setup.ts`.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// ── Proof levels ──────────────────────────────────────────────────────────────────────────────

export type ProofLevel = 1 | 2 | 3 | 4 | 5;

export const PROOF_LABELS: Readonly<Record<ProofLevel, string>> = {
  1: "Asserted",
  2: "Line-cited",
  3: "Path-walked",
  4: "Executed proof",
  5: "Live repro",
};

/** The strongest level the evidence supports: a live repro beats an executed proof beats a walked path beats a cited line. */
export function gradeProof(e: { cited?: boolean; walked?: boolean; executed?: boolean; live?: boolean }): ProofLevel {
  if (e.live) return 5;
  if (e.executed) return 4;
  if (e.walked) return 3;
  if (e.cited) return 2;
  return 1;
}

// ── Interrogate ───────────────────────────────────────────────────────────────────────────────

export type InterrogateFinding = {
  id: string;
  title: string;
  vendor: string;
  command: string;
  expected: string;
  observed: string;
  verified: boolean;
  rootCauseKey: string;
  files?: string[];
};

export type InterrogateReport = {
  cwd: string;
  ranAt: number;
  intent: string;
  vendors: string[];
  findings: InterrogateFinding[];
  droppedCount: number;
  droppedReasons: string[];
};

/** Titles that name taste, not a defect: they never make the report, however they are phrased. */
const STYLE = /\b(?:nit|nitpick|style|stylistic|naming|rename|formatting|format|whitespace|indent(?:ation)?|typo|cosmetic|readability|consider|prefer|could be (?:cleaner|simpler)|lint(?:ing)? warning)\b/i;

export function isStyleFinding(f: Pick<InterrogateFinding, "title">): boolean {
  return STYLE.test(f.title);
}

const MAX_REASONS = 20;

/** "claude, openai" from two vendors, in first-seen order, without repeats or blanks. */
function joinVendors(a: string, b: string): string {
  const all = [...a.split(","), ...b.split(",")].map((v) => v.trim()).filter(Boolean);
  return [...new Set(all)].join(", ");
}

/**
 * The findings worth your time: each has a non-empty executable command and observed output that proves it (`verified`). Style nits and
 * unproven claims are dropped, counted and said why (at most 20 reasons). Findings that share a `rootCauseKey` (case and spacing folded)
 * become one, with every vendor that found it and the files of all of them.
 */
export function mergeInterrogateFindings(candidates: readonly InterrogateFinding[]): { findings: InterrogateFinding[]; vendors: string[]; droppedCount: number; droppedReasons: string[] } {
  const reasons: string[] = [];
  let dropped = 0;
  const drop = (f: InterrogateFinding, why: string): void => {
    dropped++;
    if (reasons.length < MAX_REASONS) reasons.push(`${(f.title || f.id || "untitled").slice(0, 120)}: ${why}`);
  };
  const byRoot = new Map<string, InterrogateFinding>();
  for (const f of candidates) {
    if (!f || typeof f !== "object") continue;
    if (isStyleFinding(f)) {
      drop(f, "style, not a defect");
      continue;
    }
    if (!f.command?.trim()) {
      drop(f, "no command to reproduce it");
      continue;
    }
    if (!f.observed?.trim() || f.verified !== true) {
      drop(f, "no observed proof");
      continue;
    }
    const key = (f.rootCauseKey || f.title).trim().toLowerCase().replace(/\s+/g, " ");
    const kept = byRoot.get(key);
    if (!kept) {
      byRoot.set(key, { ...f, vendor: f.vendor.trim(), ...(f.files ? { files: [...new Set(f.files)] } : {}) });
      continue;
    }
    kept.vendor = joinVendors(kept.vendor, f.vendor);
    if (f.files?.length) kept.files = [...new Set([...(kept.files ?? []), ...f.files])];
  }
  const findings = [...byRoot.values()];
  const vendors = [...new Set(findings.flatMap((f) => f.vendor.split(",").map((v) => v.trim()).filter(Boolean)))];
  return { findings, vendors, droppedCount: dropped, droppedReasons: reasons };
}

/**
 * Whether a re-run proves the finding: the command failed (non-zero, or timed out), or what it printed doesn't contain what the finding
 * says it should have. A run that exits 0 and prints the expected text disproves it.
 */
export function proofHolds(run: { code: number | null; output: string; timedOut?: boolean }, expected: string): boolean {
  if (run.timedOut) return true;
  if (run.code !== 0) return true;
  const want = expected.trim();
  return want.length > 0 && !run.output.includes(want);
}

/** Commands a proof may run: read-only tools and the repository's own test and build runners. No chaining, redirects or substitution. */
const PROOF_HEADS = new Set(["git", "node", "npm", "npm.cmd", "npx", "npx.cmd", "pnpm", "yarn", "bun", "deno", "tsc", "cargo", "go", "python", "python3", "pytest", "rg", "grep", "findstr", "cat", "type", "ls", "dir", "test", "jq", "curl"]);
const GIT_READS = new Set(["diff", "log", "show", "status", "grep", "ls-files", "rev-parse", "blame", "cat-file", "ls-tree"]);

export function isSafeProofCommand(command: string): boolean {
  const line = command.trim();
  // eslint-disable-next-line no-control-regex
  if (!line || line.length > 400 || /[`\u0000-\u001f\u007f]/.test(line)) return false;
  if (/[;&|<>]|\$\(/.test(line)) return false;
  const words = line.split(/\s+/);
  const head = (words[0] ?? "").toLowerCase();
  if (!PROOF_HEADS.has(head)) return false;
  if (head === "git" && !GIT_READS.has(words[1] ?? "")) return false;
  // curl only reads, and only from this machine.
  if (head === "curl" && !words.slice(1).some((w) => /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/.test(w))) return false;
  if (head === "curl" && words.some((w) => /^-(?:X|d|F|T|o|O)$|^--(?:data|form|upload-file|output|request)/.test(w))) return false;
  return true;
}

/**
 * The prompt a read-only adversary gets: the intent and the diff, and the one answer format that is kept. Findings must name a command
 * that proves them, so the daemon can re-run it before anything reaches you.
 */
export function interrogatePrompt(intent: string, diff: string): string {
  return [
    "You are an adversarial reviewer. Find real defects in this change: wrong results, crashes, broken contracts, data loss, security holes.",
    "Never report style, naming or taste. Every finding must be provable by ONE read-only shell command run at the repository root.",
    `Intent of the change: ${intent || "(not given)"}`,
    "Answer with JSON only, an array (max 8) of:",
    '{"title": string, "command": string, "expected": string (what a correct build prints), "observed": string (what it prints now), "rootCauseKey": string (short slug of the cause), "files": string[]}',
    "Diff:",
    diff,
  ].join("\n");
}

/** Findings from an adversary's answer: the first JSON array in it, each entry checked and cut to size. Never throws. */
export function parseInterrogateAnswer(text: string | null, vendor: string, prefix = "f"): InterrogateFinding[] {
  if (!text) return [];
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
  const out: InterrogateFinding[] = [];
  for (const [i, item] of raw.slice(0, 8).entries()) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const title = str(o.title, 200);
    if (!title) continue;
    out.push({
      id: `${prefix}${i + 1}`,
      title,
      vendor,
      command: str(o.command, 400),
      expected: str(o.expected, 2000),
      observed: str(o.observed, 2000),
      // An adversary's word is not proof: the daemon sets this after it re-runs the command.
      verified: false,
      rootCauseKey: str(o.rootCauseKey, 120) || title.toLowerCase(),
      ...(Array.isArray(o.files) ? { files: o.files.filter((p): p is string => typeof p === "string").slice(0, 20).map((p) => p.slice(0, 400)) } : {}),
    });
  }
  return out;
}

// ── Blast radius ──────────────────────────────────────────────────────────────────────────────

export type BlastBoundary = "wire" | "type" | "ffi-wasm" | "sidecar" | "hook" | "config" | "ui";

export type BlastRisk = {
  title: string;
  location: string;
  boundary: BlastBoundary;
  likelihood: "low" | "medium" | "high";
  impact: "low" | "medium" | "high";
  checkCommand?: string;
};

export type BlastRadiusReport = {
  cwd: string;
  ranAt: number;
  safeBecause: string;
  proofLevel: ProofLevel;
  proofCommand?: string;
  proofOutput?: string;
  boundariesChecked: string[];
  risks: BlastRisk[];
  cleared: string[];
};

export const BLAST_BOUNDARIES: readonly BlastBoundary[] = ["wire", "type", "ffi-wasm", "sidecar", "hook", "config", "ui"];

/** Which boundary a changed path sits on, or null for ordinary code a grep (and the typecheck) already follows. */
export function boundaryOf(path: string): BlastBoundary | null {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (/(^|\/)(native|faro-core)\//.test(p) || /\.(wasm|rs)$/.test(p) || base === "Cargo.toml" || /(^|\/)wasm\.ts$/.test(p)) return "ffi-wasm";
  if (/(^|\/)server\/native\.ts$/.test(p) || /sidecar/i.test(p)) return "sidecar";
  if (/(^|\/)shared\/.*(contracts?|rpc)[^/]*\.ts$/.test(p) || /\.(proto|graphql|gql)$/.test(p) || /openapi|swagger/i.test(base)) return "wire";
  if (/(^|\/)server\/hooks\//.test(p) || /(^|\/)\.husky\//.test(p) || /(^|\/)hooks?\.(ts|js|mjs)$/.test(p)) return "hook";
  if (base === "package.json" || base === "tsconfig.json" || base === "paseo-plugin.json" || /(^|\/)scripts\//.test(p) || /(^|\/)\.github\/workflows\//.test(p) || /\.(ya?ml|toml)$/.test(base) || /^\.env/.test(base)) return "config";
  if (/(^|\/)client\//.test(p) || /\.(tsx|jsx|css|scss|html|vue|svelte)$/.test(p)) return "ui";
  if (/(^|\/)shared\//.test(p) || /\.d\.ts$/.test(p) || /(^|\/)types?\.ts$/.test(p)) return "type";
  return null;
}

const RISK_TEXT: Readonly<Record<BlastBoundary, { title: string; likelihood: BlastRisk["likelihood"]; impact: BlastRisk["impact"] }>> = {
  wire: { title: "RPC/contract schema changed: the other side of the wire may still send or expect the old shape", likelihood: "medium", impact: "high" },
  type: { title: "Shared types changed: every importer on both sides of the layer must still agree", likelihood: "medium", impact: "medium" },
  "ffi-wasm": { title: "WASM/FFI boundary changed: the JS fallback and the native build must keep the same answers", likelihood: "medium", impact: "high" },
  sidecar: { title: "Sidecar wire changed: JSON lines between the daemon and the native process must keep their shape", likelihood: "medium", impact: "high" },
  hook: { title: "Lifecycle hook changed: it runs on every agent and every turn, outside the code that calls it", likelihood: "medium", impact: "high" },
  config: { title: "Config or scripts changed: build, CI and install read these, and no import points at them", likelihood: "low", impact: "high" },
  ui: { title: "UI/chrome changed: layout and styles are only checked by looking at them", likelihood: "medium", impact: "low" },
};

/** The risks a set of changed paths carries, one per boundary (its first few files as the location, each as `cite` writes it: `path:line`). */
export function blastRisksOf(paths: readonly string[], checkCommand?: string, cite: (path: string) => string = (p) => p): { risks: BlastRisk[]; touched: BlastBoundary[] } {
  const by = new Map<BlastBoundary, string[]>();
  for (const p of paths) {
    const b = boundaryOf(p);
    if (!b) continue;
    by.set(b, [...(by.get(b) ?? []), cite(p)]);
  }
  const touched = BLAST_BOUNDARIES.filter((b) => by.has(b));
  const risks = touched.map((b) => {
    const files = by.get(b)!;
    return { ...RISK_TEXT[b], boundary: b, location: (files.slice(0, 3).join(", ") + (files.length > 3 ? ` (+${files.length - 3})` : "")).slice(0, 1200), ...(checkCommand ? { checkCommand } : {}) };
  });
  return { risks, touched };
}

/**
 * The one fact the change is safe because of: an executed check when there is one, else the absence of any boundary, else nothing yet.
 */
export function inferSafeBecause(input: { touched: readonly BlastBoundary[]; changed: number; proofOk: boolean | null; proofCommand?: string }): string {
  if (input.changed === 0) return "Nothing changed: there is no diff to break anything.";
  if (input.proofOk && input.proofCommand) {
    return input.touched.length
      ? `\`${input.proofCommand}\` passes with the change across ${input.touched.join(", ")} boundaries.`
      : `\`${input.proofCommand}\` passes and the change crosses no boundary a grep can't follow.`;
  }
  if (!input.touched.length) return "The change stays inside ordinary code: every caller is reachable by grep and the typecheck.";
  if (input.proofOk === false) return "Not safe yet: the proof command failed.";
  return `Not proven yet: it crosses ${input.touched.join(", ")} boundaries and no check has run.`;
}

// ── Verify setup ──────────────────────────────────────────────────────────────────────────────

export type VerifySurface = "web" | "cli" | "desktop" | "api" | "library";

export type VerifyFeature = { name: string; entry: string; assertState: string };

export type VerifyPlan = {
  cwd: string;
  generatedAt: number;
  appName: string;
  surface: VerifySurface;
  launch: string;
  doctor: string;
  drive: string;
  evidence: string;
  cleanup: string;
  features: VerifyFeature[];
  markdown: string;
};

/** The sections every `.faro/verify.md` has, in order. */
export const VERIFY_SECTIONS = ["Launch", "Doctor", "Drive", "Evidence", "Cleanup", "Feature Map"] as const;

/** `.faro/verify.md`: how to launch the app, check it is healthy, drive it, keep the evidence and clean up, and the features worth driving. */
export function renderVerifyMarkdown(plan: Omit<VerifyPlan, "markdown">): string {
  const block = (text: string): string => ["```sh", text.trim() || "# (none found)", "```"].join("\n");
  const features = plan.features.length
    ? ["| Feature | Entry | Assert |", "| --- | --- | --- |", ...plan.features.map((f) => `| ${cell(f.name)} | \`${cell(f.entry)}\` | ${cell(f.assertState)} |`)].join("\n")
    : "_No feature found yet: add the flows you check by hand._";
  return [
    `# Verify ${plan.appName}`,
    "",
    `Surface: **${plan.surface}**. Generated by Faro on ${new Date(plan.generatedAt).toISOString().slice(0, 10)}; edit freely, Faro only reads it.`,
    "",
    "## Launch",
    block(plan.launch),
    "",
    "## Doctor",
    block(plan.doctor),
    "",
    "## Drive",
    block(plan.drive),
    "",
    "## Evidence",
    plan.evidence.trim() || "_Nothing yet._",
    "",
    "## Cleanup",
    block(plan.cleanup),
    "",
    "## Feature Map",
    features,
    "",
  ].join("\n");
}

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 200);

/** What the daemon found in the repository: the facts `inferVerifyPlan` decides from. */
export type VerifyFacts = {
  cwd: string;
  name: string | null;
  scripts: Record<string, string>;
  deps: string[];
  bin: boolean;
  main: string | null;
  files: string[];
  check: string | null;
  runner: "npm" | "pnpm" | "yarn" | "bun";
};

const has = (facts: VerifyFacts, re: RegExp): boolean => facts.files.some((f) => re.test(f));
const dep = (facts: VerifyFacts, ...names: string[]): boolean => names.some((n) => facts.deps.includes(n));

export function inferSurface(facts: VerifyFacts): VerifySurface {
  if (dep(facts, "electron", "@tauri-apps/api", "@tauri-apps/cli") || has(facts, /(^|\/)src-tauri\//)) return "desktop";
  if (has(facts, /(^|\/)paseo-plugin\.json$/) || has(facts, /(^|\/)client\//) || dep(facts, "react", "react-dom", "vue", "svelte", "next", "vite", "@angular/core", "solid-js") || has(facts, /(^|\/)index\.html$/)) return "web";
  if (facts.bin || has(facts, /(^|\/)bin\//) || dep(facts, "commander", "yargs", "cac", "clipanion", "oclif")) return "cli";
  if (dep(facts, "express", "fastify", "koa", "hono", "@nestjs/core") || has(facts, /(^|\/)server\.(ts|js|mjs)$/) || has(facts, /openapi/i)) return "api";
  return "library";
}

/** The plan for a repository, from its facts. Pure: the same facts always give the same plan. */
export function inferVerifyPlan(facts: VerifyFacts, now: number): VerifyPlan {
  const surface = inferSurface(facts);
  const r = facts.runner;
  const script = (...names: string[]): string | null => names.find((n) => typeof facts.scripts[n] === "string") ?? null;
  const runScript = (name: string): string => (name === "test" || name === "start" ? `${r} ${name}` : `${r} run ${name}`);
  const dev = script("dev", "start", "serve", "preview");
  const doctorScript = script("typecheck", "check", "lint", "verify");
  const testScript = script("test", "test:ci");
  const playwright = dep(facts, "@playwright/test", "playwright") || has(facts, /playwright\.config\./);
  const nodeTest = /node\s+(?:[^ ]+\s+)*--test/.test(facts.scripts.test ?? "");
  const port = /(?:--port|PORT=|-p)\s*=?\s*(\d{2,5})/.exec(dev ? facts.scripts[dev]! : "")?.[1] ?? (surface === "web" ? "5173" : "3000");
  const appName = facts.name ?? facts.cwd.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "app";

  let launch: string;
  let drive: string;
  let cleanup: string;
  switch (surface) {
    case "web":
      launch = has(facts, /(^|\/)paseo-plugin\.json$/) ? [`${runScript(script("build") ?? "build")}`, "# reload the plugin in Paseo (Settings → Plugins → Reload)"].join("\n") : dev ? runScript(dev) : "npx serve .";
      drive = playwright ? "npx playwright test" : has(facts, /(^|\/)paseo-plugin\.json$/) ? "# open Paseo, drive the plugin's panel and slash commands" : `# open http://localhost:${port} in Edge/Chrome and drive the flows below`;
      cleanup = dev ? `# stop the dev server (Ctrl+C), then: git status --short` : "git status --short";
      break;
    case "desktop":
      launch = dev ? runScript(dev) : `${r} start`;
      drive = playwright ? "npx playwright test" : "# drive the window by hand; capture screenshots of each flow";
      cleanup = "# close the app window, then: git status --short";
      break;
    case "cli": {
      const bin = facts.main ?? "bin/cli";
      launch = script("build") ? runScript("build") : `node ${bin} --help`;
      drive = `node ${bin} --help`;
      cleanup = "git status --short";
      break;
    }
    case "api":
      launch = dev ? runScript(dev) : `node ${facts.main ?? "server.js"}`;
      drive = `curl -s http://localhost:${port}/health`;
      cleanup = "# stop the server (Ctrl+C), then: git status --short";
      break;
    default:
      launch = script("build") ? runScript("build") : `node -e "import('./${facts.main ?? "index.js"}')"`;
      drive = testScript ? runScript(testScript) : `node -e "import('./${facts.main ?? "index.js"}').then(m => console.log(Object.keys(m)))"`;
      cleanup = "git status --short";
  }
  const doctor = facts.check ?? (doctorScript ? runScript(doctorScript) : testScript ? runScript(testScript) : "git status --short");
  const evidence = [
    testScript ? `- Test output: \`${runScript(testScript)}\`${nodeTest ? " (node --test)" : ""}` : null,
    playwright ? "- Playwright traces and screenshots: `playwright-report/`" : null,
    surface === "web" || surface === "desktop" ? "- Screenshots of each feature below, saved under `.faro/shots/`" : null,
    surface === "api" ? "- The `curl` responses (status and body) for each endpoint below" : null,
    surface === "cli" ? "- The command's stdout and exit code for each feature below" : null,
    "- `git status --short` and `git diff --stat` before and after",
  ]
    .filter(Boolean)
    .join("\n");

  const features: VerifyFeature[] = [];
  const add = (name: string, entry: string, assertState: string): void => {
    if (features.length < 5 && !features.some((f) => f.name === name)) features.push({ name, entry, assertState });
  };
  if (dev) add("Starts", runScript(dev), surface === "api" ? "the server answers on its port" : "the app loads with no console error");
  if (script("build")) add("Builds", runScript("build"), "exits 0 and writes the build output");
  if (testScript) add("Tests pass", runScript(testScript), "exits 0, no failing test");
  if (doctorScript) add("Typecheck/lint clean", runScript(doctorScript), "exits 0");
  if (playwright) add("End-to-end flows", "npx playwright test", "every spec passes");
  if (surface === "cli") add("Help", drive, "prints usage and exits 0");
  if (surface === "api") add("Health", drive, "HTTP 200");
  if (surface === "library") add("Public API loads", drive, "the module imports with no error");

  const base: Omit<VerifyPlan, "markdown"> = { cwd: facts.cwd, generatedAt: now, appName, surface, launch, doctor, drive, evidence, cleanup, features };
  return { ...base, markdown: renderVerifyMarkdown(base) };
}

// ── RPC ───────────────────────────────────────────────────────────────────────────────────────

const str = (max: number) => z.string().max(max);

export const interrogateFindingSchema = z.object({
  id: str(64),
  title: str(200),
  vendor: str(200),
  command: str(400),
  expected: str(2000),
  observed: str(4000),
  verified: z.boolean(),
  rootCauseKey: str(120),
  files: z.array(str(400)).max(20).optional(),
});

const interrogateReportSchema = z.object({
  cwd: str(500),
  ranAt: z.number(),
  intent: str(2000),
  vendors: z.array(str(200)).max(20),
  findings: z.array(interrogateFindingSchema).max(40),
  droppedCount: z.number().int().min(0),
  droppedReasons: z.array(str(400)).max(20),
});

/**
 * Interrogates the working diff: read-only adversaries on two different vendors when you ask (`adversaries`), plus any candidate
 * findings you pass, each re-run in the repository with a bounded timeout before it is kept. Only from your tap.
 */
export const interrogateRun = defineRpc({
  name: "faro.pstack.interrogate.run",
  input: z.object({
    cwd: z.string().min(1).max(500),
    intent: z.string().max(2000).optional(),
    candidates: z.array(interrogateFindingSchema).max(20).optional(),
    adversaries: z.boolean().optional(),
  }),
  output: z.object({ ok: z.boolean(), message: z.string(), report: interrogateReportSchema.nullable() }),
});

/** The last interrogate report for a folder, or null. */
export const interrogateRead = defineRpc({
  name: "faro.pstack.interrogate.read",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({ report: interrogateReportSchema.nullable() }),
});

const blastRiskSchema = z.object({
  title: str(300),
  location: str(1200),
  boundary: z.enum(["wire", "type", "ffi-wasm", "sidecar", "hook", "config", "ui"]),
  likelihood: z.enum(["low", "medium", "high"]),
  impact: z.enum(["low", "medium", "high"]),
  checkCommand: str(400).optional(),
});

const blastReportSchema = z.object({
  cwd: str(500),
  ranAt: z.number(),
  safeBecause: str(600),
  proofLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  proofCommand: str(400).optional(),
  proofOutput: str(4000).optional(),
  boundariesChecked: z.array(str(40)).max(10),
  risks: z.array(blastRiskSchema).max(10),
  cleared: z.array(str(300)).max(20),
});

/** Reads the branch and working diff, classifies the boundaries it crosses and runs the project's trusted check as proof. Only from your tap. */
export const blastRun = defineRpc({
  name: "faro.pstack.blast.run",
  input: z.object({ cwd: z.string().min(1).max(500), prove: z.boolean().optional() }),
  output: z.object({ ok: z.boolean(), message: z.string(), report: blastReportSchema.nullable() }),
});

export const blastRead = defineRpc({
  name: "faro.pstack.blast.read",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({ report: blastReportSchema.nullable() }),
});

const verifyPlanSchema = z.object({
  cwd: str(500),
  generatedAt: z.number(),
  appName: str(200),
  surface: z.enum(["web", "cli", "desktop", "api", "library"]),
  launch: str(2000),
  doctor: str(2000),
  drive: str(2000),
  evidence: str(4000),
  cleanup: str(2000),
  features: z.array(z.object({ name: str(200), entry: str(400), assertState: str(400) })).max(5),
  markdown: str(20_000),
});

/** Interviews the repository for how to verify it; with `write`, saves `.faro/verify.md` (never over a file you wrote yourself). */
export const verifySetup = defineRpc({
  name: "faro.pstack.verify.setup",
  input: z.object({ cwd: z.string().min(1).max(500), write: z.boolean().optional() }),
  output: z.object({ plan: verifyPlanSchema.nullable(), writtenPath: z.string().nullable(), message: z.string() }),
});

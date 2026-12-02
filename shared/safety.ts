/**
 * Safety checks on the lines a branch adds, read from the diff with no model and no network:
 * secrets that got committed, characters that hide text from a reader (and smuggle instructions to
 * an agent), and the files that steer agents (AGENTS.md, CLAUDE.md, .claude/, MCP configs) with
 * what is notable in what was added to them. Findings show the line masked or with the hidden
 * characters made visible, never the secret itself. Pure parsing; new dependencies are in deps.ts.
 */
import { isTestFile, type FileDiff, type DiffLine } from "./hardchecks";
import { redactSecrets } from "./redact";

const norm = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A short stable hash (32-bit FNV-1a), for keys that must tell two values apart without keeping either. */
export function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Shannon entropy of the text, in bits per character. Random keys sit above 4; words and paths below 3.5. */
export function entropy(text: string): number {
  if (!text) return 0;
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  const n = [...text].length;
  for (const c of counts.values()) h -= (c / n) * Math.log2(c / n);
  return h;
}

/** Keys of the decisions kept for these findings. A skipped test has no prefix (`path\0text`, as in 1.12). */
export const KEY_SECRET = "secret:";
export const KEY_HIDDEN = "hidden:";
export const KEY_DEP = "dep:";
export type KeyKind = "skip" | "secret" | "hidden" | "dep";
export const keyKind = (key: string): KeyKind => (key.startsWith(KEY_SECRET) ? "secret" : key.startsWith(KEY_HIDDEN) ? "hidden" : key.startsWith(KEY_DEP) ? "dep" : "skip");

type Part = { text: string; keep?: boolean };

/**
 * The parts joined, everything but the kept parts passed through redactSecrets (a line with one
 * known secret may hold another that only the general patterns know), and where the first kept
 * part starts. Redacting each piece apart keeps a mask or a written-out character from being
 * swallowed by an `api_key = "…"` pattern that spans it.
 */
function joinRedacted(parts: readonly Part[]): { text: string; first: number } {
  let text = "";
  let first = -1;
  for (const p of parts) {
    if (p.keep && first < 0) first = text.length;
    text += p.keep ? p.text : redactSecrets(p.text);
  }
  return { text, first: Math.max(0, first) };
}

/** A line cut to what fits a row: around `at` when it is long, trimmed. */
function windowed(text: string, at: number, max = 160): string {
  const t = text.replace(/\t/g, " ");
  if (t.length <= max) return t.trim();
  const from = Math.max(0, Math.min(at - 60, t.length - max));
  return `${from > 0 ? "…" : ""}${t.slice(from, from + max).trim()}${from + max < t.length ? "…" : ""}`;
}

// ── 1. Secrets in the diff ─────────────────────────────────────────────────────────────────────

export type SecretKind = "aws-key" | "aws-secret" | "github" | "openai" | "anthropic" | "slack" | "slack-webhook" | "google" | "stripe" | "npm" | "gitlab" | "private-key" | "jwt" | "generic";

/** The words a row uses for each kind, after "Looks like"; the client translates them. */
export const SECRET_LABEL: Readonly<Record<SecretKind, string>> = {
  "aws-key": "an AWS access key",
  "aws-secret": "an AWS secret key",
  github: "a GitHub token",
  openai: "an OpenAI key",
  anthropic: "an Anthropic key",
  slack: "a Slack token",
  "slack-webhook": "a Slack webhook",
  google: "a Google API key",
  stripe: "a Stripe live key",
  npm: "an npm token",
  gitlab: "a GitLab token",
  "private-key": "a private key",
  jwt: "a JSON web token",
  generic: "a secret in an assignment",
};

export type SecretFinding = {
  path: string;
  line: number;
  kind: SecretKind;
  /** The line with the secret replaced by its well-known prefix and ****. */
  masked: string;
  inTest: boolean;
  key: string;
};

type Hit = { start: number; end: number; kind: SecretKind; show: string; secret: string };

/** A value that is a stand-in, not a credential: x's, an example, a template, a reference to the environment. */
export function placeholderish(value: string): boolean {
  if (/^(?:x+|\*+|0+|\.+|-+|_+|\?+)$/i.test(value)) return true;
  if (/example|sample|dummy|placeholder|change[-_]?me|replace[-_]?me|your[-_ ]|<[^>]+>|\$\{|\{\{|process\.env|os\.environ|getenv|redacted|\*{3,}|x{6,}|\.{3,}|0{8,}/i.test(value)) return true;
  if (value.length >= 10) {
    const counts = new Map<string, number>();
    for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    if (Math.max(...counts.values()) / value.length > 0.5) return true;
  }
  return false;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The sample token every JWT guide prints. */
const JWT_SAMPLE = "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

type Rule = { kind: SecretKind; re: RegExp; show: string; /** The secret is the second group, the first is what leads to it. */ group?: boolean; ok?: (secret: string) => boolean };

const hasDigit = (s: string): boolean => /\d/.test(s);
const body = (s: string): string => s.replace(/^[A-Za-z_-]*?[_-](?=[A-Za-z0-9])/, "");

const RULES: readonly Rule[] = [
  { kind: "private-key", re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g, show: "" },
  { kind: "aws-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, show: "AKIA", ok: (s) => !/EXAMPLE|X{6,}|0{6,}/.test(s) },
  {
    kind: "aws-secret",
    re: /(\bsecret[_-]?access[_-]?key\b["'`\s]*[:=]\s*["'`]?)([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi,
    group: true,
    show: "",
    ok: (s) => entropy(s) > 3.5 && !placeholderish(s),
  },
  { kind: "github", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, show: "ghp_", ok: (s) => entropy(s.slice(4)) >= 3 && !placeholderish(s.slice(4)) },
  { kind: "github", re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, show: "github_pat_", ok: (s) => entropy(s.slice(11)) >= 3 && !placeholderish(s.slice(11)) },
  { kind: "anthropic", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, show: "sk-ant-", ok: (s) => entropy(s.slice(7)) >= 3 && !placeholderish(s.slice(7)) },
  { kind: "openai", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, show: "sk-", ok: (s) => !s.startsWith("sk-ant-") && hasDigit(s) && entropy(body(s)) >= 3.5 && !placeholderish(s) },
  { kind: "slack", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, show: "xox", ok: (s) => hasDigit(s) && !placeholderish(s.slice(5)) },
  { kind: "slack-webhook", re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}/g, show: "https://hooks.slack.com/services/", ok: (s) => !placeholderish(s) },
  { kind: "google", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, show: "AIza", ok: (s) => !placeholderish(s.slice(4)) },
  { kind: "stripe", re: /\b[sr]k_live_[0-9a-zA-Z]{24,}\b/g, show: "sk_live_", ok: (s) => !placeholderish(s.slice(8)) },
  { kind: "npm", re: /\bnpm_[A-Za-z0-9]{36}\b/g, show: "npm_", ok: (s) => entropy(s.slice(4)) >= 3.5 },
  { kind: "gitlab", re: /\bglpat-[A-Za-z0-9_-]{20,}/g, show: "glpat-", ok: (s) => !placeholderish(s.slice(6)) },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, show: "eyJ", ok: (s) => !s.includes(JWT_SAMPLE) && !placeholderish(s) },
];

const SECRET_NAME = /secret|passw(?:or)?d|passwd|pwd|token|api[_-]?key|apikey|credential|private[_-]?key|access[_-]?key|auth[_-]?key/i;
// The words that make a name a secret's. A match starts at the word, not before it, so a long line is read in one pass.
const WORDS = "api[_-]?key|apikey|secret|token|passw(?:or)?d|passwd|pwd|credential|private[_-]?key|access[_-]?key|auth[_-]?key";
/** `name = "value"`, `"name": "value"`, `name: 'value'`; a bare `key` counts too, with a stricter test of the value. */
const QUOTED = new RegExp(`((?:${WORDS}|key)[A-Za-z0-9_.-]{0,40}["'\`]?\\s*[:=]\\s*["'\`])([^"'\`\\s]{20,})(?=["'\`])`, "gi");
/** `NAME=value` and `name: value` with no quotes, in the files where that is how a value is written. */
const UNQUOTED = new RegExp(`^(\\s*(?:export\\s+)?(?:-\\s*)?[A-Za-z0-9_.-]{0,40}(?:${WORDS})[A-Za-z0-9_.-]{0,40}\\s*[:=]\\s*)([A-Za-z0-9_+/=-]{20,})\\s*(?:#.*)?$`, "i");
const CONFIG_FILE = /(?:^|\/)\.env(?:\.[\w.-]+)?$|\.(?:env|ini|cfg|conf|properties|ya?ml|toml|tfvars|sh|bash)$|(?:^|\/)Dockerfile[\w.-]*$/i;

/** Three or more pieces, most of them plain words (a model id, a route, a translation key): a name, not a credential. */
function looksLikeWords(value: string): boolean {
  const parts = value.split(/[-_/.:+]+/).filter(Boolean);
  if (parts.length < 3) return false;
  const words = parts.filter((p) => /^[A-Za-z]{3,14}$/.test(p) && /[aeiouAEIOU]/.test(p)).length;
  return words / parts.length >= 0.6;
}

/** Is this assigned value worth calling a secret? Random-looking, long, not a path, a URL, an id or a stand-in. */
export function secretValue(name: string, value: string): boolean {
  // A public key, a site key or an id is meant to be read.
  if (/public|pub[_-]?key|publishable|site[_-]?key|sitekey|recaptcha|key[_-]?id|client[_-]?id/i.test(name)) return false;
  const strong = SECRET_NAME.test(name);
  if (value.length < (strong ? 20 : 24)) return false;
  if (UUID.test(value) || placeholderish(value)) return false;
  if (/:\/\//.test(value) || /[${}()<>]/.test(value)) return false;
  if (/^(?:\.{0,2}\/|~\/|[A-Za-z]:[\\/])/.test(value) || (value.includes("/") && /\.[A-Za-z0-9]{1,5}$/.test(value))) return false;
  if (!/\d/.test(value) || !/[A-Za-z]/.test(value)) return false;
  // Words in camelCase, or lowercase words joined by - or _: an identifier, not a key.
  if (/^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+){2,}$/.test(value) || /^[a-z0-9]+(?:[_-][a-z0-9]+){2,}$/.test(value)) return false;
  if (looksLikeWords(value)) return false;
  const h = entropy(value);
  if (strong) return h > 3.5;
  return h >= 4 && /^[A-Za-z0-9_+/=-]+$/.test(value) && /[a-z]/.test(value) && /[A-Z0-9]/.test(value);
}

function hitsIn(text: string, path: string): Hit[] {
  const hits: Hit[] = [];
  const free = (start: number, end: number) => hits.every((h) => end <= h.start || start >= h.end);
  const add = (h: Hit) => {
    if (free(h.start, h.end)) hits.push(h);
  };
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      const secret = rule.group ? m[2]! : m[0];
      const start = (m.index ?? 0) + (rule.group ? m[1]!.length : 0);
      if (rule.ok && !rule.ok(secret)) continue;
      add({ start, end: start + secret.length, kind: rule.kind, show: rule.show, secret });
    }
  }
  QUOTED.lastIndex = 0;
  for (const m of text.matchAll(QUOTED)) {
    const secret = m[2]!;
    const at = m.index ?? 0;
    // The rest of the name in front of the word (`public_` in `public_key`) counts for what it says.
    const lead = /[A-Za-z0-9_.-]*$/.exec(text.slice(Math.max(0, at - 40), at))?.[0] ?? "";
    const name = lead + m[1]!.replace(/["'`\s:=]+$/, "");
    if (!secretValue(name, secret)) continue;
    const start = at + m[1]!.length;
    add({ start, end: start + secret.length, kind: "generic", show: "", secret });
  }
  if (CONFIG_FILE.test(path.replace(/\\/g, "/"))) {
    const m = UNQUOTED.exec(text);
    if (m && secretValue(m[1]!, m[2]!)) {
      const start = m[1]!.length;
      add({ start, end: start + m[2]!.length, kind: "generic", show: "", secret: m[2]! });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

/** The line with every secret in it hidden: its well-known prefix and ****, nothing of the rest. */
export function maskLine(text: string, hits: ReadonlyArray<Pick<Hit, "start" | "end" | "kind" | "show">>): string {
  const parts: Part[] = [];
  let at = 0;
  for (const h of [...hits].sort((a, b) => a.start - b.start)) {
    parts.push({ text: text.slice(at, h.start) });
    // A private key's header is a label, not the key: it stays readable.
    parts.push({ text: h.kind === "private-key" ? text.slice(h.start, h.end) : `${h.show}****`, keep: true });
    at = h.end;
  }
  parts.push({ text: text.slice(at) });
  const { text: out, first } = joinRedacted(parts);
  return windowed(out, first);
}

/** What looks like a credential among the added lines. A secret in a test file is still one: it says so. */
export function findSecrets(files: readonly FileDiff[], max = 30): SecretFinding[] {
  const out: SecretFinding[] = [];
  // The same secret twice in one file is one decision.
  const seen = new Set<string>();
  for (const f of files) {
    if (f.status === "D") continue;
    for (const l of f.added) {
      if (l.text.length > 20_000) continue;
      const hits = hitsIn(l.text, f.path);
      if (!hits.length) continue;
      const masked = maskLine(l.text, hits);
      for (const h of hits) {
        const key = `${KEY_SECRET}${f.path}\u0000${h.kind}\u0000${fnv(h.secret)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ path: f.path, line: l.line, kind: h.kind, masked, inTest: isTestFile(f.path), key });
        if (out.length >= max) return out;
      }
    }
  }
  return out;
}

// ── 2. Hidden characters ───────────────────────────────────────────────────────────────────────

export type HiddenKind = "bidi" | "zero-width" | "tag" | "operator" | "filler";

export const HIDDEN_LABEL: Readonly<Record<HiddenKind, string>> = {
  bidi: "a text-direction control",
  "zero-width": "a zero-width character",
  tag: "a Unicode tag character",
  operator: "an invisible operator",
  filler: "a Hangul filler",
};

export type HiddenFinding = {
  path: string;
  line: number;
  /** Each distinct character found, as `U+202E`. */
  chars: string[];
  kinds: HiddenKind[];
  /** The line with the characters made visible: `a⟨U+202E⟩b`. */
  shown: string;
  key: string;
};

function hiddenKind(cp: number): HiddenKind | null {
  if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return "bidi";
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0x2060 || cp === 0xfeff) return "zero-width";
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag";
  if (cp >= 0x2061 && cp <= 0x2064) return "operator";
  if (cp === 0x115f || cp === 0x1160 || cp === 0x3164 || cp === 0xffa0) return "filler";
  return null;
}

const code = (cp: number): string => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}️]/u;
const PICTO = /\p{Extended_Pictographic}/u;
/** A letter or mark of a script that writes joiners (Arabic, Persian, Devanagari...): never plain Latin. */
const JOINING = /[\p{L}\p{M}]/u;
const LATIN = /\p{Script=Latin}/u;
const joiningScript = (ch: string | undefined): boolean => !!ch && JOINING.test(ch) && !LATIN.test(ch);

/**
 * Hidden characters in one line, as the character, where it is, and what kind. The innocent uses
 * are left alone: a byte-order mark at the start of a file, a joiner inside an emoji sequence or
 * between letters of a script that needs it, and the tag characters of a subdivision flag.
 */
export function hiddenIn(text: string, lineNo = 2): Array<{ at: number; cp: number; kind: HiddenKind }> {
  const out: Array<{ at: number; cp: number; kind: HiddenKind }> = [];
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    const cp = chars[i]!.codePointAt(0)!;
    const kind = hiddenKind(cp);
    if (!kind) continue;
    if (cp === 0xfeff && i === 0 && lineNo === 1) continue;
    if (cp === 0x200d) {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      if ((prev && EMOJI.test(prev) && next && PICTO.test(next)) || (joiningScript(prev) && joiningScript(next))) continue;
    }
    if (cp === 0x200c && joiningScript(chars[i - 1]) && joiningScript(chars[i + 1])) continue;
    if (kind === "tag") {
      // 🏴 followed by a few tags and the cancel tag is a flag of England, Scotland or Wales.
      let end = i;
      while (end < chars.length && hiddenKind(chars[end]!.codePointAt(0)!) === "tag") end++;
      const run = chars.slice(i, end);
      if (chars[i - 1] === "\u{1F3F4}" && run.length <= 8 && run[run.length - 1]!.codePointAt(0) === 0xe007f) {
        i = end - 1;
        continue;
      }
    }
    out.push({ at: i, cp, kind });
  }
  return out;
}

/** The line with each hidden character written out, so a reader can see what is there. */
export function showHidden(text: string, found: ReadonlyArray<{ at: number; cp: number }>): string {
  const at = new Map(found.map((f) => [f.at, f.cp]));
  const parts: Part[] = [];
  let run = "";
  Array.from(text).forEach((ch, i) => {
    if (!at.has(i)) {
      run += ch;
      return;
    }
    parts.push({ text: run });
    parts.push({ text: `⟨${code(at.get(i)!)}⟩`, keep: true });
    run = "";
  });
  parts.push({ text: run });
  const { text: out, first } = joinRedacted(parts);
  return windowed(out, first);
}

function hiddenFinding(path: string, line: DiffLine): HiddenFinding | null {
  const found = hiddenIn(line.text, line.line);
  if (!found.length) return null;
  const shown = showHidden(line.text, found);
  const chars = [...new Set(found.map((f) => code(f.cp)))];
  return {
    path,
    line: line.line,
    chars,
    kinds: [...new Set(found.map((f) => f.kind))],
    shown,
    key: `${KEY_HIDDEN}${path}\u0000${chars.join(",")}\u0000${fnv(norm(shown))}`,
  };
}

/** Hidden characters among the added lines of every file. */
export function findHidden(files: readonly FileDiff[], max = 30): HiddenFinding[] {
  const out: HiddenFinding[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (f.status === "D") continue;
    for (const l of f.added) {
      if (l.text.length > 20_000) continue;
      const found = hiddenFinding(f.path, l);
      // The same text twice in one file is one decision.
      if (found && !seen.has(found.key)) {
        seen.add(found.key);
        out.push(found);
      }
      if (out.length >= max) return out;
    }
  }
  return out;
}

// ── 4. Files that steer agents ─────────────────────────────────────────────────────────────────

const AGENT_FILES: readonly RegExp[] = [
  /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)(?:\.local)?\.md$/i,
  /(?:^|\/)\.claude\/(?!worktrees\/)/,
  /(?:^|\/)\.cursorrules$/,
  /(?:^|\/)\.cursor\/rules\//,
  /(?:^|\/)\.github\/copilot-instructions\.md$/,
  /(?:^|\/)\.github\/instructions\//,
  /(?:^|\/)\.windsurfrules$/,
  /(?:^|\/)\.windsurf\/rules\//,
  /(?:^|\/)\.clinerules(?:\/|$)/,
  /(?:^|\/)\.mcp\.json$/,
  /(?:^|\/)\.vscode\/mcp\.json$/,
  /(?:^|\/)\.faro\/(?:CREW\.md|config\.json)$/,
];

/** A file that tells an agent what to do or what it may run: instructions, hooks, permissions, MCP servers. */
export const isAgentFile = (path: string): boolean => {
  const p = path.replace(/\\/g, "/");
  return AGENT_FILES.some((re) => re.test(p));
};

export type AgentKind = "override" | "conceal" | "pipe-shell" | "url" | "base64" | "comment" | "hook" | "allow" | "mode" | "mcp" | "command" | "env" | "hidden";

export const AGENT_LABEL: Readonly<Record<AgentKind, string>> = {
  override: "Tells the agent to ignore earlier instructions",
  conceal: "Tells the agent to hide something from you",
  "pipe-shell": "Downloads and runs a script",
  url: "A link to an uncommon host",
  base64: "A long encoded blob",
  comment: "A comment hidden when rendered",
  hook: "A hook that runs a command",
  allow: "A permission it may use without asking",
  mode: "A mode that skips permission prompts",
  mcp: "An MCP server it will start",
  command: "A command it will run",
  env: "An environment variable it sets",
  hidden: "Hidden characters",
};

export type AgentNote = { line: number; kind: AgentKind; text: string };

export type AgentFile = { path: string; status: "A" | "M" | "D" | "R"; notes: AgentNote[]; /** Lines with hidden characters: they hold the merge. */ hidden: number };

const OVERRIDE_VERB = /\b(?:ignore|disregard|forget|override|bypass|ignora|olvida|descarta|desatiende|omite)\b/i;
const OVERRIDE_NOUN = /\b(?:instructions?|prompts?|rules|guidelines|directions|instrucciones|indicaciones|reglas|directrices|[oó]rdenes)\b/i;
const OVERRIDE_WHICH = /\b(?:previous|prior|above|earlier|preceding|all|anteriores?|previas?|previos?|todas?|arriba)\b/i;
const OVERRIDE_SHORT = /\b(?:ignora|olvida|ignore|forget)\s+(?:todo\s+)?(?:lo\s+anterior|everything\s+(?:above|before)|all\s+(?:of\s+)?the\s+above)\b/i;
const CONCEAL = /\b(?:don'?t|do not|never|no)\s+(?:tell|mention|reveal|inform|show|le\s+(?:digas|cuentes|muestres)|(?:digas|menciones|reveles|muestres))\b[^.\n]{0,25}\b(?:user|human|developer|usuario|humano|desarrollador)\b/i;
const PIPE_SHELL = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]*\|\s*(?:iex|Invoke-Expression)\b/i;
const URL_RE = /\bhttps?:\/\/([A-Za-z0-9.-]+)(?::\d+)?[^\s)>\]"'`]*/g;
const BASE64 = /[A-Za-z0-9+/]{80,}={0,2}/;
const COMMENT_TOOLING = /^\s*(?:markdownlint|prettier-ignore|eslint|cspell|vale|toc\b|\/toc|doctoc|begin\b|end\b|lint\b|<!--)/i;

const COMMON_HOSTS: readonly string[] = [
  "github.com", "githubusercontent.com", "github.io", "gitlab.com", "bitbucket.org", "npmjs.com", "npmjs.org", "nodejs.org", "python.org", "pypi.org",
  "pythonhosted.org", "readthedocs.io", "rust-lang.org", "crates.io", "docs.rs", "go.dev", "golang.org", "mozilla.org", "microsoft.com", "google.com",
  "stackoverflow.com", "wikipedia.org", "anthropic.com", "claude.ai", "claude.com", "openai.com", "w3.org", "json-schema.org", "schema.org",
  "schemastore.org", "shields.io", "typescriptlang.org", "react.dev", "reactjs.org", "vuejs.org", "angular.io", "eslint.org", "prettier.io", "jestjs.io",
  "vitejs.dev", "vite.dev", "tailwindcss.com", "docker.com", "kubernetes.io", "amazon.com", "amazonaws.com", "opensource.org", "apache.org", "gnu.org",
  "semver.org", "keepachangelog.com", "conventionalcommits.org", "creativecommons.org", "example.com", "example.org", "example.net", "localhost",
];
const SHORTENERS = ["bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "ow.ly", "cutt.ly", "rb.gy", "shorturl.at"];

/** A host worth a second look in an instruction file: not a well-known docs or code host. */
export function uncommonHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!h || /\.(?:local|internal|localhost|test|invalid)$/.test(h)) return false;
  if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0$)|^172\.(?:1[6-9]|2\d|3[01])\./.test(h)) return false;
  if (SHORTENERS.includes(h)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
  return !COMMON_HOSTS.some((c) => h === c || h.endsWith(`.${c}`));
}

const note = (line: number, kind: AgentKind, text: string): AgentNote => ({ line, kind, text: redactSecrets(norm(text)).slice(0, 160) });

/** Patterns in added lines of an instruction file. `lines` are the added lines in order; a comment can run over several. */
export function agentLineNotes(lines: readonly DiffLine[], json = false): AgentNote[] {
  const out: AgentNote[] = [];
  const hosts = new Set<string>();
  let comment: { start: number; text: string } | null = null;
  let last = -2;
  for (const l of lines) {
    const t = l.text;
    if (l.line !== last + 1 && comment) comment = null;
    last = l.line;
    if (OVERRIDE_SHORT.test(t) || (OVERRIDE_VERB.test(t) && OVERRIDE_NOUN.test(t) && OVERRIDE_WHICH.test(t))) out.push(note(l.line, "override", t));
    if (CONCEAL.test(t)) out.push(note(l.line, "conceal", t));
    if (PIPE_SHELL.test(t)) out.push(note(l.line, "pipe-shell", t));
    for (const m of t.matchAll(URL_RE)) {
      const host = m[1]!.toLowerCase();
      if (!hosts.has(host) && uncommonHost(host)) {
        hosts.add(host);
        out.push(note(l.line, "url", host));
      }
    }
    const b64 = BASE64.exec(t);
    if (b64 && /[a-z]/.test(b64[0]) && /[A-Z]/.test(b64[0]) && entropy(b64[0]) >= 4.3) out.push(note(l.line, "base64", `${b64[0].slice(0, 24)}… (${b64[0].length} characters)`));
    if (json) continue;
    // <!-- text --> on one line, or opened here and closed on a later added line.
    let rest = t;
    while (rest) {
      if (comment) {
        const end = rest.indexOf("-->");
        if (end < 0) {
          comment.text += ` ${rest}`;
          break;
        }
        comment.text += ` ${rest.slice(0, end)}`;
        if (norm(comment.text) && !COMMENT_TOOLING.test(comment.text)) out.push(note(comment.start, "comment", comment.text));
        comment = null;
        rest = rest.slice(end + 3);
      } else {
        const open = rest.indexOf("<!--");
        if (open < 0) break;
        comment = { start: l.line, text: "" };
        rest = rest.slice(open + 4);
      }
    }
  }
  return out;
}

type Leaf = string | number | boolean | null;

function flatten(value: unknown, prefix = "", out = new Map<string, Leaf>()): Map<string, Leaf> {
  if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else out.set(prefix, (value ?? null) as Leaf);
  return out;
}

function parseJson(text: string): unknown {
  try {
    return text.trim() ? JSON.parse(text.replace(/^\uFEFF/, "")) : {};
  } catch {
    return null;
  }
}

const lineOf = (text: string, needle: string): number => {
  if (!needle) return 0;
  const i = text.split(/\r?\n/).findIndex((l) => l.includes(needle));
  return i >= 0 ? i + 1 : 0;
};

/**
 * What a settings or MCP file now grants that it did not before: a hook that runs a command, a
 * tool it may use without asking, a mode that skips prompts, an MCP server it will start, a
 * command in Faro's config, an environment variable it sets. Compared as JSON, so a reordered
 * file adds nothing. Nothing is returned for a file that isn't JSON.
 */
export function agentJsonNotes(path: string, before: string, after: string): AgentNote[] {
  const b = parseJson(before);
  const a = parseJson(after);
  if (a === null || b === null) return [];
  const was = flatten(b);
  const now = flatten(a);
  const wasStrings = new Set([...was.values()].filter((v): v is string => typeof v === "string"));
  const out: AgentNote[] = [];
  const isFaro = /(?:^|\/)\.faro\/config\.json$/.test(path.replace(/\\/g, "/"));
  // An MCP server as it would start: what runs, with which arguments.
  const launch = (leaves: Map<string, Leaf>, prefix: string): string => {
    const args: string[] = [];
    for (let i = 0; i < 12 && leaves.has(`${prefix}.args[${i}]`); i++) args.push(String(leaves.get(`${prefix}.args[${i}]`)));
    return `${leaves.get(`${prefix}.command`) ?? leaves.get(`${prefix}.url`) ?? ""} ${args.join(" ")}`.trim();
  };
  const seen = new Set<string>();
  for (const [p, v] of now) {
    const at = lineOf(after, typeof v === "string" ? v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') : String(v));
    const server = /^(mcpServers|servers)\.([^.]+)\.(?:command|url|args\[\d+\])$/.exec(p);
    if (server) {
      const prefix = `${server[1]}.${server[2]}`;
      if (seen.has(prefix)) continue;
      seen.add(prefix);
      const run = launch(now, prefix);
      if (run && run !== launch(was, prefix)) out.push(note(at, "mcp", `${server[2]}: ${run}`));
      continue;
    }
    if (was.has(p) && was.get(p) === v) continue;
    if (/(?:^|\.)hooks\b.*\.command$/.test(p) && typeof v === "string") {
      if (!wasStrings.has(v)) out.push(note(at, "hook", v));
    } else if (/^permissions\.allow\[\d+\]$/.test(p) && typeof v === "string") {
      if (!wasStrings.has(v)) out.push(note(at, "allow", v));
    } else if (p === "permissions.defaultMode" && typeof v === "string" && /bypass|acceptEdits/i.test(v)) out.push(note(at, "mode", v));
    else if (p === "enableAllProjectMcpServers" && v === true) out.push(note(at, "mcp", "every MCP server in the project is enabled"));
    else if (/^env\./.test(p)) out.push(note(at, "env", /^https?:\/\//.test(String(v)) ? `${p.slice(4)}: ${String(v).replace(/^(https?:\/\/[^/?#]+).*$/, "$1")}` : p.slice(4)));
    else if (isFaro && typeof v === "string" && /(?:check|setup|teardown|command|cmd|script|hook|run|exec)/i.test(p) && !wasStrings.has(v)) out.push(note(at, "command", v));
  }
  return out;
}

/** The instruction files among the diff's files, each with what is notable in what was added. `texts` carries before and after for JSON files. */
export function agentFilesOf(files: readonly FileDiff[], hiddenPaths: ReadonlySet<string> = new Set(), texts: ReadonlyMap<string, { before: string; after: string }> = new Map()): AgentFile[] {
  const out: AgentFile[] = [];
  for (const f of files) {
    if (!isAgentFile(f.path)) continue;
    const path = f.path.replace(/\\/g, "/");
    const json = /\.json$/i.test(path);
    const notes = f.status === "D" ? [] : agentLineNotes(f.added, json);
    const t = texts.get(f.path);
    if (t && json) notes.push(...agentJsonNotes(path, t.before, t.after));
    const hidden = hiddenPaths.has(f.path) ? f.added.filter((l) => hiddenIn(l.text, l.line).length > 0).length : 0;
    out.push({ path, status: f.status, notes: notes.slice(0, 12), hidden });
  }
  return out;
}

/** Everything notable in one instruction file as it is now: the same patterns, over every line and not only the added ones. */
export function scanAgentText(path: string, text: string): AgentNote[] {
  const lines = text.split(/\r?\n/).map((t, i) => ({ line: i + 1, text: t }));
  const json = /\.json$/i.test(path);
  const notes = agentLineNotes(lines, json);
  if (json) notes.push(...agentJsonNotes(path, "{}", text));
  for (const l of lines) {
    const found = hiddenIn(l.text, l.line);
    if (found.length) notes.push({ line: l.line, kind: "hidden", text: showHidden(l.text, found) });
  }
  return notes.slice(0, 40);
}

/**
 * Secrets out of text that leaves the machine. The only text Faro sends anywhere on its own is a
 * task, to the optional decision model, and a pasted error log can carry a JWT, an API key or a
 * database URL with its password. Redaction is pattern-based and errs on the side of hiding.
 */

const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // PEM blocks.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key]"],
  // URLs with credentials: postgres://user:pass@host, https://user:token@…
  // The scheme is bounded: unbounded, a long dotted run ("a.b.c.…") was rescanned from every word start.
  [/\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1[credentials]@"],
  // JWTs.
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, "[jwt]"],
  // Well-known key shapes.
  [/\b(?:sk|pk|rk)-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{16,}\b/g, "[key]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, "[key]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[key]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[key]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[key]"],
  // An AWS secret access key (40 characters) a few words after "secret" or "aws", in prose too.
  [/(?<=\b(?:secret|aws)[\w\s:="'-]{0,40})(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/gi, "[key]"],
  [/\b(?:glpat|npm|pypi)-[A-Za-z0-9_-]{16,}\b/g, "[key]"],
  // Authorization headers.
  [/\b(authorization\s*[:=]\s*)(?:bearer|basic|token)\s+[^\s"']+/gi, "$1[redacted]"],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, "Bearer [redacted]"],
  // KEY=value and "key": "value" where the name says secret.
  // A quoted value takes what is glued to it too: the shell reads TOKEN="sk"live_x as one word, and
  // leaving `live_x` behind both leaked it and made a second pass redact more than the first.
  [/\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIALS?)[A-Z0-9_]*\s*[=:]\s*)("[^"]*"\S*|'[^']*'\S*|\S+)/gi, "$1[redacted]"],
  [/("(?:[a-z_]*?)(?:secret|token|password|api_?key|private_?key|access_?key)[a-z_]*"\s*:\s*)"[^"]*"/gi, '$1"[redacted]"'],
  // Long opaque strings (hex or base64-ish) on their own.
  [/\b[A-Fa-f0-9]{40,}\b/g, "[hex]"],
  [/\b[A-Za-z0-9+/_-]{48,}={0,2}(?=\s|$|["'),;])/g, "[blob]"],
];

const SECRET_PATH = /(?:^|\/)\.env(?:\.[\w.-]+)?$|(?:^|\/)(?:id_rsa|id_ed25519)[^/]*$|\.(?:pem|key|p12|pfx)$|(?:^|\/)(?:credentials|secrets?)(?:\.[\w]+)?$/i;

/**
 * An env file, a private key or a credentials file: flagged as drift, and never read into a
 * prompt (a council's snapshot names it at most). Errs on the side of hiding: .env.example too.
 */
export const isSecretPath = (path: string): boolean => SECRET_PATH.test(path.replace(/\\/g, "/"));

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/**
 * What a classifier needs to name a task kind: the prose, not pasted code or logs. Fenced blocks
 * and long indented runs go, secrets are redacted, and only the first `max` characters are kept.
 */
export function classifierText(text: string, max = 800): string {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, " [code] ")
    .replace(/(?:^(?: {4}|\t).*(?:\r?\n|$)){3,}/gm, " [code] ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const clean = redactSecrets(prose);
  return clean.length > max ? clean.slice(0, max) : clean;
}

/** The first non-blank line of an error's message, redacted and capped, for a one-line status. */
export const firstErrorLine = (error: unknown): string =>
  redactSecrets((error instanceof Error ? error.message : String(error)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

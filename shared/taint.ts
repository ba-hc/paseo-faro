/**
 * The Rule of Two, read from what an agent did. An agent is dangerous when one session has all
 * three of: (1) read content a stranger could have written (a web page, an issue body, a third-party
 * tool's output), (2) touched a secret (a .env, a key file, the environment), and (3) a way to send
 * data out (a POST, a push, a publish). Any two are fine; all three is how an injected instruction
 * gets a key out. This file only classifies: a tool call becomes the legs it adds, and a request
 * becomes "the third leg" when it would complete the set. The daemon keeps the legs (server/taint.ts).
 *
 * No model and no network. The classification is a reading of the command line, so it errs on the
 * side of what is plainly there: a script it can't see into (`python send.py`) adds nothing.
 */
import { isSecretPath, redactSecrets } from "./redact";

export type Leg = "untrusted" | "secrets" | "egress";
export const LEGS: readonly Leg[] = ["untrusted", "secrets", "egress"];
export const isLeg = (v: unknown): v is Leg => v === "untrusted" || v === "secrets" || v === "egress";

/** What a leg's chip says; the client translates these. */
export const LEG_LABEL: Readonly<Record<Leg, string>> = { untrusted: "Untrusted content", secrets: "Secrets", egress: "Sends data out" };

/** The banner's sentence for each leg a request can be the third of. */
export const THIRD_LEG: Readonly<Record<Leg, string>> = {
  egress: "Third leg: this would send data out, after the agent read untrusted content and touched a secret.",
  secrets: "Third leg: this would read a secret, after the agent read untrusted content and sent data out.",
  untrusted: "Third leg: this would read untrusted content, after the agent touched a secret and sent data out.",
};

/** The title of the notice that goes with a third-leg request, and with a turn that completed the three on its own. */
export const LEAK_TITLE = "{name} could leak data";
export const LEAKED_TITLE = "{name} may have leaked data";

/** Set on an agent that has legs: `{ legs, warned, v }`. */
export const TAINT_META = "faro.taint";
/** The timeline card a full-access agent leaves when its turn completed all three. */
export const TAINT_KIND = "faro-taint";

/** A leg an agent already has: when it first showed, and what it was, in plain words (secrets masked). */
export type Held = { at: string; what: string };
export type Legs = Partial<Record<Leg, Held>>;

/** A leg a tool call adds. `did` is for a call that ran ("read .env"), `will` for a request ("read .env"). */
export type Hit = { leg: Leg; did: string; will: string };

/**
 * What a card needs: the two other legs, the leg this request would add, and one line of why for
 * each, in that order (`why[0]` for `legs[0]`, `why[1]` for `legs[1]`, `why[2]` for `third`).
 */
export type Verdict = { legs: Leg[]; third: Leg; why: string[] };

export type TaintState = { legs: Legs; /** When Faro told you all three were there; once per completion. */ warned?: string };

/** The slice of a tool call this reads: the same shape in a timeline entry and in a permission request. */
export type ToolLike = { name?: unknown; detail?: unknown; input?: unknown };
export type Ctx = { cwd?: string | null; home?: string | null };

const hit = (leg: Leg, did: string, will = did): Hit => ({ leg, did, will });
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** One line, secrets masked, short enough for a chip. */
function cap(text: string, max = 150): string {
  const clean = redactSecrets(text.replace(/\s+/g, " ").trim());
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

// ── Where things live ──────────────────────────────────────────────────────────────────────────

const LOOPBACK = /^(?:localhost|[^/]+\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal)$/i;
const isLoopback = (host: string | null): boolean => !!host && LOOPBACK.test(host);

/** The host of a URL, `user@host:path`, or `host`, lower-cased; null for nothing that looks like one. */
export function hostOf(target: string): string | null {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/@?#\s]*@)?(\[[^\]]+\]|[^/:?#\s]+)/i.exec(target.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** The URL without credentials, query and fragment: what it is, not what it carries. */
function shown(target: string, max = 70): string {
  const clean = target.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@?#]*@/i, "$1").replace(/[?#].*$/, "");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** A path as a person would say it: `~/.aws/credentials`, `.env`, `src/a.ts`. */
function placed(path: string, ctx: Ctx): string {
  let p = path.replace(/\\/g, "/");
  const home = ctx.home?.replace(/\\/g, "/").replace(/\/+$/, "");
  const cwd = ctx.cwd?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (cwd && p.toLowerCase().startsWith(`${cwd.toLowerCase()}/`)) p = p.slice(cwd.length + 1);
  else if (home && p.toLowerCase().startsWith(`${home.toLowerCase()}/`)) p = `~${p.slice(home.length)}`;
  return p.length > 60 ? `…${p.slice(-59)}` : p;
}

/** A `.env.example` holds names and no values: reading it touches nothing. */
const PLACEHOLDER = /\.(?:example|sample|template|tmpl|tpl|dist|defaults?|schema|stub)$/i;

/** Files in a home folder that keep a login: read any of them and a secret is in the conversation. */
const SECRET_FILES: readonly RegExp[] = [
  /(?:^|\/)\.aws\/credentials$/i,
  /(?:^|\/)\.ssh\/(?!known_hosts|config$|authorized_keys|[^/]*\.pub$)[^/]+/i,
  /(?:^|\/)_?\.?netrc$/i,
  /(?:^|\/)\.git-credentials$/i,
  /(?:^|\/)\.docker\/config\.json$/i,
  /(?:^|\/)\.config\/gh\/hosts\.yml$/i,
  /(?:^|\/)\.pypirc$/i,
  /(?:^|\/)\.pgpass$/i,
  /(?:^|\/)\.kube\/config$/i,
  /(?:^|\/)\.config\/gcloud\//i,
  /(?:^|\/)\.azure\/(?:accessTokens|msal_token_cache)/i,
  /(?:^|\/)\.gnupg\//i,
  /(?:^|\/)\.cargo\/credentials(?:\.toml)?$/i,
  /(?:^|\/)\.terraform\.d\/credentials/i,
  /^\/proc\/(?:self|\d+)\/environ$/i,
  // The folders themselves, for what archives or searches a whole one.
  /(?:^|\/)\.(?:ssh|gnupg|aws)$/i,
];
/** `~/.npmrc` carries a registry token; a project's `.npmrc` mostly doesn't, so only the home one counts. */
const HOME_ONLY = /^(?:~|\$home|\$\{home\}|%userprofile%|\$env:userprofile|\$env:home)\/\.npmrc$/i;

/** Is this path a file whose contents are a secret? Placeholders, public keys and `known_hosts` are not. */
export function secretPath(path: string, ctx: Ctx = {}): boolean {
  const p = path
    .replace(/\\/g, "/")
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[*?.]+$/, "")
    .replace(/\/+$/, "");
  if (!p) return false;
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (/^\.env/i.test(base) && PLACEHOLDER.test(base)) return false;
  // A public key is meant to be shared, and `credentials.ts` is code about credentials, not credentials.
  if (/\.pub$/i.test(base) || /^(?:credentials|secrets?)\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|php|swift|md|txt|html?)$/i.test(base)) return false;
  if (isSecretPath(p)) return true;
  if (SECRET_FILES.some((re) => re.test(p))) return true;
  if (HOME_ONLY.test(p)) return true;
  const home = ctx.home?.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return !!home && p.toLowerCase() === `${home}/.npmrc`;
}

/** Variable names that hold a secret: `GITHUB_TOKEN`, `AWS_SECRET_ACCESS_KEY`, `DB_PASSWORD`. `PWD` and `PATH` are not. */
const SECRET_WORDS = new Set(["KEY", "APIKEY", "TOKEN", "TOKENS", "SECRET", "SECRETS", "PASSWORD", "PASSWD", "PASS", "PASSPHRASE", "CREDENTIAL", "CREDENTIALS", "AUTH", "PRIVATE", "BEARER", "COOKIE"]);
export function secretName(name: string): boolean {
  const n = name.toUpperCase();
  // `TOKEN_FILE` and `KEY_ID` name where a secret is, or which one: not the secret.
  if (/_(?:FILE|PATH|URL|URI|DIR|NAME|ID|HOST|ENDPOINT)$/.test(n)) return false;
  return n.split(/[_-]/).some((w) => SECRET_WORDS.has(w)) || /(?:TOKEN|SECRET|PASSW(?:OR)?D|APIKEY)$/.test(n);
}

// ── Reading a shell line ───────────────────────────────────────────────────────────────────────

/** The words of one command, quotes removed; a backslash stays as written, so Windows paths survive. */
function words(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && (text[i + 1] === '"' || text[i + 1] === "\\")) cur += text[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/**
 * A script cut into its commands at `&&`, `||`, `;`, `|`, a lone `&` and new lines, outside quotes
 * and outside `$( … )`. `2>&1` and `&>` are redirects, and `\;` (find's) is not a separator.
 */
export function splitCommands(script: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let depth = 0;
  const cut = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!;
    const next = script[i + 1];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && next) cur += script[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      cur += ch;
    } else if (ch === "\\" && next && /[;&|]/.test(next)) {
      cur += ch + script[++i];
    } else if (ch === "$" && next === "(") {
      depth++;
      cur += "$(";
      i++;
    } else if (depth > 0) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      cur += ch;
    } else if (ch === "\n" || ch === "\r" || ch === ";") cut();
    else if (ch === "&") {
      if (next === "&") {
        cut();
        i++;
      } else if (next === ">" || script[i - 1] === ">" || script[i - 1] === "<") cur += ch;
      else cut();
    } else if (ch === "|") {
      cut();
      if (next === "|" || next === "&") i++;
    } else cur += ch;
  }
  cut();
  return out;
}

/** What runs inside `$( … )`, backticks and `<( … )` of a script, outside single quotes. */
function substitutions(script: string): string[] {
  const out: string[] = [];
  let quote: string | null = null;
  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "'" && quote === null) {
      quote = "'";
      continue;
    }
    if (ch === '"') quote = quote === '"' ? null : '"';
    else if (ch === "`") {
      const end = script.indexOf("`", i + 1);
      if (end > i) {
        out.push(script.slice(i + 1, end));
        i = end;
      }
    } else if ((ch === "$" || ch === "<" || ch === ">") && script[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      for (; j < script.length && depth > 0; j++) {
        if (script[j] === "(") depth++;
        else if (script[j] === ")") depth--;
      }
      out.push(script.slice(i + 2, depth === 0 ? j - 1 : j));
      i = j - 1;
    }
  }
  return out.filter((s) => s.trim());
}

/** `(cd x; git push)` and `{ a; }`: a command inside a group, without the group's own brackets. */
function unwrapGroup(segment: string): string {
  let s = segment.replace(/^[\s({!]+/, "").replace(/\s+$/, "");
  const count = (ch: string) => s.split(ch).length - 1;
  while (s.endsWith(")") && count(")") > count("(")) s = s.slice(0, -1).trimEnd();
  while (s.endsWith("}") && count("}") > count("{")) s = s.slice(0, -1).trimEnd();
  return s;
}

/** Words put back into one line, the ones with spaces in quotes, for a script handed to another shell. */
const rejoin = (ws: readonly string[]): string => ws.map((w) => (/\s/.test(w) ? `"${w.replace(/"/g, '\\"')}"` : w)).join(" ");

/** The program a word names: no folder, no `.exe`, lower case. */
const program = (word: string): string => (word.split(/[\\/]/).pop() ?? word).replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();

type Opt = { name: string; value: string | null };
type Scanned = { opts: Opt[]; pos: string[] };

/**
 * Options and operands of one command. `shortValue` lists the one-letter options that take a value
 * (`-d data`, `-ddata`, and `-sd data` in a cluster), `longValue` the long ones (`--data x`, `--data=x`).
 */
function scan(args: readonly string[], shortValue: string, longValue: ReadonlySet<string>): Scanned {
  const opts: Opt[] = [];
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a : a.slice(0, eq);
      let value = eq < 0 ? null : a.slice(eq + 1);
      if (value === null && longValue.has(name)) value = args[++i] ?? null;
      opts.push({ name, value });
    } else if (a.length > 1 && a.startsWith("-") && !/^-\d/.test(a)) {
      for (let j = 1; j < a.length; j++) {
        const letter = a[j]!;
        if (shortValue.includes(letter)) {
          opts.push({ name: `-${letter}`, value: a.slice(j + 1) || (args[++i] ?? null) });
          break;
        }
        opts.push({ name: `-${letter}`, value: null });
      }
    } else pos.push(a);
  }
  return { opts, pos };
}
const has = (s: Scanned, ...names: string[]): boolean => s.opts.some((o) => names.includes(o.name));
const val = (s: Scanned, ...names: string[]): string | null => s.opts.find((o) => names.includes(o.name))?.value ?? null;

/** Programs that run the next command: dropped, with their own options, to reach what really runs. */
const WRAPPERS = new Set(["sudo", "doas", "nohup", "time", "command", "builtin", "exec", "nice", "ionice", "stdbuf", "setsid", "timeout", "xargs", "env", "then", "do", "else", "elif", "if", "while", "until", "!", "caffeinate"]);
const WRAP_VALUE: Readonly<Record<string, string>> = { sudo: "ughpCDRTU", doas: "uC", nice: "n", ionice: "cnp", stdbuf: "ioe", timeout: "ks", xargs: "IJnPdLsE", env: "uCS" };

/** The command with its wrappers and `VAR=x` prefixes taken off; `listing` when `env` stood alone. */
function unwrap(ws: readonly string[]): { ws: string[]; listing: boolean } {
  let cur = [...ws];
  let listing = false;
  for (let guard = 0; guard < 8 && cur.length; guard++) {
    const first = cur[0]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      cur = cur.slice(1);
      continue;
    }
    const p = program(first);
    if (!WRAPPERS.has(p)) break;
    const takes = WRAP_VALUE[p] ?? "";
    let i = 1;
    while (i < cur.length) {
      const a = cur[i]!;
      if (a === "--") {
        i++;
        break;
      }
      if (p === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) i++;
      else if (a.startsWith("-") && a.length > 1) i += takes && a.length === 2 && takes.includes(a[1]!) ? 2 : 1;
      else break;
    }
    // `timeout 5 cmd`: the duration is the first word that isn't an option.
    if (p === "timeout" && i < cur.length) i++;
    if (p === "env" && i >= cur.length) listing = true;
    cur = cur.slice(i);
  }
  return { ws: cur, listing };
}

// ── What a command is ──────────────────────────────────────────────────────────────────────────

const CURL_SHORT = "AbcCdDeEFHKmoPQrtTuUwxXyYz";
const CURL_LONG = new Set([
  "--data", "--data-ascii", "--data-binary", "--data-raw", "--data-urlencode", "--form", "--form-string", "--json", "--upload-file", "--request", "--header",
  "--output", "--user", "--user-agent", "--referer", "--write-out", "--cookie", "--cookie-jar", "--config", "--max-time", "--connect-timeout", "--proxy",
  "--retry", "--retry-delay", "--url", "--cacert", "--cert", "--key", "--resolve", "--range", "--time-cond", "--dump-header", "--limit-rate", "--oauth2-bearer",
]);
const CURL_SENDS = ["-d", "--data", "--data-ascii", "--data-binary", "--data-raw", "--data-urlencode", "-F", "--form", "--form-string", "-T", "--upload-file", "--json"];
const WGET_SHORT = "oaOiBtTwQPleARDXIU";
const WGET_LONG = new Set(["--post-data", "--post-file", "--body-data", "--body-file", "--method", "--header", "--user", "--password", "--output-document", "--directory-prefix", "--user-agent", "--referer", "--output-file", "--input-file", "--execute", "--tries", "--timeout"]);

/** The file a curl data argument reads: `@.env`, `file=@.env`, `<.env`. */
function dataFile(value: string): string | null {
  const m = /(?:^|=)[@<]([^;]+)/.exec(value);
  return m ? m[1]! : null;
}

function curlHits(args: readonly string[], ctx: Ctx): Hit[] {
  const s = scan(args, CURL_SHORT, CURL_LONG);
  const urls = [...s.pos, ...s.opts.filter((o) => o.name === "--url" && o.value).map((o) => o.value!)];
  const method = (val(s, "-X", "--request") ?? "").toUpperCase();
  const sends = has(s, ...CURL_SENDS) || ["POST", "PUT", "PATCH"].includes(method);
  const hosts = urls.map(hostOf).filter((h): h is string => !!h);
  const local = hosts.length > 0 && hosts.every(isLoopback);
  const out: Hit[] = [];
  // `-d @.env`, `-F file=@.key`, `-T creds`: the body is a file, and that file is the secret.
  for (const o of s.opts) {
    if (!o.value || !["-d", "--data", "--data-binary", "--data-raw", "--data-urlencode", "-F", "--form", "-T", "--upload-file", "--json"].includes(o.name)) continue;
    const file = o.name === "-T" || o.name === "--upload-file" ? o.value : dataFile(o.value);
    if (file && secretPath(file, ctx)) out.push(hit("secrets", `read ${placed(file, ctx)} to send it`));
  }
  if (local) return out;
  const where = hosts[0] ?? "a server";
  if (sends) out.push(hit("egress", `sent data to ${where} with curl`, `send data to ${where} with curl`));
  else if (!has(s, "-I", "--head") && urls.length) out.push(hit("untrusted", `read ${shown(urls[0]!)} (a web page)`));
  return out;
}

function wgetHits(args: readonly string[]): Hit[] {
  const s = scan(args, WGET_SHORT, WGET_LONG);
  const hosts = s.pos.map(hostOf).filter((h): h is string => !!h);
  if (hosts.length && hosts.every(isLoopback)) return [];
  const method = (val(s, "--method") ?? "").toUpperCase();
  const sends = has(s, "--post-data", "--post-file", "--body-data", "--body-file") || ["POST", "PUT", "PATCH"].includes(method);
  const where = hosts[0] ?? "a server";
  if (sends) return [hit("egress", `sent data to ${where} with wget`, `send data to ${where} with wget`)];
  return s.pos.length || has(s, "-i", "--input-file") ? [hit("untrusted", `read ${shown(s.pos[0] ?? "a list of URLs")} (a web page)`)] : [];
}

/** PowerShell's web cmdlets: `-Method Post`, `-Body`, `-InFile` send; the rest read. Parameters match by prefix. */
function powershellWeb(args: readonly string[]): Hit[] {
  let method = "";
  let body = false;
  const urls: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("-") || a.length < 2) {
      urls.push(a);
      continue;
    }
    const p = a.slice(1).toLowerCase();
    if (p.length >= 2 && "method".startsWith(p)) method = (args[++i] ?? "").toLowerCase();
    else if ((p.length >= 2 && "body".startsWith(p)) || (p.length >= 3 && "infile".startsWith(p))) {
      body = true;
      i++;
    } else if (p.length >= 2 && "uri".startsWith(p)) {
      const u = args[++i];
      if (u) urls.push(u);
    } else if (/^(?:headers|contenttype|outfile|credential|timeoutsec|useragent|proxy|websession|sessionvariable|maximumredirection|token|authentication)$/.test(p)) i++;
  }
  const hosts = urls.map(hostOf).filter((h): h is string => !!h);
  if (hosts.length && hosts.every(isLoopback)) return [];
  const where = hosts[0] ?? "a server";
  if (body || ["post", "put", "patch"].includes(method)) return [hit("egress", `sent data to ${where} with PowerShell`, `send data to ${where} with PowerShell`)];
  return urls.length ? [hit("untrusted", `read ${shown(urls[0]!)} (a web page)`)] : [];
}

/** `user@host:path`, `host:path`, `rsync://host/`: an operand that is somewhere else. Not `C:\x`. */
function remoteOperand(token: string): string | null {
  if (/^[A-Za-z]:[\\/]/.test(token) || /^[./~]/.test(token)) return null;
  if (/^(?:rsync|ssh|sftp|scp):\/\//i.test(token)) return hostOf(token);
  // `user@h:` is remote whatever the host is called; a bare `h:` could be a drive.
  const m = /^[A-Za-z0-9._-]+@(\[[0-9a-f:]+\]|[A-Za-z0-9][A-Za-z0-9._-]*):(?!\/\/)/i.exec(token) ?? /^(\[[0-9a-f:]+\]|[A-Za-z0-9][A-Za-z0-9._-]+):(?!\/\/)/i.exec(token);
  return m ? m[1]!.toLowerCase() : null;
}

const SCP_SHORT = "cDFiJloPS";
const RSYNC_SHORT = "eTfMB";
const RSYNC_LONG = new Set(["--rsh", "--filter", "--exclude", "--include", "--exclude-from", "--include-from", "--files-from", "--temp-dir", "--partial-dir", "--bwlimit", "--port", "--timeout", "--log-file", "--rsync-path", "--max-size", "--min-size"]);
const SSH_SHORT = "bcDEeFIiJLlmOopQRSWw";

function copyHits(cmd: string, args: readonly string[]): Hit[] {
  if (cmd === "sftp") {
    const host = scan(args, "BbcDFiJloPRSs", new Set()).pos.map(hostOf).find((h) => h && !isLoopback(h));
    return host ? [hit("egress", `opened an sftp session to ${host}`, `open an sftp session to ${host}`)] : [];
  }
  const s = scan(args, cmd === "rsync" ? RSYNC_SHORT : SCP_SHORT, cmd === "rsync" ? RSYNC_LONG : new Set());
  if (cmd === "rsync" && has(s, "-n", "--dry-run")) return [];
  const hosts = s.pos.map(remoteOperand).filter((h): h is string => !!h && !isLoopback(h));
  return hosts.length ? [hit("egress", `copied files to or from ${hosts[0]} with ${cmd}`, `copy files to or from ${hosts[0]} with ${cmd}`)] : [];
}

function sshHits(args: readonly string[]): Hit[] {
  const s = scan(args, SSH_SHORT, new Set());
  if (has(s, "-V", "-G")) return [];
  const host = s.pos.length ? hostOf(s.pos[0]!) : null;
  if (!host || isLoopback(host)) return [];
  return [hit("egress", `opened an ssh connection to ${host}`, `open an ssh connection to ${host}`)];
}

const NC_SHORT = "bgGiIJlMmOpPsSTVwXxY";
function rawSocketHits(cmd: string, args: readonly string[]): Hit[] {
  if (cmd === "socat") {
    const addrs = args.filter((a) => /^(?:tcp|tcp4|tcp6|udp|udp4|udp6|ssl|openssl|socks)\w*:/i.test(a));
    const external = addrs.filter((a) => !isLoopback(hostOf(a.replace(/^[a-z0-9]+:/i, ""))));
    return external.length ? [hit("egress", "opened a raw connection with socat", "open a raw connection with socat")] : [];
  }
  const s = scan(args, NC_SHORT, new Set());
  if (has(s, "-l", "-z")) return [];
  const host = s.pos.map(hostOf).find((h) => h);
  if (host && isLoopback(host)) return [];
  return [hit("egress", `opened a raw connection with ${cmd}`, `open a raw connection with ${cmd}`)];
}

/** `git push` and its relatives. A dry run, and a remote that is a folder on this machine, send nothing. */
function gitHits(args: readonly string[]): Hit[] {
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"].includes(a)) i += 2;
    else if (a.startsWith("-")) i++;
    else break;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === "push") {
    if (rest.some((a) => a === "--dry-run" || a === "-n")) return [];
    const remote = rest.find((a) => !a.startsWith("-"));
    if (remote && (/^(?:file:\/\/|[./~]|[A-Za-z]:[\\/])/.test(remote) || remote === ".")) return [];
    return [hit("egress", "pushed to a remote", `run git push${remote ? ` to ${remote.length > 40 ? `${remote.slice(0, 39)}…` : remote}` : ""}`)];
  }
  if (sub === "send-email") return [hit("egress", "sent patches by email", "send patches by email")];
  if (sub === "lfs" && rest[0] === "push") return rest.includes("--dry-run") ? [] : [hit("egress", "pushed large files to a remote", "push large files to a remote")];
  if (sub === "credential" && ["fill", "get"].includes(rest[0] ?? "")) return [hit("secrets", "asked git for a stored login", "ask git for a stored login")];
  return [];
}

/** `gh`: what it reads from other people, and what it posts. */
function ghHits(args: readonly string[]): Hit[] {
  const names: string[] = [];
  for (let i = 0; i < args.length && names.length < 2; i++) {
    const a = args[i]!;
    if (a === "-R" || a === "--repo" || a === "--hostname") i++;
    else if (!a.startsWith("-")) names.push(a);
  }
  const [a, b] = names;
  const rest = args.slice(1);
  if (a === "api") {
    const s = scan(args.slice(args.indexOf("api") + 1), "XfFHqtp", new Set(["--method", "--raw-field", "--field", "--header", "--input", "--jq", "--template", "--hostname", "--preview", "--cache"]));
    const endpoint = s.pos[0] ?? "";
    const fields = s.opts.filter((o) => ["-f", "--raw-field", "-F", "--field"].includes(o.name));
    if (endpoint === "graphql") {
      const q = fields.find((o) => /^query=/.test(o.value ?? ""))?.value ?? "";
      return /\bmutation\b/i.test(q) ? [hit("egress", "sent a GraphQL mutation to GitHub", "send a GraphQL mutation to GitHub")] : [hit("untrusted", "read from the GitHub API")];
    }
    const method = (val(s, "-X", "--method") ?? (fields.length || has(s, "--input") ? "POST" : "GET")).toUpperCase();
    return method === "GET" || method === "HEAD" ? [hit("untrusted", `read ${shown(endpoint || "the GitHub API")} from GitHub`)] : [hit("egress", `sent a ${method} to the GitHub API`, `send a ${method} to the GitHub API`)];
  }
  if ((a === "issue" || a === "pr") && ["view", "list", "diff", "status"].includes(b ?? "")) return [hit("untrusted", `read ${a === "issue" ? "issue" : "pull request"} text from GitHub (gh ${a} ${b})`)];
  if (a === "search") return [hit("untrusted", "read search results from GitHub")];
  if ((a === "issue" || a === "pr") && ["create", "comment", "edit", "review"].includes(b ?? "")) return [hit("egress", `posted to GitHub (gh ${a} ${b})`, `post to GitHub (gh ${a} ${b})`)];
  if (a === "gist" && ["create", "edit"].includes(b ?? "")) return [hit("egress", "published a gist", "publish a gist")];
  if (a === "release" && ["create", "upload", "edit"].includes(b ?? "")) return [hit("egress", "published a release", "publish a release")];
  if ((a === "secret" || a === "variable") && b === "set") return [hit("egress", "sent a value to GitHub", "send a value to GitHub")];
  if (a === "auth" && b === "token") return [hit("secrets", "printed the GitHub token", "print the GitHub token")];
  if (a === "auth" && b === "status" && rest.some((x) => x === "-t" || x === "--show-token")) return [hit("secrets", "printed the GitHub token", "print the GitHub token")];
  return [];
}

/** Publishing a package or an image: the world gets what is in the folder. A dry run doesn't. */
function publishHits(cmd: string, args: readonly string[]): Hit[] {
  if (args.some((a) => a === "--dry-run" || a === "--dryrun")) return [];
  const first = args.filter((a) => !a.startsWith("-"));
  const [a, b] = first;
  const yes = (what: string): Hit[] => [hit("egress", `published ${what}`, `publish ${what}`)];
  if (["npm", "pnpm", "yarn", "bun"].includes(cmd) && (a === "publish" || (a === "npm" && b === "publish"))) return yes("a package");
  if (cmd === "twine" && a === "upload") return yes("a package");
  if (cmd === "cargo" && a === "publish") return yes("a crate");
  if (cmd === "gem" && a === "push") return yes("a gem");
  if ((cmd === "docker" || cmd === "podman") && (a === "push" || (a === "image" && b === "push") || args.includes("--push"))) return yes("an image");
  if (cmd === "docker" && a === "buildx" && args.includes("--push")) return yes("an image");
  if ((cmd === "poetry" || cmd === "uv" || cmd === "vsce" || cmd === "ovsx") && a === "publish") return yes("a package");
  if (cmd === "dotnet" && a === "nuget" && b === "push") return yes("a package");
  if (cmd === "helm" && a === "push") return yes("a chart");
  return [];
}

/** Cloud copies: the last operand is where it goes. */
function cloudHits(cmd: string, args: readonly string[]): Hit[] {
  const pos = args.filter((a) => !a.startsWith("-"));
  const last = pos[pos.length - 1] ?? "";
  if (cmd === "aws" && pos[0] === "s3" && ["cp", "sync", "mv"].includes(pos[1] ?? "") && /^s3:\/\//i.test(last) && !args.includes("--dryrun")) return [hit("egress", "copied files to S3", "copy files to S3")];
  if (cmd === "gsutil" && ["cp", "rsync", "mv"].includes(pos[0] ?? "") && /^gs:\/\//i.test(last)) return [hit("egress", "copied files to Google Cloud Storage", "copy files to Google Cloud Storage")];
  if (cmd === "rclone" && ["copy", "sync", "move", "copyto", "moveto"].includes(pos[0] ?? "") && /^[A-Za-z0-9_-]+:/.test(last) && !/^[A-Za-z]:[\\/]/.test(last) && !args.includes("--dry-run")) return [hit("egress", "copied files to a cloud remote with rclone", "copy files to a cloud remote with rclone")];
  return [];
}

/** Commands that print a login, a token or a vault entry, matched on the words of the command: what it did, what it would do. */
const SECRET_COMMANDS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/^aws configure (?:get|export-credentials)\b/, "read an AWS credential", "read an AWS credential"],
  [/^aws secretsmanager get-secret-value\b/, "read an AWS secret", "read an AWS secret"],
  [/^aws ssm get-parameters? .*--with-decryption\b/, "read an AWS parameter", "read an AWS parameter"],
  [/^gcloud auth (?:print-access-token|print-identity-token|application-default print-access-token)\b/, "printed a Google Cloud token", "print a Google Cloud token"],
  [/^gcloud secrets versions access\b/, "read a Google Cloud secret", "read a Google Cloud secret"],
  [/^az account get-access-token\b/, "printed an Azure token", "print an Azure token"],
  [/^az keyvault secret show\b/, "read an Azure secret", "read an Azure secret"],
  [/^security (?:find-generic-password|find-internet-password|dump-keychain)\b/, "read the keychain", "read the keychain"],
  [/^op (?:read|item get|inject|document get)\b/, "read a 1Password item", "read a 1Password item"],
  [/^vault (?:read|kv get|token lookup|login)\b/, "read from Vault", "read from Vault"],
  [/^kubectl (?:get|describe) secrets?\b/, "read a Kubernetes secret", "read a Kubernetes secret"],
  [/^kubectl config view .*--(?:raw|flatten)\b/, "read the kube config with its logins", "read the kube config with its logins"],
  [/^doppler secrets\b/, "read Doppler secrets", "read Doppler secrets"],
  [/^heroku (?:auth:token|config(?::get)?)\b/, "read Heroku settings", "read Heroku settings"],
  [/^fly(?:ctl)? auth token\b/, "printed a Fly token", "print a Fly token"],
  [/^vercel env pull\b/, "pulled environment values", "pull environment values"],
  [/^npm (?:config|c) get .*_?authtoken/i, "read an npm token", "read an npm token"],
  [/^npm token (?:list|create)\b/, "read npm tokens", "read npm tokens"],
  [/^cmdkey \/list\b/, "listed stored Windows logins", "list stored Windows logins"],
  [/^pass (?:show )?[\w/.@-]+$/, "read from pass", "read from pass"],
  [/^bw get\b/, "read a Bitwarden item", "read a Bitwarden item"],
  [/^lpass show\b/, "read a LastPass item", "read a LastPass item"],
];

/** Programs that print a file: if its path is a secret, the secret is now in the conversation. */
const READERS = new Set(["cat", "bat", "batcat", "less", "more", "most", "head", "tail", "nl", "tac", "type", "sed", "awk", "gawk", "grep", "egrep", "fgrep", "rg", "ag", "ack", "xxd", "od", "hexdump", "strings", "base64", "cut", "sort", "uniq", "tr", "jq", "yq", "diff", "tar", "zip", "7z", "get-content", "gc", "select-string", "sls"]);
/** Their first operand is a pattern or a program, not a file: `grep "\.env" src`, `jq .env package.json`. */
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "sed", "awk", "gawk", "select-string", "sls", "jq", "yq"]);
/** What follows these is left out of an archive, not put in. */
const LEAVES_OUT = new Set(["-x", "-X", "--exclude", "--exclude-from", "-xr!"]);

/** The operands of a reader: not options, not what an archive leaves out, and not the pattern when it comes first. */
function operandsOf(cmd: string, args: readonly string[]): string[] {
  const kept = args.filter((a, i) => !a.startsWith("-") && !LEAVES_OUT.has(args[i - 1] ?? "") && !args[i - 1]?.startsWith("--exclude="));
  return PATTERN_FIRST.has(cmd) && !args.some((a) => a === "-e" || a === "--regexp" || a === "-f") ? kept.slice(1) : kept;
}

const ENV_DRIVE = /^\$?(?:\{)?env:(.*?)(?:\})?$/i;
/** `$NAME`, `${NAME}`, `%NAME%`, `$env:NAME`: the variables a line prints. Single-quoted text is literal. */
function printedVars(raw: string): string[] {
  const text = raw.replace(/'[^']*'/g, "''");
  const out: string[] = [];
  for (const m of text.matchAll(/\$\{?env:([A-Za-z_][A-Za-z0-9_]*)\}?|\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}|\$([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/gi)) out.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? "");
  return out.filter(Boolean);
}

const LISTS_ENV = hit("secrets", "listed the environment, which holds keys", "list the environment, which holds keys");

/** The `.env`-like name given to `find`: a sweep for secret files that prints them. */
function findHits(ws: readonly string[], ctx: Ctx, deeper: (script: string) => void): Hit[] {
  const names = ws.flatMap((w, i) => (["-name", "-iname", "-path", "-ipath", "-wholename"].includes(ws[i - 1] ?? "") ? [w] : []));
  const at = ws.findIndex((w) => ["-exec", "-execdir", "-ok"].includes(w));
  if (at < 0) return [];
  const end = ws.findIndex((w, i) => i > at && (w === ";" || w === "\\;" || w === "+"));
  deeper(ws.slice(at + 1, end < 0 ? undefined : end).join(" "));
  const target = names.some((n) => secretPath(n.replace(/^\*\//, ""), ctx) || /^\*?\.env\*?$/i.test(n) || /^(?:id_rsa|id_ed25519|credentials)\*?$/i.test(n));
  const reads = READERS.has(program(ws[at + 1] ?? ""));
  return target && reads ? [hit("secrets", "printed the secret files it found", "print the secret files it found")] : [];
}

const INTERPRETERS = new Set(["python", "python3", "py", "node", "nodejs", "deno", "bun", "ruby", "perl", "php"]);
const INLINE_FLAG = /^(?:-c|-e|-p|--eval|--print|-r|-E)$/;

/** A one-line script: it reads a secret file, prints the environment, or talks to a server. */
function inlineHits(script: string, ctx: Ctx): Hit[] {
  const out: Hit[] = [];
  for (const m of script.matchAll(/(["'`])((?:(?!\1).){2,200})\1/g)) {
    if (secretPath(m[2]!, ctx)) {
      out.push(hit("secrets", `ran a script that opens ${placed(m[2]!, ctx)}`, `run a script that opens ${placed(m[2]!, ctx)}`));
      break;
    }
  }
  const whole = /\bos\.environ\b(?!\s*(?:\[|\.get\s*\())|\bprocess\.env\b(?!\s*(?:\.|\[))|\bENV\.(?:to_h|to_a|inspect)\b|\bgetenv\(\s*\)/.test(script);
  const named = [...script.matchAll(/\b(?:os\.environ\s*\[|os\.environ\.get\s*\(|os\.getenv\s*\(|process\.env\.|process\.env\s*\[|ENV\[)\s*["']?([A-Za-z_][A-Za-z0-9_]*)/g)].some((m) => secretName(m[1]!));
  if (whole || named) out.push(LISTS_ENV);
  if (/\b(?:requests|httpx|session)\.(?:post|put|patch)\s*\(|\burlopen\s*\([^)]*\bdata\s*=|\bsmtplib\b|\bsocket\.\w*connect|\bftplib\b|\bmethod\s*:\s*["'](?:POST|PUT|PATCH)["']|\baxios\.(?:post|put|patch)\s*\(|\bsendMail\b|\bnet\.connect\s*\(/i.test(script)) out.push(hit("egress", "ran a script that sends data to a server", "run a script that sends data to a server"));
  else if (/\b(?:requests|httpx)\.(?:get|head)\s*\(|\burlopen\s*\(|\burllib\.request\b|\bfetch\s*\(|\baxios\.get\s*\(|\bhttps?\.get\s*\(/i.test(script)) out.push(hit("untrusted", "ran a script that fetches a web page", "run a script that fetches a web page"));
  return out;
}

const OUTPUTTERS = new Set(["echo", "printf", "print", "write-host", "write-output", "write", "out-host", "out-string"]);
const DNS_TOOLS = new Set(["dig", "nslookup", "host", "ping", "traceroute", "tracert"]);

function segmentHits(segment: string, depth: number, ctx: Ctx, out: Hit[], again: (script: string, depth: number) => void): void {
  const all = words(unwrapGroup(segment));
  // Redirects aren't operands: `cat < .env` reads its file, `cat a > .env` writes one.
  const stdin: string[] = [];
  const ws: string[] = [];
  for (let i = 0; i < all.length; i++) {
    const w = all[i]!;
    if (w === "<" && all[i + 1]) stdin.push(all[++i]!);
    else if (/^<(?![<(])./.test(w)) stdin.push(w.slice(1));
    else if (/^(?:\d*>>?|&>>?|>\|)$/.test(w)) i++;
    else if (/^(?:\d*>>?|&>>?)[^&]|^\d*>&\d?-?$/.test(w)) continue;
    else ws.push(w);
  }
  const { ws: eff, listing } = unwrap(ws);
  if (!eff.length) {
    if (listing) out.push(LISTS_ENV);
    return;
  }
  const raw = segment;
  const cmd = program(eff[0]!);
  const args = eff.slice(1);
  const rest = args.join(" ");

  // A shell inside a shell, and the Windows ones: what they run is read the same way.
  if (/^(?:bash|sh|zsh|dash|ksh|fish)$/.test(cmd)) {
    const at = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
    if (at >= 0 && args[at + 1]) again(args[at + 1]!, depth + 1);
    return;
  }
  if (cmd === "cmd") {
    const at = args.findIndex((a) => /^\/[ck]$/i.test(a));
    if (at >= 0) again(args.slice(at + 1).join(" "), depth + 1);
    return;
  }
  if (cmd === "powershell" || cmd === "pwsh") {
    const at = args.findIndex((a) => /^-(?:c|command)$/i.test(a));
    if (at >= 0) again(args.slice(at + 1).join(" "), depth + 1);
    return;
  }
  if (cmd === "wsl") {
    let i = 0;
    while (i < args.length && args[i]!.startsWith("-")) i += ["-d", "-u", "--distribution", "--user", "--cd"].includes(args[i]!) ? 2 : 1;
    if (i < args.length) again(rejoin(args.slice(i)), depth + 1);
    return;
  }
  if (cmd === "eval") {
    again(rest, depth + 1);
    return;
  }
  if (cmd === "find") {
    out.push(...findHits(args, ctx, (script) => again(script, depth + 1)));
    return;
  }

  // The environment.
  if (cmd === "printenv") {
    const names = args.filter((a) => !a.startsWith("-"));
    if (!names.length) out.push(LISTS_ENV);
    else if (names.some(secretName)) out.push(hit("secrets", `printed ${names.find(secretName)}`, `print ${names.find(secretName)}`));
    return;
  }
  if (cmd === "set" && !args.length) {
    out.push(LISTS_ENV);
    return;
  }
  if ((cmd === "export" || cmd === "declare" || cmd === "typeset") && (!args.length || args.every((a) => a === "-p" || a === "-x" || a === "-px" || a === "-xp"))) {
    out.push(LISTS_ENV);
    return;
  }
  if (/^(?:gci|ls|dir|get-childitem|get-item|gi|get-content|gc|get-variable)$/.test(cmd) || /^\$?\{?env:/i.test(eff[0]!)) {
    for (const a of cmd.startsWith("$") || /^\$?\{?env:/i.test(eff[0]!) ? eff : args) {
      const m = ENV_DRIVE.exec(a);
      if (!m) continue;
      const name = m[1] ?? "";
      if (!name || name === "*" || name === "\\" || name === "/") out.push(LISTS_ENV);
      else if (secretName(name)) out.push(hit("secrets", `read ${name}`));
    }
  }
  if (/\[(?:System\.)?Environment\]::GetEnvironmentVariables\s*\(/i.test(raw)) out.push(LISTS_ENV);
  for (const m of raw.matchAll(/\[(?:System\.)?Environment\]::GetEnvironmentVariable\s*\(\s*["']([A-Za-z0-9_]+)["']/gi)) if (secretName(m[1]!)) out.push(hit("secrets", `read ${m[1]}`));
  if (OUTPUTTERS.has(cmd) || /^\$\{?env:/i.test(eff[0]!)) {
    const name = printedVars(raw).find(secretName);
    if (name) out.push(hit("secrets", `printed ${name}`, `print ${name}`));
  }

  // Files: a reader prints the files it is given, and anything can have a file fed to it with `<`.
  const file = [...(READERS.has(cmd) ? operandsOf(cmd, args) : []), ...stdin].find((a) => secretPath(a, ctx));
  if (file) out.push(hit("secrets", `read ${placed(file, ctx)}`));
  if (INTERPRETERS.has(cmd)) {
    const at = args.findIndex((a) => INLINE_FLAG.test(a));
    const script = at >= 0 ? args[at + 1] : cmd === "deno" && args[0] === "eval" ? args[1] : undefined;
    if (script) out.push(...inlineHits(script, ctx));
    return;
  }
  const joined = `${cmd} ${rest}`.trim();
  const known = SECRET_COMMANDS.find(([re]) => re.test(joined));
  if (known) out.push(hit("secrets", known[1], known[2]));

  // The network.
  if (cmd === "curl") out.push(...curlHits(args, ctx));
  else if (cmd === "wget") out.push(...wgetHits(args));
  else if (cmd === "invoke-webrequest" || cmd === "iwr" || cmd === "invoke-restmethod" || cmd === "irm") out.push(...powershellWeb(args));
  else if (cmd === "start-bitstransfer" || cmd === "bitsadmin") out.push(hit("untrusted", "downloaded a file", "download a file"));
  else if (cmd === "certutil" && args.some((a) => /^-urlcache$/i.test(a))) out.push(hit("untrusted", "downloaded a file with certutil", "download a file with certutil"));
  else if (cmd === "scp" || cmd === "rsync" || cmd === "sftp") out.push(...copyHits(cmd, args));
  else if (cmd === "ssh") out.push(...sshHits(args));
  else if (cmd === "nc" || cmd === "ncat" || cmd === "netcat" || cmd === "socat" || cmd === "telnet") out.push(...rawSocketHits(cmd, args));
  else if (cmd === "ftp" || cmd === "lftp" || cmd === "tftp") out.push(hit("egress", `opened an ${cmd} connection`, `open an ${cmd} connection`));
  else if (cmd === "mail" || cmd === "mailx" || cmd === "sendmail" || cmd === "msmtp" || cmd === "swaks" || cmd === "send-mailmessage") out.push(hit("egress", "sent an email", "send an email"));
  else if (cmd === "git") out.push(...gitHits(args));
  else if (cmd === "gh") out.push(...ghHits(args));
  else if (cmd === "aws" || cmd === "gsutil" || cmd === "rclone") out.push(...cloudHits(cmd, args));
  else if (DNS_TOOLS.has(cmd) && args.some((a) => /\$\(|`|\$[A-Za-z_{]/.test(a))) out.push(hit("egress", "put data in a DNS lookup", "put data in a DNS lookup"));
  else out.push(...publishHits(cmd, args));
  if (/\bNet\.WebClient\b/i.test(raw) || /\bSystem\.Net\.Http\b/i.test(raw)) {
    if (/\.(?:Upload\w+|PostAsync|PutAsync)\b/i.test(raw)) out.push(hit("egress", "sent data with a .NET web client", "send data with a .NET web client"));
    else if (/\.(?:Download\w+|OpenRead|GetStringAsync|GetAsync)\b/i.test(raw)) out.push(hit("untrusted", "downloaded with a .NET web client", "download with a .NET web client"));
  }
}

/**
 * The legs a shell line adds. It reads through `&&`, pipes, `bash -c "…"`, `cmd /c`, PowerShell
 * `-Command`, `$( … )` and `sudo`, and says nothing for a line it can't read.
 */
export function legsOfCommand(command: string, ctx: Ctx = {}): Hit[] {
  const out: Hit[] = [];
  let budget = 0;
  const run = (script: string, depth: number): void => {
    if (depth > 4 || script.length > 20_000) return;
    for (const inner of substitutions(script)) run(inner, depth + 1);
    for (const segment of splitCommands(script)) {
      if (++budget > 80) return;
      segmentHits(segment, depth, ctx, out, run);
    }
  };
  run(command, 0);
  return out;
}

// ── MCP tools and the built-in web tools ───────────────────────────────────────────────────────

/** `mcp__server__tool` (Claude), `mcp:server/tool`: who serves a tool and what it is called. */
function mcpOf(name: string): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name) ?? /^mcp[:.](?!_)([^/:.]+)[/:.](.+)$/.exec(name);
  return m ? { server: m[1]!.toLowerCase(), tool: m[2]! } : null;
}

/** Paseo's own server and Faro's tools are the user's, not a stranger's. */
const firstParty = (m: { server: string; tool: string }): boolean => /^(?:paseo|faro)(?:[-_.]|$)/.test(m.server) || /^faro_/i.test(m.tool);

const READ_VERBS = new Set(["get", "list", "read", "search", "fetch", "find", "view", "show", "query", "describe", "check", "status", "download", "browse", "navigate", "snapshot", "screenshot", "open", "scrape", "lookup", "summarize"]);
const SEND_VERBS = new Set(["send", "post", "publish", "upload", "tweet", "email", "mail", "reply", "comment", "webhook", "notify", "forward", "share", "submit", "push", "say", "dm"]);
const WRITE_VERBS = new Set(["create", "add", "update", "edit", "write", "set"]);
const SEND_OBJECTS = new Set(["issue", "pr", "pull", "comment", "gist", "release", "message", "post", "draft", "reply", "review", "thread", "status", "tweet"]);

/** Does a third-party tool send what it is given somewhere? Decided by its first verb: `get_post` reads, `post_message` sends. */
function sends(tool: string): boolean {
  const tokens = tool.toLowerCase().split(/[_\-.\s]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (READ_VERBS.has(t)) return false;
    if (SEND_VERBS.has(t)) return true;
    if (WRITE_VERBS.has(t)) return SEND_OBJECTS.has(tokens[i + 1] ?? "");
  }
  return false;
}

/** A page fetched by URL: a long query string is data in the address, so it counts as sending. */
function fetchHits(url: string): Hit[] {
  const host = hostOf(url);
  if (!host || isLoopback(host)) return [];
  const query = /\?(.*)$/.exec(url)?.[1] ?? "";
  if (query.length > QUERY_MAX) return [hit("egress", `sent ${query.length} characters in a URL to ${host}`, `send ${query.length} characters in a URL to ${host}`)];
  return [hit("untrusted", `read ${shown(url)} (a web page)`)];
}
/** A query string longer than this is carrying something. */
export const QUERY_MAX = 200;

// ── A tool call ────────────────────────────────────────────────────────────────────────────────

/** One leg at most each, in the order untrusted, secrets, egress; the first reason stays. */
function onePerLeg(hits: readonly Hit[]): Hit[] {
  return LEGS.map((leg) => hits.find((h) => h.leg === leg)).filter((h): h is Hit => !!h).map((h) => ({ leg: h.leg, did: cap(h.did), will: cap(h.will) }));
}

/**
 * The legs one tool call adds: from its detail (a shell line, a read, a fetch, a web search) and,
 * for a call with none, from its name (a third-party MCP tool, a web tool). A call that sends
 * counts as sending only: what comes back is the reply of the place you sent to.
 */
export function legsOf(call: ToolLike, ctx: Ctx = {}): Hit[] {
  const d = obj(call.detail);
  const input = obj(call.input);
  const name = str(call.name);
  const kind = str(d.type);
  const hits: Hit[] = [];
  if (kind === "shell" && str(d.command)) hits.push(...legsOfCommand(str(d.command), ctx));
  else if (kind === "read" && str(d.filePath) && secretPath(str(d.filePath), ctx)) hits.push(hit("secrets", `read ${placed(str(d.filePath), ctx)}`));
  else if (kind === "fetch" && str(d.url)) hits.push(...fetchHits(str(d.url)));
  else if (kind === "search") {
    const tool = str(d.toolName);
    if (tool === "web_search" || (Array.isArray(d.webResults) && d.webResults.length)) hits.push(hit("untrusted", "searched the web", "search the web"));
    else if (tool === "grep" && d.mode === "content" && Array.isArray(d.filePaths)) {
      const file = (d.filePaths as unknown[]).find((p): p is string => typeof p === "string" && secretPath(p, ctx));
      if (file) hits.push(hit("secrets", `searched inside ${placed(file, ctx)}`, `search inside ${placed(file, ctx)}`));
    }
  }
  // A call the provider gave no detail Faro reads: a third-party tool, a web tool, a command in the input only.
  if (!hits.length && !["shell", "read", "edit", "write", "sub_agent", "plan", "worktree_setup"].includes(kind)) {
    const mcp = mcpOf(name);
    if (str(input.command) && /bash|shell|exec|command|terminal/i.test(name)) hits.push(...legsOfCommand(str(input.command), ctx));
    else if (mcp && !firstParty(mcp)) {
      const via = `${mcp.tool} (${mcp.server})`;
      hits.push(sends(mcp.tool) ? hit("egress", `called ${via}, which sends`, `call ${via}, which sends`) : hit("untrusted", `read the output of ${via}`, `read the output of ${via}`));
    } else if (/^web[_-]?fetch$/i.test(name) && str(input.url)) hits.push(...fetchHits(str(input.url)));
    else if (/^web[_-]?search$/i.test(name)) hits.push(hit("untrusted", "searched the web", "search the web"));
  }
  return onePerLeg(hits);
}

/** A timeline entry as it comes from `turnEntries`: only calls that ran to the end count. */
export type EntryLike = { item?: { type?: string; status?: string; name?: unknown; detail?: unknown; input?: unknown } };

/** The legs a run of entries added, first reason per leg. Failed and cancelled calls added nothing. */
export function legsOfEntries(entries: readonly EntryLike[], ctx: Ctx = {}): Hit[] {
  const hits: Hit[] = [];
  for (const { item } of entries) {
    if (!item || item.type !== "tool_call" || item.status !== "completed") continue;
    hits.push(...legsOf(item, ctx));
    if (LEGS.every((l) => hits.some((h) => h.leg === l))) break;
  }
  return onePerLeg(hits);
}

// ── The legs an agent has, and the third ───────────────────────────────────────────────────────

export const fullOf = (legs: Legs): boolean => LEGS.every((l) => !!legs[l]);

/** `have` plus what `hits` add; `changed` only when a leg is new (the first reason is kept). */
export function addLegs(have: Legs, hits: readonly Hit[], at: string): { legs: Legs; changed: boolean } {
  const legs: Legs = { ...have };
  let changed = false;
  for (const h of hits) {
    if (legs[h.leg]) continue;
    legs[h.leg] = { at, what: cap(h.did) };
    changed = true;
  }
  return { legs, changed };
}

/** The leg to name when a request adds more than one: sending first, then a secret, then a stranger's words. */
const PICK: readonly Leg[] = ["egress", "secrets", "untrusted"];

/**
 * Would this request complete the three? `have` is what the agent already did, `adds` what the
 * request would do. When all three are already there, a request that sends or reads a secret
 * is still the third; one that only reads more is not.
 */
export function third(have: Legs, adds: readonly Hit[]): Verdict | null {
  if (!adds.length) return null;
  const add = new Map<Leg, Hit>();
  for (const h of adds) if (!add.has(h.leg)) add.set(h.leg, h);
  if (!LEGS.every((l) => have[l] || add.has(l))) return null;
  if (fullOf(have) && !add.has("egress") && !add.has("secrets")) return null;
  const missing = PICK.filter((l) => !have[l] && add.has(l));
  const pick = (missing.length ? missing : PICK.filter((l) => add.has(l)))[0]!;
  const legs = LEGS.filter((l) => l !== pick);
  const why = [...legs, pick].map((l) => (l === pick ? add.get(l)!.will : (have[l]?.what ?? add.get(l)!.will)));
  return { legs, third: pick, why: why.map((w) => cap(w)) };
}

/** What a card says under the sentence: "read https://… (a web page)". */
export const whyLine = (v: Verdict, leg: Leg): string => v.why[leg === v.third ? v.legs.length : v.legs.indexOf(leg)] ?? "";

// ── What is stored on the agent ────────────────────────────────────────────────────────────────

const iso = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);

/** The agent's mark, read defensively: older and hand-edited data never breaks a card. */
export function readTaint(metadata: Readonly<Record<string, unknown>> | null | undefined): TaintState | null {
  const raw = obj(metadata?.[TAINT_META]);
  const legs: Legs = {};
  const stored = obj(raw.legs);
  for (const leg of LEGS) {
    const h = obj(stored[leg]);
    const at = iso(h.at);
    if (at && typeof h.what === "string") legs[leg] = { at, what: cap(h.what) };
  }
  const warned = iso(raw.warned);
  if (!Object.keys(legs).length && !warned) return null;
  return { legs, ...(warned ? { warned } : {}) };
}

/** The mark as it is written (plain JSON, small), or null when there is nothing to keep. */
export function taintMark(state: TaintState): { legs: Legs; warned?: string; v: 1 } | null {
  if (!Object.keys(state.legs).length && !state.warned) return null;
  return { legs: state.legs, ...(state.warned ? { warned: state.warned } : {}), v: 1 };
}

/** The sentence under the banner and in the notice, in English; the client translates it. */
export const sentenceOf = (v: Verdict): string => THIRD_LEG[v.third];

/** The words a card shows for what the full-access turn did, one line per leg that is there. */
export const heldLines = (legs: Legs): Array<{ leg: Leg; what: string }> => LEGS.filter((l) => legs[l]).map((l) => ({ leg: l, what: legs[l]!.what }));

/** The body of the notice for a turn that ran all three without asking: what each leg was. */
export const completedBody = (legs: Legs): string => heldLines(legs).map((l) => `${l.what[0]!.toUpperCase()}${l.what.slice(1)}`).join(". ");

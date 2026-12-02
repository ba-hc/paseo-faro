/**
 * Settings the change needs (Faro 1.18 C): the environment variables a branch starts or stops reading, and whether each one is declared
 * where this repository declares its settings (an example .env file, compose, a Dockerfile, CI, deploy manifests, the docs). Agents
 * often add `process.env.STRIPE_KEY` and forget the example file, the CI secret and the README; the app then fails only after it is
 * deployed. Pure and model-free: readers for the ways code reads a variable, small line-based parsers for the files that declare one
 * (no YAML library), and the words. `server/envs.ts` runs git and feeds these.
 *
 * Only names ever travel. A value in a local `.env` is dropped at the `=` (see `localNames`), and nothing here keeps a value from a
 * declaration file either.
 */
import { isTestFile } from "./hardchecks";

// ── Names ──────────────────────────────────────────────────────────────────────────────────────

/** A setting's name: upper case, digits and underscores, starting with a letter. Anything else (a dynamic name, a lower case key) isn't one. */
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
export const isEnvName = (name: string): boolean => NAME.test(name);

/**
 * Names the system, a shell, a runtime, a package manager or a CI or hosting platform sets itself. Code reads them all the time and
 * says nothing about what this repository needs, so they are never reported (a read of `GITHUB_TOKEN` is the workflow's, not the
 * app's). Kept short and plain on purpose: a name the repository really does declare for itself stays visible.
 */
const WELL_KNOWN: ReadonlySet<string> = new Set([
  // The shell, the login and the machine
  "PATH", "HOME", "USER", "USERNAME", "LOGNAME", "PWD", "OLDPWD", "SHELL", "SHLVL", "TMPDIR", "TMP", "TEMP", "TERM", "TERM_PROGRAM",
  "COLORTERM", "COLUMNS", "LINES", "LANG", "LANGUAGE", "TZ", "HOSTNAME", "EDITOR", "VISUAL", "PAGER", "DISPLAY", "UID", "EUID", "OSTYPE",
  "NO_COLOR", "FORCE_COLOR", "SSH_AUTH_SOCK", "SUDO_USER",
  // Windows
  "OS", "COMPUTERNAME", "USERDOMAIN", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMDATA", "SYSTEMROOT", "WINDIR",
  "COMSPEC", "PATHEXT", "HOMEDRIVE", "HOMEPATH", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  // Runtimes and build tools
  "NODE_ENV", "NODE_OPTIONS", "NODE_PATH", "NODE_DEBUG", "NODE_NO_WARNINGS", "NODE_EXTRA_CA_CERTS", "NODE_TEST_CONTEXT", "NODE_V8_COVERAGE",
  "PYTHONPATH", "PYTHONHOME", "PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE", "PYTHONIOENCODING", "PYTHONHASHSEED", "PYTHONUTF8", "VIRTUAL_ENV",
  "GOPATH", "GOROOT", "GOOS", "GOARCH", "GOFLAGS", "GOPROXY", "GOMODCACHE", "GOCACHE", "JAVA_HOME", "RUST_BACKTRACE", "RUSTFLAGS", "OUT_DIR",
  // CI and hosting platforms that set their own
  "CI", "CONTINUOUS_INTEGRATION", "BUILD_NUMBER", "BUILD_ID", "JENKINS_URL", "TRAVIS", "CIRCLECI", "APPVEYOR", "TF_BUILD", "BUILDKITE", "DRONE",
  "GITLAB_CI", "TEAMCITY_VERSION", "NETLIFY", "VERCEL", "NEXT_RUNTIME", "NEXT_PHASE", "RENDER", "RENDER_EXTERNAL_URL", "RENDER_EXTERNAL_HOSTNAME",
  "RENDER_SERVICE_ID", "RENDER_SERVICE_NAME", "RENDER_GIT_COMMIT", "RENDER_INSTANCE_ID", "DYNO", "K_SERVICE", "K_REVISION", "K_CONFIGURATION",
  "FLY_APP_NAME", "FLY_REGION", "FLY_ALLOC_ID", "FLY_MACHINE_ID", "FLY_PUBLIC_IP", "FLY_PRIVATE_IP", "FLY_IMAGE_REF", "LAMBDA_TASK_ROOT",
  "KUBERNETES_SERVICE_HOST", "KUBERNETES_SERVICE_PORT",
]);
const WELL_KNOWN_PREFIXES: readonly string[] = ["GITHUB_", "RUNNER_", "VERCEL_", "XDG_", "LC_", "CARGO_", "CI_", "CIRCLE_", "TRAVIS_", "BITBUCKET_", "BUILDKITE_", "DRONE_", "JENKINS_", "CODEBUILD_", "AWS_LAMBDA_"];

/** Whether the name is one a system or platform sets, so reading it isn't a setting this repository needs. */
export function isWellKnown(name: string): boolean {
  return WELL_KNOWN.has(name) || WELL_KNOWN_PREFIXES.some((p) => name.startsWith(p));
}

/** What Vite and its kin put on `import.meta.env` themselves. */
const BUNDLER_NAMES: ReadonlySet<string> = new Set(["MODE", "DEV", "PROD", "SSR", "BASE_URL"]);

// ── Reading code ───────────────────────────────────────────────────────────────────────────────

/** `required`: the code gives no default (it fails or gets nothing when the variable is missing). `default`: it gives one. `optional`: it is made to cope (`LookupEnv`, `option_env!`). */
export type EnvMode = "required" | "default" | "optional";
export type EnvRead = { name: string; line: number; mode: EnvMode };

export type Lang = "js" | "py" | "go" | "rs" | "rb" | "java" | "cs" | "php" | "ex";

const EXTENSIONS: Readonly<Record<string, Lang>> = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", vue: "js", svelte: "js", astro: "js",
  py: "py",
  go: "go",
  rs: "rs",
  rb: "rb", rake: "rb", ru: "rb", erb: "rb",
  java: "java", kt: "java", kts: "java", scala: "java", groovy: "java",
  cs: "cs",
  php: "php",
  ex: "ex", exs: "ex",
};

/** The file extensions whose code Faro reads, for `git` pathspecs (`*.ts`). */
export const SOURCE_GLOBS: readonly string[] = Object.keys(EXTENSIONS).map((e) => `*.${e}`);

export function langOf(path: string): Lang | null {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? "";
  // Built and minified files are somebody else's reads.
  if (/\.min\.[cm]?js$/i.test(base) || /\.d\.[cm]?ts$/i.test(base)) return null;
  const dot = base.lastIndexOf(".");
  return dot < 0 ? null : (EXTENSIONS[base.slice(dot + 1).toLowerCase()] ?? null);
}

/** Whether a file's reads count: tests set and read variables for their own sake. */
export const countsAsCode = (path: string): boolean => !!langOf(path) && !isTestFile(path) && !/(?:^|\/)(?:fixtures?|mocks?|__mocks__|__snapshots__)\//i.test(path.replace(/\\/g, "/"));

const MAX_TEXT = 400 * 1024;
const MAX_LINE = 4000;

/** Where in a line a position is: code, inside a string, or after a comment began. A line is read from its start; a string that runs over lines isn't followed. */
function contextAt(line: string, col: number, lang: Lang): "code" | "string" | "comment" {
  const hash = lang === "py" || lang === "rb" || lang === "ex" || lang === "php";
  const slashes = lang !== "py" && lang !== "rb" && lang !== "ex";
  const trimmed = line.trimStart();
  if (slashes && /^(?:\*(?:[ \t]|\/|$)|\/\*)/.test(trimmed)) return "comment";
  // Strings that hold code: a JS template's `${…}`, a Ruby or Elixir `#{…}`.
  const holds = (quote: string, next: string, ch: string): boolean => (lang === "js" && quote === "`" && ch === "$" && next === "{") || ((lang === "rb" || lang === "ex") && quote === '"' && ch === "#" && next === "{");
  const quotes = lang === "js" || lang === "py" || lang === "rb" || lang === "php" || lang === "ex" ? `"'\`` : `"\``;
  let quote: string | null = null;
  const inside: Array<{ quote: string; depth: number }> = [];
  let depth = 0;
  for (let i = 0; i < col; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (holds(quote, line[i + 1] ?? "", ch)) {
        inside.push({ quote, depth });
        depth = 1;
        quote = null;
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (depth > 0) {
      if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        const back = inside.pop()!;
        quote = back.quote;
        depth = back.depth;
        continue;
      }
    }
    if (quotes.includes(ch)) {
      quote = ch;
      continue;
    }
    if (slashes && ch === "/" && (line[i + 1] === "/" || line[i + 1] === "*")) return "comment";
    if (hash && ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) return "comment";
  }
  return quote ? "string" : "code";
}

/** The text after a read, far enough to see a default, an assignment or a chained call. */
const tailOf = (text: string, end: number): string => text.slice(end, end + 240);

/** Where the call that began before `from` closes (just past its `)`), or -1. Strings aren't followed; a call that is longer than a screen isn't looked into. */
function closeCall(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < Math.min(text.length, from + 300); i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

/** A value follows: something other than the end of the expression. */
const VALUE = String.raw`(?![\s;,)\]}]|$)\S`;

const JS_ASSIGN = /^\s*(?:=(?![=>])|\+=|-=|\*=|\+\+|--)/;
const JS_DEFAULT = new RegExp(String.raw`^\s*(?:\?\?|\|\|)=?\s*(?!(?:throw|process\.exit)\b)${VALUE}`);
const PY_ASSIGN = /^\s*=(?!=)/;
const PY_OR = new RegExp(String.raw`^\s+or\s+${VALUE}`);
const PY_ARG = new RegExp(String.raw`^\s*,\s*(?:default\s*=\s*)?(?!None\b)(?!\))\S`);
const RB_ASSIGN = /^\s*=(?!=)/;
const RB_DEFAULT = new RegExp(String.raw`^\s*\|\|=?\s*${VALUE}`);

type Found = { name: string; index: number; mode: EnvMode | null; builtin?: boolean };

/** Every place a language's code reads a named variable, before the comment, string and name checks. */
function find(lang: Lang, text: string): Found[] {
  const out: Found[] = [];
  const each = (re: RegExp, take: (m: RegExpExecArray) => Found | null) => {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const hit = take(m);
      if (hit) out.push(hit);
      if (m[0].length === 0) re.lastIndex++;
    }
  };
  const tail = (m: RegExpExecArray): string => tailOf(text, m.index + m[0].length);
  const after = (m: RegExpExecArray, n = 0): string => (n ? text.slice(Math.max(0, m.index - n), m.index) : "");
  switch (lang) {
    case "js":
      // process.env.X, process.env["X"], import.meta.env.X, Bun.env.X
      each(/(?<![\w$.])(process\.env|import\.meta\.env|Bun\.env)(?:\.([A-Za-z_$][\w$]*)|\s*\[\s*(["'])([A-Za-z0-9_]+)\3\s*\])/g, (m) => {
        const t = tail(m);
        if (/\bdelete\s+$/.test(after(m, 12))) return null;
        const mode: EnvMode | null = JS_ASSIGN.test(t) ? null : JS_DEFAULT.test(t) ? "default" : "required";
        return { name: m[2] ?? m[4] ?? "", index: m.index, mode, builtin: m[1] === "import.meta.env" };
      });
      each(/(?<![\w$.])Deno\.env\.get\(\s*(["'])([A-Za-z0-9_]+)\1\s*\)/g, (m) => ({ name: m[2]!, index: m.index, mode: JS_DEFAULT.test(tail(m)) ? "default" : "required" }));
      break;
    case "py":
      each(/(?<![\w.])(?:os\.)?environ\s*\[\s*(["'])([A-Za-z0-9_]+)\1\s*\]/g, (m) => {
        const t = tail(m);
        return { name: m[2]!, index: m.index, mode: PY_ASSIGN.test(t) ? null : PY_OR.test(t) ? "default" : "required" };
      });
      each(/(?<![\w.])(?:os\.)?(?:environ\.get|getenv)\s*\(\s*(["'])([A-Za-z0-9_]+)\1(?=\s*[,)])/g, (m) => {
        const end = m.index + m[0].length;
        if (PY_ARG.test(tailOf(text, end))) return { name: m[2]!, index: m.index, mode: "default" };
        const close = closeCall(text, end);
        return { name: m[2]!, index: m.index, mode: close >= 0 && PY_OR.test(tailOf(text, close)) ? "default" : "required" };
      });
      break;
    case "go":
      each(/(?<![\w])os\.(Getenv|LookupEnv)\(\s*"([A-Za-z0-9_]+)"\s*\)/g, (m) => ({ name: m[2]!, index: m.index, mode: m[1] === "LookupEnv" ? "optional" : "required" }));
      break;
    case "rs":
      each(/(?<![\w])(?:std::)?env::var(?:_os)?\s*\(\s*"([A-Za-z0-9_]+)"\s*\)/g, (m) => {
        const t = tail(m);
        const mode: EnvMode = /^\s*\.\s*unwrap_or(?:_else|_default)?\b/.test(t) ? "default" : /^\s*\.\s*(?:ok|is_ok|is_err)\s*\(/.test(t) ? "optional" : "required";
        return { name: m[1]!, index: m.index, mode };
      });
      each(/(?<![\w])(option_env|env)!\s*\(\s*"([A-Za-z0-9_]+)"(?=\s*[,)])/g, (m) => ({ name: m[2]!, index: m.index, mode: m[1] === "option_env" ? "optional" : "required" }));
      break;
    case "rb":
      each(/(?<![\w.])ENV\s*\[\s*(["'])([A-Za-z0-9_]+)\1\s*\]/g, (m) => {
        const t = tail(m);
        return { name: m[2]!, index: m.index, mode: RB_DEFAULT.test(t) ? "default" : RB_ASSIGN.test(t) ? null : "required" };
      });
      each(/(?<![\w.])ENV\.fetch\(\s*(["'])([A-Za-z0-9_]+)\1\s*([,)])/g, (m) => {
        const end = m.index + m[0].length;
        if (m[3] === ",") return { name: m[2]!, index: m.index, mode: /^\s*nil\s*\)/.test(tailOf(text, end)) ? "optional" : "default" };
        return { name: m[2]!, index: m.index, mode: /^\s*(?:\{|do\b)/.test(tailOf(text, end)) ? "default" : "required" };
      });
      break;
    case "java":
      each(/(?<![\w])System\.getenv\(\s*"([A-Za-z0-9_]+)"\s*\)/g, (m) => ({ name: m[1]!, index: m.index, mode: /^\s*(?:\?:|\.orElse)/.test(tail(m)) ? "default" : "required" }));
      each(/(?<![\w])System\.getenv\(\)\s*\.\s*(getOrDefault|get)\(\s*"([A-Za-z0-9_]+)"(?=\s*[,)])/g, (m) => ({ name: m[2]!, index: m.index, mode: m[1] === "getOrDefault" ? "default" : "required" }));
      break;
    case "cs":
      each(/(?<![\w])Environment\.GetEnvironmentVariable\(\s*"([A-Za-z0-9_]+)"\s*(?:,[^)]*)?\)/g, (m) => ({ name: m[1]!, index: m.index, mode: /^\s*\?\?\s*\S/.test(tail(m)) ? "default" : "required" }));
      break;
    case "php":
      each(/(?<![\w$>:])getenv\(\s*(["'])([A-Za-z0-9_]+)\1\s*\)/g, (m) => ({ name: m[2]!, index: m.index, mode: /^\s*(?:\?:|\?\?|\|\|)\s*\S/.test(tail(m)) ? "default" : "required" }));
      each(/\$_ENV\s*\[\s*(["'])([A-Za-z0-9_]+)\1\s*\]/g, (m) => {
        const t = tail(m);
        return { name: m[2]!, index: m.index, mode: PY_ASSIGN.test(t) ? null : /^\s*(?:\?:|\?\?)\s*\S/.test(t) ? "default" : "required" };
      });
      // Laravel's helper: env('X'), env('X', 'default')
      each(/(?<![\w$>:])env\(\s*(["'])([A-Za-z0-9_]+)\1\s*([,)])/g, (m) => ({ name: m[2]!, index: m.index, mode: m[3] === "," ? "default" : "required" }));
      break;
    case "ex":
      each(/(?<![\w])System\.(get_env|fetch_env!?)\(\s*"([A-Za-z0-9_]+)"\s*([,)])/g, (m) => ({ name: m[2]!, index: m.index, mode: m[1] === "get_env" && m[3] === "," ? "default" : "required" }));
      break;
  }
  return out;
}

/** `const { A, B: b = "x" } = process.env`, over as many lines as it takes. */
const DESTRUCTURE = /\{([^{}]*)\}\s*=\s*(?:process\.env|import\.meta\.env|Bun\.env)(?![\w$.])/g;

/** The text with its comments replaced by spaces (newlines kept), so every position stays where it was. A `//` inside a string is a URL, not a comment. */
function blankComments(s: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < s.length) out += s[++i]!;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
    } else if (ch === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") {
        out += " ";
        i++;
      }
      i--;
    } else if (ch === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      const stop = end < 0 ? s.length : end + 2;
      out += s.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
    } else out += ch;
  }
  return out;
}

function destructured(text: string): Found[] {
  const out: Found[] = [];
  DESTRUCTURE.lastIndex = 0;
  for (let m = DESTRUCTURE.exec(text); m; m = DESTRUCTURE.exec(text)) {
    const builtin = m[0].includes("import.meta");
    const start = m.index + 1;
    const inner = blankComments(m[1]!);
    let depth = 0;
    let quote: string | null = null;
    let from = 0;
    const member = (to: number) => {
      const seg = inner.slice(from, to);
      const lead = seg.length - seg.trimStart().length;
      const k = /^(?:([A-Za-z_$][\w$]*)|(["'])([A-Za-z0-9_]+)\2)\s*(?::\s*[^=]+?)?\s*(=\s*[\s\S]*\S)?\s*$/.exec(seg.trimStart());
      if (k) out.push({ name: k[1] ?? k[3] ?? "", index: start + from + lead, mode: k[4] && k[4].slice(1).trim() ? "default" : "required", builtin });
      from = to + 1;
    };
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i]!;
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (ch === "," && depth === 0) member(i);
    }
    member(inner.length);
  }
  return out;
}

/**
 * The environment variables a file's code reads, with the line of each and whether the code gives a default. Names must be upper case
 * (`[A-Z][A-Z0-9_]{1,63}`): a dynamic name (`process.env[key]`, `"X_" + y`) is skipped, so are the well-known names the system sets, a
 * read inside a comment or a string, and an assignment (`process.env.X = "1"` sets, it doesn't read). Languages: JS and TS (also
 * `import.meta.env`, `Bun.env`, `Deno.env.get`, destructuring), Python, Go, Rust, Ruby, Java and Kotlin, C#, PHP, Elixir.
 */
export function readEnvReads(path: string, text: string): EnvRead[] {
  const lang = langOf(path);
  if (!lang || text.length > MAX_TEXT) return [];
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const lineOf = (index: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const found = [...find(lang, text), ...(lang === "js" ? destructured(text) : [])];
  const out: EnvRead[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    if (!f.mode || !NAME.test(f.name) || isWellKnown(f.name) || (f.builtin && BUNDLER_NAMES.has(f.name))) continue;
    const row = lineOf(f.index);
    const from = starts[row]!;
    const next = row + 1 < starts.length ? starts[row + 1]! - 1 : text.length;
    const line = text.slice(from, next).replace(/\r$/, "");
    if (line.length > MAX_LINE || contextAt(line, f.index - from, lang) !== "code") continue;
    const key = `${f.name}:${row + 1}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: f.name, line: row + 1, mode: f.mode });
  }
  return out.sort((a, b) => a.line - b.line || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// ── Your own .env, names only ──────────────────────────────────────────────────────────────────

/** The local files that hold values for this machine and are never committed. */
export const LOCAL_ENV_FILES: readonly string[] = [".env", ".env.local", ".env.development", ".env.development.local"];

/**
 * The names a local `.env` file sets. Each line is read up to its `=` and no further: the pattern below can only ever capture the name,
 * so the value (a password, a key) is never in a variable of this module, never logged and never returned. Lower case names are not
 * Faro's concern and are left out; so is a `#` comment line.
 */
export function localNames(text: string): string[] {
  const names = new Set<string>();
  const re = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) if (NAME.test(m[1]!)) names.add(m[1]!);
  return [...names].sort();
}

// ── What declares a setting ────────────────────────────────────────────────────────────────────

/** Where a repository declares its settings. */
export type Kind = "example" | "compose" | "docker" | "ci" | "k8s" | "deploy" | "docs";
export const KINDS: readonly Kind[] = ["example", "compose", "docker", "ci", "k8s", "deploy", "docs"];

/** Which kind of declaration a file is, by its path. Null for a file that declares nothing. */
export function declKind(path: string): Kind | null {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const b = (p.split("/").pop() ?? "").toLowerCase();
  if (/(?:^|\.)env(?:\.[\w-]+)*\.(?:example|sample|template|dist|defaults)$/.test(b) || b === "example.env") return "example";
  if (/^(?:docker-)?compose(?:[.-][\w.-]*)?\.ya?ml$/.test(b)) return "compose";
  if (/^dockerfile(?:\.[\w.-]+)?$/.test(b) || /\.dockerfile$/.test(b)) return "docker";
  if (/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(p) || b === ".gitlab-ci.yml" || b === ".gitlab-ci.yaml") return "ci";
  if (["fly.toml", "render.yaml", "render.yml", "app.json", "vercel.json", "netlify.toml", "wrangler.toml"].includes(b)) return "deploy";
  if (b.endsWith(".md") && (!p.includes("/") || /^docs\/./i.test(p))) return "docs";
  if (/\.ya?ml$/.test(b) && /(?:^|\/)(?:\.?k8s|kube|kubernetes|deploy|deployments?|manifests?|helm|charts?|infra|overlays|kustomize)\//i.test(p)) return "k8s";
  return null;
}

/** Pathspecs for `git ls-files` that reach every file `declKind` could name; the rest is filtered by `declKind`. */
export const DECLARATION_GLOBS: readonly string[] = [
  "*.example", "*.sample", "*.template", "*.dist", "*.defaults", "example.env", "*compose*.y*ml", "*ockerfile*", ".github/workflows/*", "*.gitlab-ci.y*ml",
  "*fly.toml", "*render.y*ml", "*app.json", "*vercel.json", "*netlify.toml", "*wrangler.toml", ":(glob)*.md", ":(glob)docs/**/*.md",
  ...["k8s", ".k8s", "kube", "kubernetes", "deploy", "deployment", "deployments", "manifests", "manifest", "helm", "charts", "chart", "infra", "overlays", "kustomize"].map((d) => `:(glob)**/${d}/**`),
];

const unquote = (s: string): string => s.trim().replace(/^(["'])(.*)\1$/, "$2");
const sortedNames = (names: Iterable<string>): string[] => [...new Set([...names].filter((n) => NAME.test(n)))].sort();

/** `.env.example`: `NAME=value`, `export NAME=value`, and a commented-out `# NAME=value` (an optional setting the file still documents). */
export function exampleNames(text: string): string[] {
  const out: string[] = [];
  const re = /^[ \t]*(?:#[ \t]*)?(?:export[ \t]+)?([A-Z][A-Z0-9_]{1,63})[ \t]*=/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1]!);
  return sortedNames(out);
}

/**
 * The names under a `key:` in YAML, wherever it appears: map keys (`FOO: bar`), list items (`- FOO=bar`, `- FOO`) and items that are maps
 * with a `name:` or a `key:` (a Kubernetes `env`, Render's `envVars`). A flow value (`[A=1, B]`, `{A: 1}`) is read too. Names that aren't
 * upper case are dropped by the caller, which is what keeps `value:` and `description:` out.
 */
export function yamlNames(text: string, keys: readonly string[]): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  const indentOf = (l: string): number => l.length - l.trimStart().length;
  const skip = (l: string): boolean => !l.trim() || l.trim().startsWith("#");
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)(?:-\s+)?([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/.exec(lines[i]!);
    if (!head || !keys.includes(head[2]!)) continue;
    const base = head[1]!.length;
    const raw = (head[3] ?? "").trim();
    const inline = raw.startsWith("#") ? "" : raw.replace(/\s+#.*$/, "");
    if (inline.startsWith("[") || inline.startsWith("{")) {
      for (const part of inline.slice(1, inline.endsWith("]") || inline.endsWith("}") ? -1 : undefined).split(",")) {
        const k = /^\s*["']?([A-Za-z_][A-Za-z0-9_]*)/.exec(part);
        if (k) out.push(k[1]!);
      }
      continue;
    }
    if (inline) continue;
    // The block: deeper lines, and list items at the key's own indent.
    let first = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (skip(l)) continue;
      const ind = indentOf(l);
      const item = l.trimStart().startsWith("- ");
      if (ind < base || (ind === base && !item)) break;
      if (first < 0) first = ind;
      const body = l.trimStart().replace(/^-\s+/, "");
      const asItem = /^["']?([A-Za-z_][A-Za-z0-9_]*)(?:=|["']?\s*(?:#.*)?$)/.exec(body);
      if (item && asItem) out.push(asItem[1]!);
      const field = /^(?:name|key):\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*(?:#.*)?$/.exec(body);
      if (field) out.push(field[1]!);
      else if (!item && ind === first) {
        const entry = /^["']?([A-Za-z_][A-Za-z0-9_]*)["']?:(?:\s|$)/.exec(body);
        if (entry) out.push(entry[1]!);
      } else if (item && ind === first) {
        const entry = /^([A-Za-z_][A-Za-z0-9_]*):(?:\s|$)/.exec(body);
        if (entry) out.push(entry[1]!);
      }
    }
  }
  return sortedNames(out);
}

/** `${NAME}`, `${NAME:-default}` and `$NAME` in a compose file; `$$NAME` is an escape for a literal `$`. */
export function substitutedNames(text: string): string[] {
  const out: string[] = [];
  const re = /(?<!\$)\$(?:\{([A-Za-z_][A-Za-z0-9_]*)(?:[:?+-][^}]*)?\}|([A-Z][A-Z0-9_]*))/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? "");
  return sortedNames(out);
}

/** A Dockerfile's `ENV NAME=value NAME2=value`, `ENV NAME value` and `ARG NAME[=default]`, with `\` continuations. */
export function dockerNames(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const head = /^\s*(ENV|ARG)\s+(.*)$/i.exec(raw);
    if (!head) continue;
    const pair = /\s*([A-Za-z_][A-Za-z0-9_]*)(?:=("(?:[^"\\]|\\.)*"|'[^']*'|\S*))?/y;
    const rest = head[2]!;
    pair.lastIndex = 0;
    for (let m = pair.exec(rest); m; m = pair.exec(rest)) {
      out.push(m[1]!);
      // `ENV NAME value`: the old form has one name and the rest is its value.
      if (m[2] === undefined && head[1]!.toUpperCase() === "ENV") break;
    }
  }
  return sortedNames(out);
}

/** The keys of the tables of a TOML file that `wanted` names, and of inline tables such as `vars = { A = "1" }`. */
export function tomlNames(text: string, wanted: (table: string) => boolean, inlineKeys: readonly string[] = []): string[] {
  const out: string[] = [];
  let table = "";
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
    if (header) {
      table = header[1]!.replace(/\s+/g, "");
      continue;
    }
    const inline = /^\s*([A-Za-z0-9_-]+)\s*=\s*\{(.*)\}/.exec(line);
    if (inline && inlineKeys.includes(inline[1]!)) {
      for (const k of inline[2]!.matchAll(/(?:^|,)\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*=/g)) out.push(k[1]!);
      continue;
    }
    if (!wanted(table)) continue;
    const key = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=/.exec(line);
    if (key) out.push(key[1] ?? key[2] ?? key[3] ?? "");
  }
  return sortedNames(out);
}

/** The keys of the `env` objects of a JSON deploy file (`app.json`, `vercel.json`'s `env` and `build.env`). Not JSON: nothing. */
export function jsonEnvNames(text: string): string[] {
  try {
    const v = JSON.parse(text) as { env?: unknown; build?: { env?: unknown } };
    const keys = (o: unknown): string[] => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);
    return sortedNames([...keys(v?.env), ...keys(v?.build?.env)]);
  } catch {
    return [];
  }
}

/** Every upper case word in a document: what the docs mention. A word is whole (`FOO_BAR`, not the `FOO` in it). */
export function mentionedNames(text: string): string[] {
  const out = new Set<string>();
  const re = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{1,63}(?![A-Za-z0-9_])/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.add(m[0]);
  return [...out];
}

/** The names a declaration file declares, by what kind of file it is. */
export function declaredNames(path: string, text: string): { kind: Kind; names: string[] } | null {
  const kind = declKind(path);
  if (!kind) return null;
  const b = (path.replace(/\\/g, "/").split("/").pop() ?? "").toLowerCase();
  let names: string[] = [];
  switch (kind) {
    case "example":
      names = exampleNames(text);
      break;
    case "compose":
      names = sortedNames([...yamlNames(text, ["environment"]), ...substitutedNames(text)]);
      break;
    case "docker":
      names = dockerNames(text);
      break;
    case "ci":
      // A commented-out line declares nothing.
      names = sortedNames([...yamlNames(text, ["env", "variables"]), ...[...text.replace(/^[ \t]*#.*$/gm, "").matchAll(/\b(?:secrets|vars)\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]!)]);
      break;
    case "k8s": {
      names = yamlNames(text, ["env"]);
      // A ConfigMap or a Secret is how a deployment's settings are often handed over.
      for (const doc of text.split(/^---\s*$/m)) if (/^kind:\s*(?:ConfigMap|Secret)\s*$/m.test(doc)) names = sortedNames([...names, ...yamlNames(doc, ["data", "stringData"])]);
      break;
    }
    case "deploy":
      if (b === "fly.toml") names = tomlNames(text, (t) => t === "env", ["env"]);
      else if (b === "wrangler.toml") names = tomlNames(text, (t) => t === "vars" || /^env\.[^.]+\.vars$/.test(t), ["vars"]);
      else if (b === "netlify.toml") names = tomlNames(text, (t) => t === "build.environment" || /(?:^|\.)environment$/.test(t), ["environment"]);
      else if (b.startsWith("render.")) names = yamlNames(text, ["envVars"]);
      else names = jsonEnvNames(text);
      break;
    case "docs":
      names = mentionedNames(text);
      break;
  }
  return { kind, names };
}

export type DeclFile = { path: string; text: string };

/** What the repository declares, by kind. */
export type Decls = {
  /** The kinds this repository uses to declare its settings, in the order the card shows them. */
  kinds: Kind[];
  /** The example file's own name (`.env.example`), for the words. Null when there is none. */
  example: string | null;
  names: Record<Kind, ReadonlySet<string>>;
};

/**
 * What the declaration files say. A kind counts as one this repository uses when it has a file that declares at least one setting that
 * is its own (a workflow that only sets `CI` doesn't make CI a place for settings), or it is an example file at all. The docs count when
 * they mention a name some other kind declares: a README with no settings in it isn't a place this repository declares them.
 */
export function collectDecls(files: readonly DeclFile[]): Decls {
  const names: Record<Kind, Set<string>> = { example: new Set(), compose: new Set(), docker: new Set(), ci: new Set(), k8s: new Set(), deploy: new Set(), docs: new Set() };
  const present = new Set<Kind>();
  let example: string | null = null;
  const sorted = [...files].sort((a, b) => a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1));
  for (const f of sorted) {
    const d = declaredNames(f.path, f.text);
    if (!d) continue;
    if (d.kind === "example") {
      present.add("example");
      example ??= f.path.replace(/\\/g, "/").split("/").pop() ?? f.path;
    } else if (d.kind !== "docs" && d.names.some((n) => !isWellKnown(n))) present.add(d.kind);
    for (const n of d.names) names[d.kind].add(n);
  }
  const others = new Set<string>();
  for (const k of KINDS) if (k !== "docs" && present.has(k)) for (const n of names[k]) if (!isWellKnown(n)) others.add(n);
  if ([...names.docs].some((n) => others.has(n))) present.add("docs");
  return { kinds: KINDS.filter((k) => present.has(k)), example, names };
}

// ── What changed ───────────────────────────────────────────────────────────────────────────────

export type EnvPlace = { path: string; line: number };

/** One setting the branch starts to read. */
export type EnvAdded = {
  name: string;
  /** The first place it is read, and how many places there are. */
  first: EnvPlace;
  places: number;
  need: EnvMode;
  /** The kinds this repository uses to declare settings, each with whether this name is in one. Only kinds the repository uses are here. */
  where: Array<{ kind: Kind; has: boolean }>;
  /** Whether your own `.env` sets it: only asked of a name with no default, and only when you allow reading the names there. */
  local: "set" | "unset" | null;
};

/** One setting the branch stops reading that is still declared. */
export type EnvGone = { name: string; still: Kind[] };

export type EnvsView = {
  added: EnvAdded[];
  gone: EnvGone[];
  /** The kinds this repository uses to declare settings. */
  kinds: Kind[];
  example: string | null;
  /** Names beyond the limit that weren't looked at. */
  more: number;
  /** Something wasn't read (too big, too slow): the answer may be short. */
  partial: boolean;
  base: string | null;
  at: string;
};

export const MAX_NAMES = 60;

/** The most telling mode of a name's reads: no default if any read has none. */
export function needOf(modes: readonly EnvMode[]): EnvMode {
  if (modes.includes("required")) return "required";
  return modes.length && modes.every((m) => m === "optional") ? "optional" : "default";
}

/** What the read found, before it is checked against what the repository declares. */
export type EnvFound = { name: string; places: EnvPlace[]; modes: EnvMode[] };

export function assemble(input: { added: readonly EnvFound[]; gone: readonly string[]; decls: Decls; base: string | null; more?: number; partial?: boolean; at: string }): EnvsView {
  const { decls } = input;
  const has = (kind: Kind, name: string): boolean => decls.names[kind].has(name);
  const added: EnvAdded[] = input.added.map((f) => {
    const places = [...f.places].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
    return {
      name: f.name,
      first: places[0] ? { path: places[0].path, line: places[0].line } : { path: "", line: 1 },
      places: places.length,
      need: needOf(f.modes),
      where: decls.kinds.map((kind) => ({ kind, has: has(kind, f.name) })),
      local: null,
    };
  });
  // The ones with something missing first, then by name.
  added.sort((a, b) => missingKinds(b).length - missingKinds(a).length || (a.name < b.name ? -1 : 1));
  const gone: EnvGone[] = [];
  for (const name of input.gone) {
    const still = decls.kinds.filter((k) => has(k, name));
    if (still.length) gone.push({ name, still });
  }
  gone.sort((a, b) => (a.name < b.name ? -1 : 1));
  return { added, gone, kinds: decls.kinds, example: decls.example, more: input.more ?? 0, partial: input.partial ?? false, base: input.base, at: input.at };
}

/** The kinds this repository declares settings in where the name isn't. */
export const missingKinds = (a: Pick<EnvAdded, "where">): Kind[] => a.where.filter((w) => !w.has).map((w) => w.kind);

/**
 * Says, for a name with no default, whether your own `.env` files set it. `names` is what those files set (names only), or null when
 * none was read: then nothing is said.
 */
export function withLocal(view: EnvsView, names: ReadonlySet<string> | null): EnvsView {
  if (!names) return { ...view, added: view.added.map((a) => ({ ...a, local: null })) };
  return { ...view, added: view.added.map((a) => ({ ...a, local: a.need === "required" ? (names.has(a.name) ? "set" : "unset") : null })) };
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

/** What a kind is called in a sentence about where a setting is missing. */
export function kindLabel(kind: Kind, example: string | null): string {
  switch (kind) {
    case "example":
      return example ?? ".env.example";
    case "compose":
      return "the compose file";
    case "docker":
      return "the Dockerfile";
    case "ci":
      return "the CI config";
    case "k8s":
      return "the Kubernetes manifests";
    case "deploy":
      return "the deploy config";
    case "docs":
      return "the README";
  }
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const list = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** The numbers behind the card's title: how many are new, how many are missing from where, how many are left over. */
export function verdictFacts(v: Pick<EnvsView, "added" | "gone" | "kinds" | "example">): { added: number; missing: number; where: Kind | null; gone: number } {
  const counts = new Map<Kind, number>();
  for (const a of v.added) for (const k of missingKinds(a)) counts.set(k, (counts.get(k) ?? 0) + 1);
  // The kind most names are missing from; the example file wins a tie, then the order the card lists them.
  let where: Kind | null = null;
  for (const k of KINDS) if ((counts.get(k) ?? 0) > (where ? (counts.get(where) ?? 0) : 0)) where = k;
  return { added: v.added.length, missing: where ? (counts.get(where) ?? 0) : 0, where, gone: v.gone.length };
}

/** "2 new settings, 1 missing from .env.example". Null when nothing is new or left over. */
export function verdictLine(v: Pick<EnvsView, "added" | "gone" | "kinds" | "example">): string | null {
  const f = verdictFacts(v);
  const parts: string[] = [];
  if (f.added) parts.push(plural(f.added, "new setting"));
  if (f.where) parts.push(`${f.missing} missing from ${kindLabel(f.where, v.example).replace(/^the /, "")}`);
  else if (f.added && v.kinds.length) parts.push("all declared");
  if (f.gone) parts.push(`${f.gone} no longer read`);
  return parts.length ? parts.join(", ") : null;
}

/**
 * The line for "Checked by Faro": "New settings: STRIPE_KEY (not in .env.example), SENTRY_DSN. No longer read: OLD_TOKEN (still in
 * .env.example)". Names only, never a value, and at most four of each. Null when nothing is new or left over.
 */
export function envsShipText(v: Pick<EnvsView, "added" | "gone" | "example">): string | null {
  const parts: string[] = [];
  const more = (n: number, shown: number): string => (n > shown ? `, and ${n - shown} more` : "");
  if (v.added.length) {
    const shown = v.added.slice(0, 4).map((a) => {
      const miss = missingKinds(a);
      return miss.length ? `${a.name} (not in ${list(miss.map((k) => kindLabel(k, v.example).replace(/^the /, "")))})` : a.name;
    });
    parts.push(`New settings: ${shown.join(", ")}${more(v.added.length, 4)}`);
  }
  if (v.gone.length) {
    const shown = v.gone.slice(0, 4).map((g) => `${g.name} (still in ${list(g.still.map((k) => kindLabel(k, v.example).replace(/^the /, "")))})`);
    parts.push(`No longer read: ${shown.join(", ")}${more(v.gone.length, 4)}`);
  }
  return parts.length ? parts.join(". ") : null;
}

/** What "Tell the agent" sends: where each new setting should be declared, and what is left over. Null when nothing is missing and nothing is left over. */
export function envsTellText(v: Pick<EnvsView, "added" | "gone" | "example">): string | null {
  const lines: string[] = [];
  for (const a of v.added.slice(0, 12)) {
    const miss = missingKinds(a);
    if (!miss.length) continue;
    const files = miss.filter((k) => k !== "docs").map((k) => kindLabel(k, v.example));
    const docs = miss.includes("docs");
    const first = files.length ? `Add ${a.name} to ${list(files)}` : `Say in the README what ${a.name} is for`;
    lines.push(`- ${first}${files.length && docs ? `, and say in the README what it is for` : ""}.`);
  }
  for (const g of v.gone.slice(0, 12)) lines.push(`- Nothing reads ${g.name} any more but it is still in ${list(g.still.map((k) => kindLabel(k, v.example)))}: remove it there, unless something outside this repository still uses it.`);
  if (!lines.length) return null;
  return [
    "This change reads environment variables that this repository doesn't declare everywhere it declares its settings, or it stopped reading some that are still declared:",
    ...lines,
    "Put placeholder values in example files, never real ones.",
  ].join("\n");
}

/** What the agent was last told, so the same list isn't sent twice. */
export function envsSignature(v: Pick<EnvsView, "added" | "gone">): string {
  return [...v.added.map((a) => `+${a.name}:${missingKinds(a).join(",")}`), ...v.gone.map((g) => `-${g.name}:${g.still.join(",")}`)].join("|");
}

/** True when the card has something to say. */
export const hasEnvs = (v: Pick<EnvsView, "added" | "gone">): boolean => v.added.length > 0 || v.gone.length > 0;

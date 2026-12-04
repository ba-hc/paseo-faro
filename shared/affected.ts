/**
 * Faro 1.16 B, "Tests for this change": which test files reach the code a change touched, read from the
 * repository's own imports. Agents re-run the whole suite after every edit; this names the few test files
 * that can notice the change, so they run those while they work and the full check once at the end.
 * Pure functions shared by the daemon and the client: nothing here reads a file, runs git, a shell or a
 * model (server/affected.ts lists the files and reads them, server/affected-tool.ts wires the calls).
 *
 * What it reads: the import statements of TypeScript and JavaScript (`import`, `export ... from`,
 * `import()`, `require()`, side-effect imports, and the module a `jest.mock` or `vi.mock` names), Python
 * (`import a.b`, `from a.b import c`, `from . import x`), and Go (the packages a file imports). Comments,
 * strings and template literals that only look like imports are skipped, and so is an `import()` whose
 * argument is built at run time. A specifier is resolved to a file of the repository: relative paths with the
 * usual extensions and `index` files, tsconfig `paths` and `baseUrl`, package.json `imports` (`#alias`),
 * workspace packages by name, Python's package roots (the folder, `src/`, the test's own folder) and Go's
 * module paths from `go.mod`.
 *
 * What it answers: a reverse graph (who imports each file), a walk outwards from the changed files up to 12
 * imports away, and the test files that walk meets, each with the chain that led to it. A changed test file
 * counts as itself. A file every test depends on and nobody imports (package.json, a lockfile, a tsconfig, a
 * runner's config, a test helper nothing imports) makes the answer "run everything", with the reason.
 *
 * One thing beyond imports, for test files only: a string that is the path of a source or data file
 * (`load("/shared/x.ts")`, `readFileSync("../fixtures/a.json")`, `spawn("node", ["bin/cli.js"])`) links the test to
 * that file when it exists. It finds more tests, never fewer, and says nothing of what the test does with it.
 *
 * What it can't see: a path built when the test runs, a test that reaches your code through another program, and
 * Python modules that were deleted (their importers name nothing a file still has). The answer says "reached
 * through imports", never "these are the only tests that matter".
 */
import { isTestFile } from "./hardchecks";
import type { Change } from "./lab";

/** Work stops here: a folder with more source files than this is "too big to map". */
export const MAX_FILES = 20_000;
/** A file over this isn't read; it stays in the graph as a file nothing is read from. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** How many imports away from a changed file a test is still looked for. */
export const MAX_DEPTH = 12;
/** More test files than this in one command and the answer is "run everything". */
export const MAX_COMMAND_FILES = 60;
/** Test files an answer carries for the screen; `total` says how many there are. */
export const MAX_LISTED = 200;
/** A command line longer than this (cmd.exe stops at 8191) isn't built. */
const MAX_LINE = 7000;

// ── Which files are read ───────────────────────────────────────────────────────────────────────

export type Lang = "js" | "py" | "go" | "rs";

const JS_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;

/** The language whose imports a file's text holds, or null for files nothing is read from. */
export function langOf(path: string): Lang | null {
  if (JS_FILE.test(path)) return "js";
  if (/\.py$/i.test(path)) return "py";
  if (/\.go$/.test(path)) return "go";
  if (/\.rs$/.test(path)) return "rs";
  return null;
}

/** Files whose text resolution needs: package.json, tsconfig and jsconfig files, and go.mod. */
export const readsConfig = (path: string): boolean => /(?:^|\/)(?:package\.json|(?:ts|js)config[^/]*\.json|go\.mod)$/.test(path);

// ── Import statements ──────────────────────────────────────────────────────────────────────────

export type Imp = {
  /** The module as written: `./a`, `@scope/pkg`, `a.b` (Python, without its dots), `github.com/x/y` (Go). */
  spec: string;
  /** Python: how many dots a relative import starts with. */
  level?: number;
  /** Python `from x import a, b`: the names after `import`. */
  names?: string[];
  /** TypeScript `import type` or `export type ... from`: gone at run time, kept because a type checker reads it. */
  typeOnly?: boolean;
};

type Tok = { t: "id" | "str" | "tpl" | "p" | "v"; v: string };

const isIdChar = (code: number): boolean => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code > 127;

/** A quoted string: up to its closing quote, or the end of the line when it never closes (JSX text has stray apostrophes). */
function readQuoted(src: string, i: number): { end: number; value: string } {
  const q = src[i]!;
  let j = i + 1;
  while (j < src.length) {
    const c = src[j]!;
    // An escaped newline continues the string.
    if (c === "\\") j += 2;
    else if (c === q) return { end: j + 1, value: src.slice(i + 1, j) };
    else if (c === "\n") break;
    else j++;
  }
  const end = Math.min(j, src.length);
  return { end, value: src.slice(i + 1, end) };
}

/** From just after `${` to just after its closing brace. */
function skipBraces(src: string, from: number): number {
  let depth = 1;
  let j = from;
  while (j < src.length) {
    const c = src[j]!;
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return j + 1;
    } else if (c === '"' || c === "'") {
      j = readQuoted(src, j).end;
      continue;
    } else if (c === "`") {
      j = readTemplate(src, j).end;
      continue;
    } else if (c === "/" && src[j + 1] === "/") {
      const nl = src.indexOf("\n", j);
      j = nl < 0 ? src.length : nl;
      continue;
    } else if (c === "/" && src[j + 1] === "*") {
      const close = src.indexOf("*/", j + 2);
      j = close < 0 ? src.length : close + 2;
      continue;
    }
    j++;
  }
  return src.length;
}

/** A template literal. `plain` is false when it holds a `${...}`: what it names is only known when it runs. */
function readTemplate(src: string, i: number): { end: number; value: string; plain: boolean } {
  let j = i + 1;
  let plain = true;
  while (j < src.length) {
    const c = src[j]!;
    if (c === "\\") j += 2;
    else if (c === "`") return { end: j + 1, value: src.slice(i + 1, j), plain };
    else if (c === "$" && src[j + 1] === "{") {
      plain = false;
      j = skipBraces(src, j + 2);
    } else j++;
  }
  return { end: src.length, value: src.slice(i + 1), plain };
}

/** A regular expression literal starting at `i`: up to its closing slash and flags, or the end of the line. */
function readRegex(src: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j]!;
    if (c === "\n") return j;
    if (c === "\\") j += 2;
    else if (inClass) {
      if (c === "]") inClass = false;
      j++;
    } else if (c === "[") {
      inClass = true;
      j++;
    } else if (c === "/") {
      j++;
      while (j < src.length && /[a-z]/i.test(src[j]!)) j++;
      return j;
    } else j++;
  }
  return src.length;
}

const REGEX_AFTER = new Set(["return", "typeof", "instanceof", "in", "of", "delete", "void", "throw", "case", "do", "else", "yield", "await", "new"]);

/** Whether a slash after this token starts a regular expression rather than dividing. */
function regexAllowed(last: Tok | null): boolean {
  if (!last) return true;
  if (last.t === "p") return last.v !== ")" && last.v !== "]" && last.v !== "}";
  if (last.t === "id") return REGEX_AFTER.has(last.v);
  return false;
}

/** The tokens of a script that matter to imports: names, strings and punctuation, with comments and regular expressions dropped. */
function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let last: Tok | null = null;
  let i = 0;
  const n = src.length;
  const push = (tok: Tok): void => {
    out.push(tok);
    last = tok;
  };
  while (i < n) {
    const c = src[i]!;
    const code = src.charCodeAt(i);
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if (c === "/") {
      const next = src[i + 1];
      if (next === "/") {
        const nl = src.indexOf("\n", i);
        i = nl < 0 ? n : nl;
      } else if (next === "*") {
        const close = src.indexOf("*/", i + 2);
        i = close < 0 ? n : close + 2;
      } else if (regexAllowed(last)) {
        i = readRegex(src, i);
        push({ t: "v", v: "re" });
      } else {
        push({ t: "p", v: "/" });
        i++;
      }
    } else if (c === '"' || c === "'") {
      const q = readQuoted(src, i);
      i = q.end;
      push({ t: "str", v: q.value });
    } else if (c === "`") {
      const q = readTemplate(src, i);
      i = q.end;
      push(q.plain ? { t: "str", v: q.value } : { t: "tpl", v: "" });
    } else if (code >= 48 && code <= 57) {
      let j = i + 1;
      while (j < n && (isIdChar(src.charCodeAt(j)) || src[j] === ".")) j++;
      i = j;
      push({ t: "v", v: "num" });
    } else if (isIdChar(code)) {
      let j = i + 1;
      while (j < n && isIdChar(src.charCodeAt(j))) j++;
      push({ t: "id", v: src.slice(i, j) });
      i = j;
    } else {
      push({ t: "p", v: c });
      i++;
    }
  }
  return out;
}

const isId = (tok: Tok | undefined, v?: string): boolean => !!tok && tok.t === "id" && (v === undefined || tok.v === v);
const isP = (tok: Tok | undefined, v: string): boolean => !!tok && tok.t === "p" && tok.v === v;
const isStr = (tok: Tok | undefined): tok is Tok => !!tok && tok.t === "str";

/** `import ... from "x"`: the module and whether it was `import type`. Side-effect and dynamic forms are the caller's. */
function importFrom(toks: readonly Tok[], k: number): Imp | null {
  let j = k + 1;
  let typeOnly = false;
  if (isId(toks[j], "type") && !(isId(toks[j + 1], "from") && isStr(toks[j + 2]))) {
    const after = toks[j + 1];
    if (isId(after) || isP(after, "{") || isP(after, "*")) {
      typeOnly = true;
      j++;
    }
  }
  if (isId(toks[j])) {
    j++;
    if (isP(toks[j], ",")) j++;
  }
  if (isP(toks[j], "*")) {
    j++;
    if (!isId(toks[j], "as")) return null;
    j += 2;
  } else if (isP(toks[j], "{")) {
    j++;
    while (!isP(toks[j], "}")) {
      const tok = toks[j];
      if (!tok || !(tok.t === "id" || tok.t === "str" || isP(tok, ","))) return null;
      j++;
    }
    j++;
  }
  const spec = toks[j + 1];
  return isId(toks[j], "from") && isStr(spec) ? { spec: spec.v, ...(typeOnly ? { typeOnly } : {}) } : null;
}

/** `export * from "x"`, `export * as ns from "x"`, `export { a } from "x"`, `export type { T } from "x"`. */
function exportFrom(toks: readonly Tok[], k: number): Imp | null {
  let j = k + 1;
  let typeOnly = false;
  if (isId(toks[j], "type") && (isP(toks[j + 1], "{") || isP(toks[j + 1], "*"))) {
    typeOnly = true;
    j++;
  }
  if (isP(toks[j], "*")) {
    j++;
    if (isId(toks[j], "as")) j += 2;
  } else if (isP(toks[j], "{")) {
    j++;
    while (!isP(toks[j], "}")) {
      const tok = toks[j];
      if (!tok || !(tok.t === "id" || tok.t === "str" || isP(tok, ","))) return null;
      j++;
    }
    j++;
  } else return null;
  const spec = toks[j + 1];
  return isId(toks[j], "from") && isStr(spec) ? { spec: spec.v, ...(typeOnly ? { typeOnly } : {}) } : null;
}

const MOCKS = new Set(["mock", "doMock", "unmock", "requireActual", "requireMock", "importActual", "importMock", "setMock"]);

/** TypeScript and JavaScript (and the script of a Vue, Svelte or Astro file). */
export function jsImports(src: string): Imp[] {
  const toks = tokenize(src.charCodeAt(0) === 0xfeff ? src.slice(1) : src);
  const found: Imp[] = [];
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k]!;
    if (tok.t !== "id") continue;
    // `foo.import(...)` and `a.require(...)` are somebody's methods.
    if (isP(toks[k - 1], ".")) continue;
    if (tok.v === "import") {
      const next = toks[k + 1];
      if (isP(next, "(")) {
        const spec = toks[k + 2];
        // `import("./x")`; a template with `${}` is only known when it runs.
        if (isStr(spec) && (isP(toks[k + 3], ")") || isP(toks[k + 3], ","))) found.push({ spec: spec.v });
      } else if (isStr(next)) found.push({ spec: next.v });
      else if (!isP(next, ".")) {
        const imp = importFrom(toks, k);
        if (imp) found.push(imp);
      }
    } else if (tok.v === "export") {
      const imp = exportFrom(toks, k);
      if (imp) found.push(imp);
    } else if (tok.v === "require") {
      const spec = toks[k + 2];
      if (isP(toks[k + 1], "(") && isStr(spec) && (isP(toks[k + 3], ")") || isP(toks[k + 3], ","))) found.push({ spec: spec.v });
    } else if (tok.v === "jest" || tok.v === "vi") {
      // `jest.mock("./x")` ties the test to that module even though it replaces it.
      const method = toks[k + 2];
      const spec = toks[k + 4];
      if (isP(toks[k + 1], ".") && method && method.t === "id" && MOCKS.has(method.v) && isP(toks[k + 3], "(") && isStr(spec)) found.push({ spec: spec.v });
    }
  }
  return uniqueImports(found);
}

function uniqueImports(list: readonly Imp[]): Imp[] {
  const seen = new Set<string>();
  const out: Imp[] = [];
  for (const imp of list) {
    const key = `${imp.spec}\u0000${imp.level ?? 0}\u0000${imp.names?.join(",") ?? ""}\u0000${imp.typeOnly ? 1 : 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(imp);
  }
  return out;
}

const PATH_LITERAL = /^(?![a-z][a-z0-9+.-]*:)(?:\.{1,2}\/|\/)?[^\s"'`\\:*?<>|$%{}()[\]]*\/[^\s"'`\\:*?<>|$%{}()[\]]+\.(?:[cm]?[jt]sx?|json|py|go)$/;

/**
 * The strings in a script that are the path of a source or data file: `"/shared/x.ts"`, `"../src/a.js"`,
 * `"bin/cli.js"`. A test that loads a file through a helper, reads it, or starts it as a program depends on it
 * though no `import` says so. Only for test files, and only linked when a file of that name exists.
 */
export function pathLiterals(src: string): string[] {
  const out = new Set<string>();
  for (const tok of tokenize(src.charCodeAt(0) === 0xfeff ? src.slice(1) : src)) {
    if (tok.t === "str" && tok.v.length <= 300 && PATH_LITERAL.test(tok.v)) {
      out.add(tok.v);
      if (out.size >= 200) break;
    }
  }
  return [...out];
}

/** Python source with every comment and string blanked (newlines stay), so a docstring that shows an import isn't read as one. */
function maskPython(src: string): string {
  let out = "";
  let last = 0;
  let i = 0;
  const n = src.length;
  const blank = (from: number, to: number): void => {
    out += src.slice(last, from) + src.slice(from, to).replace(/[^\n]/g, " ");
    last = to;
  };
  while (i < n) {
    const c = src[i]!;
    if (c === "#") {
      const nl = src.indexOf("\n", i);
      const end = nl < 0 ? n : nl;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'") {
      let j: number;
      if (src[i + 1] === c && src[i + 2] === c) {
        j = i + 3;
        while (j < n && !(src[j] === c && src[j + 1] === c && src[j + 2] === c)) j += src[j] === "\\" ? 2 : 1;
        j = Math.min(n, j + 3);
      } else {
        j = i + 1;
        while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
        j = Math.min(n, j + (src[j] === c ? 1 : 0));
      }
      blank(i, j);
      i = j;
    } else i++;
  }
  return out + src.slice(last);
}

const PY_BLOCK_HEAD = /^(?:try|else|finally|(?:if|elif|except|with|while|for)\b[^:]*)\s*:\s*(?=(?:import|from)\b)/;

/** Python: `import a.b as c, d`, `from .x import (y, z)`, one per statement, wherever it is indented. */
export function pyImports(src: string): Imp[] {
  const lines = maskPython(src).split("\n");
  const found: Imp[] = [];
  for (let i = 0; i < lines.length; i++) {
    let stmt = lines[i]!.replace(/\r$/, "").trim();
    stmt = stmt.replace(PY_BLOCK_HEAD, "");
    if (!/^(?:import|from)\b/.test(stmt)) continue;
    // A statement over several lines: inside parentheses, or a backslash before the newline.
    let depth = (stmt.match(/\(/g)?.length ?? 0) - (stmt.match(/\)/g)?.length ?? 0);
    let more = 0;
    while ((depth > 0 || stmt.endsWith("\\")) && i + 1 < lines.length && more++ < 200) {
      i++;
      const next = lines[i]!.replace(/\r$/, "").trim();
      stmt = `${stmt.endsWith("\\") ? stmt.slice(0, -1) : stmt} ${next}`;
      depth += (next.match(/\(/g)?.length ?? 0) - (next.match(/\)/g)?.length ?? 0);
    }
    for (const part of stmt.split(";")) {
      const text = part.trim();
      const plain = /^import\s+(.+)$/.exec(text);
      if (plain) {
        for (const item of plain[1]!.split(",")) {
          const m = /^\s*([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)(?:\s+as\s+\w+)?\s*$/.exec(item);
          if (m) found.push({ spec: m[1]!.replace(/\s+/g, ""), level: 0 });
        }
        continue;
      }
      const from = /^from\s+(\.*)\s*([A-Za-z_][\w.]*)?\s+import\s+(.+)$/.exec(text);
      if (!from) continue;
      const names: string[] = [];
      for (const item of from[3]!.replace(/[()]/g, " ").split(",")) {
        const m = /^\s*([A-Za-z_]\w*)(?:\s+as\s+\w+)?\s*$/.exec(item);
        if (m) names.push(m[1]!);
      }
      found.push({ spec: from[2] ?? "", level: from[1]!.length, names });
    }
  }
  return uniqueImports(found);
}

/** The text with Go comments blanked; strings, raw strings and runes are left as they are. */
function maskGo(src: string): string {
  let out = "";
  let last = 0;
  let i = 0;
  const n = src.length;
  const blank = (from: number, to: number): void => {
    out += src.slice(last, from) + src.slice(from, to).replace(/[^\n]/g, " ");
    last = to;
  };
  while (i < n) {
    const c = src[i]!;
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      const end = nl < 0 ? n : nl;
      blank(i, end);
      i = end;
    } else if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      const end = close < 0 ? n : close + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      i = Math.min(n, j + 1);
    } else if (c === "`") {
      const close = src.indexOf("`", i + 1);
      i = close < 0 ? n : close + 1;
    } else i++;
  }
  return out + src.slice(last);
}

/** Go: single imports and `import ( ... )` blocks, with or without an alias, a dot or an underscore. */
export function goImports(src: string): Imp[] {
  const text = maskGo(src);
  const found: Imp[] = [];
  const item = /^\s*(?:[A-Za-z_.][\w.]*\s+)?(?:"([^"\n]+)"|`([^`\n]+)`)/;
  for (const m of text.matchAll(/^[ \t]*import[ \t]*(?:\(([^)]*)\)|([^\n]+))/gm)) {
    const body = m[1];
    if (body !== undefined) {
      for (const line of body.split("\n")) {
        const hit = item.exec(line);
        const spec = hit?.[1] ?? hit?.[2];
        if (spec) found.push({ spec });
      }
    } else {
      const hit = item.exec(m[2]!);
      const spec = hit?.[1] ?? hit?.[2];
      if (spec) found.push({ spec });
    }
  }
  return uniqueImports(found);
}

/** The imports of a file's text, by its extension. Rust and everything else have none that are read. */
export function extractImports(path: string, text: string): Imp[] {
  switch (langOf(path)) {
    case "js":
      return jsImports(text);
    case "py":
      return pyImports(text);
    case "go":
      return goImports(text);
    default:
      return [];
  }
}

// ── Resolving an import to a file ──────────────────────────────────────────────────────────────

const dirOf = (path: string): string => {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
};
const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const cat = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/** `dir` and `rel` joined with `.` and `..` folded, or null when it climbs out of the folder. A Windows separator is taken as `/`. */
function joinNorm(dir: string, rel: string): string | null {
  const stack = dir ? dir.replace(/\\/g, "/").split("/") : [];
  for (const part of rel.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!stack.length) return null;
      stack.pop();
    } else stack.push(part);
  }
  return stack.join("/");
}

/** Strips comments and trailing commas so a tsconfig (JSON with comments) can be parsed. Null when it still isn't JSON. */
export function parseJsonc(text: string): unknown {
  const out: string[] = [];
  // Where the last comma went in `out`, while only blanks have followed it: a closing bracket takes it away.
  let comma = -1;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out.push(text.slice(i, Math.min(n, j + 1)));
      comma = -1;
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? n : nl;
    } else if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? n : close + 2;
    } else {
      if (c === ",") comma = out.length;
      else if (c === "}" || c === "]") {
        if (comma >= 0) out[comma] = "";
        comma = -1;
      } else if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") comma = -1;
      out.push(c);
      i++;
    }
  }
  const joined = out.join("");
  try {
    return JSON.parse(joined.charCodeAt(0) === 0xfeff ? joined.slice(1) : joined);
  } catch {
    return null;
  }
}

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** Every string in a value that may be a string, a list of them or conditions nested in objects (package.json `exports`, `imports`). */
function stringLeaves(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === "string") out.push(value);
  else if (depth < 6 && Array.isArray(value)) for (const v of value) stringLeaves(v, out, depth + 1);
  else if (depth < 6 && record(value)) for (const v of Object.values(value as object)) stringLeaves(v, out, depth + 1);
  return out;
}

const JS_TRY = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json", ".vue", ".svelte"];
const SWAP: Readonly<Record<string, readonly string[]>> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/** The files a module path may mean, in the order Node and TypeScript try them: as written, a TypeScript source for a `.js` name, an extension added, then an `index` file. */
function jsCandidates(base: string): string[] {
  const out = [base];
  const m = /\.[cm]?jsx?$/.exec(base);
  if (m) for (const e of SWAP[m[0]] ?? []) out.push(base.slice(0, -m[0].length) + e);
  for (const e of JS_TRY) out.push(base + e);
  const dir = base ? `${base}/` : "";
  for (const e of JS_TRY) out.push(`${dir}index${e}`);
  return out;
}

type TsConf = { baseUrl: string | null; pathsBase: string; paths: Array<{ key: string; targets: string[] }> };

/** A tsconfig's `baseUrl` and `paths`, with the ones it `extends` (a relative path) beneath. */
function readTsConf(path: string, texts: ReadonlyMap<string, string>, depth = 0): TsConf {
  const conf: TsConf = { baseUrl: null, pathsBase: dirOf(path), paths: [] };
  const body = record(parseJsonc(texts.get(path) ?? ""));
  if (!body) return conf;
  const parents = typeof body.extends === "string" ? [body.extends] : Array.isArray(body.extends) ? body.extends.filter((e): e is string => typeof e === "string") : [];
  for (const parent of parents) {
    if (!parent.startsWith(".") || depth >= 5) continue;
    let target = joinNorm(dirOf(path), parent);
    if (target === null) continue;
    if (!texts.has(target)) target = texts.has(`${target}.json`) ? `${target}.json` : target;
    if (!texts.has(target)) continue;
    const up = readTsConf(target, texts, depth + 1);
    if (up.baseUrl !== null) conf.baseUrl = up.baseUrl;
    if (up.paths.length) {
      conf.paths = up.paths;
      conf.pathsBase = up.pathsBase;
    }
  }
  const options = record(body.compilerOptions);
  if (options) {
    if (typeof options.baseUrl === "string") conf.baseUrl = joinNorm(dirOf(path), options.baseUrl);
    const paths = record(options.paths);
    if (paths) {
      conf.paths = Object.entries(paths).map(([key, v]) => ({ key, targets: Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [] }));
      // Without a baseUrl, TypeScript reads `paths` from where the tsconfig is.
      conf.pathsBase = conf.baseUrl ?? dirOf(path);
    }
  }
  return conf;
}

/** A pattern like `@app/*` or `#utils/*` against a specifier: what the `*` stands for, or null. The longest prefix wins elsewhere. */
function matchPattern(key: string, spec: string): string | null {
  const star = key.indexOf("*");
  if (star < 0) return key === spec ? "" : null;
  const prefix = key.slice(0, star);
  const suffix = key.slice(star + 1);
  if (spec.length < prefix.length + suffix.length || !spec.startsWith(prefix) || !spec.endsWith(suffix)) return null;
  return spec.slice(prefix.length, spec.length - suffix.length);
}

type PkgInfo = { dir: string; name: string | null; entries: string[]; exports: Map<string, string[]>; imports: Array<{ key: string; targets: string[] }> };

function readPackage(path: string, text: string): PkgInfo | null {
  const body = record(parseJsonc(text));
  if (!body) return null;
  const dir = dirOf(path);
  const exportsRaw = body.exports;
  const exportsMap = new Map<string, string[]>();
  const entries: string[] = [];
  const exp = record(exportsRaw);
  if (exp && Object.keys(exp).some((k) => k.startsWith("."))) {
    for (const [k, v] of Object.entries(exp)) exportsMap.set(k, stringLeaves(v));
    entries.push(...(exportsMap.get(".") ?? []));
  } else if (exportsRaw !== undefined) entries.push(...stringLeaves(exportsRaw));
  for (const field of ["module", "main"]) if (typeof body[field] === "string") entries.push(body[field] as string);
  entries.push("src/index", "index", "lib/index");
  const imports = Object.entries(record(body.imports) ?? {})
    .filter(([k]) => k.startsWith("#"))
    .map(([key, v]) => ({ key, targets: stringLeaves(v) }));
  return { dir, name: typeof body.name === "string" ? body.name : null, entries, exports: exportsMap, imports };
}

const GO_PKG = "\u0000go:";
const isGoPkg = (node: string): boolean => node.startsWith(GO_PKG);

export type GraphInput = {
  /** Every file of the folder: tracked and not ignored, as `/` paths relative to it. */
  files: readonly string[];
  /** The imports read from each source file. A file with no entry has none. */
  imports: ReadonlyMap<string, readonly Imp[]>;
  /** The text of the files `readsConfig` names, by path. */
  configs: ReadonlyMap<string, string>;
  /** The file-path strings of each test file (`pathLiterals`). */
  literals?: ReadonlyMap<string, readonly string[]>;
};

export type Graph = {
  files: ReadonlySet<string>;
  /** Who imports each path. A path no file has can be in it too: what a deleted file's importers named. */
  rev: ReadonlyMap<string, readonly string[]>;
  edges: number;
};

/** The reverse graph: for each file, the files that import it. */
export function buildGraph(input: GraphInput): Graph {
  const files = new Set(input.files);
  const has = (path: string): boolean => files.has(path);
  const rev = new Map<string, string[]>();
  let edges = 0;
  const add = (target: string, importer: string): void => {
    if (target === importer) return;
    const list = rev.get(target);
    if (!list) rev.set(target, [importer]);
    else if (list[list.length - 1] !== importer) list.push(importer);
    edges++;
  };

  // The configs: tsconfig and jsconfig files by folder, packages by folder and by name, Go modules. Read in path order,
  // so two configs of one folder (a root tsconfig.json and its tsconfig.app.json) resolve the same way every time.
  const tsByDir = new Map<string, TsConf[]>();
  const pkgByDir = new Map<string, PkgInfo>();
  const pkgByName = new Map<string, PkgInfo>();
  const goMods: Array<{ dir: string; module: string }> = [];
  for (const [path, text] of [...input.configs].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const base = baseOf(path);
    if (/^(?:ts|js)config[^/]*\.json$/.test(base)) {
      const list = tsByDir.get(dirOf(path)) ?? [];
      list.push(readTsConf(path, input.configs));
      tsByDir.set(dirOf(path), list);
    } else if (base === "package.json") {
      const info = readPackage(path, text);
      if (info) {
        pkgByDir.set(info.dir, info);
        if (info.name && !pkgByName.has(info.name)) pkgByName.set(info.name, info);
      }
    } else if (base === "go.mod") {
      const module = /^\s*module\s+("?)([^\s"]+)\1/m.exec(text)?.[2];
      const dir = dirOf(path);
      if (module) goMods.push({ dir, module });
      // `replace example.com/lib => ./lib` points a module path at a folder of this repository.
      for (const m of text.matchAll(/^\s*(?:replace\s+)?(\S+)(?:\s+v\S+)?\s*=>\s*(\.{1,2}(?:\/\S*)?)\s*(?:\/\/.*)?$/gm)) {
        const target = joinNorm(dir, m[2]!);
        if (target !== null) goMods.push({ dir: target, module: m[1]! });
      }
    }
  }
  goMods.sort((a, b) => b.module.length - a.module.length);

  /** The configs of the nearest folder up from `dir` that has any, then the next, to the root. */
  const upFrom = <T>(dir: string, table: ReadonlyMap<string, T>): T[] => {
    const out: T[] = [];
    for (let d = dir; ; d = dirOf(d)) {
      const hit = table.get(d);
      if (hit !== undefined) out.push(hit);
      if (!d) return out;
    }
  };
  const tsFor = new Map<string, TsConf[]>();
  const tsNear = (dir: string): TsConf[] => {
    let list = tsFor.get(dir);
    if (!list) {
      list = upFrom(dir, tsByDir).flat();
      tsFor.set(dir, list);
    }
    return list;
  };

  const firstFile = (bases: Iterable<string | null>): string | null => {
    for (const base of bases) {
      if (base === null) continue;
      for (const c of jsCandidates(base)) if (has(c)) return c;
    }
    return null;
  };

  /** What a script's import means: a file, or null; `dangling` lists the paths a relative import would have named, for the day that file is gone. */
  const resolveJs = (from: string, spec: string): { hit: string | null; dangling: string[] } => {
    if (!spec || /^(?:node|data|https?|file):/.test(spec)) return { hit: null, dangling: [] };
    const dir = dirOf(from);
    if (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../")) {
      const base = joinNorm(dir, spec);
      if (base === null) return { hit: null, dangling: [] };
      const hit = firstFile([base]);
      return { hit, dangling: hit ? [] : jsCandidates(base) };
    }
    if (spec.startsWith("/")) return { hit: null, dangling: [] };
    if (spec.startsWith("#")) {
      for (const pkg of upFrom(dir, pkgByDir)) {
        if (!pkg.imports.length) continue;
        let best: { key: string; captured: string; targets: string[] } | null = null;
        for (const entry of pkg.imports) {
          const captured = matchPattern(entry.key, spec);
          if (captured !== null && (!best || entry.key.length > best.key.length)) best = { key: entry.key, captured, targets: entry.targets };
        }
        if (best) {
          const hit = firstFile(best.targets.filter((t) => t.startsWith(".")).map((t) => joinNorm(pkg.dir, t.replace("*", best!.captured))));
          if (hit) return { hit, dangling: [] };
        }
        break;
      }
      return { hit: null, dangling: [] };
    }
    // A bare specifier: a tsconfig's `paths`, then its `baseUrl`, then a package of this repository by name.
    for (const conf of tsNear(dir)) {
      let best: { key: string; captured: string; targets: string[] } | null = null;
      for (const entry of conf.paths) {
        const captured = matchPattern(entry.key, spec);
        if (captured !== null && (!best || entry.key.length > best.key.length)) best = { key: entry.key, captured, targets: entry.targets };
      }
      if (best) {
        const hit = firstFile(best.targets.map((t) => joinNorm(conf.pathsBase, t.replace("*", best!.captured))));
        if (hit) return { hit, dangling: [] };
      }
      if (conf.baseUrl !== null) {
        const hit = firstFile([joinNorm(conf.baseUrl, spec)]);
        if (hit) return { hit, dangling: [] };
      }
    }
    if (pkgByName.size) {
      const parts = spec.split("/");
      const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
      const pkg = pkgByName.get(name);
      if (pkg) {
        const rest = spec.slice(name.length + 1);
        const bases: Array<string | null> = [];
        if (!rest) for (const e of pkg.entries) bases.push(joinNorm(pkg.dir, e));
        else {
          for (const e of pkg.exports.get(`./${rest}`) ?? []) bases.push(joinNorm(pkg.dir, e));
          for (const sub of [rest, `src/${rest}`, `lib/${rest}`]) bases.push(joinNorm(pkg.dir, sub));
        }
        const hit = firstFile(bases);
        if (hit) return { hit, dangling: [] };
      }
    }
    return { hit: null, dangling: [] };
  };

  // Python: the folders an absolute import is looked for in, the way a test run puts them on sys.path.
  const pyRootsFor = new Map<string, string[]>();
  const pyRoots = (dir: string): string[] => {
    let roots = pyRootsFor.get(dir);
    if (!roots) {
      let top = dir;
      while (top && has(`${top}/__init__.py`)) top = dirOf(top);
      let project = dir;
      while (project && !["pyproject.toml", "setup.py", "setup.cfg"].some((f) => has(`${project}/${f}`))) project = dirOf(project);
      roots = [...new Set([top, dir, cat(project, "src"), project, "src", ""])];
      pyRootsFor.set(dir, roots);
    }
    return roots;
  };
  const resolvePy = (from: string, imp: Imp): string[] => {
    const segs = imp.spec ? imp.spec.split(".") : [];
    const level = imp.level ?? 0;
    let roots: string[];
    if (level > 0) {
      let d = dirOf(from);
      for (let k = 1; k < level; k++) d = dirOf(d);
      roots = [d];
    } else roots = pyRoots(dirOf(from));
    for (const root of roots) {
      const found: string[] = [];
      let at = root;
      if (level > 0 && !segs.length && has(cat(root, "__init__.py"))) found.push(cat(root, "__init__.py"));
      // Importing a.b.c runs a/__init__.py and a/b/__init__.py first, then a/b/c.py (or a/b/c/__init__.py).
      for (let k = 0; k < segs.length; k++) {
        at = cat(at, segs[k]!);
        if (has(`${at}/__init__.py`)) found.push(`${at}/__init__.py`);
        if (k === segs.length - 1 && has(`${at}.py`)) found.push(`${at}.py`);
      }
      for (const name of imp.names ?? []) {
        const sub = cat(at, name);
        if (has(`${sub}.py`)) found.push(`${sub}.py`);
        else if (has(`${sub}/__init__.py`)) found.push(`${sub}/__init__.py`);
      }
      if (found.length) return found;
    }
    return [];
  };

  // Go: the non-test files of each folder, and every .go file of it, to join a package's files together.
  const goSource = new Map<string, string[]>();
  const goAll = new Map<string, string[]>();
  for (const f of files) {
    if (!f.endsWith(".go")) continue;
    const dir = dirOf(f);
    const all = goAll.get(dir) ?? [];
    all.push(f);
    goAll.set(dir, all);
    if (!f.endsWith("_test.go")) {
      const src = goSource.get(dir) ?? [];
      src.push(f);
      goSource.set(dir, src);
    }
  }
  const goDir = (spec: string): string | null => {
    for (const mod of goMods) {
      let dir: string | null = null;
      if (spec === mod.module) dir = mod.dir;
      else if (spec.startsWith(`${mod.module}/`)) dir = cat(mod.dir, spec.slice(mod.module.length + 1));
      if (dir !== null && goSource.has(dir)) return dir;
    }
    return null;
  };

  for (const [from, imps] of input.imports) {
    if (!has(from)) continue;
    const lang = langOf(from);
    for (const imp of imps) {
      if (lang === "js") {
        const r = resolveJs(from, imp.spec);
        if (r.hit) add(r.hit, from);
        else for (const c of r.dangling) add(c, from);
      } else if (lang === "py") {
        for (const hit of resolvePy(from, imp)) add(hit, from);
      } else if (lang === "go") {
        const dir = goDir(imp.spec);
        if (dir !== null) add(GO_PKG + dir, from);
      }
    }
  }
  // A test that names a file by its path (`load("/shared/x.ts")`) depends on it as much as on an import: from the root of the folder, else from the test's own.
  for (const [from, lits] of input.literals ?? []) {
    if (!has(from)) continue;
    for (const lit of lits) {
      const bare = lit.replace(/^\/+/, "");
      const hit = [lit.startsWith("./") || lit.startsWith("../") ? null : bare, joinNorm(dirOf(from), bare)].find((c): c is string => c !== null && has(c) && c !== from);
      // The import that names it is an edge already.
      if (hit && !rev.get(hit)?.includes(from)) add(hit, from);
    }
  }
  // A Go package is its files together: a change to one reaches every file of the folder, and whoever imports the folder.
  for (const [dir, source] of goSource) {
    for (const f of source) add(f, GO_PKG + dir);
    for (const f of goAll.get(dir) ?? []) add(GO_PKG + dir, f);
  }
  return { files, rev, edges };
}

// ── Walking from the changed files to the tests ────────────────────────────────────────────────

export type Reached = {
  path: string;
  /** From the test to the changed file, each importing the next: `[test, a, changed]`. A changed test is `[test]`. */
  chain: string[];
};

/**
 * The test files `isTest` says that import, directly or through other files, any of `changed` (up to
 * `maxDepth` imports away). Each carries the shortest chain. A changed test file is reached by itself, so
 * long as it still exists. Cycles are walked once.
 */
export function reachTests(graph: Graph, changed: readonly string[], isTest: (path: string) => boolean, maxDepth = MAX_DEPTH): Reached[] {
  const parent = new Map<string, string | null>();
  const depth = new Map<string, number>();
  const seenPkg = new Set<string>();
  const out: Reached[] = [];
  const queue: string[] = [];
  const chainOf = (path: string): string[] => {
    const chain = [path];
    for (let cur = parent.get(path); cur != null; cur = parent.get(cur)) chain.push(cur);
    return chain;
  };
  for (const root of changed) {
    if (parent.has(root)) continue;
    parent.set(root, null);
    depth.set(root, 0);
    queue.push(root);
    if (graph.files.has(root) && isTest(root)) out.push({ path: root, chain: [root] });
  }
  const visit = (node: string, from: string, d: number): void => {
    if (parent.has(node)) return;
    parent.set(node, from);
    depth.set(node, d);
    if (graph.files.has(node) && isTest(node)) out.push({ path: node, chain: chainOf(node) });
    queue.push(node);
  };
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!;
    const d = depth.get(node)!;
    if (d >= maxDepth) continue;
    for (const next of graph.rev.get(node) ?? []) {
      if (isGoPkg(next)) {
        // The folder is not a step of the chain: its files are one import from whatever changed in it.
        if (seenPkg.has(next)) continue;
        seenPkg.add(next);
        for (const z of graph.rev.get(next) ?? []) visit(z, node, d + 1);
      } else visit(next, node, d + 1);
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// ── Which files are tests ──────────────────────────────────────────────────────────────────────

export type RunnerKind = "vitest" | "jest" | "mocha" | "node" | "pytest" | "go";

export type Runner = {
  kind: RunnerKind;
  /** Where Faro read it from, for the card. */
  source: string;
  /** Flags for `node --test` taken from the project's test script (a loader, `--no-warnings`). */
  flags?: string[];
  /** Files the runner loads before any test (a script's `--import ./tests/register.mjs`): a change to one is a change to every test. */
  setup?: string[];
  /** Go: the folders that hold a go.mod. */
  dirs?: string[];
};

const NAMED_JS = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const NAMED_PY = /(?:^|\/)test_[^/]+\.py$|_test\.py$/;
/** The folders a helper lives in: not tests even under `__tests__`. */
const JEST_HELPERS = /(?:^|\/)__tests__\/(?:.*\/)?(?:__fixtures__|__mocks__|fixtures?|helpers?|utils?|support|setup)(?:\/|\.)/i;

/** Files named the way every runner names tests, for listing when no runner is known. */
export function isNamedTest(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  if (NAMED_JS.test(p) || NAMED_PY.test(p) || p.endsWith("_test.go")) return true;
  if (/(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$/.test(p) && !JEST_HELPERS.test(p)) return true;
  return /(?:Test|Tests|Spec|IT)\.(?:java|kt|cs|swift|scala)$|_test\.(?:rb|exs?)$|_spec\.rb$/.test(p) && isTestFile(p);
}

/** Whether the runner Faro found for this file's language would pick it up as a test. */
export function isRunnableTest(path: string, runners: readonly Runner[]): boolean {
  const p = path.replace(/\\/g, "/");
  switch (langOf(p)) {
    case "js": {
      const js = runners.find((r) => r.kind === "vitest" || r.kind === "jest" || r.kind === "mocha" || r.kind === "node");
      if (!js) return isNamedTest(p);
      if (NAMED_JS.test(p)) return true;
      if (js.kind === "jest") return /(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$/.test(p) && !JEST_HELPERS.test(p);
      // Mocha's default is ./test/*.js; `node --test` also takes anything under a `test` folder and the `-test`, `_test` and `test-` names.
      if (js.kind === "mocha") return /(?:^|\/)tests?\/[^/]+\.[cm]?js$/.test(p);
      if (js.kind === "node") return /(?:^|\/)test\/.+\.[cm]?js$|[-_]test\.[cm]?js$|(?:^|\/)test-[^/]*\.[cm]?js$/.test(p);
      return false;
    }
    case "py":
      return NAMED_PY.test(p);
    case "go":
      return p.endsWith("_test.go");
    default:
      return isNamedTest(p);
  }
}

// ── Files every test depends on ────────────────────────────────────────────────────────────────

/** The sentences behind "run everything", keyed in English like the rest of the card; `{file}` and `{n}` are filled in. */
export const everythingWhy = {
  config: "{file} changed, and every test depends on it",
  lock: "{file} changed, so every test may run on other dependencies",
  helper: "{file} is a test helper no test imports (a setup file, perhaps), so any test may depend on it",
  many: "{n} test files reach this change, more than one command takes",
  rust: "{file} is Rust, whose unit tests live in the same file, so Faro can't tell which ones it reaches",
  root: "{file} changed, and it applies to every test",
} as const;

export type Everything = { key: string; file: string; n: number };

const LOCKFILE = /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|composer\.lock|Gemfile\.lock)$/;
const CONFIG =
  /^(?:package\.json|(?:ts|js)config[^/]*\.json|(?:vitest|vite|jest)\.config\.[cm]?[jt]s|vitest\.workspace\.[cm]?[jt]s|(?:vitest|jest)\.(?:setup|global-?setup|setup-?after-?env)[^/]*|setupTests\.[cm]?[jt]sx?|\.mocharc(?:\.[\w]+)?|babel\.config\.[\w.]+|\.babelrc(?:\.[\w]+)?|go\.mod|go\.work|setup\.py|setup\.cfg|pyproject\.toml|pytest\.ini|tox\.ini|requirements[\w.-]*\.txt|Pipfile|Cargo\.toml|\.env(?:\.[\w.-]+)?)$/;

/** Why a changed file makes it "run everything" on its own, or null. */
export function configReason(path: string): Everything | null {
  const base = baseOf(path.replace(/\\/g, "/"));
  if (LOCKFILE.test(base)) return { key: everythingWhy.lock, file: path, n: 0 };
  if (CONFIG.test(base)) return { key: everythingWhy.config, file: path, n: 0 };
  return null;
}

/** The English of a reason, with its file and count in. */
export function everythingText(e: Everything): string {
  return e.key.replace(/\{(\w+)\}/g, (_m, k: string) => (k === "n" ? String(e.n) : k === "file" ? e.file : `{${k}}`));
}

const FIXTURE_DIR = /(?:^|\/)(?:__fixtures__|fixtures?|testdata|__snapshots__|snapshots?)\//;

/** A snapshot or fixture file belongs to the tests beside it: the one it is named for, or those in the folder that holds it. */
export function fixtureOwner(path: string): { dir: string; test: string | null } | null {
  const p = path.replace(/\\/g, "/");
  const m = FIXTURE_DIR.exec(p);
  if (!m) return null;
  const dir = p.slice(0, m.index);
  const snap = /(?:^|\/)__snapshots__\/([^/]+?)\.snap$/.exec(p);
  return { dir, test: snap ? cat(dir, snap[1]!) : null };
}

// ── The command ────────────────────────────────────────────────────────────────────────────────

export type Command = {
  runner: RunnerKind;
  /** Where to run it, relative to the folder: "" for the folder itself. */
  dir: string;
  argv: string[];
  /** The line as a shell reads it. */
  text: string;
  /** The test files it runs (for Go, the folders). */
  files: string[];
};

/** A path or flag Faro will put in a command line: no quotes, `$`, backticks, `%`, `&`, `|`, `;`, `<`, `>` or control characters. */
const SAFE_ARG = /^[\p{L}\p{N}_@+=:,.\/ \-[\]()~#]+$/u;
const PLAIN_ARG = /^[\w@+=:,./-]+$/;

export const safeArg = (arg: string): boolean => SAFE_ARG.test(arg) && !arg.startsWith("-");

/** One line for a shell: an argument with a space or a bracket in it is in double quotes. */
export function argvLine(argv: readonly string[]): string {
  return argv.map((a) => (PLAIN_ARG.test(a) ? a : `"${a}"`)).join(" ");
}

const FLAG_OK = /^[\w@+=:,.\/\\-]+$/;

/**
 * The flags of a `node --test` run worth keeping from a package.json script: the loader and warnings a test
 * file needs to load at all. The script's own globs and reporter options are dropped. Null when the script
 * doesn't run `node --test`.
 */
export function nodeTestFlags(script: string): string[] | null {
  for (const segment of script.split(/&&|\|\||[;|]/)) {
    const tokens = (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""));
    const at = tokens.findIndex((t) => t === "node" || /[\\/]node(?:\.exe)?$/.test(t));
    if (at < 0 || !tokens.includes("--test")) continue;
    const flags: string[] = [];
    for (let k = at + 1; k < tokens.length; k++) {
      const t = tokens[k]!;
      if (t === "--test") break;
      if (!t.startsWith("-")) continue;
      const takesValue = t === "--import" || t === "--require" || t === "-r" || t === "--loader" || t === "--experimental-loader" || t === "--conditions" || t === "-C" || t === "--env-file";
      const plain = t === "--no-warnings" || t === "--no-deprecation" || t === "--enable-source-maps" || /^--(?:no-)?experimental-[\w-]+(?:=[\w@+:,./\\-]+)?$/.test(t) || /^--env-file=/.test(t) || /^--conditions=/.test(t);
      if (takesValue) {
        const value = tokens[k + 1];
        if (value !== undefined && FLAG_OK.test(value) && !value.startsWith("-")) {
          flags.push(t, value);
          k++;
        }
      } else if (plain && FLAG_OK.test(t)) flags.push(t);
    }
    return flags;
  }
  return null;
}

export type RunnerFacts = {
  /** The text of package.json at the folder's root. */
  packageJson?: string | null;
  /** Files that may say pytest is used: pyproject.toml, pytest.ini, setup.cfg, tox.ini, requirements files, Pipfile. */
  python?: ReadonlyArray<{ name: string; text: string }>;
  /** Every path of the folder, for configs and go.mod. */
  paths: readonly string[];
};

/** The runners a project uses, one per language, from its own files. Nothing is installed or run to find them. */
export function detectRunners(f: RunnerFacts): Runner[] {
  const out: Runner[] = [];
  const bases = f.paths.map((p) => baseOf(p.replace(/\\/g, "/")));
  const hasConfig = (re: RegExp): boolean => bases.some((b) => re.test(b));

  let pkg: Record<string, unknown> | null = null;
  if (f.packageJson) pkg = record(parseJsonc(f.packageJson));
  if (pkg) {
    const scripts = record(pkg.scripts) ?? {};
    const deps: Record<string, unknown> = {};
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) Object.assign(deps, record(pkg[key]) ?? {});
    const has = (name: string): boolean => Object.prototype.hasOwnProperty.call(deps, name);
    const named = (script: string): string | null => {
      if (/\bvitest\b/.test(script)) return "vitest";
      if (/\bjest\b/.test(script)) return "jest";
      if (/\bmocha\b/.test(script)) return "mocha";
      return nodeTestFlags(script) ? "node" : null;
    };
    // What the `test` script runs says most; then the other scripts; then what is installed or configured.
    const order = ["test", "test:unit", "test:ci", ...Object.keys(scripts)];
    let kind: string | null = null;
    let source = "";
    for (const name of order) {
      const script = scripts[name];
      const hit = typeof script === "string" ? named(script) : null;
      if (hit) {
        kind = hit;
        source = `package.json: the ${name} script`;
        break;
      }
    }
    if (!kind) {
      if (has("vitest") || hasConfig(/^vitest\.(?:config|workspace)\./)) [kind, source] = ["vitest", has("vitest") ? "package.json: vitest" : "a vitest config"];
      else if (has("jest") || has("ts-jest") || has("@jest/core") || hasConfig(/^jest\.config\./) || record(pkg.jest)) [kind, source] = ["jest", "package.json: jest"];
      else if (has("mocha") || hasConfig(/^\.mocharc/)) [kind, source] = ["mocha", "package.json: mocha"];
    }
    if (kind === "node") {
      const script = order.map((n) => scripts[n]).find((s): s is string => typeof s === "string" && !!nodeTestFlags(s));
      const flags = script ? (nodeTestFlags(script) ?? []) : [];
      const setup: string[] = [];
      for (let k = 0; k + 1 < flags.length; k++) {
        if (flags[k] !== "--import" && flags[k] !== "--require" && flags[k] !== "-r" && !/loader$/.test(flags[k]!)) continue;
        const target = flags[k + 1]!.startsWith(".") ? joinNorm("", flags[k + 1]!) : null;
        if (target) setup.push(target);
      }
      out.push({ kind: "node", source, flags, ...(setup.length ? { setup } : {}) });
    } else if (kind) out.push({ kind: kind as RunnerKind, source });
  }

  const pytest = (f.python ?? []).find((p) => /\[tool\.pytest|\[tool:pytest\]|^\s*\[pytest\]|\bpytest\b/m.test(p.text) || p.name === "pytest.ini");
  if (pytest || bases.includes("conftest.py") || bases.includes("pytest.ini")) out.push({ kind: "pytest", source: pytest ? pytest.name : "conftest.py" });

  const mods = f.paths.map((p) => p.replace(/\\/g, "/")).filter((p) => baseOf(p) === "go.mod").map(dirOf);
  if (mods.length) out.push({ kind: "go", source: "go.mod", dirs: mods });
  return out;
}

export type Commands = {
  commands: Command[];
  /** Test files no runner of this folder runs. */
  unrunnable: string[];
  /** A group is over the limit of one command. */
  tooMany: number;
  /** Paths Faro won't put in a command line. */
  unsafe: string[];
};

/** The commands that run `tests` (paths relative to the folder): one per runner that has files, Faro's own argv. */
export function commandsFor(runners: readonly Runner[], tests: readonly string[]): Commands {
  const out: Commands = { commands: [], unrunnable: [], tooMany: 0, unsafe: [] };
  const js = runners.find((r) => r.kind === "vitest" || r.kind === "jest" || r.kind === "mocha" || r.kind === "node");
  const py = runners.find((r) => r.kind === "pytest");
  const go = runners.find((r) => r.kind === "go");
  const groups = { js: [] as string[], py: [] as string[], go: [] as string[] };
  for (const t of tests) {
    const lang = langOf(t);
    if (lang === "js" && js) groups.js.push(t);
    else if (lang === "py" && py) groups.py.push(t);
    else if (lang === "go" && go) groups.go.push(t);
    else out.unrunnable.push(t);
  }
  const make = (runner: Runner, dir: string, head: string[], files: string[], args: string[]): void => {
    const bad = args.filter((a) => !safeArg(a) && !(a === "." || a.startsWith("./")));
    if (bad.length) {
      out.unsafe.push(...bad);
      return;
    }
    const argv = [...head, ...args];
    const text = argvLine(argv);
    if (text.length > MAX_LINE) {
      out.tooMany++;
      return;
    }
    out.commands.push({ runner: runner.kind, dir, argv, text, files });
  };
  const over = (n: number): boolean => {
    if (n <= MAX_COMMAND_FILES) return false;
    out.tooMany++;
    return true;
  };
  if (js && groups.js.length && !over(groups.js.length)) {
    const head = js.kind === "vitest" ? ["npx", "--no-install", "vitest", "run"] : js.kind === "jest" ? ["npx", "--no-install", "jest", "--runTestsByPath"] : js.kind === "mocha" ? ["npx", "--no-install", "mocha"] : ["node", ...(js.flags ?? []), "--test"];
    make(js, "", head, groups.js, groups.js);
  }
  if (py && groups.py.length && !over(groups.py.length)) make(py, "", ["python", "-m", "pytest"], groups.py, groups.py);
  if (go && groups.go.length) {
    const mods = [...(go.dirs ?? [])].sort((a, b) => b.length - a.length);
    const byModule = new Map<string, Set<string>>();
    for (const t of groups.go) {
      const dir = dirOf(t);
      const mod = mods.find((m) => m === "" || dir === m || dir.startsWith(`${m}/`)) ?? "";
      const rel = dir === mod ? "." : `./${dir.slice(mod ? mod.length + 1 : 0)}`;
      const set = byModule.get(mod) ?? new Set<string>();
      set.add(rel);
      byModule.set(mod, set);
    }
    for (const [mod, set] of [...byModule].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const dirs = [...set].sort();
      if (!over(dirs.length)) make(go, mod, ["go", "test"], dirs, dirs);
    }
  }
  return out;
}

// ── The answer ─────────────────────────────────────────────────────────────────────────────────

export const affectedWhy = {
  noChanges: "Nothing changed here, so there are no tests to pick.",
  noTests: "No test file imports the code that changed. A test that runs it as a program, or reads a file when it runs, isn't found this way.",
  noRunner: "Faro found no test runner here, so it can only list the files.",
  unrunnable: "Some of these files aren't run by a runner Faro found, so they are listed without a command.",
  unsafe: "A test path has characters Faro won't put in a command line, so it names no command.",
  noTurn: "Faro has no kept turn for this folder. Choose Branch to compare with where the branch forked.",
  noMain: "There is no main branch to compare with here, so this is only what isn't committed yet.",
  noCommit: "This repository has no commit yet.",
  untrusted: "This repo's .faro files aren't trusted yet. Trust them on the repo's card first.",
  noGit: "This folder isn't in a git repository, so there is nothing to compare.",
} as const;

/** "Too big to map", in English, with the number the reason needs. */
export const tooBigWhy = {
  files: "Too big to map: this folder has more than {n} source files.",
  slow: "Too big to map: reading the imports took too long.",
  list: "Too big to map: git lists too many files here.",
} as const;

export type TooBig = { key: string; n: number };

export const tooBigText = (t: TooBig): string => t.key.replace("{n}", t.n.toLocaleString("en-US"));

export type Answer = {
  /** How many files changed. */
  changed: number;
  tests: Reached[];
  everything: Everything | null;
  tooBig: TooBig | null;
  commands: Command[];
  /** Why there is no command though there are tests. */
  noCommand: string | null;
  /** Why there is nothing to list, when there isn't. */
  none: string | null;
};

const byPath = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export type AnswerInput = {
  /** The folder's graph; null when it was too big to map. */
  graph: Graph | null;
  tooBig?: TooBig | null;
  /** What changed, as paths relative to the folder. */
  changes: readonly Change[];
  runners: readonly Runner[];
};

/** Which test files reach a change, and the command that runs them: the whole of the card's and the tool's answer. */
export function answerFor(input: AnswerInput): Answer {
  const changes = input.changes.map((c) => ({ status: c.status, path: c.path.replace(/\\/g, "/") })).filter((c) => c.path);
  const empty: Answer = { changed: changes.length, tests: [], everything: null, tooBig: null, commands: [], noCommand: null, none: null };
  if (!changes.length) return { ...empty, none: affectedWhy.noChanges };

  // Files every test depends on need no graph at all.
  const setup = new Set(input.runners.flatMap((r) => r.setup ?? []));
  const trigger = changes.map((c) => configReason(c.path) ?? (setup.has(c.path) ? { key: everythingWhy.config, file: c.path, n: 0 } : null)).find((e) => e !== null) ?? null;
  if (trigger) return { ...empty, everything: trigger };
  const rust = changes.find((c) => langOf(c.path) === "rs" && c.status !== "D") ?? changes.find((c) => langOf(c.path) === "rs");
  if (rust) return { ...empty, everything: { key: everythingWhy.rust, file: rust.path, n: 0 } };
  if (input.tooBig || !input.graph) return { ...empty, tooBig: input.tooBig ?? { key: tooBigWhy.list, n: 0 } };

  const graph = input.graph;
  const isTest = (path: string): boolean => isRunnableTest(path, input.runners);
  const found = new Map<string, Reached>();
  for (const r of reachTests(graph, changes.map((c) => c.path), isTest)) found.set(r.path, r);

  const under = new Map<string, string[]>();
  const underDir = (dir: string): string[] => {
    let list = under.get(dir);
    if (!list) {
      list = [...graph.files].filter((f) => isTest(f) && (!dir || f.startsWith(`${dir}/`)));
      under.set(dir, list);
    }
    return list;
  };
  const scoped = new Set<string>();
  for (const c of changes) {
    if (c.status === "D") continue;
    let owned: string[] | null = null;
    if (baseOf(c.path) === "conftest.py") {
      const dir = dirOf(c.path);
      if (!dir) return { ...empty, everything: { key: everythingWhy.root, file: c.path, n: 0 } };
      owned = underDir(dir);
    } else {
      const owner = fixtureOwner(c.path);
      if (owner) owned = owner.test && graph.files.has(owner.test) ? [owner.test] : underDir(owner.dir);
    }
    if (owned === null) continue;
    scoped.add(c.path);
    for (const t of owned) if (!found.has(t)) found.set(t, { path: t, chain: [t, c.path] });
  }

  // A helper in a test folder that no test imports (a setup file, a loader a script names): any test may lean on it.
  for (const c of changes) {
    if (c.status === "D" || scoped.has(c.path) || langOf(c.path) === null || !isTestFile(c.path) || isTest(c.path)) continue;
    if (!reachTests(graph, [c.path], isTest).length) return { ...empty, everything: { key: everythingWhy.helper, file: c.path, n: 0 } };
  }

  const tests = [...found.values()].sort(byPath);
  if (!tests.length) return { ...empty, none: affectedWhy.noTests };
  const planned = commandsFor(input.runners, tests.map((t) => t.path));
  if (planned.tooMany) return { ...empty, tests: tests.slice(0, MAX_LISTED), everything: { key: everythingWhy.many, file: "", n: tests.length } };
  let noCommand: string | null = null;
  if (planned.unsafe.length) noCommand = affectedWhy.unsafe;
  else if (!planned.commands.length) noCommand = affectedWhy.noRunner;
  else if (planned.unrunnable.length) noCommand = affectedWhy.unrunnable;
  return { ...empty, tests, commands: planned.commands, noCommand };
}

/** "4 test files reach this change", in English, for places with no translation. */
export const countText = (n: number): string => (n === 1 ? "1 test file reaches this change" : `${n} test files reach this change`);

const MAX_TEXT_TESTS = 25;

/** A chain for a line of text: `tests/a.test.ts → src/x.ts → src/changed.ts`. */
export const chainText = (chain: readonly string[]): string => chain.join(" → ");

const FINISH = "Run these while you work; run the project check before you finish.";

/** The tool's answer and the Tell text's body: plain text, short, secrets are the caller's to mask. */
export function affectedText(a: Answer, o: { check?: string | null } = {}): string {
  const check = o.check ? ` (\`${o.check}\`)` : "";
  if (a.none === affectedWhy.noChanges) return `${a.none} Run the project check before you finish.`;
  if (a.tooBig) return `${tooBigText(a.tooBig)} Run the project check${check} before you finish.`;
  if (a.everything) return `Run everything: ${everythingText(a.everything)}. Run the project check${check} rather than a subset.`;
  if (!a.tests.length) return `${a.none ?? affectedWhy.noTests} Run the project check${check} before you finish.`;
  const lines = [`${countText(a.tests.length)} (${a.changed === 1 ? "1 file" : `${a.changed} files`} changed):`];
  for (const t of a.tests.slice(0, MAX_TEXT_TESTS)) lines.push(t.chain.length > 1 ? `- ${t.path}  (${chainText(t.chain)})` : `- ${t.path}  (changed itself)`);
  if (a.tests.length > MAX_TEXT_TESTS) lines.push(`and ${a.tests.length - MAX_TEXT_TESTS} more.`);
  if (a.commands.length) for (const c of a.commands) lines.push("", `${a.commands.length > 1 ? `${c.runner}: ` : "Run them: "}\`${c.dir ? `cd ${c.dir} && ` : ""}${c.text}\``);
  if (a.noCommand) lines.push("", a.noCommand);
  lines.push("", FINISH);
  return lines.join("\n");
}

/** What "Tell the agent" sends: the list and the command, or null when there is nothing worth saying. */
export function tellText(a: Answer, o: { check?: string | null } = {}): string | null {
  if (a.none || a.tooBig) return null;
  if (a.everything) return `Faro read this repository's changes: ${everythingText(a.everything)}. Run the project check${o.check ? ` (\`${o.check}\`)` : ""} rather than a subset.`;
  if (!a.tests.length) return null;
  const rest = a.tests.length - MAX_TEXT_TESTS;
  return [
    "Faro read this repository's imports. These test files reach what you changed:",
    "",
    "```text",
    ...a.tests.slice(0, MAX_TEXT_TESTS).map((t) => t.path),
    "```",
    rest > 0 ? `${rest} more file${rest === 1 ? "" : "s"} not listed.` : "",
    ...a.commands.map((c) => `\`${c.dir ? `cd ${c.dir} && ` : ""}${c.text}\``),
    "",
    "Run these while you work instead of the whole suite, and run the project check once before you finish.",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}

/** The title for the card's tag, as an English key and its numbers. `total` is how many test files reach the change. */
export function affectedTitle(a: { total: number; everything: unknown; tooBig: unknown; changed: number }): { key: string; vars?: { n: number } } | null {
  if (a.tooBig) return { key: "Too big to map" };
  if (a.everything) return { key: "Run everything" };
  if (!a.changed) return null;
  if (!a.total) return { key: "No test file reaches it" };
  return a.total === 1 ? { key: "1 test file" } : { key: "{n} test files", vars: { n: a.total } };
}

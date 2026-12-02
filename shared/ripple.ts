/**
 * Callers not updated (Faro 1.15 C): an agent changes `parseConfig(path, opts)` to `parseConfig(path)`
 * or renames `loadUser` to `fetchUser`, fixes the two callers it knew about and leaves five others. The
 * check may not cover them. The branch's diff says which public functions changed shape; a search by
 * name says where the old shape is still used. Pure parsing here, read from git with no model and no
 * network by `server/ripple.ts`.
 *
 * What counts as a change of shape (a public, top-level function or class):
 * - removed: defined before, defined nowhere in what the branch adds;
 * - renamed: removed `a`, added `b` in the same file with the same parameter list;
 * - parameters: more of them are required, or one went away. An optional or defaulted parameter that
 *   is new is not a break, and neither is a change inside the body.
 * A definition whose parameter list can't be read is reported as changed when its line changed, never
 * guessed at. The search is by name: it doesn't know types, so a method of another object with the same
 * name can show up. It says what it read.
 */
import { isTestFile, type DiffLine, type FileDiff } from "./hardchecks";
import { redactSecrets } from "./redact";

export type Lang = "ts" | "py" | "go" | "rs";

/** The language Faro reads definitions of, by extension; null for anything else. */
export function langOf(path: string): Lang | null {
  const p = path.toLowerCase();
  if (/\.[cm]?[jt]sx?$/.test(p)) return "ts";
  if (/\.py$/.test(p)) return "py";
  if (/\.go$/.test(p)) return "go";
  if (/\.rs$/.test(p)) return "rs";
  return null;
}

/** The files a function of each language can be used from: a Go function is not called from TypeScript. */
const SEARCH: Record<Lang, readonly string[]> = {
  ts: ["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.mts", "*.cts", "*.vue", "*.svelte"],
  py: ["*.py"],
  go: ["*.go"],
  rs: ["*.rs"],
};
/** The pathspecs `git grep` is limited to for a symbol of this language. */
export const searchSpec = (lang: Lang): readonly string[] => SEARCH[lang];

const norm = (text: string): string => text.replace(/\s+/g, " ").trim();
const esc = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── Reading a parameter list ───────────────────────────────────────────────────────────────────

const MAX_SPAN_LINES = 40;
const MAX_SPAN_CHARS = 4000;

/** A single quote in Rust is usually a lifetime; it opens a string only as a character literal. */
const opensString = (ch: string, text: string, i: number, lang: Lang): boolean => {
  if (ch === '"' || ch === "`") return true;
  if (ch !== "'") return false;
  return lang !== "rs" || text[i + 2] === "'" || text[i + 1] === "\\";
};
const escapes = (lang: Lang, quote: string): boolean => !(lang === "go" && quote === "`");

/**
 * The text between the bracket at `col` of `lines[at]` and its match, read across the lines that
 * follow when their numbers run on (a gap in a diff ends the reading), with comments dropped. `rest`
 * is what follows the closing bracket on its line. Null when it isn't closed within a few lines.
 */
function balance(lines: readonly DiffLine[], at: number, col: number, lang: Lang): { inside: string; rest: string } | null {
  let depth = 0;
  let out = "";
  let block = false;
  let quote = "";
  for (let n = 0; n < MAX_SPAN_LINES && at + n < lines.length; n++) {
    const cur = lines[at + n]!;
    if (n > 0 && cur.line !== lines[at + n - 1]!.line + 1) return null;
    const text = cur.text;
    for (let k = n === 0 ? col : 0; k < text.length; k++) {
      const ch = text[k]!;
      if (block) {
        if (ch === "*" && text[k + 1] === "/") {
          block = false;
          k++;
        }
        continue;
      }
      if (quote) {
        out += ch;
        if (ch === "\\" && escapes(lang, quote)) {
          out += text[k + 1] ?? "";
          k++;
        } else if (ch === quote) quote = "";
        continue;
      }
      if (opensString(ch, text, k, lang)) {
        quote = ch;
        out += ch;
        continue;
      }
      if (lang === "py" ? ch === "#" : ch === "/" && text[k + 1] === "/") break;
      if (lang !== "py" && ch === "/" && text[k + 1] === "*") {
        block = true;
        k++;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
        // The bracket that opens the list is not part of what is inside it.
        if (!(depth === 1 && n === 0 && k === col)) out += ch;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth--;
        if (depth <= 0) return { inside: out, rest: text.slice(k + 1) };
        out += ch;
      } else out += ch;
      if (out.length > MAX_SPAN_CHARS) return null;
    }
    // A plain string doesn't run over the end of a line; a template literal does.
    if (quote !== "`") quote = "";
    out += " ";
  }
  return null;
}

/**
 * Walks the characters of `text` that are not inside a string, with the bracket depth and the
 * generic depth (`<...>`, in TypeScript and Rust) before each. The visitor returns true to stop.
 */
function walk(text: string, lang: Lang, visit: (ch: string, i: number, depth: number, angle: number) => boolean | void): void {
  let depth = 0;
  let angle = 0;
  let quote = "";
  const angled = lang === "ts" || lang === "rs";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && escapes(lang, quote)) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (opensString(ch, text, i, lang)) {
      quote = ch;
      continue;
    }
    if (visit(ch, i, depth, angle) === true) return;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (angled && ch === "<" && /[\w$>]/.test(text[i - 1] ?? "")) angle++;
    else if (angled && ch === ">" && angle > 0 && text[i - 1] !== "-" && text[i - 1] !== "=") angle--;
  }
}

/** The pieces of a list, split at the commas that belong to it (not to a nested call, type or string). */
function splitTop(text: string, lang: Lang): string[] {
  const cuts: number[] = [];
  walk(text, lang, (ch, i, depth, angle) => {
    if (ch === "," && depth <= 0 && angle === 0) cuts.push(i);
  });
  const parts: string[] = [];
  let from = 0;
  for (const cut of cuts) {
    parts.push(text.slice(from, cut));
    from = cut + 1;
  }
  parts.push(text.slice(from));
  return parts.map(norm).filter(Boolean);
}

/** The first `:` or `=` of a piece that is at its own level; an `=` that is part of `=>`, `==`, `<=` and the like isn't one. */
function topIndex(text: string, lang: Lang, target: ":" | "="): number {
  let found = -1;
  walk(text, lang, (ch, i, depth, angle) => {
    if (depth !== 0 || angle !== 0 || ch !== target) return;
    if (target === "=") {
      const next = text[i + 1];
      const prev = text[i - 1];
      if (next === ">" || next === "=" || (prev !== undefined && "=!<>".includes(prev))) return;
    }
    found = i;
    return true;
  });
  return found;
}

/** What a caller must pass: how many arguments at least, and at most (null when the list takes any number). */
export type Shape = { required: number; total: number | null };

function shapeOf(lang: Lang, pieces: readonly string[]): { shape: Shape; sig: string } {
  let required = 0;
  let count = 0;
  let variadic = false;
  for (const p of pieces) {
    if (lang === "ts") {
      if (/^this\s*(?::|$)/.test(p)) continue;
      if (p.startsWith("...")) {
        variadic = true;
        continue;
      }
      count++;
      const eq = topIndex(p, lang, "=");
      const colon = topIndex(p, lang, ":");
      const end = colon >= 0 ? colon : eq >= 0 ? eq : p.length;
      if (!(eq >= 0 || p.slice(0, end).trimEnd().endsWith("?"))) required++;
    } else if (lang === "py") {
      if (p === "*" || p === "/") continue;
      if (p.startsWith("*")) {
        variadic = true;
        continue;
      }
      count++;
      if (topIndex(p, lang, "=") < 0) required++;
    } else if (lang === "go") {
      if (p.startsWith("...") || /^[\w$]+\s+\.\.\./.test(p)) {
        variadic = true;
        continue;
      }
      count++;
      required++;
    } else {
      if (/^(?:&\s*(?:'\w+\s+)?)?(?:mut\s+)?self\b/.test(p)) continue;
      count++;
      required++;
    }
  }
  return { shape: { required, total: variadic ? null : count }, sig: pieces.map((p) => p.replace(/\s+/g, "")).join(",") };
}

// ── Reading a definition ───────────────────────────────────────────────────────────────────────

export type Head = {
  name: string;
  owner: string | null;
  kind: "function" | "class";
  /** Where the parameter list opens on the line, or -1 when it doesn't on this line. */
  paren: number;
  /** A constant that must turn out to be an arrow function for the line to be a definition. */
  arrow: boolean;
  /** A shape known without reading a list: `x => ...` takes one. */
  fixed: { shape: Shape; sig: string } | null;
  /** Where the name starts. */
  at: number;
};

/** The index after the bracket pair that opens at `k`, or -1. A `>` that belongs to `->` or `=>` closes nothing. */
function skipPair(text: string, k: number, open: string, close: string): number {
  let depth = 0;
  for (let i = k; i < text.length; i++) {
    const ch = text[i];
    if (ch === open) depth++;
    else if (ch === close && text[i - 1] !== "-" && text[i - 1] !== "=") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Where the parameter list opens after a name at `from`, past generics (`<T>`, `[T any]`); -1 when it isn't on this line. */
function parenAfter(text: string, from: number): number {
  let k = from;
  const space = () => {
    while (text[k] === " " || text[k] === "\t") k++;
  };
  space();
  if (text[k] === "<" || text[k] === "[") {
    k = skipPair(text, k, text[k]!, text[k] === "<" ? ">" : "]");
    if (k < 0) return -1;
    space();
  }
  return text[k] === "(" ? k : -1;
}

const TS_FN = /^(export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\b\s*\*?\s*)([A-Za-z_$][\w$]*)/;
const TS_CLASS = /^(export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+)([A-Za-z_$][\w$]*)/;
const TS_VAR = /^(export\s+(?:declare\s+)?(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\s*(?::[^=]*?)?=\s*/;
const PY_DEF = /^((?:async\s+)?def\s+)([A-Za-z]\w*)/;
const PY_CLASS = /^(class\s+)([A-Za-z]\w*)/;
const GO_FN = /^(func\s+)([A-Z]\w*)/;
const GO_METHOD = /^(func\s*\(\s*(?:\w+\s+)?\*?\s*(\w+)(?:\[[^\]]*\])?\s*\)\s*)([A-Z]\w*)/;
const RS_FN = /^(pub(?:\s*\([^)]*\))?\s+(?:(?:const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+)([A-Za-z_]\w*)/;

/** Whether this line starts a public definition, and what it defines. The line is read from its first column: only top-level code counts. */
export function defHead(lang: Lang, text: string): Head | null {
  const fn = (name: string, at: number, owner: string | null = null): Head => ({ name, owner, kind: "function", paren: parenAfter(text, at + name.length), arrow: false, fixed: null, at });
  const type = (name: string, at: number): Head => ({ name, owner: null, kind: "class", paren: -1, arrow: false, fixed: null, at });
  if (lang === "ts") {
    if (!text.startsWith("export")) return null;
    let m = TS_FN.exec(text);
    if (m) return fn(m[2]!, m[1]!.length);
    m = TS_CLASS.exec(text);
    // `export default class extends Base` has no name.
    if (m) return m[2] === "extends" || m[2] === "implements" ? null : type(m[2]!, m[1]!.length);
    m = TS_VAR.exec(text);
    if (!m) return null;
    const name = m[2]!;
    const at = m[1]!.length;
    const from = m[0].length;
    const body = text.slice(from);
    const expr = /^(?:async\s+)?function\b\s*\*?\s*[\w$]*/.exec(body);
    if (expr) return { ...fn(name, at), paren: parenAfter(text, from + expr[0].length) };
    const lead = /^(?:async\s+)?/.exec(body)![0].length;
    const single = /^([A-Za-z_$][\w$]*)\s*=>/.exec(body.slice(lead));
    if (single) return { name, owner: null, kind: "function", paren: -1, arrow: false, fixed: { shape: { required: 1, total: 1 }, sig: single[1]! }, at };
    const paren = parenAfter(text, from + lead);
    return paren < 0 ? null : { ...fn(name, at), paren, arrow: true };
  }
  if (lang === "py") {
    let m = PY_DEF.exec(text);
    if (m) return fn(m[2]!, m[1]!.length);
    m = PY_CLASS.exec(text);
    return m ? type(m[2]!, m[1]!.length) : null;
  }
  if (lang === "go") {
    let m = GO_FN.exec(text);
    if (m) return fn(m[2]!, m[1]!.length);
    m = GO_METHOD.exec(text);
    return m ? fn(m[3]!, m[1]!.length, m[2]!) : null;
  }
  const m = RS_FN.exec(text);
  return m ? fn(m[2]!, m[1]!.length) : null;
}

export type Def = {
  /** The name, with the type it belongs to for a Go method: what two definitions are compared by. */
  id: string;
  name: string;
  owner: string | null;
  kind: "function" | "class";
  line: number;
  /** Null when the parameter list couldn't be read. A class has none. */
  shape: Shape | null;
  sig: string | null;
  /** What follows the name on its line, whitespace squeezed: what is compared when the list can't be read. */
  rest: string;
};

/** The public definitions in `lines`: the whole file, or the changed lines of a diff (a list that runs over a gap in it is unreadable). */
export function extractDefs(lang: Lang, lines: readonly DiffLine[]): Def[] {
  const out: Def[] = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!.text;
    const head = defHead(lang, text);
    if (!head) continue;
    let shape: Shape | null = null;
    let sig: string | null = null;
    if (head.kind === "function") {
      if (head.fixed) ({ shape, sig } = head.fixed);
      else if (head.paren >= 0) {
        const got = balance(lines, i, head.paren, lang);
        if (got) {
          // `export const x = (a + b) * 2` is a value, not a function.
          if (head.arrow && !/^\s*(?::|=>|$)/.test(got.rest)) continue;
          ({ shape, sig } = shapeOf(lang, splitTop(got.inside, lang)));
        }
      }
    }
    out.push({
      id: head.owner ? `${head.owner}.${head.name}` : head.name,
      name: head.name,
      owner: head.owner,
      kind: head.kind,
      line: lines[i]!.line,
      shape,
      sig,
      rest: norm(text.slice(head.at + head.name.length)),
    });
  }
  return out;
}

// ── What changed ───────────────────────────────────────────────────────────────────────────────

export type How =
  | { kind: "removed" }
  | { kind: "renamed"; to: string }
  | { kind: "more"; n: number }
  | { kind: "fewer"; n: number }
  | { kind: "changed" };

export type RippleSymbol = {
  name: string;
  /** The type of a Go method. */
  owner: string | null;
  /** Where it is (or was) defined. */
  path: string;
  lang: Lang;
  how: How;
  /** What a call must look like now, when that is known: lets a call that already fits go unreported. */
  shape: Shape | null;
};

/** The full text of a changed file before and after, when the daemon could read both: definitions that span lines are then seen whole. */
export type FileText = { before: string | null; after: string | null };
export type Texts = ReadonlyMap<string, FileText>;

/** Files whose definitions are read: code Faro knows, other than tests. */
export const wantsText = (f: Pick<FileDiff, "path">): boolean => langOf(f.path) !== null && !isTestFile(f.path);

const linesOf = (text: string): DiffLine[] => text.split(/\r?\n/).map((t, i) => ({ line: i + 1, text: t }));

type Agg = { kind: "function" | "class"; shape: Shape | null; sig: string | null; rest: string; first: Def };

/** The definitions that share an id (TypeScript overloads) as one: any call one of them accepts is accepted. */
function aggOf(defs: readonly Def[]): Agg {
  const first = defs[0]!;
  const fns = defs.filter((d) => d.kind === "function");
  if (!fns.length) return { kind: "class", shape: null, sig: null, rest: first.rest, first };
  const rest = fns.map((d) => d.rest).join("\n");
  if (fns.some((d) => !d.shape)) return { kind: "function", shape: null, sig: null, rest, first };
  const shapes = fns.map((d) => d.shape!);
  return {
    kind: "function",
    shape: { required: Math.min(...shapes.map((s) => s.required)), total: shapes.some((s) => s.total === null) ? null : Math.max(...shapes.map((s) => s.total!)) },
    sig: fns.map((d) => d.sig).join("|"),
    rest,
    first,
  };
}

function compare(before: Agg, after: Agg): How | null {
  if (before.kind !== "function" || after.kind !== "function") return null;
  // A list that can't be read is "changed" when its line changed: never guessed.
  if (!before.shape || !after.shape) return before.rest === after.rest ? null : { kind: "changed" };
  if (after.shape.required > before.shape.required) return { kind: "more", n: after.shape.required - before.shape.required };
  const was = before.shape.total;
  const now = after.shape.total;
  if (was !== null && now !== null && now < was) return { kind: "fewer", n: was - now };
  if (was === null && now !== null) return { kind: "changed" };
  return null;
}

/** The same parameters under another name, as far as can be read. */
function sameList(a: Def, b: Def): boolean {
  if (a.kind !== b.kind) return false;
  if (a.sig !== null && b.sig !== null) return a.sig === b.sig;
  if (a.sig !== null || b.sig !== null) return false;
  return a.rest === b.rest;
}

/** How alike two names are: their shared start and end. `getUser` and `fetchUser` share `User`. */
function alike(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  return head + tail;
}

/**
 * Names a file still exports without defining a function by them: `export const old = renamed`,
 * `export { renamed as old }`, `old = renamed`, `pub use x as old`. An old name that still resolves,
 * kept as an alias or re-exported from where it moved, is not gone.
 */
function aliasNames(lang: Lang, lines: readonly DiffLine[]): string[] {
  const out: string[] = [];
  const list = (text: string) => {
    for (const piece of text.split(",")) {
      const m = /([A-Za-z_$][\w$]*)\s*$/.exec(piece);
      if (m) out.push(m[1]!);
    }
  };
  for (const { text } of lines) {
    if (lang === "ts") {
      const bind = /^export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(text);
      if (bind) out.push(bind[1]!);
      const braces = /^export\s*(?:type\s*)?\{([^}]*)\}/.exec(text);
      if (braces) list(braces[1]!);
    } else if (lang === "py") {
      const bind = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/.exec(text);
      if (bind) out.push(bind[1]!);
    } else if (lang === "go") {
      const bind = /^(?:var|const)\s+([A-Z]\w*)/.exec(text);
      if (bind) out.push(bind[1]!);
    } else {
      const bind = /^pub\s+(?:const|static|type)\s+([A-Za-z_]\w*)/.exec(text);
      if (bind) out.push(bind[1]!);
      const use = /^pub(?:\s*\([^)]*\))?\s+use\s+([^;]*);/.exec(text);
      if (use) list(use[1]!.replace(/[{}]/g, ""));
    }
  }
  return out;
}

const group = (defs: readonly Def[]): Map<string, Def[]> => {
  const by = new Map<string, Def[]>();
  for (const d of defs) by.set(d.id, [...(by.get(d.id) ?? []), d]);
  return by;
};

/**
 * The public functions and classes whose contract the diff changed. With `texts` (the whole file before
 * and after) definitions are read whole; without, only from the changed lines, where a parameter list
 * that runs over unchanged lines can't be read and so counts as changed when its first line did.
 */
export function changedSymbols(files: readonly FileDiff[], texts?: Texts): RippleSymbol[] {
  type Side = { path: string; lang: Lang; before: Map<string, Def[]>; after: Map<string, Def[]> };
  const sides: Side[] = [];
  const aliases = new Map<Lang, Set<string>>();
  for (const f of files) {
    const lang = langOf(f.path);
    if (!lang || isTestFile(f.path)) continue;
    const full = texts?.get(f.path);
    const before = f.status === "A" ? [] : full ? (full.before === null ? [] : extractDefs(lang, linesOf(full.before))) : extractDefs(lang, f.removed);
    const wrote = f.status === "D" ? [] : full ? (full.after === null ? [] : linesOf(full.after)) : f.added;
    sides.push({ path: f.path, lang, before: group(before), after: group(extractDefs(lang, wrote)) });
    const known = aliases.get(lang) ?? new Set<string>();
    for (const name of aliasNames(lang, wrote)) known.add(name);
    aliases.set(lang, known);
  }
  // What each file defines that it did not before: a function that moved is not removed.
  const added = new Map<string, { path: string; defs: Def[] }>();
  for (const s of sides) {
    for (const [id, defs] of s.after) if (!s.before.has(id) && !added.has(id)) added.set(id, { path: s.path, defs });
  }
  const out: RippleSymbol[] = [];
  for (const s of sides) {
    const taken = new Set<string>();
    for (const [id, defs] of s.before) {
      const was = aggOf(defs);
      const name = was.first.name;
      const owner = was.first.owner;
      const push = (path: string, how: How, now: Agg | null) => out.push({ name, owner, path, lang: s.lang, how, shape: how.kind === "removed" || how.kind === "renamed" ? null : (now?.shape ?? null) });
      const same = s.after.get(id);
      if (same) {
        const now = aggOf(same);
        const how = compare(was, now);
        if (how) push(s.path, how, now);
        continue;
      }
      const moved = added.get(id);
      if (moved && moved.path !== s.path) {
        const now = aggOf(moved.defs);
        const how = compare(was, now);
        if (how) push(moved.path, how, now);
        continue;
      }
      // Kept under the old name as an alias, or re-exported from where it moved: callers still resolve.
      if (aliases.get(s.lang)?.has(name)) continue;
      const targets = [...s.after.values()]
        .map((d) => d[0]!)
        .filter((d) => !s.before.has(d.id) && !taken.has(d.id) && sameList(was.first, d))
        .sort((a, b) => alike(name, b.name) - alike(name, a.name) || a.line - b.line);
      const target = targets[0];
      if (target) {
        taken.add(target.id);
        push(s.path, { kind: "renamed", to: target.name }, null);
      } else push(s.path, { kind: "removed" }, null);
    }
  }
  return out;
}

/** What changed, in words: "removed", "renamed to fetchUser", "one parameter fewer". */
export function howWords(how: How): string {
  switch (how.kind) {
    case "removed":
      return "removed";
    case "renamed":
      return `renamed to ${how.to}`;
    case "more":
      return how.n === 1 ? "one more required parameter" : `${how.n} more required parameters`;
    case "fewer":
      return how.n === 1 ? "one parameter fewer" : `${how.n} parameters fewer`;
    default:
      return "its parameters changed";
  }
}

// ── Where the old shape is still used ──────────────────────────────────────────────────────────

export type Hit = { path: string; line: number; text: string };
export type Use = { path: string; line: number; text: string };
export type Uses = { total: number; files: number; list: Use[] };

/** At most this many uses are listed for a symbol; the total says how many there are. */
export const MAX_USES = 20;
/** At most this many symbols are searched for. */
export const MAX_SYMBOLS = 12;

/** `git grep -n -z` output: `path NUL line NUL text`, one hit per line. */
export function parseGrep(out: string): Hit[] {
  const hits: Hit[] = [];
  for (const record of out.split("\n")) {
    const a = record.indexOf("\0");
    const b = a < 0 ? -1 : record.indexOf("\0", a + 1);
    if (b < 0) continue;
    const line = Number(record.slice(a + 1, b));
    if (!Number.isInteger(line) || line < 1) continue;
    hits.push({ path: record.slice(0, a).replace(/\\/g, "/"), line, text: record.slice(b + 1).replace(/\r$/, "") });
  }
  return hits;
}

/** Code nobody writes by hand, and what isn't the project's own. */
const SKIP_PATH = /(?:^|\/)(?:node_modules|dist|build|vendor|target|coverage|\.next|\.git)\/|\.min\.[cm]?js$|\.map$|\.snap$/i;

/** Names too common to mean a function by themselves: only a call counts as a use of one. */
const GENERIC = new Set(
  "main run get set init start stop test index handler render update create load save open close read write parse format build setup config help new name id type value data add remove delete list find check send call apply default exec execute process handle make log print show hide next done error fail emit on off use map filter".split(" "),
);
const isGeneric = (name: string): boolean => name.length < 4 || GENERIC.has(name.toLowerCase());

/**
 * The line as code: strings are emptied (their quotes stay, so an argument still counts) and comments
 * blanked, so a name in a string or a comment is not a use. Same length as the line.
 */
function codeOf(text: string, lang: Lang): string {
  // A line inside a /* ... */ comment: the usual ` * text` shape.
  if (lang !== "py" && /^\s*\*(?:\s|\/|$)/.test(text)) return " ".repeat(text.length);
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) {
        quote = "";
        out += ch;
      } else if (ch === "\\" && escapes(lang, quote)) {
        out += "  ";
        i++;
      } else out += " ";
      continue;
    }
    // A template literal's text is left as it is: what is inside `${...}` is code.
    if ((ch === "`" && lang === "go") || ch === '"' || (ch === "'" && opensString(ch, text, i, lang))) {
      quote = ch;
      out += ch;
      continue;
    }
    if (lang === "py" ? ch === "#" : ch === "/" && text[i + 1] === "/") return out.padEnd(text.length, " ");
    if (lang !== "py" && ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += " ".repeat(stop - i);
      i = stop - 1;
      continue;
    }
    out += ch;
  }
  return out.slice(0, text.length);
}

/** How many arguments a call passes, or null when it can't be told (a spread, a list that runs over the line). */
function argCount(code: string, open: number, lang: Lang): number | null {
  const got = balance([{ line: 1, text: code }], 0, open, lang);
  if (!got) return null;
  const pieces = splitTop(got.inside, lang);
  if (pieces.some((p) => p.startsWith("...") || (lang === "py" && p.startsWith("*")) || (lang === "go" && p.endsWith("...")))) return null;
  return pieces.length;
}

const IMPORT_LINE = /^\s*(?:import\b|from\b|use\b|export\s*(?:\*|\{)|(?:const|let|var)\b[^=]*=\s*(?:await\s+)?(?:require|import)\s*\()/;

type Candidate = { hit: Hit; kind: "call" | "import" | "ref"; argc: number | null; /** On a line the change itself wrote. */ mine: boolean };

/**
 * The uses of `sym` the change left as they were: occurrences of the name as a whole word, in code (not
 * in a comment or a string), other than a definition, and not on a line the change itself wrote. A file
 * the diff touched counts too, for its lines the diff didn't write. Imports count for a symbol that is
 * gone or renamed; for one whose parameters changed, a call that already fits the new list doesn't, and
 * an import counts only where nothing else in the file uses the name. A name too common to mean
 * anything alone (`run`, `get`) counts only where it is called. At most 20 are listed.
 */
export function staleUses(sym: Pick<RippleSymbol, "name" | "owner" | "lang" | "how" | "shape">, hits: readonly Hit[], touched: ReadonlyMap<string, ReadonlySet<number>> = new Map()): Uses {
  const word = new RegExp(`(?<![\\w$])${esc(sym.name)}(?![\\w$])`, "g");
  const cands: Candidate[] = [];
  for (const hit of hits) {
    if (SKIP_PATH.test(hit.path)) continue;
    const lang = langOf(hit.path) ?? (/\.(?:vue|svelte)$/i.test(hit.path) ? "ts" : null);
    if (lang !== sym.lang) continue;
    const code = codeOf(hit.text, lang);
    const found = [...code.matchAll(word)];
    if (!found.length) continue;
    // The definition itself, or another function that has the same name.
    if (defHead(lang, hit.text)?.name === sym.name) continue;
    // A Go method is called on a value: `x.Name(`.
    if (sym.owner && !found.some((m) => code[m.index! - 1] === ".")) continue;
    let kind: Candidate["kind"] = "ref";
    let argc: number | null = null;
    for (const m of found) {
      const from = m.index! + sym.name.length;
      const call = /^\s*(?:::)?(?:<[^()]*>)?\s*\(/.exec(code.slice(from));
      if (!call) continue;
      kind = "call";
      argc = argCount(code, from + call[0].length - 1, lang);
      break;
    }
    if (kind !== "call") kind = IMPORT_LINE.test(code) || new RegExp(`^\\s*(?:type\\s+)?${esc(sym.name)}(?:\\s+as\\s+[\\w$]+)?\\s*,?\\s*$`).test(code) ? "import" : "ref";
    // What the change wrote itself is the change; it still shows that the file uses the name.
    cands.push({ hit, kind, argc, mine: touched.get(hit.path)?.has(hit.line) === true });
  }
  const generic = isGeneric(sym.name);
  const reshaped = sym.how.kind === "more" || sym.how.kind === "fewer" || sym.how.kind === "changed";
  const used = new Set(cands.filter((c) => c.kind !== "import").map((c) => c.hit.path));
  const kept = cands.filter((c) => {
    if (c.mine) return false;
    if (generic && c.kind !== "call") return false;
    if (!reshaped) return true;
    if (c.kind === "import" && used.has(c.hit.path)) return false;
    const shape = sym.shape;
    // A call that already passes what the new list takes is fine as it is.
    if (c.kind === "call" && shape && c.argc !== null && c.argc >= shape.required && (shape.total === null || c.argc <= shape.total)) return false;
    return true;
  });
  // Tests last: what the code calls matters more than what a test calls.
  kept.sort((a, b) => Number(isTestFile(a.hit.path)) - Number(isTestFile(b.hit.path)) || (a.hit.path < b.hit.path ? -1 : a.hit.path > b.hit.path ? 1 : a.hit.line - b.hit.line));
  return {
    total: kept.length,
    files: new Set(kept.map((c) => c.hit.path)).size,
    // A line of someone's code can hold a key: it is masked before it goes anywhere.
    list: kept.slice(0, MAX_USES).map((c) => ({ path: c.hit.path, line: c.hit.line, text: redactSecrets(c.hit.text.trim()).slice(0, 160) })),
  };
}

/** The lines each touched file gained: a use on one of them is the agent's own work. */
export function addedLines(files: readonly FileDiff[]): Map<string, Set<number>> {
  return new Map(files.map((f) => [f.path, new Set(f.added.map((l) => l.line))]));
}

// ── What it says ───────────────────────────────────────────────────────────────────────────────

export type RippleSymbolView = { name: string; owner: string | null; path: string; how: How; uses: Uses | null };
export type RippleView = {
  symbols: RippleSymbolView[];
  /** Symbols that changed shape beyond the first 12: not searched for. */
  more: number;
  at: string;
};

export const symbolLabel = (s: Pick<RippleSymbolView, "name" | "owner">): string => (s.owner ? `${s.owner}.${s.name}` : s.name);

const plural = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** Whether any symbol still has uses written for the old shape: what the card is shown for. */
export const hasStale = (v: Pick<RippleView, "symbols">): boolean => v.symbols.some((s) => (s.uses?.total ?? 0) > 0);

/**
 * What `faro_ripple` tells an agent: one line per symbol, with where the uses are. Plain text, at most
 * `max` characters.
 */
export function rippleText(view: RippleView, max = 2000): string {
  if (!view.symbols.length) return "No public function changed shape.";
  const lines = view.symbols.map((s) => {
    const head = `${symbolLabel(s)}: ${howWords(s.how)}.`;
    if (!s.uses) return `${head} Couldn't search for its uses.`;
    if (!s.uses.total) return `${head} No other uses found.`;
    const shown = s.uses.list.slice(0, 8).map((u) => `${u.path}:${u.line}`);
    const rest = s.uses.total - shown.length;
    return `${head} ${plural(s.uses.total, "use", "uses")} in ${plural(s.uses.files, "file", "files")} not updated by this change: ${shown.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}.`;
  });
  const tail = [view.more > 0 ? `${view.more} more changed and were not searched.` : "", hasStale(view) ? "Update those uses, or say why they are fine as they are. The search is by name: it can't tell a different function with the same name." : ""].filter(Boolean);
  const text = [...lines, ...tail].join("\n");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * What "Tell the agent" sends: each symbol with uses left, a few of them with their lines. Null when
 * there is nothing to tell.
 */
export function tellText(view: RippleView, max = 4000): string | null {
  const stale = view.symbols.filter((s) => (s.uses?.total ?? 0) > 0);
  if (!stale.length) return null;
  const blocks = stale.map((s) => {
    const uses = s.uses!;
    const shown = uses.list.slice(0, 8).map((u) => `  ${u.path}:${u.line}  ${u.text.slice(0, 120)}`);
    const rest = uses.total - shown.length;
    return [`- ${symbolLabel(s)}: ${howWords(s.how)}. ${plural(uses.total, "use", "uses")} in ${plural(uses.files, "file", "files")}:`, ...shown, ...(rest > 0 ? [`  … and ${rest} more`] : [])].join("\n");
  });
  const text = [
    "This branch changed public functions, and some places still use them as they were:",
    "",
    ...blocks,
    "",
    "Update those uses to match, or tell me why they are fine as they are. Don't change the function back unless the change itself was a mistake. Faro searched by name, so a use may belong to another function with the same name.",
  ].join("\n");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

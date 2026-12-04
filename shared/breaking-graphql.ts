/**
 * GraphQL schemas written as SDL (`.graphql`, `.gql`), old against new (Faro 1.17 C), with no library. A small parser
 * for `type`, `interface`, `input`, `enum`, `union`, `scalar`, `schema` and `extend`, with fields, arguments and
 * their default values, `!` and lists, directives (only `@deprecated` is looked at), descriptions and comments.
 * Queries, mutations and fragments in the same files are skipped: they are what clients send, not what the server
 * offers.
 *
 * The changed `.graphql` files of a branch are read together, as one schema (a type moved from one file to another
 * is not removed). Breaking: a type or field removed; a field's type changed so that clients break (an output made
 * nullable, an input made non-null, another type); a required argument added; an argument removed or retyped; an enum
 * value removed; a union member removed; an input field made required. A field that was `@deprecated` before it was
 * removed says so: that is softer.
 */
import { finding, settle, type FileResult, type Finding, type Note } from "./breaking-words";

// ── Tokens ─────────────────────────────────────────────────────────────────────────────────────

type Tok = { t: "name" | "punct" | "string" | "num"; v: string; line: number; start: number; end: number };

class Bad extends Error {
  line: number;
  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}

function tokenize(src: string): Tok[] {
  const text = src.replace(/^\uFEFF/, "");
  const out: Tok[] = [];
  let p = 0;
  let line = 1;
  while (p < text.length) {
    const ch = text[p]!;
    if (ch === "\n") {
      line++;
      p++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === ",") {
      p++;
      continue;
    }
    if (ch === "#") {
      while (p < text.length && text[p] !== "\n") p++;
      continue;
    }
    const start = p;
    const at = line;
    if (text.startsWith('"""', p)) {
      p += 3;
      for (;;) {
        if (p >= text.length) throw new Bad("a block string is never closed", at);
        if (text.startsWith('\\"""', p)) {
          p += 4;
          continue;
        }
        if (text.startsWith('"""', p)) {
          p += 3;
          break;
        }
        if (text[p] === "\n") line++;
        p++;
      }
      out.push({ t: "string", v: text.slice(start, p), line: at, start, end: p });
      continue;
    }
    if (ch === '"') {
      p++;
      for (;;) {
        const c = text[p];
        if (c === undefined || c === "\n") throw new Bad("a string is never closed", at);
        p++;
        if (c === "\\") p++;
        else if (c === '"') break;
      }
      out.push({ t: "string", v: text.slice(start, p), line: at, start, end: p });
      continue;
    }
    if (text.startsWith("...", p)) {
      out.push({ t: "punct", v: "...", line, start, end: p + 3 });
      p += 3;
      continue;
    }
    if ("!$&():=@[]{|}".includes(ch)) {
      out.push({ t: "punct", v: ch, line, start, end: p + 1 });
      p++;
      continue;
    }
    const name = /^[_A-Za-z][_0-9A-Za-z]*/.exec(text.slice(p, p + 256));
    if (name) {
      out.push({ t: "name", v: name[0], line, start, end: p + name[0].length });
      p += name[0].length;
      continue;
    }
    const num = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/.exec(text.slice(p, p + 64));
    if (num) {
      out.push({ t: "num", v: num[0], line, start, end: p + num[0].length });
      p += num[0].length;
      continue;
    }
    throw new Bad(`unexpected character ${JSON.stringify(ch)}`, line);
  }
  return out;
}

// ── The schema ─────────────────────────────────────────────────────────────────────────────────

export type GArg = { name: string; type: string; def: string | null; line: number; deprecated: boolean };
export type GField = { name: string; type: string; args: Map<string, GArg>; def: string | null; line: number; deprecated: boolean };
export type GKind = "object" | "interface" | "input" | "enum" | "union" | "scalar";
export type GType = {
  name: string;
  kind: GKind;
  file: string;
  line: number;
  fields: Map<string, GField>;
  values: Map<string, { line: number; deprecated: boolean }>;
  members: Map<string, number>;
  implement: Map<string, number>;
};
export type GModel = { types: Map<string, GType>; schema: boolean };

const KEYWORDS = new Set(["type", "interface", "input", "enum", "union", "scalar", "schema", "extend", "directive", "query", "mutation", "subscription", "fragment"]);

/** A type is a name wrapped in `[` and `!`; nothing real comes near this, and a fuzzed file can't exhaust the stack. */
const MAX_TYPE_DEPTH = 32;

/** One file's definitions. Throws `Bad` when the text isn't GraphQL. */
function parseSdl(file: string, src: string, into: GModel): void {
  const text = src.replace(/^\uFEFF/, "");
  const toks = tokenize(text);
  let i = 0;
  const peek = (): Tok | undefined => toks[i];
  const is = (v: string): boolean => toks[i]?.t === "punct" && toks[i]!.v === v;
  const lineNow = (): number => toks[Math.min(i, toks.length - 1)]?.line ?? 1;
  const take = (v: string): Tok => {
    if (!is(v)) throw new Bad(`expected ${v}`, lineNow());
    return toks[i++]!;
  };
  const name = (): Tok => {
    const tok = peek();
    if (!tok || tok.t !== "name") throw new Bad("expected a name", lineNow());
    i++;
    return tok;
  };
  const description = () => {
    if (peek()?.t === "string") i++;
  };

  /** Skips a balanced `( … )`, `[ … ]` or `{ … }` that starts at the cursor. */
  const skipGroup = () => {
    const open = toks[i]!.v;
    const close = open === "(" ? ")" : open === "[" ? "]" : "}";
    let depth = 0;
    for (; i < toks.length; i++) {
      const tok = toks[i]!;
      if (tok.t !== "punct") continue;
      if (tok.v === open) depth++;
      else if (tok.v === close && --depth === 0) {
        i++;
        return;
      }
    }
    throw new Bad(`${open} is never closed`, toks[toks.length - 1]?.line ?? 1);
  };

  /** `@a @b(x: 1)`; whether `@deprecated` is among them. */
  const directives = (): boolean => {
    let deprecated = false;
    while (is("@")) {
      i++;
      if (name().v === "deprecated") deprecated = true;
      if (is("(")) skipGroup();
    }
    return deprecated;
  };

  const typeRef = (depth = 0): string => {
    if (depth > MAX_TYPE_DEPTH) throw new Bad("a type is nested too deeply", lineNow());
    let s: string;
    if (is("[")) {
      i++;
      s = `[${typeRef(depth + 1)}]`;
      take("]");
    } else s = name().v;
    if (is("!")) {
      i++;
      s += "!";
    }
    return s;
  };

  /** A default value, as the text it was written in. */
  const value = (): string => {
    const first = peek();
    if (!first) throw new Bad("expected a value", lineNow());
    if (is("[") || is("{")) {
      const start = first.start;
      skipGroup();
      return text.slice(start, toks[i - 1]!.end).replace(/\s+/g, " ");
    }
    if (is("$")) {
      i++;
      return `$${name().v}`;
    }
    i++;
    return first.v;
  };

  const args = (): Map<string, GArg> => {
    const out = new Map<string, GArg>();
    if (!is("(")) return out;
    i++;
    while (!is(")")) {
      if (!peek()) throw new Bad("( is never closed", lineNow());
      description();
      const n = name();
      take(":");
      const type = typeRef();
      let def: string | null = null;
      if (is("=")) {
        i++;
        def = value();
      }
      out.set(n.v, { name: n.v, type, def, line: n.line, deprecated: directives() });
    }
    i++;
    return out;
  };

  const fields = (type: GType, input: boolean) => {
    if (!is("{")) return;
    i++;
    while (!is("}")) {
      if (!peek()) throw new Bad("{ is never closed", lineNow());
      description();
      const n = name();
      const a = input ? new Map<string, GArg>() : args();
      take(":");
      const t = typeRef();
      let def: string | null = null;
      if (input && is("=")) {
        i++;
        def = value();
      }
      type.fields.set(n.v, { name: n.v, type: t, args: a, def, line: n.line, deprecated: directives() });
    }
    i++;
  };

  const typeFor = (kind: GKind, n: Tok): GType => {
    const known = into.types.get(n.v);
    if (known) return known;
    const made: GType = { name: n.v, kind, file, line: n.line, fields: new Map(), values: new Map(), members: new Map(), implement: new Map() };
    into.types.set(n.v, made);
    return made;
  };

  const definition = () => {
    const kw = name();
    switch (kw.v) {
      case "scalar": {
        typeFor("scalar", name());
        directives();
        return;
      }
      case "type":
      case "interface": {
        const type = typeFor(kw.v === "type" ? "object" : "interface", name());
        if (peek()?.t === "name" && peek()!.v === "implements") {
          i++;
          if (is("&")) i++;
          for (;;) {
            const n = name();
            type.implement.set(n.v, n.line);
            if (is("&")) {
              i++;
              continue;
            }
            // The old syntax, `implements A, B`: the commas are gone, so the next name is another interface unless it starts a definition.
            const next = peek();
            if (next?.t === "name" && !KEYWORDS.has(next.v)) continue;
            break;
          }
        }
        directives();
        fields(type, false);
        return;
      }
      case "input": {
        const type = typeFor("input", name());
        directives();
        fields(type, true);
        return;
      }
      case "enum": {
        const type = typeFor("enum", name());
        directives();
        if (is("{")) {
          i++;
          while (!is("}")) {
            if (!peek()) throw new Bad("{ is never closed", lineNow());
            description();
            const v = name();
            type.values.set(v.v, { line: v.line, deprecated: directives() });
          }
          i++;
        }
        return;
      }
      case "union": {
        const type = typeFor("union", name());
        directives();
        if (is("=")) {
          i++;
          if (is("|")) i++;
          for (;;) {
            const m = name();
            type.members.set(m.v, m.line);
            if (is("|")) {
              i++;
              continue;
            }
            break;
          }
        }
        return;
      }
      case "schema": {
        directives();
        if (is("{")) skipGroup();
        return;
      }
      default:
        throw new Bad(`unexpected ${kw.v}`, kw.line);
    }
  };

  while (i < toks.length) {
    description();
    const tok = peek();
    if (!tok) break;
    if (is("{")) {
      // A query without its keyword.
      skipGroup();
      continue;
    }
    if (tok.t !== "name") throw new Bad(`unexpected ${tok.v}`, tok.line);
    switch (tok.v) {
      case "extend":
        i++;
        into.schema = true;
        definition();
        break;
      case "directive": {
        i++;
        take("@");
        name();
        if (is("(")) skipGroup();
        if (peek()?.t === "name" && peek()!.v === "repeatable") i++;
        if (!(peek()?.t === "name" && peek()!.v === "on")) throw new Bad("expected on", lineNow());
        i++;
        if (is("|")) i++;
        name();
        while (is("|")) {
          i++;
          name();
        }
        break;
      }
      case "query":
      case "mutation":
      case "subscription":
      case "fragment": {
        // Skip to the selection set and past it.
        while (i < toks.length && !is("{")) i++;
        if (i < toks.length) skipGroup();
        break;
      }
      default:
        into.schema = true;
        definition();
    }
  }
}

/** A file's definitions; `ok: false` when it isn't GraphQL. */
export function parseGraphql(file: string, src: string, into: GModel = { types: new Map(), schema: false }): { ok: true; model: GModel } | { ok: false; reason: string; line: number } {
  try {
    parseSdl(file, src, into);
    return { ok: true, model: into };
  } catch (error) {
    if (error instanceof Bad) return { ok: false, reason: `isn't well formed: ${error.message} (line ${error.line})`, line: error.line };
    throw error;
  }
}

// ── Types that clients can still use ───────────────────────────────────────────────────────────

type Ref = { k: "named"; name: string } | { k: "list"; of: Ref } | { k: "non"; of: Ref };

function refOf(s: string): Ref {
  if (s.endsWith("!")) return { k: "non", of: refOf(s.slice(0, -1)) };
  if (s.startsWith("[") && s.endsWith("]")) return { k: "list", of: refOf(s.slice(1, -1)) };
  return { k: "named", name: s };
}

/** Whether clients that read a field of type `o` can read it as `n`: a type made stricter is fine, made looser is not. */
function safeOutput(o: Ref, n: Ref): boolean {
  if (o.k === "named") return (n.k === "named" && n.name === o.name) || (n.k === "non" && safeOutput(o, n.of));
  if (o.k === "list") return (n.k === "list" && safeOutput(o.of, n.of)) || (n.k === "non" && safeOutput(o, n.of));
  return n.k === "non" && safeOutput(o.of, n.of);
}

/** Whether clients that send a value of type `o` can still send it as `n`: a type made looser is fine, made stricter is not. */
function safeInput(o: Ref, n: Ref): boolean {
  if (o.k === "named") return n.k === "named" && n.name === o.name;
  if (o.k === "list") return n.k === "list" && safeInput(o.of, n.of);
  return (n.k === "non" && safeInput(o.of, n.of)) || (n.k !== "non" && safeInput(o.of, n));
}

const safeChange = (o: string, n: string, input: boolean): boolean => (input ? safeInput(refOf(o), refOf(n)) : safeOutput(refOf(o), refOf(n)));

/** The same type, now non-null: what "made required" looks like. */
const madeRequired = (o: string, n: string): boolean => !o.endsWith("!") && n === `${o}!`;

type Out = Finding[];

function diffType(o: GType, n: GType, out: Out): void {
  const input = o.kind === "input";
  if (o.kind === "object" || o.kind === "interface" || o.kind === "input") {
    for (const [fname, was] of o.fields) {
      const now = n.fields.get(fname);
      const where = `${o.name}.${fname}`;
      if (!now) {
        out.push(finding(o.file, input ? "gql-input-field-removed" : "gql-field-removed", where, {}, { breaking: true, line: was.line, lineIn: "old", deprecated: was.deprecated }));
        continue;
      }
      if (was.type !== now.type) {
        if (!safeChange(was.type, now.type, input)) {
          const required = input && madeRequired(was.type, now.type) && now.def === null;
          out.push(finding(n.file, required ? "gql-input-now-required" : "gql-field-type-changed", where, { from: was.type, to: now.type }, { breaking: true, line: now.line }));
        } else out.push(finding(n.file, "gql-field-type-safe", where, { from: was.type, to: now.type }, { breaking: false, line: now.line }));
      }
      if (!was.deprecated && now.deprecated) out.push(finding(n.file, "gql-deprecated", where, {}, { breaking: false, line: now.line }));
      for (const [aname, wasArg] of was.args) {
        const nowArg = now.args.get(aname);
        const point = `${where}(${aname}:)`;
        if (!nowArg) {
          out.push(finding(o.file, "gql-arg-removed", point, { arg: aname, field: where }, { breaking: true, line: wasArg.line, lineIn: "old", deprecated: wasArg.deprecated }));
          continue;
        }
        if (wasArg.type !== nowArg.type) {
          if (!safeChange(wasArg.type, nowArg.type, true)) {
            const required = madeRequired(wasArg.type, nowArg.type) && nowArg.def === null;
            out.push(finding(n.file, required ? "gql-arg-now-required" : "gql-arg-type-changed", point, { arg: aname, field: where, from: wasArg.type, to: nowArg.type }, { breaking: true, line: nowArg.line }));
          } else out.push(finding(n.file, "gql-arg-type-safe", point, { arg: aname, field: where, from: wasArg.type, to: nowArg.type }, { breaking: false, line: nowArg.line }));
        }
        if (wasArg.def !== nowArg.def) out.push(finding(n.file, "gql-arg-default-changed", point, { arg: aname, field: where, from: wasArg.def ?? "none", to: nowArg.def ?? "none" }, { breaking: false, line: nowArg.line }));
      }
      for (const [aname, nowArg] of now.args) {
        if (was.args.has(aname)) continue;
        const point = `${where}(${aname}:)`;
        const required = nowArg.type.endsWith("!") && nowArg.def === null;
        out.push(finding(n.file, required ? "gql-arg-required-added" : "gql-arg-optional-added", point, { arg: aname, field: where }, { breaking: required, line: nowArg.line }));
      }
    }
    for (const [fname, now] of n.fields) {
      if (o.fields.has(fname)) continue;
      const where = `${n.name}.${fname}`;
      if (input) {
        const required = now.type.endsWith("!") && now.def === null;
        out.push(finding(n.file, required ? "gql-input-required-added" : "gql-input-optional-added", where, {}, { breaking: required, line: now.line }));
      } else out.push(finding(n.file, "gql-field-added", where, {}, { breaking: false, line: now.line }));
    }
    if (!input) {
      for (const [iface, line] of o.implement) if (!n.implement.has(iface)) out.push(finding(o.file, "gql-interface-removed", `${o.name} implements ${iface}`, { type: o.name, interface: iface }, { breaking: true, line, lineIn: "old" }));
    }
  } else if (o.kind === "enum") {
    for (const [v, was] of o.values) {
      if (!n.values.has(v)) out.push(finding(o.file, "gql-enum-value-removed", `${o.name}.${v}`, { type: o.name, value: v }, { breaking: true, line: was.line, lineIn: "old", deprecated: was.deprecated }));
    }
    for (const [v, now] of n.values) {
      if (!o.values.has(v)) out.push(finding(n.file, "gql-enum-value-added", `${n.name}.${v}`, { type: n.name, value: v }, { breaking: false, line: now.line }));
      else if (!o.values.get(v)!.deprecated && now.deprecated) out.push(finding(n.file, "gql-deprecated", `${n.name}.${v}`, {}, { breaking: false, line: now.line }));
    }
  } else if (o.kind === "union") {
    for (const [m, line] of o.members) {
      if (!n.members.has(m)) out.push(finding(o.file, "gql-union-member-removed", `${o.name} | ${m}`, { type: o.name, member: m }, { breaking: true, line, lineIn: "old" }));
    }
    for (const [m, line] of n.members) {
      if (!o.members.has(m)) out.push(finding(n.file, "gql-union-member-added", `${n.name} | ${m}`, { type: n.name, member: m }, { breaking: false, line }));
    }
  }
}

/** Adds one file's types to the schema the changed files make together. A type defined again (an `extend`) gains the new fields. */
function mergeInto(into: GModel, from: GModel): void {
  if (from.schema) into.schema = true;
  for (const [name, t] of from.types) {
    const have = into.types.get(name);
    if (!have) {
      into.types.set(name, t);
      continue;
    }
    for (const [k, v] of t.fields) have.fields.set(k, v);
    for (const [k, v] of t.values) have.values.set(k, v);
    for (const [k, v] of t.members) have.members.set(k, v);
    for (const [k, v] of t.implement) have.implement.set(k, v);
  }
}

/**
 * The changed SDL files of a branch, before and after, read as one schema each. `before` and `after` are the files'
 * texts (null when a file was added or deleted); `paths` lists every file once, by its path now (or before, when it was
 * deleted) and the path it had.
 */
export function compareGraphql(files: ReadonlyArray<{ path: string; was: string | null; before: string | null; after: string | null }>): FileResult[] {
  const oldModel: GModel = { types: new Map(), schema: false };
  const newModel: GModel = { types: new Map(), schema: false };
  const results = new Map<string, FileResult>();
  const base = (f: (typeof files)[number]): FileResult => ({ path: f.path, was: f.was && f.was !== f.path ? f.was : null, format: "graphql", status: f.after === null ? "removed" : f.before === null ? "added" : "compared", why: null, notes: [], findings: [], more: 0 });
  let unreadable = 0;
  for (const f of files) {
    const r = base(f);
    results.set(f.path, r);
    // Each side is read with the file's own path, so a finding knows which file a type is in. A file that can't be
    // read adds nothing to either side.
    let schematic = false;
    if (f.before !== null) {
      const read = parseGraphql(f.was ?? f.path, f.before);
      if (read.ok) {
        schematic ||= read.model.schema;
        mergeInto(oldModel, read.model);
      } else {
        unreadable++;
        r.status = "unreadable";
        r.why = { kind: "unreadable-old", d: { file: f.path, reason: read.reason } };
        continue;
      }
    }
    if (f.after !== null) {
      const read = parseGraphql(f.path, f.after);
      if (read.ok) {
        schematic ||= read.model.schema;
        mergeInto(newModel, read.model);
      } else {
        unreadable++;
        r.status = "unreadable";
        r.why = { kind: "unreadable-new", d: { file: f.path, reason: read.reason } };
      }
    }
    // A file that holds only queries and fragments is what clients send, not what the server offers.
    if (!schematic && r.status !== "unreadable") Object.assign(r, { status: "skipped", why: { kind: "status-not-schema", d: { file: f.path } } satisfies Note });
  }
  if (!oldModel.schema && !newModel.schema) return [...results.values()];
  const out: Out = [];
  for (const [name, o] of oldModel.types) {
    const n = newModel.types.get(name);
    if (!n) out.push(finding(o.file, "gql-type-removed", name, {}, { breaking: true, line: o.line, lineIn: "old" }));
    else if (o.kind !== n.kind) out.push(finding(n.file, "gql-type-kind-changed", name, { from: o.kind, to: n.kind }, { breaking: true, line: n.line }));
    else diffType(o, n, out);
  }
  for (const [name, n] of newModel.types) if (!oldModel.types.has(name)) out.push(finding(n.file, "gql-type-added", name, {}, { breaking: false, line: n.line }));

  const byFile = new Map<string, Finding[]>();
  for (const f of out) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  for (const [file, list] of byFile) {
    // The file may be named by its old path (a type removed from a file that moved).
    const r = [...results.values()].find((x) => x.path === file || x.was === file);
    if (!r || r.status === "unreadable") continue;
    const settled = settle(list);
    r.findings = settled.findings;
    r.more = settled.more;
  }
  if (unreadable) for (const r of results.values()) if (r.status !== "unreadable") r.notes.push({ kind: "bundle-partial", d: { n: unreadable } });
  return [...results.values()];
}

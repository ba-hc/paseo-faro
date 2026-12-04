/**
 * Protocol Buffers (`.proto`, proto3 and proto2), old against new (Faro 1.17 C), with no library. Messages (nested),
 * fields with their numbers and types, `reserved`, `oneof`, `map<,>`, enums, services and rpcs. Imports and options are
 * read past; a type is named by what it is called in its package, so a message moved to another file is not removed.
 * The changed files of a branch are read together.
 *
 * Breaking: a field number reused with another type or name; a field removed without reserving its number; a type
 * changed; an enum value's number changed, or the value removed without reserving it; an rpc removed or given other
 * request or response types; a message removed while something still refers to it by name.
 */
import { finding, settle, type FileResult, type Finding } from "./breaking-words";

// ── Tokens ─────────────────────────────────────────────────────────────────────────────────────

type Tok = { t: "name" | "num" | "str" | "punct"; v: string; line: number };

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
    } else if (ch === " " || ch === "\t" || ch === "\r") p++;
    else if (text.startsWith("//", p)) while (p < text.length && text[p] !== "\n") p++;
    else if (text.startsWith("/*", p)) {
      const end = text.indexOf("*/", p + 2);
      if (end < 0) throw new Bad("a comment is never closed", line);
      for (let k = p; k < end; k++) if (text[k] === "\n") line++;
      p = end + 2;
    } else if (ch === '"' || ch === "'") {
      const at = line;
      let q = p + 1;
      for (;;) {
        const c = text[q];
        if (c === undefined || c === "\n") throw new Bad("a string is never closed", at);
        q++;
        if (c === "\\") q++;
        else if (c === ch) break;
      }
      out.push({ t: "str", v: text.slice(p + 1, q - 1), line: at });
      p = q;
    } else if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(p, p + 256))!;
      out.push({ t: "name", v: m[0], line });
      p += m[0].length;
    } else if (/[0-9]/.test(ch) || (ch === "-" && /[0-9.]/.test(text[p + 1] ?? "")) || (ch === "." && /[0-9]/.test(text[p + 1] ?? ""))) {
      const m = /^-?(?:0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)/.exec(text.slice(p, p + 64));
      if (!m) throw new Bad("a bad number", line);
      out.push({ t: "num", v: m[0], line });
      p += m[0].length;
    } else if ("{}[]()<>=;,.:-+".includes(ch)) {
      out.push({ t: "punct", v: ch, line });
      p++;
    } else throw new Bad(`unexpected character ${JSON.stringify(ch)}`, line);
  }
  return out;
}

// ── The file ───────────────────────────────────────────────────────────────────────────────────

export type PField = { number: number; name: string; type: string; label: string; oneof: string | null; line: number };
export type PMessage = { full: string; file: string; line: number; fields: Map<number, PField>; reserved: Array<[number, number]>; reservedNames: Set<string> };
export type PValue = { name: string; number: number; line: number };
export type PEnum = { full: string; file: string; line: number; values: Map<string, PValue>; reserved: Array<[number, number]>; reservedNames: Set<string> };
export type PRpc = { name: string; req: string; res: string; reqStream: boolean; resStream: boolean; line: number };
export type PService = { full: string; file: string; line: number; rpcs: Map<string, PRpc> };
export type PModel = { pkg: string; messages: Map<string, PMessage>; enums: Map<string, PEnum>; services: Map<string, PService> };

const MAX_FIELD = 536870911;
/** Messages may nest, but not without end: a fuzzed file can't exhaust the stack. */
const MAX_NEST = 100;

/** One file's declarations. `pkg` replaces the file's own package when given (to compare a file whose package changed). */
export function parseProto(file: string, src: string, pkg?: string): { ok: true; model: PModel } | { ok: false; reason: string; line: number } {
  try {
    return { ok: true, model: readProto(file, src, pkg) };
  } catch (error) {
    if (error instanceof Bad) return { ok: false, reason: `isn't well formed: ${error.message} (line ${error.line})`, line: error.line };
    throw error;
  }
}

function readProto(file: string, src: string, pkgOverride: string | undefined): PModel {
  const toks = tokenize(src);
  let i = 0;
  const model: PModel = { pkg: pkgOverride ?? "", messages: new Map(), enums: new Map(), services: new Map() };
  const here = (): number => toks[Math.min(i, toks.length - 1)]?.line ?? 1;
  const isP = (v: string): boolean => toks[i]?.t === "punct" && toks[i]!.v === v;
  const isN = (v: string): boolean => toks[i]?.t === "name" && toks[i]!.v === v;
  const take = (v: string): void => {
    if (!isP(v)) throw new Bad(`expected ${v}`, here());
    i++;
  };
  const name = (): Tok => {
    const t = toks[i];
    if (!t || t.t !== "name") throw new Bad("expected a name", here());
    i++;
    return t;
  };
  /** `a.b.C`, with a leading dot when there is one. */
  const fullIdent = (): string => {
    let s = "";
    if (isP(".")) {
      s = ".";
      i++;
    }
    s += name().v;
    while (isP(".")) {
      i++;
      s += `.${name().v}`;
    }
    return s;
  };
  const number = (): number => {
    let sign = 1;
    if (isP("-")) {
      sign = -1;
      i++;
    } else if (isP("+")) i++;
    const t = toks[i];
    if (!t || t.t !== "num") throw new Bad("expected a number", here());
    i++;
    const n = /^0[xX]/.test(t.v) ? parseInt(t.v, 16) : Number(t.v);
    if (!Number.isFinite(n)) throw new Bad("a bad number", t.line);
    return sign * n;
  };
  /** Skips to the end of a statement (`;`), past any `[…]`, `{…}` and `(…)` in it. */
  const skipStatement = (): void => {
    let depth = 0;
    for (; i < toks.length; i++) {
      const t = toks[i]!;
      if (t.t !== "punct") continue;
      if (t.v === "{" || t.v === "[" || t.v === "(") depth++;
      else if (t.v === "}" || t.v === "]" || t.v === ")") depth--;
      else if (t.v === ";" && depth <= 0) {
        i++;
        return;
      }
    }
    throw new Bad("a statement is never finished", toks[toks.length - 1]?.line ?? 1);
  };
  /** Skips a `{ … }` block that starts at the cursor. */
  const skipBlock = (): void => {
    let depth = 0;
    for (; i < toks.length; i++) {
      const t = toks[i]!;
      if (t.t !== "punct") continue;
      if (t.v === "{") depth++;
      else if (t.v === "}" && --depth === 0) {
        i++;
        return;
      }
    }
    throw new Bad("{ is never closed", toks[toks.length - 1]?.line ?? 1);
  };
  const reserved = (ranges: Array<[number, number]>, names: Set<string>): void => {
    // `reserved 2, 15, 9 to 11, 40 to max;` or `reserved "a", "b";` (or bare names in editions).
    for (;;) {
      const t = toks[i];
      if (t?.t === "str") {
        names.add(t.v);
        i++;
      } else if (t?.t === "name" && t.v !== "to") {
        names.add(t.v);
        i++;
      } else {
        const lo = number();
        let hi = lo;
        if (isN("to")) {
          i++;
          if (isN("max")) {
            i++;
            hi = MAX_FIELD;
          } else hi = number();
        }
        ranges.push([lo, hi]);
      }
      if (isP(",")) {
        i++;
        continue;
      }
      take(";");
      return;
    }
  };
  const full = (scope: string, n: string): string => [model.pkg, scope, n].filter(Boolean).join(".");

  const field = (m: PMessage, oneof: string | null, label: string): void => {
    let type: string;
    if (isN("map") && toks[i + 1]?.t === "punct" && toks[i + 1]!.v === "<") {
      i += 2;
      const k = fullIdent();
      take(",");
      const v = fullIdent();
      take(">");
      type = `map<${k},${v}>`;
    } else type = fullIdent();
    const n = name();
    take("=");
    const num = number();
    if (isP("[")) skipStatementOptions();
    if (isP("{")) {
      // A proto2 `group`: its body is a message of its own, which Faro doesn't read.
      skipBlock();
    } else take(";");
    if (m.fields.has(num)) throw new Bad(`field number ${num} is used twice in ${m.full}`, n.line);
    m.fields.set(num, { number: num, name: n.v, type, label, oneof, line: n.line });
  };
  /** Skips a `[ … ]` of field or value options. */
  const skipStatementOptions = (): void => {
    let depth = 0;
    for (; i < toks.length; i++) {
      const t = toks[i]!;
      if (t.t !== "punct") continue;
      if (t.v === "[") depth++;
      else if (t.v === "]" && --depth === 0) {
        i++;
        return;
      }
    }
    throw new Bad("[ is never closed", toks[toks.length - 1]?.line ?? 1);
  };

  const message = (scope: string, depth = 0): void => {
    const n = name();
    if (depth > MAX_NEST) throw new Bad("messages are nested too deeply", n.line);
    const f = full(scope, n.v);
    const m: PMessage = { full: f, file, line: n.line, fields: new Map(), reserved: [], reservedNames: new Set() };
    model.messages.set(f, m);
    const inner = scope ? `${scope}.${n.v}` : n.v;
    take("{");
    while (!isP("}")) {
      const t = toks[i];
      if (!t) throw new Bad("{ is never closed", here());
      if (t.t === "punct" && t.v === ";") {
        i++;
        continue;
      }
      if (t.t === "punct" && t.v === ".") {
        // A field whose type is written from the root: `.a.B b = 1;`.
        field(m, null, "");
        continue;
      }
      if (t.t !== "name") throw new Bad(`unexpected ${t.v}`, t.line);
      switch (t.v) {
        case "message":
          i++;
          message(inner, depth + 1);
          break;
        case "enum":
          i++;
          enumeration(inner);
          break;
        case "option":
        case "extensions":
          skipStatement();
          break;
        case "extend":
          i++;
          fullIdent();
          skipBlock();
          break;
        case "reserved":
          i++;
          reserved(m.reserved, m.reservedNames);
          break;
        case "oneof": {
          i++;
          const o = name();
          take("{");
          while (!isP("}")) {
            if (!toks[i]) throw new Bad("{ is never closed", here());
            if (isN("option")) skipStatement();
            else field(m, o.v, "");
          }
          i++;
          break;
        }
        case "optional":
        case "required":
        case "repeated":
          i++;
          // proto2 `optional group Result = 1 { … }` reads as a field of type `group`.
          if (isN("group")) {
            i++;
            const g = name();
            take("=");
            const num = number();
            skipBlock();
            m.fields.set(num, { number: num, name: g.v, type: "group", label: t.v, oneof: null, line: g.line });
          } else field(m, null, t.v);
          break;
        default:
          field(m, null, "");
      }
    }
    i++;
  };

  const enumeration = (scope: string): void => {
    const n = name();
    const f = full(scope, n.v);
    const e: PEnum = { full: f, file, line: n.line, values: new Map(), reserved: [], reservedNames: new Set() };
    model.enums.set(f, e);
    take("{");
    while (!isP("}")) {
      const t = toks[i];
      if (!t) throw new Bad("{ is never closed", here());
      if (t.t === "punct" && t.v === ";") {
        i++;
        continue;
      }
      if (isN("option")) {
        skipStatement();
        continue;
      }
      if (isN("reserved")) {
        i++;
        reserved(e.reserved, e.reservedNames);
        continue;
      }
      const v = name();
      take("=");
      const num = number();
      if (isP("[")) skipStatementOptions();
      take(";");
      e.values.set(v.v, { name: v.v, number: num, line: v.line });
    }
    i++;
  };

  const service = (): void => {
    const n = name();
    const f = full("", n.v);
    const s: PService = { full: f, file, line: n.line, rpcs: new Map() };
    model.services.set(f, s);
    take("{");
    while (!isP("}")) {
      const t = toks[i];
      if (!t) throw new Bad("{ is never closed", here());
      if (t.t === "punct" && t.v === ";") {
        i++;
        continue;
      }
      if (isN("option")) {
        skipStatement();
        continue;
      }
      if (!isN("rpc")) throw new Bad(`unexpected ${t.v}`, t.line);
      i++;
      const r = name();
      take("(");
      const reqStream = isN("stream");
      if (reqStream) i++;
      const req = fullIdent();
      take(")");
      if (!isN("returns")) throw new Bad("expected returns", here());
      i++;
      take("(");
      const resStream = isN("stream");
      if (resStream) i++;
      const res = fullIdent();
      take(")");
      if (isP("{")) skipBlock();
      else take(";");
      s.rpcs.set(r.v, { name: r.v, req, res, reqStream, resStream, line: r.line });
    }
    i++;
  };

  while (i < toks.length) {
    const t = toks[i]!;
    if (t.t === "punct" && t.v === ";") {
      i++;
      continue;
    }
    if (t.t !== "name") throw new Bad(`unexpected ${t.v}`, t.line);
    switch (t.v) {
      case "syntax":
      case "edition":
      case "import":
      case "option":
        skipStatement();
        break;
      case "package":
        i++;
        {
          // A file compared under another package keeps the one it was given.
          const own = fullIdent();
          if (pkgOverride === undefined) model.pkg = own;
        }
        take(";");
        break;
      case "message":
        i++;
        message("");
        break;
      case "enum":
        i++;
        enumeration("");
        break;
      case "service":
        i++;
        service();
        break;
      case "extend":
        i++;
        fullIdent();
        skipBlock();
        break;
      default:
        throw new Bad(`unexpected ${t.v}`, t.line);
    }
  }
  return model;
}

/** The package a file says it is in, or "" when it says none. */
export function protoPackage(src: string): string | null {
  const m = /^\s*package\s+([A-Za-z_][\w.]*)\s*;/m.exec(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""));
  return m ? m[1]! : "";
}

// ── Comparing ──────────────────────────────────────────────────────────────────────────────────

const SCALARS = new Set(["double", "float", "int32", "int64", "uint32", "uint64", "sint32", "sint64", "fixed32", "fixed64", "sfixed32", "sfixed64", "bool", "string", "bytes", "group"]);

/** Types that share a wire format: the old and the new still decode each other's values (when they fit). */
const WIRE_GROUPS = [["int32", "int64", "uint32", "uint64", "bool"], ["sint32", "sint64"], ["fixed32", "sfixed32"], ["fixed64", "sfixed64"], ["string", "bytes"]];
const wireCompatible = (a: string, b: string): boolean => WIRE_GROUPS.some((g) => g.includes(a) && g.includes(b));

type Side = { model: PModel; known: Set<string> };

/** A type name as the package knows it: scalars as they are, others by the nearest scope that has them. */
function resolve(type: string, scope: string, known: ReadonlySet<string>): string {
  const map = /^map<([^,]+),(.+)>$/.exec(type);
  if (map) return `map<${resolve(map[1]!, scope, known)},${resolve(map[2]!, scope, known)}>`;
  if (SCALARS.has(type)) return type;
  if (type.startsWith(".")) return type.slice(1);
  let s = scope;
  for (;;) {
    const candidate = s ? `${s}.${type}` : type;
    if (known.has(candidate)) return candidate;
    if (!s) return type;
    s = s.includes(".") ? s.slice(0, s.lastIndexOf(".")) : "";
  }
}

const last = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

/** Whether two resolved types are the same, allowing a name one side could not resolve to match by its last part. */
function sameType(a: string, ak: ReadonlySet<string>, b: string, bk: ReadonlySet<string>): boolean {
  if (a === b) return true;
  const ma = /^map<([^,]+),(.+)>$/.exec(a);
  const mb = /^map<([^,]+),(.+)>$/.exec(b);
  if (ma || mb) return !!(ma && mb && sameType(ma[1]!, ak, mb[1]!, bk) && sameType(ma[2]!, ak, mb[2]!, bk));
  if (SCALARS.has(a) || SCALARS.has(b)) return false;
  return last(a) === last(b) && (!ak.has(a) || !bk.has(b));
}

const reservedHas = (ranges: ReadonlyArray<[number, number]>, n: number): boolean => ranges.some(([lo, hi]) => n >= lo && n <= hi);

const knownOf = (m: PModel): Set<string> => new Set([...m.messages.keys(), ...m.enums.keys()]);

type RefIndex = { places: string[]; byName: Map<string, Set<number>> };

/** Every place that names another type, once, by the name it uses: looking one up doesn't scan them all. */
function referenceIndex(model: PModel): RefIndex {
  const places: string[] = [];
  const byName = new Map<string, Set<number>>();
  const names = (raw: string): string[] => (/^map<([^,]+),(.+)>$/.exec(raw)?.slice(1) ?? [raw]).map((x) => x.replace(/^\./, ""));
  const add = (raw: string, at: number): void => {
    for (const name of names(raw)) {
      const held = byName.get(name);
      if (held) held.add(at);
      else byName.set(name, new Set([at]));
    }
  };
  for (const m of model.messages.values()) {
    for (const f of m.fields.values()) {
      const at = places.length;
      places.push(`${m.full}.${f.name}`);
      add(f.type, at);
    }
  }
  for (const s of model.services.values()) {
    for (const r of s.rpcs.values()) {
      const at = places.length;
      places.push(`${s.full}.${r.name}`);
      add(r.req, at);
      add(r.res, at);
    }
  }
  return { places, byName };
}

/** The places that name a message: field types and rpc types of the new files that end with its name. */
function referencesTo(index: RefIndex, fullName: string): string[] {
  const hits = new Set<number>();
  // A type is named by its full name or by any suffix of it that starts a part: `p.User`, `User`.
  for (let name = fullName; ; ) {
    for (const at of index.byName.get(name) ?? []) hits.add(at);
    const dot = name.indexOf(".");
    if (dot < 0) break;
    name = name.slice(dot + 1);
  }
  return [...hits].sort((a, b) => a - b).map((at) => index.places[at]!);
}

function diffModels(oldSide: Side, newSide: Side, out: Finding[]): void {
  const o = oldSide.model;
  const n = newSide.model;
  let newRefs: RefIndex | null = null;
  const refsOf = (fullName: string): string[] => referencesTo((newRefs ??= referenceIndex(n)), fullName);
  for (const [fullName, was] of o.messages) {
    const now = n.messages.get(fullName);
    if (!now) {
      const refs = refsOf(fullName);
      if (refs.length) {
        const shown = refs.slice(0, 2).join(", ");
        out.push(finding(was.file, "proto-message-removed-used", fullName, { n: refs.length, where: refs.length > 2 ? `${shown}, +${refs.length - 2}` : shown }, { breaking: true, line: was.line, lineIn: "old" }));
      } else out.push(finding(was.file, "proto-message-removed", fullName, {}, { breaking: false, line: was.line, lineIn: "old" }));
      continue;
    }
    const byName = new Map([...now.fields.values()].map((f) => [f.name, f] as const));
    const renumbered = new Set<string>();
    for (const [num, f] of was.fields) {
      const g = now.fields.get(num);
      const where = `${fullName}.${f.name} = ${num}`;
      if (!g) {
        const moved = byName.get(f.name);
        if (moved && !was.fields.has(moved.number)) {
          renumbered.add(f.name);
          out.push(finding(now.file, "proto-field-renumbered", where, { msg: fullName, name: f.name, from: num, to: moved.number }, { breaking: true, line: moved.line }));
        } else if (reservedHas(now.reserved, num)) out.push(finding(was.file, "proto-removed-reserved", where, { n: num }, { breaking: false, line: f.line, lineIn: "old" }));
        else out.push(finding(was.file, "proto-field-removed", where, { n: num }, { breaking: true, line: f.line, lineIn: "old" }));
        continue;
      }
      const from = resolve(f.type, fullName, oldSide.known);
      const to = resolve(g.type, fullName, newSide.known);
      const same = sameType(from, oldSide.known, to, newSide.known);
      const point = `${fullName}.${g.name} = ${num}`;
      if (f.name !== g.name) {
        if (same) out.push(finding(now.file, "proto-field-renamed", point, { msg: fullName, n: num, from: f.name, to: g.name }, { breaking: true, line: g.line }));
        else out.push(finding(now.file, "proto-number-reused", point, { n: num, msg: fullName, from: f.name, to: g.name, fromtype: from, totype: to }, { breaking: true, line: g.line }));
        continue;
      }
      if (!same) out.push(finding(now.file, wireCompatible(from, to) ? "proto-field-retyped-compat" : "proto-field-retyped", point, { from, to }, { breaking: true, line: g.line }));
      else if ((f.label === "repeated") !== (g.label === "repeated")) out.push(finding(now.file, "proto-field-cardinality", point, {}, { breaking: true, line: g.line }));
      if (f.oneof !== g.oneof) out.push(finding(now.file, "proto-field-oneof", point, {}, { breaking: true, line: g.line }));
    }
    for (const [num, g] of now.fields) {
      if (was.fields.has(num) || renumbered.has(g.name)) continue;
      const point = `${fullName}.${g.name} = ${num}`;
      if (g.label === "required") out.push(finding(now.file, "proto-required-added", point, {}, { breaking: true, line: g.line }));
      else out.push(finding(now.file, "proto-added", point, {}, { breaking: false, line: g.line }));
    }
  }
  for (const [fullName, now] of n.messages) if (!o.messages.has(fullName)) out.push(finding(now.file, "proto-added", fullName, {}, { breaking: false, line: now.line }));

  for (const [fullName, was] of o.enums) {
    const now = n.enums.get(fullName);
    if (!now) {
      // An enum that is gone while fields still name it is as bad as a message that is.
      const refs = refsOf(fullName);
      if (refs.length) out.push(finding(was.file, "proto-message-removed-used", fullName, { n: refs.length, where: refs.slice(0, 2).join(", ") + (refs.length > 2 ? `, +${refs.length - 2}` : "") }, { breaking: true, line: was.line, lineIn: "old" }));
      else out.push(finding(was.file, "proto-message-removed", fullName, {}, { breaking: false, line: was.line, lineIn: "old" }));
      continue;
    }
    const taken = new Set<string>();
    // The values a number could have been renamed to, by number: a wide enum is not scanned once
    // per removed value (which is quadratic).
    const spare = new Map<number, PValue[]>();
    for (const x of now.values.values()) {
      if (was.values.has(x.name)) continue;
      const list = spare.get(x.number);
      if (list) list.push(x);
      else spare.set(x.number, [x]);
    }
    for (const [vname, v] of was.values) {
      const w = now.values.get(vname);
      const point = `${fullName}.${vname} = ${v.number}`;
      if (!w) {
        const other = spare.get(v.number)?.[0];
        if (other) {
          taken.add(other.name);
          out.push(finding(now.file, "proto-enum-value-renamed", point, { to: other.name }, { breaking: true, line: other.line }));
        } else if (reservedHas(now.reserved, v.number) || now.reservedNames.has(vname)) out.push(finding(was.file, "proto-removed-reserved", point, { n: v.number }, { breaking: false, line: v.line, lineIn: "old" }));
        else out.push(finding(was.file, "proto-enum-value-removed", point, { n: v.number }, { breaking: true, line: v.line, lineIn: "old" }));
      } else if (w.number !== v.number) out.push(finding(now.file, "proto-enum-number-changed", `${fullName}.${vname} = ${w.number}`, { from: v.number, to: w.number }, { breaking: true, line: w.line }));
    }
    for (const [vname, w] of now.values) if (!was.values.has(vname) && !taken.has(vname)) out.push(finding(now.file, "proto-added", `${fullName}.${vname} = ${w.number}`, {}, { breaking: false, line: w.line }));
  }
  for (const [fullName, now] of n.enums) if (!o.enums.has(fullName)) out.push(finding(now.file, "proto-added", fullName, {}, { breaking: false, line: now.line }));

  for (const [fullName, was] of o.services) {
    const now = n.services.get(fullName);
    for (const [rname, r] of was.rpcs) {
      const point = `${fullName}.${rname}`;
      const q = now?.rpcs.get(rname);
      if (!q) {
        out.push(finding(was.file, "proto-rpc-removed", point, {}, { breaking: true, line: r.line, lineIn: "old" }));
        continue;
      }
      const reqFrom = resolve(r.req, fullName, oldSide.known);
      const reqTo = resolve(q.req, fullName, newSide.known);
      const resFrom = resolve(r.res, fullName, oldSide.known);
      const resTo = resolve(q.res, fullName, newSide.known);
      if (!sameType(reqFrom, oldSide.known, reqTo, newSide.known)) out.push(finding(now!.file, "proto-rpc-request-changed", point, { from: reqFrom, to: reqTo }, { breaking: true, line: q.line }));
      if (!sameType(resFrom, oldSide.known, resTo, newSide.known)) out.push(finding(now!.file, "proto-rpc-response-changed", point, { from: resFrom, to: resTo }, { breaking: true, line: q.line }));
      if (r.reqStream !== q.reqStream) out.push(finding(now!.file, "proto-rpc-stream-request", point, {}, { breaking: true, line: q.line }));
      if (r.resStream !== q.resStream) out.push(finding(now!.file, "proto-rpc-stream-response", point, {}, { breaking: true, line: q.line }));
    }
    if (now) for (const [rname, q] of now.rpcs) if (!was.rpcs.has(rname)) out.push(finding(now.file, "proto-added", `${fullName}.${rname}`, {}, { breaking: false, line: q.line }));
  }
  for (const [fullName, now] of n.services) if (!o.services.has(fullName)) out.push(finding(now.file, "proto-added", fullName, {}, { breaking: false, line: now.line }));
}

const emptyModel = (): PModel => ({ pkg: "", messages: new Map(), enums: new Map(), services: new Map() });

function mergeInto(into: PModel, from: PModel): void {
  for (const [k, v] of from.messages) into.messages.set(k, v);
  for (const [k, v] of from.enums) into.enums.set(k, v);
  for (const [k, v] of from.services) into.services.set(k, v);
}

/**
 * The changed `.proto` files of a branch, before and after, read together. A file whose package changed is compared
 * under its new package (one finding says what the package change does), so its messages aren't all reported removed.
 */
export function compareProto(files: ReadonlyArray<{ path: string; was: string | null; before: string | null; after: string | null }>): FileResult[] {
  const oldModel = emptyModel();
  const newModel = emptyModel();
  const results = new Map<string, FileResult>();
  const out: Finding[] = [];
  let unreadable = 0;
  for (const f of files) {
    const r: FileResult = { path: f.path, was: f.was && f.was !== f.path ? f.was : null, format: "proto", status: f.after === null ? "removed" : f.before === null ? "added" : "compared", why: null, notes: [], findings: [], more: 0 };
    results.set(f.path, r);
    const fail = (kind: "unreadable-old" | "unreadable-new", reason: string) => {
      unreadable++;
      r.status = "unreadable";
      r.why = { kind, d: { file: f.path, reason } };
    };
    let after: PModel | null = null;
    if (f.after !== null) {
      const read = parseProto(f.path, f.after);
      if (!read.ok) {
        fail("unreadable-new", read.reason);
        continue;
      }
      after = read.model;
    }
    if (f.before !== null) {
      // Under the package the file has now, when it has changed.
      const was = protoPackage(f.before);
      const now = after ? after.pkg : null;
      const moved = now !== null && was !== null && was !== now;
      const read = parseProto(f.was ?? f.path, f.before, moved ? now : undefined);
      if (!read.ok) {
        fail("unreadable-old", read.reason);
        continue;
      }
      mergeInto(oldModel, read.model);
      if (moved) out.push(finding(f.path, "proto-package-changed", `package ${now}`, { file: f.path, from: was || "(none)", to: now || "(none)" }, { breaking: true, line: null }));
    }
    if (after) mergeInto(newModel, after);
  }
  diffModels({ model: oldModel, known: knownOf(oldModel) }, { model: newModel, known: knownOf(newModel) }, out);
  const byFile = new Map<string, Finding[]>();
  for (const f of out) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  for (const [file, list] of byFile) {
    const r = [...results.values()].find((x) => x.path === file || x.was === file);
    if (!r || r.status === "unreadable") continue;
    const settled = settle(list);
    r.findings = settled.findings;
    r.more = settled.more;
  }
  if (unreadable) for (const r of results.values()) if (r.status !== "unreadable") r.notes.push({ kind: "bundle-partial", d: { n: unreadable } });
  return [...results.values()];
}

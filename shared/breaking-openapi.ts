/**
 * OpenAPI 3.x and Swagger 2.0, old against new (Faro 1.17 C), with no model and no library. The file is read by
 * `breaking-yaml.ts` (JSON or a YAML subset), local `$ref`s are followed (a cycle ends where it comes back to itself,
 * and a reference to another file is counted, not followed), and every operation is reduced to what a client can
 * depend on: its parameters, its request body, its responses and whether it needs credentials.
 *
 * Breaking: an operation removed; a path parameter renamed; a required parameter or request property added, or an
 * optional one made required; a type changed; an enum value a client may send removed, or one a client may receive
 * added; a response property removed; a success response removed; credentials added where there were none.
 * Not breaking, listed folded: an optional parameter or property added, a new operation, a description change.
 */
import { finding, settle, type Facts, type FileResult, type Finding, type Note } from "./breaking-words";
import { readDoc, type Doc, type Lines } from "./breaking-yaml";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown): string | null => (typeof x === "string" ? x : null);

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

/** Thrown when a spec takes longer than the time it was given: nothing is said about a file that wasn't read to the end. */
class TimedOut extends Error {}

type Ctx = {
  root: Obj;
  lines: Lines;
  external: Set<string>;
  swagger: boolean;
  /** When to stop (milliseconds since the epoch), and a count of the steps taken so the clock is read now and then. */
  deadline: number;
  steps: number;
  /** What each schema flattened to: a schema used by many operations is read once. */
  flat: Map<object, Map<string, Prop> | null>;
};

const tick = (ctx: Ctx): void => {
  if (++ctx.steps % 256 === 0 && Date.now() > ctx.deadline) throw new TimedOut();
};

const lineOf = (ctx: Ctx, where: unknown, key: string): number | null => (where && typeof where === "object" ? (ctx.lines.get(where)?.get(key) ?? null) : null);

// ── References ─────────────────────────────────────────────────────────────────────────────────

function pointer(root: unknown, ref: string): unknown {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      // Left as written.
    }
    seg = seg.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(seg)];
    else if (isObj(cur)) cur = cur[seg];
    else return undefined;
  }
  return cur;
}

/** The object a `$ref` points at (through a chain of them), or the value itself. Null when it points outside the file, nowhere, or in a circle. */
function deref(ctx: Ctx, x: unknown): unknown {
  let cur = x;
  const seen = new Set<unknown>();
  for (let hop = 0; hop < 30; hop++) {
    if (!isObj(cur) || typeof cur.$ref !== "string") return cur;
    if (seen.has(cur)) return null;
    seen.add(cur);
    const ref = cur.$ref;
    if (!ref.startsWith("#")) {
      ctx.external.add(ref.split("#")[0] || ref);
      return null;
    }
    cur = pointer(ctx.root, ref);
    if (cur === undefined) return null;
  }
  return null;
}

// ── Schemas ────────────────────────────────────────────────────────────────────────────────────

type Eff = {
  type: string | null;
  nullable: boolean;
  enumVals: string[] | null;
  props: Map<string, { schema: unknown; line: number | null; optionalOnly: boolean }>;
  required: Set<string>;
  items: unknown;
  addl: unknown;
  description: string | null;
  /** The schema objects this one is made of (itself and its `allOf` parts), to notice a schema that holds itself. */
  parts: Obj[];
};

const enumOf = (s: Obj): string[] | null => (Array.isArray(s.enum) ? s.enum.map((v) => (typeof v === "string" ? v : JSON.stringify(v))) : null);

/** A schema with its `allOf` merged in. `oneOf` and `anyOf` add their properties as optional ones. */
function effective(ctx: Ctx, s: Obj, stack: Set<Obj>): Eff {
  const e: Eff = { type: null, nullable: false, enumVals: null, props: new Map(), required: new Set(), items: undefined, addl: undefined, description: null, parts: [s] };
  if (stack.has(s) || stack.size > 24) return e;
  // A chain of `allOf`s that each name two copies of the next grows exponentially: the clock has
  // to be read inside it, not only between the properties a schema lists.
  tick(ctx);
  stack.add(s);
  try {
    let names: string[] = [];
    if (typeof s.type === "string") names = [s.type];
    else if (Array.isArray(s.type)) names = s.type.filter((x): x is string => typeof x === "string");
    e.nullable = s.nullable === true || s["x-nullable"] === true || names.includes("null");
    names = names.filter((n) => n !== "null");
    e.type = names.length ? [...names].sort().join("|") : null;
    e.enumVals = enumOf(s);
    e.description = str(s.description);
    if (isObj(s.properties)) for (const [k, v] of Object.entries(s.properties)) e.props.set(k, { schema: v, line: lineOf(ctx, s.properties, k), optionalOnly: false });
    if (Array.isArray(s.required)) for (const r of s.required) if (typeof r === "string") e.required.add(r);
    if (s.items !== undefined && !Array.isArray(s.items)) e.items = s.items;
    if (isObj(s.additionalProperties)) e.addl = s.additionalProperties;
    if (Array.isArray(s.allOf)) {
      for (const part of s.allOf) {
        const p = deref(ctx, part);
        if (!isObj(p)) continue;
        const pe = effective(ctx, p, stack);
        e.type ??= pe.type;
        e.nullable ||= pe.nullable;
        e.enumVals ??= pe.enumVals;
        e.description ??= pe.description;
        e.items ??= pe.items;
        e.addl ??= pe.addl;
        for (const [k, v] of pe.props) if (!e.props.has(k)) e.props.set(k, v);
        for (const r of pe.required) e.required.add(r);
        e.parts.push(...pe.parts);
      }
    }
    for (const list of [s.oneOf, s.anyOf]) {
      if (!Array.isArray(list)) continue;
      for (const variant of list) {
        const v = deref(ctx, variant);
        if (!isObj(v)) continue;
        const ve = effective(ctx, v, stack);
        for (const [k, p] of ve.props) if (!e.props.has(k)) e.props.set(k, { ...p, optionalOnly: true });
        e.parts.push(...ve.parts);
      }
    }
    if (!e.type) {
      if (e.props.size || e.addl !== undefined) e.type = "object";
      else if (e.items !== undefined) e.type = "array";
    }
    return e;
  } finally {
    stack.delete(s);
  }
}

type Prop = { type: string | null; nullable: boolean; required: boolean; enumVals: string[] | null; line: number | null; description: string | null };

const MAX_PROPS = 3000;

/**
 * Every place a schema says something: the body itself (`""`), each property (`address.street`), each list's items
 * (`tags[]`), each map's values (`labels.*`). A schema that contains itself is listed once more where it comes back,
 * and not followed further.
 */
function flatten(ctx: Ctx, schema: unknown, rootLine: number | null): Map<string, Prop> | null {
  const top = deref(ctx, schema);
  if (!isObj(top)) return null;
  const kept = ctx.flat.get(top);
  if (kept !== undefined) return kept;
  const out = new Map<string, Prop>();
  let budget = MAX_PROPS;
  const walk = (node: unknown, path: string, required: boolean, line: number | null, stack: Obj[], depth: number): void => {
    const s = deref(ctx, node);
    if (!isObj(s) || budget-- <= 0 || depth > 16) return;
    tick(ctx);
    const e = effective(ctx, s, new Set());
    out.set(path, { type: e.type, nullable: e.nullable, required, enumVals: e.enumVals, line, description: e.description });
    if (e.parts.some((x) => stack.includes(x))) return;
    const here = [...stack, ...e.parts];
    for (const [name, p] of e.props) walk(p.schema, path ? `${path}.${name}` : name, !p.optionalOnly && e.required.has(name), p.line, here, depth + 1);
    if (e.items !== undefined) walk(e.items, `${path}[]`, true, lineOf(ctx, s, "items"), here, depth + 1);
    if (isObj(e.addl)) walk(e.addl, `${path}.*`, false, lineOf(ctx, s, "additionalProperties"), here, depth + 1);
  };
  walk(schema, "", true, rootLine, [], 0);
  ctx.flat.set(top, out);
  return out;
}

// ── Operations ─────────────────────────────────────────────────────────────────────────────────

type Param = { in: string; name: string; required: boolean; type: string | null; enumVals: string[] | null; line: number | null; description: string | null };
type Body = { required: boolean; props: Map<string, Prop> | null; line: number | null };
type Resp = { props: Map<string, Prop> | null; line: number | null };
type Op = {
  key: string;
  method: string;
  path: string;
  shape: string;
  names: string[];
  params: Map<string, Param>;
  body: Body | null;
  responses: Map<string, Resp>;
  secured: boolean;
  ownSecurity: boolean;
  deprecated: boolean;
  summary: string | null;
  description: string | null;
  line: number | null;
};
type Model = { ops: Map<string, Op>; external: Set<string>; rootSecured: boolean; about: string };

const secured = (sec: unknown): boolean => Array.isArray(sec) && sec.length > 0 && !sec.some((r) => isObj(r) && Object.keys(r).length === 0);

/** `/users/{id}` as `/users/{}`: the same URL whatever the parameter is called. */
const shapeOf = (path: string): string => path.replace(/\{[^}]*\}/g, "{}");
const namesOf = (path: string): string[] => [...path.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!);

function readParam(ctx: Ctx, raw: unknown, line: number | null): Param | null {
  const p = deref(ctx, raw);
  if (!isObj(p)) return null;
  const where = str(p.in);
  const name = str(p.name);
  if (!where || !name || where === "body") return null;
  const schema = ctx.swagger ? p : deref(ctx, p.schema);
  let type: string | null = null;
  let enumVals: string[] | null = null;
  if (isObj(schema)) {
    const e = effective(ctx, schema, new Set());
    type = e.type;
    enumVals = e.enumVals;
    if (e.type === "array" && e.items !== undefined) {
      const item = deref(ctx, e.items);
      if (isObj(item)) {
        const ie = effective(ctx, item, new Set());
        if (ie.type) type = `array of ${ie.type}`;
        enumVals ??= ie.enumVals;
      }
    }
  }
  return { in: where, name, required: p.required === true || where === "path", type, enumVals, line, description: str(p.description) };
}

const paramKey = (p: Pick<Param, "in" | "name">): string => `${p.in}:${p.in === "header" ? p.name.toLowerCase() : p.name}`;

/** The JSON media type of a `content` map, or else its first. */
function pickMedia(content: unknown): { media: Obj } | null {
  if (!isObj(content)) return null;
  const keys = Object.keys(content);
  const pick = keys.find((k) => k.toLowerCase() === "application/json") ?? keys.find((k) => /json/i.test(k)) ?? keys[0];
  const media = pick ? content[pick] : null;
  return isObj(media) ? { media } : null;
}

function readBody(ctx: Ctx, op: Obj, lists: unknown[][]): Body | null {
  if (ctx.swagger) {
    // Swagger 2 has the body among the parameters; the operation's own list wins over the path's.
    for (const params of [...lists].reverse()) {
      for (let i = 0; i < params.length; i++) {
        const p = deref(ctx, params[i]);
        if (isObj(p) && p.in === "body") return { required: p.required === true, props: flatten(ctx, p.schema, lineOf(ctx, p, "schema")), line: lineOf(ctx, params, String(i)) };
      }
    }
    return null;
  }
  const rb = deref(ctx, op.requestBody);
  if (!isObj(rb)) return null;
  const m = pickMedia(rb.content);
  return { required: rb.required === true, props: m ? flatten(ctx, m.media.schema, lineOf(ctx, m.media, "schema")) : null, line: lineOf(ctx, op, "requestBody") };
}

function readResponses(ctx: Ctx, op: Obj): Map<string, Resp> {
  const out = new Map<string, Resp>();
  if (!isObj(op.responses)) return out;
  for (const [code, raw] of Object.entries(op.responses)) {
    if (code.startsWith("x-")) continue;
    const r = deref(ctx, raw);
    if (!isObj(r)) {
      out.set(code, { props: null, line: lineOf(ctx, op.responses, code) });
      continue;
    }
    let schema: unknown;
    let at: number | null = null;
    if (ctx.swagger) {
      schema = r.schema;
      at = lineOf(ctx, r, "schema");
    } else {
      const m = pickMedia(r.content);
      schema = m?.media.schema;
      at = m ? lineOf(ctx, m.media, "schema") : null;
    }
    out.set(code, { props: schema === undefined ? null : flatten(ctx, schema, at), line: lineOf(ctx, op.responses, code) });
  }
  return out;
}

/** What `doc` is: a model of its operations, or null when it isn't an OpenAPI or Swagger document. */
function build(doc: Doc, deadline: number): Model | null {
  const root = doc.value;
  if (!isObj(root)) return null;
  const swagger = root.swagger !== undefined && String(root.swagger).startsWith("2");
  if (root.openapi === undefined && !swagger) return null;
  const ctx: Ctx = { root, lines: doc.lines, external: new Set(), swagger, deadline, steps: 0, flat: new Map() };
  const ops = new Map<string, Op>();
  const paths = isObj(root.paths) ? root.paths : {};
  for (const [path, rawItem] of Object.entries(paths)) {
    if (path.startsWith("x-")) continue;
    const item = deref(ctx, rawItem);
    if (!isObj(item)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      tick(ctx);
      const own = Array.isArray(op.parameters) ? op.parameters : [];
      const params = new Map<string, Param>();
      for (const list of [shared, own]) {
        list.forEach((raw, i) => {
          const p = readParam(ctx, raw, lineOf(ctx, list, String(i)));
          if (p) params.set(paramKey(p), p);
        });
      }
      const key = `${method.toUpperCase()} ${path}`;
      const ownSecurity = "security" in op;
      ops.set(key, {
        key,
        method: method.toUpperCase(),
        path,
        shape: `${method} ${shapeOf(path)}`,
        names: namesOf(path),
        params,
        body: readBody(ctx, op, [shared, own]),
        responses: readResponses(ctx, op),
        secured: ownSecurity ? secured(op.security) : secured(root.security),
        ownSecurity,
        deprecated: op.deprecated === true,
        summary: str(op.summary),
        description: str(op.description),
        line: lineOf(ctx, item, method),
      });
    }
  }
  const info = isObj(root.info) ? root.info : {};
  return { ops, external: ctx.external, rootSecured: secured(root.security), about: `${str(info.title) ?? ""}\u0000${str(info.description) ?? ""}` };
}

// ── Comparing ──────────────────────────────────────────────────────────────────────────────────

const whereWord = (where: string): string => (where === "query" ? "query parameter" : where === "path" ? "path parameter" : where === "header" ? "request header" : where === "cookie" ? "cookie parameter" : where === "formData" ? "form field" : `${where} parameter`);

const list = (values: readonly string[]): string => {
  const shown = values.slice(0, 6).join(", ");
  return values.length > 6 ? `${shown}, +${values.length - 6}` : shown;
};

/** Values a client may have to deal with: what an enum lost and what it gained. */
const enumDelta = (before: string[] | null, after: string[] | null): { removed: string[]; added: string[] } => {
  if (!before || !after) return { removed: [], added: [] };
  const was = new Set(before);
  const now = new Set(after);
  return { removed: before.filter((v) => !now.has(v)), added: after.filter((v) => !was.has(v)) };
};

const parentOf = (path: string): string | null => {
  if (!path) return null;
  if (path.endsWith("[]")) return path.slice(0, -2);
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(0, dot);
};

/** The path and the parents of it, nearest first, that a schema listed. */
function ancestors(path: string): string[] {
  const out: string[] = [];
  for (let p = parentOf(path); p !== null; p = parentOf(p)) out.push(p);
  return out;
}

/** Whether a new property is asked of every client: it and everything it sits in is required. */
const askedOfAll = (path: string, props: Map<string, Prop>): boolean => props.get(path)?.required === true && ancestors(path).every((a) => props.get(a)?.required !== false);

const propName = (path: string): string => path || "the body";

type Out = { push(f: Finding): void };

function diffProps(file: string, op: Op, side: "request" | "response", code: string | null, before: Map<string, Prop> | null, after: Map<string, Prop> | null, out: Out): void {
  if (!before || !after) return;
  // The words name where in a phrase of their own, so a screen can say it in its language: "the {code} response".
  const where = side === "request" ? "request body" : "{code} response";
  const at: Facts = code ? { code } : {};
  const base = side === "request" ? `${op.key} (body)` : `${op.key} (${code})`;
  const point = (path: string) => (path ? `${base} ${path}` : base);
  const added: string[] = [];
  for (const [path, now] of after) {
    const was = before.get(path);
    if (!was) {
      added.push(path);
      continue;
    }
    const prop = propName(path);
    const typeChanged = !!(was.type && now.type && was.type !== now.type);
    if (typeChanged) out.push(finding(file, "prop-type-changed", point(path), { prop, where, ...at, op: op.key, from: was.type!, to: now.type! }, { breaking: true, line: now.line }));
    else if (side === "request" && was.nullable && !now.nullable) out.push(finding(file, "prop-null-rejected", point(path), { prop, op: op.key }, { breaking: true, line: now.line }));
    else if (side === "response" && !was.nullable && now.nullable) out.push(finding(file, "prop-null-returned", point(path), { prop, where, ...at, op: op.key }, { breaking: true, line: now.line }));
    if (side === "request" && path && !was.required && now.required && askedOfAll(path, after)) out.push(finding(file, "prop-now-required", point(path), { prop, op: op.key }, { breaking: true, line: now.line }));
    const { removed: lost, added: gained } = enumDelta(was.enumVals, now.enumVals);
    if (side === "request") {
      if (lost.length) out.push(finding(file, "prop-enum-removed", point(path), { prop, op: op.key, values: list(lost) }, { breaking: true, line: now.line }));
      if (gained.length) out.push(finding(file, "prop-enum-added-request", point(path), { prop, op: op.key, values: list(gained) }, { breaking: false, line: now.line }));
    } else {
      if (gained.length) out.push(finding(file, "prop-enum-added-response", point(path), { prop, where, ...at, op: op.key, values: list(gained) }, { breaking: true, line: now.line }));
      if (lost.length) out.push(finding(file, "prop-enum-removed-response", point(path), { prop, where, ...at, op: op.key, values: list(lost) }, { breaking: false, line: now.line }));
    }
    if (was.description !== null && now.description !== null && was.description.trim() !== now.description.trim() && path) out.push(finding(file, "description-changed", point(path), {}, { breaking: false, line: now.line }));
  }
  // A property that went away with its parent is said once, at the parent.
  const removed = [...before.keys()].filter((p) => !after.has(p));
  const gone = new Set(removed);
  for (const path of removed) {
    if (!path || ancestors(path).some((a) => gone.has(a))) continue;
    const was = before.get(path)!;
    if (side === "response") out.push(finding(file, "response-prop-removed", point(path), { prop: path, where, ...at, op: op.key }, { breaking: true, line: was.line, lineIn: "old" }));
    else out.push(finding(file, "request-prop-removed", point(path), { prop: path, op: op.key }, { breaking: false, line: was.line, lineIn: "old" }));
  }
  const came = new Set(added);
  for (const path of added) {
    if (!path || ancestors(path).some((a) => came.has(a))) continue;
    const now = after.get(path)!;
    if (side === "request") {
      if (askedOfAll(path, after)) out.push(finding(file, "prop-required-added", point(path), { prop: path, op: op.key }, { breaking: true, line: now.line }));
      else out.push(finding(file, "prop-optional-added", point(path), { prop: path, op: op.key }, { breaking: false, line: now.line }));
    } else out.push(finding(file, "prop-added-response", point(path), { prop: path, where, ...at, op: op.key }, { breaking: false, line: now.line }));
  }
}

function diffOp(file: string, before: Op, after: Op, renamed: ReadonlyMap<string, string>, out: Out): void {
  const op = after.key;
  // Path parameters are matched by what they are called now: a renamed one is the same parameter.
  const was = new Map<string, Param>();
  for (const [k, p] of before.params) {
    const to = p.in === "path" ? renamed.get(p.name) : undefined;
    was.set(to ? `path:${to}` : k, to ? { ...p, name: to } : p);
  }
  for (const [k, now] of after.params) {
    const old = was.get(k);
    const word = whereWord(now.in);
    const point = `${op} (${now.in} ${now.name})`;
    if (!old) {
      if (now.required) out.push(finding(file, "param-required-added", point, { where: word, name: now.name, op }, { breaking: true, line: now.line }));
      else out.push(finding(file, "param-optional-added", point, { where: word, name: now.name, op }, { breaking: false, line: now.line }));
      continue;
    }
    if (!old.required && now.required) out.push(finding(file, "param-now-required", point, { where: word, name: now.name, op }, { breaking: true, line: now.line }));
    else if (old.required && !now.required && now.in !== "path") out.push(finding(file, "param-relaxed", point, { where: word, name: now.name, op }, { breaking: false, line: now.line }));
    if (old.type && now.type && old.type !== now.type) out.push(finding(file, "param-type-changed", point, { where: word, name: now.name, op, from: old.type, to: now.type }, { breaking: true, line: now.line }));
    const { removed, added } = enumDelta(old.enumVals, now.enumVals);
    if (removed.length) out.push(finding(file, "param-enum-removed", point, { where: word, name: now.name, op, values: list(removed) }, { breaking: true, line: now.line }));
    if (added.length) out.push(finding(file, "param-enum-added", point, { where: word, name: now.name, op, values: list(added) }, { breaking: false, line: now.line }));
    if (old.description !== null && now.description !== null && old.description.trim() !== now.description.trim()) out.push(finding(file, "description-changed", point, {}, { breaking: false, line: now.line }));
  }
  for (const [k, old] of was) {
    if (after.params.has(k) || old.in === "path") continue;
    out.push(finding(file, "param-removed", `${op} (${old.in} ${old.name})`, { where: whereWord(old.in), name: old.name, op }, { breaking: false, line: old.line, lineIn: "old" }));
  }

  if (after.body?.required && !before.body?.required) {
    out.push(finding(file, before.body ? "body-now-required" : "body-required-added", `${op} (body)`, { op }, { breaking: true, line: after.body.line }));
  }
  if (before.body && after.body) diffProps(file, after, "request", null, before.body.props, after.body.props, out);

  for (const [code, old] of before.responses) {
    const now = after.responses.get(code);
    if (!now) {
      if (/^2/.test(code)) out.push(finding(file, "response-removed", `${op} (${code})`, { code, op }, { breaking: true, line: old.line, lineIn: "old" }));
      continue;
    }
    if (old.props && !now.props) out.push(finding(file, "response-body-removed", `${op} (${code})`, { where: "{code} response", code, op }, { breaking: true, line: now.line }));
    else diffProps(file, after, "response", code, old.props, now.props, out);
  }

  if ((before.summary ?? "") !== (after.summary ?? "") || (before.description ?? "").trim() !== (after.description ?? "").trim()) out.push(finding(file, "description-changed", op, {}, { breaking: false, line: after.line }));
  if (!before.deprecated && after.deprecated) out.push(finding(file, "op-deprecated", op, {}, { breaking: false, line: after.line }));
}

/** How a spec file's operations changed; `before` and `after` are the file's text, or null when it didn't exist. */
export function compareOpenApi(path: string, was: string | null, before: string | null, after: string | null, deadline = Infinity): FileResult {
  try {
    return compareSpecs(path, was, before, after, deadline);
  } catch (error) {
    // A spec that takes too long is left unsaid, not half said.
    if (error instanceof TimedOut) return { path, was: was && was !== path ? was : null, format: "openapi", status: "skipped", why: { kind: "skipped-time", d: { file: path } }, notes: [], findings: [], more: 0 };
    throw error;
  }
}

function compareSpecs(path: string, was: string | null, before: string | null, after: string | null, deadline: number): FileResult {
  const result: FileResult = { path, was: was && was !== path ? was : null, format: "openapi", status: "compared", why: null, notes: [], findings: [], more: 0 };
  if (after === null) return { ...result, status: "removed", why: { kind: "status-removed", d: {} } };
  if (before === null) return { ...result, status: "added", why: { kind: "status-added", d: {} } };

  const o = readDoc(was ?? path, before);
  const n = readDoc(path, after);
  if (!n.ok) return { ...result, status: "unreadable", why: { kind: "unreadable-new", d: { file: path, reason: n.reason } } };
  if (!o.ok) return { ...result, status: "unreadable", why: { kind: "unreadable-old", d: { file: path, reason: o.reason } } };
  const now = build(n.doc, deadline);
  if (!now) return { ...result, status: "skipped", why: { kind: "status-not-spec", d: { file: path } } };
  const old = build(o.doc, deadline);
  if (!old) return { ...result, status: "added", why: { kind: "status-added", d: {} } };

  const found: Finding[] = [];
  const out: Out = { push: (f) => void found.push(f) };

  // Operations that have the same method and the same URL shape but another parameter name are one operation, renamed.
  const gone = [...old.ops.values()].filter((op) => !now.ops.has(op.key));
  const came = [...now.ops.values()].filter((op) => !old.ops.has(op.key));
  const pairs: Array<{ before: Op; after: Op; renamed: Map<string, string> }> = [];
  for (const op of old.ops.values()) {
    const same = now.ops.get(op.key);
    if (same) pairs.push({ before: op, after: same, renamed: new Map() });
  }
  const takenOld = new Set<Op>();
  const takenNew = new Set<Op>();
  // A rename needs exactly one operation gone and one come for that URL shape. Counting each shape
  // once, instead of scanning every other operation for each one, keeps a huge spec linear.
  const cameByShape = new Map<string, Op[]>();
  for (const b of came) {
    const list = cameByShape.get(b.shape);
    if (list) list.push(b);
    else cameByShape.set(b.shape, [b]);
  }
  const goneByShape = new Map<string, number>();
  for (const a of gone) goneByShape.set(a.shape, (goneByShape.get(a.shape) ?? 0) + 1);
  for (const a of gone) {
    if (goneByShape.get(a.shape) !== 1) continue;
    const mates = cameByShape.get(a.shape);
    if (mates?.length !== 1) continue;
    const b = mates[0]!;
    takenOld.add(a);
    takenNew.add(b);
    const renamed = new Map<string, string>();
    a.names.forEach((from, i) => {
      const to = b.names[i];
      if (to && to !== from) {
        renamed.set(from, to);
        found.push(finding(path, "path-param-renamed", a.key, { from, to, path: a.path }, { breaking: true, line: b.line }));
      }
    });
    pairs.push({ before: a, after: b, renamed });
  }
  for (const a of gone) if (!takenOld.has(a)) found.push(finding(path, "op-removed", a.key, {}, { breaking: true, line: a.line, lineIn: "old", deprecated: a.deprecated }));
  for (const b of came) if (!takenNew.has(b)) found.push(finding(path, "op-added", b.key, {}, { breaking: false, line: b.line }));
  for (const pair of pairs) diffOp(path, pair.before, pair.after, pair.renamed, out);

  // Credentials where there were none: said once when the whole API now asks for them.
  const locked = pairs.filter((p) => !p.before.secured && p.after.secured);
  const byDefault = !old.rootSecured && now.rootSecured ? locked.filter((p) => !p.after.ownSecurity) : [];
  if (byDefault.length > 1) found.push(finding(path, "security-added-all", "security", { n: byDefault.length }, { breaking: true, line: null }));
  for (const p of locked) {
    if (byDefault.length > 1 && byDefault.includes(p)) continue;
    found.push(finding(path, "security-added", p.after.key, { op: p.after.key }, { breaking: true, line: p.after.line }));
  }
  if (old.about !== now.about) found.push(finding(path, "description-changed-api", "info", {}, { breaking: false, line: null }));

  const outside = new Set([...old.external, ...now.external]);
  const settled = settle(found);
  return { ...result, notes: outside.size ? [{ kind: "external-refs", d: { n: outside.size } } satisfies Note] : [], findings: settled.findings, more: settled.more };
}

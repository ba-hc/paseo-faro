/**
 * Reading an API spec file without a library (Faro 1.17 C): JSON, and a careful subset of YAML that is enough for
 * real OpenAPI files. Nothing here guesses. What the subset reads: block mappings and sequences by indentation,
 * plain, single- and double-quoted scalars (also over several lines), `|` and `>` block scalars (kept as strings),
 * flow `[a, b]` and `{a: b}`, comments and `---`. What it refuses, and says so: anchors, aliases, tags, merge keys
 * and complex keys (`unreadable`), and anything that isn't well formed (`invalid`). A file that can't be read is
 * never compared as if it were empty.
 *
 * The result keeps where each key and each list item was written (`lines`), so a finding can name a line.
 */

/** Where the keys of an object (or the items of a list, by index) were written, 1-based. */
export type Lines = WeakMap<object, Map<string, number>>;

export type Doc = { value: unknown; lines: Lines };

export type ReadResult =
  | { ok: true; doc: Doc; extra: boolean }
  | {
      ok: false;
      /** `unreadable`: a YAML feature Faro doesn't read. `invalid`: not well formed (or too deep). */
      why: "unreadable" | "invalid";
      reason: string;
      line: number | null;
    };

class Refused extends Error {
  why: "unreadable" | "invalid";
  line: number | null;
  constructor(why: "unreadable" | "invalid", message: string, line: number | null) {
    super(message);
    this.why = why;
    this.line = line;
  }
}
const unreadable = (what: string, line: number | null) => new Refused("unreadable", `uses ${what}${line ? ` (line ${line})` : ""}, which Faro doesn't read`, line);
const invalid = (what: string, line: number | null) => new Refused("invalid", `isn't well formed: ${what}${line ? ` (line ${line})` : ""}`, line);

const MAX_DEPTH = 100;

/** An object that has no prototype: a spec's `__proto__` key is only a key. */
const blank = (): Record<string, unknown> => Object.create(null) as Record<string, unknown>;

const isSpace = (ch: string | undefined): boolean => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

// ── Scalars ────────────────────────────────────────────────────────────────────────────────────

/** A plain scalar's value: null, a boolean, a number, or the text itself. */
export function plainScalar(text: string): unknown {
  switch (text) {
    case "":
    case "~":
    case "null":
    case "Null":
    case "NULL":
      return null;
    case "true":
    case "True":
    case "TRUE":
      return true;
    case "false":
    case "False":
    case "FALSE":
      return false;
    default:
  }
  if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) return Number(text);
  if (/^0x[0-9a-fA-F]+$/.test(text)) return parseInt(text.slice(2), 16);
  if (/^0o[0-7]+$/.test(text)) return parseInt(text.slice(2), 8);
  return text;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", a: "\u0007", e: "\u001b", "0": "\u0000", " ": " ", "/": "/", '"': '"', "\\": "\\", N: "\u0085", _: " ", L: " ", P: " " };

/**
 * Reads a quoted scalar that starts at `text[0]`. `more` gives the next line when the string runs on (or null at the
 * end of the file). Returns the value, what follows the closing quote, and how many extra lines were used.
 */
function readQuoted(text: string, more: () => string | null, line: number | null): { value: string; tail: string; used: number } {
  const q = text[0]!;
  let buf = text.slice(1);
  let out = "";
  let used = 0;
  for (;;) {
    let p = 0;
    while (p < buf.length) {
      const ch = buf[p]!;
      if (q === "'") {
        if (ch === "'") {
          if (buf[p + 1] === "'") {
            out += "'";
            p += 2;
            continue;
          }
          return { value: out, tail: buf.slice(p + 1), used };
        }
        out += ch;
        p++;
        continue;
      }
      if (ch === '"') return { value: out, tail: buf.slice(p + 1), used };
      if (ch === "\\") {
        const next = buf[p + 1];
        if (next === undefined) {
          // A backslash at the end of the line joins it to the next without a space.
          const following = more();
          if (following === null) throw invalid("a quoted string is never closed", line);
          used++;
          buf = following.trimStart();
          p = 0;
          continue;
        }
        if (next === "x" || next === "u" || next === "U") {
          const n = next === "x" ? 2 : next === "u" ? 4 : 8;
          const hex = buf.slice(p + 2, p + 2 + n);
          if (hex.length === n && /^[0-9a-fA-F]+$/.test(hex)) {
            const code = parseInt(hex, 16);
            out += code <= 0x10ffff ? String.fromCodePoint(code) : "";
            p += 2 + n;
            continue;
          }
        }
        out += ESCAPES[next] ?? next;
        p += 2;
        continue;
      }
      out += ch;
      p++;
    }
    // Not closed on this line: the string goes on, the line break folding to a space.
    const following = more();
    if (following === null) throw invalid("a quoted string is never closed", line);
    used++;
    out = `${out.replace(/[ \t]+$/, "")} `;
    buf = following.trim();
  }
}

// ── Flow collections ───────────────────────────────────────────────────────────────────────────

/**
 * A quoted scalar inside a flow collection, which never runs over a line there: read from `start`
 * in the same text, so a line of ten thousand quoted values isn't sliced once per value.
 */
function readQuotedAt(text: string, start: number, line: number | null): { value: string; end: number } {
  const q = text[start]!;
  let out = "";
  let p = start + 1;
  for (;;) {
    const ch = text[p];
    if (ch === undefined) throw invalid("a quoted string is never closed", line);
    if (q === "'") {
      if (ch === "'") {
        if (text[p + 1] === "'") {
          out += "'";
          p += 2;
          continue;
        }
        return { value: out, end: p + 1 };
      }
      out += ch;
      p++;
      continue;
    }
    if (ch === '"') return { value: out, end: p + 1 };
    if (ch === "\\") {
      const next = text[p + 1];
      if (next === undefined) throw invalid("a quoted string is never closed", line);
      if (next === "x" || next === "u" || next === "U") {
        const n = next === "x" ? 2 : next === "u" ? 4 : 8;
        const hex = text.slice(p + 2, p + 2 + n);
        if (hex.length === n && /^[0-9a-fA-F]+$/.test(hex)) {
          const code = parseInt(hex, 16);
          out += code <= 0x10ffff ? String.fromCodePoint(code) : "";
          p += 2 + n;
          continue;
        }
      }
      out += ESCAPES[next] ?? next;
      p += 2;
      continue;
    }
    out += ch;
    p++;
  }
}

/** `[a, b]`, `{a: b}` and their nests, of the text that holds exactly one. Comments are already gone. */
function parseFlow(text: string, lines: Lines, line: number | null, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw invalid("nested too deep", line);
  let p = 0;
  const ws = () => {
    while (p < text.length && isSpace(text[p])) p++;
  };
  const ends = (ch: string | undefined) => ch === undefined || ch === "," || ch === "]" || ch === "}";
  const scalarIn = (inMap: boolean): string => {
    const start = p;
    while (p < text.length) {
      const ch = text[p]!;
      if (ch === "," || ch === "]" || ch === "}" || ch === "[" || ch === "{") break;
      if (ch === ":" && (isSpace(text[p + 1]) || p + 1 >= text.length || (inMap && ends(text[p + 1])))) break;
      p++;
    }
    return text.slice(start, p).trim();
  };
  const refuse = (ch: string | undefined) => {
    if (ch === "&" || ch === "!") throw unreadable("anchors or tags", line);
    if (ch === "*") throw unreadable("aliases", line);
  };
  let level = 0;
  const one = (inMap: boolean): unknown => {
    if (++level > MAX_DEPTH) throw invalid("nested too deep", line);
    try {
      return element(inMap);
    } finally {
      level--;
    }
  };
  const element = (inMap: boolean): unknown => {
    ws();
    const ch = text[p];
    if (ch === "[") {
      p++;
      const items: unknown[] = [];
      const at = new Map<string, number>();
      lines.set(items, at);
      for (;;) {
        ws();
        if (text[p] === "]") {
          p++;
          return items;
        }
        if (p >= text.length) throw invalid("a flow list is never closed", line);
        if (line) at.set(String(items.length), line);
        let item = one(false);
        ws();
        if (text[p] === ":" && (isSpace(text[p + 1]) || p + 1 >= text.length)) {
          // `[a, b: c]`: a pair on its own is a one-entry mapping.
          p++;
          ws();
          const pair = blank();
          pair[String(item)] = ends(text[p]) ? null : one(true);
          item = pair;
          ws();
        }
        items.push(item);
        if (text[p] === ",") {
          p++;
          continue;
        }
        if (text[p] === "]") {
          p++;
          return items;
        }
        throw invalid("a flow list isn't well formed", line);
      }
    }
    if (ch === "{") {
      p++;
      const obj = blank();
      const at = new Map<string, number>();
      lines.set(obj, at);
      for (;;) {
        ws();
        if (text[p] === "}") {
          p++;
          return obj;
        }
        if (p >= text.length) throw invalid("a flow mapping is never closed", line);
        ws();
        refuse(text[p]);
        let key: string;
        if (text[p] === '"' || text[p] === "'") {
          const q = readQuotedAt(text, p, line);
          key = q.value;
          p = q.end;
        } else key = scalarIn(true);
        ws();
        let value: unknown = null;
        if (text[p] === ":") {
          p++;
          ws();
          value = ends(text[p]) ? null : one(true);
        }
        if (line) at.set(key, line);
        obj[key] = value;
        ws();
        if (text[p] === ",") {
          p++;
          continue;
        }
        if (text[p] === "}") {
          p++;
          return obj;
        }
        throw invalid("a flow mapping isn't well formed", line);
      }
    }
    refuse(ch);
    if (ch === '"' || ch === "'") {
      const q = readQuotedAt(text, p, line);
      p = q.end;
      return q.value;
    }
    return plainScalar(scalarIn(inMap));
  };
  const value = one(false);
  ws();
  if (p < text.length) throw invalid("unexpected text after a flow collection", line);
  return value;
}

// ── Lines ──────────────────────────────────────────────────────────────────────────────────────

type Line = { no: number; raw: string; indent: number; tab: boolean; blank: boolean; text: string };

const isSeqItem = (text: string): boolean => text === "-" || text.startsWith("- ") || text.startsWith("-\t");

/** A plain scalar's text without the comment after it. */
const noComment = (text: string): string => {
  const m = /(^|[ \t])#/.exec(text);
  return (m ? text.slice(0, m.index) : text).trimEnd();
};

const BLOCK_HEADER = /^[|>](?:[+-]?\d?|\d[+-])\s*(?:#.*)?$/;

/** Reads YAML. See the file's header for what it reads and what it refuses. */
export function parseYaml(source: string): ReadResult {
  const lines: Lines = new WeakMap();
  try {
    return { ok: true, ...readYaml(source, lines) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.why, reason: error.message, line: error.line };
    throw error;
  }
}

function readYaml(source: string, whereLines: Lines): { doc: Doc; extra: boolean } {
  const all: Line[] = source
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((raw, i) => {
      let indent = 0;
      while (raw[indent] === " ") indent++;
      const text = raw.slice(indent);
      return { no: i + 1, raw, indent, tab: text[0] === "\t", blank: text.trim() === "" || text[0] === "#", text: text.trimEnd() };
    });

  // Directives and the start of the document; a second document is not read.
  let start = 0;
  while (start < all.length && (all[start]!.blank || all[start]!.raw.startsWith("%"))) start++;
  const lines: Line[] = all.slice();
  if (start < lines.length && lines[start]!.indent === 0 && /^---(\s|$)/.test(lines[start]!.text)) {
    // `--- value` keeps the value as the first line of the document.
    const rest = lines[start]!.text.slice(3).trim();
    const none = rest === "" || rest.startsWith("#");
    lines[start] = { ...lines[start]!, text: none ? "" : rest, blank: none, tab: false };
  }
  let extra = false;
  let end = lines.length;
  for (let k = start + 1; k < lines.length; k++) {
    const l = lines[k]!;
    if (l.indent === 0 && (/^---(\s|$)/.test(l.text) || /^\.\.\.(\s|$)/.test(l.text))) {
      extra = l.text.startsWith("---");
      end = k;
      break;
    }
  }
  const doc = lines.slice(start, end);
  const n = doc.length;
  let i = 0;
  let depth = 0;

  const skipBlank = () => {
    while (i < n && doc[i]!.blank) i++;
  };

  /** What follows a quoted scalar or a flow collection on its line may only be a comment. */
  const onlyComment = (tail: string, line: number) => {
    const t = tail.trim();
    if (t !== "" && t[0] !== "#") throw invalid("unexpected text after a value", line);
  };

  /** The key of a `key: value` line and what follows its colon, or null when the text isn't one. */
  const splitKey = (text: string): { key: string; rest: string } | null => {
    const c = text[0];
    if (c === undefined) return null;
    if (c === "?" && (text.length === 1 || isSpace(text[1]))) throw unreadable("complex keys", doc[i]?.no ?? null);
    if (c === "[" || c === "{") return null;
    if (c === '"' || c === "'") {
      let q: { value: string; tail: string; used: number };
      try {
        q = readQuoted(text, () => null, null);
      } catch {
        return null;
      }
      const tail = q.tail.trimStart();
      if (tail[0] !== ":" || (tail.length > 1 && !isSpace(tail[1]))) return null;
      return { key: q.value, rest: tail.slice(1).trimStart() };
    }
    for (let j = 0; j < text.length; j++) {
      const ch = text[j]!;
      if (ch === ":" && (j + 1 === text.length || isSpace(text[j + 1]))) {
        const key = text.slice(0, j).trimEnd();
        if (key === "") return null;
        if (key[0] === "&" || key[0] === "!" || key[0] === "*") throw unreadable(key[0] === "*" ? "aliases" : "anchors or tags", doc[i]?.no ?? null);
        if (key === "<<") throw unreadable("merge keys", doc[i]?.no ?? null);
        return { key, rest: text.slice(j + 1).trimStart() };
      }
      if (ch === "#" && j > 0 && isSpace(text[j - 1])) return null;
    }
    return null;
  };

  /** A `|` or `>` scalar: the lines under the header, more indented than the key. */
  const blockScalar = (header: string, parentIndent: number): string => {
    i++;
    const out: string[] = [];
    let at = -1;
    while (i < n) {
      const raw = doc[i]!.raw;
      if (raw.trim() === "") {
        out.push("");
        i++;
        continue;
      }
      let ind = 0;
      while (raw[ind] === " ") ind++;
      if (at < 0) {
        if (ind <= parentIndent) break;
        at = ind;
      } else if (ind < at) break;
      out.push(raw.slice(at));
      i++;
    }
    while (out.length && out[out.length - 1] === "") out.pop();
    return header[0] === "|" ? out.join("\n") : out.join(" ").replace(/ {2,}/g, " ");
  };

  /** The text of a flow collection that starts at `rest`, over as many lines as it takes, without comments. */
  const flowText = (rest: string): string => {
    let acc = "";
    let depthHere = 0;
    let q = "";
    // The last character `acc.trimEnd()` would end with, kept by hand: reading the whole text so
    // far once per character makes a long flow collection quadratic.
    let last = "";
    let cur = i;
    let text = rest;
    for (;;) {
      for (let p = 0; p < text.length; p++) {
        const ch = text[p]!;
        if (q) {
          acc += ch;
          if (q === '"' && ch === "\\") acc += text[++p] ?? "";
          else if (ch === q) {
            if (q === "'" && text[p + 1] === "'") {
              acc += "'";
              p++;
            } else {
              q = "";
              last = ch;
            }
          }
          continue;
        }
        const prev = last;
        if ((ch === '"' || ch === "'") && (prev === "" || "[{,:".includes(prev))) {
          q = ch;
          acc += ch;
          last = ch;
          continue;
        }
        if (ch === "#" && (p === 0 || isSpace(text[p - 1]))) break;
        if (ch === "[" || ch === "{") depthHere++;
        acc += ch;
        if (!isSpace(ch)) last = ch;
        if (ch === "]" || ch === "}") {
          depthHere--;
          if (depthHere === 0) {
            onlyComment(text.slice(p + 1), doc[cur]!.no);
            i = cur + 1;
            return acc;
          }
        }
      }
      cur++;
      if (cur >= n) throw invalid("a flow collection is never closed", doc[i]?.no ?? null);
      text = doc[cur]!.raw.trim();
      acc += " ";
    }
  };

  /**
   * The value that follows a key's colon or a list item's dash, on the line `doc[i]` (already trimmed on the left),
   * and past it. `parentIndent` is the indent of the key or dash: what is nested under it is indented more.
   */
  const valueAfter = (rest: string, parentIndent: number, inMap: boolean): unknown => {
    const here = doc[i]!;
    if (rest === "" || rest[0] === "#") {
      i++;
      skipBlank();
      if (i >= n) return null;
      const next = doc[i]!;
      if (next.tab) throw invalid("a tab is used for indentation", next.no);
      if (next.indent > parentIndent) return parseNode(parentIndent + 1);
      if (inMap && next.indent === parentIndent && isSeqItem(next.text)) return parseSeq(parentIndent);
      return null;
    }
    const c = rest[0]!;
    if (c === "&" || c === "!") throw unreadable("anchors or tags", here.no);
    if (c === "*") throw unreadable("aliases", here.no);
    if (c === "|" || c === ">") {
      if (BLOCK_HEADER.test(rest)) return blockScalar(rest, parentIndent);
      return plainFrom(rest, parentIndent);
    }
    if (c === "[" || c === "{") return parseFlow(flowText(rest), whereLines, here.no);
    if (c === '"' || c === "'") {
      let cur = i;
      const q = readQuoted(rest, () => (cur + 1 < n ? doc[++cur]!.raw.trim() : null), here.no);
      i = cur + 1;
      onlyComment(q.tail, doc[cur]!.no);
      return q.value;
    }
    return plainFrom(rest, parentIndent);
  };

  /** A plain scalar: its line, and the lines after it that are indented more than its key. */
  const plainFrom = (rest: string, parentIndent: number): unknown => {
    let text = noComment(rest);
    i++;
    for (;;) {
      let k = i;
      while (k < n && doc[k]!.raw.trim() === "") k++;
      if (k >= n) break;
      const next = doc[k]!;
      if (next.blank || next.indent <= parentIndent || next.tab) break;
      text += `${k > i ? "\n" : " "}${noComment(next.text)}`;
      i = k + 1;
    }
    return plainScalar(text.trim());
  };

  const parseMap = (indent: number): Record<string, unknown> => {
    const obj = blank();
    const at = new Map<string, number>();
    whereLines.set(obj, at);
    for (;;) {
      skipBlank();
      if (i >= n) break;
      const l = doc[i]!;
      if (l.tab) throw invalid("a tab is used for indentation", l.no);
      if (l.indent < indent) break;
      if (l.indent > indent) throw invalid("the indentation doesn't line up", l.no);
      const kv = splitKey(l.text);
      if (!kv) {
        if (isSeqItem(l.text)) break;
        throw invalid("expected a key", l.no);
      }
      at.set(kv.key, l.no);
      obj[kv.key] = valueAfter(kv.rest, indent, true);
    }
    return obj;
  };

  const parseSeq = (indent: number): unknown[] => {
    const arr: unknown[] = [];
    const at = new Map<string, number>();
    whereLines.set(arr, at);
    for (;;) {
      skipBlank();
      if (i >= n) break;
      const l = doc[i]!;
      if (l.tab) throw invalid("a tab is used for indentation", l.no);
      if (l.indent !== indent || !isSeqItem(l.text)) break;
      at.set(String(arr.length), l.no);
      const after = l.text.slice(1);
      const spaces = after.length - after.trimStart().length;
      const rest = after.trimStart();
      if (rest === "" || rest[0] === "#") {
        arr.push(valueAfter("", indent, false));
        continue;
      }
      if (isSeqItem(rest) || splitKey(rest) || (rest[0] === "?" && (rest.length === 1 || isSpace(rest[1])))) {
        // `- key: value` or `- - item`: the rest of the line is a line of its own, indented to where it starts.
        doc[i] = { ...l, indent: indent + 1 + spaces, text: rest };
        arr.push(parseNode(indent + 1 + spaces));
      } else arr.push(valueAfter(rest, indent, false));
    }
    return arr;
  };

  const parseNode = (minIndent: number): unknown => {
    if (++depth > MAX_DEPTH) throw invalid("nested too deep", doc[i]?.no ?? null);
    try {
      skipBlank();
      if (i >= n) return null;
      const l = doc[i]!;
      if (l.tab) throw invalid("a tab is used for indentation", l.no);
      if (l.indent < minIndent) return null;
      if (isSeqItem(l.text)) return parseSeq(l.indent);
      if (splitKey(l.text)) return parseMap(l.indent);
      return valueAfter(l.text, l.indent - 1, false);
    } finally {
      depth--;
    }
  };

  const value = parseNode(0);
  skipBlank();
  if (i < n) throw invalid("unexpected content", doc[i]!.no);
  return { doc: { value, lines: whereLines }, extra };
}

// ── JSON, with lines ───────────────────────────────────────────────────────────────────────────

/** Strict JSON that also keeps where each key and list item was written. */
export function parseJson(source: string): ReadResult {
  const text = source.replace(/^\uFEFF/, "");
  const lines: Lines = new WeakMap();
  let p = 0;
  let line = 1;
  const fail = (what: string): never => {
    throw invalid(what, line);
  };
  const ws = () => {
    while (p < text.length) {
      const ch = text[p]!;
      if (ch === "\n") line++;
      else if (ch !== " " && ch !== "\t" && ch !== "\r") break;
      p++;
    }
  };
  const string = (): string => {
    p++;
    let out = "";
    for (;;) {
      const ch = text[p++];
      if (ch === undefined) return fail("a string is never closed");
      if (ch === '"') return out;
      if (ch === "\n") return fail("a string has a line break in it");
      if (ch !== "\\") {
        out += ch;
        continue;
      }
      const e = text[p++];
      if (e === "u") {
        const hex = text.slice(p, p + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return fail("a bad \\u escape");
        out += String.fromCharCode(parseInt(hex, 16));
        p += 4;
      } else if (e !== undefined && e in { '"': 1, "\\": 1, "/": 1, b: 1, f: 1, n: 1, r: 1, t: 1 }) out += e === "b" ? "\b" : e === "f" ? "\f" : e === "n" ? "\n" : e === "r" ? "\r" : e === "t" ? "\t" : e;
      else return fail("a bad escape");
    }
  };
  const value = (depth: number): unknown => {
    if (depth > 200) return fail("nested too deep");
    ws();
    const ch = text[p];
    if (ch === "{") {
      p++;
      const obj = blank();
      const at = new Map<string, number>();
      lines.set(obj, at);
      ws();
      if (text[p] === "}") {
        p++;
        return obj;
      }
      for (;;) {
        ws();
        if (text[p] !== '"') return fail("expected a key");
        const at0 = line;
        const key = string();
        ws();
        if (text[p++] !== ":") return fail("expected a colon");
        at.set(key, at0);
        obj[key] = value(depth + 1);
        ws();
        const next = text[p++];
        if (next === ",") continue;
        if (next === "}") return obj;
        return fail("expected a comma or a closing brace");
      }
    }
    if (ch === "[") {
      p++;
      const arr: unknown[] = [];
      const at = new Map<string, number>();
      lines.set(arr, at);
      ws();
      if (text[p] === "]") {
        p++;
        return arr;
      }
      for (;;) {
        ws();
        at.set(String(arr.length), line);
        arr.push(value(depth + 1));
        ws();
        const next = text[p++];
        if (next === ",") continue;
        if (next === "]") return arr;
        return fail("expected a comma or a closing bracket");
      }
    }
    if (ch === '"') return string();
    const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/.exec(text.slice(p, p + 64));
    if (!m) return fail("not JSON");
    p += m[0].length;
    return m[0] === "true" ? true : m[0] === "false" ? false : m[0] === "null" ? null : Number(m[0]);
  };
  try {
    const v = value(0);
    ws();
    if (p < text.length) return fail("unexpected content after the end");
    return { ok: true, doc: { value: v, lines }, extra: false };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.why, reason: error.message, line: error.line };
    throw error;
  }
}

/** Reads a spec file as JSON or YAML: by its name, and by its first character when the name doesn't say. */
export function readDoc(path: string, source: string): ReadResult {
  const lower = path.toLowerCase();
  const head = source.replace(/^\uFEFF/, "").trimStart()[0];
  if (lower.endsWith(".json") || head === "{" || head === "[") {
    const r = parseJson(source);
    // A `.yaml` file that isn't JSON after all is read as YAML.
    if (r.ok || lower.endsWith(".json")) return r;
  }
  return parseYaml(source);
}

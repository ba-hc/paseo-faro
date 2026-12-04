/**
 * Generative UI (1.26): an assistant answer that holds a table, a checklist or a ```faro-ui block
 * is drawn as interactive widgets inline with its prose. This module is the pure half: the widget
 * specs (one Zod schema, so the timeline renderer validates what it draws), the parser that cuts a
 * finished answer into `{ kind: "prose" }` and `{ kind: "widget" }` segments in their exact order,
 * and the small helpers the widgets share (CSV export, numeric-aware sort, filter).
 *
 * Pure: no node:*, no server/ or client/ code. It runs in the app on every finished answer, so
 * plain prose leaves through a few `indexOf` calls before any regex runs.
 */
import { z } from "zod";

/** The timeline renderer's kind for a GenUI answer. */
export const GENUI_KIND = "faro-genui";

const str = (max: number) => z.string().max(max);
const tone = z.enum(["neutral", "good", "warn", "danger"]);
const title = str(200).optional();

export const genuiKpi = z.object({
  kind: z.literal("kpi"),
  title,
  items: z
    .array(z.object({ label: str(120), value: z.union([str(80), z.number()]), delta: str(40).optional(), tone: tone.optional() }))
    .min(1)
    .max(8),
});

export const genuiTable = z.object({
  kind: z.literal("table"),
  title,
  columns: z.array(str(200)).min(1).max(24),
  rows: z.array(z.array(str(2000)).max(24)).max(1000),
  alignRight: z.array(z.number().int().min(0).max(23)).max(24).optional(),
});

export const genuiChart = z.object({
  kind: z.literal("chart"),
  title,
  subtitle: str(240).optional(),
  unit: str(16).optional(),
  items: z.array(z.object({ label: str(120), value: z.number(), max: z.number().optional(), tone: tone.optional() })).min(1).max(40),
});

export const genuiSteps = z.object({
  kind: z.literal("steps"),
  title,
  items: z.array(z.object({ title: str(400), detail: str(2000).optional(), status: z.enum(["done", "running", "pending", "error"]) })).min(1).max(100),
});

export const genuiCompare = z.object({
  kind: z.literal("compare"),
  title,
  columns: z
    .array(
      z.object({
        name: str(120),
        badge: str(40).optional(),
        recommended: z.boolean().optional(),
        rows: z.array(z.object({ label: str(120), value: str(400) })).max(30),
      }),
    )
    .min(1)
    .max(4),
});

export const genuiCallout = z.object({
  kind: z.literal("callout"),
  title,
  tone: z.enum(["accent", "info", "warn", "good"]).optional(),
  text: str(4000),
  command: str(2000).optional(),
});

export const genuiWidget = z.discriminatedUnion("kind", [genuiKpi, genuiTable, genuiChart, genuiSteps, genuiCompare, genuiCallout]);

export const genuiSegment = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prose"), text: z.string().max(200_000) }),
  z.object({ kind: z.literal("widget"), widget: genuiWidget }),
]);

/** The timeline renderer's data (version 1): the answer's segments, in order. */
export const genuiCard = z.object({ segments: z.array(genuiSegment).max(400) });

export type GenUiWidget = z.output<typeof genuiWidget>;
export type GenUiSegment = z.output<typeof genuiSegment>;
export type GenUiCard = z.output<typeof genuiCard>;
export type GenUiTone = z.output<typeof tone>;
export type StepStatus = z.output<typeof genuiSteps>["items"][number]["status"];

// ── Parsing ───────────────────────────────────────────────────────────────────────────────────

const STATUS_GLYPHS = ["✅", "✔", "☑", "❌", "✖", "⏳", "🔄", "⬜", "☐"];

/**
 * Whether the text could hold a widget at all: a pipe (table), a faro-ui fence, a checkbox or a
 * status glyph. Plain `indexOf`, no regex, so ordinary prose pays almost nothing.
 */
export function mayHoldGenUi(text: string): boolean {
  if (text.indexOf("|") >= 0) return true;
  if (text.indexOf("```faro-ui") >= 0) return true;
  if (text.indexOf("[x]") >= 0 || text.indexOf("[ ]") >= 0 || text.indexOf("[X]") >= 0) return true;
  for (const g of STATUS_GLYPHS) if (text.indexOf(g) >= 0) return true;
  return false;
}

const DELIM_CELL = /^\s*:?-{1,}:?\s*$/;
const CHECK = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\[([ xX~!-])\]\s+(.+)$/;
const GLYPH = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(✅|✔️|✔|☑️|☑|❌|✖️|✖|⏳|🔄|⬜|☐)\s*(.+)$/u;

/** A table row's cells: outer pipes dropped, split on unescaped pipes, each trimmed. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out: string[] = [];
  let cell = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "|") {
      out.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

function delimiter(line: string | undefined, want: number): boolean[] | null {
  if (!line || line.indexOf("-") < 0) return null;
  const cells = splitRow(line);
  if (cells.length !== want || !cells.every((c) => DELIM_CELL.test(c))) return null;
  return cells.map((c) => c.endsWith(":") && !c.startsWith(":"));
}

/** Cells in a table cell's light Markdown: `**bold**`, `code` and links lose their marks. */
function plainCell(cell: string): string {
  return cell
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ");
}

const NUMERIC = /^[-+−]?[$€£¥]?\s?\d[\d,_ ]*(?:\.\d+)?\s?(?:%|[kKmMbB]|ms|s|x|×|MB|GB|KB|tok)?$/;

/** A number from a cell or a value ("1,234", "12.5%", "$3.20", "−4"); null when it isn't one. */
export function numberOf(text: string | number): number | null {
  if (typeof text === "number") return Number.isFinite(text) ? text : null;
  const s = text.trim();
  if (!s || !NUMERIC.test(s)) return null;
  const neg = s[0] === "-" || s[0] === "−";
  const digits = s.replace(/[^\d.]/g, "");
  const n = Number(digits);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

function tableAt(lines: readonly string[], at: number): { widget: GenUiWidget; end: number } | null {
  const head = lines[at]!;
  if (head.indexOf("|") < 0) return null;
  const columns = splitRow(head).map(plainCell);
  if (columns.length < 2) return null;
  const align = delimiter(lines[at + 1], columns.length);
  if (!align) return null;
  const rows: string[][] = [];
  let i = at + 2;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.indexOf("|") < 0) break;
    const cells = splitRow(line).map(plainCell);
    rows.push(columns.map((_, k) => cells[k] ?? ""));
  }
  const alignRight: number[] = [];
  columns.forEach((_, k) => {
    const numeric = rows.length > 0 && rows.every((r) => !r[k] || numberOf(r[k]!) !== null) && rows.some((r) => !!r[k]);
    if (align[k] || numeric) alignRight.push(k);
  });
  const widget: GenUiWidget = { kind: "table", columns, rows: rows.slice(0, 1000), ...(alignRight.length ? { alignRight } : {}) };
  return { widget, end: i };
}

function statusOfMark(mark: string): StepStatus {
  if (mark === "x" || mark === "X" || mark === "✅" || mark === "✔" || mark === "✔️" || mark === "☑" || mark === "☑️") return "done";
  if (mark === "~" || mark === "⏳" || mark === "🔄") return "running";
  if (mark === "!" || mark === "❌" || mark === "✖" || mark === "✖️") return "error";
  return "pending";
}

function stepLine(line: string): { title: string; detail?: string; status: StepStatus } | null {
  const m = CHECK.exec(line) ?? GLYPH.exec(line);
  if (!m) return null;
  const raw = m[2]!.trim();
  const cut = raw.search(/\s[—–]\s|\s-\s/);
  const head = (cut > 0 ? raw.slice(0, cut) : raw).replace(/^\*\*(.+)\*\*$/, "$1").trim();
  const detail = cut > 0 ? raw.slice(cut).replace(/^\s[—–-]\s/, "").trim() : "";
  return { title: head || raw, ...(detail ? { detail } : {}), status: statusOfMark(m[1]!) };
}

function stepsAt(lines: readonly string[], at: number): { widget: GenUiWidget; end: number } | null {
  const items: Array<{ title: string; detail?: string; status: StepStatus }> = [];
  let i = at;
  for (; i < lines.length; i++) {
    const s = stepLine(lines[i]!);
    if (!s) break;
    items.push(s);
  }
  if (items.length < 2) return null;
  return { widget: { kind: "steps", items: items.slice(0, 100) }, end: i };
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w-]*)/;

/**
 * Cuts a finished answer into prose and widgets, in order, or null when it holds none (so the
 * caller leaves the answer as Paseo draws it). Extracts ```faro-ui JSON blocks (a block that isn't
 * valid JSON, or isn't a known widget, stays in the prose as written), turns GFM tables into
 * `table` widgets and runs of two or more checklist / status lines into `steps` widgets. Nothing
 * inside another fenced code block is touched. Every other line stays, in its place.
 */
export function parseGenUi(markdown: string): GenUiCard | null {
  if (!markdown || !mayHoldGenUi(markdown)) return null;
  const lines = markdown.split("\n");
  const segments: GenUiSegment[] = [];
  let prose: string[] = [];
  let widgets = 0;
  const flush = () => {
    let a = 0;
    let b = prose.length;
    while (a < b && !prose[a]!.trim()) a++;
    while (b > a && !prose[b - 1]!.trim()) b--;
    if (b > a) segments.push({ kind: "prose", text: prose.slice(a, b).join("\n") });
    prose = [];
  };
  const widget = (w: GenUiWidget) => {
    flush();
    segments.push({ kind: "widget", widget: w });
    widgets++;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.indexOf("```") >= 0 || line.indexOf("~~~") >= 0 ? FENCE.exec(line) : null;
    if (fence) {
      const mark = fence[1]!;
      let close = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j]!.trim();
        if (t.startsWith(mark[0]!.repeat(mark.length)) && t.replace(/[`~]/g, "") === "") {
          close = j;
          break;
        }
      }
      const end = close < 0 ? lines.length - 1 : close;
      if (fence[2] === "faro-ui" && close > 0) {
        const parsed = parseWidgetJson(lines.slice(i + 1, close).join("\n"));
        if (parsed.length) {
          for (const w of parsed) widget(w);
          i = close;
          continue;
        }
      }
      for (let j = i; j <= end; j++) prose.push(lines[j]!);
      i = end;
      continue;
    }
    if (line.indexOf("|") >= 0) {
      const t = tableAt(lines, i);
      if (t) {
        widget(t.widget);
        i = t.end - 1;
        continue;
      }
    }
    const s = stepsAt(lines, i);
    if (s) {
      widget(s.widget);
      i = s.end - 1;
      continue;
    }
    prose.push(line);
  }
  flush();
  return widgets ? { segments } : null;
}

/** A faro-ui block's widgets: one object, or an array of them; anything invalid gives none. */
function parseWidgetJson(body: string): GenUiWidget[] {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return [];
  }
  const list = Array.isArray(value) ? value : [value];
  const out: GenUiWidget[] = [];
  for (const v of list.slice(0, 20)) {
    const r = genuiWidget.safeParse(v);
    if (!r.success) return [];
    out.push(r.data);
  }
  return out;
}

// ── Widget helpers ────────────────────────────────────────────────────────────────────────────

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** A table as RFC 4180 CSV: header row first, quoted where a cell holds a comma, quote or newline. */
export function tableToCsv(columns: readonly string[], rows: readonly (readonly string[])[]): string {
  return [columns, ...rows].map((r) => columns.map((_, k) => csvCell(r[k] ?? "")).join(",")).join("\n");
}

export type SortDir = "none" | "asc" | "desc";

/** The next sort state a header tap gives: none → asc → desc → none. */
export function nextSort(dir: SortDir): SortDir {
  return dir === "none" ? "asc" : dir === "asc" ? "desc" : "none";
}

/** Rows sorted by a column, numbers by value and the rest by locale text; "none" keeps the order. */
export function sortRows(rows: readonly (readonly string[])[], col: number, dir: SortDir): string[][] {
  const copy = rows.map((r) => [...r]);
  if (dir === "none" || col < 0) return copy;
  const sign = dir === "asc" ? 1 : -1;
  return copy
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const x = a.r[col] ?? "";
      const y = b.r[col] ?? "";
      const nx = numberOf(x);
      const ny = numberOf(y);
      const c = nx !== null && ny !== null ? nx - ny : x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
      return c === 0 ? a.i - b.i : c * sign;
    })
    .map((e) => e.r);
}

/** Rows with any cell holding the query, case-insensitive; an empty query keeps them all. */
export function filterRows(rows: readonly (readonly string[])[], query: string): string[][] {
  const q = query.trim().toLowerCase();
  if (!q) return rows.map((r) => [...r]);
  return rows.filter((r) => r.some((c) => c.toLowerCase().includes(q))).map((r) => [...r]);
}

/** Steps done out of how many. */
export function stepProgress(items: ReadonlyArray<{ status: StepStatus }>): { done: number; total: number } {
  return { done: items.filter((i) => i.status === "done").length, total: items.length };
}

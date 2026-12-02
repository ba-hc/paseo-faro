/**
 * The guided review a reviewer from another vendor writes: a few stops to walk through, findings
 * with how bad and how sure, and the files in the order to read them. The reviewer answers with one
 * fenced `faro-review` JSON block; Faro validates it entry by entry (a malformed stop is dropped,
 * not the whole review) and keeps it per branch head. Pure.
 */

export type StopRisk = 0 | 1 | 2;
export type Stop = { file: string; line: number; risk: StopRisk; title: string; detail: string; deeper: string | null; helper: boolean; excerpt: string[] };
export type Finding = { id: string; file: string; line: number | null; severity: 0 | 1 | 2; confidence: number; title: string; why: string };
export type OrderEntry = { path: string; group: "start" | "then" | "folded" };
export type ReviewDoc = { stops: Stop[]; findings: Finding[]; order: OrderEntry[] };

const MAX_STOPS = 8;
const MAX_FINDINGS = 12;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const risk = (v: unknown): StopRisk => (v === 2 || v === "2" ? 2 : v === 1 || v === "1" ? 1 : 0);
/** A path inside the repo, as written: no climbing out, no absolute path. */
const repoPath = (v: unknown): string => {
  const p = str(v, 300).replace(/\\/g, "/").replace(/^\.\//, "");
  return p && !p.startsWith("/") && !/^[a-z]:/i.test(p) && !p.split("/").includes("..") ? p : "";
};

/** What a finding is called across reviews: its file and its words, so "Review again" can keep a dismissed one out. */
export function fingerprint(f: Pick<Finding, "file" | "title">): string {
  return `${f.file.toLowerCase()}|${f.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
}

/** A short stable id for a finding, from its fingerprint (the reviewer's own ids aren't trusted to be unique). */
export function findingId(f: Pick<Finding, "file" | "title">): string {
  let h = 5381;
  const fp = fingerprint(f);
  for (let i = 0; i < fp.length; i++) h = ((h << 5) + h + fp.charCodeAt(i)) | 0;
  return `f${(h >>> 0).toString(36)}`;
}

/** The JSON text inside a ```faro-review block, else a ```json block, else the answer if it is a bare object. */
export function reviewBlock(text: string | null | undefined): string | null {
  if (!text) return null;
  const tagged = /```\s*faro-review[^\n]*\n([\s\S]*?)```/i.exec(text) ?? /```\s*json[^\n]*\n([\s\S]*?)```/i.exec(text);
  if (tagged) return tagged[1]!.trim();
  const bare = text.trim();
  return bare.startsWith("{") && bare.endsWith("}") ? bare : null;
}

/**
 * The review from a reviewer's last message. Each stop, finding and order entry is checked on its
 * own; a review with nothing usable is an error (the caller falls back to showing the plain answer).
 */
export function parseReview(text: string | null | undefined): { doc: ReviewDoc | null; error: string | null } {
  const block = reviewBlock(text);
  if (!block) return { doc: null, error: "The reviewer didn't answer with a faro-review block." };
  let raw: unknown;
  try {
    raw = JSON.parse(block);
  } catch {
    return { doc: null, error: "The reviewer's block isn't valid JSON." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { doc: null, error: "The reviewer's block isn't an object." };
  const r = raw as Record<string, unknown>;
  const stops: Stop[] = [];
  for (const s of Array.isArray(r.stops) ? r.stops : []) {
    if (!s || typeof s !== "object") continue;
    const x = s as Record<string, unknown>;
    const file = repoPath(x.file);
    const title = str(x.title, 120);
    const line = typeof x.line === "number" && Number.isFinite(x.line) ? Math.max(1, Math.round(x.line)) : 1;
    if (!file || !title) continue;
    stops.push({ file, line, risk: risk(x.risk), title, detail: str(x.detail, 400), deeper: str(x.deeper, 500) || null, helper: x.helper === true, excerpt: [] });
    if (stops.length >= MAX_STOPS) break;
  }
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const f of Array.isArray(r.findings) ? r.findings : []) {
    if (!f || typeof f !== "object") continue;
    const x = f as Record<string, unknown>;
    const file = repoPath(x.file);
    const title = str(x.title, 120);
    if (!file || !title) continue;
    const base = { file, title };
    const id = findingId(base);
    if (seen.has(id)) continue;
    seen.add(id);
    const conf = typeof x.confidence === "number" && Number.isFinite(x.confidence) ? Math.min(1, Math.max(0, x.confidence)) : 0.5;
    findings.push({ id, file, line: typeof x.line === "number" && Number.isFinite(x.line) ? Math.max(1, Math.round(x.line)) : null, severity: risk(x.severity), confidence: conf, title, why: str(x.why, 400) });
    if (findings.length >= MAX_FINDINGS) break;
  }
  const order: OrderEntry[] = [];
  for (const o of Array.isArray(r.order) ? r.order : []) {
    if (!o || typeof o !== "object") continue;
    const x = o as Record<string, unknown>;
    const path = repoPath(x.path);
    if (path && (x.group === "start" || x.group === "then" || x.group === "folded")) order.push({ path, group: x.group });
    if (order.length >= 200) break;
  }
  if (!stops.length && !findings.length) return { doc: null, error: "The review had no stops and no findings." };
  return { doc: { stops, findings, order }, error: null };
}

/** Most worrying first: severity × confidence, as the prototype sorts them. */
export function sortFindings<T extends Pick<Finding, "severity" | "confidence" | "title">>(list: readonly T[]): T[] {
  const weight = (f: T) => [1, 2, 4][f.severity]! * f.confidence;
  return [...list].sort((a, b) => weight(b) - weight(a) || a.title.localeCompare(b.title));
}

/** Three dots of confidence: how sure the reviewer is, never as a percentage. */
export const dotsOf = (confidence: number): 1 | 2 | 3 => (confidence >= 0.85 ? 3 : confidence >= 0.6 ? 2 : 1);

/** "about 3 min": a minute per stop and a half, at least one. */
export const tourMinutes = (stops: number): number => Math.max(1, Math.round(stops * 0.75));

// ── Where each finding stands ──────────────────────────────────────────────────────────────────

/** To address → Fixing → Fixed in <sha>, or Not valid. */
export type FindingState = { state: "open" | "fixing" | "fixed" | "invalid"; sha: string | null; headAtFix: string | null; at: string };

export const OPEN: FindingState = { state: "open", sha: null, headAtFix: null, at: "" };

export function readStates(raw: unknown): Record<string, FindingState> {
  const out: Record<string, FindingState> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>).slice(0, 60)) {
    if (!v || typeof v !== "object") continue;
    const x = v as Partial<FindingState>;
    if (x.state === "open" || x.state === "fixing" || x.state === "fixed" || x.state === "invalid") {
      out[id] = { state: x.state, sha: typeof x.sha === "string" ? x.sha : null, headAtFix: typeof x.headAtFix === "string" ? x.headAtFix : null, at: typeof x.at === "string" ? x.at : "" };
    }
  }
  return out;
}

/**
 * "Fixed" has to be honest. A finding goes from Fixing to Fixed only when the turn that was asked
 * to fix it edited its file and the branch's head moved (a commit): then it is fixed in that
 * commit. Without a commit it stays Fixing until Review again or the check says otherwise.
 */
export function settleFixing(states: Readonly<Record<string, FindingState>>, findings: readonly Pick<Finding, "id" | "file">[], turn: { edited: readonly string[]; head: string | null; at: string }): Record<string, FindingState> {
  const next = { ...states };
  const edited = new Set(turn.edited.map((p) => p.replace(/\\/g, "/")));
  for (const f of findings) {
    const s = next[f.id];
    if (s?.state !== "fixing" || !turn.head || s.headAtFix === turn.head) continue;
    if (edited.has(f.file) || [...edited].some((p) => p.endsWith(`/${f.file}`))) next[f.id] = { state: "fixed", sha: turn.head.slice(0, 7), headAtFix: s.headAtFix, at: turn.at };
  }
  return next;
}

/** What the lead gets for one or several findings. */
export function fixFindingsPrompt(list: ReadonlyArray<Pick<Finding, "file" | "line" | "title" | "why">>): string {
  const lines = list.map((f, i) => `${i + 1}. ${f.file}${f.line ? `:${f.line}` : ""}: ${f.title}${f.why ? ` (${f.why})` : ""}`);
  return [
    list.length === 1 ? "A reviewer from another vendor found a problem in your changes:" : `A reviewer from another vendor found ${list.length} problems in your changes:`,
    "",
    ...lines,
    "",
    "Check each one is real, fix it with the smallest change, run the project check, and commit. If one isn't a problem, say why instead of changing code.",
  ].join("\n");
}

/** The instruction a reviewer gets: read the diff, answer with one block. */
export function reviewPromptText(input: { branch: string | null; files: ReadonlyArray<{ status: string; path: string }>; diff: string; cut: boolean; dismissed: readonly string[]; fixed: readonly string[] }): string {
  const list = input.files.slice(0, 60).map((f) => `- ${f.status} ${f.path}`);
  return [
    "You are reviewing someone else's changes with fresh eyes. You can read files but must not edit anything.",
    "Answer with ONE fenced block tagged faro-review and nothing important outside it:",
    "```faro-review",
    '{ "stops": [{ "file": "path", "line": 12, "risk": 0, "title": "short", "detail": "one or two sentences", "deeper": "what to check next", "helper": false }],',
    '  "findings": [{ "file": "path", "line": 12, "severity": 1, "confidence": 0.7, "title": "short", "why": "one sentence" }],',
    '  "order": [{ "path": "path", "group": "start" }] }',
    "```",
    "- stops: at most 6 places worth walking through, in reading order. risk 0 routine, 1 look closely, 2 risky.",
    "- findings: real problems only (bugs, regressions, missing cases), severity 0 low, 1 medium, 2 high; confidence 0 to 1. No style nits. An empty list is a fine answer.",
    "- order: the changed files in the order to read them; group start (what matters), then, or folded (tests and generated files).",
    ...(input.dismissed.length ? ["", "The author marked these as not valid. Do not report them again:", ...input.dismissed.slice(0, 20).map((d) => `- ${d}`)] : []),
    ...(input.fixed.length ? ["", "These were already fixed. Do not report them unless they are still there:", ...input.fixed.slice(0, 20).map((d) => `- ${d}`)] : []),
    "",
    `## Changes${input.branch ? ` on ${input.branch}` : ""}`,
    ...list,
    "",
    "```diff",
    input.diff.trim(),
    "```",
    ...(input.cut ? ["(the diff is cut; read the rest with git)"] : []),
  ].join("\n");
}

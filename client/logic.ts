/**
 * The decisions behind Home and the sidebar, without React or React Native, so they run in Node
 * tests: why Start is disabled, what Enter does, where a starter puts the cursor, a row's bucket,
 * its time section and what its lines say.
 */
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { workspaceBucket, type Bucket } from "./tokens";

export type HomeMode = "chat" | "solo" | "project" | "new" | "swarm" | "hive" | "council";

export type SubmitState = {
  mode: HomeMode;
  busy: boolean;
  prompt: string;
  /** The slug of the new project's name ("New" only). */
  slug: string;
  hasProject: boolean;
  /** Auto routing: whether it found a model. */
  auto: boolean;
  routePick: boolean;
  /** A profile or model picked by hand resolves to something launchable. */
  manual: boolean;
  /** Models the router offers for a council or an auto arena. */
  routedCount: number;
  /** Models picked by hand for an arena (0 means Auto). */
  arenaPicked: number;
  /** The picked project is a git repo; a swarm works in worktrees. */
  hasGit?: boolean;
  routeLoading: boolean;
};

/**
 * Why Start can't run, in a few words, or null when it can. Home shows it beside the button, so
 * a disabled button never leaves the user guessing.
 */
export function submitBlocker(s: SubmitState): string | null {
  if (s.busy) return "Starting…";
  const council = s.mode === "council";
  const text = s.prompt.trim();
  if (s.mode === "new" && !s.slug) return "Name the project";
  if ((s.mode === "project" || s.mode === "solo" || s.mode === "swarm" || s.mode === "hive") && !s.hasProject) return "Pick a project";
  if (!text) return council ? "Describe the decision" : "Write a task";
  if (council && text.length <= 2) return "Describe the decision";
  // A swarm routes on the daemon at launch: a planner one tier down, then the cheap models.
  if (s.mode === "hive") return s.hasGit === false ? "A swarm needs a git project" : null;
  if (council || (s.mode === "swarm" && s.arenaPicked === 0)) {
    if (s.routeLoading) return "Finding models…";
    if (s.routedCount < 2) return "Needs 2+ available models";
    return null;
  }
  if (s.mode === "swarm") return s.arenaPicked >= 2 ? null : "Pick 2+ models";
  if (s.auto) return s.routePick ? null : s.routeLoading ? "Finding a model…" : "No model available";
  return s.manual ? null : "Pick a model";
}

/**
 * Enter sends, Shift+Enter breaks the line, on web with a keyboard. On a phone there is no
 * Shift+Enter, so Enter always breaks the line there and the button sends. While an IME is
 * composing (Japanese, Chinese, accents on some layouts) Enter confirms the composition.
 */
export function enterSends(native: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }, platform: string): boolean {
  if (platform !== "web") return false;
  if (native.key !== "Enter" || native.shiftKey) return false;
  if (native.isComposing || native.keyCode === 229) return false;
  return true;
}

/** The first `<placeholder>` in a starter, so the cursor can land on it and typing replaces it. */
export function firstPlaceholder(text: string): { start: number; end: number } | null {
  const m = /<[^<>\n]{1,60}>/.exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** Paseo can't see a question an agent ended its turn on; the lead agent's recap can. */
export function rowBucket(ws: PluginWorkspaceSnapshot, asks: boolean): Bucket {
  const bucket = workspaceBucket(ws);
  return asks && bucket === "rest" ? "needs" : bucket;
}

const sameText = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
const GENERIC_NAME = /^(main|master|develop|dev|trunk|default)$/i;

type TitledWorkspace = Pick<PluginWorkspaceSnapshot, "title" | "name" | "branch" | "kind" | "directory" | "projectDisplayName">;

/**
 * A sidebar row's title. Paseo names a workspace after its folder, project or branch, so five
 * chats in `reports` all read "reports". The workspace's own title wins when it says more than
 * that; then its lead agent's title; then the name.
 */
export function rowTitle(ws: TitledWorkspace, leadTitle: string | null): string {
  const folder = (ws.directory ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const echoes = (s: string) => sameText(s, ws.name) || sameText(s, ws.projectDisplayName) || sameText(s, folder) || sameText(s, ws.branch);
  const own = ws.title?.trim() || "";
  if (own && !echoes(own)) return own;
  const generic = ws.kind === "directory" || ws.name === ws.branch || GENERIC_NAME.test(ws.name) || sameText(ws.name, ws.projectDisplayName) || sameText(ws.name, folder);
  if (leadTitle && generic) return leadTitle;
  return own || ws.name;
}

/** A project's monogram: "serafin-backend" → "SB", "paseo" → "PA", "ba-hc-paseo-faro" → "BH". */
export function monogram(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return (words[0] ?? name).slice(0, 2).toUpperCase() || "?";
}

/**
 * A model id without the snapshot it names: "deepseek-v4.1-flash-1017" → "deepseek-v4.1-flash",
 * "claude-3-5-sonnet-20241022" → "claude-3-5-sonnet", "gpt-5:latest" → "gpt-5". A date or build
 * number at the end says which build, not which model; a one- or two-digit version stays.
 */
export function modelStem(id: string): string {
  return (id.toLowerCase().split("/").pop() ?? "")
    .replace(/[@:][\w.-]+$/, "")
    .replace(/-(?:latest|preview|exp|experimental)$/, "")
    .replace(/-(?:\d{4}-\d{2}-\d{2}|\d{3,8})$/, "");
}

/**
 * A model's name for a list, without the build or date stamp some providers append to it
 * ("DeepSeek V4.1 Flash 1017" is "DeepSeek V4.1 Flash"). A name that is only a number stays.
 */
export function tidyName(name: string): string {
  const out = name.trim().replace(/(?<=\S)[\s-]+(?:\d{4}-\d{2}-\d{2}|\d{3,8})$/, "");
  return out || name.trim();
}

/** Recent projects first, at most `limit`, always keeping the selected one in view. */
export function recentProjects<P extends { projectId: string }>(projects: readonly P[], selected: string | null, limit = 6): P[] {
  const head = projects.slice(0, limit);
  if (!selected || head.some((p) => p.projectId === selected)) return head;
  const pick = projects.find((p) => p.projectId === selected);
  return pick ? [...head.slice(0, limit - 1), pick] : head;
}

/** A Home setup the user can save and restore in one tap. */
export type PresetShape = {
  mode: HomeMode;
  choice: { kind: "auto" | "profile" | "lane"; id?: string; key?: string; effort?: string | null } | null;
  arenaIds: string[];
  councilSize: number;
  debate: boolean;
  isolate: boolean;
  planFirst: boolean;
  /** Council lens pack; presets saved before 1.6.1 have none and mean "general". */
  councilPack?: "general" | "security" | "architecture" | "product";
  /** One-round council. */
  quickCouncil?: boolean;
  /** Swarm: how many cheap models build at once. */
  hiveSize?: number;
};

const MODE_NAME: Record<HomeMode, string> = { chat: "Chat", solo: "Single agent", project: "Orchestrator", new: "New project", swarm: "Arena", hive: "Swarm", council: "Council" };

/** English with its `{name}` placeholders filled: presetName's translation when none is passed. */
const plain = (en: string, vars?: Readonly<Record<string, string | number>>): string =>
  vars ? en.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : en;

/**
 * A short name for a preset: "Arena · 3 models", "Council · 4 · always rebut", "Project · Opus · plan first".
 * `tr` is the interface's translate (useT), so a preset is named in the language it was saved in.
 */
export function presetName(
  p: PresetShape,
  modelName: (choice: NonNullable<PresetShape["choice"]>) => string | null,
  tr: (en: string, vars?: Readonly<Record<string, string | number>>) => string = plain,
): string {
  const parts = [tr(MODE_NAME[p.mode])];
  if (p.mode === "swarm") parts.push(p.arenaIds.length ? tr("{count} models", { count: p.arenaIds.length }) : tr("Auto"));
  else if (p.mode === "hive") parts.push(tr("{count} at once", { count: p.hiveSize ?? 4 }));
  else if (p.mode === "council") {
    parts.push(String(p.councilSize));
    if (p.councilPack && p.councilPack !== "general") parts.push(tr(p.councilPack));
    if (p.quickCouncil) parts.push(tr("quick"));
    else if (p.debate) parts.push(tr("always rebut"));
  } else if (p.choice) parts.push((p.choice.kind === "auto" ? tr("Auto") : modelName(p.choice)) ?? tr("Auto"));
  if (p.isolate && p.mode !== "swarm" && p.mode !== "hive" && p.mode !== "council") parts.push(tr("worktree"));
  if (p.planFirst && p.mode !== "hive") parts.push(tr("plan first"));
  return parts.join(" · ").slice(0, 60);
}

/** Two setups that launch the same way, so Home doesn't offer to save a duplicate. */
export function samePreset(a: PresetShape, b: PresetShape): boolean {
  const ch = (x: PresetShape["choice"]) => (x ? `${x.kind}:${x.id ?? ""}:${x.key ?? ""}:${x.effort ?? ""}` : "");
  return (
    a.mode === b.mode &&
    a.councilSize === b.councilSize &&
    a.debate === b.debate &&
    a.isolate === b.isolate &&
    a.planFirst === b.planFirst &&
    (a.councilPack ?? "general") === (b.councilPack ?? "general") &&
    !!a.quickCouncil === !!b.quickCouncil &&
    (a.hiveSize ?? 4) === (b.hiveSize ?? 4) &&
    a.arenaIds.join(",") === b.arenaIds.join(",") &&
    ch(a.choice) === ch(b.choice)
  );
}

/** What a CSS box-shadow list becomes on iOS and Android, which draw one outer shadow and a border. */
export type NativeShadow = {
  borderWidth?: number;
  borderColor?: string;
  shadowColor?: string;
  shadowOpacity?: number;
  shadowRadius?: number;
  shadowOffset?: { width: number; height: number };
};

/** Splits on commas outside parentheses, so rgba(…) stays whole. */
function shadowLayers(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of css) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * The closest native style to a CSS box-shadow: a ring ("0 0 0 1px colour") becomes a border, the
 * softest outer shadow becomes the shadow props, and inset highlights are dropped (native has none).
 */
export function nativeShadow(css: string | null | undefined): NativeShadow {
  if (!css || css.trim() === "none") return {};
  const out: NativeShadow = {};
  let blurBest = -1;
  for (const layer of shadowLayers(css)) {
    if (/^inset\b/.test(layer)) continue;
    const color = /(rgba?\([^)]*\)|hsla?\([^)]*\)|#[0-9a-f]{3,8}\b|\b[a-z]+$)/i.exec(layer)?.[1];
    const nums = [...layer.replace(color ?? "", "").matchAll(/(-?\d*\.?\d+)(?:px)?/g)].map((m) => Number(m[1]));
    if (!color || nums.length < 2) continue;
    const [x = 0, y = 0, blur = 0, spread = 0] = nums;
    if (x === 0 && y === 0 && blur === 0 && spread > 0) {
      out.borderWidth = Math.min(spread, 2);
      out.borderColor = color;
    } else if (blur > blurBest) {
      blurBest = blur;
      out.shadowColor = color;
      out.shadowOpacity = 1;
      out.shadowRadius = blur / 2;
      out.shadowOffset = { width: x, height: y };
    }
  }
  return out;
}

/** The project fields Home uses, from the daemon's list or from an open workspace. */
export type HomeProject = { projectId: string; projectDisplayName: string; projectRootPath: string; projectKind?: string };

/**
 * The daemon's project list, then the projects of open workspaces it doesn't name. Some hosts
 * keep no project records (the sidebar groups workspaces by project instead), so without this
 * Home's Project and Arena modes would say "No projects" next to a sidebar full of them.
 */
export function mergeProjects<P extends HomeProject>(listed: readonly P[], fromWorkspaces: readonly HomeProject[]): Array<P | HomeProject> {
  const seen = new Set(listed.map((p) => p.projectId));
  const out: Array<P | HomeProject> = [...listed];
  for (const p of fromWorkspaces) {
    if (!p.projectId || seen.has(p.projectId)) continue;
    seen.add(p.projectId);
    out.push(p);
  }
  return out;
}

/** A workspace group key that carries the project, for `useWorkspaces({ groupBy })`. */
export function projectKey(w: { projectId: string; projectRootPath: string; projectKind: string }): string {
  return JSON.stringify([w.projectId, w.projectRootPath, w.projectKind]);
}

export function projectFromKey(key: string, title: string | null): HomeProject | null {
  try {
    const [projectId, projectRootPath, projectKind] = JSON.parse(key) as [string, string, string];
    if (typeof projectId !== "string" || typeof projectRootPath !== "string") return null;
    return { projectId, projectRootPath, projectKind, projectDisplayName: title || projectRootPath.split(/[\\/]/).filter(Boolean).pop() || projectRootPath };
  } catch {
    return null;
  }
}

// ── 1.7.0: batched diff review, editor links ──

export type DiffLine = { text: string; kind: "add" | "del" | "ctx" | "hunk" | "meta"; oldNo: number | null; newNo: number | null; hunk: number };

/** A unified diff split into lines with their numbers on each side. */
export function diffLines(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let hunk = -1;
  for (const text of diff.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      hunk++;
      out.push({ text, kind: "hunk", oldNo: null, newNo: null, hunk });
    } else if (hunk < 0 || text.startsWith("+++") || text.startsWith("---") || text.startsWith("\\")) {
      out.push({ text, kind: "meta", oldNo: null, newNo: null, hunk });
    } else if (text.startsWith("+")) {
      out.push({ text, kind: "add", oldNo: null, newNo: newNo++, hunk });
    } else if (text.startsWith("-")) {
      out.push({ text, kind: "del", oldNo: oldNo++, newNo: null, hunk });
    } else {
      out.push({ text, kind: "ctx", oldNo: oldNo++, newNo: newNo++, hunk });
    }
  }
  return out;
}

export type ReviewNote = { path: string; line: number | null; side: "new" | "old"; excerpt: string; note: string };

/** A few lines around `index`, inside its hunk: what the reviewer was looking at. */
export function excerptAround(lines: readonly DiffLine[], index: number, radius = 3): string {
  const at = lines[index];
  if (!at) return "";
  const from = Math.max(0, index - radius);
  return lines
    .slice(from, index + radius + 1)
    .filter((l) => l.hunk === at.hunk && l.kind !== "hunk" && l.kind !== "meta")
    .map((l) => l.text)
    .join("\n");
}

/** Every note as one structured message: file:line, the hunk, and what to do. */
export function reviewMessage(notes: readonly ReviewNote[]): string {
  const parts = ["Review of your changes. Address every note, then run the check and say what you changed for each.", ""];
  notes.forEach((n, i) => {
    const where = n.line === null ? n.path : `${n.path}:${n.line}${n.side === "old" ? " (removed line)" : ""}`;
    parts.push(`### ${i + 1}. ${where}`, "```diff", n.excerpt, "```", n.note.trim(), "");
  });
  return parts.join("\n").trimEnd();
}

/** An editor URL that opens a file at a line, or null. */
export function editorUrl(scheme: string, path: string, line?: number | null): string | null {
  if (scheme === "none" || !path) return null;
  const abs = path.replace(/\\/g, "/");
  const lead = abs.startsWith("/") ? "" : "/";
  const encoded = abs
    .split("/")
    .map((seg, i) => (i === 0 && /^[a-z]:$/i.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
  if (scheme === "zed") return `zed://file${lead}${encoded}${line ? `:${line}` : ""}`;
  return `${scheme}://file${lead}${encoded}${line ? `:${line}` : ""}`;
}

/** How long the row press that rides along with an inner button's click can lag behind it. */
const SAME_CLICK_MS = 120;

/**
 * Whether a row's press is the one that came with a button inside it (`at`, when that button was
 * pressed): only within the same click. A later click is the user's own, even on the next row.
 */
export function bubbledPress(now: number, at: number): boolean {
  return at > 0 && now - at >= 0 && now - at < SAME_CLICK_MS;
}

/**
 * How many of `bars` bars the model trigger lights for an effort: one for the lowest stop, all of
 * them for the highest, spread evenly between. None when there's nothing to pick from.
 */
export function effortBars(options: readonly string[], value: string | null | undefined, bars = 4): number {
  if (!value || options.length < 2 || bars < 1) return 0;
  const i = options.indexOf(value);
  if (i < 0) return 0;
  return 1 + Math.round((i / (options.length - 1)) * (bars - 1));
}

/** The stop nearest a point along a slider (0 at the left end, 1 at the right) with `stops` stops. */
export function snapStop(fraction: number, stops: number): number {
  if (stops < 2 || !Number.isFinite(fraction)) return 0;
  return Math.round(Math.min(1, Math.max(0, fraction)) * (stops - 1));
}

/** The vendors in a list, once each, in the order they first appear. */
export function vendorsOf(vendors: readonly string[]): string[] {
  return [...new Set(vendors.filter(Boolean))];
}

// ── 1.12: the sidebar thread list ──

type TimedWorkspace = Pick<PluginWorkspaceSnapshot, "lastPromptAt" | "statusEnteredAt" | "createdAt">;

/**
 * When a thread was last yours: the last prompt, else when its status last changed, else when it
 * was made. Reading a thread changes its status, so the prompt comes first: opening a row never
 * moves it.
 */
export function lastActive(ws: TimedWorkspace): string {
  return ws.lastPromptAt ?? ws.statusEnteredAt ?? ws.createdAt ?? "";
}

/**
 * Where a row's clock counts from: while it works, waits or sits unread, since that began ("9m"
 * working, "4m" waiting); otherwise since it was last yours.
 */
export function rowSince(ws: TimedWorkspace & Pick<PluginWorkspaceSnapshot, "indicator">): string {
  const live = ws.indicator === "running" || ws.indicator === "needs_input" || ws.indicator === "failed" || ws.indicator === "attention";
  return (live ? ws.statusEnteredAt : null) ?? lastActive(ws);
}

export type Age = { n: number; unit: "now" | "m" | "h" | "d" | "w" };

/** A row's age in one short unit: now, 4m, 3h, 2d, 5w. Null when the time can't be read. */
export function shortAge(iso: string | null | undefined, now: number): Age | null {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return { n: 0, unit: "now" };
  if (minutes < 60) return { n: minutes, unit: "m" };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { n: hours, unit: "h" };
  const days = Math.floor(hours / 24);
  if (days < 7) return { n: days, unit: "d" };
  return { n: Math.floor(days / 7), unit: "w" };
}

export type TimeSection = "today" | "yesterday" | "week" | "earlier";

/** The sidebar's time sections, in the order they show. Titles are English keys for `t()`. */
export const TIME_SECTIONS: ReadonlyArray<{ key: TimeSection; title: string }> = [
  { key: "today", title: "Today" },
  { key: "yesterday", title: "Yesterday" },
  { key: "week", title: "This week" },
  { key: "earlier", title: "Earlier" },
];

/** Local midnight, `back` calendar days before `now`'s day. Built from the date, so a DST change can't shift it. */
function midnight(now: number, back = 0): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
}

/**
 * A thread's time section in the user's own calendar: today, yesterday, the five days before
 * those, or earlier. A time ahead of the clock (another device's clock) counts as today; one that
 * can't be read, as earlier.
 */
export function timeSection(iso: string | null | undefined, now: number): TimeSection {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return "earlier";
  if (at >= midnight(now)) return "today";
  if (at >= midnight(now, 1)) return "yesterday";
  if (at >= midnight(now, 6)) return "week";
  return "earlier";
}

/** Groups keyed by time section, in the sections' own order (Today first) whatever order they came in. */
export function inTimeOrder<G extends { key: string }>(groups: readonly G[]): G[] {
  const rank = (key: string) => {
    const i = TIME_SECTIONS.findIndex((s) => s.key === key);
    return i < 0 ? TIME_SECTIONS.length : i;
  };
  return [...groups].sort((a, b) => rank(a.key) - rank(b.key));
}

/** The list's own filter: every thread, the unread ones, or the ones working now. */
export type ShowFilter = "all" | "unread" | "working";

export function showsRow(show: ShowFilter, ws: Pick<PluginWorkspaceSnapshot, "indicator">): boolean {
  if (show === "unread") return ws.indicator === "attention";
  if (show === "working") return ws.indicator === "running";
  return true;
}

/** What a row's 14px lead mark says, one meaning per colour: working, waiting, failed, snoozed, unread, or its maker. */
export type RowGlyph = "working" | "needs" | "failed" | "snoozed" | "unread" | "mark";

export function rowGlyph(s: { bucket: Bucket; failed: boolean; unread: boolean; snoozed: boolean }): RowGlyph {
  // Work in progress shows first: a snoozed thread that picked up again is working, not asleep.
  if (s.bucket === "running") return "working";
  if (s.snoozed) return "snoozed";
  if (s.failed) return "failed";
  if (s.bucket === "needs") return "needs";
  if (s.unread) return "unread";
  return "mark";
}

/**
 * The meta line under a row's title: what it waits on (amber, red when it failed) and its
 * project. Inside a project's own group the project goes without saying, so a plain row there has
 * no meta line at all. `label` is an English key for `t()`.
 */
export type RowMeta = {
  label: string | null;
  tone: "wait" | "bad" | "quiet" | null;
  project: string | null;
  /** A worktree's branch (1.23, after Sidebar+). */
  branch?: string;
  /** Lines added and removed in the workspace, when there are any. */
  diff?: { add: number; del: number };
};

export function rowMeta(s: {
  glyph: RowGlyph;
  reason: string | null;
  asks: boolean;
  project: string;
  inProject: boolean;
  branch?: string | null;
  diff?: { additions: number; deletions: number } | null;
}): RowMeta | null {
  const project = s.inProject ? null : s.project.trim() || null;
  // Fields that ride on the meta line only when they say something; a plain checkout stays one line.
  const extra: Pick<RowMeta, "branch" | "diff"> = {
    ...(s.branch?.trim() ? { branch: s.branch.trim() } : {}),
    ...(s.diff && s.diff.additions + s.diff.deletions > 0 ? { diff: { add: s.diff.additions, del: s.diff.deletions } } : {}),
  };
  const more = !!(extra.branch || extra.diff);
  switch (s.glyph) {
    case "snoozed":
      return { label: "Snoozed", tone: "quiet", project, ...extra };
    case "failed":
      return { label: "Failed", tone: "bad", project, ...extra };
    case "needs":
      return {
        label: s.reason === "plan" ? "Plan approval" : s.reason === "permission" ? "Permission" : s.reason === "question" || s.asks ? "Question" : "Needs you",
        tone: "wait",
        project,
        ...extra,
      };
    default:
      return project || more ? { label: null, tone: null, project, ...extra } : null;
  }
}

/**
 * A row's preview, from what Faro already keeps on the agent: why it failed, the question it
 * ended on, the gist of its last answer, or what it asks permission for. One line of text, cut.
 */
export function rowPreview(s: { failed?: string | null; question?: string | null; gist?: string | null; waiting?: string | null }): string | null {
  const pick = [s.failed, s.question, s.gist, s.waiting].find((x) => !!x && !!x.trim());
  if (!pick) return null;
  const one = pick.replace(/\s+/g, " ").trim();
  return one.length > 240 ? `${one.slice(0, 239).trimEnd()}…` : one;
}

/**
 * Which lines a row shows. Dense hides the preview (and the meta line moves up under the title);
 * with previews on, a row with nothing to preview stays as compact as a dense one.
 */
export function rowLines(dense: boolean, preview: string | null): { preview: boolean; metaGap: number } {
  const show = !dense && !!preview;
  return { preview: show, metaGap: show ? 5 : 1 };
}

/**
 * A long section's rows: the first `limit`, plus the open one wherever it sits; all of them when
 * expanded. `hidden` is how many the "n older" line stands for.
 */
export function cutRows<T>(items: readonly T[], limit: number, opts: { all: boolean; keyOf: (item: T) => string; active: string | null }): { shown: T[]; hidden: number } {
  if (opts.all || items.length <= limit) return { shown: [...items], hidden: 0 };
  const shown = items.filter((item, i) => i < limit || opts.keyOf(item) === opts.active);
  return { shown, hidden: items.length - shown.length };
}

/** The thread after `current` in a list, wrapping to the first; null when there is no other one. */
export function nextInList(keys: readonly string[], current: string | null): string | null {
  if (keys.length === 0) return null;
  const i = current == null ? -1 : keys.indexOf(current);
  const next = keys[(i + 1) % keys.length]!;
  return next === current ? null : next;
}

/** Rows past this many are below the fold when the app opens: they appear without the slide. */
export const BOOT_ROWS = 24;

/** The boot stagger: each row 26ms after the one above it, the first 60ms in. Null past the fold. */
export function bootDelay(index: number): number | null {
  if (!Number.isInteger(index) || index < 0 || index >= BOOT_ROWS) return null;
  return 60 + index * 26;
}

/** A quota source as the sidebar foot reads it. */
type QuotaRowLike = { label: string; problem: string | null; windows: ReadonlyArray<{ remainingPct: number | null; resetsAt: string | null }> };

/**
 * The quota foot as one pill ("Claude 62% · resets 3h"): the healthy subscription whose window
 * runs lowest, its tightest window and when that one resets; an account in brackets after the
 * name is left out. Null when no subscription is healthy.
 */
export function quotaPill(rows: readonly QuotaRowLike[]): { label: string; pct: number | null; resetsAt: string | null } | null {
  let pick: { label: string; low: { remainingPct: number; resetsAt: string | null } | null } | null = null;
  for (const row of rows) {
    if (row.problem) continue;
    let low: { remainingPct: number; resetsAt: string | null } | null = null;
    for (const w of row.windows) {
      if (w.remainingPct == null) continue;
      if (!low || w.remainingPct < low.remainingPct) low = { remainingPct: w.remainingPct, resetsAt: w.resetsAt };
    }
    if (!pick || (low && (!pick.low || low.remainingPct < pick.low.remainingPct))) pick = { label: row.label, low };
  }
  if (!pick) return null;
  const label = pick.label.replace(/\s*\([^)]*\)\s*$/, "").trim() || pick.label;
  return { label, pct: pick.low ? Math.round(pick.low.remainingPct) : null, resetsAt: pick.low?.resetsAt ?? null };
}

// ── The thread header and the Overview's facts ──

/** 206, 4.4k, 171k: the pill stays short on a big branch. */
export function compact(n: number): string {
  if (n < 10_000) return String(n);
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(n / 1000)}k`;
}

/** "+206 −322", or nothing when the branch has no changes. */
export function diffLabel(stat: { additions?: number | null; deletions?: number | null } | null | undefined): string | null {
  const add = stat?.additions ?? 0;
  const del = stat?.deletions ?? 0;
  if (add <= 0 && del <= 0) return null;
  return `+${compact(add)} −${compact(del)}`;
}

/** "4:20" under an hour, "1:04:20" past it. */
export function clockOf(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "~/Work/paseo-faro" for a path under the home folder, on Windows, macOS and Linux. */
export function homeShort(path: string): string {
  return path.replace(/\\/g, "/").replace(/^(?:[A-Za-z]:)?\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

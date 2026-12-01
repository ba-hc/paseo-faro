/**
 * The decisions behind Home and the sidebar, without React or React Native, so they run in Node
 * tests: why Start is disabled, what Enter does, where a starter puts the cursor, a row's bucket.
 */
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { workspaceBucket, type Bucket } from "./tokens";

export type HomeMode = "chat" | "project" | "new" | "swarm" | "council";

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
  if ((s.mode === "project" || s.mode === "swarm") && !s.hasProject) return "Pick a project";
  if (!text) return council ? "Describe the decision" : "Write a task";
  if (council && text.length <= 2) return "Describe the decision";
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
};

const MODE_NAME: Record<HomeMode, string> = { chat: "Chat", project: "Project", new: "New project", swarm: "Arena", council: "Council" };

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
  else if (p.mode === "council") {
    parts.push(String(p.councilSize));
    if (p.councilPack && p.councilPack !== "general") parts.push(tr(p.councilPack));
    if (p.quickCouncil) parts.push(tr("quick"));
    else if (p.debate) parts.push(tr("always rebut"));
  } else if (p.choice) parts.push((p.choice.kind === "auto" ? tr("Auto") : modelName(p.choice)) ?? tr("Auto"));
  if (p.isolate && p.mode !== "swarm" && p.mode !== "council") parts.push(tr("worktree"));
  if (p.planFirst) parts.push(tr("plan first"));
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
  if (scheme === "zed") return `zed://file${lead}${encodeURI(abs)}${line ? `:${line}` : ""}`;
  return `${scheme}://file${lead}${encodeURI(abs)}${line ? `:${line}` : ""}`;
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

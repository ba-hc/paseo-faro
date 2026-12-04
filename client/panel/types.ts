export type PanelTab = "overview" | "changes" | "checks";
export type ChangeView = "since" | "branch" | "turn";
export type TrustKind = "ok" | "stale" | "failed" | "none";
export type PanelShipStep = { kind: "commit"; files: number } | { kind: "pr"; ahead: number } | null;

export type PanelSummary = {
  branch: string | null;
  files: Array<{ status: string; path: string }>;
  check?: string | null;
  fullCheck?: string | null;
  ahead?: number;
  behind?: number;
  additions: number;
  deletions: number;
  isRepo?: boolean;
  drift?: { sensitive: string[]; unplanned: string[] } | null;
  untrusted?: {
    detected?: string | null;
    check?: string | null;
    fullCheck?: string | null;
    commands?: readonly string[];
    rules?: number;
    snippets?: number;
    tooBig?: readonly string[];
  } | null;
  commits?: Array<{ hash: string; subject: string; relative: string }>;
};

export const QUICK_MAX_FILES = 8;

export const EDITOR_NAME: Readonly<Record<string, string>> = {
  vscode: "VS Code",
  cursor: "Cursor",
  windsurf: "Windsurf",
  zed: "Zed",
};

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Branch, changed files and the check, so a critic starts reviewing instead of exploring. */
export function criticBrief(data: PanelSummary | null): string {
  if (!data) return "";
  const nl = String.fromCharCode(10);
  const files = data.files.slice(0, 40).map((f) => `- ${f.status} ${f.path}`);
  return [
    "",
    "",
    "## Context from Faro",
    data.branch ? `Branch: ${data.branch} (+${data.additions} −${data.deletions})` : "",
    files.length ? `Changed files (${data.files.length}):${nl}${files.join(nl)}${data.files.length > 40 ? `${nl}- …` : ""}` : "",
    data.check ? `Check: \`${data.check}\` (run it; quote the result)` : "",
    "Read the diff with git, not the whole tree.",
  ]
    .filter(Boolean)
    .join(nl);
}

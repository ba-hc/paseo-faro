/**
 * Intake from GitHub issues: paste the URL, Faro reads it with the GitHub CLI and writes a clean
 * brief (title, body, the latest comments, labels) with a suggested mode. No OAuth of Faro's own.
 */
import { GH_MISSING, gh } from "./shell";

export type Issue = { number: number; url: string; title: string; body: string; labels: string[]; comments: Array<{ author: string; body: string }> };
type Kind = "plan" | "build" | "debug" | "review" | "ui" | "explore" | "quick";

const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)(?:[#?].*)?$/;

export function parseIssueUrl(url: string): { owner: string; repo: string; number: number } | null {
  const m = ISSUE_URL.exec(url.trim());
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null;
}

/** The mode a label set suggests. Exported for tests. */
export function issueKind(labels: readonly string[], title: string): Kind {
  const all = [...labels, title].join(" ").toLowerCase();
  if (/\b(bug|regression|crash|error|broken|fix)\b/.test(all)) return "debug";
  if (/\b(ui|ux|design|css|frontend|layout|visual)\b/.test(all)) return "ui";
  if (/\b(question|investigate|research|spike)\b/.test(all)) return "explore";
  if (/\b(docs?|typo|chore)\b/.test(all)) return "quick";
  if (/\b(rfc|proposal|epic)\b/.test(all)) return "plan";
  return "build";
}

/** HTML comments (issue templates), empty template headings and runs of blank lines go. */
function tidy(text: string, max: number): string {
  const clean = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean.length > max ? `${clean.slice(0, max)}\n… (cut)` : clean;
}

/** The brief for the agent. Exported for tests. */
export function issuePrompt(issue: Issue): string {
  const comments = issue.comments.slice(-6).filter((c) => c.body.trim());
  return [
    `Work on GitHub issue #${issue.number}: ${issue.title}`,
    issue.url,
    ...(issue.labels.length ? [`Labels: ${issue.labels.join(", ")}`] : []),
    "",
    "## Issue",
    tidy(issue.body, 6000) || "(no description)",
    ...(comments.length ? ["", "## Latest comments", ...comments.map((c) => `**${c.author}:** ${tidy(c.body, 800)}`)] : []),
    "",
    "Reproduce or locate the problem first, then fix it and prove it with the project check. Mention the issue number in the commit.",
  ].join("\n");
}

export async function readIssue(url: string, cwd: string | undefined): Promise<Issue & { kind: Kind; prompt: string }> {
  if (!parseIssueUrl(url)) throw new Error("That isn't a GitHub issue URL.");
  const res = await gh(cwd || process.cwd(), ["issue", "view", url.trim(), "--json", "number,url,title,body,labels,comments"]);
  if (!res.ok) {
    if (res.missing) throw new Error(GH_MISSING);
    if (/auth|login/i.test(res.stderr)) throw new Error("GitHub CLI isn't signed in: run gh auth login on this host.");
    throw new Error(res.stderr.split("\n")[0]?.slice(0, 300) || "gh couldn't read the issue.");
  }
  let d: {
    number: number;
    url: string;
    title: string;
    body?: unknown;
    labels?: unknown;
    comments?: unknown;
  };
  try {
    d = JSON.parse(res.stdout) as typeof d;
  } catch {
    throw new Error("gh answered with something that isn't JSON.");
  }
  if (!d || typeof d !== "object") throw new Error("gh answered with something that isn't an issue.");
  const labels = Array.isArray(d.labels) ? d.labels : [];
  const comments = Array.isArray(d.comments) ? d.comments : [];
  const issue: Issue = {
    number: d.number,
    url: d.url,
    title: d.title,
    body: typeof d.body === "string" ? d.body : "",
    labels: labels.map((l) => (l && typeof l === "object" && typeof (l as { name?: unknown }).name === "string" ? (l as { name: string }).name : "")).filter(Boolean),
    comments: comments
      .slice(-50)
      .map((c) => {
        const row = c && typeof c === "object" ? (c as { author?: { login?: unknown }; body?: unknown }) : {};
        return { author: typeof row.author?.login === "string" ? row.author.login : "someone", body: typeof row.body === "string" ? row.body : "" };
      }),
  };
  return { ...issue, kind: issueKind(issue.labels, issue.title), prompt: issuePrompt(issue) };
}

/**
 * `faro_context`: what an agent should know about a file before it edits it, read from the repo's
 * own git history and nothing else (no model, no network): which files usually change with it,
 * which tests likely cover it, its last commits and how busy it has been; plus a line when the check
 * Faro ran has both passed and failed on the same files (flaky). Plain text, at most
 * 2,500 characters. The lead registers it for agents that work in a project (index.server.ts).
 */
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { git } from "./git";
import { readCoHistory, stillThere } from "./cochange";
import { runsOf } from "./lab";
import { CONTEXT_MAX, ago, contextText, partnersOf, sameStemTests, type ContextEntry } from "../shared/cochange";
import { isTestFile, relPath } from "../shared/hardchecks";
import type { RunRecord } from "../shared/lab";
import { redactSecrets } from "../shared/redact";
import { flakyLine } from "../shared/ship";

/** The one static line added to an agent's instructions while the tool is on. */
export const CONTEXT_NOTE = "- `faro_context` says which files usually change with a file, which tests cover it and its recent history: call it before editing a file you don't know.";

/** A path as the repository knows it: relative to the project, forward slashes, nothing that climbs out. */
export function projectPath(path: string, cwd: string): string | null {
  // A NUL or a line break can't be in a path; `C:foo` means a drive's own working folder, not a file here.
  if (/[\0\r\n]/.test(path) || /^[a-z]:(?![\\/])/i.test(path.trim())) return null;
  const rel = relPath(path.trim(), cwd).replace(/^\.\//, "");
  if (!rel || rel.startsWith("/") || /^[a-z]:\//i.test(rel) || rel.split("/").includes("..")) return null;
  return rel;
}

/**
 * The text for these paths (at most 8). Never throws: a path git knows nothing about says so. When the
 * check runs Faro recorded for this folder show it passing and failing on the same files, the text
 * starts with that, so an agent doesn't chase a failure that isn't its own (`runs` is for tests).
 */
export async function contextFor(cwd: string, paths: readonly string[], run: typeof git = git, nowMs = Date.now(), runs: readonly RunRecord[] = runsOf(cwd)): Promise<string> {
  const now = Math.floor(nowMs / 1000);
  const history = await readCoHistory(cwd, run);
  const tracked = history?.tracked ? new Set(history.tracked) : null;
  const entries = await Promise.all(
    paths.slice(0, 8).map(async (raw): Promise<ContextEntry> => {
      const path = projectPath(raw, cwd);
      const none: ContextEntry = { path: raw.slice(0, 200), known: false, partners: [], tests: [], commits: [], recent: null };
      if (!path) return none;
      // Literal pathspecs: a file called `a[1].ts` or `*.ts` is that file, not a pattern.
      const [log, recent] = await Promise.all([
        run(cwd, ["--literal-pathspecs", "log", "--no-merges", "-n", "3", "--format=%ct%x09%s", "--", path], { timeout: 8000 }).catch(() => ""),
        run(cwd, ["--literal-pathspecs", "rev-list", "--count", "--no-merges", "--since=90.days.ago", "HEAD", "--", path], { timeout: 8000 }).catch(() => ""),
      ]);
      const commits = log
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => {
          const [t, ...subject] = l.split("\t");
          return { subject: redactSecrets(subject.join("\t")).trim(), ago: ago(Number(t), now) };
        })
        .filter((c) => c.subject);
      const exists = tracked ? (p: string) => tracked.has(p) : undefined;
      let partners = history ? partnersOf(history.index, path, { exists, halfLifeDays: 180, now, max: tracked ? 5 : 12 }) : [];
      // The tests that usually change with it, even when they change less often than a partner must; then the ones named after it.
      const viaHistory = history && !isTestFile(path) ? partnersOf(history.index, path, { exists, minCommits: 2, minShare: 0.3, only: isTestFile, halfLifeDays: 180, now, max: 3 }).map((p) => p.partner) : [];
      const named = tracked && !isTestFile(path) ? sameStemTests(path, [...tracked]) : [];
      let tests = [...new Set([...viaHistory, ...named])].slice(0, 4);
      if (!tracked) {
        // No file list (a very large repository): ask the disk about the few names that matter.
        const there = await stillThere(cwd, [...partners.map((p) => p.partner), ...tests]);
        partners = partners.filter((p) => there.has(p.partner)).slice(0, 5);
        tests = tests.filter((t) => there.has(t));
      }
      const n = Number(recent.trim());
      return {
        path,
        known: commits.length > 0,
        partners: partners.map((p) => ({ partner: p.partner, n: p.n, of: p.of })),
        tests,
        commits,
        recent: Number.isFinite(n) && recent.trim() !== "" ? n : null,
      };
    }),
  );
  const flaky = flakyLine(runs, nowMs);
  // The flaky line is never the part that is cut: the files share what is left of the 2,500 characters.
  return flaky ? `${flaky}

${contextText(entries, CONTEXT_MAX - flaky.length - 2)}` : contextText(entries);
}

export const contextTool: AgentToolDefinition = defineAgentTool({
  name: "faro_context",
  title: "What goes with this file",
  description:
    "Before you edit a file you don't know: which files usually change with it in this repository's history (with how often), which tests likely cover it, its last 3 commits and how many commits touched it in the last 90 days; and, when the project check has both passed and failed on the same files lately, that it is flaky here. Reads git and Faro's own record of check runs. Plain text, at most 2,500 characters.",
  input: z.object({
    paths: z.array(z.string().min(1).max(300)).min(1).max(8).describe("Files in this project, relative to its root"),
  }),
  async execute({ paths }, { agent }) {
    try {
      return { text: await contextFor(agent.cwd, paths) };
    } catch {
      return { isError: true, text: "Couldn't read this repository's history." };
    }
  },
});

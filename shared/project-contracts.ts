/**
 * Adding a project from one box: a folder on the host, a git URL or `owner/repo` (cloned in the
 * background, with progress), or a name for a new empty project.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** `owner/repo`, an https or ssh git URL, or a path: what the box holds decides what happens. */
export type SourceKind = "path" | "git" | "name";

const OWNER_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GIT_URL = /^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/i;

/** Text git would read as an option (`--upload-pack=…`) if it landed in its argument list. */
export function isOptionLike(input: string): boolean {
  return /^\s*-/.test(input);
}

/** A dashed box is never a folder or a repository: it stays a "name", and adding it is refused. */
export function sourceKind(input: string): SourceKind {
  const s = input.trim();
  if (isOptionLike(s)) return "name";
  if (GIT_URL.test(s) || /\.git$/i.test(s)) return "git";
  if (/^([A-Za-z]:[\\/]|[\\/]|~[\\/]?)/.test(s)) return "path";
  if (OWNER_REPO.test(s)) return "git";
  return "name";
}

/** The clone URL for `owner/repo` (GitHub) or the URL as given. Throws for text git would take as an option. */
export function cloneUrl(input: string): string {
  const s = input.trim();
  if (isOptionLike(s)) throw new Error("That can't be a repository address: it starts with a dash.");
  return OWNER_REPO.test(s) && !GIT_URL.test(s) ? `https://github.com/${s}.git` : s;
}

/** The folder a clone lands in: the repository's name. */
export function repoName(input: string): string {
  const s = input.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const last = s.split(/[/:]/).pop() ?? "";
  return last.replace(/[^A-Za-z0-9_.-]/g, "-").replace(/^-+|-+$/g, "") || "repo";
}

export const projectAdd = defineRpc({
  name: "faro.project.add",
  input: z.object({ source: z.string().min(1).max(500), create: z.boolean().optional() }),
  output: z.object({ kind: z.enum(["opened", "cloning", "created"]), path: z.string(), jobId: z.string().nullable() }),
});

export const projectJob = defineRpc({
  name: "faro.project.job",
  input: z.object({ jobId: z.string() }),
  output: z.object({ state: z.enum(["running", "done", "failed"]), path: z.string(), progress: z.string().nullable(), error: z.string().nullable() }),
});

/** Your GitHub repositories when the host has `gh` signed in, newest push first; empty otherwise. */
export const projectRepos = defineRpc({
  name: "faro.project.repos",
  input: z.object({}),
  output: z.object({ repos: z.array(z.object({ name: z.string(), description: z.string().nullable(), private: z.boolean() })) }),
});

/**
 * Warms what a new agent's open hook reads for a folder (its check, .faro/config.json, the provider
 * list, the settings), so the first message on a project finds them cached. New thread calls it when
 * a project is picked; it never fails.
 */
export const warmFolder = defineRpc({
  name: "faro.project.warm",
  input: z.object({ cwd: z.string().max(500) }),
  output: z.object({ ok: z.boolean() }),
});

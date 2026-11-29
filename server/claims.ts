/**
 * File claims: agents working in parallel in one folder say which files or folders they will
 * edit before they edit them, so two don't rewrite the same module. Advisory (Faro can't stop a
 * write), in memory, released when the agent's work ends or after two hours.
 */
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";

const TTL_MS = 2 * 60 * 60_000;

export type Claim = { path: string; agentId: string; title: string; at: number };

const norm = (p: string) => {
  const slashed = p.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
};
const clean = (p: string) => p.trim().replace(/\\/g, "/").replace(/^\.\//, "");

/** Does a claim on `a` cover `b` (same file, or `a` is a folder holding `b`), or the other way round? */
export function overlapsPath(a: string, b: string): boolean {
  const x = clean(a).replace(/\/+$/, "");
  const y = clean(b).replace(/\/+$/, "");
  return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
}

export class Claims {
  private byFolder = new Map<string, Claim[]>();

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private live(cwd: string): Claim[] {
    const t = this.now();
    const list = (this.byFolder.get(norm(cwd)) ?? []).filter((c) => t - c.at < TTL_MS);
    this.byFolder.set(norm(cwd), list);
    return list;
  }

  /** Grants what nobody else holds; reports the rest with who holds them. */
  claim(cwd: string, agentId: string, title: string, paths: readonly string[]): { granted: string[]; conflicts: Array<{ path: string; holder: Claim }> } {
    const list = this.live(cwd);
    const granted: string[] = [];
    const conflicts: Array<{ path: string; holder: Claim }> = [];
    for (const raw of paths.map(clean).filter(Boolean).slice(0, 50)) {
      const holder = list.find((c) => c.agentId !== agentId && overlapsPath(c.path, raw));
      if (holder) {
        conflicts.push({ path: raw, holder });
        continue;
      }
      const mine = list.find((c) => c.agentId === agentId && c.path === raw);
      if (mine) mine.at = this.now();
      else list.push({ path: raw, agentId, title, at: this.now() });
      granted.push(raw);
    }
    return { granted, conflicts };
  }

  release(agentId: string, cwd?: string, paths?: readonly string[]): number {
    let n = 0;
    for (const [key, list] of this.byFolder) {
      if (cwd && key !== norm(cwd)) continue;
      const keep = list.filter((c) => {
        const drop = c.agentId === agentId && (!paths?.length || paths.map(clean).includes(c.path));
        if (drop) n++;
        return !drop;
      });
      this.byFolder.set(key, keep);
    }
    return n;
  }

  board(cwd: string): Claim[] {
    return [...this.live(cwd)].sort((a, b) => a.at - b.at);
  }

  /** Claims another agent holds that overlap these paths: for the guard's overlap card. */
  heldBy(cwd: string, agentId: string, paths: readonly string[]): Claim[] {
    return this.live(cwd).filter((c) => c.agentId !== agentId && paths.some((p) => overlapsPath(c.path, p)));
  }
}

const ago = (ms: number) => (ms < 60_000 ? "just now" : `${Math.round(ms / 60_000)} min ago`);

/** `faro_claim` and `faro_board`, for main agents and subagents alike. */
export function claimTools(claims: Claims): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "faro_claim",
      title: "Claim files",
      description:
        "Before editing, claim the files or folders you will change so parallel agents in this folder don't edit them too. release=true gives them back. Claims end when your work ends.",
      input: z.object({
        files: z.array(z.string().min(1).max(300)).min(1).max(50).describe("Paths relative to the repo; a folder ending in / claims everything in it"),
        release: z.boolean().optional(),
      }),
      async execute({ files, release }, { agent }) {
        if (release) {
          const n = claims.release(agent.id, agent.cwd, files);
          return { text: `Released ${n} claim${n === 1 ? "" : "s"}.` };
        }
        const { granted, conflicts } = claims.claim(agent.cwd, agent.id, agent.title ?? agent.id.slice(0, 8), files);
        const lines = [granted.length ? `Claimed: ${granted.join(", ")}.` : "Nothing claimed."];
        if (conflicts.length) {
          lines.push("Held by another agent, don't edit these:");
          for (const c of conflicts) lines.push(`- ${c.path}: "${c.holder.title}" (${c.holder.agentId.slice(0, 8)}, ${ago(Date.now() - c.holder.at)}) holds ${c.holder.path}`);
          lines.push("Work around them, wait, or tell whoever delegated to you.");
        }
        return { text: lines.join("\n"), isError: granted.length === 0 && conflicts.length > 0 };
      },
    }),
    defineAgentTool({
      name: "faro_board",
      title: "Who holds what",
      description: "Lists the files and folders agents in this folder have claimed.",
      input: z.object({}),
      async execute(_input, { agent }) {
        const list = claims.board(agent.cwd);
        if (!list.length) return { text: "No claims in this folder." };
        return { text: list.map((c) => `- ${c.path}: "${c.title}" (${c.agentId === agent.id ? "you" : c.agentId.slice(0, 8)}, ${ago(Date.now() - c.at)})`).join("\n") };
      },
    }),
  ];
}

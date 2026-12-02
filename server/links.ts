/**
 * Linked cards (4.11): "Then…" on a working card starts another task when that thread finishes.
 * The link is yours: you wrote the task and chose the thread, and until it starts it only waits
 * here, in Faro's own folder. It starts when the thread's turn ends cleanly (completed, nothing it
 * asks you, nothing waiting); a failed thread blocks it, which you hear about once, and a thread
 * that stopped or asked something keeps it waiting. "Start now" starts it at once from your tap,
 * and unlinking drops it. The new thread is routed like any task (the router's pick for it).
 */
import type { PaseoApi } from "./paseo";
import { faroState } from "./state";
import { routeMeta, routeNow } from "./fleet";
import { classifyDetail, pickConfig } from "../shared/router";
import type { FaroValues } from "../shared/contracts";
import { asksUser, readRecap } from "../shared/recap";
import { readWaiting } from "../shared/waiting";
import { LINK_MAX, LINK_PROMPT_MAX, linkDue, titleFrom, type Link } from "../shared/mission";

/** On the thread a link started, naming the thread it waited for. */
export const AFTER_META = "faro.after";
const STORE = "links";
/** The recap is written a moment after a turn ends; the link reads it after that. */
const SETTLE_MS = 2_500;

export type LinkDeps = {
  values: () => Promise<FaroValues | null>;
  /** A push for Faro's own notices, with the agent it opens. */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  /** A link started a thread: for the event log. */
  started?: (link: Link, agentId: string, title: string, by: "finished" | "you") => void;
  settleMs?: number;
};

export class Links {
  private readonly deps: LinkDeps;
  private starting = new Set<string>();
  private told = new Set<string>();

  constructor(deps: LinkDeps) {
    this.deps = deps;
  }

  list(): Link[] {
    const raw = faroState.get(STORE) as unknown;
    return Array.isArray(raw) ? (raw as Link[]).filter((l) => l && typeof l.id === "string" && typeof l.after === "string" && typeof l.prompt === "string") : [];
  }

  private save(links: readonly Link[]): void {
    faroState.set(STORE, JSON.parse(JSON.stringify(links)));
  }

  add(input: { after: string; prompt: string; cwd: string; workspaceId: string; id?: string }): Link {
    const prompt = input.prompt.trim().slice(0, LINK_PROMPT_MAX);
    if (!prompt) throw new Error("Say what to start.");
    if (!input.cwd || !input.workspaceId) throw new Error("There is no folder to start it in.");
    const links = this.list();
    if (links.length >= LINK_MAX) throw new Error(`At most ${LINK_MAX} linked tasks wait at once.`);
    const id = input.id && !links.some((l) => l.id === input.id) ? input.id : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const link: Link = { id, after: input.after, prompt, cwd: input.cwd, workspaceId: input.workspaceId, at: new Date().toISOString() };
    this.save([...links, link]);
    return link;
  }

  remove(id: string): boolean {
    const links = this.list();
    const rest = links.filter((l) => l.id !== id);
    if (rest.length === links.length) return false;
    this.save(rest);
    this.told.delete(id);
    return true;
  }

  /** Starts the task now. A second call while one is starting is refused, so two taps start it once. */
  async start(paseo: PaseoApi, id: string, by: "finished" | "you"): Promise<{ agentId: string }> {
    const link = this.list().find((l) => l.id === id);
    if (!link) throw new Error("That linked task is gone.");
    if (this.starting.has(id)) throw new Error("It is already starting.");
    this.starting.add(id);
    try {
      const values = await this.deps.values();
      const kind = classifyDetail(link.prompt).kind;
      const pick = (await routeNow(paseo, values, { kind }, link.cwd)).picks[0];
      if (!pick || pick.score <= -5) throw new Error("No model has quota to start this now.");
      const title = titleFrom(link.prompt);
      const created = await paseo.workspaces.ref(link.workspaceId).agents.create({
        config: pickConfig(pick),
        prompt: link.prompt,
        title,
        metadata: { ...routeMeta(pick, kind), [AFTER_META]: link.after },
      } as never);
      this.remove(id);
      this.deps.started?.(link, created.id, title, by);
      return { agentId: created.id };
    } finally {
      this.starting.delete(id);
    }
  }

  /** A turn ended on `agent`. Links waiting for it start, wait on, or say they are blocked. */
  async onTurn(paseo: PaseoApi, agent: { id: string; title?: string | null }, outcome: "completed" | "failed" | "canceled"): Promise<void> {
    const mine = this.list().filter((l) => l.after === agent.id);
    if (!mine.length) return;
    await new Promise((r) => setTimeout(r, this.deps.settleMs ?? SETTLE_MS));
    const fresh = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent as { metadata?: Record<string, unknown> | null } | undefined;
    const meta = fresh?.metadata ?? {};
    const due = linkDue({ outcome, asks: asksUser(readRecap(meta)), waiting: !!readWaiting(meta) });
    for (const link of mine) {
      if (due === "wait") continue;
      if (due === "blocked") {
        if (this.told.has(link.id)) continue;
        this.told.add(link.id);
        await this.deps.push(`${agent.title?.trim() || "A thread"} failed`, "Its linked task is waiting. Start it yourself, or unlink it.", `link:${link.id}`, agent.id).catch(() => undefined);
        continue;
      }
      try {
        await this.start(paseo, link.id, "finished");
      } catch (error) {
        console.error("Faro: linked task:", error instanceof Error ? error.message : error);
        if (!this.told.has(link.id)) {
          this.told.add(link.id);
          await this.deps.push("A linked task couldn't start", error instanceof Error ? error.message : "Start it from Mission.", `link:${link.id}`, agent.id).catch(() => undefined);
        }
      }
    }
  }
}

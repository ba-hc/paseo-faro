/**
 * Which agent a composer belongs to. A composer item can't name its agent, but a few Faro features
 * (steer, the side chat, the capsule) need to. So the daemon writes each agent's own id on its
 * metadata when it is created, and for agents made before that, a composer writes a one-off tag and
 * the daemon finds the agent that carries it, stamps it and clears the tag.
 */
import type { PaseoApi } from "./paseo";
import { SELF_META, WHO_META } from "../shared/contracts";

type Listed = { id: string; metadata?: Record<string, unknown> | null };

/** The first agent (archived ones aside) whose metadata satisfies `match`. */
export async function findAgent(paseo: PaseoApi, match: (agent: Listed) => boolean): Promise<string | null> {
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const e of page.entries as Array<Record<string, unknown>>) {
      const a = (e.agent ?? e) as Listed;
      if (match(a)) return a.id;
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return null;
}

/** Stamps the agent with its own id and clears the tag. Returns its id. */
export async function whoIs(paseo: PaseoApi, kick: string): Promise<string> {
  const id = await findAgent(paseo, (a) => a.metadata?.[WHO_META] === kick);
  if (!id) throw new Error("The composer's agent wasn't found.");
  await paseo.agents.ref(id).setMetadata({ [SELF_META]: id, [WHO_META]: null });
  return id;
}

/** From `agent.create.after`: a copy of another agent's metadata must not carry the other's id. */
export function stampSelf(paseo: PaseoApi, agent: { id: string; background?: boolean; metadata?: Readonly<Record<string, unknown>> | null }): void {
  if (agent.background || agent.metadata?.[SELF_META] === agent.id) return;
  void paseo.agents
    .ref(agent.id)
    .setMetadata({ [SELF_META]: agent.id })
    .catch(() => undefined);
}

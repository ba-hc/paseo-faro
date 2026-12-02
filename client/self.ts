/**
 * Which agent a composer belongs to. A composer item can't name its agent (Paseo only says what the
 * agent is configured with), but steer, the side chat, the capsule and the pills above the composer
 * all act on that agent. The daemon stamps each agent's own id on its metadata; an agent made before
 * that is stamped the first time its composer asks (it writes a one-off tag and the daemon finds the
 * agent that carries it). See server/self.ts.
 */
import { useAgent, useComposer, useRpc, type PluginClientContext } from "@getpaseo/plugin/client";
import { useEffect, useRef } from "react";
import { SELF_META, WHO_META, composerWho } from "../shared/contracts";

/** The plugin context, kept so a component can open a panel or add a pill (only `contribute` is given it). */
let host: PluginClientContext | null = null;
export const setComposerHost = (client: PluginClientContext | null): void => {
  host = client;
};
export const composerHost = (): PluginClientContext | null => host;

export type Self = { agentId: string; workspaceId: string };

const tag = () => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** The agent behind this composer, or null in a new-chat composer and until the agent is stamped. */
export function useSelf(): Self | null {
  const composer = useComposer();
  const who = useRpc(composerWho);
  const agent = composer.context === "agent";
  const stamped = agent ? composer.agent.metadata[SELF_META] : null;
  const agentId = typeof stamped === "string" ? stamped : null;
  const workspaceId = useAgent(agentId ?? "", (a) => a.workspaceId);
  const asked = useRef(false);
  const unstamped = agent && agentId === null;
  const setMetadata = composer.setMetadata;
  useEffect(() => {
    if (!unstamped || asked.current) return;
    asked.current = true;
    const kick = tag();
    // Written once per agent; after the daemon stamps it, the composer reads its id from metadata.
    void setMetadata({ [WHO_META]: kick })
      .then(() => who({ kick }))
      .catch(() => {
        asked.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unstamped]);
  return agentId && workspaceId ? { agentId, workspaceId } : null;
}

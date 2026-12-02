/**
 * Faro 1.12's composer features, registered in one place: the source that lets notes and other
 * threads' results ride along with your next message, the side chat (panel, /btw, Command Center),
 * the line a steer or interrupt leaves in the chat, and the card that offers an answer's commands.
 * `addComposerItems` (client/composer.tsx) calls this, so index.client.tsx needs no block of its own.
 */
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { COMMANDS_KIND, MARK_KIND, attachSearch, commandsCard } from "../shared/contracts";
import { NOTES_SOURCE } from "../shared/notes";
import { markData } from "../shared/steer";
import { guarded } from "./boundary";
import { BtwPanel, openSide } from "./btw";
import { CommandsCard, MarkLine } from "./runcard";
import { setComposerHost } from "./self";

export function addComposerFeatures(client: PluginClientContext): Array<() => void> {
  setComposerHost(client);
  return [
    () => setComposerHost(null),

    // Paseo draws each attachment as a chip with a remove button, keeps it until you send and hands
    // its text to the agent with your message. Review notes and side answers use it; the + menu
    // also offers another thread's result.
    client.addAttachmentSource({
      id: NOTES_SOURCE,
      title: "Faro",
      icon: "Sparkle",
      pickerTitle: "Faro: another thread's result",
      searchPlaceholder: "Find a thread to bring its result along",
      search: attachSearch,
    }),

    client.addAgentPanel({ id: "btw", title: "Side chat", icon: "MessageCircleDashed", locations: ["explorer"], Component: guarded("side chat", BtwPanel) }),
    client.addSlashCommand({
      name: "btw",
      description: "Ask about this thread on the side. A cheap helper reads it and changes nothing.",
      argumentHint: "<question>",
      context: "agent",
      onSubmit: ({ agent, workspace, args }) => openSide({ agentId: agent.id, workspaceId: workspace.id }, "ask", args),
    }),
    client.addCommandCenterItem({
      id: "btw",
      title: "Ask on the side",
      icon: "MessageCircleDashed",
      keywords: ["btw", "side", "question", "ask", "aside", "helper", "al margen", "pregunta"],
      context: "agent",
      onSelect: ({ agent, workspace }) => openSide({ agentId: agent.id, workspaceId: workspace.id }, "ask"),
    }),
    client.addCommandCenterItem({
      id: "check-claim",
      title: "Is this right?",
      icon: "SearchCheck",
      keywords: ["check", "verify", "claim", "right", "wrong", "second opinion", "another vendor", "es correcto", "verificar"],
      context: "agent",
      onSelect: ({ agent, workspace }) => openSide({ agentId: agent.id, workspaceId: workspace.id }, "check"),
    }),

    client.addTimelineRenderer({ kind: MARK_KIND, version: 1, schema: markData, Component: guarded("mark", MarkLine) }),
    client.addTimelineRenderer({ kind: COMMANDS_KIND, version: 1, schema: commandsCard, Component: guarded("commands card", CommandsCard) }),
  ];
}

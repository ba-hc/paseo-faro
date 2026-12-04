/**
 * Faro 1.12's composer features, registered in one place: the source that lets notes and other
 * threads' results ride along with your next message, the side chat (panel, /btw, Command Center),
 * the line a steer or interrupt leaves in the chat, and the card that offers an answer's commands.
 * `addComposerItems` (client/composer.tsx) calls this, so index.client.tsx needs no block of its own.
 *
 * 1.25: the rigor commands. `/interrogate [intent]`, `/blast-radius` and `/verify-setup` run the
 * same RPCs as the Overview panel's rigor row (shared/pstack.ts) on this workspace's folder, then
 * open the Overview panel, where the reports are shown. A refusal throws its message to the host.
 */

/** Opens the Overview panel beside this workspace, where interrogate and blast radius reports show. */
const OVERVIEW = "overview";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { COMMANDS_KIND, MARK_KIND, attachSearch, commandsCard } from "../shared/contracts";
import { NOTES_SOURCE } from "../shared/notes";
import { blastRun, interrogateRun, verifySetup } from "../shared/pstack";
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
    client.addSlashCommand({
      name: "interrogate",
      description: "Two vendors try to break your diff; only findings that re-run in the repo are kept.",
      argumentHint: "[what the change should do]",
      context: "workspace",
      onSubmit: async ({ workspace, args, rpc, openPanel }) => {
        const intent = args.trim();
        const out = await rpc(interrogateRun, { cwd: workspace.directory, adversaries: true, ...(intent ? { intent: intent.slice(0, 2000) } : {}) });
        openPanel(OVERVIEW);
        if (!out.ok) throw new Error(out.message);
      },
    }),
    client.addSlashCommand({
      name: "blast-radius",
      description: "What your diff could break, by boundary, with an L1–L5 proof from the project's check.",
      argumentHint: "",
      context: "workspace",
      onSubmit: async ({ workspace, rpc, openPanel }) => {
        const out = await rpc(blastRun, { cwd: workspace.directory });
        openPanel(OVERVIEW);
        if (!out.ok) throw new Error(out.message);
      },
    }),
    client.addSlashCommand({
      name: "verify-setup",
      description: "Work out how to launch, drive and check this app end to end; saves .faro/verify.md.",
      argumentHint: "",
      context: "workspace",
      onSubmit: async ({ workspace, rpc, openPanel }) => {
        const out = await rpc(verifySetup, { cwd: workspace.directory, write: true });
        openPanel(OVERVIEW);
        if (!out.writtenPath && !out.plan) throw new Error(out.message);
      },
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

/**
 * Faro 1.12 E, registered in one place: the cards of what a turn used and cost (the line under an
 * answer, the mission budget, a model change, a vendor that is down), the markers of Restore and
 * Branch, the handoff sheet with its card, the transcript density, and `/handoff` and `/branch`.
 */
import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  BRANCH_KIND,
  BUDGET_KIND,
  HANDOFF_KIND,
  OUTAGE_KIND,
  RESTORED_KIND,
  SWITCH_KIND,
  USAGE_KIND,
  branchCard,
  budgetCard,
  handoffCard,
  outageCard,
  restoredCard,
  switchCard,
  turnBranch,
  turnsList,
  usageCard,
} from "../shared/turns";
import { guarded } from "./boundary";
import { BudgetCard } from "./budget";
import { TurnsDock, addDensity } from "./density";
import { HandoffCard, HandoffScreen } from "./handoff";
import { SwitchLine } from "./modellog";
import { openAgent } from "./nav";
import { OutageCard } from "./outage";
import { BranchCard, RestoredCard } from "./rewind";
import { UsageCard } from "./usage";

export function addTurns(client: PluginClientContext): Array<() => void> {
  return [
    ...addDensity(client),
    client.addTimelineRenderer({ kind: USAGE_KIND, version: 1, schema: usageCard, Component: guarded("usage line", UsageCard) }),
    client.addTimelineRenderer({ kind: BUDGET_KIND, version: 1, schema: budgetCard, Component: guarded("budget card", BudgetCard) }),
    client.addTimelineRenderer({ kind: RESTORED_KIND, version: 1, schema: restoredCard, Component: guarded("restored marker", RestoredCard) }),
    client.addTimelineRenderer({ kind: BRANCH_KIND, version: 1, schema: branchCard, Component: guarded("branch card", BranchCard) }),
    client.addTimelineRenderer({ kind: HANDOFF_KIND, version: 1, schema: handoffCard, Component: guarded("handoff card", HandoffCard) }),
    client.addTimelineRenderer({ kind: SWITCH_KIND, version: 1, schema: switchCard, Component: guarded("model change line", SwitchLine) }),
    client.addTimelineRenderer({ kind: OUTAGE_KIND, version: 1, schema: outageCard, Component: guarded("outage card", OutageCard) }),
    client.addScreen({ id: "handoff", title: "Hand off to a fresh thread", Component: guarded("Handoff", HandoffScreen) }),
    // Keeps the transcript in step with its setting, and names it in a pill while it is not Everything.
    client.addComposerItem({ id: "turns", Component: guarded("transcript control", TurnsDock) }),
    client.addCommandCenterItem({
      id: "handoff",
      title: "Hand off to a fresh thread",
      icon: "CornerUpRight",
      keywords: ["handoff", "hand off", "restart", "fresh", "context", "traspaso", "reiniciar"],
      context: "agent",
      onSelect: ({ agent, openScreen }) => openScreen({ screenId: "handoff", params: { agentId: agent.id, n: String(Date.now()) } }),
    }),
    client.addSlashCommand({
      name: "handoff",
      description: "Hand this thread to a fresh one, with a note you check",
      argumentHint: "",
      context: "agent",
      onSubmit: ({ agent, openScreen }) => openScreen({ screenId: "handoff", params: { agentId: agent.id, n: String(Date.now()) } }),
    }),
    client.addSlashCommand({
      name: "branch",
      description: "A new thread on its own worktree, from before a turn (the last one, or the number the Overview panel shows)",
      argumentHint: "[turn]",
      context: "agent",
      onSubmit: async ({ agent, args, rpc, openPanel }) => {
        const asked = Number.parseInt(args.trim(), 10);
        try {
          const { turns } = await rpc(turnsList, { agentId: agent.id });
          const turn = Number.isFinite(asked) ? turns.find((x) => x.n === asked) : turns.at(-1);
          if (!turn) {
            // Nothing to branch from by that number: the panel lists what Faro kept.
            openPanel("overview");
            return;
          }
          const r = await rpc(turnBranch, { agentId: agent.id, turnId: turn.id });
          if (r.agentId) openAgent(r.agentId);
          else openPanel("overview");
        } catch (error) {
          console.error("Faro: branch:", error);
          openPanel("overview");
        }
      },
    }),
  ];
}

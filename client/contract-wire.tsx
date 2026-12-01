/**
 * Faro 1.12 D, registered in one place: the timeline cards of the mission contract (the contract,
 * milestones, drift and evidence), questions and the split-into-PRs offer; the contract sheet as a
 * screen; the pinned question in the composer; `/contract` and its Command Center item.
 */
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { askCard, ASK_KIND, CONTRACT_KIND, DRIFT_KIND, MILESTONE_KIND, MISSION_EVIDENCE_KIND, PRSPLIT_KIND, contractCard, driftCard, milestoneCard, missionEvidenceCard, prSplitCard } from "../shared/contract-rpc";
import { guarded } from "./boundary";
import { ContractCard, DriftCard, EvidenceCard, MilestoneCard } from "./contract";
import { AskCard, AskDock } from "./contract-ask";
import { PrSplitCard } from "./contract-plan";
import { ContractScreen } from "./contract-sheet";

export function addContract(client: PluginClientContext): Array<() => void> {
  return [
    client.addTimelineRenderer({ kind: CONTRACT_KIND, version: 1, schema: contractCard, Component: guarded("contract card", ContractCard) }),
    client.addTimelineRenderer({ kind: MILESTONE_KIND, version: 1, schema: milestoneCard, Component: guarded("milestone card", MilestoneCard) }),
    client.addTimelineRenderer({ kind: DRIFT_KIND, version: 1, schema: driftCard, Component: guarded("drift card", DriftCard) }),
    client.addTimelineRenderer({ kind: MISSION_EVIDENCE_KIND, version: 1, schema: missionEvidenceCard, Component: guarded("evidence report", EvidenceCard) }),
    client.addTimelineRenderer({ kind: ASK_KIND, version: 1, schema: askCard, Component: guarded("questions card", AskCard) }),
    client.addTimelineRenderer({ kind: PRSPLIT_KIND, version: 1, schema: prSplitCard, Component: guarded("split into PRs card", PrSplitCard) }),
    client.addScreen({ id: "contract", title: "Mission contract", Component: guarded("Mission contract", ContractScreen) }),
    // The questions an agent asked without stopping, pinned by the composer.
    client.addComposerItem({ id: "ask", Component: guarded("questions button", AskDock) }),
    client.addSlashCommand({
      name: "contract",
      description: "Agree a mission contract before long work",
      argumentHint: "<goal>",
      context: "workspace",
      onSubmit: ({ args, workspace, openScreen }) =>
        openScreen({ screenId: "contract", params: { prompt: args.trim(), cwd: workspace.directory, workspaceId: workspace.id, n: String(Date.now()) } }),
    }),
    client.addCommandCenterItem({
      id: "contract",
      title: "Mission contract",
      icon: "Handshake",
      keywords: ["mission", "contract", "milestones", "limits", "budget", "plan", "contrato", "misión", "hitos"],
      context: "workspace",
      onSelect: ({ workspace, openScreen }) => openScreen({ screenId: "contract", params: { cwd: workspace.directory, workspaceId: workspace.id, n: String(Date.now()) } }),
    }),
  ];
}

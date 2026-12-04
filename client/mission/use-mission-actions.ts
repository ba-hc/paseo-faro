import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { usePaseo, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, type MutableRefObject } from "react";
import { LABEL_ROLE, ROLE_CAPTAIN, ROLE_CRITIC, ROUTE_META, captainHome, listProfiles, restartAgent, routeTask } from "../../shared/contracts";
import { pairKey, titleFrom } from "../../shared/mission";
import { linkRemove, linkStart, missionCoordinate, missionNote } from "../../shared/mission-rpc";
import { vendorOf } from "../../shared/router";
import type { Orders } from "../brief";
import { useT } from "../i18n";
import type { Pair } from "../mission-data";
import { openFaro } from "../nav";
import type { PeekTarget } from "../peek";
import { folderName } from "../tokens";
import { offerUndo } from "../undo";
import { errText, type MissionActions } from "./helpers";

export function useMissionActions(p: {
  navigation: { openAgent: (x: { agentId: string; serverId: string }) => void; openWorkspace?: (x: { workspaceId: string; serverId: string }) => void } | undefined;
  archiveAgents: (items: ReadonlyArray<{ ref: AgentRef; title: string | null }>) => void;
  setDraft: (fn: string | ((prev: string) => string)) => void;
  draft: string;
  openCaptain: () => void;
  targets: MutableRefObject<Map<string, PeekTarget>>;
  linkAnchor: MutableRefObject<unknown>;
  setLinkFor: (a: PluginAgentSnapshot | null) => void;
  profilesData: { defaultId: string | null; profiles: Array<{ id: string; provider: string; thinkingOptionId?: string | null; modeId?: string | null }> } | undefined;
  captain: { id: string } | AgentRef | null;
  captainCwd: string | undefined;
  captainWorkspace: string | undefined;
  fresh: boolean;
  setFresh: (v: boolean) => void;
  setBusy: (v: boolean) => void;
  sendingRef: MutableRefObject<boolean>;
  submittingRef: MutableRefObject<boolean>;
  orders: Orders;
  linkBusy: string | null;
  setLinkBusy: (id: string | null) => void;
  refreshLinks: () => Promise<unknown>;
  pairBusy: string | null;
  setPairBusy: (id: string | null) => void;
}) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const home = useRpc(captainHome);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const restart = useRpc(restartAgent);
  const noteRpc = useRpc(missionNote);
  const coordinateRpc = useRpc(missionCoordinate);
  const linkStartRpc = useRpc(linkStart);
  const linkRemoveRpc = useRpc(linkRemove);

  const actions: MissionActions = useMemo(
    () => ({
      open: (agent) => p.navigation?.openAgent({ agentId: agent.id, serverId: agent.hostId }),
      workspace: p.navigation?.openWorkspace ? (agent) => p.navigation!.openWorkspace!({ workspaceId: agent.workspaceId, serverId: agent.hostId }) : undefined,
      archive: (agent) => p.archiveAgents([{ ref: agent.ref, title: agent.title?.trim() || null }]),
      mention: (agent) => {
        const m = `Re "${agent.title?.trim() || "untitled"}" (${agent.id.slice(0, 7)}, ${folderName(agent.cwd)}): `;
        p.setDraft((d) => (d.trim() ? `${d.trimEnd()}\n${m}` : m));
        p.openCaptain();
      },
      link: (agent) => {
        p.linkAnchor.current = p.targets.current.get(agent.id)?.anchor.current ?? null;
        p.setLinkFor(agent);
      },
      critic: async (agent) => {
        try {
          const route = await fetchRoute({ kind: "review", avoidVendors: [vendorOf(agent.provider, agent.model ?? null)] }).catch(() => null);
          const pick = route?.picks.find((x) => x.score > -5) ?? null;
          const data = pick ? null : (p.profilesData ?? (await fetchProfiles({})));
          const prof = data ? (data.profiles.find((x) => x.id === data.defaultId) ?? data.profiles[0]) : null;
          if (!pick && !prof) throw new Error(t("No agent profiles."));
          await paseo.workspaces.ref(agent.workspace).agents.create({
            config: pick
              ? { provider: pick.key, ...(pick.thinking ? { thinkingOptionId: pick.thinking } : {}) }
              : { provider: prof!.provider, ...(prof!.thinkingOptionId ? { thinkingOptionId: prof!.thinkingOptionId } : {}) },
            title: `Critic · ${agent.title?.trim() || "thread"}`.slice(0, 70),
            parent: agent.id,
            prompt: `Review the work agent "${agent.title?.trim() || agent.id}" left in this workspace.`,
            labels: { [LABEL_ROLE]: ROLE_CRITIC },
            metadata: {
              ...(pick ? { [ROUTE_META.lane]: pick.label, [ROUTE_META.kind]: "review", [ROUTE_META.why]: pick.reasons.slice(0, 3).join("; ") } : {}),
              "faro.role": ROLE_CRITIC,
            },
          });
          toast.show(pick ? t("Critic: {lane}", { lane: pick.label }) : t("Critic started"));
        } catch (e) {
          toast.error(errText(e));
        }
      },
      restart: async (agent) => {
        try {
          const r = await restart({ agentId: agent.id });
          toast.show(r.message);
        } catch (e) {
          toast.error(errText(e));
        }
      },
      reply: async (agent, text) => {
        try {
          await paseo.agents.ref(agent.ref).send(text, { activeTurnBehavior: "steer" });
          toast.show(t("Sent"));
          void noteRpc({ to: agent.id, text, tn: agent.title?.trim() || undefined }).catch(() => undefined);
        } catch (e) {
          toast.error(errText(e));
        }
      },
    }),
    [p.navigation, paseo, toast, p.profilesData, fetchProfiles, fetchRoute, restart, noteRpc, p.archiveAgents, p.openCaptain, t],
  );

  async function sendToCaptain(submitted?: string): Promise<void> {
    const text = (submitted ?? p.draft).trim();
    if (!text || p.sendingRef.current) return;
    p.sendingRef.current = true;
    p.setBusy(true);
    try {
      let delivered = false;
      let targetId: string | null = p.captain?.id ?? null;
      if (p.captain && !p.fresh) {
        try {
          await paseo.agents.ref(p.captain as AgentRef).send(text, { activeTurnBehavior: "steer" });
          delivered = true;
        } catch {
          delivered = false;
        }
      }
      if (!delivered) {
        const { path, profile, pinned } = await home({});
        const pinnedProfile = pinned ? profile : null;
        const pick = pinnedProfile ? null : ((await fetchRoute({ kind: "plan" }).catch(() => null))?.picks.find((x) => x.score > -5) ?? null);
        const chosen = pinnedProfile ?? (pick ? null : profile);
        if (!pick && !chosen) throw new Error(t("No provider available for the captain."));
        const ws = await paseo.workspaces.create({ source: { kind: "directory", path }, title: "Captain" });
        const created = await ws.agents.create({
          config: pick
            ? { provider: pick.key, ...(pick.thinking ? { thinkingOptionId: pick.thinking } : {}) }
            : {
                provider: chosen!.provider,
                ...(chosen!.thinkingOptionId ? { thinkingOptionId: chosen!.thinkingOptionId } : {}),
                ...(chosen!.modeId ? { modeId: chosen!.modeId } : {}),
              },
          title: "Captain",
          prompt: text,
          labels: { [LABEL_ROLE]: ROLE_CAPTAIN },
          metadata: {
            ...(pick ? { [ROUTE_META.lane]: pick.label, [ROUTE_META.kind]: "plan", [ROUTE_META.why]: pick.reasons.slice(0, 3).join("; ") } : {}),
            "faro.role": ROLE_CAPTAIN,
          },
        });
        targetId = created.id;
      }
      p.setDraft((d) => (d.trim() === text ? "" : d));
      p.setFresh(false);
      toast.show(t("Sent to captain"));
      if (targetId) void noteRpc({ to: targetId, text, tn: "Captain" }).catch(() => undefined);
      p.orders.noted(text);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      p.sendingRef.current = false;
      p.setBusy(false);
    }
  }

  async function submit(): Promise<void> {
    const text = p.draft.trim();
    if (!text || p.sendingRef.current || p.submittingRef.current) return;
    p.submittingRef.current = true;
    try {
      if (await p.orders.run(text)) return;
      await sendToCaptain(text);
    } finally {
      p.submittingRef.current = false;
    }
  }

  async function openContract(): Promise<void> {
    try {
      let cwd = p.captainCwd ?? "";
      let workspaceId = p.captainWorkspace ?? "";
      if (!cwd || !workspaceId) {
        const { path } = await home({});
        const ws = await paseo.workspaces.create({ source: { kind: "directory", path }, title: "Captain" });
        cwd = ws.directory ?? path;
        workspaceId = ws.id;
      }
      openFaro("contract", { prompt: p.draft.trim(), cwd, workspaceId, captain: "1", n: String(Date.now()) });
    } catch (e) {
      toast.error(errText(e));
    }
  }

  const startLink = async (id: string) => {
    if (p.linkBusy) return;
    p.setLinkBusy(id);
    try {
      const r = await linkStartRpc({ id });
      if (r.ok) toast.show(t("Started."));
      else toast.error(r.message);
      await p.refreshLinks();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      p.setLinkBusy(null);
    }
  };

  const unlink = (link: { id: string; prompt: string }) => {
    offerUndo({
      label: "Unlinked",
      detail: titleFrom(link.prompt),
      icon: "Unlink",
      hide: [link.id],
      run: async () => {
        await linkRemoveRpc({ id: link.id });
        await p.refreshLinks();
      },
      onError: (m) => toast.error(m),
    });
  };

  const coordinate = async (pair: Pair) => {
    const key = pairKey(pair.a, pair.b);
    if (p.pairBusy) return;
    p.setPairBusy(key);
    try {
      const r = await coordinateRpc({ a: pair.a, b: pair.b });
      if (r.ok) toast.show(t("Both were asked to coordinate."));
      else toast.error(r.message);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      p.setPairBusy(null);
    }
  };

  return { actions, submit, openContract, startLink, unlink, coordinate, fetchProfiles };
}

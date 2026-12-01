import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { useAgents, useWorkspaces } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { openSide } from "./btw";
import { DensityContent, useDensityFeed } from "./density";
import { useT } from "./i18n";
import { useSoleOwner } from "./owner";
import { askPanelTab } from "./panel-tab";
import { isListed } from "./tokens";

/**
 * The prototype's thread header, right side: Transcript (Everything, Hide passing steps, Zen),
 * Side chat, and the diff pill ("+206 −322", Review changes) that opens the Overview on Changes.
 * One set per workspace, as the status island does; Paseo draws only the open workspace's.
 */

type Host = Pick<PluginClientContext, "addHeaderButton" | "openPanel">;
let host: Host | null = null;
const listeners = new Set<() => void>();

export function setThreadBarHost(client: Host | null): () => void {
  host = client;
  for (const l of Array.from(listeners)) l();
  return () => {
    if (host === client) host = null;
    for (const l of Array.from(listeners)) l();
  };
}

const useHost = (): Host | null =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => host,
    () => null,
  );

const MAX = 60;
const safeId = (id: string) => id.toLowerCase().replace(/[^a-z0-9-]/g, "-");

/** "+206 −322", or nothing when the branch has no changes. */
export function diffLabel(stat: { additions?: number | null; deletions?: number | null } | null | undefined): string | null {
  const add = stat?.additions ?? 0;
  const del = stat?.deletions ?? 0;
  if (add <= 0 && del <= 0) return null;
  return `+${add} −${del}`;
}

type Set3 = { tx: PluginButtonRegistration; side: PluginButtonRegistration; diff: PluginButtonRegistration };

/** Mounted once per client. Draws nothing; keeps the thread header's buttons current. */
export function ThreadBarHost(): null {
  const t = useT();
  // Only the first copy registers: Paseo refuses a second button with the same id.
  const owns = useSoleOwner("threadbar");
  const hostNow = useHost();
  const client = owns ? hostNow : null;
  const density = useDensityFeed();
  const workspaces = useWorkspaces({ where: (ws) => !ws.background });
  const ids = useMemo(() => workspaces.slice(0, MAX).map((w) => w.id), [workspaces]);
  // Each workspace's lead agent: Side chat reads the thread it is opened from.
  const leads = useAgents({ where: (a) => isListed(a) && !a.parentAgent && !a.background, groupBy: (a) => a.workspaceId });
  const leadOf = useRef(new Map<string, string>());
  leadOf.current = new Map(leads.filter((g) => g.items[0]).map((g) => [String(g.key), g.items[0]!.id]));
  // The diff of every workspace, keyed by id, read from Paseo's own snapshot.
  const diffs = useWorkspaces({ where: (ws) => !ws.background && !!diffLabel(ws.diffStat), groupBy: (ws) => `${ws.id}\u0000${diffLabel(ws.diffStat)}` });
  const diffOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of diffs) {
      const key = String(g.key);
      const cut = key.indexOf("\u0000");
      m.set(key.slice(0, cut), key.slice(cut + 1));
    }
    return m;
  }, [diffs]);

  const regs = useRef(new Map<string, Set3>());
  const txIcon = density === "zen" ? "Flower2" : density === "quiet" ? "EyeOff" : "AlignLeft";
  const latest = useRef({ t, txIcon, diffOf });
  latest.current = { t, txIcon, diffOf };
  const idKey = ids.join("|");

  useEffect(() => {
    if (!client) return;
    const all = regs.current;
    for (const id of ids) {
      if (all.has(id)) continue;
      const l = latest.current;
      const label = l.diffOf.get(id) ?? null;
      all.set(id, {
        tx: client.addHeaderButton({
          id: `faro-tx-${safeId(id)}`,
          workspaceId: id,
          button: { title: l.t("Transcript"), icon: l.txIcon, behavior: { kind: "popover", Content: DensityContent } },
        }),
        side: client.addHeaderButton({
          id: `faro-side-${safeId(id)}`,
          workspaceId: id,
          button: {
            title: l.t("Side chat"),
            icon: "MessageCircle",
            behavior: {
              kind: "action",
              onPress: () => {
                const agentId = leadOf.current.get(id);
                if (agentId) openSide({ agentId, workspaceId: id }, "ask");
              },
            },
          },
        }),
        diff: client.addHeaderButton({
          id: `faro-diff-${safeId(id)}`,
          workspaceId: id,
          button: {
            title: l.t("Review changes"),
            icon: "GitCompareArrows",
            ...(label ? { label } : {}),
            visible: !!label,
            behavior: {
              kind: "action",
              onPress: () => {
                askPanelTab(id, "changes");
                client.openPanel("overview", { workspaceId: id, location: "explorer" });
              },
            },
          },
        }),
      });
    }
    for (const [id, set] of [...all]) {
      if (ids.includes(id)) continue;
      set.tx.remove();
      set.side.remove();
      set.diff.remove();
      all.delete(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, idKey]);

  // The transcript icon follows the density; the diff pill its workspace's changes.
  useEffect(() => {
    for (const set of regs.current.values()) set.tx.update({ icon: txIcon, title: t("Transcript") });
  }, [txIcon, t]);
  useEffect(() => {
    for (const [id, set] of regs.current) {
      const label = diffOf.get(id) ?? null;
      set.diff.update({ label: label ?? undefined, visible: !!label, title: t("Review changes") });
    }
  }, [diffOf, t]);

  useEffect(() => {
    const all = regs.current;
    if (client) return;
    for (const set of all.values()) {
      set.tx.remove();
      set.side.remove();
      set.diff.remove();
    }
    all.clear();
  }, [client]);
  useEffect(() => {
    const all = regs.current;
    return () => {
      for (const set of all.values()) {
        set.tx.remove();
        set.side.remove();
        set.diff.remove();
      }
      all.clear();
    };
  }, []);
  return null;
}

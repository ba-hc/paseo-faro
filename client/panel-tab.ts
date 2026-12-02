import { useEffect } from "react";

/** The Overview panel's tabs. */
export type PanelTab = "overview" | "changes" | "checks";

const asks = new Map<string, PanelTab>();
const listeners = new Set<() => void>();

/** Asks the Overview panel of a workspace to show a tab: now if it is open, else when it opens. */
export function askPanelTab(workspaceId: string, tab: PanelTab): void {
  asks.set(workspaceId, tab);
  for (const l of Array.from(listeners)) l();
}

/** The panel's side: takes a tab asked for its workspace, once. */
export function usePanelTabAsk(workspaceId: string, apply: (tab: PanelTab) => void): void {
  useEffect(() => {
    const check = () => {
      const tab = asks.get(workspaceId);
      if (!tab) return;
      asks.delete(workspaceId);
      apply(tab);
    };
    check();
    listeners.add(check);
    return () => {
      listeners.delete(check);
    };
  }, [workspaceId, apply]);
}

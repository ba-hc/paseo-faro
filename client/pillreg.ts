/**
 * The pills Faro has added to Paseo, by chat. Two composers of one agent (a split view, the same
 * chat open twice) share one pill: it is added once, updated when its words change, and removed
 * when the last composer using it goes. No React here, so it can be tested with a fake host.
 */

export type PillSpec<Button> = { id: string; key: string; button: Button };
export type Registration<Button> = { update(patch: Partial<Button>): void; remove(): void };
export type PillHost<Button> = {
  addComposerPill(pill: { id: string; agentId: string; workspaceId: string; button: Button }): Registration<Button>;
};
export type PillTarget = { agentId: string; workspaceId: string };

export function createPillRegistry<Button>(log: (error: unknown) => void = (e) => console.error("Faro: composer pill:", e)) {
  /** `agentId/pillId` → the pill, and how many composers use it. */
  const live = new Map<string, { reg: Registration<Button>; users: number; key: string }>();

  return {
    acquire(host: PillHost<Button>, target: PillTarget, spec: PillSpec<Button>): boolean {
      const k = `${target.agentId}/${spec.id}`;
      const have = live.get(k);
      if (have) {
        have.users += 1;
        if (have.key !== spec.key) {
          have.reg.update(spec.button);
          have.key = spec.key;
        }
        return true;
      }
      try {
        live.set(k, { reg: host.addComposerPill({ id: spec.id, agentId: target.agentId, workspaceId: target.workspaceId, button: spec.button }), users: 1, key: spec.key });
        return true;
      } catch (error) {
        // A pill Paseo refuses (an older host, a duplicate) just doesn't show.
        log(error);
        return false;
      }
    },

    revise(agentId: string, spec: PillSpec<Button>): void {
      const have = live.get(`${agentId}/${spec.id}`);
      if (!have || have.key === spec.key) return;
      have.reg.update(spec.button);
      have.key = spec.key;
    },

    release(agentId: string, id: string): void {
      const k = `${agentId}/${id}`;
      const have = live.get(k);
      if (!have) return;
      have.users -= 1;
      if (have.users > 0) return;
      live.delete(k);
      try {
        have.reg.remove();
      } catch {
        // Already gone with its plugin.
      }
    },

    /** Pills added right now, for tests. */
    size: (): number => live.size,
  };
}

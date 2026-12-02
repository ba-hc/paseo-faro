/**
 * Faro 1.14 D, "Checked by Faro", for the places that ask an agent to open a pull request. Open PR
 * used to send the agent only "say what changed, why and how it was tested", and reviewers then
 * trusted the agent's words. `withEvidence` asks the daemon (`faro.ship.evidence`) what Faro itself
 * knows about the branch and adds it to the prompt, to be put at the end of the description unchanged.
 *
 * It never gets in the way: with the setting off, nothing known, a slow read or an error, the prompt
 * comes back exactly as it went in.
 */
import { SHIP_LEAD } from "../shared/ship";
import type { ShipEvidence } from "../shared/ship-contracts";

/** The `faro.ship.evidence` call, as `useRpc(shipEvidence)` gives it. */
export type AskShip = (input: { cwd: string; agentId?: string | null }) => Promise<Pick<ShipEvidence, "markdown">>;

/** The daemon reads git and a few records; past this long the prompt goes without the block. */
const WAIT_MS = 15_000;

export async function withEvidence(ask: AskShip, cwd: string | null | undefined, agentId: string | null | undefined, prompt: string, waitMs = WAIT_MS) {
  if (!cwd) return prompt;
  let timer: unknown = null;
  try {
    const got = await Promise.race([
      ask({ cwd, agentId: agentId ?? null }),
      new Promise((done) => {
        timer = setTimeout(() => done(null), waitMs);
      }),
    ]);
    const block = (got as { markdown?: string } | null)?.markdown?.trim();
    return block ? [prompt, SHIP_LEAD, block].join("\n\n") : prompt;
  } catch {
    return prompt;
  } finally {
    clearTimeout(timer as never);
  }
}

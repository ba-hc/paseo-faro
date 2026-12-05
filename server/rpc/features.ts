/** Feature RPCs: answers from a Faro card, presence, and starting a council. */

import { answerWait, reportPresence, startCouncil } from "../../shared/contracts";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export function registerFeatureRpc(ctx: FaroContext, services: FaroServices): void {
  const { server } = ctx;

  server.handle(reportPresence, async ({ client, focused, busy }, { paseo }) => {
    const wasAway = !services.calm.focused();
    services.calm.presence(client, focused, busy ?? false);
    // Back at a window: "when I'm back" snoozes end, and the inbox shows them.
    if (focused && wasAway) services.interrupts.back(paseo);
    return { ok: true };
  });
  // Answers from a Faro card: once, with a rule, denied, or "archive instead".
  server.handle(answerWait, async (input, { paseo }) => services.interrupts.answer(paseo, input));

  server.handle(startCouncil, async (input, { paseo }) => services.councils.start(paseo, await ctx.valuesOrNull(), input));
}

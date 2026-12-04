/**
 * Faro 1.12 composer features, wired to the daemon in one place so index.server.ts only needs a
 * registration block: which agent a composer belongs to, steer and interrupt (and the mark they
 * leave), the side chat and "Is this right?", Run on the shell commands in an answer, and the
 * threads source in the composer's + menu. Every handler lives in its own module.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { FaroValues } from "../shared/contracts";
import {
  attachSearch,
  btwAsk,
  btwCheck,
  btwClaims,
  btwClose,
  composerWho,
  runCommand,
  runRead,
  steerAct,
  steerSend,
} from "../shared/contracts";
import { searchThreads } from "./attach";
import { sideChat } from "./btw";
import { offerCommands, runs } from "./capsule";
import { stampSelf, whoIs } from "./self";
import { steering } from "./steer";

export type ComposerDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export function registerComposer(server: PluginServerContext, deps: ComposerDeps): { dispose(): void } {
  const removers: Array<() => void> = [];
  // Holds left on agents when the daemon restarted count down again, once, at the first call.
  const warm = (paseo: Parameters<typeof steering.recover>[0]) => {
    void steering.recover(paseo).catch((error) => console.error("Faro: steer recover:", error));
  };

  server.handle(composerWho, async ({ kick }, { paseo }) => ({ agentId: await whoIs(paseo, kick) }));

  server.handle(steerSend, async (input, { paseo }) => {
    warm(paseo);
    return steering.send(paseo, input, (await deps.values())?.steerHold);
  });
  server.handle(steerAct, async (input, { paseo }) => {
    warm(paseo);
    return steering.act(paseo, input);
  });

  server.handle(btwAsk, async (input, { paseo }) => sideChat.ask(paseo, await deps.values(), input));
  server.handle(btwCheck, async (input, { paseo }) => sideChat.check(paseo, await deps.values(), input));
  server.handle(btwClaims, async ({ agentId }, { paseo }) => sideChat.claims(paseo, agentId));
  server.handle(btwClose, async ({ agentId }, { paseo }) => sideChat.close(paseo, agentId));

  server.handle(runCommand, async (input, { paseo }) => runs.start(paseo, input));
  server.handle(runRead, async (input, { paseo }) => runs.read(paseo, input));

  server.handle(attachSearch, async ({ query }, { paseo }) => searchThreads(paseo, query));

  // A new agent carries its own id on its metadata, so its composer can find it.
  removers.push(
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
      stampSelf(paseo, agent);
    }),
  );
  // The thread a side chat belonged to is gone: its hidden helper has nobody to answer.
  removers.push(
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      await sideChat.close(paseo, agent.id).catch((error) => console.error("Faro: side chat:", error));
    }),
  );
  // An answer with shell commands gets a card with a Run button per command. It runs nothing itself.
  removers.push(
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      if (outcome.kind !== "completed" || agent.background) return;
      void deps
        .values()
        .then((values) => offerCommands(paseo, agent, turnId, values))
        .catch((error) => console.error("Faro: commands card:", error));
    }),
  );

  return {
    dispose() {
      for (const remove of removers) remove();
    },
  };
}

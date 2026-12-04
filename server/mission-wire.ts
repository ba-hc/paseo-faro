/**
 * Faro 1.12 C (Ola 4), wired to the daemon in one place so index.server.ts needs a registration
 * block and one line in its turn hook: pull requests on cards, which threads share files, the
 * event log and what Faro answered for you, the live steps of a working thread, CREW.md, and tasks
 * linked to a thread that is still working. Every handler lives in its own module.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, READ_ONLY_ROLES, type FaroValues } from "../shared/contracts";
import {
  crewRead,
  crewReread,
  crewWrite,
  linkAdd,
  linkList,
  linkRemove,
  linkStart,
  missionCoordinate,
  missionEvents,
  missionNote,
  missionOverlaps,
  missionPrs,
  missionTail,
} from "../shared/mission-rpc";
import { crewNote, transcriptOf, FARO, YOU, type Decision } from "../shared/mission";
import { readRecap } from "../shared/recap";
import { redactSecrets } from "../shared/redact";
import { Roots, crewView, eventLog, rereadIdle, saveCrew, trustedRules } from "./crew";
import { Links } from "./links";
import { CardPrs } from "./mission-pr";
import { Overlaps } from "./overlaps";

export type MissionDeps = {
  values: () => Promise<FaroValues | null>;
  /** A push for Faro's own notices, with the agent it opens. */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  /** A folder in the quick-chats area: no project, so no CREW rules. */
  plainChat: (cwd: string, values: FaroValues | null) => boolean;
  /** Tells a thread about the files another one edited (the guard's own coordinate steer). */
  coordinate: (paseo: PaseoApi, agentId: string, otherId: string) => Promise<{ ok: boolean; message: string }>;
};

export type Mission = {
  /** From `agent.turn.after` for a completed turn, with the entries that hook already read. */
  afterTurn(agent: { id: string; title: string | null; cwd: string; background: boolean; parentAgentId: string | null; metadata?: Readonly<Record<string, unknown>> | null }, entries: readonly unknown[] | null): void;
  /** Faro answered something for you: it goes in the log, and into "Resolved without you". */
  decision(d: Decision): void;
  dispose(): void;
};

type HookAgent = { id: string; title: string | null; background: boolean; parentAgentId: string | null; workspaceId?: string | null };

const TAIL_ITEMS = 40;
const REPORT_WAIT_MS = 2_200;

export function registerMission(server: PluginServerContext, deps: MissionDeps): Mission {
  const removers: Array<() => void> = [];
  const prs = new CardPrs();
  const overlaps = new Overlaps();
  const roots = new Roots();
  const links = new Links({
    values: deps.values,
    push: deps.push,
    started: (link, agentId, title, by) => {
      eventLog.add({ kind: "start", from: link.after, to: agentId, text: by === "finished" ? `Started after it finished: ${title}` : `Started now: ${title}`, tn: title, cwd: link.cwd });
    },
  });
  const timers = new Set<ReturnType<typeof setTimeout>>();

  // ── RPCs ──
  server.handle(missionPrs, async ({ items }) => prs.lookup(items));
  server.handle(missionOverlaps, async () => ({ pairs: overlaps.view() }));
  server.handle(missionCoordinate, async ({ a, b }, { paseo }) => {
    const one = await deps.coordinate(paseo, a, b).catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
    const two = await deps.coordinate(paseo, b, a).catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
    const ok = one.ok || two.ok;
    if (ok) {
      overlaps.coordinated(a, b);
      eventLog.add({ kind: "coordinate", from: FARO, to: a, text: "Asked both to coordinate before editing the shared files again." });
    }
    return { ok, message: ok ? "Both were asked to coordinate before editing those files again." : one.message || two.message };
  });
  server.handle(missionEvents, async ({ limit, kind }) => {
    await eventLog.loaded;
    return { events: eventLog.recent(limit, kind), path: eventLog.path };
  });
  server.handle(missionNote, async ({ to, text, tn }) => ({ ok: !!eventLog.add({ kind: "say", from: YOU, to, text, tn: tn ?? null }) }));
  server.handle(missionTail, async ({ agentId, max }, { paseo }) => {
    const page = (await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: TAIL_ITEMS })) as unknown as { entries?: Array<{ item: unknown; timestamp?: string }> };
    const t = transcriptOf(page.entries ?? [], max);
    // The commands and paths leave the daemon to a screen: secrets are masked first.
    return { ask: t.ask ? redactSecrets(t.ask) : null, lines: t.lines.map((l) => ({ ...l, text: redactSecrets(l.text) })) };
  });

  server.handle(crewRead, async ({ root }) => crewView(root));
  server.handle(crewWrite, async ({ root, rules }) => {
    const count = await saveCrew(root, rules);
    return { ok: true, count, message: count === 1 ? "Saved 1 rule." : `Saved ${count} rules.` };
  });
  server.handle(crewReread, async ({ root }, { paseo }) => rereadIdle(paseo, roots, root));

  server.handle(linkList, async () => ({ links: links.list() }));
  server.handle(linkAdd, async (input) => ({ link: links.add(input) }));
  server.handle(linkRemove, async ({ id }) => ({ ok: links.remove(id) }));
  server.handle(linkStart, async ({ id }, { paseo }) => {
    try {
      const r = await links.start(paseo, id, "you");
      return { ok: true, agentId: r.agentId, message: "Started." };
    } catch (e) {
      return { ok: false, agentId: null, message: e instanceof Error ? e.message : String(e) };
    }
  });

  // ── Hooks ──
  // CREW.md: the project's rules, for every agent that works in it. Registered after the main open
  // hook, so they come after the discipline and the repo's own rules. A file that isn't exactly
  // what you last saved is not read at all (see server/crew.ts).
  removers.push(
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      if (request.background || request.purpose !== "interactive") return undefined;
      const role = request.labels?.[LABEL_ROLE];
      if (role && READ_ONLY_ROLES.has(role)) return undefined;
      const current = await deps.values();
      if (!current || deps.plainChat(request.cwd, current)) return undefined;
      const rules = await trustedRules(await roots.of(paseo, request.workspaceId, request.cwd)).catch(() => []);
      if (!rules.length) return undefined;
      return { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), crewNote(rules)] };
    }),
  );

  // Who started whom: a thread under another one, or one you started yourself.
  removers.push(
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
      const a = agent as HookAgent;
      if (a.background) return;
      const title = a.title?.trim() || "New thread";
      if (a.parentAgentId) {
        const parent = paseo.agents.ref(a.parentAgentId).current() as { title?: string | null } | null;
        eventLog.add({ kind: "start", from: a.parentAgentId, to: a.id, text: title, fn: parent?.title ?? null, tn: title });
      } else {
        eventLog.add({ kind: "start", from: YOU, to: a.id, text: title, tn: title });
      }
    }),
  );

  removers.push(
    server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
      if (agent.background) return;
      void links.onTurn(paseo, agent, outcome.kind).catch((e) => console.error("Faro: links:", e));
      // A thread under another one reports back when its turn ends cleanly: the recap is written a moment later.
      if (agent.parentAgentId && outcome.kind === "completed") {
        const timer = setTimeout(() => {
          timers.delete(timer);
          void paseo.agents
            .ref(agent.id)
            .refresh()
            .then((r) => {
              const meta = (r?.agent as { metadata?: Record<string, unknown> | null } | undefined)?.metadata ?? {};
              const recap = readRecap(meta);
              eventLog.add({ kind: "report", from: agent.id, to: agent.parentAgentId!, text: recap?.gist ?? recap?.question ?? "Finished its turn.", fn: agent.title ?? null });
            })
            .catch(() => undefined);
        }, REPORT_WAIT_MS);
        (timer as { unref?: () => void }).unref?.();
        timers.add(timer);
      }
    }),
  );

  removers.push(
    server.addHook("agent.archive.after", async ({ agent }) => {
      overlaps.forget(agent.id);
    }),
  );

  return {
    afterTurn: (agent, entries) => {
      // The daemon calls this inside the turn's recap chain: a malformed timeline entry must not
      // take the recap, the guard and every other after-turn step down with it.
      try {
        overlaps.afterTurn(agent, entries);
      } catch (error) {
        console.error("Faro: overlaps:", error);
      }
    },
    decision: (d) => {
      eventLog.decide(d);
    },
    dispose() {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const remove of removers) remove();
    },
  };
}

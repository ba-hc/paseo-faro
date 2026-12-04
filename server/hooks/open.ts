/** The agent.open.before prompt: discipline, role, checks, repo rules, tools and notes. */

import { isAbsolute } from "node:path";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { LABEL_ROLE, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROUTE_META, WORKER_ROLES, crewOf } from "../../shared/contracts";
import { portEnv } from "../bootstrap";
import { checkCommand, checkNote, fullCheckCommand } from "../check";
import { contextTool } from "../context-tool";
import { DELEGATED_BY } from "../fleet";
import { git } from "../git";
import { projectConfig, rulesNote } from "../project";
import { DISCIPLINE, DISCIPLINE_LITE, FASTLANE_KINDS, FASTLANE_NOTE, LITE_KINDS, ROLE_PROMPTS } from "../roles";
import { claudeEnv, claudeProviders } from "../turns";
import type { FaroContext } from "../plugin/context";
import { inChatsFolder } from "../plugin/paths";
import { ORCHESTRATOR_NOTE, SOLO_NOTE, mainNote } from "../plugin/notes";
import { WORKER_NOTE } from "../plugin/constants";
import type { FaroRuntime } from "../plugin/runtime";
import type { FaroServices } from "../plugin/services";
import type { Wires } from "../plugin/wires";

/** Filled once the feature wires exist; the open hook only reads it at session-open time. */
export type LateWires = { wires: Wires | null };

export function registerOpenHook(ctx: FaroContext, services: FaroServices, runtime: FaroRuntime, late: LateWires): () => void {
  return ctx.server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const wires = late.wires;
    if (!wires) throw new Error("Faro's feature wires are not ready.");
    const role = request.labels?.[LABEL_ROLE];
    // Fixed order, static text first, nothing time-dependent: DISCIPLINE → role → check → repo
    // rules → notes. The same prefix on every turn keeps the providers' prompt cache warm.
    const extra: string[] = [];
    const rolePrompt = role ? ROLE_PROMPTS[role] : undefined;
    const interactive = !request.background && request.purpose === "interactive";
    const settings = request.purpose === "interactive" ? await ctx.valuesOrNull() : null;
    const current = interactive ? settings : null;
    // A chat with no project, or a quick/explore task: two lines of discipline and no routing
    // tools, instead of the full rules and tool schemas on every turn.
    const kind = typeof request.metadata?.[ROUTE_META.kind] === "string" ? (request.metadata[ROUTE_META.kind] as string) : null;
    const plainChat = inChatsFolder(request.cwd, current);
    const fastlane = !role && !plainChat && !!kind && FASTLANE_KINDS.has(kind);
    const lite = !role && (plainChat || (!!kind && LITE_KINDS.has(kind)));
    const delegated = typeof request.metadata?.[DELEGATED_BY] === "string";
    const worker = delegated || (!!role && WORKER_ROLES.has(role));
    // 1.23: Home's mode. Single agent gets no crew tools at all; Orchestrator gets them even when
    // the routing tools are off in settings, and always the checks track.
    const crew = worker || plainChat ? null : (crewOf(request.metadata) ?? crewOf(request.labels));
    const withTools = crew === "solo" ? false : crew === "orchestrator" ? !fastlane : !!current?.routeTools && !worker && !plainChat && !fastlane;
    const inProject = !!current?.routeTools && !plainChat && !fastlane;
    const gitAsk = { cwd: request.cwd, role, kind };
    // 1.21: every read the prompt below needs starts here, at once, and the answers are put in the
    // fixed order after. They used to run one after another: about 150 ms on a cold folder, and a
    // second more whenever the quota copy was stale. None of them rejects, so none can go unhandled.
    const no = Promise.resolve(false);
    const checkP =
      current?.discipline && role !== ROLE_COUNCIL && role !== ROLE_COUNCIL_CHAIR && !plainChat && kind !== "explore"
        ? Promise.all([checkCommand(request.cwd).catch(() => null), fullCheckCommand(request.cwd).catch(() => null)])
        : null;
    const repoP = current && !plainChat ? projectConfig(request.cwd).catch(() => null) : Promise.resolve(null);
    // Non-interactive opens have no settings, so claudeEnv returns {}: skip the provider read.
    const claudeP = settings ? claudeProviders(paseo) : Promise.resolve(new Set<string>());
    const horsesP = withTools ? runtime.workhorseNames(paseo, current) : Promise.resolve([] as string[]);
    const affectedP = current?.affectedTool && inProject ? wires.affected.wants(gitAsk).catch(() => false) : no;
    const houseP = current?.houseChecks
      ? repoP.then((repo) => wires.house.note({ cwd: request.cwd, role, kind, plainChat, checks: repo?.checks })).catch(() => null)
      : Promise.resolve(null);
    const breakingP = current?.breakingTool && inProject ? wires.breaking.wants(gitAsk).catch(() => false) : no;
    const twiceP = current?.twiceTool && inProject ? wires.twice.wants(gitAsk).catch(() => false) : no;
    // 1.23: the five git-history tools add schema and note tokens on every turn. A folder with fewer
    // than two commits has no history to ask about, and quick or explore tasks keep their tools few,
    // so skip all five there after one cheap read. Only an absolute folder: git with an empty or
    // relative cwd would read the daemon's own directory instead of the project.
    const heavyTools = !!current && (current.provenance || current.rippleTool || current.affectedTool || current.breakingTool || current.twiceTool);
    const historyP =
      heavyTools && inProject && !!request.cwd && isAbsolute(request.cwd) && kind !== "quick" && kind !== "explore"
        ? git(request.cwd, ["rev-list", "--max-count=2", "--count", "HEAD"], { timeout: 5_000 }).then((out) => Number(out.trim()) || 0, () => 0)
        : Promise.resolve(0);
    if (current?.discipline) extra.push(fastlane ? FASTLANE_NOTE : lite ? DISCIPLINE_LITE : DISCIPLINE);
    if (rolePrompt) extra.push(rolePrompt);
    // The project's own "done" command, so every agent in a workspace holds the same bar.
    if (checkP) {
      const [check, full] = await checkP;
      if (check) extra.push(checkNote(check, full));
    }
    // The repo's own rules from .faro/config.json, for every agent that works in it.
    const repo = await repoP;
    if (repo?.rules.length) extra.push(rulesNote(repo.rules));
    const deepRepo = (await historyP) >= 2;
    // Claude Code's context budget: compact earlier and cap single reads (helpers too).
    // The open request names no model: the lane Faro routed it to (every swarm worker has one) says whether it is a Haiku.
    const modelHint = `${request.provider} ${typeof request.metadata?.[ROUTE_META.lane] === "string" ? request.metadata[ROUTE_META.lane] : ""}`;
    const env = { ...((await claudeP).has(request.provider.split("/")[0] ?? request.provider) ? claudeEnv(settings, modelHint, { unattended: worker }) : {}), ...portEnv(request.cwd) };
    const withEnv = Object.keys(env).length > 0;
    if (current?.routeTools && delegated) extra.push(WORKER_NOTE);
    if (withTools) extra.push(mainNote(await horsesP, current?.routeBlocked, current?.autoChecks === true || crew === "orchestrator"));
    if (withTools && crew === "orchestrator") extra.push(ORCHESTRATOR_NOTE);
    if (crew === "solo" && interactive) extra.push(SOLO_NOTE);
    // Claims for everyone who edits in a project: the lead and its subagents alike.
    const withClaims = !!current?.routeTools && !plainChat && (withTools || delegated);
    // 1.13: tools and notes for agents that work in a project (memory, context, ...). Each feature
    // pushes into `more` (tools) and `extra` (static instructions, after everything above).
    const more: AgentToolDefinition[] = [];
    // 1.13 S: `faro_context` for agents that work in a project, while its setting is on.
    if (current?.contextTool && current.routeTools && !plainChat) {
      more.push(contextTool);
    }
    // 1.13 M: `faro_recall` and `faro_note`, for the lead and for delegated threads, while Project memory is on.
    if (withClaims && current?.memory) {
      more.push(...wires.memory.tools());
    }
    // 1.14 C: `faro_why` for agents that work in a project, while Provenance is on.
    if (deepRepo && current?.provenance && current.routeTools && !plainChat) {
      more.push(...wires.provenance.tools());
    }
    // 1.15 C: `faro_ripple` for agents that work in a project, while its setting is on.
    if (deepRepo && current?.rippleTool && current.routeTools && !plainChat) {
      more.push(...wires.ripple.tools());
    }
    // 1.16 B: `faro_affected` for agents in a git project (not plain chats, council seats or read-only helpers), while its setting is on.
    if (deepRepo && (await affectedP)) {
      more.push(...wires.affected.tools());
    }
    // 1.16 D: one note naming the files that broke often here, for agents that change code in a project, while its setting is
    // on. From what is kept only: a repository not read yet gets no note this time and a read starts in the background.
    if (current && current.fragileNote && wires.fragile.wants({ role, kind, plainChat })) {
      const fragile = wires.fragile.note(request.cwd);
      if (fragile) extra.push(fragile);
    }
    // 1.17 D: one line naming the house checks (`checks` in the trusted .faro/config.json) for agents in a git project, while its
    // setting is on. Not for plain chats, council seats or other read-only helpers.
    const house = await houseP;
    if (house) extra.push(house);
    // 1.17 C: `faro_contract_changes` for agents in a git project (not plain chats, council seats or read-only helpers), while its
    // setting is on.
    if (deepRepo && (await breakingP)) {
      more.push(...wires.breaking.tools());
    }
    // 1.18 B: `faro_similar_code` for agents in a git project (not plain chats, council seats or read-only helpers), while its
    // setting is on.
    if (deepRepo && (await twiceP)) {
      more.push(...wires.twice.tools());
    }
    if (extra.length === 0 && !withEnv && more.length === 0) return undefined;
    const faroTools = [...(withTools ? services.tools : []), ...(withClaims ? services.claimToolset : []), ...more];
    return {
      ...request,
      ...(withEnv ? { env: { ...request.env, ...env } } : {}),
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...extra],
      ...(faroTools.length ? { tools: [...request.tools.filter((t) => !t.name.startsWith("faro_")), ...faroTools] } : {}),
    };
  });
}

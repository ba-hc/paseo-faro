/** The agent.open.before prompt: discipline, role, checks, repo rules, tools and notes. */

import { isAbsolute } from "node:path";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { LABEL_ROLE, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROLE_ORCHESTRATOR, ROUTE_META, WORKER_ROLES, crewOf, isOrchestratorAgent } from "../../shared/contracts";
import { portEnv } from "../bootstrap";
import { checkCommand, checkNote, fullCheckCommand } from "../check";
import { contextTool } from "../context-tool";
import { INSPECT_TOOL_NAMES, inspectOps, inspectTool, toolNamed, type InspectTools } from "../inspect-tool";
import { memory, projectOf } from "../memory";
import { DELEGATED_BY, routingTools, type ToolLayer } from "../fleet";
import { gitRevCount } from "../git";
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

/** Project notes (notes, decisions, rules) for the capsule, newest first; the capsule keeps those about its files. */
async function capsuleNotes(cwd: string): Promise<Array<{ text: string; files: string[] }>> {
  const { project } = await projectOf(cwd);
  const records = await memory.records();
  const out: Array<{ text: string; files: string[] }> = [];
  for (let i = records.length - 1; i >= 0 && out.length < 200; i--) {
    const r = records[i]!;
    if (r.project !== project || r.kind === "turn") continue;
    const text = (r.said || r.ask || r.title).trim();
    if (text) out.push({ text, files: r.files });
  }
  return out;
}

/** Filled once the feature wires exist; the open hook only reads it at session-open time. */
export type LateWires = { wires: Wires | null };

export function registerOpenHook(ctx: FaroContext, services: FaroServices, runtime: FaroRuntime, late: LateWires): () => void {
  // 1.25: the batch and orchestrate variants of the routing tools, built once each and only for the agents
  // that get them (Orchestrator leads and isolated orchestrators): a normal lead keeps services.tools.
  const layered = new Map<ToolLayer, ReturnType<typeof routingTools>>();
  const layeredTools = (layer: ToolLayer) => {
    let tools = layered.get(layer);
    if (!tools) {
      tools = routingTools(ctx.valuesOrNull, async (paseo, input) => services.councils.start(paseo, await ctx.valuesOrNull(), input), layer);
      layered.set(layer, tools);
    }
    return tools;
  };
  return ctx.server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const wires = late.wires;
    if (!wires) throw new Error("Faro's feature wires are not ready.");
    // 1.25: the isolated orchestrator (faro_delegate orchestrate: true), by label or by metadata.
    const orchestrator = isOrchestratorAgent(request.metadata, request.labels);
    const role = request.labels?.[LABEL_ROLE] ?? (orchestrator ? ROLE_ORCHESTRATOR : undefined);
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
    // An orchestrator is delegated but no worker: it keeps the routing and claim tools, and gets its
    // role prompt in place of the lead's mainNote. Faro never starts a checks track for it (turn-before
    // skips delegated agents): it runs the checks and reviews itself, in parallel.
    const worker = !orchestrator && (delegated || (!!role && WORKER_ROLES.has(role)));
    // 1.23: Home's mode. Single agent gets no crew tools at all; Orchestrator gets them even when
    // the routing tools are off in settings, and always the checks track.
    const crew = worker || plainChat || orchestrator ? null : (crewOf(request.metadata) ?? crewOf(request.labels));
    // 1.24: Single agent is the plain model with the lite discipline: no crew tools, no project tools,
    // none of their reads (wants(), git rev-list), so it costs nothing over Claude Code on its own.
    const solo = crew === "solo";
    const withTools = orchestrator ? !plainChat : solo ? false : crew === "orchestrator" ? !fastlane : !!current?.routeTools && !worker && !plainChat && !fastlane;
    const layer: ToolLayer | undefined = orchestrator ? "orchestrator" : crew === "orchestrator" ? "lead" : undefined;
    const inProject = !solo && !!current?.routeTools && !plainChat && !fastlane;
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
    const horsesP = withTools && !orchestrator ? runtime.workhorseNames(paseo, current) : Promise.resolve([] as string[]);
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
        ? runtime.commitCount(request.cwd, () => gitRevCount(request.cwd, 2, { timeout: 5_000 }))
        : Promise.resolve(0);
    if (current?.discipline) extra.push(fastlane ? FASTLANE_NOTE : lite || solo ? DISCIPLINE_LITE : DISCIPLINE);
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
    const env = { ...((await claudeP).has(request.provider.split("/")[0] ?? request.provider) ? claudeEnv(settings, modelHint, { unattended: worker || orchestrator, idleMinutes: runtime.idleMinutes(request.agentId, request.reason === "create") }) : {}), ...portEnv(request.cwd) };
    const withEnv = Object.keys(env).length > 0;
    if (current?.routeTools && delegated && !orchestrator) extra.push(WORKER_NOTE);
    // 1.24: whether `faro_inspect` will be there (the same rule as below), so the lead's note names it only then.
    const inspectOn =
      inProject && (!!current?.contextTool || (deepRepo && (!!current?.provenance || !!current?.rippleTool || (await affectedP) || (await breakingP) || (await twiceP))));
    if (withTools && !orchestrator) extra.push(mainNote(await horsesP, current?.routeBlocked, current?.autoChecks === true || crew === "orchestrator", inspectOn));
    if (withTools && crew === "orchestrator") extra.push(ORCHESTRATOR_NOTE);
    if (solo && interactive) extra.push(SOLO_NOTE);
    // Claims for everyone who edits in a project: the lead and its subagents alike.
    const withClaims = !plainChat && (orchestrator || (!!current?.routeTools && (withTools || delegated)));
    // 1.13: tools and notes for agents that work in a project (memory, context, ...). Each feature
    // pushes into `more` (tools) and `extra` (static instructions, after everything above).
    const more: AgentToolDefinition[] = [];
    // 1.24: agents that work in a project (not Single agent, plain chats or fastlane) get one compact
    // `faro_inspect` in place of the six read tools below: the same tool definitions, run through it, so
    // one schema rides on every turn instead of six. Its ops follow the same settings and history rule.
    const inspectable = inProject;
    const inspect: InspectTools = {};
    // 1.13 S: `faro_context` for agents that work in a project, while its setting is on.
    if (!solo && current?.contextTool && current.routeTools && !plainChat) {
      if (inspectable) inspect.context = contextTool;
      else more.push(contextTool);
    }
    // 1.13 M: `faro_recall` and `faro_note`, for the lead and for delegated threads, while Project memory is on.
    if (withClaims && current?.memory) {
      more.push(...wires.memory.tools());
    }
    // 1.14 C: `faro_why` for agents that work in a project, while Provenance is on.
    if (!solo && deepRepo && current?.provenance && current.routeTools && !plainChat) {
      if (inspectable) inspect.why = toolNamed(wires.provenance.tools(), INSPECT_TOOL_NAMES.why);
      else more.push(...wires.provenance.tools());
    }
    // 1.15 C: `faro_ripple` for agents that work in a project, while its setting is on.
    if (!solo && deepRepo && current?.rippleTool && current.routeTools && !plainChat) {
      if (inspectable) inspect.ripple = toolNamed(wires.ripple.tools(), INSPECT_TOOL_NAMES.ripple);
      else more.push(...wires.ripple.tools());
    }
    // 1.16 B: `faro_affected` for agents in a git project (not plain chats, council seats or read-only helpers), while its setting is on.
    if (deepRepo && (await affectedP)) {
      if (inspectable) inspect.affected = toolNamed(wires.affected.tools(), INSPECT_TOOL_NAMES.affected);
      else more.push(...wires.affected.tools());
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
      if (inspectable) inspect.breaking = toolNamed(wires.breaking.tools(), INSPECT_TOOL_NAMES.breaking);
      else more.push(...wires.breaking.tools());
    }
    // 1.18 B: `faro_similar_code` for agents in a git project (not plain chats, council seats or read-only helpers), while its
    // setting is on.
    if (deepRepo && (await twiceP)) {
      if (inspectable) inspect.similar = toolNamed(wires.twice.tools(), INSPECT_TOOL_NAMES.similar);
      else more.push(...wires.twice.tools());
    }
    // 1.24: the capsule rides with `context` (same setting); project notes feed it while Project memory is on.
    const withCapsule = inspectable && !!inspect.context;
    if (inspectable && (withCapsule || inspectOps({ tools: inspect }).length)) {
      more.push(inspectTool({ tools: inspect, capsule: withCapsule, memoryNotes: current?.memory ? capsuleNotes : undefined }));
    }
    if (extra.length === 0 && !withEnv && more.length === 0) return undefined;
    const faroTools = [...(withTools ? (layer ? layeredTools(layer) : services.tools) : []), ...(withClaims ? services.claimToolset : []), ...more];
    return {
      ...request,
      ...(withEnv ? { env: { ...request.env, ...env } } : {}),
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...extra],
      ...(faroTools.length ? { tools: [...request.tools.filter((t) => !t.name.startsWith("faro_")), ...faroTools] } : {}),
    };
  });
}

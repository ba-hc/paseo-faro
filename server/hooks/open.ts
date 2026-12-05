/** The agent.open.before prompt: discipline, role, checks, repo rules, tools and notes. */

import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { LABEL_ROLE, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROLE_ORCHESTRATOR, ROUTE_META, WORKER_ROLES, crewOf, isMainAgent, isOrchestratorAgent } from "../../shared/contracts";
import { portEnv } from "../bootstrap";
import { checkCommand, checkNote, fullCheckCommand } from "../check";
import { contextTool } from "../context-tool";
import { inspectOps, inspectTool, type InspectTools } from "../inspect-tool";
import { memory, projectOf } from "../memory";
import { DELEGATED_BY, routingTools, type ToolLayer } from "../fleet";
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
    // Home's main agent is a lead wherever it runs: in the chats folder or on a quick first message it
    // still plans and hands work out, so it never gets the chat's lite rules or loses its tools.
    const main = isMainAgent(request.metadata);
    const plainChat = !main && inChatsFolder(request.cwd, current);
    const fastlane = !role && !main && !plainChat && !!kind && FASTLANE_KINDS.has(kind);
    const lite = !role && !main && (plainChat || (!!kind && LITE_KINDS.has(kind)));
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
    // 1.21: every read the prompt below needs starts here, at once, and the answers are put in the
    // fixed order after. They used to run one after another: about 150 ms on a cold folder, and a
    // second more whenever the quota copy was stale. None of them rejects, so none can go unhandled.
    const checkP =
      current?.discipline && role !== ROLE_COUNCIL && role !== ROLE_COUNCIL_CHAIR && !plainChat && kind !== "explore"
        ? Promise.all([checkCommand(request.cwd).catch(() => null), fullCheckCommand(request.cwd).catch(() => null)])
        : null;
    const repoP = current && !plainChat ? projectConfig(request.cwd).catch(() => null) : Promise.resolve(null);
    // Non-interactive opens have no settings, so claudeEnv returns {}: skip the provider read.
    const claudeP = settings ? claudeProviders(paseo) : Promise.resolve(new Set<string>());
    const horsesP = withTools && !orchestrator ? runtime.workhorseNames(paseo, current) : Promise.resolve([] as string[]);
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
    // Claude Code's context budget: compact earlier and cap single reads (helpers too).
    // The open request names no model: the lane Faro routed it to (every swarm worker has one) says whether it is a Haiku.
    const modelHint = `${request.provider} ${typeof request.metadata?.[ROUTE_META.lane] === "string" ? request.metadata[ROUTE_META.lane] : ""}`;
    const env = { ...((await claudeP).has(request.provider.split("/")[0] ?? request.provider) ? claudeEnv(settings, modelHint, { unattended: worker || orchestrator, idleMinutes: runtime.idleMinutes(request.agentId, request.reason === "create") }) : {}), ...portEnv(request.cwd) };
    const withEnv = Object.keys(env).length > 0;
    if (current?.routeTools && delegated && !orchestrator) extra.push(WORKER_NOTE);
    // 1.24: whether `faro_inspect` will be there (the same rule as below), so the lead's note names it only then.
    const inspectOn = inProject && !!current?.contextTool;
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

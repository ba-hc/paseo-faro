/**
 * Faro's server contribution: build the context, services and wires, register every RPC and hook,
 * start the timers, and return the cleanup. server/main.ts only re-exports this and mainNote.
 */

import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerArchiveHook } from "../hooks/archive";
import { createArena } from "../hooks/arena";
import { registerLifecycleHooks } from "../hooks/lifecycle";
import { registerOpenHook, type LateWires } from "../hooks/open";
import { registerPermissionHooks } from "../hooks/permission";
import { registerThreadsHook } from "../hooks/threads";
import { registerTurnAfterHook } from "../hooks/turn-after";
import { registerTurnBeforeHooks } from "../hooks/turn-before";
import { registerCoreRpc } from "../rpc/core";
import { registerFeatureRpc } from "../rpc/features";
import { registerFleetRpc } from "../rpc/fleet";
import { registerI18nRpc } from "../rpc/i18n";
import { registerWorkspaceRpc } from "../rpc/workspace";
import { createContext } from "./context";
import { createMaintenance } from "./maintenance";
import { createRuntime } from "./runtime";
import { createServices } from "./services";
import { startTimers } from "./timers";
import { createWires } from "./wires";

export default function contribute(host: PluginServerContext): () => Promise<void> {
  const ctx = createContext(host);
  const services = createServices(ctx);
  const maintenance = createMaintenance(ctx, services);
  const runtime = createRuntime(ctx, services);
  const arena = createArena(ctx, services);
  const late: LateWires = { wires: null };
  const removers: Array<() => void> = [];

  registerCoreRpc(ctx, maintenance, runtime);
  registerFleetRpc(ctx, services);
  registerWorkspaceRpc(ctx, services);
  registerI18nRpc(ctx);
  arena.registerArenaRpc();

  // Registration order is behavior: later open hooks append after this one, and later archive
  // hooks see a thread after Faro's own maps have forgotten it.
  removers.push(...registerLifecycleHooks(ctx, services));
  removers.push(registerOpenHook(ctx, services, runtime, late));
  removers.push(registerThreadsHook(ctx, runtime, arena));
  removers.push(...registerTurnBeforeHooks(ctx, services, runtime));
  removers.push(registerTurnAfterHook(ctx, services, runtime, maintenance, arena, late));
  removers.push(...registerPermissionHooks(ctx, services, late));
  removers.push(registerArchiveHook(ctx, services, runtime, arena));

  const wires = createWires(ctx, services, runtime);
  late.wires = wires;
  registerFeatureRpc(ctx, services, late);

  const stopTimers = startTimers(ctx, services, maintenance, wires);

  return async () => {
    await wires.dispose();
    ctx.releaseLogs();
    ctx.unsubscribeSettings();
    stopTimers();
    await ctx.boot?.stop();
    services.calm.dispose();
    services.interrupts.dispose();
    services.limits.dispose();
    for (const remove of removers) remove();
  };
}

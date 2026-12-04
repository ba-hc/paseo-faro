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
import { insights } from "../insights";
import { invalidateGitCache, setHotCaches } from "../git";
import { resetBlastRadius } from "../blast-radius";
import { resetInterrogate } from "../interrogate";
import { nativeDispose } from "../native";
import { RamGuard } from "../ram-guard";
import { faroState } from "../state";
import { trimSyntaxCache } from "../syntax";
import { track } from "../track";
import { initWasm } from "../wasm";
import { createContext } from "./context";
import { createMaintenance } from "./maintenance";
import { createRuntime } from "./runtime";
import { createServices } from "./services";
import { startTimers } from "./timers";
import { createWires } from "./wires";

/** Writes the Insights counters now, through `flush()` when the module has one. */
async function flushInsights(): Promise<void> {
  const store = insights as unknown as { flush?: () => Promise<void>; timer?: ReturnType<typeof setTimeout> | null; save?: () => Promise<void> };
  if (typeof store.flush === "function") return store.flush();
  // Insights saves on a short timer: write now instead of losing the last second's counts.
  if (store.timer && typeof store.save === "function") {
    clearTimeout(store.timer);
    store.timer = null;
    await store.save();
  }
}

/** How often the RAM guard samples memory once the plugin is up. */
const RAM_CHECK_MS = 30_000;

export default function contribute(host: PluginServerContext): () => Promise<void> {
  // 1.26: activation stays synchronous and light (~1 ms): the wasm module and the RAM guard start on
  // the next turn of the event loop, and an unload before then cancels both. Shiki and the Spanish
  // pack were already lazy (first diff, first Spanish window).
  let disposed = false;
  let guard: RamGuard | null = null;
  const deferred = setImmediate(() => {
    if (disposed) return;
    // 1.24: the clone fingerprints, mutation lexer and token estimate run on faro-core.wasm when it
    // loads; a missing or bad module leaves the JavaScript implementations in place.
    void Promise.resolve()
      .then(() => (disposed ? false : initWasm()))
      .catch((e) => console.error("Faro: wasm:", e));
    guard = startRamGuard(services);
  });
  // 1.25: the hot tree caches (affected, twice, cochange) serve bursts for 2 s; turn ends and allowed
  // edits drop a folder's entries sooner.
  setHotCaches(true);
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
    disposed = true;
    clearImmediate(deferred);
    guard?.dispose();
    guard = null;
    await wires.dispose();
    ctx.releaseLogs();
    ctx.unsubscribeSettings();
    stopTimers();
    await ctx.boot?.stop();
    services.calm.dispose();
    services.interrupts.dispose();
    services.limits.dispose();
    for (const remove of removers) remove();
    // No faro-native process outlives the plugin, and the last second of state reaches the disk.
    nativeDispose();
    setHotCaches(false);
    invalidateGitCache();
    await Promise.all([
      // 1.25: no standby worktree of the pool outlives the plugin.
      services.worktreePool.dispose().catch((error) => console.error("Faro: worktree pool:", error)),
      faroState.dispose().catch((error) => console.error("Faro: state:", error)),
      flushInsights().catch((error) => console.error("Faro: insights:", error)),
    ]);
  };
}

/**
 * 1.26: the RAM guard and its evictors. Soft (over 160 MB): caches that refill on demand. Hard (over
 * 200 MB): the Shiki highlighter even when busy, and the standby worktree pool (later spawns make
 * a fresh worktree, as with the pool off).
 */
function startRamGuard(services: ReturnType<typeof createServices>): RamGuard {
  const guard = new RamGuard();
  guard.registerEvictor("git-cache", () => invalidateGitCache());
  guard.registerEvictor("interrogate", () => resetInterrogate());
  guard.registerEvictor("blast-radius", () => resetBlastRadius());
  guard.registerEvictor("syntax", () => trimSyntaxCache(false));
  guard.registerEvictor("track-flush", () => track.flush?.());
  guard.registerEvictor("syntax-highlighter", () => trimSyntaxCache(true), "hard");
  guard.registerEvictor("worktree-pool", () => services.worktreePool.dispose(), "hard");
  return guard.start(RAM_CHECK_MS);
}

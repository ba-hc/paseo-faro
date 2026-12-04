/**
 * The plugin's request context: the host API, the latest Paseo connection, settings, and the
 * notification and event helpers every RPC and hook shares.
 */

import type { PluginServerContext } from "@getpaseo/plugin/server";
import { faroSettings, type FaroValues } from "../../shared/contracts";
import { pushBody, pushTitle } from "../../shared/push-i18n";
import { BootLink, hostRequire, openBootApi } from "../boot-link";
import { resetDecider } from "../decider";
import { isNight } from "../digest";
import { emit } from "../events";
import { warmFleet } from "../fleet";
import { capture } from "../log";
import { claudeProviders } from "../turns";
import type { PaseoApi } from "../paseo";
import { BOOT_DELAY_MS, BOOT_GRACE_MS, BOOT_RETRY_MS, BOOT_TRIES } from "./constants";
import { faroHomePath } from "./paths";

export type FaroNotification = Parameters<PluginServerContext["notifications"]["send"]>[0];

type SettingsState = Awaited<ReturnType<ReturnType<PluginServerContext["registerSettings"]>["read"]>>;

export type FaroContext = {
  server: PluginServerContext;
  settings: { read(): Promise<SettingsState>; subscribe(listener: () => void): () => void };
  values(): Promise<FaroValues>;
  valuesOrNull(): Promise<FaroValues | null>;
  quietNow(current: FaroValues | null): boolean;
  notify(note: FaroNotification): Promise<void>;
  pushTo(title: string, body: string, key: string, agentId: string | null): Promise<void>;
  fire(event: Parameters<typeof emit>[0]): void;
  lastPaseo(): PaseoApi | null;
  remember(context: unknown): void;
  timerPaseo(): PaseoApi | null;
  warm(paseo: PaseoApi): void;
  onWarm(fn: (paseo: PaseoApi) => void): void;
  boot: BootLink | null;
  faroHome: string;
  releaseLogs(): void;
  unsubscribeSettings(): void;
};

export function createContext(host: PluginServerContext): FaroContext {
  const faroHome = faroHomePath();
  // Timers (schedules, the PR watch, the digest) have no context of their own: they use the API
  // from the latest hook or RPC. Every handler records it, so a daemon restart followed by any
  // activity (a panel poll, an agent opening) wakes them, not only the few that used to.
  let lastPaseo: PaseoApi | null = null;
  // 1.21: the first API (a hook's, or the boot connection's) warms the quotas and the Claude-like providers
  // behind it, so the first agent open or route after a daemon start finds them instead of waiting a second.
  let warmed = false;
  let warmedWith: PaseoApi | null = null;
  const warmers: Array<(paseo: PaseoApi) => void> = [];
  const warm = (paseo: PaseoApi) => {
    if (warmed) return;
    warmed = true;
    warmedWith = paseo;
    warmFleet(paseo);
    void claudeProviders(paseo);
    for (const fn of warmers.splice(0)) {
      try {
        fn(paseo);
      } catch (error) {
        console.error("Faro: warm:", error);
      }
    }
  };
  const onWarm = (fn: (paseo: PaseoApi) => void) => {
    if (warmed && (warmedWith || lastPaseo)) fn((warmedWith ?? lastPaseo)!);
    else warmers.push(fn);
  };
  // 1.21.1: with nothing reaching Faro a few seconds after it loads, the timers get a local connection of
  // their own (server/boot-link.ts), closed once a hook or RPC brings the plugin's API.
  const load = hostRequire();
  const boot = load
    ? new BootLink(() => openBootApi(load), {
        delayMs: BOOT_DELAY_MS,
        retryMs: BOOT_RETRY_MS,
        maxTries: BOOT_TRIES,
        hasPlugin: () => lastPaseo !== null,
        onOpen: warm,
        log: (line) => console.log(line),
      })
    : null;
  /** What the timers run on: the plugin's own API from the latest hook or RPC, else the boot connection. */
  const timerPaseo = () => {
    if (!lastPaseo) return boot?.paseo ?? null;
    // A handler that set the API without going through remember() still retires the boot connection.
    if (boot?.paseo) boot.release(BOOT_GRACE_MS);
    return lastPaseo;
  };
  boot?.start();
  const remember = (context: unknown) => {
    const paseo = (context as { paseo?: PaseoApi } | null | undefined)?.paseo;
    if (!paseo) return;
    if (!lastPaseo) {
      warm(paseo);
      boot?.release(BOOT_GRACE_MS);
    }
    lastPaseo = paseo;
  };
  const wrap =
    (fn: (...args: never[]) => unknown) =>
    (...args: unknown[]) => {
      remember(args[1]);
      return (fn as (...a: unknown[]) => unknown)(...args);
    };
  const server = new Proxy(host, {
    get(target, prop) {
      if (prop === "handle") return (contract: unknown, handler: (...args: never[]) => unknown) => target.handle(contract as never, wrap(handler) as never);
      if (prop === "addHook") return (name: unknown, handler: (...args: never[]) => unknown) => target.addHook(name as never, wrap(handler) as never);
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  // Faro's console lines also go to an in-memory ring that Settings → Diagnostics reads.
  const releaseLogs = capture();

  const registered = server.registerSettings(faroSettings);
  // 1.24: one read per change, not four to seven per turn. The latest state is kept in memory and
  // concurrent readers share one in-flight read; a change drops it (and the decider) at once.
  type State = Awaited<ReturnType<typeof registered.read>>;
  let cached: State | null = null;
  let reading: Promise<State> | null = null;
  let generation = 0;
  const readSettings = (): Promise<State> => {
    if (cached) return Promise.resolve(cached);
    if (reading) return reading;
    const started = generation;
    const p = registered.read().then(
      (state) => {
        // A change that landed while this read was out may have made it stale: keep it for these
        // callers, but don't cache it.
        if (started === generation) cached = state;
        return state;
      },
    );
    reading = p;
    const done = () => {
      if (reading === p) reading = null;
    };
    p.then(done, done);
    return p;
  };
  const settings = {
    read: readSettings,
    subscribe: (listener: () => void) => registered.subscribe(listener) as () => void,
  };
  // A changed decider setting (or a key just configured) is picked up at once, not in 5 minutes.
  const unsubscribeSettings = registered.subscribe(() => {
    cached = null;
    reading = null;
    generation++;
    resetDecider();
  }) as () => void;

  async function values(): Promise<FaroValues> {
    const current = await settings.read();
    if (current.status !== "ready") throw new Error("Faro settings are invalid.");
    return current.values;
  }
  async function valuesOrNull(): Promise<FaroValues | null> {
    try {
      return await values();
    } catch {
      return null;
    }
  }

  /** Paseo 0.18 added plugin notifications; on an older daemon Faro just skips them. */
  async function notify(note: FaroNotification): Promise<void> {
    const notifications = (server as Partial<PluginServerContext>).notifications;
    // Paseo refuses titles over 160 characters and bodies over 500.
    const fit = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
    if (!notifications) return;
    // In the language you picked: Faro's words translate, an agent's stay as written.
    const lang = (await valuesOrNull())?.pushLanguage ?? "en";
    await notifications.send({ ...note, title: fit(pushTitle(lang, note.title), 160), body: fit(pushBody(lang, note.body), 500) });
  }

  /** Night in the user's zone: news that can wait (finishes, threads, arenas) waits for the morning digest. */
  const quietNow = (current: FaroValues | null) => current?.digestQuiet !== false && isNight(Date.now(), current?.timeZone ?? "");

  const pushTo = async (title: string, body: string, key: string, agentId: string | null) => {
    await notify({ title, body, key: key.slice(0, 128), ...(agentId ? { open: { type: "agent" as const, agentId } } : {}) });
  };

  /** Event hooks and the webhook, with the Settings webhook as fallback. */
  const fire = (e: Parameters<typeof emit>[0]) => void valuesOrNull().then((current) => emit(e, current?.webhookUrl || null));

  return {
    server,
    settings: settings as unknown as FaroContext["settings"],
    values,
    valuesOrNull,
    quietNow,
    notify,
    pushTo,
    fire,
    lastPaseo: () => lastPaseo,
    remember,
    timerPaseo,
    warm,
    onWarm,
    boot,
    faroHome,
    releaseLogs,
    unsubscribeSettings,
  };
}

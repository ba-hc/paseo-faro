// 1.21.1 (boot link, not "Does it start?" in boot.ts): Faro's timers no longer wait for the first activity after a daemon restart.
//
// Paseo 0.18 gives a plugin its API (`PaseoApi`) only inside a hook, an RPC or an agent tool, never at
// load. So after a daemon restart, schedules, the PR watch, the digest and Someday harvesting used to wait
// until an app connected or an agent opened or finished a turn. On a host left alone after a reboot, the
// first scheduled run waited for someone.
//
// Now, when nothing has reached Faro a few seconds after it loads, Faro opens its own connection to the
// local daemon, the way the `paseo` CLI does: the daemon's address from its pid file and the local credential
// in Paseo's home, both read through Paseo's own modules (the daemon resolves a plugin's `require` from inside
// Paseo, so nothing is bundled and nothing is duplicated). The timers use it until the first hook or RPC
// brings the plugin's own API, then it closes.
//
// Only the timers use it, never the features that draw cards in a chat: Paseo lets only a plugin's own
// session append plugin timeline items. If anything here fails (an older or newer Paseo laid out differently,
// no credential, a daemon that never says it's ready), Faro logs one line and behaves as before.
import type { PaseoApi } from "@getpaseo/client";

/** The daemon's `require` for a plugin bundle: Paseo's modules first, then Node's, resolved from inside Paseo. */
export type HostRequire = (name: string) => unknown;

/** A connection the timers can use, and how to close it. */
export type BootApi = { paseo: PaseoApi; close: () => Promise<void> };

/** This Paseo can't give Faro a connection of its own: retrying won't help. */
export class BootUnavailable extends Error {}

/** Never `plugin:…`: Paseo reserves those client ids for a plugin's own session. */
export const BOOT_CLIENT_ID = "faro-boot";

type BootClient = { connect(): Promise<void>; close(): Promise<void> };
type ClientNode = { createHostClient(connection: string, config: Record<string, unknown>): BootClient };
type ClientRoot = { createPaseoApi(client: BootClient): PaseoApi };
type DaemonControl = {
  resolvePaseoHome(env: NodeJS.ProcessEnv): string;
  waitForDaemonReady(home: string, options: { timeoutMs: number }): Promise<{ listen: string }>;
  readLocalCredentialForTarget(home: string, target: string): string | null | undefined;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The `require` Paseo hands a plugin bundle, or null where there is none (the tests run Faro as plain ESM). */
export function hostRequire(): HostRequire | null {
  return typeof require === "function" ? (require as HostRequire) : null;
}

/**
 * Opens a local connection like `paseo` CLI commands do. `PASEO_HOME` is the plugin's own daemon home:
 * Paseo sets it for every plugin process, so a second daemon on the same machine is never the one reached.
 */
export async function openBootApi(load: HostRequire | null, env: NodeJS.ProcessEnv = process.env, readyMs = 120_000): Promise<BootApi> {
  let node: ClientNode;
  let root: ClientRoot;
  let control: DaemonControl;
  try {
    if (!load) throw new Error("no host require");
    node = load("@getpaseo/client/node") as ClientNode;
    root = load("@getpaseo/client") as ClientRoot;
    control = load("@getpaseo/server/daemon-control") as DaemonControl;
    const ok =
      typeof node?.createHostClient === "function" &&
      typeof root?.createPaseoApi === "function" &&
      typeof control?.resolvePaseoHome === "function" &&
      typeof control.waitForDaemonReady === "function" &&
      typeof control.readLocalCredentialForTarget === "function";
    if (!ok) throw new Error("Paseo's client modules have a different shape");
  } catch (error) {
    throw new BootUnavailable(message(error));
  }
  const home = control.resolvePaseoHome(env);
  const { listen } = await control.waitForDaemonReady(home, { timeoutMs: readyMs });
  const client = node.createHostClient(listen, {
    clientId: BOOT_CLIENT_ID,
    // What a plugin's own session says it is: no presence, so it never counts as you being at a screen.
    clientType: "cli",
    localCredential: () => control.readLocalCredentialForTarget(home, listen) ?? undefined,
    connectTimeoutMs: 15_000,
    reconnect: { enabled: true },
  });
  try {
    await client.connect();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  let paseo: PaseoApi;
  try {
    paseo = root.createPaseoApi(client);
  } catch (error) {
    // The socket is already connected: a client that can't be wrapped must not stay open.
    await client.close().catch(() => undefined);
    throw error;
  }
  let closed = false;
  return {
    paseo,
    close: async () => {
      if (closed) return;
      closed = true;
      // Disposal must never keep the socket open: close the client whatever it does.
      try {
        await (paseo as { dispose?: () => Promise<void> }).dispose?.();
      } catch {
        // The client below still closes.
      }
      await client.close().catch(() => undefined);
    },
  };
}

export type BootLinkOptions = {
  /** Wait this long after load: an app or agent usually reaches Faro first. */
  delayMs: number;
  /** Then try again this often while it fails. */
  retryMs: number;
  maxTries: number;
  /** Whether a hook or RPC already brought the plugin's own API. */
  hasPlugin: () => boolean;
  onOpen?: (paseo: PaseoApi) => void;
  log?: (line: string) => void;
};

/** When to open the boot connection, retry it, and close it once the plugin's own API arrives. */
export class BootLink {
  private api: BootApi | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private released = false;
  private opening = false;
  private tries = 0;
  private readonly open: () => Promise<BootApi>;
  private readonly opts: BootLinkOptions;

  constructor(open: () => Promise<BootApi>, opts: BootLinkOptions) {
    this.open = open;
    this.opts = opts;
  }

  start(): void {
    // Once only: a second timer would race the first attempt.
    if (this.stopped || this.released || this.timer || this.api || this.opening) return;
    this.schedule(this.opts.delayMs);
  }

  /** The connection for the timers, while it's needed. */
  get paseo(): PaseoApi | null {
    return this.api?.paseo ?? null;
  }

  /** The plugin's own API arrived: stop trying, and close after `graceMs` so a timer run in flight can finish. */
  release(graceMs: number): void {
    this.released = true;
    this.clear();
    const api = this.api;
    this.api = null;
    if (!api) return;
    this.opts.log?.("Faro: timers moved to the plugin's own API.");
    const timer = setTimeout(() => void api.close().catch(() => undefined), graceMs);
    (timer as { unref?: () => void }).unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clear();
    const api = this.api;
    this.api = null;
    await api?.close();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    this.clear();
    this.timer = setTimeout(() => void this.attempt(), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async attempt(): Promise<void> {
    this.timer = null;
    if (this.stopped || this.released || this.opts.hasPlugin() || this.api) return;
    this.tries++;
    this.opening = true;
    try {
      const api = await this.open();
      if (this.stopped || this.released || this.opts.hasPlugin()) {
        await api.close();
        return;
      }
      this.api = api;
      this.opts.log?.("Faro: timers started on a connection of their own, until the first hook.");
      this.opts.onOpen?.(api.paseo);
    } catch (error) {
      if (this.stopped || this.released || this.opts.hasPlugin()) return;
      if (error instanceof BootUnavailable || this.tries >= this.opts.maxTries) {
        this.opts.log?.(`Faro: timers wait for the first activity (${message(error)}).`);
        return;
      }
      this.schedule(this.opts.retryMs);
    } finally {
      this.opening = false;
    }
  }
}

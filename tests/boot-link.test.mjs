import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { BOOT_CLIENT_ID, BootLink, BootUnavailable, hostRequire, openBootApi } = await load("/server/boot-link.ts");

// 1.21.1: the timers' own connection after a daemon restart. Paseo's modules are faked: no daemon.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Paseo's three modules as the daemon would hand them to a plugin's require, recording what Faro asked. */
function fakeHost({ failConnect = false, shape = true } = {}) {
  const seen = { config: null, listen: null, home: null, connected: 0, closed: 0, disposed: 0, readyMs: null };
  const modules = {
    "@getpaseo/client/node": {
      createHostClient(listen, config) {
        seen.listen = listen;
        seen.config = config;
        return {
          async connect() {
            if (failConnect) throw new Error("connect refused");
            seen.connected++;
          },
          async close() {
            seen.closed++;
          },
        };
      },
    },
    "@getpaseo/client": shape ? { createPaseoApi: (client) => ({ client, dispose: async () => void seen.disposed++ }) } : {},
    "@getpaseo/server/daemon-control": {
      resolvePaseoHome: (env) => env.PASEO_HOME ?? "/home/u/.paseo",
      async waitForDaemonReady(home, options) {
        seen.home = home;
        seen.readyMs = options.timeoutMs;
        return { pid: 1, listen: "127.0.0.1:6767" };
      },
      readLocalCredentialForTarget: (home, target) => (home === "/srv/paseo" && target === "127.0.0.1:6767" ? "token" : null),
    },
  };
  const require = (name) => {
    if (!(name in modules)) throw new Error(`Cannot find module '${name}'`);
    return modules[name];
  };
  return { require, seen };
}

// 1. Opens like the CLI: the plugin's own home, the daemon's listen address, the local credential, a non-plugin id.
{
  const { require, seen } = fakeHost();
  const api = await openBootApi(require, { PASEO_HOME: "/srv/paseo" }, 5000);
  assert.equal(seen.home, "/srv/paseo");
  assert.equal(seen.readyMs, 5000);
  assert.equal(seen.listen, "127.0.0.1:6767");
  assert.equal(seen.config.clientId, BOOT_CLIENT_ID);
  assert.ok(!BOOT_CLIENT_ID.startsWith("plugin:"), "Paseo refuses plugin: ids from a socket that isn't the plugin's own");
  assert.equal(seen.config.clientType, "cli");
  assert.equal(await seen.config.localCredential(), "token");
  assert.equal(seen.connected, 1);
  assert.ok(api.paseo);
  await api.close();
  await api.close();
  assert.deepEqual([seen.disposed, seen.closed], [1, 1], "closing twice disposes and closes once");
}

// 2. A failed connect closes the client and throws a retryable error.
{
  const { require, seen } = fakeHost({ failConnect: true });
  await assert.rejects(openBootApi(require, {}, 10), (e) => !(e instanceof BootUnavailable) && /connect refused/.test(e.message));
  assert.equal(seen.closed, 1);
}

// 3. No host require, a missing module or a different shape: unavailable, not worth retrying.
{
  await assert.rejects(openBootApi(null, {}), BootUnavailable);
  await assert.rejects(openBootApi(() => ({}), {}), BootUnavailable);
  await assert.rejects(openBootApi(fakeHost({ shape: false }).require, {}), BootUnavailable);
  await assert.rejects(
    openBootApi((name) => {
      throw new Error(`Cannot find module '${name}'`);
    }, {}),
    BootUnavailable,
  );
  // Tests run Faro as plain ESM, where Paseo's require isn't there.
  assert.equal(hostRequire(), null);
}

/** A BootLink over a scripted opener. */
function link(script, extra = {}) {
  const state = { plugin: false, opened: [], closed: 0, logs: [], tries: 0 };
  const open = async () => {
    const step = script[Math.min(state.tries, script.length - 1)];
    state.tries++;
    if (step instanceof Error) throw step;
    const paseo = { id: state.tries };
    return { paseo, close: async () => void state.closed++ };
  };
  const l = new BootLink(open, {
    delayMs: 5,
    retryMs: 5,
    maxTries: 3,
    hasPlugin: () => state.plugin,
    onOpen: (p) => state.opened.push(p.id),
    log: (line) => state.logs.push(line),
    ...extra,
  });
  return { l, state };
}

// 4. Opens after the delay when nothing reached Faro, then hands over to the plugin's API and closes after the grace.
{
  const { l, state } = link(["ok"]);
  l.start();
  assert.equal(l.paseo, null, "nothing before the delay");
  await sleep(30);
  assert.deepEqual(state.opened, [1]);
  assert.deepEqual(l.paseo, { id: 1 });
  state.plugin = true;
  l.release(10);
  assert.equal(l.paseo, null, "the timers stop using it at once");
  assert.equal(state.closed, 0, "a run in flight can finish");
  await sleep(30);
  assert.equal(state.closed, 1);
  assert.ok(state.logs.some((line) => /plugin's own API/.test(line)));
}

// 5. A hook before the delay: never opens.
{
  const { l, state } = link(["ok"]);
  l.start();
  state.plugin = true;
  await sleep(30);
  assert.equal(state.tries, 0);
  assert.equal(l.paseo, null);
}

// 6. Retries a failing open up to maxTries, then logs once and stops.
{
  const { l, state } = link([new Error("not ready")]);
  l.start();
  await sleep(80);
  assert.equal(state.tries, 3);
  assert.equal(state.logs.filter((line) => /wait for the first activity/.test(line)).length, 1);
  assert.equal(l.paseo, null);
}

// 7. Fails then succeeds: the retry opens it.
{
  const { l, state } = link([new Error("not ready"), "ok"]);
  l.start();
  await sleep(60);
  assert.deepEqual(state.opened, [2]);
  await l.stop();
  assert.equal(state.closed, 1);
}

// 8. Unavailable: no retry.
{
  const { l, state } = link([new BootUnavailable("no host require")]);
  l.start();
  await sleep(40);
  assert.equal(state.tries, 1);
  assert.ok(state.logs[0].includes("no host require"));
}

// 9. The plugin's API arriving while the open is in flight: the new connection is closed, never used.
{
  let resolve;
  const l = new BootLink(() => new Promise((r) => (resolve = r)), { delayMs: 1, retryMs: 1, maxTries: 1, hasPlugin: () => plugin });
  let plugin = false;
  let closed = 0;
  l.start();
  await sleep(15);
  plugin = true;
  resolve({ paseo: {}, close: async () => void closed++ });
  await sleep(5);
  assert.equal(l.paseo, null);
  assert.equal(closed, 1);
}

// 10. Stopped (plugin unloaded) before the delay: never opens.
{
  const { l, state } = link(["ok"]);
  l.start();
  await l.stop();
  await sleep(30);
  assert.equal(state.tries, 0);
}

// 11. The shipped bundle reaches Paseo's require: esbuild's `__require` shim calls the free `require` that the
// daemon's `(function(require) {…})` wrapper supplies, and the module names stay strings, so neither esbuild
// pass tries to bundle them.
{
  const bundle = readFileSync(root + "/server/faro.bundle.js", "utf8");
  assert.match(bundle, /function hostRequire\(\)\{return typeof (__)?require=="function"\?(__)?require:null\}/);
  assert.match(bundle, /typeof require<"u"\?require:/, "the shim falls through to the wrapper's require");
  assert.ok(bundle.includes('"@getpaseo/server/daemon-control"'));
  assert.ok(!/require\("@getpaseo\/client/.test(bundle), "no literal require of the client: Paseo's compile would try to resolve it");
}

console.log("boot-link: ok");

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const B = await load("/shared/boot.ts");
const K = await load("/shared/boot-contracts.ts");
const { parseProjectConfig } = await load("/server/project.ts");
const { configCommands } = await load("/server/check.ts");
const { ES_BOOT } = await load("/client/i18n/boot.ts");

const ESC = "\u001b";
const CRLF = (...lines) => lines.join("\r\n") + "\r\n";

// ── The address a dev server prints ──
{
  // What each one prints when it is up, with colour codes where the tool writes them and Windows line endings.
  const samples = {
    vite: [CRLF("", `  ${ESC}[32m➜${ESC}[39m  ${ESC}[1mLocal${ESC}[22m:   ${ESC}[36mhttp://localhost:${ESC}[1m5173${ESC}[22m/${ESC}[39m`, `  ${ESC}[32m➜${ESC}[39m  ${ESC}[1mNetwork${ESC}[22m: use ${ESC}[1m--host${ESC}[22m to expose`), "localhost", 5173, "/"],
    next: [CRLF("   ▲ Next.js 14.2.3", "   - Local:        http://localhost:3000", "   - Environments: .env.local", "", " ✓ Starting...", " ✓ Ready in 2.1s"), "localhost", 3000, "/"],
    astro: [CRLF(` ${ESC}[42m${ESC}[30m astro ${ESC}[39m${ESC}[49m ${ESC}[32mv4.5.0${ESC}[39m ${ESC}[2mstarted in 41ms${ESC}[22m`, `  ┃ Local    ${ESC}[1m${ESC}[36mhttp://localhost:4321/${ESC}[22m${ESC}[39m`, "  ┃ Network  use --host to expose"), "localhost", 4321, "/"],
    remix: [CRLF("[remix-serve] http://localhost:3000 (http://192.168.1.12:3000)"), "localhost", 3000, "/"],
    nuxt: [CRLF("Nuxt 3.11.2 with Nitro 2.9.6", "", `  ${ESC}[32m➜${ESC}[39m Local:    ${ESC}[36mhttp://localhost:${ESC}[1m3000${ESC}[22m/${ESC}[39m`, "  ➜ Network:  use --host to expose"), "localhost", 3000, "/"],
    cra: [CRLF("Compiled successfully!", "", "You can now view app in the browser.", "", "  Local:            http://localhost:3000", "  On Your Network:  http://192.168.1.5:3000", "", "Note that the development build is not optimized."), "localhost", 3000, "/"],
    django: [CRLF("Watching for file changes with StatReloader", "Performing system checks...", "", "System check identified no issues (0 silenced).", "December 02, 2026 - 10:00:00", "Django version 5.0.4, using settings 'app.settings'", "Starting development server at http://127.0.0.1:8000/", "Quit the server with CTRL-BREAK."), "127.0.0.1", 8000, "/"],
    flask: [CRLF(" * Serving Flask app 'app'", " * Debug mode: on", "WARNING: This is a development server. Do not use it in a production deployment.", " * Running on http://127.0.0.1:5000", "Press CTRL+C to quit"), "127.0.0.1", 5000, "/"],
    uvicorn: [CRLF("INFO:     Will watch for changes in these directories: ['/app']", "INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)"), "127.0.0.1", 8000, "/"],
    rails: [CRLF("=> Booting Puma", "* Min threads: 5, max threads: 5", "* Listening on http://127.0.0.1:3000", "* Listening on http://[::1]:3000", "Use Ctrl-C to stop"), "127.0.0.1", 3000, "/"],
    phoenix: [CRLF("[info] Running MyAppWeb.Endpoint with Bandit 1.5.0 at 127.0.0.1:4000 (http)", "[info] Access MyAppWeb.Endpoint at http://localhost:4000"), "localhost", 4000, "/"],
  };
  for (const [name, [output, host, port, path]] of Object.entries(samples)) {
    assert.deepEqual(B.findAddress(output), { host, port, path }, name);
    // The same through a pipe that cuts it into pieces: only the lines that are finished count, and the whole counts once.
    assert.equal(B.findAddress(output.replace(/\r\n/g, "\n"))?.port, port, `${name} with plain line ends`);
  }
  // The first one printed, whatever the host.
  assert.deepEqual(B.findAddresses(samples.rails[0]).map((a) => `${a.host}:${a.port}`), ["127.0.0.1:3000", "[::1]:3000"]);
  assert.deepEqual(B.findAddress("listening on http://[::1]:5174/app/index.html."), { host: "[::1]", port: 5174, path: "/app/index.html" }, "an address with a path, and the full stop of a sentence is not part of it");
  assert.equal(B.originOf(B.findAddress("http://[::1]:5174/")), "http://[::1]:5174");
  // Not an address of this computer, not http, no port, not a port: nothing.
  assert.equal(B.findAddress("Network: http://192.168.1.5:3000/"), null);
  assert.equal(B.findAddress("Local: https://localhost:3000/"), null);
  assert.equal(B.findAddress("see http://localhost/docs"), null);
  assert.equal(B.findAddress("http://localhost:123456/"), null);
  assert.equal(B.findAddress("http://localhost:0/"), null);
  assert.equal(B.findAddress("http://localhost.evil.com:3000/"), null);
  assert.equal(B.findAddress("http://example.com/?next=http://x"), null);
  // A line that is an error isn't the app listening: it tried to reach something.
  assert.equal(B.findAddress("Error: connect ECONNREFUSED http://127.0.0.1:5432\nconnected to http://localhost:9200\n")?.port, 9200);
  assert.equal(B.findAddress(""), null);
  // `$PORT` in any of its spellings is the number; a word that only starts with it is left alone.
  assert.equal(B.fillPort("a --port $PORT -p ${PORT} $FARO_PORT ${FARO_PORT} $PORTAL $PORT_X", 4001), "a --port 4001 -p 4001 4001 4001 $PORTAL $PORT_X");
  assert.deepEqual([B.usesPort("x $PORT"), B.usesPort("x 3000"), B.usesPort("x $PORTAL")], [true, false, false]);
  assert.deepEqual(B.configuredAddress("http://localhost:$PORT/health", 4001), { host: "localhost", port: 4001, path: "/health" });
  assert.deepEqual(B.configuredAddress("http://127.0.0.1:3000", 4001), { host: "127.0.0.1", port: 3000, path: "/" });
  assert.equal(B.configuredAddress("http://example.com:3000/", 4001), null);
}

// ── Ready ──
{
  assert.ok(B.readyRegex("ready in"));
  assert.ok(B.readyRegex("ready in")?.test("  ✓ Ready in 2.1s"), "the pattern ignores case");
  assert.equal(B.readyRegex("x".repeat(201)), null, "a pattern over 200 characters is rejected");
  assert.ok(B.readyRegex("x".repeat(200)));
  assert.equal(B.readyRegex("(a+)+$"), null, "a repeated repeat is how a regex takes forever on a long line");
  assert.equal(B.readyRegex("(.*)*x"), null);
  assert.equal(B.readyRegex("(unclosed"), null);
  assert.equal(B.readyRegex(""), null);
  assert.equal(B.readyRegex(42), null);
  // Each line is cut to 400 characters before the pattern sees it.
  assert.equal(B.readyMatches(B.readyRegex("needle"), `${"x".repeat(450)}needle`), false);
  assert.equal(B.readyMatches(B.readyRegex("needle"), `${"x".repeat(300)}needle`), true);
  assert.equal(B.readyMatches(B.readyRegex("^listening$"), `noise\r\n${ESC}[32mlistening${ESC}[39m\r\n`), true, "colour codes and CRLF don't get in the way");
  assert.equal(B.PORT_TAKEN.test("Error: listen EADDRINUSE: address already in use :::3000"), true);
  assert.equal(B.PORT_TAKEN.test("OSError: [Errno 98] Address already in use"), true);
  assert.equal(B.PORT_TAKEN.test("Port 3000 is in use, trying another one..."), true);
  assert.equal(B.PORT_TAKEN.test("compiled in 3000 ms"), false);
}

// ── Error lines ──
{
  const node = CRLF(
    "node:internal/modules/cjs/loader:1228",
    "  throw err;",
    "  ^",
    "",
    "Error: Cannot find module './routes/users'",
    "Require stack:",
    "- /srv/app/server.js",
    "    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)",
    "    at Module._load (node:internal/modules/cjs/loader:1051:27)",
    "    at Function.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:174:12) {",
    "  code: 'MODULE_NOT_FOUND',",
    "}",
    "",
    "Node.js v22.1.0",
  );
  assert.deepEqual(B.pickErrors(node), ["Error: Cannot find module './routes/users'", "at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)"], "the error and the first frame of its stack, nothing else");
  const python = CRLF(
    "Traceback (most recent call last):",
    '  File "manage.py", line 22, in <module>',
    "    main()",
    '  File "/app/manage.py", line 18, in main',
    "    execute_from_command_line(sys.argv)",
    "ModuleNotFoundError: No module named 'django'",
  );
  assert.deepEqual(B.pickErrors(python), ["Traceback (most recent call last):", 'File "manage.py", line 22, in <module>', "ModuleNotFoundError: No module named 'django'"]);
  assert.deepEqual(B.pickErrors("panic: runtime error: index out of range [3] with length 3\r\n\r\ngoroutine 1 [running]:\r\nmain.main()\r\n\t/app/main.go:12 +0x1d\r\nexit status 2\r\n"), ["panic: runtime error: index out of range [3] with length 3", "/app/main.go:12 +0x1d"]);
  assert.deepEqual(B.pickErrors("npm ERR! code ELIFECYCLE\nnpm ERR! errno 1\n"), ["npm ERR! code ELIFECYCLE", "npm ERR! errno 1"]);
  assert.deepEqual(B.pickErrors("Failed to compile.\n\n./src/App.js\nSyntaxError: Unexpected token (3:2)\n"), ["Failed to compile.", "SyntaxError: Unexpected token (3:2)"]);
  assert.deepEqual(B.pickErrors("(node:1234) UnhandledPromiseRejectionWarning: boom\nTypeError: x is not a function\n"), ["(node:1234) UnhandledPromiseRejectionWarning: boom", "TypeError: x is not a function"]);
  assert.deepEqual(B.pickErrors(`${ESC}[31mError: red${ESC}[39m\n`), ["Error: red"], "colour codes are gone");
  assert.deepEqual(B.pickErrors("compiled successfully\nlistening on http://localhost:3000\n"), [], "nothing that looks like an error");
  // At most 12, each cut, a line printed twice once, secrets out.
  const many = Array.from({ length: 30 }, (_, i) => `Error: failure number ${i}`).join("\n");
  assert.equal(B.pickErrors(many).length, 12);
  assert.deepEqual(B.pickErrors("Error: same\nError: same\nError: same\n"), ["Error: same"]);
  assert.ok(B.pickErrors(`Error: ${"x".repeat(1000)}`)[0].length <= 300);
  const secret = "sk-" + "ant-" + "abcdefghijklmnopqrstuvwxyz0123";
  const redacted = B.pickErrors(`Error: connect to postgres://admin:hunter2@db.internal/app failed\nError: bad key ${secret}\n`);
  assert.deepEqual(redacted, ["Error: connect to postgres://[credentials]@db.internal/app failed", "Error: bad key [key]"]);
  assert.deepEqual(B.lastLines("a\n\nb\r\nc\n", 2), ["b", "c"]);
  assert.deepEqual(B.lastLines(""), []);
}

// ── Verdicts ──
{
  const page = (path, status, error = null, ms = 12) => ({ path, status, ms, error });
  const facts = (over) => ({ ready: true, exited: false, code: null, seconds: 60, pages: [page("/", 200)], errors: [], portBusy: false, missing: [], ...over });
  const j = (over) => B.judgeBoot(facts(over));
  // It came up and the page answered below 500: a 404 or a redirect is an answer.
  assert.deepEqual([j({}).verdict, j({}).why], ["starts", B.bootWhy.starts]);
  assert.equal(j({ pages: [page("/", 404)] }).verdict, "starts");
  assert.equal(j({ pages: [page("/", 302)] }).verdict, "starts");
  assert.equal(j({ pages: [page("/", 200), page("/api/health", 404)] }).verdict, "starts");
  // 500 or more, or a connection that closed after it was ready: the page fails.
  assert.deepEqual([j({ pages: [page("/", 500)] }).verdict, j({ pages: [page("/", 500)] }).why], ["page-fails", B.bootWhy.pageFails]);
  assert.equal(j({ pages: [page("/", 503)] }).verdict, "page-fails");
  assert.equal(j({ pages: [page("/", null, "reset")] }).verdict, "page-fails");
  assert.equal(j({ pages: [page("/", null, "refused")] }).verdict, "page-fails", "it said it was ready and then nothing listened");
  assert.equal(j({ pages: [page("/", 200), page("/api", 500)] }).verdict, "page-fails", "one page that fails is enough");
  // No answer in time says nothing about whether the page fails.
  assert.deepEqual([j({ pages: [page("/", null, "timeout")] }).verdict, j({ pages: [page("/", null, "timeout")] }).why], ["inconclusive", B.bootWhy.pageSlow]);
  assert.equal(j({ pages: [page("/", null, "timeout"), page("/b", 200)] }).verdict, "starts");
  // Not ready: it stopped, or it never said.
  assert.deepEqual(j({ ready: false, exited: true, code: 1, pages: [] }), { verdict: "no-start", why: B.bootWhy.exited, vars: { code: 1 } });
  assert.deepEqual(j({ ready: false, exited: true, code: null, pages: [] }), { verdict: "no-start", why: B.bootWhy.exitedNoCode, vars: {} });
  assert.deepEqual(j({ ready: false, pages: [], seconds: 45 }), { verdict: "no-start", why: B.bootWhy.noSignal, vars: { secs: 45 } });
  // Couldn't tell: the copy, not the change, may be why.
  assert.deepEqual(j({ ready: false, exited: true, code: 1, pages: [], portBusy: true }), { verdict: "inconclusive", why: B.bootWhy.portTaken, vars: {} });
  assert.deepEqual(j({ ready: false, exited: true, code: 1, pages: [], missing: [".env.local", ".env"] }), { verdict: "inconclusive", why: B.bootWhy.missingEnv, vars: { files: ".env.local, .env" } });
  assert.equal(j({ ready: false, pages: [], missing: ["a", "b", "c", "d", "e"] }).vars.files, "a, b, c and 2 more");
  assert.equal(j({ ready: false, exited: true, code: 0, pages: [] }).verdict, "inconclusive", "a command that ends by itself is not a server");
  assert.equal(j({ ready: false, exited: true, code: 0, pages: [], errors: ["Error: x"] }).verdict, "no-start", "...unless it printed an error");
  assert.equal(j({ pages: [page("/", 200)], missing: [".env.local"] }).verdict, "starts", "a file it didn't have mattered nothing when it came up");
  // The sentences with `{name}` fill in.
  assert.equal(B.fill(B.bootWhy.exited, { code: 2 }), "It stopped before it was ready (exit code 2).");
  assert.equal(B.fill(B.bootWhy.noSignal, { secs: 60 }), "It never said it was listening in 60 seconds. If it listens somewhere else, set url and ready under boot in .faro/config.json.");
  assert.equal(B.fill("{a} and {b}", { a: 1 }), "1 and {b}");
  // Titles, and what is said about the base.
  assert.deepEqual(Object.values(B.bootTitles), ["Starts", "Starts, but the page fails", "Doesn't start", "Couldn't tell"]);
  assert.equal(B.baseTitle("starts"), "It started before this change");
  assert.equal(B.baseTitle("page-fails"), "It started before this change");
  assert.equal(B.baseTitle("no-start"), "It didn't start before either");
  assert.equal(B.baseTitle("inconclusive"), B.baseTitles.unknown);

  // One line for Checked by Faro.
  const base = { command: "pnpm dev", why: B.bootWhy.exited, vars: { code: 1 }, secs: 4, pages: [], base: null };
  assert.equal(B.bootSummary({ ...base, verdict: "starts", why: B.bootWhy.starts, vars: {}, pages: [page("/", 200), page("/api/health", 404)] }), "Starts: `pnpm dev` came up in 4 s and / answered 200, /api/health answered 404.");
  assert.equal(B.bootSummary({ ...base, verdict: "no-start" }), "Doesn't start: It stopped before it was ready (exit code 1).");
  assert.equal(B.bootSummary({ ...base, verdict: "no-start", base: { verdict: "starts", commit: "abc" } }), "Doesn't start: It stopped before it was ready (exit code 1). It started before this change.");
  assert.equal(B.bootSummary({ ...base, verdict: "no-start", base: { verdict: "no-start", commit: "abc" } }), "Doesn't start: It stopped before it was ready (exit code 1). It didn't start before either.");
  assert.equal(B.bootSummary({ ...base, verdict: "page-fails", why: B.bootWhy.pageFails, vars: {}, pages: [page("/", 200), page("/boom", 500)] }), "Starts, but the page fails: It came up, but a page failed. /boom answered 500.");
  assert.equal(B.bootSummary({ ...base, verdict: "inconclusive", why: B.bootWhy.portTaken, vars: {} }), "Couldn't tell: The port it wanted is already taken, so Faro can't tell.");

  // What Tell the agent sends.
  const tell = (over) => B.bootTellText({ ...base, verdict: "no-start", lines: ["Error: Cannot find module './x'", "at load (a.js:1:1)"], ...over });
  const text = tell({ base: { verdict: "starts", commit: "abc123" } });
  assert.match(text, /^Faro started your app with `pnpm dev` from a copy of your files and it didn't start: It stopped before it was ready \(exit code 1\)\./);
  assert.match(text, /```text\nError: Cannot find module '\.\/x'\nat load \(a\.js:1:1\)\n```/);
  assert.match(text, /It started before this change \(the base, abc123\), so something in the change broke it\./);
  assert.match(text, /worktree\.copyFiles/);
  assert.match(text, /quote the first lines it prints\.$/);
  assert.match(tell({ base: { verdict: "no-start", commit: "abc123" } }), /It didn't start on the base \(abc123\) either, so the cause may not be this change\./);
  assert.doesNotMatch(tell({}), /base/i, "no base, nothing said about it");
  assert.match(tell({ verdict: "page-fails", why: B.bootWhy.pageFails, vars: {}, lines: [], pages: [page("/", 200), page("/api", 500)] }), /it came up but a page failed: It came up, but a page failed\.\nAsked for \/api answered 500\.\n/);
  assert.equal(tell({ verdict: "starts" }), null);
  assert.equal(tell({ verdict: "inconclusive" }), null);
  assert.ok(B.bootTellText({ ...base, verdict: "no-start", lines: Array.from({ length: 40 }, (_, i) => `Error: ${i}`) }).split("\n").length < 24, "a long list is cut");
}

// ── The config's `boot` ──
{
  const boot = (raw) => parseProjectConfig(JSON.stringify({ boot: raw }));
  // Only `command` is required.
  assert.deepEqual(boot({ command: "pnpm dev" }).boot, { command: "pnpm dev", url: null, ready: null, seconds: 60, paths: [] });
  assert.deepEqual(boot({ command: " pnpm dev ", url: "http://localhost:$PORT/", ready: "ready in", seconds: 90, paths: ["/", "/api/health"] }).boot, { command: "pnpm dev", url: "http://localhost:$PORT/", ready: "ready in", seconds: 90, paths: ["/", "/api/health"] });
  assert.equal(boot({}).boot, null);
  assert.equal(boot({ url: "http://localhost:3000/" }).boot, null, "no command, no boot");
  assert.equal(parseProjectConfig("{}").boot, null);
  assert.equal(boot("pnpm dev").boot, null);
  assert.equal(boot(["pnpm dev"]).boot, null);
  // Seconds are 10 to 180, 60 when it isn't a number.
  for (const [given, want] of [[10, 10], [180, 180], [45, 45], [5, 10], [0, 10], [-3, 10], [500, 180], [30.6, 31], ["soon", 60], ["90", 60], [null, 60], [Number.NaN, 60], [true, 60]]) {
    assert.equal(boot({ command: "pnpm dev", seconds: given }).boot.seconds, want, `seconds: ${JSON.stringify(given)}`);
  }
  // An address that isn't on this computer is refused, and so is the whole setting: not mended, not run.
  for (const url of ["http://example.com/", "https://localhost:3000/", "http://localhost.evil.com:3000/", "http://localhost@evil.com/", "http://localhost:3000@evil.com/", "http://127.0.0.2:3000/", "http://0.0.0.0:3000/", "http://[::2]:3000/", "http://192.168.1.5:3000/", "http://localhost:3000?x=1", "localhost:3000", "http://localhost:abc/", `http://localhost:3000/${"a".repeat(300)}`, 42, {}]) {
    const cfg = boot({ command: "pnpm dev", url });
    assert.equal(cfg.boot, null, `refused: ${JSON.stringify(url)}`);
    assert.deepEqual(cfg.refused, ["boot.url"]);
  }
  for (const url of ["http://localhost:3000", "http://localhost/", "http://LOCALHOST:3000/x", "http://127.0.0.1:$PORT", "http://127.0.0.1:${PORT}/x?y=1", "http://[::1]:$FARO_PORT/", "http://localhost:${FARO_PORT}"]) assert.ok(boot({ command: "pnpm dev", url }).boot, `allowed: ${url}`);
  // More than three paths: the first three. Something that isn't a path is left out.
  assert.deepEqual(boot({ command: "x", paths: ["/a", "/b", "/c", "/d", "/e"] }).boot.paths, ["/a", "/b", "/c"]);
  assert.deepEqual(boot({ command: "x", paths: ["a", "/ok", "http://localhost:3000/x", "/has space", 7, "/" + "a".repeat(250), " /trim "] }).boot.paths, ["/ok", "/trim"]);
  assert.deepEqual(boot({ command: "x", paths: "/" }).boot.paths, []);
  // `ready` is a short pattern.
  assert.equal(boot({ command: "x", ready: "x".repeat(201) }).boot, null);
  assert.deepEqual(boot({ command: "x", ready: "x".repeat(201) }).refused, ["boot.ready"]);
  assert.equal(boot({ command: "x", ready: "(a+)+$" }).boot, null);
  assert.equal(boot({ command: "x", ready: "(" }).boot, null);
  // A command is one safe line, short enough to leave room for the redirect Faro adds.
  assert.deepEqual(boot({ command: "echo `id`" }).refused, ["boot.command"]);
  assert.equal(boot({ command: "pnpm dev\nrm -rf /" }).boot, null);
  assert.equal(boot({ command: "x".repeat(301) }).boot, null);
  assert.deepEqual(boot({ command: "x".repeat(301) }).refused, ["boot.command"]);
  assert.equal(boot({ command: "x".repeat(300) }).boot.command.length, 300);
  // The trust card lists it with everything else that would run.
  assert.deepEqual(configCommands(boot({ command: "pnpm dev" })), ["boot: pnpm dev"]);
  assert.deepEqual(configCommands(boot({ command: "pnpm dev", url: "http://localhost:$PORT/" })), ["boot: pnpm dev (asks http://localhost:$PORT/)"]);
  assert.deepEqual(configCommands(parseProjectConfig("{}")), []);
}

// ── Finding the command in the repo's own files ──
{
  const pkg = (scripts, more = {}) => JSON.stringify({ name: "app", scripts, ...more });
  const d = (f) => B.detectBoot(f);
  // The `dev` script is preferred, then `start`, through the lockfile's package manager.
  assert.deepEqual(d({ packageJson: pkg({ dev: "vite", start: "node server.js" }), lockfiles: ["pnpm-lock.yaml"] }), { command: "pnpm dev", url: null, ready: null, seconds: 60, paths: [], source: "package.json: dev script" });
  assert.equal(d({ packageJson: pkg({ dev: "vite" }), lockfiles: ["yarn.lock"] }).command, "yarn dev");
  assert.equal(d({ packageJson: pkg({ dev: "vite" }), lockfiles: ["bun.lockb"] }).command, "bun run dev");
  assert.equal(d({ packageJson: pkg({ dev: "vite" }), lockfiles: ["bun.lock"] }).command, "bun run dev");
  assert.equal(d({ packageJson: pkg({ dev: "vite" }), lockfiles: [] }).command, "npm run dev");
  assert.equal(d({ packageJson: pkg({ dev: "vite" }) }).command, "npm run dev");
  assert.deepEqual(d({ packageJson: pkg({ start: "node server.js", build: "tsc" }), lockfiles: [] }), { command: "npm run start", url: null, ready: null, seconds: 60, paths: [], source: "package.json: start script" });
  assert.equal(d({ packageJson: pkg({ start: "node server.js" }), lockfiles: ["pnpm-lock.yaml"] }).command, "pnpm start");
  assert.equal(d({ packageJson: pkg({ dev: "vite" }, { packageManager: "pnpm@9.1.0" }), lockfiles: ["yarn.lock"] }).command, "pnpm dev", "what package.json declares beats a lockfile");
  assert.equal(d({ packageJson: pkg({ dev: "vite" }, { packageManager: "deno@1" }), lockfiles: ["yarn.lock"] }).command, "yarn dev");
  assert.equal(d({ packageJson: pkg({ dev: "echo no dev server", start: "node s.js" }) }).command, "npm run start", "a placeholder script isn't a server");
  assert.equal(d({ packageJson: pkg({ dev: "", start: "exit 1" }) }), null);
  assert.equal(d({ packageJson: pkg({ test: "vitest", build: "tsc" }) }), null);
  assert.equal(d({ packageJson: pkg({}) }), null);
  assert.equal(d({ packageJson: "{ not json" }), null);
  assert.equal(d({ packageJson: "[]" }), null);
  assert.equal(d({}), null);
  assert.equal(d({ packageJson: JSON.stringify({ scripts: { dev: 3 } }) }), null);
  // Django, with the port in it for Faro to fill in; its own Python when the folder has one.
  assert.deepEqual(d({ managePy: true }), { command: "python manage.py runserver 127.0.0.1:$PORT", url: null, ready: null, seconds: 60, paths: [], source: "manage.py: Django" });
  assert.equal(d({ managePy: true, python: ".venv/bin/python" }).command, ".venv/bin/python manage.py runserver 127.0.0.1:$PORT");
  assert.equal(d({ managePy: true, packageJson: pkg({ dev: "tailwindcss --watch" }) }).source, "manage.py: Django", "a Django project's package.json is its assets");
  // Nothing else is detected.
  assert.equal(d({ lockfiles: ["pnpm-lock.yaml"] }), null);
}

// ── Contracts ──
{
  assert.deepEqual([K.bootState.name, K.bootRun.name, K.bootStop.name, K.bootTell.name], ["faro.boot.state", "faro.boot.run", "faro.boot.stop", "faro.boot.tell"]);
  assert.equal(K.bootRun.input.safeParse({ cwd: "/r" }).success, true);
  assert.equal("command" in K.bootRun.input.parse({ cwd: "/r", command: "rm -rf /", url: "http://evil.com/" }), false, "a command and an address are never taken from a client");
  assert.equal(K.bootTell.input.safeParse({ cwd: "/r", agentId: "A" }).success, true);
  assert.equal(K.bootTell.input.safeParse({ cwd: "/r" }).success, false);
  const rec = { at: "2026-12-01T10:00:00.000Z", command: "pnpm dev", source: "package.json: dev script", seconds: 60, verdict: "no-start", why: B.bootWhy.exited, vars: { code: 1 }, secs: 3, readyBy: null, url: null, pages: [], lines: ["Error: x"], code: 1, left: false, base: { commit: "abc", verdict: "starts", why: B.bootWhy.starts, vars: {}, secs: 2, lines: [] }, baseWhy: null, tree: null, canTell: true };
  assert.equal(K.bootRecord.safeParse(rec).success, true);
  assert.equal(K.bootRecord.safeParse({ ...rec, verdict: "great" }).success, false);
  assert.equal(K.bootRecord.safeParse({ ...rec, lines: Array.from({ length: 13 }, () => "x") }).success, false, "at most 12 lines are kept");
  assert.equal(K.bootRecord.safeParse({ ...rec, pages: Array.from({ length: 4 }, () => ({ path: "/", status: 200, ms: 1, error: null })) }).success, false, "at most 3 pages");
  assert.equal(K.bootRecord.safeParse({ ...rec, pages: [{ path: "/", status: 200, ms: 1, error: "exploded" }] }).success, false);
}

// ── Spanish for every sentence it says ──
{
  const sentences = new Set([...Object.values(B.bootWhy), ...Object.values(B.bootTitles), ...Object.values(B.baseTitles)]);
  const server = await readFile(join(root, "server", "boot.ts"), "utf8");
  for (const m of server.matchAll(/message: "([^"$]+)"/g)) sentences.add(m[1]);
  const { LabGate } = await load("/server/lab.ts");
  const gate = new LabGate(2);
  gate.acquire("/a");
  sentences.add(gate.acquire("/a"));
  gate.acquire("/b");
  sentences.add(gate.acquire("/c"));
  const missing = [...sentences].filter((x) => x && !(x in ES_BOOT));
  assert.deepEqual(missing, [], "sentences with no Spanish");
  assert.ok(sentences.size > 28, `${sentences.size} sentences checked`);
  for (const [en, es] of Object.entries(ES_BOOT)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
  // The client's own strings are in it, too: every t("…") of client/boot.tsx.
  const client = await readFile(join(root, "client", "boot.tsx"), "utf8");
  const own = [...client.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(own.length > 20, `${own.length} strings in the client`);
  assert.deepEqual(own.filter((x) => !(x in ES_BOOT)), [], "client strings with no Spanish");
}

// ── On a real repository ──
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("boot: git not installed, git sections skipped");
  process.exit(0);
}

const Lab = await load("/server/lab.ts");
const Run = await load("/server/lab-run.ts");
const Boot = await load("/server/boot.ts");
const { trustRepo } = await load("/server/trust.ts");

const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const head = (repo) => git(repo, "rev-parse", "HEAD");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const listening = (port) => {
  const one = (host) =>
    new Promise((done) => {
      const socket = connect({ host, port });
      socket.setTimeout(500, () => (socket.destroy(), done(false)));
      socket.once("connect", () => (socket.destroy(), done(true)));
      socket.once("error", () => done(false));
    });
  return Promise.all([one("127.0.0.1"), one("::1")]).then(([a, b]) => a || b);
};
const readJson = async (file) => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
};
const labCopies = async (repo) => {
  const out = [];
  for (const name of await readdir(tmpdir())) {
    if (!/^faro-lab-[0-9a-f]{12}\.json$/.test(name)) continue;
    try {
      if (JSON.parse(await readFile(join(tmpdir(), name), "utf8")).repo.toLowerCase().replace(/\\/g, "/") === repo.toLowerCase().replace(/\\/g, "/")) out.push(name);
    } catch {
      // Another run's manifest, gone as we read it.
    }
  }
  return out;
};
const bootLogs = async () => (await readdir(tmpdir())).filter((n) => /^faro-boot-[0-9a-f]{12}\.log$/.test(n));
/** What a user would notice if the run touched their repo. */
const fingerprint = (repo) => ({ head: head(repo), status: git(repo, "status", "--porcelain=v1", "-uall"), staged: git(repo, "ls-files", "-s"), diff: git(repo, "diff"), stash: git(repo, "stash", "list"), worktrees: git(repo, "worktree", "list"), refs: git(repo, "for-each-ref") });

/**
 * The "app": a tiny node HTTP server on PORT. `/` answers 200, `/missing` 404, `/boom` 500 (and prints what failed),
 * `/reset` closes the connection, `/slow` never answers, `/redirect` sends you to another host. Its pid, port and what
 * it was given go to `info`, which is how the tests know what ran.
 */
const app = ({ info, print = true, listenAfter = 0, rootStatus = 200, extra = "", ready = "ready at http://localhost:" } = {}) => `
const fs = require("fs");
const http = require("http");
const port = Number(process.env.PORT);
${info ? `fs.writeFileSync(${JSON.stringify(info)}, JSON.stringify({ pid: process.pid, port, env: { PORT: process.env.PORT, FARO_PORT: process.env.FARO_PORT, HOST: process.env.HOST, BROWSER: process.env.BROWSER, NO_COLOR: process.env.NO_COLOR, CI: process.env.CI === undefined ? null : process.env.CI }, envLocal: fs.existsSync(".env.local"), cwd: process.cwd() }));` : ""}
${extra}
const server = http.createServer((req, res) => {
  if (req.url === "/reset") return req.socket.destroy();
  if (req.url === "/slow") return;
  if (req.url === "/redirect") { res.statusCode = 302; res.setHeader("location", "http://example.com/"); return res.end(); }
  if (req.url === "/boom") { console.error("Error: render failed for /boom"); res.statusCode = 500; return res.end("boom"); }
  res.statusCode = req.url === "/missing" ? 404 : req.url === "/" ? ${rootStatus} : 200;
  res.end("ok");
});
setTimeout(() => server.listen(port, "127.0.0.1", () => { ${print ? `console.log(${JSON.stringify(ready)} + port + "/");` : ""} }), ${listenAfter});
`;
/** The same server, with a launcher around it that is the process the shell starts: the app is its child. */
const LAUNCH = (info) => `const { spawn } = require("child_process");\nrequire("fs").writeFileSync(${JSON.stringify(info)}, String(process.pid));\nspawn(process.execPath, ["server.js"], { stdio: "inherit" });\nsetInterval(() => {}, 1000);\n`;
const HANG = (info) => `require("fs").writeFileSync(${JSON.stringify(info)}, JSON.stringify({ pid: process.pid }));\nsetInterval(() => {}, 1000);\n`;
const THROWS = 'require("./routes/not-there");\n';

/** A repo with `files` committed on `main`. `.env*` files are ignored, the way a real one has them. */
async function makeRepo(files, { branch = "main" } = {}) {
  const repo = await tmp("faro-boot-");
  git(repo, "init", "-q", "-b", branch);
  await put(repo, ".gitignore", ".env*\nnode_modules/\n");
  for (const [rel, body] of Object.entries(files)) await put(repo, rel, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  return repo;
}
/** What breaks it, committed on a branch off `main`. */
async function breakIt(repo, files) {
  git(repo, "checkout", "-q", "-b", "feature");
  for (const [rel, body] of Object.entries(files)) await put(repo, rel, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "the change");
}
const setupOf = (over = {}) => ({ command: "node server.js", url: null, ready: null, seconds: 30, paths: [], source: "test", ...over });
const go = (repo, over = {}, ctx = {}) => Boot.bootWith({ cwd: repo, setup: setupOf(over), ...ctx });
const noLeft = async (info) => {
  const i = await readJson(info);
  assert.ok(i, "the app wrote its info");
  await waitFor("the app to be gone", () => !alive(i.pid), 10_000);
  if (i.port) assert.equal(await listening(i.port), false, "nothing listens on its port");
  return i;
};

process.env.CI = "1";
const sections = [];
const logsBefore = (await bootLogs()).length;

// It starts; the check sees what the app sees. Then a change that breaks it at boot, so it doesn't start, and it started before.
sections.push((async () => {
  const info = join(await tmp("faro-boot-info-"), "good.json");
  const repo = await makeRepo({ "server.js": app({ info }), ".env.local": "TOKEN=abc\n" });
  const before = fingerprint(repo);
  const steps = [];
  const good = await go(repo, { paths: ["/"] }, { step: (code, detail, base) => steps.push(`${base ? "base:" : ""}${code}${detail ? ` ${detail}` : ""}`) });
  assert.deepEqual([good.verdict, good.why, good.readyBy, good.code, good.left, good.base, good.baseWhy], ["starts", B.bootWhy.starts, "url", null, false, null, null]);
  assert.deepEqual(good.pages.map((p) => [p.path, p.status, p.error]), [["/", 200, null]]);
  assert.ok(good.pages[0].ms >= 0 && good.secs >= 1);
  assert.match(good.url, /^http:\/\/localhost:\d+$/, "the address it printed");
  assert.equal(good.tree, await Lab.treeOf(repo), "the id of the files it ran on is the id of your folder");
  assert.deepEqual(steps.slice(0, 3).map((s) => s.replace(/\d{4,5}/, "N")), ["copy", "start", "wait http://127.0.0.1:N"]);
  assert.equal(steps.at(-1), "ask /");
  // What the app was given.
  const seen = await noLeft(info);
  assert.equal(seen.env.PORT, String(seen.port));
  assert.equal(seen.env.FARO_PORT, String(seen.port));
  assert.deepEqual([seen.env.HOST, seen.env.BROWSER, seen.env.NO_COLOR, seen.env.CI], ["127.0.0.1", "none", "1", null], "CI is unset, though this run has it set");
  assert.ok(seen.port > 1024);
  assert.equal(seen.cwd.includes("faro-lab-"), true, "it ran in a copy");
  assert.equal(seen.envLocal, false, "the copy has no .env file unless the repo lists it");
  assert.deepEqual(fingerprint(repo), before, "your folder is as you left it");
  assert.equal((await labCopies(repo)).length, 0, "the copy is removed");

  // The change breaks it at boot: a require that only runs when the app starts.
  await breakIt(repo, { "server.js": THROWS });
  const broken = await go(repo, {}, { step: (code, detail, base) => steps.push(`${base ? "base:" : ""}${code}`) });
  assert.deepEqual([broken.verdict, broken.why, broken.vars, broken.code, broken.readyBy, broken.pages], ["no-start", B.bootWhy.exited, { code: 1 }, 1, null, []]);
  assert.ok(broken.lines.some((l) => /Cannot find module '\.\/routes\/not-there'/.test(l)), broken.lines.join("\n"));
  assert.ok(broken.lines.length <= 12);
  assert.ok(broken.lines.every((l) => !l.includes("faro-lab-")), "where Faro put the copy isn't in what it says");
  assert.ok(broken.lines.some((l) => l.startsWith("at ")), "the first frame of the stack");
  assert.deepEqual([broken.base.verdict, broken.base.commit, broken.baseWhy], ["starts", git(repo, "rev-parse", "main").slice(0, 12), null], "it started before this change");
  assert.equal(B.baseTitle(broken.base.verdict), "It started before this change");
  assert.ok(steps.includes("base:copy") && steps.includes("base:ask"), steps.join(", "));
  assert.equal((await labCopies(repo)).length, 0, "both copies are removed");
  assert.deepEqual(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  assert.equal(git(repo, "status", "--porcelain"), "");

  // The same change not committed yet: the base is the last commit.
  const loose = await makeRepo({ "server.js": app() });
  await put(loose, "server.js", THROWS);
  const edited = await go(loose);
  assert.deepEqual([edited.verdict, edited.base?.verdict, edited.base?.commit], ["no-start", "starts", head(loose).slice(0, 12)], "an edit in your folder counts, committed or not");
  assert.equal(git(loose, "status", "--porcelain"), "M server.js", "and it is still only an edit");

  // Nothing changed since the branch forked: the base would only say the same.
  const unchanged = await makeRepo({ "server.js": THROWS });
  const same = await go(unchanged);
  assert.deepEqual([same.verdict, same.base, same.baseWhy], ["no-start", null, B.bootWhy.unchanged]);
})());

// A page that answers 500: it starts, but the page fails (no base: it did start). 404 and a redirect are answers, never followed.
sections.push((async () => {
  const repo = await makeRepo({ "server.js": app({ rootStatus: 500 }) });
  const r = await go(repo, { paths: ["/"] });
  assert.deepEqual([r.verdict, r.why, r.base, r.baseWhy], ["page-fails", B.bootWhy.pageFails, null, null]);
  assert.deepEqual(r.pages.map((p) => [p.path, p.status, p.error]), [["/", 500, null]]);
  assert.equal((await labCopies(repo)).length, 0);

  const boom = await go(repo, { paths: ["/", "/boom", "/missing"] });
  assert.deepEqual(boom.pages.map((p) => [p.path, p.status]), [["/", 500], ["/boom", 500], ["/missing", 404]]);
  assert.ok(boom.lines.some((l) => /render failed for \/boom/.test(l)), `what the request made it print: ${boom.lines.join(" | ")}`);

  const fine = await go(repo, { paths: ["/missing", "/redirect", "/other"] });
  assert.deepEqual([fine.verdict, fine.pages.map((p) => p.status)], ["starts", [404, 302, 200]], "a 404 and a redirect are answers; the redirect isn't followed");
  assert.equal(await go(repo, { paths: ["/reset"] }).then((x) => [x.verdict, x.pages[0].status, x.pages[0].error]).then((x) => x.join()), "page-fails,,reset", "a connection that closes after it was ready");
})());

// Ready by the port, with no address printed; and by a configured pattern; with a configured address and several pages.
sections.push((async () => {
  const quiet = await makeRepo({ "server.js": app({ print: false }) });
  const byPort = await go(quiet);
  assert.deepEqual([byPort.verdict, byPort.readyBy], ["starts", "port"]);
  assert.match(byPort.url, /^http:\/\/127\.0\.0\.1:\d+$/);

  const loud = await makeRepo({ "server.js": app({ ready: "BOOTED " }) });
  const byPattern = await go(loud, { ready: "booted \\d+" });
  assert.deepEqual([byPattern.verdict, byPattern.readyBy], ["starts", "pattern"]);

  const paths = await makeRepo({ "server.js": app({ print: false }) });
  const configured = await go(paths, { url: "http://127.0.0.1:$PORT/", paths: ["/", "/missing", "/api/health"] });
  assert.deepEqual([configured.verdict, configured.pages.map((p) => `${p.path} ${p.status}`)], ["starts", ["/ 200", "/missing 404", "/api/health 200"]]);
  assert.match(configured.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  // Only the configured address counts: the server prints another one (a proxy's, on a port nothing holds) first.
  const proxy = await makeRepo({ "server.js": app({ extra: 'console.log("proxy at http://localhost:1/");' }) });
  const other = await go(proxy, { url: "http://localhost:$PORT/" });
  assert.equal(other.verdict, "starts");
  assert.match(other.url, /^http:\/\/localhost:\d{4,5}$/, "the app's address, not the proxy's");
})());

// An app that listens but never answers a page: it came up, but there is no answer. 5 seconds a request, asked twice.
sections.push((async () => {
  const repo = await makeRepo({ "server.js": app() });
  const began = Date.now();
  const r = await go(repo, { paths: ["/slow"] });
  assert.deepEqual([r.verdict, r.why, r.pages[0].error, r.pages[0].status], ["inconclusive", B.bootWhy.pageSlow, "timeout", null]);
  assert.ok(Date.now() - began >= 9_900 && r.pages[0].ms >= 9_900, "asked once more after the first timed out");
  assert.equal((await labCopies(repo)).length, 0);
})());

// Never ready: no address, no port, no pattern. And one that ends by itself, with and without an error.
sections.push((async () => {
  const info = join(await tmp("faro-boot-info-"), "hang.json");
  const repo = await makeRepo({ "server.js": HANG(info), "quiet.js": 'console.log("hello");\n', "odd.js": 'console.log("something odd");\nprocess.exit(3);\n' }, { branch: "trunk" });
  const began = Date.now();
  const r = await go(repo, { seconds: 3 });
  assert.deepEqual([r.verdict, r.why, r.vars, r.readyBy, r.pages, r.code], ["no-start", B.bootWhy.noSignal, { secs: 3 }, null, [], null]);
  assert.ok(Date.now() - began >= 3000 && Date.now() - began < 25_000);
  assert.equal(r.baseWhy, B.bootWhy.noMain, "there is no main branch to compare with here");
  assert.equal(r.base, null);
  await noLeft(info);
  assert.equal((await labCopies(repo)).length, 0, "the copy is removed");

  const quiet = await go(repo, { command: "node quiet.js" });
  assert.deepEqual([quiet.verdict, quiet.why, quiet.code], ["inconclusive", B.bootWhy.quiet, 0]);
  const odd = await go(repo, { command: "node odd.js" });
  assert.deepEqual([odd.verdict, odd.why, odd.vars, odd.code, odd.lines], ["no-start", B.bootWhy.exited, { code: 3 }, 3, ["something odd"]], "nothing looks like an error: what it printed last");
  const missing = await go(repo, { command: "node not-a-file.js" });
  assert.equal(missing.verdict, "no-start");
  assert.ok(missing.lines.some((l) => /Cannot find module/.test(l)));
})());

// A port that is taken: the address the config names, or the one the app insists on.
sections.push((async () => {
  const holder = createServer();
  await new Promise((done) => holder.listen({ port: 0 }, done));
  const taken = holder.address().port;
  try {
    const marker = join(await tmp("faro-boot-info-"), "marker.json");
    const repo = await makeRepo({ "server.js": app({ info: marker }), "fixed.js": `require("http").createServer().listen(${taken});\n` }, { branch: "trunk" });
    const fixed = await go(repo, { url: `http://127.0.0.1:${taken}/` });
    assert.deepEqual([fixed.verdict, fixed.why], ["inconclusive", B.bootWhy.portTaken]);
    assert.equal(existsSync(marker), false, "the app was never started: something else already answers there");
    const insists = await go(repo, { command: "node fixed.js" });
    assert.deepEqual([insists.verdict, insists.why], ["inconclusive", B.bootWhy.portTaken], "it stopped on EADDRINUSE");
    assert.ok(insists.lines.some((l) => /EADDRINUSE/.test(l)));
  } finally {
    await new Promise((done) => holder.close(done));
  }
})());

// Files the repo lists for a worktree: copied into the copy, never over a file, never a big one; missing ones make "doesn't start" a "couldn't tell".
sections.push((async () => {
  const info = join(await tmp("faro-boot-info-"), "env.json");
  const config = (copyFiles) => JSON.stringify({ worktree: { copyFiles }, boot: { command: "node server.js", seconds: 30 } });
  const repo = await makeRepo({ "server.js": app({ info }), ".faro/config.json": config([".env.local", ".env.missing", ".env.big", "../escape.env", "tracked.env"]), "tracked.env": "FROM=commit\n" });
  await put(repo, ".env.local", "TOKEN=abc\n");
  await put(repo, ".env.big", "x".repeat(5 * 1024 * 1024 + 10));
  await trustRepo(repo);
  const { setup } = await Boot.bootSetup(repo);
  assert.equal(setup.command, "node server.js");
  const ran = await go(repo, setup);
  assert.equal(ran.verdict, "starts", "a file it couldn't copy mattered nothing when it came up");
  assert.equal((await readJson(info)).envLocal, true, ".env.local is in the copy");
  assert.equal(existsSync(join(repo, "..", "escape.env")), false);
  assert.equal(await readFile(join(repo, "tracked.env"), "utf8"), "FROM=commit\n", "your files are as they were");

  // An app that fails to start: what the repo lists and your folder lacks may be why.
  await put(repo, "server.js", THROWS);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "throws");
  const lacking = await go(repo, setup);
  assert.deepEqual([lacking.verdict, lacking.why], ["inconclusive", B.bootWhy.missingEnv]);
  assert.equal(lacking.vars.files, ".env.missing, .env.big", "the ones it couldn't copy, in the order the repo lists them; a path out of the repo never got as far as the list");
  assert.equal(lacking.base, null);
  assert.equal((await labCopies(repo)).length, 0);
})());

// Everything it started goes: a launcher and the app under it. Nothing is left listening.
sections.push((async () => {
  const launcher = join(await tmp("faro-boot-info-"), "launcher.pid");
  const info = join(await tmp("faro-boot-info-"), "app.json");
  const repo = await makeRepo({ "launch.js": LAUNCH(launcher), "server.js": app({ info }) });
  const r = await go(repo, { command: "node launch.js" });
  assert.deepEqual([r.verdict, r.left], ["starts", false]);
  const lead = Number((await readFile(launcher, "utf8")).trim());
  await waitFor("the launcher to be gone", () => !alive(lead), 10_000);
  await noLeft(info);
  assert.equal((await labCopies(repo)).length, 0);
})());

// A package.json dev script through npm: on Windows that is npm.cmd, node, a shell and node again. The whole chain goes.
let hasNpm = true;
try {
  execFileSync("npm", ["--version"], { stdio: "ignore", shell: true });
} catch {
  hasNpm = false;
  console.log("boot: npm not installed, the dev script section skipped");
}
if (hasNpm) {
  sections.push((async () => {
    const info = join(await tmp("faro-boot-info-"), "npm.json");
    const repo = await makeRepo({ "package.json": JSON.stringify({ name: "app", private: true, scripts: { dev: "node server.js" } }), "server.js": app({ info }) });
    const { setup, why } = await Boot.bootSetup(repo);
    assert.deepEqual([setup?.command, setup?.source, why], ["npm run dev", "package.json: dev script", null]);
    const r = await go(repo, setup);
    assert.deepEqual([r.verdict, r.readyBy, r.left], ["starts", "url", false]);
    await noLeft(info);
    assert.equal((await labCopies(repo)).length, 0);
  })());
}

await Promise.all(sections);
sections.length = 0;

// The output goes to a file the shell is told to write: the command in a group, the path quoted for the shell it runs in, and no line the shell would read differently.
{
  assert.equal(Boot.toLog("pnpm dev", "C:\\Users\\Jo Smith\\AppData\\Local\\Temp\\faro-boot-aa.log", "win32"), '(pnpm dev) > "C:\\Users\\Jo Smith\\AppData\\Local\\Temp\\faro-boot-aa.log" 2>&1');
  assert.equal(Boot.toLog("pnpm dev", "/tmp/faro boot/faro-boot-aa.log", "linux"), "(pnpm dev) > '/tmp/faro boot/faro-boot-aa.log' 2>&1");
  assert.equal(Boot.toLog("a && b", "/var/folders/x/T/faro-boot-aa.log", "darwin"), "(a && b) > '/var/folders/x/T/faro-boot-aa.log' 2>&1", "a command with && stays one group");
  assert.equal(Boot.toLog("x", "C:\\Users\\O'Brien\\Temp\\a.log", "win32") !== null, true, "an apostrophe is only a problem to sh");
  assert.equal(Boot.toLog("x", "/home/o'brien/tmp/a.log", "linux"), null);
  assert.equal(Boot.toLog("x", "C:\\100%\\a.log", "win32"), null, "cmd would expand it");
  assert.equal(Boot.toLog("x", 'C:\\a"b\\a.log', "win32"), null);
  assert.equal(Boot.toLog("x".repeat(380), "/tmp/faro-boot-aaaaaaaaaaaa.log", "linux"), null, "the shell takes a line of 400 characters at most");
}

// A log a daemon killed mid-run left behind goes at the next start; a fresh one, which may be a run under way, stays.
{
  const dir = await tmp("faro-boot-logs-");
  const old = join(dir, "faro-boot-0123456789ab.log");
  const fresh = join(dir, "faro-boot-ba9876543210.log");
  const other = join(dir, "faro-boot-notes.log");
  for (const f of [old, fresh, other]) await writeFile(f, "x");
  const ago = new Date(Date.now() - 2 * 60 * 60_000);
  await utimes(old, ago, ago);
  await utimes(other, ago, ago);
  assert.equal(await Boot.sweepBootLogs({ tmp: dir }), 1, "only a log of ours, and only an old one");
  assert.deepEqual((await readdir(dir)).sort(), ["faro-boot-ba9876543210.log", "faro-boot-notes.log"]);
  assert.equal(await Boot.sweepBootLogs({ tmp: join(dir, "missing") }), 0);
}

// A Stop in the middle of it: the app is killed, the copy is removed, nothing is left, and it ends as Stopped.
sections.push((async () => {
  const info = join(await tmp("faro-boot-info-"), "hang.json");
  const repo = await makeRepo({ "server.js": HANG(info) });
  const ctl = new AbortController();
  const steps = [];
  const began = Date.now();
  const running = go(repo, { seconds: 60 }, { signal: ctl.signal, step: (code) => steps.push(code) });
  const seen = await waitFor("the app to start", () => readJson(info));
  await waitFor("it to be waiting", () => steps.includes("wait"));
  ctl.abort();
  await assert.rejects(() => running, (e) => e instanceof Run.Stopped);
  assert.ok(Date.now() - began < 30_000);
  await waitFor("the process to be gone", () => !alive(seen.pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0, "the copy is removed");
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  // Stopped before it starts: nothing is made.
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => go(repo, {}, { signal: early.signal }), (e) => e instanceof Run.Stopped);
  assert.equal((await labCopies(repo)).length, 0);

  // Stopped while it waits for the app to answer a page: the request is cut and the app goes.
  const slowInfo = join(await tmp("faro-boot-info-"), "slow.json");
  await put(repo, "server.js", app({ info: slowInfo }));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "slow");
  const asking = new AbortController();
  const steps2 = [];
  const second = go(repo, { paths: ["/slow"] }, { signal: asking.signal, step: (code, detail) => steps2.push(`${code} ${detail}`) });
  await waitFor("it to ask", () => steps2.includes("ask /slow"));
  asking.abort();
  await assert.rejects(() => second, (e) => e instanceof Run.Stopped);
  await noLeft(slowInfo);
  assert.equal((await labCopies(repo)).length, 0);

  // Stopped during the base's run: the answer it had stands, and says why there is no base.
  const baseInfo = join(await tmp("faro-boot-info-"), "base.json");
  const two = await makeRepo({ "server.js": HANG(baseInfo) });
  await breakIt(two, { "server.js": THROWS });
  const third = new AbortController();
  const stoppedBase = go(two, { seconds: 60 }, { signal: third.signal });
  const baseSeen = await waitFor("the base's app to start", () => readJson(baseInfo));
  third.abort();
  const partial = await stoppedBase;
  assert.deepEqual([partial.verdict, partial.base, partial.baseWhy], ["no-start", null, B.bootWhy.baseStopped]);
  await waitFor("the base's process to be gone", () => !alive(baseSeen.pid), 10_000);
  assert.equal((await labCopies(two)).length, 0);
})());

await Promise.all(sections);
sections.length = 0;

// The daemon side: the command, trust, the job, the stored result, Tell the agent, Stop.
let repoOfWire = null;
{
  const handlers = new Map();
  const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
  const call = (name, input, paseo) => handlers.get(name)(input, { paseo });
  const gate = new Lab.LabGate(2);
  const wire = Boot.registerBoot(server, { gate });
  for (const name of ["faro.boot.state", "faro.boot.run", "faro.boot.stop", "faro.boot.tell"]) assert.ok(handlers.has(name), name);

  const CONFIG = (command, more = {}) => JSON.stringify({ boot: { command, seconds: 30, ...more } });
  const info = join(await tmp("faro-boot-info-"), "wire.json");
  const hang = join(await tmp("faro-boot-info-"), "wire-hang.json");
  const repo = await makeRepo({ ".faro/config.json": CONFIG("node server.js"), "server.js": app({ info }), "hang.js": HANG(hang) });
  repoOfWire = repo;
  const meta = {};
  const sent = [];
  let status = "idle";
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { id: "A", status, cwd: repo, metadata: meta } }),
        current: () => ({ id: "A", status, cwd: repo, metadata: meta }),
        setMetadata: async (patch) => {
          for (const [k, v] of Object.entries(JSON.parse(JSON.stringify(patch)))) {
            if (v === null) delete meta[k];
            else meta[k] = v;
          }
        },
        timeline: { append: async () => undefined },
        send: async (text) => sent.push(text),
      }),
    },
  };
  const idle = (dir) => waitFor("the job to end", async () => !(await call("faro.boot.state", { cwd: dir }, paseo)).job);

  // Untrusted .faro files mean no command at all: a detected one would run something other than what the trust card shows.
  let state = await call("faro.boot.state", { cwd: repo }, paseo);
  assert.deepEqual([state.setup, state.why, state.job, state.result], [null, B.bootWhy.untrusted, null, null]);
  assert.deepEqual(await call("faro.boot.run", { cwd: repo }, paseo), { ok: false, message: B.bootWhy.untrusted });
  await trustRepo(repo);
  state = await call("faro.boot.state", { cwd: repo }, paseo);
  assert.deepEqual(state.setup, { command: "node server.js", source: ".faro/config.json → boot", seconds: 30, url: null, paths: [] });
  assert.equal(state.why, null);
  assert.deepEqual(await call("faro.boot.state", { cwd: "relative/dir" }, paseo).then((s) => [s.setup, s.job]), [null, null]);
  assert.deepEqual(await call("faro.boot.run", { cwd: "relative/dir" }, paseo), { ok: false, message: "The folder must be an absolute path." });

  // A folder with nothing Faro knows says so; one with a dev script shows it, with where it found it.
  const bare = await tmp("faro-boot-bare-");
  git(bare, "init", "-q", "-b", "main");
  await put(bare, "a.js", "1;\n");
  state = await call("faro.boot.state", { cwd: bare }, paseo);
  assert.deepEqual([state.setup, state.why], [null, B.bootWhy.noCommand]);
  assert.deepEqual(await call("faro.boot.run", { cwd: bare }, paseo), { ok: false, message: B.bootWhy.noCommand });
  const vite = await tmp("faro-boot-vite-");
  await put(vite, "package.json", JSON.stringify({ scripts: { dev: "vite", start: "node s.js" } }));
  await put(vite, "pnpm-lock.yaml", "lockfileVersion: 9\n");
  state = await call("faro.boot.state", { cwd: vite }, paseo);
  assert.deepEqual([state.setup.command, state.setup.source, state.setup.seconds], ["pnpm dev", "package.json: dev script", 60]);
  const django = await tmp("faro-boot-django-");
  await put(django, "manage.py", "print(1)\n");
  assert.equal((await call("faro.boot.state", { cwd: django }, paseo)).setup.command, "python manage.py runserver 127.0.0.1:$PORT");
  // A boot setting Faro refused means nothing runs, not the detected command instead.
  const refused = await tmp("faro-boot-refused-");
  await put(refused, ".faro/config.json", CONFIG("pnpm dev", { url: "http://example.com/" }));
  await put(refused, "package.json", JSON.stringify({ scripts: { dev: "vite" } }));
  await trustRepo(refused);
  state = await call("faro.boot.state", { cwd: refused }, paseo);
  assert.deepEqual([state.setup, state.why], [null, B.bootWhy.badConfig]);
  // A trusted config with no `boot` leaves detection to the repo's own files.
  const trustedOther = await tmp("faro-boot-other-");
  await put(trustedOther, ".faro/config.json", JSON.stringify({ rules: ["x"] }));
  await put(trustedOther, "package.json", JSON.stringify({ scripts: { start: "node s.js" } }));
  await trustRepo(trustedOther);
  assert.equal((await call("faro.boot.state", { cwd: trustedOther }, paseo)).setup.command, "npm run start");

  // A run: one per folder, the step, the result, your folder as it was, the gate free again.
  const before = fingerprint(repo);
  const started = await call("faro.boot.run", { cwd: repo }, paseo);
  assert.equal(started.ok, true);
  const second = await call("faro.boot.run", { cwd: repo }, paseo);
  assert.deepEqual([second.ok, /already/.test(second.message)], [false, true], "one run per folder");
  state = await call("faro.boot.state", { cwd: repo }, paseo);
  assert.ok(state.job?.startedAt);
  assert.ok(["copy", "start", "wait", "ask"].includes(state.job.step.code));
  assert.equal(typeof state.job.step.base, "boolean");
  await idle(repo);
  state = await call("faro.boot.state", { cwd: repo }, paseo);
  const r = state.result;
  assert.deepEqual([r.verdict, r.command, r.source, r.seconds, r.readyBy, r.pages.map((p) => [p.path, p.status]), r.left, r.canTell, r.base, r.baseWhy], ["starts", "node server.js", ".faro/config.json → boot", 30, "url", [["/", 200]], false, false, null, null]);
  assert.equal(r.tree, await Lab.treeOf(repo), "the id of the files it ran on, for a later look");
  assert.deepEqual(Boot.latestBoot(repo), r, "the last result for the folder");
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, "plain JSON");
  assert.deepEqual(fingerprint(repo), before, "your folder is as you left it");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(gate.size, 0, "the lab's gate is free again");
  assert.equal(Boot.latestBoot(bare), null);
  await noLeft(info);
  // What Checked by Faro reads: the verdict as a line, and the id of the files it is about.
  assert.equal(B.bootSummary({ ...r, base: r.base ? { verdict: r.base.verdict, commit: r.base.commit } : null }), `Starts: \`node server.js\` came up in ${r.secs} s and / answered 200.`);

  // Nothing to tell when it starts.
  assert.deepEqual(await call("faro.boot.tell", { cwd: repo, agentId: "A" }, paseo), { ok: false, message: "This result has nothing to tell the agent.", queued: false });
  assert.deepEqual(await call("faro.boot.tell", { cwd: bare, agentId: "A" }, paseo), { ok: false, message: "There is no result to send.", queued: false });

  // The change breaks it: doesn't start, started before. Tell the agent: sent now when it is idle, queued behind a running turn, once.
  git(repo, "checkout", "-q", "-b", "feature");
  await put(repo, "server.js", THROWS);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "the change");
  assert.equal((await call("faro.boot.run", { cwd: repo }, paseo)).ok, true);
  await idle(repo);
  const broke = (await call("faro.boot.state", { cwd: repo }, paseo)).result;
  assert.deepEqual([broke.verdict, broke.why, broke.vars, broke.code, broke.canTell, broke.base?.verdict, broke.base?.commit], ["no-start", B.bootWhy.exited, { code: 1 }, 1, true, "starts", git(repo, "rev-parse", "main").slice(0, 12)]);
  assert.ok(broke.lines.some((l) => /Cannot find module/.test(l)));
  assert.equal(B.bootSummary({ ...broke, base: { verdict: broke.base.verdict, commit: broke.base.commit } }), "Doesn't start: It stopped before it was ready (exit code 1). It started before this change.");
  const told = await call("faro.boot.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([told.ok, told.queued], [true, false]);
  assert.match(sent[0], /`node server\.js`/);
  assert.match(sent[0], /Cannot find module '\.\/routes\/not-there'/);
  assert.match(sent[0], /It started before this change \(the base, [0-9a-f]{12}\), so something in the change broke it\./);
  status = "running";
  const queued = await call("faro.boot.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([queued.ok, queued.queued], [true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  assert.equal(sent.length, 1, "nothing was sent into a running turn");
  const again = await call("faro.boot.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([again.ok, again.queued, /already queued/.test(again.message)], [true, true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  status = "idle";

  // Stop: the app in progress is killed, its copy removed, and the last result stands.
  assert.deepEqual(await call("faro.boot.stop", { cwd: repo }, paseo), { ok: false, message: "Nothing is running here." });
  await put(repo, ".faro/config.json", CONFIG("node hang.js"));
  await trustRepo(repo);
  const slow = await call("faro.boot.run", { cwd: repo }, paseo);
  assert.equal(slow.ok, true);
  const pid = (await waitFor("the app to start", () => readJson(hang))).pid;
  await waitFor("it to wait", async () => (await call("faro.boot.state", { cwd: repo }, paseo)).job?.step.code === "wait");
  const detail = (await call("faro.boot.state", { cwd: repo }, paseo)).job.step.detail;
  assert.match(detail, /^http:\/\/127\.0\.0\.1:\d+$/, "the address it waits for");
  assert.deepEqual(await call("faro.boot.stop", { cwd: repo }, paseo), { ok: true, message: "Stopping." });
  assert.equal((await call("faro.boot.state", { cwd: repo }, paseo)).job?.stopping ?? true, true);
  await idle(repo);
  await waitFor("the process to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal((await call("faro.boot.state", { cwd: repo }, paseo)).result.verdict, "no-start", "a stopped run leaves the last result alone");
  assert.equal((await call("faro.boot.state", { cwd: repo }, paseo)).result.base.verdict, "starts");
  assert.equal(gate.size, 0);

  // The lab's gate is shared: a job in the same repository makes this one wait for its turn.
  const hold = gate.acquire(repo);
  assert.equal(typeof hold, "function");
  const refusedRun = await call("faro.boot.run", { cwd: repo }, paseo);
  assert.deepEqual([refusedRun.ok, /already running/.test(refusedRun.message)], [false, true]);
  hold();

  // Dispose stops what is running.
  await rm(hang, { force: true });
  const last = await call("faro.boot.run", { cwd: repo }, paseo);
  assert.equal(last.ok, true);
  const pid2 = (await waitFor("the app to start again", () => readJson(hang))).pid;
  wire.dispose();
  await waitFor("the process to be gone", () => !alive(pid2), 10_000);
  await waitFor("the gate to be free", () => gate.size === 0, 15_000);
  assert.deepEqual(await call("faro.boot.run", { cwd: repo }, paseo), { ok: false, message: "Faro is restarting." });
  assert.equal((await labCopies(repo)).length, 0);
}

// Only the last result of each of 20 folders is kept.
{
  const { faroState } = await load("/server/state.ts");
  // Dated well ahead of any real run, so what the sections above left is the oldest.
  const rec = (n) => ({ at: new Date(Date.UTC(2099, 11, 1, 10, n)).toISOString(), command: "pnpm dev", source: "package.json: dev script", seconds: 60, verdict: "starts", why: B.bootWhy.starts, vars: {}, secs: 1, readyBy: "url", url: "http://localhost:3000", pages: [], lines: [], code: null, left: false, base: null, baseWhy: null, tree: `t${n}`, canTell: false });
  for (let i = 0; i < 25; i++) Boot.noteBoot(`/projects/folder-${i}`, rec(i));
  assert.equal(Object.keys(faroState.get("bootResults")).length, 20);
  assert.equal(Boot.latestBoot("/projects/folder-0"), null, "the oldest are dropped");
  assert.equal(Boot.latestBoot(repoOfWire), null, "...and so are the folders checked before");
  assert.equal(Boot.latestBoot("/projects/folder-24")?.tree, "t24");
  Boot.noteBoot("/projects/folder-24", { ...rec(30), tree: "newer" });
  assert.equal(Boot.latestBoot("/projects/folder-24")?.tree, "newer", "a new result replaces the folder's last");
  assert.equal(Object.keys(faroState.get("bootResults")).length, 20);
  assert.equal(Boot.latestBoot("/projects/never"), null);
}

assert.equal((await bootLogs()).length, logsBefore, "no log of an app's output is left behind");
for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
console.log("boot: ok");

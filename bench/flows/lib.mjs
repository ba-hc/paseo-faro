// The runner side of bench/flows/CONTRACT.md: one context per arm and the helpers its flows share.
//
// Everything that needs the VPS (the bench daemon, `paseo run`, `opencode run`, the OpenCode usage
// database) is lazy: importing this module is safe on a laptop and in unit tests. The pure helpers
// (cost math, the busy-agent filter, timeouts) are exported so tests/flowbench-harness.test.mjs can
// exercise them without a daemon.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { register as registerLoader } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const FLASH_MODEL = "opencode-go/deepseek-v4.1-flash";
export const FLASH_PRICE = [0.15, 0.6, 0.003];
export const BENCH_WS = "ws://127.0.0.1:6797/ws";
export const DEFAULT_LIMIT_S = 600;

// ── Time ────────────────────────────────────────────────────────────────────

/** Reject after `ms` with an error carrying `code: "TIMEOUT"`; the underlying work is left to its own limits. */
export function withTimeout(value, ms, label = "operation") {
  const promise = Promise.resolve(value);
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`${label} timed out after ${Math.round(ms)}ms`);
        error.code = "TIMEOUT";
        reject(error);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function sleep(ms) {
  return new Promise((done) => setTimeout(done, Math.max(0, ms)));
}

// ── Paths and the busy-agent filter (ported from ref/roundds.sh) ─────────────

/** Python's normcase+normpath inside() from ref/othercost.py, for paths that may use ~ or \. */
export function normalizePath(value, home = homedir()) {
  let text = String(value ?? "").trim();
  if (!text) return "";
  if (text === "~") text = home;
  else if (text.startsWith("~/") || text.startsWith("~\\")) text = join(home, text.slice(2));
  let out = normalize(text).replace(/\\/g, "/").replace(/\/+$/, "");
  if (process.platform === "win32") out = out.toLowerCase();
  return out;
}

export function isInside(child, parent, home = homedir()) {
  const c = normalizePath(child, home);
  const p = normalizePath(parent, home);
  return Boolean(c && p && (c === p || c.startsWith(`${p}/`)));
}

const NOT_BUSY = new Set(["idle", "error", "closed"]);

export function isBusyAgent(agent) {
  const row = agent?.agent ?? agent ?? {};
  if (row.archived === true || row.archivedAt) return false;
  return !NOT_BUSY.has(String(row.status ?? ""));
}

/** Agents under `cwd` that have not settled yet; the shape rounds.sh counts before it declares a run done. */
export function busyAgents(agents, cwd, home = homedir()) {
  return (agents ?? [])
    .map((entry) => entry?.agent ?? entry)
    .filter((agent) => agent && isInside(agent.cwd, cwd, home) && isBusyAgent(agent));
}

export function agentsUnder(agents, cwd, home = homedir()) {
  return (agents ?? []).map((entry) => entry?.agent ?? entry).filter((agent) => agent && isInside(agent.cwd, cwd, home));
}

// ── Prices and OpenCode usage ───────────────────────────────────────────────

function loadPricesFile() {
  try {
    const raw = JSON.parse(readFileSync(new URL("./prices.json", import.meta.url), "utf8"));
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key.startsWith("_")) continue;
      if (Array.isArray(value) && value.length >= 3 && value.every((n) => Number.isFinite(Number(n)))) {
        out[key] = value.slice(0, 3).map(Number);
      }
    }
    if (!out[FLASH_MODEL]) out[FLASH_MODEL] = [...FLASH_PRICE];
    return out;
  } catch {
    return { [FLASH_MODEL]: [...FLASH_PRICE], "deepseek-v4.1-flash": [...FLASH_PRICE] };
  }
}

export const DEFAULT_PRICES = loadPricesFile();

/** Turn a session_v2.model value (JSON string or object) into { key, provider, id, variant }. */
export function modelKey(raw) {
  if (raw && typeof raw === "object") {
    const provider = raw.providerID ?? raw.provider ?? null;
    const id = raw.id ?? raw.modelID ?? raw.model ?? null;
    const variant = raw.variant ?? null;
    if (provider && id) return { key: `${provider}/${id}`, provider, id, variant };
    if (id) return { key: String(id), provider: null, id: String(id), variant };
    return { key: String(raw), provider: null, id: String(raw), variant: null };
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { key: "<unknown>", provider: null, id: null, variant: null };
    try {
      return modelKey(JSON.parse(text));
    } catch {
      return { key: text, provider: null, id: text, variant: null };
    }
  }
  return { key: "<unknown>", provider: null, id: null, variant: null };
}

/** Price for a model key, falling back to flash (and flagging it) when prices.json has no entry. */
export function resolvePrice(prices, key) {
  const table = prices ?? DEFAULT_PRICES;
  const text = String(key ?? "");
  if (table[text]) return { key: text, price: table[text], unknown: false };
  const short = text.includes("/") ? text.slice(text.lastIndexOf("/") + 1) : text;
  if (short && table[short]) return { key: short, price: table[short], unknown: false };
  if (table[FLASH_MODEL]) return { key: text, price: table[FLASH_MODEL], unknown: true };
  return { key: text, price: FLASH_PRICE, unknown: true };
}

/**
 * Sum normalized rows (one per OpenCode session) with prices in $/MTok.
 * output and reasoning share the output price; cache read has its own; cache writes are ignored.
 */
export function costFromRows(rows, prices = DEFAULT_PRICES) {
  let usd = 0;
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0 };
  const unknown = new Set();
  let sessions = 0;
  for (const row of rows ?? []) {
    if (!row) continue;
    sessions += 1;
    const input = Number(row.input) || 0;
    const output = Number(row.output) || 0;
    const reasoning = Number(row.reasoning) || 0;
    const cacheRead = Number(row.cacheRead) || 0;
    tokens.input += input;
    tokens.output += output;
    tokens.reasoning += reasoning;
    tokens.cacheRead += cacheRead;
    const key = row.key ?? modelKey(row.model).key;
    const priced = resolvePrice(prices, key);
    if (priced.unknown) unknown.add(key);
    const [inputRate, outputRate, cacheRate] = priced.price;
    usd += (input / 1_000_000) * inputRate;
    usd += ((output + reasoning) / 1_000_000) * outputRate;
    usd += (cacheRead / 1_000_000) * cacheRate;
  }
  return {
    usd,
    tokens,
    sessions,
    unknownModels: [...unknown].filter((key) => key && key !== "<unknown>").sort(),
  };
}

const SESSION_V2_SQL =
  "select id, directory, model, cost, tokens_input, tokens_output, tokens_reasoning, " +
  "tokens_cache_read, tokens_cache_write, idle_outcome, parent_id, title, time_created from session_v2";

function openReadOnly(file) {
  // node:sqlite is synchronous; readOnly makes a missing/locked DB fail instead of creating one.
  return new DatabaseSync(file, { readOnly: true });
}

/** Rows from one OpenCode DB, restricted to sessions whose directory is inside `cwd`. */
export function readOpencodeRows(dbPath, cwd) {
  if (!existsSync(dbPath)) return [];
  let db;
  try {
    db = openReadOnly(dbPath);
  } catch {
    return [];
  }
  try {
    let rows = [];
    try {
      rows = db.prepare(SESSION_V2_SQL).all();
    } catch {
      rows = [];
    }
    const out = [];
    for (const row of rows) {
      if (!isInside(row.directory, cwd)) continue;
      const model = modelKey(row.model);
      out.push({
        session: row.id,
        key: model.key,
        model: model.key,
        provider: model.provider,
        modelId: model.id,
        variant: model.variant,
        parent: row.parent_id ?? null,
        title: row.title ?? null,
        input: Number(row.tokens_input) || 0,
        output: Number(row.tokens_output) || 0,
        reasoning: Number(row.tokens_reasoning) || 0,
        cacheRead: Number(row.tokens_cache_read) || 0,
        cacheWrite: Number(row.tokens_cache_write) || 0,
        outcome: row.idle_outcome ?? null,
        time: row.time_created ?? null,
        db: dbPath,
      });
    }
    if (out.length) return out;

    // OpenCode 1.x: session + one JSON message row per assistant turn.
    let sessions = [];
    try {
      sessions = db.prepare("select id, directory from session").all();
    } catch {
      return [];
    }
    for (const session of sessions) {
      if (!isInside(session.directory, cwd)) continue;
      const total = {
        session: session.id,
        key: "<unknown>",
        model: "<unknown>",
        provider: null,
        modelId: null,
        variant: null,
        parent: null,
        title: null,
        input: 0,
        output: 0,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0,
        outcome: null,
        time: null,
        db: dbPath,
      };
      for (const message of db.prepare("select data from message where session_id = ?").all(session.id)) {
        let parsed;
        try {
          parsed = JSON.parse(message.data);
        } catch {
          continue;
        }
        if (parsed?.role !== "assistant") continue;
        if (parsed.modelID || parsed.providerID) {
          const model = modelKey({ providerID: parsed.providerID, id: parsed.modelID, variant: parsed.variant });
          total.key = model.key;
          total.model = model.key;
          total.provider = model.provider;
          total.modelId = model.id;
          total.variant = model.variant;
        }
        const tokens = parsed.tokens ?? {};
        total.input += Number(tokens.input) || 0;
        total.output += Number(tokens.output) || 0;
        total.reasoning += Number(tokens.reasoning) || 0;
        total.cacheRead += Number(tokens.cache?.read) || 0;
        total.cacheWrite += Number(tokens.cache?.write) || 0;
      }
      out.push(total);
    }
    return out;
  } finally {
    try {
      db.close();
    } catch {
      // A close failure cannot make the read worse.
    }
  }
}

function walkOpenCodeDbs(dir, out, depth = 0) {
  if (depth > 6) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkOpenCodeDbs(path, out, depth + 1);
    else if (entry.isFile() && entry.name === "opencode.db") out.push(path);
  }
}

/** Every OpenCode DB that could hold this benchmark's sessions (ref/othercost.py db_paths). */
export function discoverDbPaths(env = process.env, home = homedir()) {
  const candidates = [];
  if (env.OPENCODE_DB) candidates.push(env.OPENCODE_DB);
  const dataHome = env.XDG_DATA_HOME || join(home, ".local", "share");
  candidates.push(join(dataHome, "opencode", "opencode.db"));
  candidates.push(join(home, ".paseo", "opencode-state", "opencode", "opencode.db"));
  const found = [];
  walkOpenCodeDbs(join(home, ".paseo-bench", "opencode-home"), found);
  walkOpenCodeDbs(join(home, ".paseo-bench"), found);
  candidates.push(...found);
  const seen = new Set();
  const out = [];
  for (const path of candidates) {
    if (!path || !existsSync(path)) continue;
    let key = path;
    try {
      key = realpathSync(path);
    } catch {
      // Keep the path as given.
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

/** Read every DB, dedupe sessions by id (later DBs win, as othercost.py does), and price them. */
export function costFromDatabases(dbPaths, cwd, prices = DEFAULT_PRICES) {
  const byId = new Map();
  for (const dbPath of dbPaths ?? []) {
    let rows = [];
    try {
      rows = readOpencodeRows(dbPath, cwd);
    } catch {
      continue;
    }
    for (const row of rows) byId.set(row.session, row);
  }
  return costFromRows([...byId.values()], prices);
}

/** ctx.cost: every OpenCode session under cwd, in the DBs this machine keeps. */
export function costFor(cwd, options = {}) {
  const dbPaths = options.dbPaths ?? discoverDbPaths(options.env ?? process.env, options.home ?? homedir());
  return costFromDatabases(dbPaths, cwd, options.prices ?? DEFAULT_PRICES);
}

export function emptyCost() {
  return { usd: 0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0 }, sessions: 0, unknownModels: [] };
}

// ── Output parsing ──────────────────────────────────────────────────────────

function deepFindAgentId(value, depth = 0) {
  if (!value || depth > 6 || typeof value !== "object") return null;
  if (typeof value.agentId === "string" && value.agentId) return value.agentId;
  if (typeof value.agentID === "string" && value.agentID) return value.agentID;
  if (value.agent && typeof value.agent.id === "string" && value.agent.id) return value.agent.id;
  if (value.agent && typeof value.agent.agentId === "string" && value.agent.agentId) return value.agent.agentId;
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    const found = deepFindAgentId(child, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Pull an agent id out of `paseo run --json` (object, event list, or text we could not parse). */
export function extractAgentId(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    const id = deepFindAgentId(parsed) ?? deepFindAgentId([parsed]);
    if (id) return id;
  } catch {
    // Fall through to the regex; the CLI may print a banner before its JSON.
  }
  const match = text.match(/"agentId"\s*:\s*"([^"]+)"/) ?? text.match(/"id"\s*:\s*"(agt_[^"]+)"/);
  return match?.[1] ?? null;
}

/** Last assistant text out of `opencode run --format json` (JSON lines of parts), or the raw output. */
export function extractPlainText(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return "";
  const pieces = [];
  let parsedAny = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) continue;
    let value;
    try {
      value = JSON.parse(trimmed);
    } catch {
      continue;
    }
    parsedAny = true;
    const visit = (item) => {
      if (!item || typeof item !== "object") return;
      if (item.part?.type === "text" && typeof item.part.text === "string" && item.part.text) pieces.push(item.part.text);
      else if (item.type === "text" && typeof item.text === "string" && item.text) pieces.push(item.text);
      else if (item.role === "assistant" && typeof item.content === "string" && item.content) pieces.push(item.content);
      else if (item.message?.role === "assistant" && typeof item.message.content === "string" && item.message.content) {
        pieces.push(item.message.content);
      }
    };
    if (Array.isArray(value)) value.forEach(visit);
    else {
      visit(value);
      if (value?.result && typeof value.result === "string") pieces.push(value.result);
    }
  }
  if (!parsedAny) return text;
  const unique = pieces.filter((piece, index) => piece !== pieces[index - 1]);
  return unique.join("\n").trim();
}

/** Last text out of a `paseo run --json` body when the agent timeline is unavailable. */
export function extractPaseoText(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return "";
  try {
    const value = JSON.parse(text);
    for (const key of ["text", "result", "message", "answer", "output"]) {
      if (typeof value?.[key] === "string" && value[key].trim()) return value[key].trim();
    }
    if (typeof value?.lastMessage === "string") return value.lastMessage.trim();
  } catch {
    // Raw text below.
  }
  return text;
}

// ── Child processes ─────────────────────────────────────────────────────────

function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Run one command, keep the last 64 KB of stdout+stderr, and kill its tree after `timeoutMs`.
 * Resolves (never rejects for a nonzero exit): { code, out, timedOut }.
 */
export function runProcess(cmd, args, { cwd, env, timeoutMs = 120_000, input = null } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd,
      env: env ?? process.env,
      stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const chunks = [];
    let size = 0;
    const keep = (data) => {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
      chunks.push(buffer);
      size += buffer.length;
      while (size > 64 * 1024 && chunks.length > 1) {
        size -= chunks[0].length;
        chunks.shift();
      }
      if (size > 64 * 1024 && chunks[0]) {
        chunks[0] = chunks[0].subarray(chunks[0].length - 64 * 1024);
        size = 64 * 1024;
      }
    };
    let settled = false;
    let timedOut = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ code, out: Buffer.concat(chunks).toString("utf8"), timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Give the close event a moment; a wedged process must not wedge the run.
      setTimeout(() => finish(124), 2_000);
    }, Math.max(1, timeoutMs));
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", (error) => {
      keep(String(error?.message ?? error));
      finish(127);
    });
    child.on("close", (code) => finish(timedOut ? 124 : (code ?? 1)));
    if (input != null && child.stdin) {
      child.stdin.end(input);
    }
  });
}

// ── The daemon client (lazy: this file must import on a laptop) ─────────────

let globalNpmRoot;
function npmRootGlobal() {
  if (globalNpmRoot !== undefined) return globalNpmRoot;
  globalNpmRoot = null;
  try {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    globalNpmRoot = execFileSync(npm, ["root", "-g"], { encoding: "utf8", timeout: 20_000 }).trim() || null;
  } catch {
    globalNpmRoot = null;
  }
  return globalNpmRoot;
}

let daemonModulePromise;
function importDaemonClient() {
  if (daemonModulePromise) return daemonModulePromise;
  daemonModulePromise = (async () => {
    const tried = [];
    const root = npmRootGlobal();
    if (root) {
      for (const entry of [
        join(root, "@getpaseo", "cli", "node_modules", "@getpaseo", "client", "dist", "daemon-client.js"),
        join(root, "@getpaseo", "client", "dist", "daemon-client.js"),
      ]) {
        tried.push(entry);
        if (!existsSync(entry)) continue;
        try {
          return await import(pathToFileURL(entry).href);
        } catch (error) {
          tried.push(String(error?.message ?? error));
        }
      }
    }
    try {
      return await import("@getpaseo/client/internal/daemon-client");
    } catch (error) {
      tried.push(String(error?.message ?? error));
    }
    daemonModulePromise = null;
    throw new Error(`could not load @getpaseo/client/internal/daemon-client: ${tried.join(" | ")}`);
  })();
  return daemonModulePromise;
}

const daemon = { client: null, promise: null, warned: false, closed: false };

function daemonUrl() {
  return process.env.FARO_BENCH_WS || BENCH_WS;
}

async function connectClient() {
  const mod = await importDaemonClient();
  const DaemonClient = mod.DaemonClient;
  if (typeof DaemonClient !== "function") throw new Error("the client package has no DaemonClient export");
  const client = new DaemonClient({
    url: daemonUrl(),
    clientId: `faro-flowbench-${process.pid}-${Date.now().toString(36)}`,
    clientType: "cli",
    appVersion: "flowbench",
    reconnect: { enabled: true, baseDelayMs: 500, maxDelayMs: 10_000 },
  });
  try {
    await withTimeout(client.connect(), 30_000, "bench daemon connect");
    if (!client.isConnected) throw new Error(`bench daemon is not connected at ${daemonUrl()}`);
    daemon.client = client;
    return client;
  } catch (error) {
    try {
      await withTimeout(client.close(), 5_000, "bench daemon close");
    } catch {
      // Nothing to clean up.
    }
    throw error;
  } finally {
    daemon.promise = null;
  }
}

async function getClient(fresh = false) {
  if (fresh) await resetClient();
  if (daemon.client?.isConnected) return daemon.client;
  if (daemon.client) await resetClient();
  if (!daemon.promise) daemon.promise = connectClient();
  return daemon.promise;
}

async function resetClient() {
  const client = daemon.client;
  daemon.client = null;
  daemon.promise = null;
  if (client) {
    try {
      await withTimeout(client.close(), 5_000, "bench daemon close");
    } catch {
      // A dead connection cannot be closed cleanly.
    }
  }
}

/** Close the shared connection (run.mjs does this once at the end). */
export async function closeClient() {
  daemon.closed = true;
  await resetClient();
}

function isConnectionLost(error, client) {
  if (error?.code === "TIMEOUT") return false;
  if (error?.code === "DAEMON_CONNECTION_LOST") return true;
  if (client && client.isConnected === false) return true;
  const message = String(error?.message ?? "");
  return /connection (?:lost|closed)|ECONNREFUSED|socket hang up|not connected|daemon unavailable/i.test(message);
}

/** One shared connection per process; a lost connection is reopened once and the call retried. */
async function daemonCall(fn, { timeoutMs = 120_000, label = "daemon call" } = {}) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const client = await getClient(attempt > 0);
    try {
      return await withTimeout(fn(client), timeoutMs, label);
    } catch (error) {
      last = error;
      if (attempt === 0 && isConnectionLost(error, client)) {
        await resetClient();
        continue;
      }
      throw error;
    }
  }
  throw last;
}

// ── Real zod contracts from shared/*.ts (for --dry and ctx.rpc) ─────────────

const TS_RESOLVER = `
export async function resolve(spec, context, next) {
  try { return await next(spec, context); } catch (error) {
    if (!spec.startsWith(".")) throw error;
    for (const ext of [".ts", ".tsx"]) {
      try { return await next(spec + ext, context); } catch {}
    }
    throw error;
  }
}`;

let resolverReady = false;
function registerTsResolver() {
  if (resolverReady) return;
  resolverReady = true;
  try {
    // run.mjs is started without tests/register.mjs; this small hook lets it import shared/*.ts,
    // whose relative imports have no extension.
    registerLoader(`data:text/javascript,${encodeURIComponent(TS_RESOLVER)}`);
  } catch {
    // loadRpcContracts reports the import failure with the real reason.
  }
}

let rpcRegistryPromise;
/** Every `defineRpc({ name, input, output })` exported from shared/*.ts, by name. */
export function loadRpcContracts() {
  if (rpcRegistryPromise) return rpcRegistryPromise;
  rpcRegistryPromise = (async () => {
    registerTsResolver();
    const sharedDir = fileURLToPath(new URL("../../shared/", import.meta.url));
    const files = readdirSync(sharedDir).filter((file) => file.endsWith(".ts")).sort();
    const contracts = new Map();
    const errors = [];
    for (const file of files) {
      try {
        const module = await import(pathToFileURL(join(sharedDir, file)).href);
        for (const value of Object.values(module)) {
          if (value && typeof value.name === "string" && value.name.includes(".") && typeof value.input?.parse === "function") {
            contracts.set(value.name, value);
          }
        }
      } catch (error) {
        errors.push(`${file}: ${String(error?.message ?? error).split("\n")[0]}`);
      }
    }
    if (errors.length) throw new Error(`could not load shared RPC contracts: ${errors.join("; ")}`);
    if (!contracts.size) throw new Error("no RPC contracts found under shared/");
    return contracts;
  })();
  return rpcRegistryPromise;
}

/** Parse an input with the real zod schema; unknown methods are an error (typos should not reach the daemon). */
export function validateRpcInput(method, input, contracts) {
  const contract = contracts?.get?.(method);
  if (!contract) throw new Error(`unknown RPC method "${method}"`);
  return contract.input.parse(input);
}

async function registryFor(log) {
  try {
    return await loadRpcContracts();
  } catch (error) {
    if (!daemon.warned) {
      daemon.warned = true;
      log?.(`rpc input validation unavailable: ${String(error?.message ?? error)}`);
    }
    return null;
  }
}

// ── The context flows receive ───────────────────────────────────────────────

function randomSuffix() {
  return randomBytes(3).toString("hex");
}

function safeSlug(value, fallback = "work") {
  const text = String(value ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return text || fallback;
}

function safeJoin(cwd, rel) {
  const root = resolve(cwd);
  const path = resolve(root, String(rel ?? ""));
  if (path !== root && !path.startsWith(`${root}${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new Error(`path escapes the work folder: ${rel}`);
  }
  return path;
}

function fixtureRoot() {
  return fileURLToPath(new URL("./fixtures/", import.meta.url));
}

function katasRoot() {
  return process.env.FARO_FLOW_KATAS || join(homedir(), "Work", "katas");
}

function benchHome() {
  // rounds.sh hardcodes ~/.paseo-bench. Never fall back to PASEO_HOME: a shell that points it at
  // ~/.paseo must not send the bench at the user's own daemon.
  return process.env.FARO_BENCH_HOME || join(homedir(), ".paseo-bench");
}

/**
 * ctx for one arm of one item, exactly as CONTRACT.md lists it. `limitS` and the optional provider
 * are runner details, not contract members.
 */
export function createCtx({ round, arm, flow, item, log, limitS = DEFAULT_LIMIT_S, provider = "opencode" } = {}) {
  const emit = (log ?? (() => {}));
  const logLine = (...args) => emit(...args);
  const limit = Number(limitS) > 0 ? Number(limitS) : DEFAULT_LIMIT_S;

  const ctx = {
    round,
    arm,
    flow,
    item,
    log: logLine,
    limitS: limit,

    async workdir(name, fixture) {
      const dir = join(
        katasRoot(),
        `flows-${safeSlug(round, "round")}-${safeSlug(arm, "arm")}-${safeSlug(flow, "flow")}-${safeSlug(name ?? item, "item")}-${randomSuffix()}`,
      );
      mkdirSync(dir, { recursive: true });
      if (fixture) {
        const root = resolve(fixtureRoot());
        const source = resolve(root, String(fixture));
        if (source !== root && !source.startsWith(`${root}${process.platform === "win32" ? "\\" : "/"}`)) {
          throw new Error(`fixture escapes fixtures/: ${fixture}`);
        }
        if (!existsSync(source)) throw new Error(`fixture not found: ${fixture}`);
        if (statSync(source).isDirectory()) copyRecursive(source, dir);
        else copyRecursive(source, join(dir, basename(source)));
      }
      await runGit(["init", "-q"], dir, logLine);
      await runGit(["add", "-A"], dir, logLine);
      await runGit(["-c", "user.name=dev", "-c", "user.email=dev@localhost", "commit", "-qm", "Initial state", "--allow-empty"], dir, logLine);
      ctx.lastWorkdir = dir;
      return dir;
    },

    async workspace(cwd) {
      const payload = await daemonCall((client) => client.openProject(cwd), { timeoutMs: 180_000, label: "openProject" });
      let workspace = payload?.workspace ?? payload?.payload?.workspace ?? null;
      if (!workspace?.id) {
        const list = await daemonCall((client) => client.fetchWorkspaces({}), { timeoutMs: 60_000, label: "fetchWorkspaces" });
        const entries = (list?.entries ?? list?.workspaces ?? []).map((entry) => entry?.workspace ?? entry);
        workspace = entries.find((entry) => {
          const dir = entry.workspaceDirectory ?? entry.directory ?? entry.checkout?.cwd ?? "";
          return isInside(dir, cwd);
        });
      }
      if (!workspace?.id || !workspace.projectId) throw new Error(`no workspace registered for ${cwd}`);
      return { projectId: workspace.projectId, workspaceId: workspace.id };
    },

    async rpc(method, input, options = {}) {
      const contracts = await registryFor(logLine);
      if (contracts) {
        // Validate with the real schema but send the caller's value: the daemon parses it again,
        // so a transform in the contract must not be applied twice.
        const contract = contracts.get(method);
        if (!contract) throw new Error(`unknown RPC method "${method}"`);
        contract.input.parse(input);
      }
      return daemonCall((client) => client.invokePluginRpc("faro", method, input), {
        timeoutMs: (Number(options.timeoutS) || 300) * 1000,
        label: `rpc ${method}`,
      });
    },

    async poll(fn, options = {}) {
      const everyS = options.everyS == null ? 5 : Math.max(0, Number(options.everyS) || 0);
      const limitS = Number(options.limitS) > 0 ? Number(options.limitS) : limit;
      const deadline = Date.now() + limitS * 1000;
      const timeout = () => {
        const error = new Error(`poll timed out after ${limitS}s`);
        error.code = "TIMEOUT";
        return error;
      };
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0) throw timeout();
        let value;
        try {
          value = await withTimeout(fn(), left, "poll");
        } catch (error) {
          if (error?.code === "TIMEOUT") throw timeout();
          throw error;
        }
        if (value) return value;
        const after = deadline - Date.now();
        if (after <= 0) throw timeout();
        await sleep(Math.min(everyS * 1000, after));
      }
    },

    async paseoRun(options = {}) {
      const cwd = options.cwd;
      if (!cwd) throw new Error("paseoRun needs a cwd");
      const started = Date.now();
      const wantsModel = options.model !== null;
      const model = options.model ?? FLASH_MODEL;
      const thinking = options.thinking ?? "max";
      const mode = options.mode ?? "build";
      const title = options.title ?? `flowbench ${flow} ${item} ${arm}`;
      const args = ["run", "--home", benchHome(), "--cwd", cwd, "--title", title, "--json", "--wait-timeout", `${limit}s`];
      if (wantsModel) args.push("--provider", options.provider ?? provider, "--model", model);
      if (thinking) args.push("--thinking", thinking);
      if (mode) args.push("--mode", mode);
      args.push(options.prompt ?? "");
      const env = { ...process.env, PASEO_HOME: benchHome() };
      logLine(`paseo run ${flow}/${item}/${arm} in ${cwd}`);
      const run = await runProcess("paseo", args, { cwd, env, timeoutMs: (limit + 120) * 1000 });
      let agentId = extractAgentId(run.out);
      const settleS = options.settleS == null ? 60 : Math.max(0, Number(options.settleS) || 0);
      const last = await settle(ctx, cwd, { settleS, limitS: limit, started });
      let list = [];
      try {
        list = await ctx.agents(cwd);
      } catch (error) {
        logLine(`paseoRun agents failed: ${String(error?.message ?? error)}`);
      }
      if (!agentId) agentId = newestAgentId(list) ?? null;
      let text = "";
      if (agentId) {
        try {
          text = await ctx.agentText(agentId);
        } catch (error) {
          logLine(`paseoRun agentText failed: ${String(error?.message ?? error)}`);
        }
      }
      if (!text) text = extractPaseoText(run.out);
      const ms = (last ?? Date.now()) - started;
      logLine(`paseo run ended after ${Math.round(ms / 1000)}s code=${run.code}`);
      if (run.code !== 0 && !text) throw new Error(`paseo run exited ${run.code}: ${run.out.slice(-400)}`);
      if (run.code === 127) throw new Error(`paseo is not installed or not on PATH: ${run.out.slice(-400)}`);
      return { agentId, text, ms, code: run.code };
    },

    async plainRun(options = {}) {
      const cwd = options.cwd;
      if (!cwd) throw new Error("plainRun needs a cwd");
      const started = Date.now();
      const title = options.title ?? `flowbench ${flow} ${item} ${arm}`;
      const env = { ...process.env };
      delete env.PASEO_HOME;
      env.OPENCODE_CONFIG_CONTENT = '{"agent":{"build":{"tools":{"task":false},"permission":{"task":"deny"}}}}';
      const args = [
        "run",
        "--agent",
        "build",
        "-m",
        `${FLASH_MODEL}#max`,
        "--format",
        "json",
        "--auto",
        "--title",
        title,
        options.prompt ?? "",
      ];
      logLine(`opencode run ${flow}/${item}/${arm} in ${cwd}`);
      const run = await runProcess("opencode", args, { cwd, env, timeoutMs: limit * 1000 });
      const ms = Date.now() - started;
      const text = extractPlainText(run.out);
      logLine(`opencode run ended after ${Math.round(ms / 1000)}s code=${run.code}`);
      if (run.code !== 0 && !text) throw new Error(`opencode run exited ${run.code}: ${run.out.slice(-400)}`);
      if (run.code === 127) throw new Error(`opencode is not installed or not on PATH: ${run.out.slice(-400)}`);
      return { text, ms, code: run.code, agentId: null };
    },

    async agentText(agentId) {
      const payload = await daemonCall((client) => client.fetchAgentTimeline(agentId, { limit: 200, direction: "tail" }), {
        timeoutMs: 120_000,
        label: `fetchAgentTimeline ${agentId}`,
      });
      const entries = payload?.entries ?? [];
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const item = entries[index]?.item;
        if (item?.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) return item.text;
      }
      try {
        const fetched = await daemonCall((client) => client.fetchAgent(agentId), { timeoutMs: 60_000, label: `fetchAgent ${agentId}` });
        const agent = fetched?.agent ?? fetched;
        if (typeof agent?.lastMessage === "string" && agent.lastMessage.trim()) return agent.lastMessage;
      } catch {
        // The timeline is the contract; lastMessage is only a fallback.
      }
      return "";
    },

    async agents(cwd) {
      const payload = await daemonCall((client) => client.fetchAgents({ includeBackground: true, page: { limit: 200 } }), {
        timeoutMs: 120_000,
        label: "fetchAgents",
      });
      const entries = payload?.entries ?? payload?.agents ?? [];
      return entries
        .map((entry) => entry?.agent ?? entry)
        .filter((agent) => agent && isInside(agent.cwd, cwd))
        .map((agent) => ({
          id: agent.id,
          provider: agent.provider,
          model: agent.model ?? null,
          status: agent.status,
          title: agent.title ?? null,
          parentAgentId: agent.parentAgentId ?? agent.persistence?.parentAgentId ?? null,
          metadata: agent.metadata ?? null,
          createdAt: agent.createdAt ?? null,
          updatedAt: agent.updatedAt ?? null,
          lastUserMessageAt: agent.lastUserMessageAt ?? null,
        }));
    },

    async sh(cmd, options = {}) {
      const shell = process.platform === "win32" ? "cmd.exe" : "bash";
      const args = process.platform === "win32" ? ["/d", "/s", "/c", cmd] : ["-c", cmd];
      const run = await runProcess(shell, args, {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        timeoutMs: (Number(options.timeoutS) || 120) * 1000,
      });
      return { code: run.code, out: run.out };
    },

    cost(cwd) {
      try {
        return Promise.resolve(costFor(cwd));
      } catch (error) {
        logLine(`cost failed for ${cwd}: ${String(error?.message ?? error)}`);
        return Promise.resolve(emptyCost());
      }
    },

    async readFile(cwd, rel) {
      return readFile(safeJoin(cwd, rel), "utf8");
    },

    async writeFile(cwd, rel, text) {
      const path = safeJoin(cwd, rel);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, String(text ?? ""), "utf8");
    },
  };
  return ctx;
}

function copyRecursive(from, to) {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) {
      // answers.json is the hidden answer sheet; it never belongs in a folder an agent can see.
      if (entry === "answers.json") continue;
      copyRecursive(join(from, entry), join(to, entry));
    }
    return;
  }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

async function runGit(args, cwd, logLine) {
  const run = await runProcess("git", args, { cwd, timeoutMs: 60_000 });
  if (run.code !== 0 && args[0] !== "commit") {
    logLine?.(`git ${args[0]} failed (${run.code}): ${run.out.slice(-400)}`);
  }
  return run.code === 0;
}

function newestAgentId(agents) {
  const sorted = [...(agents ?? [])].sort((a, b) => {
    const at = String(a.lastUserMessageAt ?? a.updatedAt ?? a.createdAt ?? "");
    const bt = String(b.lastUserMessageAt ?? b.updatedAt ?? b.createdAt ?? "");
    return bt.localeCompare(at);
  });
  return sorted[0]?.id ?? null;
}

/** Wait until no agent under cwd has been busy for settleS, bounded by limitS+900 (roundds.sh). */
async function settle(ctx, cwd, { settleS, limitS, started }) {
  let lastBusy = Date.now();
  const hardStop = started + (limitS + 900) * 1000;
  for (;;) {
    let busy = 0;
    try {
      busy = busyAgents(await ctx.agents(cwd), cwd).length;
    } catch (error) {
      ctx.log(`settle agents failed: ${String(error?.message ?? error)}`);
    }
    if (busy > 0) lastBusy = Date.now();
    if (Date.now() - lastBusy >= settleS * 1000) return lastBusy;
    if (Date.now() >= hardStop) {
      ctx.log("settle hit the time limit");
      return Date.now();
    }
    await sleep(20_000);
  }
}

// ── Dry context: shape + real zod input validation, no daemon ───────────────

/**
 * The ctx handed to a flow's optional `dry(ctx)`. `rpc(method, input)` parses `input` with the real
 * contract and returns the parsed input; no daemon is contacted. Everything that would start work
 * throws, so a dry run cannot leave anything behind.
 */
export function createDryCtx({ round = "dry", arm = "dry", flow = "dry", item = null, log = () => {} } = {}) {
  const unavailable = (name) => async () => {
    throw new Error(`${name} is not available during --dry`);
  };
  return {
    round,
    arm,
    flow,
    item,
    limitS: 900,
    log,
    async rpc(method, input) {
      const contracts = await loadRpcContracts();
      return validateRpcInput(method, input, contracts);
    },
    workdir: unavailable("workdir"),
    workspace: unavailable("workspace"),
    poll: unavailable("poll"),
    paseoRun: unavailable("paseoRun"),
    plainRun: unavailable("plainRun"),
    agentText: unavailable("agentText"),
    agents: unavailable("agents"),
    sh: unavailable("sh"),
    cost: async () => emptyCost(),
    async readFile(cwd, rel) {
      return readFile(safeJoin(cwd, rel), "utf8");
    },
    async writeFile() {
      throw new Error("writeFile is not available during --dry");
    },
  };
}

export { benchHome, katasRoot };

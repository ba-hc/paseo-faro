// Runs every flow in bench/flows/flows against the bench daemon and the plain OpenCode arm.
// See bench/flows/CONTRACT.md for the module and result formats.
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_LIMIT_S,
  closeClient,
  createCtx,
  createDryCtx,
  emptyCost,
  withTimeout,
} from "./lib.mjs";

export const DEFAULT_ARMS = ["faro", "plain"];
export const MAX_LIMIT_S = 900;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// ── Arguments ───────────────────────────────────────────────────────────────

function splitList(value, flag) {
  const list = String(value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!list.length) throw new Error(`${flag} needs at least one value`);
  return [...new Set(list)];
}

/**
 * Parse `--round fl1 --flows council,hive --arms faro,plain --par 3 --items q1 --list --dry`.
 * Unknown flags and missing values throw instead of being ignored.
 */
export function parseArgs(argv = []) {
  const args = {
    round: null,
    flows: null,
    arms: [...DEFAULT_ARMS],
    par: 3,
    items: null,
    list: false,
    dry: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = String(argv[index]);
    if (!token.startsWith("--") && token !== "-h") throw new Error(`unexpected argument: ${token}`);
    const equals = token.indexOf("=");
    const flag = equals === -1 ? token : token.slice(0, equals);
    let value = equals === -1 ? undefined : token.slice(equals + 1);
    const takeValue = () => {
      if (value !== undefined) return value;
      index += 1;
      if (index >= argv.length) throw new Error(`${flag} needs a value`);
      return String(argv[index]);
    };
    switch (flag) {
      case "--round":
        args.round = takeValue();
        break;
      case "--flows":
        args.flows = splitList(takeValue(), flag);
        break;
      case "--arms":
        args.arms = splitList(takeValue(), flag);
        break;
      case "--items":
        args.items = splitList(takeValue(), flag);
        break;
      case "--par": {
        const raw = takeValue();
        if (!/^\d+$/.test(raw)) throw new Error("--par must be a whole number");
        args.par = Number(raw);
        break;
      }
      case "--list":
        args.list = true;
        break;
      case "--dry":
        args.dry = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`unknown flag: ${flag}`);
    }
  }
  if (args.par < 1) throw new Error("--par must be at least 1");
  for (const arm of args.arms) {
    if (arm !== "faro" && arm !== "plain") throw new Error(`unknown arm: ${arm}`);
  }
  return args;
}

function assertRoundId(round) {
  if (!round || !SAFE_ID.test(round)) throw new Error(`bad round id: ${round}`);
  return round;
}

// ── Flow loading and shape checks ───────────────────────────────────────────

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Every reason a default export cannot run; an empty array means the contract's shape is met. */
export function validateFlow(flow, fileName) {
  const errors = [];
  const expected = String(fileName ?? "").replace(/\.mjs$/, "");
  if (!flow || typeof flow !== "object" || Array.isArray(flow)) {
    return [`${fileName}: default export must be an object`];
  }
  if (flow.id !== expected) errors.push(`id "${flow.id}" must equal the file name "${expected}"`);
  if (typeof flow.id !== "string" || (!KEBAB.test(flow.id) && !/^_[a-z0-9-]+$/.test(flow.id))) {
    errors.push(`id "${flow.id}" must be kebab-case (or _example)`);
  }
  if (typeof flow.title !== "string" || !flow.title.trim()) errors.push("title must be a non-empty string");
  if (flow.kind !== "quality" && flow.kind !== "smoke") errors.push(`kind must be quality or smoke, got ${flow.kind}`);
  if (!Number.isFinite(flow.limitS) || flow.limitS <= 0 || flow.limitS > MAX_LIMIT_S) {
    errors.push(`limitS must be a number in (0, ${MAX_LIMIT_S}], got ${flow.limitS}`);
  }
  if (!Array.isArray(flow.items) || flow.items.length === 0) errors.push("items must be a non-empty array");
  else {
    const seen = new Set();
    flow.items.forEach((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        errors.push(`items[${index}] must be an object`);
        return;
      }
      if (typeof item.id !== "string" || !ITEM_ID.test(item.id)) errors.push(`items[${index}].id is not a safe id`);
      else if (seen.has(item.id)) errors.push(`duplicate item id "${item.id}"`);
      else seen.add(item.id);
    });
  }
  if (typeof flow.faro !== "function") errors.push("faro must be a function");
  if (flow.kind === "quality" && typeof flow.plain !== "function") errors.push("a quality flow needs plain()");
  if (typeof flow.score !== "function") errors.push("score must be a function");
  for (const name of ["setup", "dry", "plain"]) {
    if (flow[name] !== undefined && typeof flow[name] !== "function") errors.push(`${name} must be a function when present`);
  }
  return errors;
}

export function flowsDir() {
  return fileURLToPath(new URL("./flows/", import.meta.url));
}

/**
 * Import every flows/*.mjs. Names starting with `_` are skipped unless asked for by name.
 * Bad modules become entries in `errors`; the good ones still run.
 */
export async function loadFlows(dir = flowsDir(), names = null) {
  const selected = names ? new Set(names.map((name) => String(name).replace(/\.mjs$/, ""))) : null;
  const flows = [];
  const errors = [];
  let files;
  try {
    files = readdirSync(dir).filter((file) => file.endsWith(".mjs")).sort();
  } catch (error) {
    return { flows, errors: [{ file: dir, message: `cannot read flows dir: ${String(error?.message ?? error)}` }] };
  }
  for (const file of files) {
    const id = file.slice(0, -4);
    if (selected) {
      if (!selected.has(id)) continue;
      selected.delete(id);
    } else if (id.startsWith("_")) {
      continue;
    }
    let module;
    try {
      module = await import(pathToFileURL(join(dir, file)).href);
    } catch (error) {
      errors.push({ file, message: `import failed: ${String(error?.message ?? error).split("\n")[0]}` });
      continue;
    }
    const problems = validateFlow(module.default, file);
    if (problems.length) errors.push({ file, message: problems.join("; ") });
    else flows.push(module.default);
  }
  if (selected) {
    for (const missing of selected) errors.push({ file: `${missing}.mjs`, message: "flow file not found" });
  }
  return { flows, errors };
}

// ── Results ─────────────────────────────────────────────────────────────────

export function flowsOutRoot(env = process.env) {
  return env.FARO_FLOWBENCH_OUT || join(homedir(), ".cache", "kata-runner", "flows");
}

export function roundDirectory(round, root = flowsOutRoot()) {
  return join(root, assertRoundId(round));
}

export function resultFile(roundDir, flowId, itemId, arm) {
  return join(roundDir, flowId, itemId, `${arm}.json`);
}

export function first4k(value) {
  const text = String(value ?? "");
  return text.length <= 4096 ? text : text.slice(0, 4096);
}

/** `score()` returns { score, max } for quality or { pass } for smoke; keep bad values from crashing. */
export function normalizeScore(kind, value) {
  if (kind === "smoke") {
    return { pass: value?.pass === true, details: String(value?.details ?? "") };
  }
  const score = Number(value?.score);
  const max = Number(value?.max ?? 1);
  if (!Number.isFinite(score) || !Number.isFinite(max) || max <= 0) {
    return { score: 0, max: 1, details: `invalid score: ${safeJson(value)}` };
  }
  return { score, max, details: String(value?.details ?? "") };
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function stamp() {
  return new Date().toISOString();
}

function appendLine(path, line) {
  appendFileSync(path, `${String(line).replace(/\r?\n/g, " ")}\n`);
}

function oneLine(value) {
  return String(value ?? "").replace(/\r?\n/g, " ").slice(0, 500);
}

/**
 * Run setup + one arm, score it, read the cost, and record the result. This never throws: a broken
 * flow becomes an `error` result and the round continues.
 */
export async function runArm({ flow, item, arm, round, log = () => {}, limitS = flow.limitS ?? DEFAULT_LIMIT_S }) {
  const kind = flow.kind;
  const ctx = createCtx({ round, arm, flow: flow.id, item: item.id, log, limitS });
  const started = Date.now();
  let cwd;
  let output = "";
  let error = null;
  let scored = null;
  let ms = 0;
  let prep;
  try {
    // Safety net only: paseoRun's own settle cap is limitS+900, so a healthy arm never reaches this.
    const capS = (Number(limitS) || DEFAULT_LIMIT_S) + 1_200;
    const returned = await withTimeout(
      (async () => {
        prep = typeof flow.setup === "function" ? await flow.setup(ctx, item) : undefined;
        cwd = prep?.cwd ?? item?.cwd;
        const fn = arm === "faro" ? flow.faro : flow.plain;
        if (typeof fn !== "function") throw new Error(`flow ${flow.id} has no ${arm}()`);
        return await fn(ctx, item, prep);
      })(),
      capS * 1000,
      `arm ${flow.id}/${item.id}/${arm}`,
    );
    const result = returned && typeof returned === "object" && !Array.isArray(returned) ? returned : { output: String(returned ?? "") };
    output = String(result.output ?? "");
    scored = normalizeScore(kind, flow.score(item, result, prep));
  } catch (failure) {
    error = String(failure?.stack ?? failure?.message ?? failure);
    scored = kind === "smoke" ? { pass: false, details: error.split("\n")[0] } : { score: 0, max: 1, details: error.split("\n")[0] };
  }
  ms = Date.now() - started;
  if (!cwd) cwd = ctx.lastWorkdir;

  let cost = emptyCost();
  if (cwd) {
    try {
      cost = await withTimeout(ctx.cost(cwd), 30_000, "cost");
    } catch (failure) {
      log(`cost failed for ${flow.id}/${item.id}/${arm}: ${String(failure?.message ?? failure)}`);
    }
  }

  const row = {
    flow: flow.id,
    title: flow.title,
    item: item.id,
    arm,
    kind,
    ms,
    usd: Number(cost?.usd) || 0,
    tokens: cost?.tokens ?? emptyCost().tokens,
    sessions: Number(cost?.sessions) || 0,
    details: scored?.details ?? "",
    output: first4k(output),
    error,
  };
  if (kind === "smoke") row.pass = scored?.pass === true;
  else {
    row.score = Number(scored?.score) || 0;
    row.max = Number(scored?.max) || 1;
  }
  return row;
}

function recordResult(roundDir, row, log) {
  const path = resultFile(roundDir, row.flow, row.item, row.arm);
  mkdirSync(join(roundDir, row.flow, row.item), { recursive: true });
  writeFileSync(path, `${JSON.stringify(row, null, 2)}\n`, "utf8");
  const score = row.kind === "smoke" ? (row.pass ? "PASS" : "FAIL") : `${round3(row.score)}/${round3(row.max)}`;
  appendLine(
    join(roundDir, "progress.log"),
    `${stamp()}\t${row.flow}\t${row.item}\t${row.arm}\t${row.error ? "error" : "ok"}\t${row.ms}ms\t$${Number(row.usd).toFixed(6)}\t${score}\t${oneLine(row.details)}`,
  );
  log(`${row.flow}/${row.item}/${row.arm} ${row.error ? "error" : "ok"} ${Math.round(row.ms / 1000)}s ${score}`);
  return path;
}

function round3(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

/** Items of different flows run in parallel; a worker takes one whole item (its arms stay sequential). */
export async function runPool(tasks, par, onError) {
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, par), Math.max(1, tasks.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= tasks.length) return;
      try {
        await tasks[index]();
      } catch (error) {
        onError?.(error);
      }
    }
  });
  await Promise.all(workers);
}

function formatFlowList(flows) {
  return flows
    .map((flow) => `${flow.id}\t${flow.kind}\t${flow.limitS}s\t${flow.items.length} items\t${flow.title}`)
    .join("\n");
}

function printUsage() {
  const lines = [
    "usage: node bench/flows/run.mjs --round <id> [options]",
    "       node bench/flows/run.mjs --list",
    "       node bench/flows/run.mjs --dry [--flows a,b]",
    "",
    "  --round <id>      folder under ~/.cache/kata-runner/flows (required to run)",
    "  --flows a,b       flow ids (default: every file not starting with _)",
    "  --arms faro,plain arms to run (default: both; smoke flows only run faro)",
    "  --par <n>         items in parallel across flows (default 3)",
    "  --items q1,q2     only these item ids",
    "  --list            print every flow, kind, limit and items",
    "  --dry             validate shapes and flow.dry(ctx) RPC inputs, start nothing",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function dryRun(args) {
  const { flows, errors } = await loadFlows(flowsDir(), args.flows);
  for (const flow of flows) {
    try {
      if (typeof flow.dry === "function") {
        await withTimeout(flow.dry(createDryCtx({ flow: flow.id, log: () => {} })), 180_000, `${flow.id}.dry`);
      }
      process.stdout.write(`ok   ${flow.id} (${flow.kind}, ${flow.items.length} items, ${flow.limitS}s)\n`);
    } catch (error) {
      errors.push({ file: `${flow.id}.mjs`, message: `dry() failed: ${String(error?.message ?? error).split("\n")[0]}` });
    }
  }
  for (const error of errors) process.stderr.write(`FAIL ${error.file}: ${error.message}\n`);
  if (errors.length) {
    process.stderr.write(`dry: ${errors.length} problem${errors.length === 1 ? "" : "s"}\n`);
    return 1;
  }
  process.stdout.write(`dry: ${flows.length} flow${flows.length === 1 ? "" : "s"} ok\n`);
  return 0;
}

async function listRun(args) {
  let names = args.flows;
  if (!names) {
    try {
      names = readdirSync(flowsDir())
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => file.slice(0, -4));
    } catch {
      names = [];
    }
  }
  const { flows, errors } = await loadFlows(flowsDir(), names);
  if (flows.length) process.stdout.write(`${formatFlowList(flows)}\n`);
  for (const error of errors) process.stderr.write(`FAIL ${error.file}: ${error.message}\n`);
  return errors.length ? 1 : 0;
}

async function realRun(args) {
  const round = assertRoundId(args.round);
  const loaded = await loadFlows(flowsDir(), args.flows);
  for (const error of loaded.errors) process.stderr.write(`FAIL ${error.file}: ${error.message}\n`);
  if (!loaded.flows.length) {
    process.stderr.write("no runnable flows\n");
    return 1;
  }
  const roundDir = roundDirectory(round);
  mkdirSync(roundDir, { recursive: true });
  const runLog = join(roundDir, "run.log");
  const log = (...parts) => appendLine(runLog, `${stamp()} ${parts.map((part) => (typeof part === "string" ? part : safeJson(part))).join(" ")}`);

  const wantedItems = args.items ? new Set(args.items) : null;
  const flows = [];
  const tasks = [];
  for (const flow of loaded.flows) {
    const items = flow.items.filter((item) => !wantedItems || wantedItems.has(item.id));
    if (!items.length) continue;
    const arms = flow.kind === "smoke" ? ["faro"] : args.arms.filter((arm) => typeof flow[arm] === "function");
    if (!arms.length) {
      log(`skip ${flow.id}: none of the requested arms exist`);
      continue;
    }
    flows.push({ flow, items, arms });
    for (const item of items) {
      tasks.push(async () => {
        for (const arm of arms) {
          try {
            const row = await runArm({ flow, item, arm, round, log, limitS: flow.limitS });
            recordResult(roundDir, row, log);
          } catch (failure) {
            // recordResult/runArm are defensive, but a broken disk or logger must not end the round.
            log(`arm failed ${flow.id}/${item.id}/${arm}: ${String(failure?.stack ?? failure)}`);
          }
        }
      });
    }
  }
  if (!tasks.length) {
    process.stderr.write("no items matched --items / the loaded flows\n");
    return 1;
  }
  log(`round ${round}: ${flows.length} flows, ${tasks.length} items, par ${args.par}, arms ${args.arms.join(",")}`);
  await runPool(tasks, args.par, (error) => log(`pool error: ${String(error?.stack ?? error)}`));
  writeFileSync(join(roundDir, "DONE"), `${stamp()}\n`, "utf8");
  await closeClient();
  process.stdout.write(`round ${round} done: ${roundDir}\n`);
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    printUsage();
    return 0;
  }
  if (args.list) return listRun(args);
  if (args.dry) return dryRun(args);
  if (!args.round) throw new Error("--round is required (or use --list / --dry)");
  return realRun(args);
}

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(fileURLToPath(new URL(import.meta.url))).href === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(async (error) => {
      process.stderr.write(`${String(error?.stack ?? error)}\n`);
      try {
        await closeClient();
      } catch {
        // The process is exiting anyway.
      }
      process.exitCode = 2;
    });
}

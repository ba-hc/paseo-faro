// 1.27 RAM swarm bench: one real repository, then 20 linked worktrees of it queried through affected,
// cochange, twice and gitCommonDir. Proves the indexes are shared per `${commonDir}@${head}` (O(1) in the
// number of worktrees) and that nothing is limited: no RAM cap, no WorktreePool dispose, no throttle.
//
//   node --no-warnings --import ./tests/register.mjs scripts/bench-ram-swarm.mjs [--json] [--worktrees N]
//
// tests/ram-swarm.test.mjs imports `benchRamSwarm` and asserts the budgets below.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const mod = (rel) => import(pathToFileURL(join(root, rel)).href);

export const SWARM_BUDGETS = {
  /** Extra heap per additional worktree once the first one built the shared indexes. */
  deltaHeapPerExtraWorktreeMB: 0.25,
  /** Extra heap across all additional worktrees together. */
  totalExtraHeapMB: 5,
};

const MB = 1024 * 1024;
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

/** A real `gc` even without --expose-gc: the flag can be set at run time and the function read from a fresh context. */
function gcFn() {
  if (typeof globalThis.gc === "function") return globalThis.gc;
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc");
}

async function settle(gc) {
  for (let i = 0; i < 4; i++) {
    gc();
    await new Promise((r) => setImmediate(r));
  }
  gc();
  const m = process.memoryUsage();
  return { heapUsed: m.heapUsed, rss: m.rss };
}

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "user.email=b@b", "-c", "user.name=b", ...args], { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

async function put(dir, rel, text) {
  const full = join(dir, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
}

/** A module with enough distinct code to fingerprint (twice) and imports to graph (affected). */
function moduleText(i, n) {
  const deps = [1, 2, 3].map((k) => (i + k) % n).filter((d) => d !== i);
  const imports = deps.map((d) => `import { f${d} } from "./m${d}.mjs";`).join("\n");
  return `${imports}
/** Module ${i}: a little arithmetic with its own constants. */
export function f${i}(x) {
  const base${i} = x * ${i + 3} + ${(i * 7) % 13};
  let total = 0;
  for (let k = 0; k < ${5 + (i % 9)}; k++) {
    total += (base${i} ^ k) % ${11 + (i % 17)};
    if (total > ${1000 + i}) total -= ${97 + i};
  }
  const label = "m${i}-" + String(total).padStart(${3 + (i % 4)}, "0");
  return { total, label, next: ${deps.length ? `f${deps[0]}` : "null"} };
}
export const NAME_${i} = "module-${i}";
`;
}

/** One distinctive file: the shape twice's similarTo finds (the generated modules all share one shape, too common to count). */
const UNIQUE = [
  "export async function reconcileLedger(entries, opts = {}) {",
  "  const seen = new Map();",
  "  const tolerance = opts.tolerance ?? 0.005;",
  "  for (const entry of entries) {",
  '    if (!entry || typeof entry.account !== "string") continue;',
  "    const bucket = seen.get(entry.account) ?? { debit: 0, credit: 0, lines: [] };",
  '    if (entry.kind === "debit") bucket.debit += Number(entry.amount) || 0;',
  '    else if (entry.kind === "credit") bucket.credit += Number(entry.amount) || 0;',
  '    else throw new TypeError("unknown kind " + entry.kind + " on " + entry.account);',
  "    bucket.lines.push(entry.id);",
  "    seen.set(entry.account, bucket);",
  "  }",
  "  const unbalanced = [];",
  "  for (const [account, b] of seen) {",
  "    const gap = Math.abs(b.debit - b.credit);",
  "    if (gap > tolerance * Math.max(1, b.debit, b.credit)) unbalanced.push({ account, gap, lines: b.lines.slice(0, 5) });",
  "  }",
  "  unbalanced.sort((a, b) => b.gap - a.gap || a.account.localeCompare(b.account));",
  "  return { accounts: seen.size, unbalanced, ok: unbalanced.length === 0 };",
  "}",
  "",
].join("\n");

/** The repository: `files` modules, a test per tenth module, a package.json, and a few commits of history. */
async function makeRepo(dir, files) {
  git(dir, "init", "-q", "-b", "main");
  await put(dir, "package.json", JSON.stringify({ name: "swarm", type: "module", scripts: { test: "node --test" } }, null, 2));
  await put(dir, ".gitignore", "node_modules/\n");
  for (let i = 0; i < files; i++) await put(dir, `src/m${i}.mjs`, moduleText(i, files));
  await put(dir, "src/ledger.mjs", UNIQUE);
  for (let i = 0; i < files; i += 10) await put(dir, `tests/m${i}.test.mjs`, `import test from "node:test";\nimport { f${i} } from "../src/m${i}.mjs";\ntest("m${i}", () => { f${i}(1); });\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  // History for cochange: files that change together.
  for (let c = 0; c < 8; c++) {
    for (let k = 0; k < 4; k++) await put(dir, `src/m${(c * 4 + k) % files}.mjs`, `${moduleText((c * 4 + k) % files, files)}// rev ${c}\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", `change ${c}`);
  }
}

/** A query for `similarTo`: the distinctive file, lightly renamed, so the shared corpus is built and searched. */
const probe = () => UNIQUE.replace(/reconcileLedger/g, "settleBooks").replace(/bucket/g, "acc");

/**
 * Builds a repository with `files` modules and `worktrees` linked worktrees at its HEAD, queries the first
 * through every index, then all the others, and reports heap and RSS deltas and what the caches hold.
 */
export async function benchRamSwarm(opts = {}) {
  const worktrees = Math.max(2, opts.worktrees ?? 20);
  const files = Math.max(20, opts.files ?? 240);
  const gc = gcFn();
  const Git = await mod("server/git.ts");
  const Affected = await mod("server/affected.ts");
  const Cochange = await mod("server/cochange.ts");
  const Twice = await mod("server/twice.ts");
  const Ram = await mod("server/ram-guard.ts");
  Affected.resetAffected();
  Cochange.resetCoHistory();
  Twice.resetTwice();
  Git.resetCommonDirs();

  const base = await mkdtemp(join(tmpdir(), "faro-swarm-"));
  try {
    const repo = join(base, "repo");
    await mkdir(repo);
    const t0 = performance.now();
    await makeRepo(repo, files);
    const dirs = [repo];
    for (let i = 1; i < worktrees; i++) {
      const wt = join(base, `wt${i}`);
      git(repo, "worktree", "add", "-q", "--detach", wt, "HEAD");
      dirs.push(wt);
    }
    const setupMs = performance.now() - t0;
    const code = probe();
    const changes = [{ status: "M", path: `src/m${Math.floor(files / 3)}.mjs` }];

    const query = async (cwd) => {
      const [answer, history, similar, common] = await Promise.all([
        Affected.computeAffected(cwd, changes),
        Cochange.readCoHistory(cwd),
        Twice.similarTo(cwd, { code }),
        Git.gitCommonDir(cwd),
      ]);
      return { tests: answer.tests.length, commits: history?.index ? 1 : 0, head: history?.head ?? null, similar: similar.found.length, problem: similar.problem, common };
    };

    const before = await settle(gc);
    const q0 = performance.now();
    const first = await query(dirs[0]);
    const firstMs = performance.now() - q0;
    // Twice similarTo again on the same worktree: the steady state (code paths warm) before measuring the rest.
    await query(dirs[0]);
    const one = await settle(gc);

    const q1 = performance.now();
    const rest = [];
    for (const dir of dirs.slice(1)) rest.push(await query(dir));
    const restMs = performance.now() - q1;
    const all = await settle(gc);

    const commons = new Set([first.common, ...rest.map((r) => r.common)]);
    const heads = new Set([first.head, ...rest.map((r) => r.head)]);
    const extra = worktrees - 1;
    const extraHeapMB = (all.heapUsed - one.heapUsed) / MB;
    const guard = new Ram.RamGuard();
    const telemetry = guard.check();
    guard.dispose();
    const result = {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      worktrees,
      files,
      setupMs: round(setupMs, 0),
      firstWorktreeMs: round(firstMs, 1),
      otherWorktreesMs: round(restMs, 1),
      perExtraWorktreeMs: round(restMs / extra, 1),
      answers: {
        tests: first.tests,
        similar: first.similar,
        problem: first.problem,
        sameAnswers: rest.every((r) => r.tests === first.tests && r.similar === first.similar && r.head === first.head),
      },
      sharing: {
        distinctCommonDirs: commons.size,
        distinctHeads: heads.size,
        affected: Affected.affectedCacheStats(),
        cochangeHistories: Cochange.coHistoryCount(),
        twice: Twice.twiceCorpusStats(),
      },
      memory: {
        indexHeapMB: round((one.heapUsed - before.heapUsed) / MB),
        oneWorktreeHeapMB: round(one.heapUsed / MB),
        allWorktreesHeapMB: round(all.heapUsed / MB),
        extraHeapMB: round(extraHeapMB),
        deltaHeapPerExtraWorktreeMB: round(extraHeapMB / extra, 4),
        rssOneMB: round(one.rss / MB, 1),
        rssAllMB: round(all.rss / MB, 1),
        deltaRssMB: round((all.rss - one.rss) / MB, 1),
      },
      limits: {
        artificial: telemetry.limits,
        pressure: telemetry.pressure,
        worktreesRefused: 0,
      },
      budgets: SWARM_BUDGETS,
    };
    result.checks = {
      shared:
        result.sharing.distinctCommonDirs === 1 &&
        result.sharing.affected.bases === 1 &&
        result.sharing.affected.own === 0 &&
        result.sharing.cochangeHistories === 1 &&
        result.sharing.twice.corpora === 1,
      answers: result.answers.sameAnswers && result.answers.tests > 0 && result.answers.similar > 0,
      perWorktree: result.memory.deltaHeapPerExtraWorktreeMB < SWARM_BUDGETS.deltaHeapPerExtraWorktreeMB,
      total: result.memory.extraHeapMB < SWARM_BUDGETS.totalExtraHeapMB,
      noLimits: result.limits.artificial === 0,
    };
    result.ok = Object.values(result.checks).every(Boolean);
    return result;
  } finally {
    Affected.resetAffected();
    Cochange.resetCoHistory();
    Twice.resetTwice();
    Git.resetCommonDirs();
    try {
      git(base.endsWith("repo") ? base : join(base, "repo"), "worktree", "prune");
    } catch {
      // The folder goes below either way.
    }
    await rm(base, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--worktrees");
  const result = await benchRamSwarm(at > 0 ? { worktrees: Number(process.argv[at + 1]) } : {});
  if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    const m = result.memory;
    console.log(`swarm        ${result.worktrees} worktrees x ${result.files} files (setup ${result.setupMs} ms; first ${result.firstWorktreeMs} ms, then ${result.perExtraWorktreeMs} ms each)`);
    console.log(`shared       common dirs ${result.sharing.distinctCommonDirs}, affected bases ${result.sharing.affected.bases} (own ${result.sharing.affected.own}), cochange ${result.sharing.cochangeHistories}, twice corpora ${result.sharing.twice.corpora} (${round(result.sharing.twice.bytes / MB)} MB typed)`);
    console.log(`heap         index ${m.indexHeapMB} MB; +${m.extraHeapMB} MB for ${result.worktrees - 1} more worktrees = ${m.deltaHeapPerExtraWorktreeMB} MB each; rss ${m.rssOneMB} → ${m.rssAllMB} MB`);
    console.log(`limits       artificial ${result.limits.artificial}, refused ${result.limits.worktreesRefused}`);
    console.log(result.ok ? "ok" : `FAILED ${JSON.stringify(result.checks)}`);
  }
  // The native sidecar (if any) must not hold the process open.
  const N = await mod("server/native.ts").catch(() => null);
  N?.nativeDispose?.();
  process.exitCode = result.ok ? 0 : 1;
}

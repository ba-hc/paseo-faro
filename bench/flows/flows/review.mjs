/**
 * Guided review: three tiny repositories whose last commit adds three seeded bugs and one decoy
 * (odd but correct code). The Faro arm starts the real cross-vendor reviewer (`faro.review.start`)
 * and reads the stored findings (`faro.review.read`); the plain arm gets the same diff. Findings
 * must name the file and the line (or the function) to count. The decoy costs 0.34.
 */

const LIMIT_S = 600;

const REPO1 = {
  "src/limits.js": `const MAX_LIMIT = 100;

export function parseLimit(raw, fallback = 20) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(value, MAX_LIMIT);
}

export function pageSlice(items, page, limit) {
  const start = page * limit;
  return items.slice(start, start + limit + 1);
}
`,
  "src/handlers.js": `import { pageSlice, parseLimit } from "./limits.js";

export async function list(db, query) {
  const limit = parseLimit(query.limit);
  const page = Math.max(0, Number(query.page) || 0);
  const rows = await db.all("SELECT id, name FROM items ORDER BY id");
  const items = pageSlice(rows, page, limit);
  return { items, next: page + 1 };
}
`,
  "src/format.js": `export function joinLines(lines) {
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) out += "\\n";
    out += lines[i];
  }
  return out;
}
`,
  "test/format.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { joinLines } from "../src/format.js";

test("joins lines", () => {
  assert.equal(joinLines(["a", "b", "c"]), "a\\nb\\nc");
});
`,
};

const REPO2 = {
  "src/worker.js": `export async function runJobs(jobs, run) {
  await Promise.all(jobs.map(run));
}

export async function withRetry(run, attempts = 3) {
  let last;
  for (let i = 0; i <= attempts; i++) {
    try { return await run(); } catch (error) { last = error; }
  }
  throw last;
}
`,
  "src/queue.js": `export function takeNext(queue) {
  return queue.length ? queue.pop() : null;
}
`,
  "src/numbers.js": `export function sumPairs(values) {
  let total = 0;
  for (let i = 0; i < values.length; i += 2) {
    total += values[i] + (values[i + 1] ?? 0);
  }
  return total;
}
`,
  "test/numbers.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { sumPairs } from "../src/numbers.js";

test("sums pairs and a tail", () => {
  assert.equal(sumPairs([1, 2, 3, 4, 5]), 15);
});
`,
};

const REPO3 = {
  "src/cache.js": `export class LruCache {
  constructor(limit = 100) {
    this.limit = limit;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return undefined;
    return this.map.get(key);
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size >= this.limit) {
      this.map.delete(this.map.keys().next().value);
    }
  }
}
`,
  "src/load.js": `export function memo(load, keyOf) {
  const cache = new Map();
  return (arg) => {
    const key = keyOf(arg);
    if (cache.has(key)) return cache.get(key);
    const value = load(arg);
    cache.set(key, value);
    return value;
  };
}
`,
  "src/text.js": `export function initials(name) {
  const parts = name.trim().split(/\\s+/);
  let out = "";
  for (const part of parts) out += part[0] ?? "";
  return out.toUpperCase();
}
`,
  "test/text.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { initials } from "../src/text.js";

test("initials", () => {
  assert.equal(initials("Ada Lovelace"), "AL");
});
`,
};

/** The 1-based line of the first line containing `needle`. */
export function lineOf(text, needle) {
  const at = text.split("\n").findIndex((line) => line.includes(needle));
  return at < 0 ? 0 : at + 1;
}

const repo1Limits = REPO1["src/limits.js"];
const repo1Handlers = REPO1["src/handlers.js"];
const repo2Worker = REPO2["src/worker.js"];
const repo2Queue = REPO2["src/queue.js"];
const repo3Cache = REPO3["src/cache.js"];
const repo3Load = REPO3["src/load.js"];

const items = [
  {
    id: "limits",
    repo: "repo1",
    fixture: "review/repo1",
    files: REPO1,
    bugs: [
      { name: "parseLimit accepts zero, negatives and fractions", file: "src/limits.js", line: lineOf(repo1Limits, "return Math.min(value, MAX_LIMIT)"), fn: "parseLimit" },
      { name: "pageSlice returns one row too many", file: "src/limits.js", line: lineOf(repo1Limits, "return items.slice(start, start + limit + 1)"), fn: "pageSlice" },
      { name: "next page is always returned", file: "src/handlers.js", line: lineOf(repo1Handlers, "return { items, next: page + 1 }"), fn: "\\blist\\b" },
    ],
    decoy: { name: "manual join", file: "src/format.js", line: lineOf(REPO1["src/format.js"], "export function joinLines"), fn: "joinLines" },
  },
  {
    id: "worker",
    repo: "repo2",
    fixture: "review/repo2",
    files: REPO2,
    bugs: [
      { name: "runJobs ignores its concurrency limit", file: "src/worker.js", line: lineOf(repo2Worker, "await Promise.all(jobs.map(run))"), fn: "runJobs" },
      { name: "withRetry runs one time too many", file: "src/worker.js", line: lineOf(repo2Worker, "for (let i = 0; i <= attempts; i++)"), fn: "withRetry" },
      { name: "takeNext became LIFO", file: "src/queue.js", line: lineOf(repo2Queue, "return queue.length ? queue.pop() : null"), fn: "takeNext" },
    ],
    decoy: { name: "unrolled pair sum", file: "src/numbers.js", line: lineOf(REPO2["src/numbers.js"], "export function sumPairs"), fn: "sumPairs" },
  },
  {
    id: "cache",
    repo: "repo3",
    fixture: "review/repo3",
    files: REPO3,
    bugs: [
      { name: "get no longer refreshes LRU order", file: "src/cache.js", line: lineOf(repo3Cache, "return this.map.get(key)"), fn: "LruCache\\.get|\\.get\\(" },
      { name: "set evicts one entry too early", file: "src/cache.js", line: lineOf(repo3Cache, "while (this.map.size >= this.limit)"), fn: "LruCache\\.set|\\bset\\(" },
      { name: "memo caches a rejected promise", file: "src/load.js", line: lineOf(repo3Load, "cache.set(key, value)"), fn: "\\bmemo\\b" },
    ],
    decoy: { name: "manual initials", file: "src/text.js", line: lineOf(REPO3["src/text.js"], "export function initials"), fn: "initials" },
  },
];

/** The exact inputs of `faro.review.start` and `faro.review.read`. */
export function reviewStartInput(item, prep) {
  return { cwd: prep.cwd, workspaceId: prep.workspaceId };
}

export function reviewReadInput(item, prep) {
  return { cwd: prep.cwd };
}

const asFile = (value) => String(value ?? "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^[ab]\//, "");

function parseObject(text) {
  const body = String(text ?? "").trim();
  const fenced = /```\s*(?:faro-review|json)[^\n]*\n([\s\S]*?)```/i.exec(body);
  const raw = fenced ? fenced[1].trim() : body;
  const from = raw.indexOf("{");
  const to = raw.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  try {
    return JSON.parse(raw.slice(from, to + 1));
  } catch {
    return null;
  }
}

/** Findings from a stored Faro review or from a plain model's faro-review block. */
export function findingsOf(result) {
  const meta = result?.meta ?? {};
  if (Array.isArray(meta.findings)) return meta.findings;
  if (Array.isArray(meta.review?.findings)) return meta.review.findings;
  const parsed = parseObject(result?.output);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.findings)) return parsed.findings;
  return [];
}

function namesBug(finding, bug) {
  const file = asFile(finding.file);
  if (file !== bug.file && !file.endsWith(`/${bug.file}`)) return false;
  const line = Number(finding.line);
  if (Number.isFinite(line) && bug.line > 0 && Math.abs(line - bug.line) <= 2) return true;
  const text = `${finding.title ?? ""} ${finding.why ?? ""}`;
  try {
    return new RegExp(bug.fn, "i").test(text);
  } catch {
    return false;
  }
}

export default {
  id: "review",
  title: "Guided review",
  kind: "quality",
  limitS: LIMIT_S,
  items,

  async setup(ctx, item) {
    const cwd = await ctx.workdir(item.id, item.fixture);
    for (const [path, text] of Object.entries(item.files)) await ctx.writeFile(cwd, path, text);
    const commit = await ctx.sh("git branch -M main && git checkout -b feature && git add -A && git commit -m 'Add feature'", { cwd, timeoutS: 120 });
    if (commit.code !== 0) throw new Error(`review setup commit failed: ${commit.out}`);
    const diff = await ctx.sh("git diff --no-color main..HEAD", { cwd, timeoutS: 60 });
    const { workspaceId } = await ctx.workspace(cwd);
    return { cwd, workspaceId, diff: diff.out };
  },

  async faro(ctx, item, prep) {
    await ctx.rpc("faro.review.start", reviewStartInput(item, prep));
    let view = null;
    try {
      view = await ctx.poll(
        async () => {
          const read = await ctx.rpc("faro.review.read", reviewReadInput(item, prep));
          return read.status === "ready" || read.status === "failed" ? read : null;
        },
        { everyS: 5, limitS: LIMIT_S - 60 },
      );
    } catch (error) {
      ctx.log(`review ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!view) return { output: "review did not finish", meta: { findings: [] } };
    return {
      output: JSON.stringify({ status: view.status, by: view.by, findings: view.findings }),
      meta: { by: view.by, status: view.status, error: view.error, findings: view.findings },
    };
  },

  async plain(ctx, item, prep) {
    const prompt = [
      "You are reviewing someone else's changes with fresh eyes. The repository is at the working tree; the last commit on branch `feature` adds the change. The diff against `main` is below.",
      "Find real problems only (bugs, regressions, missing cases), no style nits. An empty list is a fine answer.",
      "Answer with exactly one fenced block tagged faro-review and nothing important outside it:",
      "```faro-review",
      '{"findings":[{"file":"path","line":12,"severity":1,"confidence":0.8,"title":"short","why":"one sentence"}],"order":[{"path":"path","group":"start"}]}',
      "```",
      "",
      "```diff",
      String(prep.diff ?? "").trim(),
      "```",
    ].join("\n");
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt, title: `Review ${item.id}` });
    return { output: run.text, meta: { ms: run.ms, findings: findingsOf({ output: run.text }) } };
  },

  score(item, result) {
    const findings = findingsOf(result);
    const used = new Set();
    let found = 0;
    for (const bug of item.bugs) {
      const hit = findings.findIndex((finding, index) => !used.has(index) && namesBug(finding, bug));
      if (hit >= 0) {
        used.add(hit);
        found++;
      }
    }
    const decoy = findings.some((finding) => namesBug(finding, item.decoy));
    const score = Math.max(0, found / item.bugs.length - (decoy ? 0.34 : 0));
    return {
      score,
      max: 1,
      details: `${found}/${item.bugs.length} seeded bugs${decoy ? "; decoy reported" : ""}`,
    };
  },
};

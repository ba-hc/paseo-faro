/**
 * "Handle with care": which changed files does the repository's own history say break often?
 * Faro arm: `faro.fragile.read` over a seeded year of fix-heavy and calm commits; no model. Plain
 * arm: one model reads the same history. Score: F1 over the changed files that are fragile/watch.
 */
import { commitAll, faroMeta, initRepo, jsonOf, plainMeta, plainPrompt, scoreOf, slash, strings, writeFiles } from "../fixtures/analyzers/common.mjs";

const TRUTH = { ledger: ["src/ledger.mjs"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;
const LEDGER = ["export function total(rows) {", "  return rows.reduce((sum, row) => sum + row.amount, 0);", "}", ""].join("\n");
const STABLE = ["export function label(id) {", '  return `order-${id}`;', "}", ""].join("\n");

const DAY = 86_400_000;
const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString();

const HISTORY = [
  ["fix: ledger rounds cents", daysAgo(50), ["ledger"]],
  ["feat: ledger export", daysAgo(45), ["ledger", "stable"]],
  ["fix: ledger retry on empty", daysAgo(38), ["ledger"]],
  ["docs: ledger note", daysAgo(30), ["ledger", "stable"]],
  ["fix: ledger reject bad rows", daysAgo(22), ["ledger"]],
  ["fix: ledger totals", daysAgo(15), ["ledger"]],
  ["feat: stable label", daysAgo(12), ["stable"]],
  ["feat: stable short label", daysAgo(8), ["stable"]],
  ["docs: stable note", daysAgo(4), ["stable"]],
];

const CHANGE = {
  "src/ledger.mjs": [
    "export function total(rows) {",
    "  return rows.reduce((sum, row) => sum + row.amount, 0);",
    "}",
    "",
    "export function average(rows) {",
    "  return rows.length ? total(rows) / rows.length : 0;",
    "}",
    "",
  ].join("\n"),
  "src/stable.mjs": ["export function label(id) {", '  return `order-${id}`;', "}", "", "export function shortLabel(id) {", "  return label(id).slice(0, 12);", "}", ""].join("\n"),
};

export function rpcInputs() {
  return [{ method: "faro.fragile.read", input: { cwd: "/tmp/faro-bench", scope: "branch" } }];
}

export default {
  id: "an-fragile",
  title: "Handle with care",
  kind: "quality",
  limitS: 300,
  items: [{ id: "ledger" }],

  async setup(ctx, item) {
    const cwd = await initRepo(ctx, item);
    await writeFiles(ctx, cwd, { "package.json": PACKAGE, "src/ledger.mjs": LEDGER, "src/stable.mjs": STABLE });
    await commitAll(ctx, cwd, "base");
    for (let i = 0; i < HISTORY.length; i++) {
      const [subject, date, files] = HISTORY[i];
      const written = {};
      if (files.includes("ledger")) written["src/ledger.mjs"] = `${LEDGER}\n// ledger revision ${i + 1}\n`;
      if (files.includes("stable")) written["src/stable.mjs"] = `${STABLE}\n// stable revision ${i + 1}\n`;
      await writeFiles(ctx, cwd, written);
      await commitAll(ctx, cwd, subject, date);
    }
    await ctx.sh("git checkout -q -b feature", { cwd });
    await writeFiles(ctx, cwd, CHANGE);
    return { cwd };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.fragile.read", { cwd: prep.cwd, scope: "branch" });
        return now.ready ? now : null;
      },
      { everyS: 2, limitS: 180 },
    );
    const fragile = (view.files ?? []).filter((file) => file.level !== "calm").map((file) => slash(file.path));
    return {
      output: JSON.stringify({ fragile: [...new Set(fragile)].sort() }),
      meta: faroMeta("faro.fragile.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      'The branch changes src/ledger.mjs and src/stable.mjs. Read `git log` for the last year: a file is fragile when fixes (subjects with fix, bug, hotfix, regression, revert or crash) are at least 4 and 30% of its commits, or when two fixes came within a week of a change. List only the changed files that are fragile or worth watching, not the calm ones.',
      '{"fragile":["src/example.mjs"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "fragile", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.fragile).map(slash);
    return scoreOf(TRUTH[item.id] ?? [], pred, "fragile files");
  },
};

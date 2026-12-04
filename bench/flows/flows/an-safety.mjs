/**
 * "Data at risk": the migration lines the branch adds that drop or rewrite data.
 * Faro arm: `faro.review.hard-checks` (its `data` findings), git only; no model. Plain arm: one model
 * reads the same migration. Score: F1 over the table/column targets, as written.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { migration: ["sessions", "users.legacy_id"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module" }, null, 2)}\n`;

const BASE = {
  "package.json": PACKAGE,
  "migrations/001_init.sql": [
    "CREATE TABLE users (",
    "  id INTEGER PRIMARY KEY,",
    "  email TEXT NOT NULL,",
    "  legacy_id TEXT",
    ");",
    "",
    "CREATE TABLE sessions (",
    "  id INTEGER PRIMARY KEY,",
    "  user_id INTEGER NOT NULL",
    ");",
    "",
  ].join("\n"),
};

const CHANGE = {
  "migrations/002_cleanup.sql": [
    "ALTER TABLE users DROP COLUMN legacy_id;",
    "DROP TABLE sessions;",
    "CREATE INDEX users_email_idx ON users (email);",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [{ method: "faro.review.hard-checks", input: { cwd: "/tmp/faro-bench" } }];
}

export default {
  id: "an-safety",
  title: "Data at risk",
  kind: "quality",
  limitS: 180,
  items: [{ id: "migration" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.rpc("faro.review.hard-checks", { cwd: prep.cwd });
    const targets = (view.data ?? []).map((finding) => finding.target);
    return {
      output: JSON.stringify({ targets: [...new Set(targets)].sort() }),
      meta: faroMeta("faro.review.hard-checks"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The branch adds a SQL migration. Reading only what the branch adds, list every table or column whose stored data is destroyed or rewritten (DROP, TRUNCATE, DELETE with no limit, a destructive type change or rename), as written in the statement (`sessions`, `users.legacy_id`). Do not list an index or an addition.",
      '{"targets":["legacy_table","users.old_column"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "data-at-risk", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.targets);
    return scoreOf(TRUTH[item.id] ?? [], pred, "data targets");
  },
};

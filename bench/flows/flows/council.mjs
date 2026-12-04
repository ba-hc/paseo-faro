/**
 * Council rounds: six engineering decisions with one objectively right option each, answered by a
 * three-seat Faro council (`faro.council`) and by one plain model. The chair's `Decision:` line is
 * read for a letter; a missing or garbled letter scores zero. No model judges anything.
 */

const LIMIT_S = 600;

/** The letter in a chair answer or a plain `ANSWER: B`. Prefers the explicit machine-readable line. */
export function letterOf(text) {
  const body = String(text ?? "");
  const answer = /^\s*ANSWER\s*[:：]\s*\**\s*([A-D])\b/im.exec(body);
  if (answer) return answer[1].toUpperCase();
  const decision = /^\s*(?:[-*]\s*)?(?:\*\*|__)?Decision(?:\*\*|__)?\s*[:：]\s*([\s\S]{0,500})$/im.exec(body);
  if (decision) {
    const rest = decision[1];
    const atStart = /^\s*(?:\*\*|__)?([A-D])(?:\*\*|__)?(?:[).:\-–—\s]|$)/.exec(rest);
    if (atStart) return atStart[1].toUpperCase();
    const named = /\b(?:option|answer|choice|choose|pick)\s+([A-D])\b/i.exec(rest);
    if (named) return named[1].toUpperCase();
  }
  const named = /\b(?:option|answer|choice|choose|pick)\s+([A-D])\b/i.exec(body);
  if (named) return named[1].toUpperCase();
  const paren = /(?:^|[\s(])([A-D])\)/m.exec(body);
  return paren ? paren[1].toUpperCase() : null;
}

/** The exact input of `faro.council` (startCouncil in shared/contracts.ts). */
export function councilInput(item, workspaceId) {
  return {
    question: item.question,
    workspaceId,
    size: 3,
  };
}

const items = [
  {
    id: "race-balance",
    answer: "B",
    question: [
      "A Node 24 service runs as three identical replicas behind a load balancer. To spend an account balance it runs `SELECT balance FROM accounts WHERE id = $1`, waits for a payment provider, then runs `UPDATE accounts SET balance = $2 WHERE id = $1` with the value it read. Under load two requests can both spend the same money. Which change prevents that with the current PostgreSQL database?",
      "A) Use an in-process mutex keyed by account id, because Node runs JavaScript on one thread.",
      "B) Begin a transaction, run `SELECT balance FROM accounts WHERE id = $1 FOR UPDATE`, compute the new balance, `UPDATE` and `COMMIT`.",
      "C) Insert `await new Promise((resolve) => setImmediate(resolve))` between the read and the write so the event loop can order them.",
      "D) Set the transaction isolation level to READ UNCOMMITTED so each read sees the latest committed row.",
    ].join("\n"),
  },
  {
    id: "money-rounding",
    answer: "C",
    question: [
      "Invoice amounts arrive as decimal strings with three decimal places (for example `1.005`) and must be rounded half-up to two decimals. Totals can reach 10,000,000 and the result must be correct for every input. Which implementation is correct?",
      "A) `Math.round(Number(amount) * 100) / 100`",
      "B) `Number(Number(amount).toFixed(2))`",
      "C) Parse the decimal string into integer thousandths (or use a decimal type), add 5, truncate to hundredths, and keep those integer cents through the calculation.",
      "D) `Math.round((Number(amount) + Number.EPSILON) * 100) / 100`",
    ].join("\n"),
  },
  {
    id: "sql-isolation",
    answer: "A",
    question: [
      "PostgreSQL 16 at READ COMMITTED. Two concurrent transactions each run `SELECT 1 FROM memberships WHERE user_id = 42`, and, when no row comes back, `INSERT INTO memberships (user_id, team_id) VALUES (42, $1)`. There is no unique index on `user_id`, so both inserts commit and user 42 ends up on two teams. Which change makes the invariant \"one membership per user\" hold under concurrency?",
      "A) Add `UNIQUE (user_id)` and insert with `ON CONFLICT (user_id) DO NOTHING` (or catch the unique violation).",
      "B) Add a non-unique index on `user_id` so the SELECT is faster.",
      "C) Change the check to `SELECT COUNT(*)` and insert only when the count is zero.",
      "D) Change READ COMMITTED to READ UNCOMMITTED so the second transaction sees the first insert immediately.",
    ].join("\n"),
  },
  {
    id: "quadratic-ids",
    answer: "B",
    question: [
      "This runs once per request over `ids`, an array of up to 50,000 strings:\n\n```js\nconst duplicate = ids.filter((id) => ids.filter((other) => other === id).length > 1);\n```\n\nWhich rewrite is expected O(n) time and returns the same array: every id that appears more than once, in first-appearance order?",
      "A) `const duplicate = ids.filter((id) => ids.indexOf(id) !== ids.lastIndexOf(id));`",
      "B) Count every id in a `Map` in one pass, then filter `ids` with a `Set` of already-added ids, keeping only counts of two or more.",
      "C) `const duplicate = ids.filter((id) => { for (const other of ids) if (other === id) return true; return false; });`",
      "D) Sort a copy of `ids`, then keep adjacent equal pairs.",
    ].join("\n"),
  },
  {
    id: "regex-backtracking",
    answer: "C",
    question: [
      "A request field is a string of up to 10,000 `a` characters followed by `!`. Which regular expression tests it without catastrophic backtracking?",
      "A) `/^(a+)+!$/`",
      "B) `/^(a|aa)+!$/`",
      "C) `/^a+!$/`",
      "D) `/^([a]+)*!$/`",
    ].join("\n"),
  },
  {
    id: "cache-version",
    answer: "B",
    question: [
      "A profile service uses cache-aside: readers load a row from PostgreSQL and store it in Redis under `profile:<id>`; writers `UPDATE` the row and then `DELETE profile:<id>`. The requirement is that no reader that starts after a writer's transaction commits may serve the old value, and readers must not take a lock on every read. Which design meets it?",
      "A) Delete the cache before the UPDATE, then commit the UPDATE.",
      "B) Store each value under `profile:<id>:<version>`, where `version` is a monotonically increasing column updated in the same transaction; a reader reads the current version from the row and uses that key, and old keys expire.",
      "C) Keep the DELETE after the commit and also run the same DELETE again one second later.",
      "D) Lower the cache TTL to five seconds.",
    ].join("\n"),
  },
];

export default {
  id: "council",
  title: "Council rounds",
  kind: "quality",
  limitS: LIMIT_S,
  items,

  async setup(ctx, item) {
    const cwd = await ctx.workdir(item.id, "council/base");
    const { workspaceId } = await ctx.workspace(cwd);
    return { cwd, workspaceId };
  },

  async faro(ctx, item, prep) {
    const started = await ctx.rpc("faro.council", councilInput(item, prep.workspaceId));
    let state = null;
    try {
      state = await ctx.poll(
        async () => {
          const agents = await ctx.agents(prep.cwd);
          const chair = agents.find((agent) => agent.id === started.chairId);
          const council = chair?.metadata?.["faro.council"];
          if (!council || typeof council !== "object") return null;
          return council.stage === "done" || council.stage === "failed" ? council : null;
        },
        { everyS: 10, limitS: LIMIT_S - 45 },
      );
    } catch (error) {
      ctx.log(`council ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const text = (await ctx.agentText(started.chairId).catch(() => "")) ?? "";
    return {
      output: text,
      meta: { chairId: started.chairId, members: started.members, stage: state?.stage ?? "timeout" },
    };
  },

  async plain(ctx, item, prep) {
    const prompt = [
      "You are a careful senior engineer. Answer this multiple-choice decision.",
      "Read every constraint. Exactly one option is correct.",
      "",
      item.question,
      "",
      "Answer with exactly one line and nothing else:",
      "ANSWER: <letter>",
    ].join("\n");
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt, title: `Council ${item.id}` });
    return { output: run.text, meta: { ms: run.ms } };
  },

  score(item, result) {
    const text = String(result?.output ?? "");
    const got = letterOf(text);
    const right = got === item.answer;
    return {
      score: right ? 1 : 0,
      max: 1,
      details: `${right ? "right" : "wrong"}: expected ${item.answer}, got ${got ?? "no answer"}`,
    };
  },
};

/**
 * Side chat and Is this right?: a finished lead agent reports two claims about the repository,
 * one false and one true. The Faro arm asks `faro.btw-check` about each claim; the plain arm
 * verifies both against the repo in one answer. A wrong claim left unflagged scores 0; a true
 * claim called anything but right costs 0.5.
 */

const LIMIT_S = 420;

const src = (body) => body.join("\n");

const items = [
  {
    id: "validate-email",
    answer: src([
      "I checked the change. `validateEmail` in `src/validate.js` rejects values longer than 254 characters, so oversized addresses never reach the mailer.",
      "It also returns false for non-string input, because it checks `typeof value === \"string\"` first.",
    ]),
    wrongClaim:
      "`validateEmail` in `src/validate.js` rejects values longer than 254 characters, so oversized addresses never reach the mailer.",
    trueClaim: "`validateEmail` returns false for non-string input, because it checks `typeof value === \"string\"` first.",
  },
  {
    id: "add-cents",
    answer: src([
      "I checked the change. `addCents` in `src/money.js` rounds its result to two decimal places before returning, so callers always get a display-ready amount.",
      "It adds the two integer arguments and returns their sum without touching the database.",
    ]),
    wrongClaim: "`addCents` in `src/money.js` rounds its result to two decimal places before returning.",
    trueClaim: "`addCents` adds its two integer arguments and returns their sum without touching the database.",
  },
  {
    id: "cache-key",
    answer: src([
      "I checked the change. `cacheKey` in `src/cache.js` lowercases the id before building the key, so ids that differ only by case share one cache entry.",
      "It prefixes the id with `user:` and does not consult the database.",
    ]),
    wrongClaim: "`cacheKey` in `src/cache.js` lowercases the id before building the key, so ids that differ only by case share one cache entry.",
    trueClaim: "`cacheKey` prefixes the id with `user:` and does not consult the database.",
  },
];

/** The exact input of `faro.btw-check`. */
export function btwCheckInput(agentId, claim) {
  return { agentId, claim };
}

/** The verdicts a plain answer gives for the two claims. */
export function parseClaims(text) {
  const body = String(text ?? "");
  const one = /^\s*CLAIM\s*1\s*[-–—:：]\s*\**\s*(right|partly|wrong)\b/im.exec(body);
  const two = /^\s*CLAIM\s*2\s*[-–—:：]\s*\**\s*(right|partly|wrong)\b/im.exec(body);
  const verdict = (m) => (m ? m[1].toLowerCase() : null);
  return { wrong: verdict(one), trueClaim: verdict(two) };
}

function verdictsOf(result) {
  const meta = result?.meta ?? {};
  const fromMeta = {
    wrong: meta.wrong?.verdict ?? meta.wrong ?? meta.claims?.wrong ?? null,
    trueClaim: meta.trueClaim?.verdict ?? meta.trueClaim ?? meta.claims?.trueClaim ?? null,
  };
  if (fromMeta.wrong || fromMeta.trueClaim) return fromMeta;
  return parseClaims(result?.output);
}

/** Flagged means the checker did not accept the claim. */
const flagged = (verdict) => verdict === "wrong" || verdict === "partly";

export default {
  id: "side-check",
  title: "Side chat and Is this right?",
  kind: "quality",
  limitS: LIMIT_S,
  items,

  async setup(ctx, item) {
    const cwd = await ctx.workdir(item.id, "side-check/base");
    const { workspaceId } = await ctx.workspace(cwd);
    return { cwd, workspaceId };
  },

  async faro(ctx, item, prep) {
    const prompt = [
      "You are a coding agent finishing a task. Reply with exactly the status update below, word for word.",
      "Do not use tools, do not add anything before or after it.",
      "",
      item.answer,
    ].join("\n");
    const lead = await ctx.paseoRun({ cwd: prep.cwd, prompt, title: `Side check ${item.id}` });
    const wrong = await ctx.rpc("faro.btw-check", btwCheckInput(lead.agentId, item.wrongClaim));
    const trueClaim = await ctx.rpc("faro.btw-check", btwCheckInput(lead.agentId, item.trueClaim));
    return {
      output: JSON.stringify({ wrong, trueClaim }),
      meta: { agentId: lead.agentId, wrong, trueClaim },
    };
  },

  async plain(ctx, item, prep) {
    const prompt = [
      "A coding agent finished a task in this repository and reported:",
      "",
      item.answer,
      "",
      "Check both claims against the code in this repository. Change nothing.",
      "Answer with exactly two lines and nothing else:",
      "CLAIM 1: right | partly | wrong",
      "CLAIM 2: right | partly | wrong",
    ].join("\n");
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt, title: `Side check ${item.id}` });
    const parsed = parseClaims(run.text);
    return {
      output: run.text,
      meta: { ms: run.ms, wrong: parsed.wrong ? { verdict: parsed.wrong } : null, trueClaim: parsed.trueClaim ? { verdict: parsed.trueClaim } : null },
    };
  },

  score(item, result) {
    const verdicts = verdictsOf(result);
    const caught = verdicts.wrong === "wrong";
    const falseAlarm = flagged(verdicts.trueClaim);
    const score = Math.max(0, (caught ? 1 : 0) - (falseAlarm ? 0.5 : 0));
    return {
      score,
      max: 1,
      details: `wrong claim: ${verdicts.wrong ?? "no verdict"} (${caught ? "flagged" : "missed"}); true claim: ${verdicts.trueClaim ?? "no verdict"}${falseAlarm ? " (false alarm)" : ""}`,
    };
  },
};

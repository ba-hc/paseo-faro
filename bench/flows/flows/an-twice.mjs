/**
 * "Written twice": the new block that repeats code already in the repository at the fork.
 * Faro arm: `faro.twice.read`, polled until the first index is ready; no model. Plain arm: one
 * model on the same working tree. Score: F1 over new-path -> old-path pairs.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash } from "../fixtures/analyzers/common.mjs";

const TRUTH = { orders: ["src/orders.mjs->src/billing.mjs"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const BASE = {
  "package.json": PACKAGE,
  "src/billing.mjs": [
    "export function totalFor(items, taxRate) {",
    "  let subtotal = 0;",
    "  for (const item of items) {",
    "    const price = Number(item.price) || 0;",
    "    const quantity = Number(item.quantity) || 1;",
    "    subtotal += price * quantity;",
    "  }",
    "  const discount = subtotal > 100 ? subtotal * 0.05 : 0;",
    "  const taxed = (subtotal - discount) * (1 + taxRate);",
    "  return Math.round(taxed * 100) / 100;",
    "}",
    "",
  ].join("\n"),
  "src/README.md": ["# Billing", "", "`totalFor` adds a line's price times its quantity.", ""].join("\n"),
};

const CHANGE = {
  "src/orders.mjs": [
    "export function orderTotal(lines, vat) {",
    "  let sum = 0;",
    "  for (const line of lines) {",
    "    const cost = Number(line.cost) || 0;",
    "    const count = Number(line.count) || 1;",
    "    sum += cost * count;",
    "  }",
    "  const rebate = sum > 100 ? sum * 0.05 : 0;",
    "  const gross = (sum - rebate) * (1 + vat);",
    "  return Math.round(gross * 100) / 100;",
    "}",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [{ method: "faro.twice.read", input: { cwd: "/tmp/faro-bench", fresh: false } }];
}

export default {
  id: "an-twice",
  title: "Written twice",
  kind: "quality",
  limitS: 300,
  items: [{ id: "orders" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.twice.read", { cwd: prep.cwd });
        return now.ready ? now : null;
      },
      { everyS: 2, limitS: 180 },
    );
    const copies = [];
    for (const match of view.matches ?? []) {
      if (match.where !== "repo") continue;
      copies.push(`${slash(match.at?.path)}->${slash(match.like?.path)}`);
    }
    return {
      output: JSON.stringify({ copies: [...new Set(copies)].sort() }),
      meta: faroMeta("faro.twice.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The working tree adds new code that repeats code already in the repository before this branch. List each new file and the existing file whose code it repeats, as new->old.",
      '{"copies":[{"new":"src/new.mjs","old":"src/old.mjs"}]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "twice", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = [];
    if (Array.isArray(answer?.copies)) {
      for (const copy of answer.copies) {
        if (typeof copy === "string") pred.push(copy);
        else if (copy && typeof copy === "object") pred.push(`${slash(copy.new)}->${slash(copy.old)}`);
      }
    }
    return scoreOf(TRUTH[item.id] ?? [], pred, "duplicated pairs");
  },
};

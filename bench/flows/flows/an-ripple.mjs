/**
 * "Callers not updated": a public function gained a required parameter; which call sites still pass
 * the old shape? Faro arm: `faro.ripple.read`, git only. Plain arm: one model on the same diff.
 * Score: F1 over the stale call sites, as file:line.
 */
import { at, faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { greet: ["src/caller-d.mjs:2", "src/caller-e.mjs:2"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const caller = (name) => [
  'import { greet } from "./api.mjs";',
  `export const ${name} = () => greet("${name}");`,
  "",
].join("\n");

const BASE = {
  "package.json": PACKAGE,
  "src/api.mjs": ["export function greet(name) {", "  return `hi ${name}`;", "}", ""].join("\n"),
  "src/caller-a.mjs": caller("a"),
  "src/caller-b.mjs": caller("b"),
  "src/caller-c.mjs": caller("c"),
  "src/caller-d.mjs": caller("d"),
  "src/caller-e.mjs": caller("e"),
};

const updated = (name) => [
  'import { greet } from "./api.mjs";',
  `export const ${name} = () => greet("${name}", "!");`,
  "",
].join("\n");

const CHANGE = {
  "src/api.mjs": ["export function greet(name, punct) {", "  return `hi ${name}${punct}`;", "}", ""].join("\n"),
  "src/caller-a.mjs": updated("a"),
  "src/caller-b.mjs": updated("b"),
  "src/caller-c.mjs": updated("c"),
};

export function rpcInputs() {
  return [{ method: "faro.ripple.read", input: { cwd: "/tmp/faro-bench", fresh: true } }];
}

export default {
  id: "an-ripple",
  title: "Callers not updated",
  kind: "quality",
  limitS: 300,
  items: [{ id: "greet" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.rpc("faro.ripple.read", { cwd: prep.cwd, fresh: true });
    const uses = [];
    for (const symbol of view.symbols ?? []) {
      for (const use of symbol.uses?.list ?? []) uses.push(at(use.path, use.line));
    }
    return {
      output: JSON.stringify({ uses: [...new Set(uses)].sort() }),
      meta: faroMeta("faro.ripple.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      'The working tree changes the public function `greet` in src/api.mjs by adding a required parameter. List every call site that still passes the old number of arguments (do not list imports or the definition), as file:line.',
      '{"uses":["src/example.mjs:12"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "ripple", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.uses).map((unit) => {
      const raw = slash(unit);
      const hit = /^(.+?):(\d+)$/.exec(raw);
      return hit ? at(hit[1], Number(hit[2])) : raw;
    });
    return scoreOf(TRUTH[item.id] ?? [], pred, "stale call sites");
  },
};

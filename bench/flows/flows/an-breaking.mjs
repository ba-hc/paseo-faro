/**
 * "Breaking for clients": the HTTP operations the branch removes from an OpenAPI contract.
 * Faro arm: `faro.breaking.read`, git only. Plain arm: one model on the same contract diff.
 * Score: F1 over the breaking operation pointers.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { openapi: ["DELETE /users/{id}", "POST /orders"] };

const BASE = {
  "openapi.yaml": [
    "openapi: 3.0.0",
    "info:",
    "  title: Orchard API",
    '  version: "1.0.0"',
    "paths:",
    "  /users:",
    "    get:",
    "      operationId: listUsers",
    "      responses:",
    '        "200":',
    "          description: ok",
    "    post:",
    "      operationId: createUser",
    "      responses:",
    '        "201":',
    "          description: created",
    "  /users/{id}:",
    "    get:",
    "      operationId: getUser",
    "      responses:",
    '        "200":',
    "          description: ok",
    "    delete:",
    "      operationId: deleteUser",
    "      responses:",
    '        "204":',
    "          description: gone",
    "  /orders:",
    "    post:",
    "      operationId: createOrder",
    "      responses:",
    '        "201":',
    "          description: created",
    "",
  ].join("\n"),
};

const CHANGE = {
  "openapi.yaml": [
    "openapi: 3.0.0",
    "info:",
    "  title: Orchard API",
    '  version: "1.1.0"',
    "paths:",
    "  /users:",
    "    get:",
    "      operationId: listUsers",
    "      responses:",
    '        "200":',
    "          description: ok",
    "    post:",
    "      operationId: createUser",
    "      responses:",
    '        "201":',
    "          description: created",
    "  /users/{id}:",
    "    get:",
    "      operationId: getUser",
    "      responses:",
    '        "200":',
    "          description: ok",
    "  /health:",
    "    get:",
    "      operationId: health",
    "      responses:",
    '        "200":',
    "          description: ok",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [{ method: "faro.breaking.read", input: { cwd: "/tmp/faro-bench", fresh: true } }];
}

export default {
  id: "an-breaking",
  title: "Breaking for clients",
  kind: "quality",
  limitS: 300,
  items: [{ id: "openapi" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.rpc("faro.breaking.read", { cwd: prep.cwd, fresh: true });
    const breaking = [];
    for (const file of view.files ?? []) {
      for (const finding of file.findings ?? []) if (finding.breaking) breaking.push(slash(finding.pointer));
    }
    return {
      output: JSON.stringify({ breaking: [...new Set(breaking)].sort() }),
      meta: faroMeta("faro.breaking.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The branch changes openapi.yaml. List every HTTP operation that a client built for the old contract loses: an operation the new contract no longer has. Write each as METHOD /path (for example GET /users/{id}); do not list additions or optional fields.",
      '{"breaking":["DELETE /example/{id}"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "breaking", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.breaking).map((pointer) => pointer.replace(/\s+/g, " ").trim());
    return scoreOf(TRUTH[item.id] ?? [], pred, "breaking operations");
  },
};

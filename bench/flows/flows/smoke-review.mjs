/**
 * Smoke: review tools. A feature branch big enough to plan a stack, split into local branches; and
 * pins kept on an agent, sent with a note, then cleared. No push, no GitHub, no model calls.
 */
import { blankMeta, done, mustSh, scoreSmoke } from "../fixtures/smoke/shared.mjs";

const MAKE_FILES = `
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("src", { recursive: true });
for (let i = 1; i <= 21; i++) {
  const lines = [];
  for (let n = 1; n <= 40; n++) lines.push("export const value_" + i + "_" + n + " = " + n + ";");
  writeFileSync("src/mod" + i + ".js", lines.join("\\n") + "\\n");
}
`;

export default {
  id: "smoke-review",
  title: "Review and pull requests",
  kind: "smoke",
  limitS: 600,
  items: [
    { id: "split-stack", title: "Split into a stack", expect: { statusStack: true, enoughPieces: true, made: true, branchesExist: true } },
    { id: "pins", title: "Pins", expect: { stored: true, sent: true, cleared: true } },
  ],

  async setup(ctx, item) {
    const cwd = await ctx.workdir(item.id, item.id === "split-stack" ? "smoke/stack" : "smoke/base");
    if (item.id === "split-stack") {
      await mustSh(ctx, "git branch -M main", cwd);
      await mustSh(ctx, "git checkout -q -b stack-feature", cwd);
      await ctx.writeFile(cwd, "make-stack.mjs", MAKE_FILES);
      await mustSh(ctx, "node make-stack.mjs && rm make-stack.mjs", cwd);
      await mustSh(ctx, "git add . && git commit -q -m 'stack: 21 files'", cwd);
    }
    return { cwd };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "split-stack") {
        const state = await ctx.rpc("faro.stack.state", { cwd: prep.cwd });
        meta.statusStack = state.status === "stack";
        meta.enoughPieces = state.pieces.length >= 2 && state.pieces.length <= 20 && state.pieces.every((piece) => piece.exists === false);
        const names = state.pieces.map((piece) => piece.name);
        const made = await ctx.rpc("faro.stack.make", { cwd: prep.cwd, head: state.head, names });
        meta.made = made.ok === true && made.branches.length === names.length;
        const listed = (await ctx.sh("git for-each-ref --format='%(refname:short)' refs/heads", { cwd: prep.cwd })).out;
        const branches = listed
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        meta.branchesExist = names.every((name) => branches.includes(name));
        meta.note = `${state.files} files, ${state.lines} lines, ${state.pieces.length} pieces; ${made.message}`;
      } else if (item.id === "pins") {
        const run = await ctx.paseoRun({ cwd: prep.cwd, prompt: "Reply with exactly PINS-READY and nothing else.", title: "smoke pins", settleS: 2 });
        const pins = [
          { id: "p1", frame: "before", x: 0.24, y: 0.5, w: 0.12, h: 0.08, text: "Move this button to the right." },
          { id: "p2", frame: "after", x: 0.74, y: 0.2, text: "The spacing here is too tight." },
        ];
        const set = await ctx.rpc("faro.visual-pins", { agentId: run.agentId, id: "smoke-card", pins });
        const stored = await ctx.poll(
          async () => {
            const list = await ctx.agents(prep.cwd);
            const agent = list.find((row) => row.id === run.agentId);
            const card = agent?.metadata?.["faro.visual.pins"]?.["smoke-card"];
            return Array.isArray(card) && card.length === 2 ? card : null;
          },
          { everyS: 1, limitS: 20 },
        );
        meta.stored = set.ok === true && stored.length === 2;
        const sent = await ctx.rpc("faro.visual-pins-send", { agentId: run.agentId, id: "smoke-card", note: "Please compare the two frames." });
        const after = await ctx.agents(prep.cwd);
        const agent = after.find((row) => row.id === run.agentId);
        meta.sent = sent.sent === 2 && /2 pins/.test(sent.message);
        meta.cleared = !agent?.metadata?.["faro.visual.pins"]?.["smoke-card"];
        meta.note = sent.message;
      }
    } catch (error) {
      meta.note = error instanceof Error ? error.message : String(error);
    }
    return done(meta);
  },

  score(item, result) {
    return scoreSmoke(item, result);
  },

  rpcSamples: {
    "faro.stack.state": { cwd: "/work/smoke" },
    "faro.stack.make": { cwd: "/work/smoke", head: "abcdef123456", names: ["smoke-stack-1", "smoke-stack-2"] },
    "faro.visual-pins": {
      agentId: "agent-1",
      id: "smoke-card",
      pins: [{ id: "p1", frame: "before", x: 0.2, y: 0.3, w: 0.1, h: 0.1, text: "Move this." }],
    },
    "faro.visual-pins-send": { agentId: "agent-1", id: "smoke-card", note: "Please compare." },
  },
};

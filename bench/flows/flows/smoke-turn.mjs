/**
 * Smoke: what a turn leaves behind. The guard's checkpoint and Rewind, the recap of an answer and
 * its question, the quota card, a snooze, an Always rule and the files a thread made. The hook
 * driven ones read agent metadata back through ctx.agents.
 */
import { blankMeta, done, metaOfAgent, runningAgent, scoreSmoke, waitMeta } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-turn",
  title: "When a turn ends",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "turn-guard", title: "Turn guard and Rewind", expect: { rewound: true, editWasThere: true, fileRestored: true } },
    { id: "reading-answer", title: "Reading an answer", expect: { recapWritten: true, gist: true, question: true, choices: true } },
    { id: "quota-limit", title: "Quota limit", expect: { familyKnown: true, policyRead: true, cancelOk: true } },
    { id: "snooze-wake", title: "Snooze and wake", expect: { snoozed: true, woken: true } },
    { id: "always-rules", title: "Always rules", expect: { waitingSeen: true, allowed: true, ruleReturned: true, ruleMatches: true } },
    { id: "files-thread-made", title: "Files a thread made", expect: { waitingSeen: true, fileAllowed: true, ownFileAllowed: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "turn-guard") {
        const before = await ctx.readFile(prep.cwd, "README.md");
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke turn guard",
          settleS: 3,
          prompt: "Edit README.md and add a line that says TURN-GUARD-CHANGED at the end. Do not commit. Then answer GUARD-EDITED.",
        });
        const after = await ctx.readFile(prep.cwd, "README.md");
        meta.editWasThere = after.includes("TURN-GUARD-CHANGED");
        const act = await ctx.rpc("faro.guard-action", { agentId: run.agentId, action: "rewind" });
        const restored = await ctx.readFile(prep.cwd, "README.md");
        meta.rewound = act.ok === true;
        meta.fileRestored = restored === before && !restored.includes("TURN-GUARD-CHANGED");
        meta.note = act.message;
      } else if (item.id === "reading-answer") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke recap",
          settleS: 2,
          prompt:
            "Answer with exactly these five lines and nothing else:\nThe smoke task is ready.\nNext: choose a path.\nWhich path should I take?\nA) Build it\nB) Skip it",
        });
        const recap = await waitMeta(ctx, prep.cwd, run.agentId, "faro.recap", 45);
        meta.recapWritten = !!recap && recap.agentId === run.agentId;
        meta.gist = !!recap && typeof recap.gist === "string" && recap.gist.length > 0;
        meta.question = !!recap && typeof recap.question === "string" && recap.question.includes("Which path");
        meta.choices = !!recap && Array.isArray(recap.choices) && recap.choices.length >= 2;
        meta.note = recap ? `recap: ${recap.gist ?? "(no gist)"} / ${recap.question ?? "(no question)"}` : "no recap landed";
      } else if (item.id === "quota-limit") {
        const run = await ctx.paseoRun({ cwd: prep.cwd, prompt: "Reply with exactly QUOTA-READY and nothing else.", title: "smoke quota", settleS: 2 });
        const options = await ctx.rpc("faro.limit-options", { agentId: run.agentId });
        const cancel = await ctx.rpc("faro.limit-action", { agentId: run.agentId, action: "cancel" });
        meta.familyKnown = typeof options.family === "string" && options.family.length > 0;
        meta.policyRead = ["ask", "own", "never"].includes(options.policy.accounts) && ["ask", "never", "allowed"].includes(options.policy.paid);
        meta.cancelOk = cancel.ok === true;
        meta.note = `family ${options.family}; policy ${options.policy.accounts}/${options.policy.paid}`;
      } else if (item.id === "snooze-wake") {
        const run = await ctx.paseoRun({ cwd: prep.cwd, prompt: "Reply with exactly SNOOZE-READY and nothing else.", title: "smoke snooze", settleS: 2 });
        const at = new Date(Date.now() + 60 * 60_000).toISOString();
        const set = await ctx.rpc("faro.snooze", { agentId: run.agentId, wake: { kind: "time", at } });
        const snoozed = await ctx.poll(
          async () => {
            const value = await metaOfAgent(ctx, prep.cwd, run.agentId, "faro.snooze");
            return value && value.wake && value.wake.kind === "time" ? value : null;
          },
          { everyS: 1, limitS: 20 },
        );
        meta.snoozed = set.ok === true && !!snoozed;
        const cleared = await ctx.rpc("faro.snooze", { agentId: run.agentId, wake: null });
        const gone = await ctx.poll(
          async () => {
            const value = await metaOfAgent(ctx, prep.cwd, run.agentId, "faro.snooze");
            return value ? null : true;
          },
          { everyS: 1, limitS: 20 },
        );
        meta.woken = cleared.ok === true && gone === true;
        meta.note = meta.snoozed && meta.woken ? "snoozed until a time, then woken now" : "the snooze did not land or clear";
      } else if (item.id === "always-rules") {
        const run = ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke always",
          settleS: 2,
          prompt: 'Run this exact shell command with the Bash tool: node -e "console.log(\'ALWAYS-RULE-OK\')" . Then answer ALWAYS-DONE. Do not do anything else.',
        });
        run.catch(() => undefined);
        const agent = await runningAgent(ctx, prep.cwd, "smoke always");
        const waiting = await ctx.poll(
          async () => {
            const value = await metaOfAgent(ctx, prep.cwd, agent.id, "faro.waiting");
            return value && value.kind === "permission" && value.id && value.exact ? value : null;
          },
          { everyS: 1, limitS: 60 },
        );
        meta.waitingSeen = !!waiting && /ALWAYS-RULE-OK/.test(String(waiting.command ?? ""));
        const answered = await ctx.rpc("faro.answer", { agentId: agent.id, requestId: waiting.id, action: "allow", always: waiting.exact });
        meta.allowed = answered.ok === true;
        meta.ruleReturned = !!answered.rule;
        meta.ruleMatches = !!answered.rule && answered.rule.pattern === waiting.exact;
        await run.catch(() => null);
        meta.note = answered.rule ? `rule ${answered.rule.pattern}` : "no Always rule was returned";
      } else if (item.id === "files-thread-made") {
        const run = ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke own files",
          settleS: 2,
          prompt:
            "Use the file write tool to create faro-own.txt with the line OWN-FILE. Then use the file write or edit tool again to change faro-own.txt so it says OWN-FILE-2. Do not use a shell command. Then answer OWN-DONE.",
        });
        run.catch(() => undefined);
        const agent = await runningAgent(ctx, prep.cwd, "smoke own files");
        const waiting = await ctx.poll(
          async () => {
            const value = await metaOfAgent(ctx, prep.cwd, agent.id, "faro.waiting");
            return value && value.kind === "permission" && value.id && String(value.file ?? value.command ?? "").includes("faro-own.txt") ? value : null;
          },
          { everyS: 1, limitS: 60 },
        );
        meta.waitingSeen = !!waiting;
        const allowed = await ctx.rpc("faro.answer", { agentId: agent.id, requestId: waiting.id, action: "allow" });
        meta.fileAllowed = allowed.ok === true;
        await run.catch(() => null);
        const auto = await waitMeta(ctx, prep.cwd, agent.id, "faro.auto", 30);
        meta.ownFileAllowed = !!auto && auto.why === "own" && String(auto.what ?? "").includes("faro-own.txt");
        meta.note = auto ? `own file allowed: ${auto.what}` : "the second edit of its own file was not answered for me";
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
    "faro.guard-action": { agentId: "agent-1", action: "rewind" },
    "faro.limit-options": { agentId: "agent-1" },
    "faro.limit-action": { agentId: "agent-1", action: "cancel" },
    "faro.snooze": { agentId: "agent-1", wake: { kind: "time", at: "2026-12-05T12:00:00.000Z" } },
    "faro.answer": { agentId: "agent-1", requestId: "request-1", action: "allow", always: 'node -e "console.log(1)"' },
  },
};

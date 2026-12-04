/**
 * Smoke: turns and cost. A mission budget raised and stopped, Restore and Branch from a kept turn,
 * the handoff sheet, and where a turn's time went. Everything is read back from the RPC or the
 * agent's own metadata.
 */
import { blankMeta, done, scoreSmoke, waitMeta } from "../fixtures/smoke/shared.mjs";

const CONTRACT = {
  id: "smoke-budget",
  goal: "Prove the mission budget card",
  lead: "Smoke lead",
  captain: false,
  checker: null,
  checkerLane: null,
  milestones: [{ text: "Write budget.txt with BUDGET-OK", owner: "", needs: [], files: ["budget.txt"], minutes: 1 }],
  doneWhen: [],
  limits: [],
  budget: { kind: "tokens", amount: 400 },
  checkEach: false,
  stopOnDrift: false,
  commitEach: false,
};

export default {
  id: "smoke-cost",
  title: "Turns and cost",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "mission-budget", title: "Mission budget", expect: { started: true, raised: true, amountRaised: true, stopped: true, stoppedRecorded: true } },
    { id: "restore-branch", title: "Restore and Branch", expect: { listed: true, restored: true, undoOffered: true, branched: true } },
    { id: "handoff-sheet", title: "Handoff sheet", expect: { sheet: true, started: true, credited: true } },
    { id: "time-per-turn", title: "Time per turn", expect: { profileWritten: true, thirtySeconds: true, projectRecorded: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "mission-budget") {
        const { workspaceId } = await ctx.workspace(prep.cwd);
        const started = await ctx.rpc("faro.contract.start", {
          contract: CONTRACT,
          cwd: prep.cwd,
          workspaceId,
          prompt: "Write budget.txt with BUDGET-OK, then answer BUDGET-DONE.",
        });
        meta.started = typeof started.agentId === "string" && started.agentId.length > 0;
        const more = await ctx.rpc("faro.budget-act", { agentId: started.agentId, action: "more" });
        meta.raised = more.ok === true;
        const withBudget = await waitMeta(ctx, prep.cwd, started.agentId, "faro.contract", 20);
        meta.amountRaised = !!withBudget && withBudget.budget?.kind === "tokens" && withBudget.budget?.amount === 600;
        const stop = await ctx.rpc("faro.budget-act", { agentId: started.agentId, action: "stop" });
        meta.stopped = stop.ok === true;
        const state = await ctx.poll(
          async () => {
            const list = await ctx.agents(prep.cwd);
            const agent = list.find((row) => row.id === started.agentId);
            const value = agent?.metadata?.["faro.budget"];
            return value && typeof value.stoppedAt === "string" ? value : null;
          },
          { everyS: 1, limitS: 20 },
        );
        meta.stoppedRecorded = !!state && typeof state.stoppedAt === "string";
        meta.note = `${more.message}; ${stop.message}`;
      } else if (item.id === "restore-branch") {
        await ctx.workspace(prep.cwd);
        const before = await ctx.readFile(prep.cwd, "README.md");
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke restore",
          settleS: 3,
          prompt: "Edit README.md and add a line that says SMOKE-RESTORE at the end. Do not commit. Then answer RESTORE-EDITED.",
        });
        const turns = await ctx.poll(
          async () => {
            const found = await ctx.rpc("faro.turns-list", { agentId: run.agentId });
            return found.turns.length ? found : null;
          },
          { everyS: 1, limitS: 45 },
        );
        const turn = turns.turns[turns.turns.length - 1];
        meta.listed = turns.turns.length >= 1 && turn.files >= 1 && turn.n >= 1;
        const restore = await ctx.rpc("faro.turn-restore", { agentId: run.agentId, turnId: turn.id, action: "restore" });
        const after = await ctx.readFile(prep.cwd, "README.md");
        meta.restored = restore.ok === true && after === before && !after.includes("SMOKE-RESTORE");
        meta.undoOffered = restore.undo === true;
        const branch = await ctx.rpc("faro.turn-branch", { agentId: run.agentId, turnId: turn.id });
        meta.branched = branch.ok === true && typeof branch.agentId === "string" && branch.agentId.length > 0;
        meta.note = `${restore.message} ${branch.message}`;
      } else if (item.id === "handoff-sheet") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke handoff",
          settleS: 2,
          prompt: "Read README.md, then answer: The smoke handoff goal is ready.\nNext: start the handoff.",
        });
        const sheet = await ctx.rpc("faro.handoff-prepare", { agentId: run.agentId });
        meta.sheet = typeof sheet.title === "string" && Array.isArray(sheet.lanes) && sheet.busy === false;
        const started = await ctx.rpc("faro.handoff-start", {
          agentId: run.agentId,
          goal: sheet.goal || "Continue the smoke handoff task.",
          done: sheet.done,
          next: sheet.next || "Continue.",
          files: sheet.files,
        });
        const list = await ctx.agents(prep.cwd);
        const child = list.find((agent) => agent.id === started.agentId);
        meta.started = started.ok === true && !!child;
        meta.credited = !!child && child.metadata?.["faro.handoff.from"] === run.agentId;
        meta.note = started.message;
      } else if (item.id === "time-per-turn") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke time",
          settleS: 5,
          prompt:
            'Do exactly these steps in order: 1) run the shell command `sleep 31`; 2) read README.md; 3) run `ls`; 4) run node -e "console.log(\'TIME-OK\')"; 5) answer TIME-DONE.',
        });
        const profile = await waitMeta(ctx, prep.cwd, run.agentId, "faro.profile", 60);
        const projects = await ctx.rpc("faro.profile.projects", {});
        meta.profileWritten = !!profile && profile.v === 1;
        meta.thirtySeconds = !!profile && typeof profile.totalMs === "number" && profile.totalMs >= 30_000;
        meta.projectRecorded = projects.turns >= 1;
        meta.note = profile ? `${Math.round(profile.totalMs / 1000)} s, ${profile.calls} calls` : "no profile landed";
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
    "faro.contract.start": { contract: CONTRACT, cwd: "/work/smoke", workspaceId: "ws-1", prompt: "Write it." },
    "faro.budget-act": { agentId: "agent-1", action: "more" },
    "faro.turns-list": { agentId: "agent-1" },
    "faro.turn-restore": { agentId: "agent-1", turnId: "turn-1", action: "restore" },
    "faro.turn-branch": { agentId: "agent-1", turnId: "turn-1" },
    "faro.handoff-prepare": { agentId: "agent-1" },
    "faro.handoff-start": { agentId: "agent-1", goal: "Continue the smoke task.", done: [], next: "Continue.", files: ["README.md"] },
    "faro.profile.projects": {},
  },
};

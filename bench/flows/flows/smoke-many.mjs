/**
 * Smoke: many agents. Delegation, claims, the collision radar and breaks together, linked tasks,
 * CREW.md's trust, the Captain's home and which thread made a commit. Each item drives its RPC (or
 * a one-minute agent where the flow needs one) and reads the effect back.
 */
import { blankMeta, done, mustSh, quote, runningAgent, scoreSmoke } from "../fixtures/smoke/shared.mjs";

const branchOf = (side) => (side && typeof side.branch === "string" ? side.branch : "");
const pairHasBranches = (pair, a, b) => {
  const one = branchOf(pair.a);
  const two = branchOf(pair.b);
  return (one.includes(a) && two.includes(b)) || (one.includes(b) && two.includes(a));
};

export default {
  id: "smoke-many",
  title: "Many agents",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "delegation", title: "Delegation", expect: { childCreated: true, childCredited: true, childParented: true } },
    { id: "file-claims", title: "File claims", expect: { claimed: true, boardRead: true, released: true } },
    { id: "collision-radar", title: "Collision radar", expect: { collision: true, bothSides: true, checked: true } },
    { id: "breaks-together", title: "Breaks together", expect: { pairClean: true, commandFound: true, breaksFound: true } },
    { id: "linked-tasks", title: "Linked tasks", expect: { added: true, startedNow: true, credited: true } },
    { id: "crew-trust", title: "CREW.md and trust", expect: { saved: true, rulesRead: true, changeDetected: true, resaved: true } },
    { id: "captain", title: "The Captain", expect: { namedCaptain: true, folderExists: true, profileChosen: true } },
    { id: "which-thread", title: "Which thread made it", expect: { commitRecorded: true, threadMatches: true, kindKnown: true } },
  ],

  async setup(ctx, item) {
    if (item.id === "collision-radar") {
      const cwd = await ctx.workdir(item.id, "smoke/radar");
      await mustSh(ctx, "git branch -M main", cwd);
      await mustSh(ctx, "git checkout -q -b radar-a", cwd);
      await ctx.writeFile(cwd, "shared.txt", "alpha from branch\nline two\nline three\n");
      await mustSh(ctx, "git add shared.txt && git commit -q -m 'radar: branch'", cwd);
      await mustSh(ctx, "git checkout -q main", cwd);
      await ctx.writeFile(cwd, "shared.txt", "main moved\nline two\nline three\n");
      await mustSh(ctx, "git add shared.txt && git commit -q -m 'radar: main'", cwd);
      const wt = `${cwd}-radar-a`;
      await mustSh(ctx, `git worktree add -q ${quote(wt)} radar-a`, cwd);
      const branch = await ctx.workspace(wt);
      await ctx.workspace(cwd);
      return { cwd, wt, workspaceId: branch.workspaceId };
    }
    if (item.id === "breaks-together") {
      const cwd = await ctx.workdir(item.id, "smoke/together");
      await mustSh(ctx, "git branch -M main", cwd);
      const base = (await ctx.sh("git rev-parse HEAD", { cwd })).out.trim();
      await mustSh(ctx, "git checkout -q -b together-a", cwd);
      await ctx.writeFile(cwd, "x.txt", "1\n");
      await mustSh(ctx, "git add x.txt && git commit -q -m 'together: a'", cwd);
      await mustSh(ctx, "git checkout -q main", cwd);
      await ctx.writeFile(cwd, "main.txt", "main moved\n");
      await mustSh(ctx, "git add main.txt && git commit -q -m 'together: main'", cwd);
      await mustSh(ctx, `git checkout -q -b together-b ${quote(base)}`, cwd);
      await ctx.writeFile(cwd, "y.txt", "1\n");
      await mustSh(ctx, "git add y.txt && git commit -q -m 'together: b'", cwd);
      await mustSh(ctx, "git checkout -q main", cwd);
      const wtA = `${cwd}-together-a`;
      const wtB = `${cwd}-together-b`;
      await mustSh(ctx, `git worktree add -q ${quote(wtA)} together-a`, cwd);
      await mustSh(ctx, `git worktree add -q ${quote(wtB)} together-b`, cwd);
      const a = await ctx.workspace(wtA);
      await ctx.workspace(wtB);
      await ctx.workspace(cwd);
      return { cwd, wtA, wtB, workspaceId: a.workspaceId };
    }
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "delegation") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke delegation lead",
          settleS: 3,
          prompt:
            'Call the faro_delegate tool exactly once: kind "quick", wait true, task "Answer exactly DELEGATED-OK and do not use any tool.". After it returns, answer DELEGATION-LEAD-DONE. Do not do the task yourself.',
        });
        const agents = await ctx.agents(prep.cwd);
        const child = agents.find((agent) => agent.id !== run.agentId && agent.metadata && agent.metadata["faro.delegatedBy"] === run.agentId);
        meta.childCreated = !!child;
        meta.childCredited = !!child && String(child.metadata?.["faro.delegatedBy"] ?? "") === run.agentId;
        meta.childParented = !!child && child.parentAgentId === run.agentId;
        meta.note = child ? `delegated to ${child.id}` : "no delegated child was recorded";
      } else if (item.id === "file-claims") {
        const run = ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke claims",
          settleS: 2,
          prompt: "Call faro_claim with files ['src/']. Then run the shell command `sleep 20` and wait for it. Then answer CLAIMS-DONE.",
        });
        run.catch(() => undefined);
        const agent = await runningAgent(ctx, prep.cwd, "smoke claims");
        const claimed = await ctx.poll(
          async () => {
            const board = await ctx.rpc("faro.claims", { cwd: prep.cwd });
            return board.claims.some((claim) => claim.path === "src/" && claim.agentId === agent.id) ? board : null;
          },
          { everyS: 1, limitS: 45 },
        );
        meta.claimed = claimed.claims.some((claim) => claim.path === "src/");
        meta.boardRead = Array.isArray(claimed.claims) && claimed.claims.every((claim) => typeof claim.title === "string" && typeof claim.at === "number");
        await run.catch(() => null);
        const empty = await ctx.poll(
          async () => {
            const board = await ctx.rpc("faro.claims", { cwd: prep.cwd });
            return board.claims.length === 0 ? board : null;
          },
          { everyS: 1, limitS: 30 },
        );
        meta.released = empty.claims.length === 0;
        meta.note = meta.claimed && meta.released ? "claimed src/ while working, released at turn end" : "the claim did not appear or did not go";
      } else if (item.id === "collision-radar") {
        let view = null;
        await ctx.poll(
          async () => {
            view = await ctx.rpc("faro.radar.read", { cwd: prep.cwd });
            return view.collisions.some((collision) => collision.files.some((file) => file.path === "shared.txt")) ? view : null;
          },
          { everyS: 2, limitS: 180 },
        );
        const hit = view.collisions.find((collision) => collision.files.some((file) => file.path === "shared.txt"));
        meta.collision = !!hit;
        meta.bothSides = !!hit && !!branchOf(hit.a) && !!branchOf(hit.b) && (hit.a.main || hit.b.main);
        meta.checked = view.checked >= 2 && view.enabled === true;
        meta.note = hit ? `collision ${hit.id} in ${hit.files.map((file) => file.path).join(", ")}` : "no collision was read";
      } else if (item.id === "breaks-together") {
        let view = null;
        const pair = await ctx.poll(
          async () => {
            view = await ctx.rpc("faro.radar.read", { cwd: prep.cwd });
            return view.together.find((candidate) => pairHasBranches(candidate, "together-a", "together-b") && candidate.command) ?? null;
          },
          { everyS: 2, limitS: 180 },
        );
        meta.pairClean = !!pair && pair.state === "idle";
        meta.commandFound = typeof pair.command === "string" && pair.command.length > 0;
        const started = await ctx.rpc("faro.radar.together", { workspaceId: prep.workspaceId });
        const result = await ctx.poll(
          async () => {
            view = await ctx.rpc("faro.radar.read", { cwd: prep.cwd });
            const found = view.together.find((candidate) => pairHasBranches(candidate, "together-a", "together-b"));
            return found && found.result && found.result.verdict === "breaks" ? found : null;
          },
          { everyS: 3, limitS: 300 },
        );
        meta.breaksFound = result.result.verdict === "breaks" && started.ok === true;
        meta.note = result.result ? `check together: ${result.result.verdict} (${result.result.command})` : "the checked pair never answered";
      } else if (item.id === "linked-tasks") {
        const parent = await ctx.paseoRun({ cwd: prep.cwd, title: "smoke link parent", settleS: 2, prompt: "Reply with exactly LINK-PARENT-READY and nothing else." });
        const { workspaceId } = await ctx.workspace(prep.cwd);
        const added = await ctx.rpc("faro.link.add", {
          after: parent.agentId,
          prompt: "Write linked-ok.txt with LINKED-OK and answer LINKED-CHILD-DONE.",
          cwd: prep.cwd,
          workspaceId,
        });
        const list = await ctx.rpc("faro.link.list", {});
        meta.added = list.links.some((link) => link.id === added.link.id && link.after === parent.agentId);
        const started = await ctx.rpc("faro.link.start", { id: added.link.id });
        const after = await ctx.rpc("faro.link.list", {});
        const agents = await ctx.agents(prep.cwd);
        const child = agents.find((agent) => agent.id === started.agentId);
        meta.startedNow = started.ok === true && !!child && !after.links.some((link) => link.id === added.link.id);
        meta.credited = !!child && child.metadata?.["faro.after"] === parent.agentId;
        meta.note = started.message;
      } else if (item.id === "crew-trust") {
        const write = await ctx.rpc("faro.crew.write", { root: prep.cwd, rules: ["Always run the smoke check.", "Name the test file."] });
        const first = await ctx.rpc("faro.crew.read", { root: prep.cwd });
        const file = await ctx.readFile(prep.cwd, ".faro/CREW.md");
        meta.saved = write.ok === true && write.count === 2 && file.includes("Always run the smoke check.");
        meta.rulesRead = first.exists === true && first.rules.length === 2 && first.changed === false;
        await ctx.writeFile(prep.cwd, ".faro/CREW.md", `${file}\n- An edit made elsewhere.\n`);
        const changed = await ctx.rpc("faro.crew.read", { root: prep.cwd });
        meta.changeDetected = changed.changed === true;
        await ctx.rpc("faro.crew.write", { root: prep.cwd, rules: changed.rules });
        const again = await ctx.rpc("faro.crew.read", { root: prep.cwd });
        meta.resaved = again.changed === false && again.rules.length === 3;
        meta.note = meta.resaved ? "saved, noticed an outside edit, saved again" : "the CREW hash did not follow the file";
      } else if (item.id === "captain") {
        const home = await ctx.rpc("faro.captain-home", {});
        const dir = await ctx.sh(`test -d ${quote(home.path)}`, { cwd: prep.cwd });
        meta.namedCaptain = /(?:^|[\\/])Captain$/.test(home.path);
        meta.folderExists = dir.code === 0;
        meta.profileChosen = home.profile !== null;
        meta.note = `${home.path}${home.pinned ? " (pinned profile)" : " (routed)"}`;
      } else if (item.id === "which-thread") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke why",
          settleS: 3,
          prompt: "Create why-ok.txt with the line WHY-OK. Then run `git add why-ok.txt && git commit -m 'smoke: why'` and answer WHY-COMMITTED. Do not push.",
        });
        const head = (await ctx.sh("git rev-parse HEAD", { cwd: prep.cwd })).out.trim();
        const answer = await ctx.poll(
          async () => {
            const found = await ctx.rpc("faro.why.commits", { cwd: prep.cwd, hashes: [head] });
            return found.items[0]?.thread ? found : null;
          },
          { everyS: 2, limitS: 60 },
        );
        const thread = answer.items[0]?.thread;
        meta.commitRecorded = !!thread;
        meta.threadMatches = !!thread && thread.agentId === run.agentId;
        meta.kindKnown = !!thread && typeof thread.kind === "string" && thread.kind.length > 0;
        meta.note = thread ? `${head.slice(0, 8)} by ${thread.agentId} (${thread.kind})` : "the commit had no thread record";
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
    "faro.claims": { cwd: "/work/smoke" },
    "faro.radar.read": { cwd: "/work/smoke" },
    "faro.radar.together": { workspaceId: "ws-1" },
    "faro.link.add": { after: "agent-parent", prompt: "Write linked-ok.txt and answer.", cwd: "/work/smoke", workspaceId: "ws-1" },
    "faro.link.list": {},
    "faro.link.start": { id: "link-1" },
    "faro.crew.read": { root: "/work/smoke" },
    "faro.crew.write": { root: "/work/smoke", rules: ["Run the smoke check.", "Name the test file."] },
    "faro.captain-home": {},
    "faro.why.commits": { cwd: "/work/smoke", hashes: ["abcd1234"] },
  },
};

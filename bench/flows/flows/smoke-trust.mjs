/**
 * Smoke: trust and the one project check. Repo trust on the exact bytes shown, the check detected
 * and run, Verify plus a fast commit, and the evidence card a changed turn leaves on its agent.
 */
import { blankMeta, done, scoreSmoke, waitMeta } from "../fixtures/smoke/shared.mjs";

const FALLBACK_HASH = "a".repeat(64);

export default {
  id: "smoke-trust",
  title: "Trust and the project check",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "repo-trust", title: "Repo trust", expect: { viewed: true, hashGiven: true, trusted: true, changeDetected: true } },
    { id: "project-check", title: "The project check", expect: { trusted: true, detected: true, passed: true, failed: true } },
    { id: "verify-commit", title: "Verify and Commit", expect: { verifyPassed: true, commitAgent: true, headMoved: true } },
    { id: "evidence", title: "Evidence under an answer", expect: { evidenceWritten: true, edited: true, checkRan: true, verified: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/trust") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "repo-trust") {
        const before = await ctx.rpc("faro.trust-preview", { cwd: prep.cwd });
        meta.viewed = Array.isArray(before.files) && before.files.some((file) => file.path === ".faro/check") && before.trusted === false;
        meta.hashGiven = typeof before.hash === "string" && /^[0-9a-f]{64}$/.test(before.hash);
        const trusted = await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true, hash: before.hash ?? FALLBACK_HASH });
        const after = await ctx.rpc("faro.trust-preview", { cwd: prep.cwd });
        meta.trusted = trusted.files.includes(".faro/check") && after.trusted === true;
        await ctx.writeFile(prep.cwd, ".faro/check", "node check.mjs\n# an edit after trust\n");
        const changed = await ctx.rpc("faro.trust-preview", { cwd: prep.cwd });
        meta.changeDetected = changed.trusted === false && changed.hash !== before.hash;
        meta.note = meta.trusted ? "trusted exactly the files shown, then an edit untrusted them" : "trust did not stick";
      } else if (item.id === "project-check") {
        const preview = await ctx.rpc("faro.trust-preview", { cwd: prep.cwd });
        const trusted = await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true, hash: preview.hash ?? FALLBACK_HASH });
        meta.trusted = trusted.files.includes(".faro/check");
        const passed = await ctx.rpc("faro.run-check", { cwd: prep.cwd });
        meta.detected = passed.command === "node check.mjs";
        meta.passed = passed.ok === true && passed.code === 0;
        await ctx.writeFile(prep.cwd, "check.mjs", 'console.error("smoke check fails on purpose");\nprocess.exit(1);\n');
        const failed = await ctx.rpc("faro.run-check", { cwd: prep.cwd });
        meta.failed = failed.ok === false && failed.code === 1;
        meta.note = failed.ok ? "the second check still passed" : `first ${passed.command} passed, then failed with exit ${failed.code}`;
      } else if (item.id === "verify-commit") {
        const preview = await ctx.rpc("faro.trust-preview", { cwd: prep.cwd });
        await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true, hash: preview.hash ?? FALLBACK_HASH });
        const verify = await ctx.rpc("faro.verify", { cwd: prep.cwd, agentId: null });
        meta.verifyPassed = verify.ok === true && verify.sent === false;
        const initial = (await ctx.sh("git rev-parse HEAD", { cwd: prep.cwd })).out.trim();
        await ctx.writeFile(prep.cwd, "commit-me.txt", "COMMIT-ME\n");
        const { workspaceId } = await ctx.workspace(prep.cwd);
        const commit = await ctx.rpc("faro.quick-commit", { workspaceId, cwd: prep.cwd, parentAgentId: null });
        meta.commitAgent = typeof commit.agentId === "string" && commit.agentId.length > 0;
        if (meta.commitAgent) {
          const moved = await ctx.poll(
            async () => {
              const head = (await ctx.sh("git rev-parse HEAD", { cwd: prep.cwd })).out.trim();
              return head && head !== initial ? head : null;
            },
            { everyS: 2, limitS: 180 },
          );
          meta.headMoved = typeof moved === "string" && moved !== initial;
        }
        meta.note = commit.message;
      } else if (item.id === "evidence") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke evidence",
          settleS: 5,
          prompt:
            "First use the file write tool to create evidence.txt with the line EVIDENCE-OK. Then run the shell command `npm test` and let it finish. Then answer EVIDENCE-DONE.",
        });
        const evidence = await waitMeta(ctx, prep.cwd, run.agentId, "faro.evidence", 60);
        meta.evidenceWritten = !!evidence && evidence.v === 1;
        meta.edited = !!evidence && evidence.edited >= 1;
        meta.checkRan = !!evidence && evidence.ran >= 1 && Array.isArray(evidence.proofs) && evidence.proofs.some((proof) => proof.kind === "check");
        meta.verified = !!evidence && evidence.verdict === "verified";
        meta.note = evidence ? `evidence: ${evidence.verdict}, ${evidence.ran} commands` : "no evidence landed";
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
    "faro.trust-preview": { cwd: "/work/smoke" },
    "faro.trust": { cwd: "/work/smoke", trust: true, hash: "b".repeat(64) },
    "faro.run-check": { cwd: "/work/smoke" },
    "faro.verify": { cwd: "/work/smoke", agentId: null },
    "faro.quick-commit": { workspaceId: "ws-1", cwd: "/work/smoke", parentAgentId: null },
  },
};

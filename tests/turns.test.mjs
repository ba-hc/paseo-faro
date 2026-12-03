import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { recordTurn, sweepThreads, claudeEnv, claudeProviders } = await import(pathToFileURL(root + "/server/turns.ts").href);

function fakePaseo({ entries = [], usage = null, agents = [], config = {} } = {}) {
  const log = { meta: [], appended: [], archived: [] };
  const paseo = {
    agents: {
      ref: (id) => ({
        timeline: {
          refetch: async () => ({ entries }),
          append: async (item) => log.appended.push({ id, item }),
        },
        refresh: async () => ({ agent: { lastUsage: usage } }),
        setMetadata: async (patch) => log.meta.push({ id, patch }),
        archive: async () => log.archived.push(id),
      }),
      list: async () => ({ entries: agents.map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
    },
    config: { get: async () => ({ config }) },
  };
  return { paseo, log };
}

// 1. A question with options: recap with context share, plus a choices row.
let { paseo, log } = fakePaseo({
  entries: [
    { turnId: "t1", item: { type: "user_message", text: "hola" } },
    { turnId: "t1", item: { type: "assistant_message", text: "Primera parte." } },
    { turnId: "t1", item: { type: "tool_call" } },
    { turnId: "t1", item: { type: "assistant_message", text: "¿Seguimos?\n\nA) Sí, despliega (recomendado)\nB) No, espera\n\nSiguiente: tu elección." } },
  ],
  usage: { contextWindowUsedTokens: 300000, contextWindowMaxTokens: 1000000 },
});
await recordTurn(paseo, { id: "a1", background: false, parentAgentId: null }, "t1", { chatCards: true });
const recap = log.meta[0].patch["faro.recap"];
assert.equal(recap.agentId, "a1");
assert.equal(recap.context, 0.3);
assert.equal(recap.next, "tu elección.");
assert.deepEqual(recap.choices.map((c) => [c.letter, c.recommended]), [["A", true], ["B", false]]);
assert.equal(log.appended.length, 1);
assert.equal(log.appended[0].item.kind, "faro-choices");
assert.equal(log.appended[0].item.id, "choices-t1");
assert.equal(log.appended[0].item.data.at, recap.at);

// 2. Background agents and chatCards off get the recap but no row.
({ paseo, log } = fakePaseo({ entries: [{ turnId: "t2", item: { type: "assistant_message", text: "¿Cuál?\nA) uno\nB) dos" } }] }));
await recordTurn(paseo, { id: "a2", background: true, parentAgentId: null }, "t2", null);
assert.equal(log.meta.length, 1);
assert.equal(log.appended.length, 0);
({ paseo, log } = fakePaseo({ entries: [{ turnId: "t2", item: { type: "assistant_message", text: "¿Cuál?\nA) uno\nB) dos" } }] }));
await recordTurn(paseo, { id: "a2", background: false, parentAgentId: null }, "t2", { chatCards: false });
assert.equal(log.appended.length, 0);

// 3. A newer turn already started: entries belong to another turn, nothing is written.
({ paseo, log } = fakePaseo({ entries: [{ turnId: "t9", item: { type: "assistant_message", text: "otra" } }] }));
await recordTurn(paseo, { id: "a3", background: false, parentAgentId: null }, "t3", null);
assert.equal(log.meta.length, 0);

// 4. Thread sweep: only quiet delegated threads past the cutoff, parent not running, no live children.
const old = new Date(Date.now() - 20 * 3600_000).toISOString();
const fresh = new Date(Date.now() - 1 * 3600_000).toISOString();
const D = { "faro.delegatedBy": "p" };
({ paseo, log } = fakePaseo({
  agents: [
    { id: "p", status: "idle", lastActivityAt: old },
    { id: "busyParent", status: "running", lastActivityAt: fresh },
    { id: "ok", status: "idle", parentAgentId: "p", metadata: D, lastActivityAt: old },
    { id: "err", status: "error", parentAgentId: "p", metadata: D, lastActivityAt: old },
    { id: "recent", status: "idle", parentAgentId: "p", metadata: D, lastActivityAt: fresh },
    { id: "notDelegated", status: "idle", parentAgentId: "p", metadata: {}, lastActivityAt: old },
    { id: "running", status: "running", parentAgentId: "p", metadata: D, lastActivityAt: old },
    { id: "asks", status: "idle", parentAgentId: "p", metadata: D, lastActivityAt: old, pendingPermissions: [{}] },
    { id: "underBusy", status: "idle", parentAgentId: "busyParent", metadata: D, lastActivityAt: old },
    { id: "hasKid", status: "idle", parentAgentId: "p", metadata: D, lastActivityAt: old },
    { id: "kid", status: "running", parentAgentId: "hasKid", metadata: D, lastActivityAt: fresh },
  ],
}));
assert.deepEqual(await sweepThreads(paseo, 12, true), ["ok", "err"]);
assert.deepEqual(log.archived, []);
assert.deepEqual(await sweepThreads(paseo, 12), ["ok", "err"]);
assert.deepEqual(log.archived, ["ok", "err"]);
assert.deepEqual(await sweepThreads(paseo, 0), []);

// 5. Claude env and providers.
assert.deepEqual(claudeEnv({ claudeCompactAt: 250, claudeReadCap: 10, claudeShortCache: false }), {
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000",
  CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: "10000",
});
assert.deepEqual(claudeEnv({ claudeCompactAt: 0, claudeReadCap: 0, claudeShortCache: false }), {});
assert.deepEqual(claudeEnv(null), {});
// 1.22: unattended threads get the 5-minute cache; the lead keeps the hour, and in-process subagents always go short.
assert.deepEqual(claudeEnv({ claudeCompactAt: 0, claudeReadCap: 0 }, null, { inherited: {} }), { CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m" });
assert.deepEqual(claudeEnv({ claudeCompactAt: 0, claudeReadCap: 0, claudeShortCache: true }, null, { unattended: true, inherited: {} }), {
  CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m",
  CLAUDE_CODE_PROMPT_CACHE_TTL: "5m",
});
// A TTL the daemon's own environment sets wins, and the setting turns it off.
assert.deepEqual(claudeEnv({ claudeCompactAt: 0, claudeReadCap: 0 }, null, { unattended: true, inherited: { CLAUDE_CODE_PROMPT_CACHE_TTL: "1h" } }), { CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m" });
assert.deepEqual(claudeEnv({ claudeCompactAt: 0, claudeReadCap: 0, claudeShortCache: false }, null, { unattended: true, inherited: {} }), {});
// 1.21: Haiku is billed five times over past 100K prompt tokens, so its window is 90K at most, set or not.
assert.deepEqual(claudeEnv({ claudeCompactAt: 250, claudeReadCap: 0, claudeShortCache: false }, "claude claude/claude-haiku-5-5"), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "90000" });
assert.deepEqual(claudeEnv({ claudeCompactAt: 0, claudeReadCap: 0, claudeShortCache: false }, "claude-haiku-5-5"), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "90000" });
assert.deepEqual(claudeEnv({ claudeCompactAt: 60, claudeReadCap: 0, claudeShortCache: false }, "claude-haiku-5-5"), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "60000" });
assert.deepEqual(claudeEnv({ claudeCompactAt: 250, claudeReadCap: 0, claudeShortCache: false }, "claude claude/claude-sonnet-5-5"), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000" });
({ paseo } = fakePaseo({ config: { agents: { providers: { "claude-orq": { extends: "claude" }, "codex-lean": { extends: "codex" } } } } }));
assert.deepEqual([...(await claudeProviders(paseo))].sort(), ["claude", "claude-orq"]);

console.log("turns: ok");

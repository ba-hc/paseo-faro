# Faro reference

Settings, tools, hooks, RPCs and metadata are defined in code, with their defaults, bounds and descriptions. This page says where; it doesn't copy them, so it can't drift. What each feature does: [Features](FEATURES.md). How it runs: [Flows](FLOWS.md).

| What | Source of truth |
|---|---|
| Host settings (shared by every device on a daemon) and their defaults | `faroSettings` in `shared/contracts.ts`; edit them in **Settings → Plugins → Faro** |
| Per-device settings (attention, Mission Control, sounds) | `faroAttention` in `shared/attention.ts`, `faroDevice` in `shared/contracts.ts` |
| Per-repo `.faro/config.json`: keys, limits, what a bad value does | `parseProjectConfig` and the `ProjectConfig` type in `server/project.ts` |
| Agent tools (`faro_*`): inputs, bounds, descriptions | `defineAgentTool` calls in `server/` (`fleet.ts`, `claims.ts`, `memory.ts`, `contract.ts`, `contract-ask.ts`, `inspect-tool.ts` and the `*-tool.ts` files) |
| Hooks and what each does | `server/hooks/` |
| RPCs (`faro.*`) | `defineRpc` in `shared/contracts.ts` and `shared/*-contracts.ts`; handlers in `server/rpc/` |
| Timers | `server/plugin/timers.ts` and the `*-wire.ts` files |
| Notice kinds and their default levels | `BASE_LEVEL` in `shared/interrupt.ts` |
| Task kinds, tiers and the routing score | `shared/router.ts` |
| Composer templates and steers | `TEMPLATES` and `STEERS` in `client/composer.tsx` |
| The prompts agents get | `server/roles.ts`, `server/plugin/notes.ts`, `server/plugin/constants.ts` (ceilings in `tests/arch-lint.test.mjs`) |
| Files Faro keeps on the host and what leaves the machine | [Faro and your data](PRIVACY.md) |

## Per repo: `.faro/config.json`

Read only after you trust the repo in the Overview panel; any edit asks again. Every field is optional, and a malformed file is ignored.

```json
{
  "check": "pnpm test",
  "worktree": { "copyFiles": [".env.local"], "setup": "pnpm install", "teardown": "docker compose down", "ports": true },
  "hooks": { "onVerifyFail": "notify-send \"Faro\" \"$FARO_TITLE\"", "webhook": "https://discord.com/api/webhooks/…" },
  "preview": { "url": "http://localhost:{port}/", "capture": "npx playwright screenshot {url} {out}" }
}
```

Faro adds its scratch files (`.faro/shots/`, `.faro/progress*.md`, `.faro/ledger.md`) to the clone's `.git/info/exclude`, never to a `.gitignore`: add `.faro/` to `.gitignore` yourself if you want none of it committed.

## Choices worth knowing

- Only interactive, top-level agents get the delegation tools, so delegation never nests. Delegated subagents get `faro_claim` and `faro_board` only.
- `faro_route`, `faro_delegate`, `faro_result` and `faro_council` return their report both as text and in `structuredContent.report`, because some clients (Claude Code among them) show the model only the structured part when both exist.
- Reviews avoid the author's vendor and ignore lane load: the best reviewer, not the least busy one.

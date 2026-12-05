# Smoke flows that can't be driven headless

The modules in `bench/flows/flows/smoke-*.mjs` cover the flows listed in their items. This file
records the flows of `docs/archive/FLOWS-1.x.md` (the 1.x flows) that 2.0 kept and no smoke item drives, plus a few
added in 2.0, and why. A 1.x flow that 2.0 removed has no row. "Another agent"
means the flow is outside this workstream (the task's exclusion list); a shared RPC used only as
setup does not claim that flow.

## Needs a service the daemon can't be given locally

| Flow | Why |
|---|---|
| Look after this PR (PR care) | Needs GitHub checks, review comments and `gh pr merge`; no PR on the bench daemon. Behind it are `faro.pr.read`, `faro.pr.strip`, `faro.pr.fix`, `faro.pr.merge` and `faro.pr.care`, which all read the PR through the GitHub CLI. |
| Answering a permission / The third leg / What it runs | Permission cards are the safety agent's scope. The permission hook itself is exercised by `always-rules` and `files-thread-made`. |
| A vendor that is down | Needs an induced provider outage after its retries; no local RPC can fail a provider on demand. |
| Scheduled agents | Schedules live in the host plugin settings and run from a timer; no RPC writes or runs one. |
| Worktree setup | The `worktree.create.after` hook only fires for a worktree Paseo itself creates; `ctx` has no create-worktree call. No RPC reads the bootstrap result or runs it again. |

## Needs a phone, a push buffer or a client window

| Flow | Why |
|---|---|
| The finish push | A push goes to Paseo's notifier; no RPC reads the sent notices or their title/body. |
| Calm pushes | Same push buffer, plus client focus and the 12 s coalescing window. |
| How loud a notice is | Levels are client/settings state; no server RPC reads the chosen level. |
| Who gets pinged | Phone/window routing is settings plus the push transport; nothing to read back. |
| Hold while busy | Client presence plus the push buffer; the presence RPC is covered by `status-button`, the hold itself has no server state. |
| Where a push goes | The destination is chosen by Paseo's notifier, not by a Faro RPC. |
| What needs you | The inbox/Approvals card is a client surface; the underlying permission hook is exercised by `always-rules` and `files-thread-made`, and the card flows are another agent's. |
| The status button | Its panel, glyph and queued label are client state. The item proves `faro.presence`, which is the server side of "who has you". |
| Effects on Auto | Auto's Full/Lite choice is made in the client from cores, memory, battery and pressure. There is nothing on the server for an item to read. |

## Partly proven by an item

| Flow | What the item proves, and what it does not |
|---|---|
| Always rules | `faro.answer` with `always` returned the exact rule and `ruleMatches` checked it against the wait's own exact pattern. Saving it in Settings and the later auto-allow are client state. |
| Files a thread made | The item allows a new file's request and asserts the later edit was answered for the agent as its own (`faro.auto.why = "own"`), if the provider asks for the first write. |

## Hook-only, or another agent's flow

| Flow | Why |
|---|---|
| From Home to a running agent | Composer and Home cards; the server hook it relies on is covered by the delegation item. |
| What every agent gets | The open hook's instructions have no read RPC. Their effects show up indirectly in the agent runs. |
| Checks from the start | Needs an auto-checks track on a lead's first build turn; `autoChecks` is a host setting and the track is only reachable through `faro_result` from the agent. |
| Checked subagent results | Needs a delegated thread with a `faro-result` block; the delegation item starts a child but does not assert the result card. |
| Turn start | Hook-only: it settles old cards, takes a checkpoint and starts a checks track. `restore-branch` lists and restores the checkpoint; the rest has no item. |
| After every turn | Hook-only. `reading-answer` asserts its recap; the queue, the finish push and the PR waiting line have no item. |
| Picking a model / What worked for you | Another agent (routing). |
| Council rounds / Arena / Swarm / Memory / Restart fresh | Another agent (council, arena, hive, memory, restart). |
| Contract and drift / Auto-Run | The `contract-autorun` flow was removed, and `faro.contract.*` has no registered handler. No item drives either. |

## Added in 2.0, no item yet

| Flow | Why |
|---|---|
| Retries and strikes (Agent and Orchestrator) | `retry_of` is an input of the `faro_delegate` agent tool, shown to an Orchestrator lead only. The daemon keeps the strike count and no RPC reads it. |
| Suggested rules (Review and the pull request) | `faro.memory.suggestions`, `faro.memory.dismiss-suggestion` and `faro.memory.accept-rule`. The memory flow calls only `faro.memory.note`, `faro.memory.search` and `faro.memory.stats`; `faro.memory.accept-rule` writes the repo's `.faro/config.json`. |

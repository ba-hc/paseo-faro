# Smoke flows that can't be driven headless

The modules in `bench/flows/flows/smoke-*.mjs` cover the flows listed in their items. This file
records every other heading in `docs/FLOWS.md` and why no smoke item drives it. "Another agent"
means the flow is outside this workstream (the task's exclusion list); a shared RPC used only as
setup (for example `faro.contract.start` for the budget card) does not claim that flow.

## Needs a service the daemon can't be given locally

| Flow | Why |
|---|---|
| Guided review | Needs a review agent started against a real diff and its findings read back; the review flows belong to another agent. |
| Approve for me | Needs the review/approve wire and a decision model; another agent owns it. |
| Checked by Faro | Needs `gh` and an open pull request: the block is written into its description. |
| Look after this PR | Needs GitHub checks, review comments and `gh pr merge`; no PR on the bench daemon. |
| Answering a permission / The third leg / What it runs | Permission cards are the approve/safety agent's scope. The permission hook itself is exercised by `always-rules` and `files-thread-made`. |
| A vendor that is down | Needs an induced provider outage after its retries; no local RPC can fail a provider on demand. |
| Scheduled agents | Schedules live in the host plugin settings; there is no RPC that writes one, and `faro.schedule-run` refuses an unknown id. |
| Worktree setup | The `worktree.create.after` hook only fires for a worktree Paseo itself creates; `ctx` has no create-worktree call. A manually made `git worktree` has no bootstrap record, so `faro.worktree-status` is null and `faro.worktree-setup` refuses. |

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
| Peek | The peek feed (`faro.peek`) is a subscription and `ctx.rpc` is request/response. The item reads the same timeline slice through `faro.mission.tail`; the live feed and the floating card are not proven. |
| The status button | Its panel, glyph and queued label are client state. The item proves `faro.presence`, which is the server side of "who has you". |
| Review load | The total and "Done reviewing" live in client state; the item proves `faro.review.since` and its stable change signature, which feed the number. |
| Effects on Auto | Auto's Full/Lite choice is made in the client from cores, memory, battery and pressure. The item proves the server's scenery and wallpaper reads. |

## Partly proven by an item

| Flow | What the item proves, and what it does not |
|---|---|
| Mission budget | `faro.budget-act` raised a mission from 400 to 600 tokens and stopped it, read back from `faro.contract` and `faro.budget`. The automatic 80 % warning and 100 % stop need a real turn's usage report. |
| Always rules | `faro.answer` with `always` returned the exact rule and `ruleMatches` checked it against the wait's own exact pattern. Saving it in Settings and the later auto-allow are client state. |
| Files a thread made | The item allows a new file's request and asserts the later edit was answered for the agent as its own (`faro.auto.why = "own"`), if the provider asks for the first write. |
| Linked tasks | `Start now` is driven; the automatic start when the chosen thread finishes is not (its 2.5 s turn-end race is left to the real run). |
| Someday and spare quota | `Run now` started a task in its own worktree and the list moved it to done. Automatic harvest needs host quota data and the off-by-default `harvest` setting. |

## Hook-only, or another agent's flow

| Flow | Why |
|---|---|
| From Home to a running agent | Composer and Home cards; the server hook it relies on is covered by the delegation and run items. |
| What every agent gets | The open hook's instructions have no read RPC. Their effects show up indirectly in the agent runs. |
| Checks from the start | Needs an auto-checks track on a lead's first build turn; `autoChecks` is a host setting and the track is only reachable through `faro_result` from the agent. |
| Checked subagent results | Needs a delegated thread with a `faro-result` block; the delegation item starts a child but does not assert the result card. |
| Question defaults | Needs a `faro_ask` call and the While-it-asks setting; no RPC reads the default card. |
| Turn start | Hook-only; its effects (the checkpoint, provenance, clock, failure clear) are asserted by `turn-guard`, `which-thread` and `time-per-turn`. |
| After every turn | Hook-only; its recap, evidence, queue, link and profile effects are each asserted by their own item. |
| Side chat and Is this right? | Another agent (side-check). |
| Picking a model / What worked for you | Another agent (routing). |
| Council rounds / Arena / Swarm / Memory / Restart fresh | Another agent (council, arena, hive, memory, restart). |
| Contract and drift / Critic before Auto-Run / Auto-Run | Another agent (contract-autorun, contract-critic). |
| The analyzers: Tests for this change, Proof lab, Do the tests bite?, Lines no test ran, New problems, Does it start?, Build size, Faster or slower, Safety checks, Data at risk, Breaking for clients, Callers not updated, Handle with care, House checks, Written twice, Settings the change needs | Another agent (the analyzer workstream). |

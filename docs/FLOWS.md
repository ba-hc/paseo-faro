# Faro 2.0 flows

How each path runs, from the tap to the agent. The 1.x flows (92 diagrams, many of them for features 2.0 removed) are kept in [archive/FLOWS-1.x.md](archive/FLOWS-1.x.md).

- [Home and the main agent](#home-and-the-main-agent)
- [Sending from New thread](#sending-from-new-thread)
- [Picking a model](#picking-a-model)
- [Single and Orchestrator](#single-and-orchestrator)
- [Swarm](#swarm)
- [Arena](#arena)
- [Council](#council)
- [What needs you](#what-needs-you)
- [Quota limit](#quota-limit)
- [Add project](#add-project)
- [pstack](#pstack)
- [Review and the pull request](#review-and-the-pull-request)
- [Checkpoints](#checkpoints)

## Home and the main agent

```mermaid
flowchart TD
  H[Open Home] --> L["Live client state: agents, threads, quotas"]
  H --> R["faro.home.stats(tz), cached on the device"]
  L --> NOW["Needs you / Working / Done, agent graph once there are workers"]
  H --> DEC["faro.home.decisions every 60 s"]
  DEC --> NOW
  R --> NUM["Figures, activity, models"]
  T[Turn ends] --> LOG["One row in faro-stats.jsonl"]
  LOG --> R
  M[Message the main agent] --> E{Main agent open?}
  E -->|yes| SEND[Send to its thread]
  E -->|no| NEWM["Orchestrator in the picked project (your last one) or Chats, routed as a plan there, marked faro.main"]
```

The numbers refresh every 30 seconds while Home is open. The newest open agent marked `faro.main` is the main agent, and **New main agent** sends the next message to a fresh one. A main agent keeps its tools in Chats; only plain chats get the lite turn.

Decisions join *Needs you*: a PR under care that is ready, held or red with nobody fixing it (from its last look), the PR of each thread in *Now* (read with `gh` at most every two minutes per folder, never outside git), and `/interrogate` findings that reproduced in the last day. On the web, `a` merges a ready PR, `f` fixes a red one or sends findings, `d` dismisses findings.

## Sending from New thread

The route is worked out while you type, so Send makes one create call and the thread opens as soon as its workspace exists.

```mermaid
sequenceDiagram
  participant You
  participant NT as New thread (client)
  participant D as Faro daemon
  participant P as Paseo
  NT->>D: faro.project.warm(cwd) when a project is picked
  You->>NT: type
  NT->>D: faro.route(text) after 350 ms idle (Auto in Single, Orchestrator or Chat, 4+ characters)
  D-->>NT: pick (lane, effort, why)
  You->>NT: Enter
  NT->>P: workspaces.create(source, agent: config + cwd + prompt)
  P-->>NT: workspace_ready
  NT->>You: open the thread
  P->>D: agent.create.before (mode, ports)
  P->>D: agent.open.before (discipline, check, rules, tools, reads cached by warm)
  P-->>You: first token
```

With **Own worktree** on, the worktree's folder only exists once it is made: Faro creates the workspace, opens it, then starts the agent in it.

## Picking a model

```mermaid
flowchart LR
  A[Open picker] --> B{Fleet snapshot}
  B -->|memory or localStorage| C[Draw at once]
  B -->|older than 60 s| D[faro.fleet in the background]
  D --> C
  C --> E[Auto, then Recent, then by provider]
  E --> F[Search, arrows, Enter]
  F --> G[Effort row]
  G --> H["Remembered for this host, a host with none starts on Auto"]
```

The model you pick and the last project are remembered per host, because a lane key means something only on the host that offered it. The mode and Own worktree are remembered across hosts. Auto scores every usable lane on the task's kind, tier, quota left (keeping the reserve), the preset's workhorses and pins, and what Faro learned from your results. OpenCode lanes follow the spend rule: free, or free and cheap.

## Single and Orchestrator

```mermaid
flowchart TD
  S[Send] --> M{Mode}
  M -->|Single| A[One agent, lite discipline, no crew tools]
  M -->|Orchestrator| O[Lead with routing tools]
  O --> W[faro_delegate: workers on routed lanes]
  O --> I[faro_delegate orchestrate: isolated orchestrator]
  I --> W
  W --> C[Checks track and review hand-over]
  C -->|red, own files| L{Strike ledger}
  L -->|strike 1| W2["retry_of: same task, another vendor"]
  L -->|strike 2| ESC[Escalate a tier, another vendor]
  L -->|strike 3| REF[Refuse a 4th try: report to you]
  W2 --> C
  ESC --> C
  C -->|review| RV["Reviewer: findings with repro_cmd"]
  RV --> RP{".faro files trusted or check allowed?"}
  RP -->|yes| RUN[Re-run each repro: keep what fails]
  RP -->|no| UNP[Forward as unproven]
  RUN --> R
  C -->|green| R["Result back to the lead, one wake-up, measured footer"]
```

The checks track starts on its own only while **Auto checks** is on, in Orchestrator as for any lead (2.0.3); with it off the lead's note tells it to start one itself.

The daemon keeps the count, not the model. A try that hit a rate limit, a quota stop or an outage is not a strike, and neither is a red check that names none of the worker's own files. A retry after a strike starts with what the daemon saw: the tail of its own check run or the blocker, and the files changed, so the lead pastes nothing. Caps: 2 fix and 2 review delegates and 6 write tries per task; for an isolated orchestrator also 12 workers and 30 minutes from its first worker. The wake-up ends with a footer Faro measures itself: the last project check it saw, the diff's files and lines, and workers started, retried (how many repaired), escalated and refused, findings reproduced and dropped, wall time.

## Swarm

```mermaid
flowchart TD
  T[Task] --> WT[Swarm worktree off the project]
  WT --> PL["Planner writes .faro/swarm.md"]
  WT --> CK[Project check on your branch]
  CK -->|red| STOP[Stop before any worker]
  PL -->|"quota out"| PH["New planner: the free twin, or the best lane with quota"]
  PH --> LINT
  PL --> LINT[Plan lint, one fix round]
  LINT --> ROLL[Steps start as their needs merge]
  ROLL --> STEP[Cheap model per step, own worktree]
  STEP --> V[Own files, holds, check]
  V -->|pass| MERGE[Commit and merge into the swarm]
  V -->|fail| REP[Repair on the same model]
  REP -->|fail| ESC[Escalate a tier, another vendor]
  ESC -->|fail| FR["Frontier model, another vendor, sees every try"]
  REP & ESC & FR -->|pass| MERGE
  FR -->|fail| FAIL[Step failed]
  MERGE --> GATE[Merge gate: project check]
  GATE -->|all steps merged| RV["Reviewer from a vendor that built nothing"]
  RV --> RP[Re-run each repro_cmd: keep what fails]
  RP -->|none| DONE[Swarm branch ready]
  RP -->|some| FIX[One fixer, another vendor]
  FIX --> RE{Check passes, a repro now passes, no test weakened?}
  RE -->|yes| KEEP[Commit the fix] --> DONE
  RE -->|no| BACK[Reset to before the fix, findings reported open] --> DONE
```

Escalation is capped at 30 % of the steps and the frontier rung at 10 % (at least one each). The frontier rung comes only after an escalation that missed, and it is skipped when no frontier lane passes the spend rule. Both the escalation and the frontier rung read the swarm's spend afresh and are skipped once its budget is reached. A step's files may name a folder glob (`src/**`) or `.`: they count as that folder, or the whole repo, for the scope gate and for which steps may run side by side. A worker that commits its own work is judged on its diff from the step's start, and the merge takes that commit even if the worker switched branch, unless its branch holds commits from another branch (one started from `main`, say): those are refused before the merge, whatever the scope. Retry also re-runs the steps that were skipped because a step they need failed. A lane that fails two steps of a swarm, and more than it merges, gets no new step of that swarm while another lane can take it; a provider limit never counts against it. At every gate, a check that exits 0 but ran no tests is not green when the repo has test files; a repo with no tests yet is unchanged. The review runs only when every step merged and the check passed on the whole, the swarm has two steps or more, Faro may run the project's check and the diff is not empty. Its reviewer sees only the diff and the goal, and where Faro may not run the repo's own code (no trusted `.faro` files and no allowed check) no repro command runs, so nothing is auto-fixed. A fixer that commits its own fix is judged like one that leaves it uncommitted. The done note ends with one clause, like "Review (GPT-6.2 Astra): 3 found, 1 reproduced, fixed."

Home lists a running swarm under Working, on its planner's row, while the workers build in their own workspaces (they get no rows of their own): steps done and total, Stop, and each step with its diff. A swarm that ended with failed steps keeps its line under Done, with Retry. A step whose OpenCode Go model runs out of quota moves to the same model's free twin first, then to another vendor at the same tier. A planner whose quota runs out hands the plan to a new planner on the same model's free twin, or else on the best lane with quota, instead of the swarm failing; a passing rate limit still waits and continues on the same model.

![A swarm on Home: steps done, each step's model and state, and one step's diff](screenshots/home.png)

## Arena

```mermaid
flowchart LR
  T[Task] --> R[faro.route count 3]
  R --> W1["Worktree + model 1"]
  R --> W2["Worktree + model 2"]
  R --> W3["Worktree + model 3"]
  W1 & W2 & W3 --> PRE{"All done: does the check decide?"}
  PRE -->|"one passes, none pass, or the same change"| PICK["Faro picks one, the card offers Judge anyway"]
  PRE -->|no| J[Judge compares]
  J -->|unsure| J2[Stronger second judge]
  J --> CARD[Arena card with the pick]
```

With auto-judge on and two or more finished, the check runs first and only an undecided arena gets a judge. A judge that ends with low confidence hands the arena to a stronger one, once.

## Council

```mermaid
flowchart LR
  Q[Decision] --> WS[Workspace in the project or Chats]
  WS --> CH[Chair]
  CH --> M1[Member, vendor A]
  CH --> M2[Member, vendor B]
  CH --> M3[Member, vendor C]
  M1 & M2 & M3 --> R1["Round 1: each alone, through its own lens"]
  R1 -->|agree, high confidence| DEC[Chair's decision]
  R1 -->|otherwise| R2["Round 2: each reads the others unsigned"]
  R2 --> DEC
```

Members only read. The chair comes from a vendor no member uses when there is one, and the decision keeps the dissent visible.

## What needs you

```mermaid
flowchart TD
  P[agent.permission.before] --> T{Rule of two?}
  T -->|all three legs| LOUD[Critical notice]
  T -->|no| AA{Always rule or own files?}
  AA -->|yes| OK[Answered for you]
  AA -->|no| W[Waiting mark on the agent]
  W --> MC["Home: Allow / Deny; Hold to allow for a destructive or Rule of Two request; a plan: Open"]
  W --> SB["Sidebar: amber dot, the command as second line"]
  W --> PUSH{Level, quiet hours, presence}
  PUSH -->|breaks through| N[Push]
  F[Turn ends on a question] --> REC[Recap with lettered options]
  REC --> MC
  REC --> BTN[Option buttons in the chat]
  MC --> KEY["Keys, web with a mouse or trackpad: j/k move, a allow (never what needs a hold), d deny, 1-9 answer, Enter open"]
```

A full-access agent asks nothing, so the rule of two can't hold it back: when one turn reads untrusted content, touches a secret and sends data out, Faro leaves a Rule of Two card in the chat with each of the three, and pushes a notice when your notification settings let it through.

Presence comes from the web app: a beat every 30 s while its window is visible, focused and used, one "away" when it is hidden, loses focus or has had no input for 2 minutes (up to one beat late). The next input says "here" again. While you are looking, pushes stay quiet and finishes are batched; the daemon forgets a window after 90 s without a beat.

## Quota limit

```mermaid
flowchart TD
  E[Turn fails on a limit] --> Q{"Usage report: the window that stops it at 2 % or less?"}
  Q -->|yes| SPENT["Quota out: the login is marked out until the reset, its lanes score -40"]
  Q -->|"no, a 429"| RATE["Passing rate limit: retry after its delay, 2 min if it names none; marks nothing"]
  RATE -->|"4th in a row, no turn done between"| STUCK["Treated as out for 30 min"]
  SPENT --> CARD[Limit card in the chat]
  STUCK --> CARD
  RATE --> CARD
  CARD -->|"auto-resume on (off by default)"| WAIT[Resume at the reset, or at the retry time]
  CARD -->|tap the other model| HO[Hand the thread to another model]
  HO -->|bills extra credits| PAY["First tap asks, the button reads Spend credits: X, the second tap hands off"]
  CARD -->|tap Start| NOW[Resume now]
  SPENT & STUCK --> SAME["Quota only: your other login on its own (if you chose that), or paid credits (if allowed and no other vendor has quota)"]
  SPENT & STUCK --> AUTO["Quota only: hand-off to another vendor, or an OpenCode model's free twin, on its own, when the setting is on"]
  OUT[Vendor down] --> OS{"Outage setting"}
  OS -->|"off (default)"| OC["Card with Retry now and Another model; nothing is sent on its own"]
  OS -->|retry| RT["Retry after 10 s, doubling to 320 s, six tries, then it asks"]
  OS -->|handoff| OH[Continue on another vendor at once]
```

A quota stop (not a passing 429) is kept in Faro's state file, so a daemon restart doesn't route the next task back to the spent login before the reset (2.0.3). An OpenCode Go model that runs out of quota goes to its free twin (`opencode-go/deepseek-v4.1-flash` to `opencode/deepseek-v4.1-flash-free`): the same model at no cost, so it counts as an alternative for the automatic hand-off even though the vendor doesn't change. A hand-off from a thread in full access keeps full access on the new model, a custom provider counting as the one it extends (`claude-orq` as Claude). A drained quota is read from the plan's usage report, so a bare 429 while the window still has room never benches a vendor; with no report for the plan, a message that says the quota is gone (OpenCode Go's "limit is used up", "usage limit reached") counts as drained and a bare 429 does not. A hand-off onto a model that bills extra credits needs your second tap when `paidCredits` is `ask` (the default), happens on its own only when it is `allowed`, and is refused when it is `never`.

## Add project

```mermaid
flowchart LR
  IN[Folder, git URL, owner/repo or name] --> K{sourceKind}
  K -->|path| OPEN[Open the folder]
  K -->|git| SAME{Same remote already cloned?}
  SAME -->|yes| OPEN
  SAME -->|no| CLONE["git clone --progress, as a job"]
  CLONE --> POLL[Client polls the job every 800 ms]
  POLL --> OPEN
  K -->|name| NEW["mkdir + git init in the projects folder"]
  NEW --> OPEN
  OPEN --> NT[New thread on the project]
```

## pstack

```mermaid
flowchart LR
  C["/interrogate, /blast-radius, /verify-setup"] --> S[pstack screen]
  S --> I[Interrogate: two vendors, findings re-run in the repo]
  S --> B[Blast radius: boundaries, proof level, risks]
  S --> V["Verify setup: .faro/verify.md"]
```

They run only from your tap: no hook, timer, prompt text or lead tool, so they cost nothing on any turn.

## Review and the pull request

```mermaid
flowchart TD
  P["Review panel (workspace tab)"] --> PR["faro.pr.strip every 60 s"]
  P -->|No agent yet| SA["Start an agent: routed for the folder, pending comments as its first message"]
  P -->|Interrogate| IQ["pstack: two vendors try to break the diff, only what fails here is kept"]
  IQ --> F
  PR --> ST["#123, checks, open comments"]
  ST -->|Fix| FX[faro.pr.fix: failing checks and threads to the agent]
  ST -->|Merge| MG{"Held: a skipped test, a secret, hidden characters or a lookalike package?"}
  MG -->|no| M[Merge]
  MG -->|yes| ANY[Merge anyway, second tap]
  ST -->|Auto-fix| CARE["PR care: CI or a person's review wakes the agent"]
  ST -->|Merge when ready| AM["Squash-merges once checks pass, nothing is open and the review is approved or not required; a hold waits for you"]
  P --> F[pstack findings: Send, Send all]
  P --> CH[Changed files, diff per file]
  CH --> CM[Comment on lines]
  CM --> ONE["Send N comments: one message, path:line each"]
  P --> RU["Suggested rules: Add to rules, Dismiss"]
```

Bot reviews are kept as context and do not wake the agent; a person's change request does. CI fixes and timer nudges are capped at 3 each since CI last passed (`prWatchMax`), with a card and a push when the cap is hit, and after 10 wakes that only bring comments PR care leaves a card, sends one push and stops waking. Archived threads never wake.

## Checkpoints

```mermaid
flowchart LR
  T[Each turn starts] --> CP["Checkpoint: HEAD, and a stash commit when the tree is dirty"]
  R["/rewind or Command Center: Checkpoints"] --> L[The last ten turns]
  L -->|Restore, two taps| RS["Tracked files and HEAD back to before the turn, what was there stashed, the prompt back in an empty box"]
  RS -->|box ticked| NEW["Files the turn created moved to .git/faro/trash"]
  RS --> U[Undo]
  L -->|Turn began on another branch, or the agent is working| OFF[Restore is off for that row]
  L -->|Branch from here| BR["New worktree with the tree from before that turn, same model, no turn started"]
  BR --> NOTE["Note file .faro/branch.md: what was asked so far"]
```

Every mode takes the checkpoint, Single included (2.0.3); a plain chat in the chats folder takes none. Files the turn created stay put unless you tick the box on the armed row: the checkpoint keeps the untracked files from before the turn, and those that appeared since are moved into `.git/faro/trash`, never deleted outright. Undo puts them back, never over an existing file. If another agent works in the same folder, the first Restore is refused and one more tap forces it. The branched thread does not have the old conversation: you write its first message.

# Faro flows

Every path Faro takes, as the code runs it, in one place: the big picture, then 85 flows in 14 groups. Numbers are the defaults; the setting that changes one is named next to it. Nothing in these flows calls a model unless it says so.

What each feature is for: [Features](FEATURES.md). Settings, hooks and RPCs: [Reference](REFERENCE.md).

**How to read them.** Every diagram uses the same five colours:

```mermaid
flowchart LR
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111
    Y["You"]:::you ~~~ A["An agent"]:::agent ~~~ F["Faro"]:::faro ~~~ P["A ping or a push"]:::push ~~~ Q["Stays quiet"]:::quiet
```

## Index

| Group | Flows |
|---|---|
| **[The big picture](#the-big-picture)** | One task, from the moment you type it to the merged pull request |
| **[Starting work](#starting-work)** | [From Home to a running agent](#from-home-to-a-running-agent) · [What every agent gets](#what-every-agent-gets) · [Picking a model](#picking-a-model) · [What worked for you](#what-worked-for-you) |
| **[In the composer](#in-the-composer)** | [Steer and the hold](#steer-and-the-hold) · [Side chat and Is this right?](#side-chat-and-is-this-right) · [Run](#run) |
| **[Many agents](#many-agents)** | [Delegation](#delegation) · [Checks from the start](#checks-from-the-start) · [Checked subagent results](#checked-subagent-results) · [File claims](#file-claims) · [Collision radar](#collision-radar) · [Breaks together](#breaks-together) · [Council rounds](#council-rounds) · [Arena, start to keep](#arena-start-to-keep) · [Swarm, plan to land](#swarm-plan-to-land) · [The Captain](#the-captain) · [Auto-Run](#auto-run) · [Linked tasks](#linked-tasks) · [CREW.md and trust](#crewmd-and-trust) · [Memory, kept and recalled](#memory-kept-and-recalled) · [Which thread made it](#which-thread-made-it) |
| **[Long work](#long-work)** | [Contract and drift](#contract-and-drift) · [Critic before Auto-Run](#critic-before-auto-run) · [Question defaults](#question-defaults) |
| **[When a turn ends](#when-a-turn-ends)** | [Turn start](#turn-start) · [After every turn](#after-every-turn) · [The finish push](#the-finish-push) · [Calm pushes](#calm-pushes) · [Reading an answer](#reading-an-answer) · [Quota limit](#quota-limit) · [A vendor that is down](#a-vendor-that-is-down) · [Follow-up queue](#follow-up-queue) |
| **[Turns and cost](#turns-and-cost)** | [Mission budget](#mission-budget) · [Restore and Branch](#restore-and-branch) · [Handoff sheet](#handoff-sheet) · [Time per turn](#time-per-turn) |
| **[Getting your attention](#getting-your-attention)** | [What needs you](#what-needs-you) · [How loud a notice is](#how-loud-a-notice-is) · [Who gets pinged](#who-gets-pinged) · [Hold while busy](#hold-while-busy) · [Where a push goes](#where-a-push-goes) · [The digest](#the-digest) · [Peek](#peek) · [The status button](#the-status-button) · [Review load](#review-load) |
| **[Answering](#answering)** | [Answering a permission](#answering-a-permission) · [The third leg](#the-third-leg) · [What it runs](#what-it-runs) · [Always rules](#always-rules) · [Files a thread made](#files-a-thread-made) · [Snooze and wake](#snooze-and-wake) |
| **[Trust and the project check](#trust-and-the-project-check)** | [Repo trust](#repo-trust) · [The project check](#the-project-check) · [Worktree setup](#worktree-setup) · [Verify and Commit](#verify-and-commit) · [Evidence under an answer](#evidence-under-an-answer) |
| **[Proving a change](#proving-a-change)** | [Tests for this change](#tests-for-this-change) · [Proof lab](#proof-lab) · [Do the tests bite?](#do-the-tests-bite) · [Lines no test ran](#lines-no-test-ran) · [New problems](#new-problems) · [Does it start?](#does-it-start) · [Build size](#build-size) · [Faster or slower](#faster-or-slower) |
| **[Safety before merge](#safety-before-merge)** | [Safety checks](#safety-checks) · [Data at risk](#data-at-risk) · [Breaking for clients](#breaking-for-clients) · [Callers not updated](#callers-not-updated) · [Handle with care](#handle-with-care) · [House checks](#house-checks) · [Written twice](#written-twice) · [Settings the change needs](#settings-the-change-needs) |
| **[Review and pull requests](#review-and-pull-requests)** | [Guided review](#guided-review) · [Approve for me](#approve-for-me) · [Split into a stack](#split-into-a-stack) · [Checked by Faro](#checked-by-faro) · [Look after this PR](#look-after-this-pr) · [Pins](#pins) |
| **[Recovery and automation](#recovery-and-automation)** | [Turn guard and Rewind](#turn-guard-and-rewind) · [Restart fresh](#restart-fresh) · [Scheduled agents](#scheduled-agents) · [Someday and spare quota](#someday-and-spare-quota) · [Hand back](#hand-back) |
| **[Look](#look)** | [Effects on Auto](#effects-on-auto) |

---

## The big picture

One task, from the moment you type it to the merged pull request. Every stage has its own flows below.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    subgraph S1["1 · Start"]
        H["Home: Chat, Project"]:::you
        AC["Arena · Council"]:::you
        CP["Captain · Contract"]:::you
        SC["Schedules · Auto-Run · Someday"]:::faro
    end
    subgraph S2["2 · Work"]
        RT["Router: provider, model, effort<br/>and what worked for you"]:::faro
        AG["Agent: project memory, faro_context<br/>Rule of Two on its requests"]:::agent
        SUB["Subagents on workhorses<br/>file claims · checked results"]:::agent
    end
    subgraph S3["3 · Turn ends"]
        RC["Recap: gist, Next, question,<br/>options, unverified"]:::faro
        GD["Turn guard · queue · quota and outage"]:::faro
        EV["Evidence: what ran, Verified,<br/>where the time went"]:::faro
        CR["Collision radar: who will conflict,<br/>who breaks together"]:::faro
    end
    subgraph S4["4 · Your attention"]
        LV["Level: passive to critical"]:::faro
        IN["Inbox · Mission Control · sidebar peek · status button"]:::quiet
        PU["Notice · push · digest"]:::push
    end
    subgraph S5["5 · Ship"]
        OV["Overview: changes, review, verify, commit<br/>proof lab · do the tests bite · lines no test ran<br/>safety checks · callers not updated · where the time went<br/>tests for this change · new problems · does it start · handle with care<br/>build size · data at risk · breaking for clients · house checks<br/>faster or slower · written twice · settings the change needs · split into a stack"]:::faro
        PR["PR: Checked by Faro,<br/>look after it, merge when ready"]:::faro
    end
    H & AC & CP & SC --> RT --> AG
    AG <--> SUB
    AG --> RC --> GD --> LV
    RC --> EV
    RC --> CR --> IN
    LV --> IN
    LV --> PU
    IN --> YOU["You: allow, pick an option,<br/>reply, snooze"]:::you
    PU --> YOU
    YOU --> AG
    EV --> OV
    AG --> OV --> PR
```

---

## Starting work

From a prompt on Home to a running agent with the right model and prompt.

### From Home to a running agent

Runs in the app. The daemon takes over once the agent exists.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    P["Prompt in Home, Plan first adds 'plan, build, verify'"]:::you --> M{"Mode"}
    M -->|Council| CW["Workspace: the project, or a fresh chat folder"]:::faro
    CW --> CS["Start the council: chair, then 2-4 seats"]:::faro --> CO["Opens the chair's chat"]
    M -->|Arena| AP{"Auto?"}
    AP -->|yes| AR["Route the task: 3 picks, different vendors first"]:::faro
    AP -->|no| AM["Your 2-4 models"]:::you
    AR --> AW["One worktree per model, branched off the project"]:::faro
    AM --> AW
    AW --> A2{"At least 2 worktrees?"}
    A2 -->|no| AE["Error, nothing starts"]:::quiet
    A2 -->|yes| AA["One agent per worktree, same prompt"]:::agent --> AO["Opens the first one"]
    M -->|"Chat, Project, New"| R{"Auto on?"}
    R -->|yes| RT["Route now, so the pick reflects quota right now"]:::faro
    R -->|no| RM["The model you picked"]:::you
    RT --> W{"Where"}
    RM --> W
    W -->|Chat| WC["~/Paseo/Chats"]
    W -->|New| WN["~/Work/name, with git init"]
    W -->|"Project, Worktree on"| WW["A new worktree, branched off"]
    W -->|Project| WP["The project folder"]
    WC & WN & WW & WP --> S["Agent starts"]:::agent --> O["Opens the workspace"]
```

### What every agent gets

As an agent opens, Faro appends to its system prompt, always in this order and with nothing time-dependent, so the providers' prompt cache stays warm. The reads behind them (the check, the repo rules, the house checks, the workhorses) all start at once, and none waits on the daemon's usage read: an agent opens in about 100 ms.

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111

    A["An agent opens"]:::agent --> B["1 · Faro discipline, if on<br/>full, or two lines for a plain chat or a quick or explore task"]:::faro
    B --> C["2 · Its role prompt<br/>Captain, critic, judge, council seat or chair, arena candidate"]:::faro
    C --> D["3 · The project check, if discipline is on<br/>not for council, plain chats or explore tasks"]:::faro
    D --> E["4 · Repo rules from a trusted .faro/config.json<br/>up to 20, not in plain chats"]:::faro
    E --> F["5 · A delegated subagent: the worker note<br/>do it yourself, claim files first, end with a faro-result block"]:::faro
    F --> G["6 · A main agent: faro_route, faro_delegate, faro_result, faro_council<br/>with Delegation tools on, not in plain chats"]:::faro
    G --> H["7 · Main agents and subagents: faro_claim and faro_board"]:::faro
    H --> H2["7b · In a project: faro_context, with Context tool for agents<br/>the lead and its threads: faro_recall and faro_note, with Project memory<br/>faro_why, with Provenance · faro_ripple, faro_affected, faro_contract_changes and faro_similar_code, with their settings<br/>the files that break often here · the house checks by name, with Handle with care's note"]:::faro
    H2 --> I["8 · Environment: Claude's context budget (Haiku: 90K at most),<br/>the worktree's ports"]:::faro
    I --> J["9 · Question kinds, with discipline on: your call, pick any, order, Draft<br/>with While it asks on Keep going: the default note and faro_ask"]:::faro
    J --> K["10 · A mission lead: its contract note and faro_milestone<br/>a Captain: never settle a taste call"]:::faro
    K --> L["11 · Crew rules from .faro/CREW.md, when the file is what you last saved"]:::faro
    L --> M["12 · A branched thread: where its note is"]:::faro
```

### Picking a model

The same router serves Auto on Home, `faro_route`, `faro_delegate`, councils, arenas, the Captain, Escalate, Auto-Run and schedules.

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Task text, first 600 characters"] --> K{"Exactly one keyword rule matches?<br/>review, debug, plan, ui, explore, quick"}
    K -->|yes| KIND["Kind"]:::faro
    K -->|no| G["Best guess: the first match,<br/>else build, or quick for 3 words or fewer"]
    G --> DM{"Decision model on, a key found,<br/>12+ characters, not backing off?"}
    DM -->|"no (default: rules only)"| KIND
    DM -->|yes| GD["Gemini Decision 1 reads 800 characters,<br/>code dropped, secrets masked, 2.5 s timeout"]
    GD --> C{"Confidence 0.6 or more,<br/>or a kind the rules also saw?"}
    C -->|yes| KIND
    C -->|"no, or an error"| G2["Keeps the rules' guess"] --> KIND
    KIND --> L["Lanes: every model on every enabled, ready provider<br/>OpenCode: DeepSeek on Go only, unless you allow more"]
    L --> SP{"routeSpend allows it?<br/>cheap (default): $0 or at most $0.20 in / $0.70 out per MTok<br/>a model with no known price counts as expensive"}
    SP -->|no| DROP["Never a candidate, not even pinned or asked by name"]:::quiet
    SP -->|"yes, or a subscription"| Q["Quota from the daemon's usage read: kept a minute;<br/>up to 15 min old it answers at once and a new read runs behind it"]:::quiet
    Q --> SC["Score each lane, table below"]:::faro
    SC --> SO["Sort by score; for 2 or more picks, different vendors first"]
    SO --> EF["Effort for the kind, or a workhorse's fixed effort"]
    EF --> OK{"Top score above -5?"}
    OK -->|yes| PICK["Pick + its reasons"]:::faro
    OK -->|no| NONE["Nobody to delegate to"]:::quiet
```

What moves a lane up or down:

| Factor | Points |
|---|---|
| Pinned for this kind (Settings → Routing, or the repo's `route`) | +20 |
| A model that bills extra credits (Fable, Astra), not pinned | −10 |
| A workhorse, for build, explore and quick | +5 (other unpinned lanes −2, and vendor lead doesn't count) |
| The vendor that leads for this kind, second, third | +3, +2, +1 |
| Tier the kind wants (plan, debug, review, ui: strongest · build: standard · explore, quick: fast), one step off, further | +2.5, +1, −0.5 |
| The provider's default model | +0.3 |
| Each agent already running on that subscription | −1.2, down to −6 |
| Each version behind the newest | −0.5, down to −1.5 |
| Free, alpha, preview or beta, not pinned (a free OpenCode lane is scored by the price rows instead) | −3 |
| Free OpenCode model with a track record (DeepSeek, GLM, Qwen…), for build, explore, quick and review · a stealth or alpha one | +1.5 · 0 |
| Free OpenCode model, for plan, debug and UI · a stealth or alpha one | −1 · −3 |
| Cheap OpenCode model (at most $0.20 in / $0.70 out per MTok) | +0.5 |
| A paid lane on a gateway that ran out of quota (until its reset, 6 h when unknown) | −12 |
| The free twin of the model that just hit its limit | +8 |
| OpenCode Zen (per use), not pinned | −1.5 |
| A vendor to avoid (a delegated review, Escalate, the arena judge) | −8, and +1 for every other vendor |
| Quota: no usage report | +0.75 |
| Quota: an account problem | −6 |
| Quota: below the reserve (10 %, Minimum reserve) | −12 |
| Quota: share left | +1.5 × share |
| Quota: runs out within 6 h, before it resets | −1.5 |
| A strongest-tier lane burning its week too fast | up to −2 |
| A strongest-tier lane for build, ui, explore or quick, under 30 % of the week left | −1.5 |
| The week resets within 24 h with over 40 % left | +0.8 |
| Your record with this model for this kind of task (six turns or more) | up to ±2 |

The strategy shifts the tier a kind wants: quality one up, saver one down, Escalate one up. Effort by kind: plan high, build medium, debug high, review high, ui high, explore low, quick low; saver puts low and medium first, quality high and xhigh.

### What worked for you

Auto learns a little from your own turns. Nothing here calls a model: the signals are the evidence Faro already reads under an answer, and what you do with the turn.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["A top-level turn ends<br/>(not a swarm worker's)"]:::agent --> E{"It changed files?"}
    E -->|no| N["No outcome"]:::quiet
    E -->|yes| V["Its evidence: verified, failed,<br/>stale or unverified"]:::faro
    V --> O["One outcome: model, kind of task, signal<br/>~/.paseo/faro-track.json"]:::faro
    R["You restore the turn,<br/>or reject its before/after"]:::you --> B["A bad outcome for that model and kind<br/>(the restore's Undo takes it back)"]:::faro
    G["The guard catches a loop,<br/>or a thread fails and you're offered Escalate"]:::faro --> B
    B --> O
    SW["A swarm step through Faro's gates:<br/>its cheap model, then a model a tier up"]:::faro -->|"passed: verified<br/>missed: failed"| O
    O --> W["Per model and kind: weighted by age (half-life 45 days),<br/>smoothed, against the kind's pooled rate"]:::faro
    W --> M{"Six turns or more?"}
    M -->|no| Z["No nudge"]:::quiet
    M -->|yes| P["Up to ±2 points on that lane,<br/>with its reason in the picker"]:::faro
```

The kind is the one Faro routed the agent as, or, for an agent you started on a model yourself, the kind its first words suggest. Background helpers and turns that changed nothing don't count. A swarm's workers are judged by Faro's own gates instead of their own word: each step gives the cheap model that built it a build outcome (verified when it passed, alone or after one more turn; failed when it didn't), and the model a tier up one of its own, so the swarm's router learns which cheap model passes in your repos. **Learn from outcomes** off keeps the record but stops the nudge; **Forget the record** clears it.

---

## In the composer

Steering a running agent, asking on the side, running a command.

### Steer and the hold

```mermaid
sequenceDiagram
    autonumber
    participant Y as You
    participant F as Faro (daemon)
    participant A as Agent
    Y->>F: a message while the turn runs: Steer now or Interrupt and send
    alt an interrupt, or a hold of 0 s
        F->>A: send now
        F->>A: a line in the chat, Interrupted or Steered
    else a steer
        F->>A: hold it on the agent for 3 s, the pill shows Send now, Edit, Cancel
        opt another message inside the window
            Y->>F: it joins the first, and the clock starts again
        end
        alt Send now, or the time is up
            F->>A: send it as a steer
            F->>A: a line in the chat, Steered
        else Cancel or Edit
            F-->>Y: the text comes back to the composer
        end
    end
```

The hold is on the agent's metadata, so every device sees it, and the daemon is what sends it when the time is up: closing the window loses nothing. After a daemon restart a hold still on an agent counts down again; one older than 10 minutes is dropped. A send that fails comes back as "Not sent", waiting for you. A provider that can't take a steer stops the turn and starts a new one, and then the line says Interrupted. A message sent from Paseo's own composer doesn't pass through here, so it has no hold and no line.

### Side chat and Is this right?

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    Q["/btw, Ask on the side, or the Side chat row in Tools"]:::you --> H{"A side helper for this thread is alive?"}
    H -->|yes| SM["The same helper, told where the thread stands now"]:::faro
    H -->|no| NH["A new helper: routed as quick work, in a mode that asks before edits,<br/>hidden from the lists, parent is the thread"]:::faro
    NH --> RD
    SM --> RD["It reads the end of the thread: messages, files read and edited,<br/>commands run, no tool output, 7000 characters at most"]:::agent
    RD --> AN["An answer in under 120 words, shown whole"]:::agent
    AN --> AD["Add to chat: a chip on your next message<br/>Copy"]:::you
    C["Is this right? one sentence of the last answer"]:::you --> V["A helper routed as explore work, away from the thread's vendor<br/>when another has quota"]:::faro
    V --> VD["Verdict: Right, Partly or Wrong, with its evidence"]:::agent
    VD --> FX["Ask it to fix this: the claim, verdict and evidence go to the agent"]:::you
    AN --> CL["Esc at once, closing the panel after a minute,<br/>or 15 quiet minutes: the helpers are archived"]:::quiet
```

The helper starts in the provider's ask mode, so it can read files in the folder but not write, and it gets 2 minutes to answer. Nothing runs until you ask, the agent you asked about is never written to, and a question costs one small turn on the helper's model. Where only the same vendor has quota, the check says so ("a weaker check").

### Run

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["A turn completes with an answer"] --> B{"Run on, and shell code blocks in the answer?"}
    B -->|no| N["No card"]:::quiet
    B -->|yes| C["A card under the answer: up to 6 commands,<br/>each shown in full and judged by What it runs"]:::faro
    C --> T["You tap Run on one"]:::you
    T --> D{"Can it be undone?"}
    D -->|no| HL["Press and hold, or the server refuses it"]:::you
    D -->|yes| S
    HL --> S["A terminal in the agent's folder, named Faro and the command,<br/>the command typed, exit code recorded"]:::faro
    S --> O["The last 14 lines of output and the exit code come back to the card"]:::faro
    S --> CP["The capsule lists the terminal, with Stop"]:::quiet
```

A command comes from model text, so Faro never runs one by itself. A command over 600 characters, or with control characters, isn't offered. In a `console` block only lines after a `$ ` prompt count.

---

## Many agents

Delegation, councils, arenas, swarms, the Captain, and what keeps parallel agents apart.

### Delegation

```mermaid
sequenceDiagram
    autonumber
    participant U as You
    participant A as Main agent
    participant F as Faro (daemon)
    participant R as Router
    participant S as Subagent
    U->>A: a task
    A->>F: faro_delegate(task, kind?, wait?)
    F->>F: kind as given, else rules and the decision model
    Note over F: a review with no avoid list avoids the caller's vendor and ignores lane load
    F->>R: rank lanes for this kind, from the caller's folder
    R-->>F: top pick and reasons
    F->>S: new agent in the same workspace, parent is the main agent
    F-->>A: thread card in the main chat
    alt wait
        F->>F: waits up to 45 s per call (Claude Code cuts a tool call at about 60 s)
    else no wait
        F-->>A: the thread's id, at once
        A->>F: faro_result(id), later, waits up to 45 s per call
    end
    S->>F: faro_claim(files), then works
    S-->>F: answer ending in a faro-result block
    F->>F: check the claim against git and the check
    F-->>A: state, "Faro verified: VERDICT", notes, last answer (8000 chars)
    A-->>U: a checked summary
```

### Checks from the start

With `autoChecks` on, and for every lead started from Home's **Orchestrator** tab, Faro starts the checks track itself instead of waiting for the main agent to ask for it. A lead started as a **Single agent** never gets one.

```mermaid
sequenceDiagram
    autonumber
    participant U as You
    participant A as Main agent
    participant F as Faro (daemon)
    participant C as Checks writer
    participant V as Reviewer
    U->>A: a build task (its first turn)
    F->>F: turn starts: a main agent (not a Single agent), made under 3 min ago, kind build, debug or UI,<br/>a spec over 1.7 KB (TASK.md and the files it names count)
    F->>C: new subagent on the best lane, another vendor when free (routeBlocked lanes never),<br/>brief = your words + "checks from the spec alone"
    Note over A: plans and writes the code, no test files while C writes them
    C-->>F: one table-driven test file, how to run it
    alt A still working and hasn't asked
        F-->>A: steer: the checks and the next step
    else A asks first
        A->>F: faro_result("checks"), waits up to 45 s per call
        F-->>A: the checks and the next step
    end
    A->>A: run them and the project check, fix what the spec says is wrong
    A->>F: faro_delegate(kind: review, no wait)
    F->>V: another vendor reads the diff against the spec
    V-->>A: at most ten findings
    A-->>U: done: checks pass, findings handled
    Note over F: A's turn completes with the checks never collected: Faro stops C
```

At most one track per lead, started on a build, debug or UI turn that begins within three minutes of the lead's creation. A spec of 1.7 KB or less gets none: on the DeepSeek bench every small spec lost time with a track (+17 % time, ×2.2 cost) and every spec of 1.9 KB or more won (−15 % time). The writer is briefed to finish in five minutes. If the lead asks for the checks after six minutes and it is still running, Faro archives it and tells the lead to write one suite itself. A track the lead never collected is stopped when the lead's turn completes, so no test file lands after the answer.

### Checked subagent results

Only for agents started by `faro_delegate`, once they are idle, with **Check subagent results** on.

```mermaid
flowchart TD
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    A["Subagent answer"]:::agent --> B{"A faro-result block, or a Status line?"}
    B -->|no| U1["UNVERIFIED: no status"]:::push
    B -->|yes| C{"Status"}
    C -->|"NEEDS_CONTEXT, BLOCKED,<br/>DONE_WITH_CONCERNS"| P["As claimed<br/>BLOCKED or concerns: an Escalate card for the parent"]:::faro
    C -->|DONE| W{"Writing work?<br/>build, debug, ui, quick"}
    W -->|no| OK1["DONE"]
    W -->|yes| G{"Git shows changes?<br/>only the files it listed, if it listed any"}
    G -->|no| U2["UNVERIFIED: said done, changed nothing"]:::push
    G -->|yes| K{"A check the repo trusts or you allowed?"}
    K -->|no| OK2["DONE, noted: no check ran"]
    K -->|yes| R{"Check passes?"}
    R -->|yes| OK3["DONE, noted: the check passes"]
    R -->|no| DC["DONE_WITH_CONCERNS"]:::push
```

Changes are measured from a snapshot taken when the subagent started, so another agent's earlier edits don't count. Listed files git doesn't show, and changes it didn't list, are added as notes.

### File claims

```mermaid
sequenceDiagram
    participant A1 as Subagent 1
    participant F as Faro
    participant A2 as Subagent 2
    A1->>F: faro_claim(["src/api/"])
    F-->>A1: granted
    A2->>F: faro_claim(["src/api/users.ts", "README.md"])
    F-->>A2: README.md granted, src/api/users.ts held by Subagent 1 for 3 min
    A2->>F: faro_board
    F-->>A2: every claim in the folder, oldest first
    Note over F: released when a subagent's turn ends, when an agent is archived, or 2 h after the last refresh
```

A folder claim covers everything under it. Claims are advisory: they tell agents who is where, they don't lock files.

### Collision radar

File claims and Same files catch two agents in one folder. Worktrees hide each other's work until merge time; the radar asks git now.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    W["A turn ends (looked at 20 s later), a screen reads a state<br/>over a minute old, or every 5 min while a thread works"]:::agent --> S["Each open workspace of a repo, the 8 most recent (40 in all):<br/>its files as a throwaway commit, through a temporary index"]:::faro
    S --> M["The default branch's tip stands in as main"]:::faro
    M --> P{"Both sides changed<br/>since they forked?"}
    P -->|no| SK["Nothing to compare"]:::quiet
    P -->|yes| G["git merge-tree --write-tree<br/>cached per pair of commits"]:::faro
    G -->|clean| OK["No conflicts between N branches"]:::quiet
    G -->|conflicts| C["A collision: the files, what each did,<br/>since when, who merges first"]:::faro
    C --> UI["Mission: Conflicts chip and strip<br/>Overview: Will conflict with …"]:::faro
    UI --> SEE["See the conflict: one file's regions, each side named,<br/>read from the merged tree when you open it"]:::faro
    UI --> UP{"Against main: Update from main (your tap)"}:::you
    UP --> UA["One note to the branch's lead: bring main in,<br/>resolve these regions keeping both intents, run the check, never push"]:::agent
    UI --> T{"Tell both: your tap, or the setting<br/>When two branches will conflict: Tell both agents"}:::you
    T --> N["One note to each lead agent: the files and the other side's diff<br/>(120 lines, secrets masked), queued behind a running turn.<br/>main is never told; a branch is told to fit main"]:::agent
```

Who merges first: main never moves, so the branch adapts; between two branches, a finished one goes before one still working, then the one with fewer changed lines. What was told is kept on the lead agent for 12 hours, so a restart doesn't tell it twice. A tree that takes over 30 s to read is skipped for 15 minutes. The radar sees text conflicts; logic that breaks without one is what [Breaks together](#breaks-together) checks.

### Breaks together

Two branches can each pass their check, merge without a conflict and fail together. The radar already knows which pairs merge cleanly; this runs the check on the merge itself.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    G["The radar: both sides changed since they forked,<br/>and git merges them cleanly"]:::faro --> T{"Check together: your tap on the Overview card or a clean pair,<br/>or Check clean merges together after turns (off)"}:::you
    T --> CK{"A check Faro may run?<br/>the setting needs one that may run on its own"}
    CK -->|no| NC["Not checked, and why"]:::quiet
    CK -->|yes| M["The merge as a throwaway commit: merge-tree, then commit-tree, no ref<br/>a throwaway copy, the project check, one pair at a time through the lab's gate"]:::faro
    M -->|passes| P["Passes together"]:::quiet
    M -->|fails| AG{"Fails again?"}
    AG -->|no| FL["Not checked: the check is flaky"]:::quiet
    AG -->|yes| S["Each side alone, unless the run log<br/>already has that exact tree"]:::faro
    S -->|both pass| B["Breaks together with …<br/>and the failing lines, secrets masked"]:::faro
    S -->|a side fails| F["Fails on its own: that side"]:::quiet
    B --> N{"Tell both: your tap"}:::you
    N --> A["One note to each lead agent: the other branch, a clean merge that fails,<br/>the failing lines (120 at most, masked), queued behind a turn"]:::agent
```

A result belongs to that pair of states (the newest 20 are kept across a restart); once either side changes it reads "Checked before the last changes". The merge commit is an unreachable object that git's garbage collection removes; no branch, ref, index or file of yours changes. A pair takes at most about four runs of the check.

### Council rounds

```mermaid
sequenceDiagram
    autonumber
    participant Y as You
    participant F as Faro
    participant C as Chair
    participant M as Seats (2-4)
    Y->>F: question, size, lens pack, Quick or Always rebut
    F->>F: route as plan, seats from the top tier, lenses rotated
    F->>C: chair from a vendor no seat uses, it holds the live card
    F->>M: round 1, own lens, read-only, under 250 words
    M-->>F: Vote, Stance, Confidence, Arguments, Pre-mortem, What would change my mind
    alt votes differ, or Always rebut
        F->>M: the others' positions, unsigned, shuffled per reader, nonce-tagged
        M-->>F: Flaws and Change, under 200 words
    else same vote at 80 % each or 85 % mean, or Quick, or Decide now
        F->>F: skip rebuttals
    end
    F->>C: Faro's tally and the final positions by seat
    C-->>F: Decision, Confidence, Why, Dissent, What would change it, Next
    F-->>Y: The council decided (push, not at night)
    Y->>F: Implement, Send to captain or Save as ADR
```

```mermaid
stateDiagram-v2
    [*] --> Positions
    Positions --> Rebuttals: positions differ
    Positions --> Synthesis: unanimous, Quick, Decide now, or one answer
    Positions --> Failed: fewer than 2 seats started
    Rebuttals --> Synthesis: every seat answered or went silent
    Synthesis --> Decided: the chair answers
    Synthesis --> Failed: the chair fails, or nobody answered
    Failed --> Positions: Retry, once
    Decided --> [*]
```

A seat that has stopped and stayed quiet for 15 minutes counts as silent; the check runs with the 10-minute timer. A rebuttal that fails falls back to that seat's first answer. **Implement** routes the decision as build work and starts an agent in the chair's workspace; **Save as ADR** writes `docs/adr/NNNN-title.md`.

### Arena, start to keep

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111

    T["Task with Auto, or 2-4 models"]:::you --> W["A worktree per model, branched off"]:::faro
    W --> C1["Model A"]:::agent
    W --> C2["Model B"]:::agent
    W --> C3["Model C"]:::agent
    C1 & C2 & C3 --> D{"Every candidate finished, failed or archived?"}
    D -->|"yes, Auto-judge on, 2+ succeeded"| CK["Run the check in each worktree, two at a time<br/>trusted or allowed checks only"]:::faro
    D -->|"yes, otherwise"| P1["Push: Arena finished"]:::push
    CK --> PP{"Does the check decide?"}:::faro
    PP -->|"one passes, all fail and one is closest,<br/>or the ones that pass made the same change"| PK["Faro picks it: the card in its chat says why"]:::faro
    PK --> P3["Push: Arena finished, which one and why"]:::push
    P3 -.-> JA["Judge anyway, on the card"]:::you
    JA --> J
    PP -->|"no"| J["Judge routed as review on a mid-tier model, away from<br/>the candidates' vendors, in a mode that asks before edits"]:::agent
    J --> JR["Rubric of 4-6 criteria, Scores, Base, Grafts, Risks, Next,<br/>then CONFIDENCE high, medium or low"]
    JR -->|"low, once"| J2["A max-tier judge takes a second look"]:::agent
    J2 --> P4["Push: a second judge"]:::push
    JR -->|"high or medium"| P2["Push: Arena finished"]:::push
    P2 & P4 & P3 --> K["Keep, two taps within 5 s"]:::you
    K --> KA["The other candidates' agents are archived;<br/>their worktrees and branches stay"]
```

Arena pushes are held at night. Arenas are rebuilt after a daemon restart, so a judge still starts, and **Judge anyway** still finds the candidates.

### Swarm, plan to land

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111

    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Swarm on Home: a task in a git project,<br/>3, 4, 6 or 8 at once"]:::you --> WT["A worktree for the swarm, branched off the project"]:::faro
    WT --> PL["Planner, one tier down from a planning model"]:::agent
    WT --> BASE["Meanwhile: the project check on the swarm's branch"]:::quiet
    PL --> PF{"Steps in .faro/swarm.md?"}
    PF -->|"none, or it waits for a permission"| F1["Failed: the card says why"]:::push
    PF -->|"2 to 16 steps, files and needs"| LINT{"Lint: a step with no files, a circle,<br/>a path not in the repo?"}:::faro
    LINT -->|"yes"| FIX["The warm planner fixes the plan, once;<br/>kept only if fewer are left"]:::agent
    LINT -->|"no"| BR{"The check on your branch?"}:::faro
    FIX --> BR
    BASE --> BR
    BR -->|"fails twice"| F2["Failed: fix your branch first"]:::push
    BR -->|"passes, flaky, or no check"| S["Rolling start: its needs merged, no step at work<br/>on its files, a slot free, earlier batches first"]:::faro
    S --> R["Router with cheap on, per start:<br/>the fast tier only, across subscriptions"]:::faro
    R --> W1["Cheap model in its own worktree"]:::agent
    R --> W2["Cheap model in its own worktree"]:::agent
    W1 & W2 -->|"past 3x the median, 10 min at least"| CUT["Faro stops the turn"]:::quiet
    W1 & W2 --> G["Gates: scope, hard checks on its diff,<br/>then the project check"]:::faro
    CUT --> G
    G -->|"all pass"| M["Commit and merge now, one merge at a time"]:::faro
    G -->|"a miss, or no change"| RP["Same model, one more turn,<br/>with what the gate said"]:::agent
    RP --> G2{"Gates again"}
    G2 -->|"pass"| M
    G2 -.->|"pass or miss"| LRN["The router learns: that cheap lane<br/>passed or missed a build step"]:::quiet
    G3 -.->|"pass or miss"| LRN
    G2 -->|"a miss, under 30% handed up"| UP["A model one tier up takes the worktree"]:::agent
    UP --> G3{"Gates again"}
    G3 -->|"pass"| M
    G3 -->|"a miss"| SF["Step failed, with why"]
    G2 -->|"a miss, share used"| SF
    W1 & W2 -->|"a permission, an error"| SF
    M -->|"conflict"| SF
    SF --> SKIP["Steps that wait on it: skipped"]:::quiet
    M & SF & SKIP --> MORE{"Steps left and not stopped?"}
    MORE -->|"yes"| S
    MORE -->|"no"| FC["Last check on the merged whole"]:::faro
    FC --> P["One push: done, with gaps, or failed"]:::push
    M & SF -.-> SP["Spent: each model's totals summed on the card,<br/>once more 8 s after the end"]:::quiet
    P --> U["Review the swarm's worktree, open a PR"]:::you
    ST["Stop"]:::you --> AR["The models at work and the planner are archived;<br/>the swarm ends Stopped"]:::faro
```

Nothing touches your branch and nothing is pushed. **Stop** archives the models at work and ends the swarm at once; a daemon restart marks a running swarm Stopped.

### The Captain

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    Y["Mission Control composer,<br/>/captain task or Ctrl+J"]:::you --> O{"A short order?<br/>merge #15, wait till Monday, approve"}
    O -->|yes| FO["Faro does it on your board, not the Captain:<br/>merge now or when green, hold the thread,<br/>allow the first permission that isn't destructive"]:::faro
    O -->|no| E{"A Captain exists, and not Fresh?"}
    MB["The Mission button"]:::you --> CT["The contract sheet, with the Captain as lead"]:::faro
    CT --> CAP
    E -->|yes| S["Steer the running Captain"]:::faro
    E -->|no| N["New Captain in ~/Paseo/Captain<br/>the profile tagged faro:captain, else routed as plan"]:::faro
    S --> CAP["Captain"]:::agent
    N --> CAP
    CAP --> P1["Ambiguous? offers two approaches"]
    P1 --> P2["Writes .faro/plan.md: tasks with files, done criterion, check"]
    P2 --> P3["Notes the base commit, keeps .faro/ledger.md"]
    P3 --> P4["faro_delegate: one task per agent, in parallel"]
    P4 --> P5["faro_result: reviews each result against the spec,<br/>then a review delegate for quality"]
    P5 --> P6["Reviews the whole branch, runs the check"]
```

`/captain <task>` fills the Captain's composer in Mission Control; you still press send. A line is an order only when it is short (up to eight words) and clearly one; anything else goes to the Captain as a task. The steps inside the Captain are its instructions, not code: Faro gives it the tools and the role prompt.

### Auto-Run

No model in the control loop: Faro starts the agents, runs the check, commits and ticks.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    S["Auto-Run plan"]:::you --> P{"A check the repo trusts or you allowed,<br/>an open task, no changes outside .faro/?"}
    P -->|no| X["Refuses and says why"]:::quiet
    P -->|yes| CG{"Critic before Auto-Run on?"}
    CG -->|no| N["Next open - [ ] task in .faro/plan.md"]:::faro
    CG -->|yes| CR{"A critic from another vendor reads the plan:<br/>a risk still open?"}
    CR -->|"no, or it could not read the plan"| N
    CR -->|yes| CH["Pause, push: Auto-Run waits on the critic<br/>Apply and run, or Run as is"]:::push
    N --> H{"A HUMAN line?"}
    H -->|yes| HP["Pause, push: Auto-Run needs you"]:::push
    H -->|no| A["Fresh agent, routed as build<br/>a stronger tier from attempt 3"]:::agent
    A --> WT{"Waits in 60-minute rounds"}
    WT -->|"asks a permission"| PP["Pause, push: waits on a permission"]:::push
    WT -->|"agent error"| F["Failed attempt"]
    WT -->|done| C{"Project check passes?"}
    C -->|no| F
    F --> R{"Retries left? (2)"}
    R -->|yes| A2["Next attempt gets the failure, 2500 chars"] --> A
    R -->|no| ST["Pause, push: Auto-Run is stuck,<br/>says if the check failed or the agent errored"]:::push
    C -->|yes| T["Tick the task, stage everything but Faro's scratch,<br/>unstage secret files"]:::faro
    T --> CM{"Commit 'Auto-Run: task'<br/>hooks get 10 minutes"}
    CM -->|fails| CF["Untick, reset the index, stop, push"]:::push
    CM -->|ok| MORE{"More open tasks?"}
    MORE -->|yes| N
    MORE -->|no| DN["Push: Auto-Run finished"]:::push
```

**Stop** takes effect after the current task. A daemon restart stops the run.

### Linked tasks

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    L["Then… on a working card: the task to start next"]:::you --> W["It waits in Faro's own folder, under that card<br/>up to 12 at once"]:::faro
    W --> T["That thread's turn ends"]
    T --> D{"How did it end?"}
    D -->|"completed, no question, nothing waiting"| S["Routed for its kind, a new thread in that folder"]:::agent
    D -->|failed| B["It stays held, one push: its linked task is waiting"]:::push
    D -->|"stopped, or it asked you something"| K["It keeps waiting"]:::quiet
    W --> N["Start now starts it at once · Unlink drops it"]:::you
    S --> LG["The event log gets a line, the Graph draws the arrow"]:::quiet
```

The link is yours: you wrote the task and chose the thread, and until it starts it only waits. A start that can't go (no model has quota) says so in one push and the link stays.

### CREW.md and trust

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    S["You add or edit rules in Mission, or a typed rule is added to it"]:::you --> SV["Faro writes .faro/CREW.md<br/>and keeps a hash of exactly that text"]:::faro
    ED["Someone edits the file elsewhere: a pull, a commit, an editor"] --> CH["It no longer matches the hash"]:::quiet
    CH --> RV["Mission says it changed: you look it over and save it"]:::you
    RV --> SV
    SV --> RR["Reread: idle threads of the project reopen to read it<br/>working ones are left alone"]:::faro
    OP["A thread opens in a project"] --> M{"The file is there, under 16 KB,<br/>and matches the hash?"}
    M -->|yes| IN["Its rules, up to 60, join the thread's instructions"]:::agent
    M -->|no| NO["Nothing from the file reaches it"]:::quiet
```

CREW.md lives in the repo, so a pull or a stranger's commit can change it, and its lines go into agents' instructions. That is why a rule is read only while the file is what you last saved in Faro, the same stance as `.faro/config.json` in [Repo trust](#repo-trust). Plain chats and the read-only helpers (council seats and chairs, judges, critics, the side chat) don't get it. A thread reads it when it opens, so a change reaches a thread that starts or resumes afterwards.

### Memory, kept and recalled

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["A turn ends"]:::agent --> G{"Project memory on, not a plain chat,<br/>not a helper or a council seat, a recap to keep?"}
    G -->|no| N["Nothing kept"]:::quiet
    G -->|yes| F[("~/.paseo/faro-memory.jsonl<br/>asked, found, files; secrets masked<br/>newest 5,000, up to 4 MB")]:::faro
    CO["A council decides<br/>(Save as ADR adds the file)"]:::agent --> F
    A["An agent: faro_recall, faro_note"]:::agent --> F
    Y["You: Recall, /recall"]:::you --> F
    F --> S["BM25 over the words, this project first<br/>no model, a few ms"]:::faro
    T --> U["Your messages in your own threads"]:::you
    U --> M{"A standing correction?<br/>(Faro's own prompts left out)"}
    M -->|yes| RU["A rule record"]:::faro --> SM{"The same rule<br/>in two threads?"}
    SM -->|yes| SU["Said more than once: in Recall"]:::faro --> C["CREW.md sheet, filled in; you press Save"]:::you
```

What comes back to an agent is marked as earlier threads' words, to check against the code. Search matches words, not meaning, with no stemming. A project is its git repository (worktrees included); a folder without git is its own project.

### Which thread made it

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["A turn starts"]:::agent --> B["Faro notes where HEAD is, and the repository<br/>(on the agent too, for a daemon restart)"]:::faro
    B --> C["The agent works and commits"]:::agent
    C --> D["The turn ends, whatever its outcome"]:::agent
    D --> E{"HEAD moved, Provenance on?"}
    E -->|no| Z["Nothing recorded"]:::quiet
    E -->|yes| F["The commits since, the newest 50,<br/>dated after the turn began"]:::faro
    F --> G["A line each in faro-provenance.jsonl: thread, model, kind,<br/>what it was asked (masked), patch-id"]:::faro
    G -.-> H["With Write a git note: a note under refs/notes/faro, local"]:::quiet
    I["You: /why path:line, or a commit in the Overview"]:::you --> J["git blame"]:::faro
    K["An agent: faro_why"]:::agent --> J
    J --> L{"Recorded, by hash or by patch-id?<br/>(a rebased or cherry-picked copy)"}
    L -->|yes| M["The thread, model and ask,<br/>and what that turn found, from project memory"]:::faro
    L -->|no| N["The commit, not made in a Faro thread"]:::quiet
```

Two threads at work in one folder at once are both credited, and the answer says it can't tell which. A commit you make by hand while a turn runs is credited to that turn's thread; one made with the Overview's Commit button, outside any turn, isn't recorded. A squash merge makes a new patch, so it isn't found.

---

## Long work

Contracts, critics and questions that don't stop the work.

### Contract and drift

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    G["/contract, the Command Center, Home's handshake or the Mission button"]:::you --> D["A read-only planner drafts it: milestones, done-when, limits<br/>or a plain skeleton when it can't"]:::faro
    D --> E["You edit it and press Confirm and start"]:::you
    E --> W["Writes .faro/mission.md, starts the lead<br/>with the contract on its metadata"]:::faro
    W --> M["The lead works and calls faro_milestone, with proof"]:::agent
    M --> CK{"Check each milestone, and a checker named?"}
    CK -->|yes| CH["A checker from another vendor reads that milestone's diff"]:::faro
    CK -->|no| NX["Next milestone"]
    CH -->|holds| NX
    CH -->|"flags something, Stop if it drifts on"| DR
    M --> RQ{"A permission request crosses a limit?"}
    RQ -->|yes| DN["Refused, with the reason the agent reads"]:::faro
    DN -->|"Stop if it drifts on"| DR
    M --> TE{"A turn ends with files outside the folders limit?"}
    TE -->|"yes, Stop if it drifts on"| DR
    DR["Drift: it stops where it is<br/>Off the plan, in Needs you"]:::push
    DR --> BK["Back to the plan"]:::you --> M
    DR --> AL["Allow X for this mission, added to the contract"]:::you --> M
    DR --> SP["Stop"]:::you --> FIN
    NX --> LS{"That was the last one?"}
    LS -->|no| M
    LS -->|yes| FIN["The evidence report: each done-when against what is on record<br/>push: Mission done"]:::push
```

The lead is asked once per milestone to say where it stands if it hasn't. Everything the contract reads comes from the lead's own report, git, the timeline and its metadata, never from a model in the loop, except the checker, which is started per milestone and only when the contract says so. A checker that can't answer leaves the milestone as it was.

### Critic before Auto-Run

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    S["Auto-Run plan"]:::you --> G{"Critic before Auto-Run on?"}
    G -->|no| GO["Auto-Run starts"]:::agent
    G -->|yes| R["A reviewer from another vendor reads .faro/plan.md<br/>up to 5 notes: risk, gap or ok, each with the step as it should read"]:::faro
    R --> F{"Could it read the plan?"}
    F -->|no| GO2["Auto-Run goes ahead and says why"]:::quiet
    F -->|yes| O{"A risk still open?"}
    O -->|no| GO
    O -->|yes| HD["Paused, push: Auto-Run waits on the critic"]:::push
    HD --> A1["Apply and run: the fixes for open risks go into the plan first"]:::you --> GO
    HD --> A2["Run as is"]:::you --> GO
    HD --> A3["Apply or Ignore each note, then start again"]:::you
```

The plan card's **Critic** button runs the same reader by hand; it only reads. A note applies to the plan as it was when the critic read it, and is refused if the plan has changed since.

### Question defaults

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    Q["The agent asks: up to 5 questions in a faro_ask call,<br/>or lettered options at the end of an answer"]:::agent --> M{"While it asks"}
    M -->|"Wait for me, the default"| W["It stops and waits for you, as it always did"]:::quiet
    M -->|"Keep going"| N{"Use the default after: 2 min, 5 min or never"}
    N -->|never| W
    N -->|"a time"| C["A clock starts: a Default tag and a countdown on the card,<br/>a tag on the sidebar row, a questions button above the composer"]:::faro
    C --> Y{"You answer, or Keep the defaults now?"}
    Y -->|yes| AN["The set closes, and the agent is told what stands"]:::you
    Y -->|"the time runs out"| S{"A taste call, or push, merge, delete,<br/>a migration, a deploy or a paid API in the text?"}
    S -->|yes| WT["No default: it waits for you"]:::push
    S -->|no| DF["The defaults stand, and the agent is told<br/>a lettered question gets its recommended option"]:::agent
```

You can reopen a closed set and change an answer: the agent is told which ones stand now. A taste call never goes ahead without you, and the agent's own pick on it stays hidden until you press What would you pick?, which is recorded as before or after.

---

## When a turn ends

What Faro reads off every finished turn, and what it does about it.

### Turn start

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["agent.turn.before"] --> B["Cancel a pending auto-resume, settle an open limit card"]:::faro
    B --> C["End a snooze quietly, unless it waits for this turn's end"]:::faro
    C --> D["Clear the failure mark and the question it ended on:<br/>the agent leaves Needs you"]:::faro
    D --> D2["A turn you started ends an outage wait<br/>and answers an open drift as Back to the plan"]:::faro
    D2 --> E["Mark the thread running in its group, start the turn clock"]:::faro
    E --> E2["The sidebar's glyph, the peek and the stall clock start reading its timeline"]:::faro
    E2 --> E3["Provenance: note where HEAD is<br/>How long: the usual time of turns like it on the agent, with five on record"]:::faro
    E3 --> F{"A UI task with preview in the trusted config?"}
    F -->|yes| G["Before screenshot, if the URL answers within 1.5 s"]:::faro
    F -->|no| H
    G --> H{"Top-level agent, Turn guard on?"}
    H -->|yes| I["Checkpoint: HEAD, branch, git stash create<br/>waits 3 s at most"]:::faro
    H -->|no| J["Turn runs"]:::quiet
    I --> J
```

### After every turn

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111

    E["agent.turn.after"] --> S0["Settle waits, clear the check cache,<br/>tell the snooze, sweep quiet threads every 30 min"]:::faro
    S0 --> O{"Outcome"}
    O -->|completed| R["Read the last turn from the timeline"]:::faro
    R --> G["Turn guard: loop, overlap, escalation cards"]:::faro
    G --> RC["Recap: gist, Next, question, options, unverified, context use"]:::faro
    RC --> CH{"Lettered options?"}
    CH -->|yes| CC["Choices card in the chat"]
    R --> EVN["If it changed files: the evidence card, hard checks,<br/>and what a looked-after PR waits on"]:::faro
    R --> RUN["The Run card, if the answer has shell commands"]:::faro
    RC --> TOP{"Not background?"}
    TOP -->|yes| HB["Hand-back snapshot, queue,<br/>after screenshot, onTurnAfter hook"]:::faro
    RC --> SCH{"A scheduled agent or a Someday run?"}
    SCH -->|yes| SS["Archive if nothing changed,<br/>else check and list in the digest"]:::faro
    R --> N13["1.13: an outcome for What worked for you, a line in project memory,<br/>the Rule of Two's legs, the proof lab if Prove after a turn is on,<br/>and the collision radar looks again 20 s later"]:::faro
    R --> N14["1.14: how long it took, for How long; a clean pair checked together<br/>when Check clean merges together is on"]:::faro
    R --> N15["1.15: where its time went, on the agent and in the project's record"]:::faro
    RC --> FP["The finish push"]:::push
    O -->|"failed, quota"| LM["Quota limit"]:::push
    O -->|"failed, other"| OU{"A vendor outage that Faro retries<br/>or hands on?"}
    OU -->|yes| OQ["Quiet: the retry or the hand-off is the answer"]:::faro
    OU -->|no| FL{"Quiet finish?"}
    FL -->|no| FM["Failure mark, push: X failed,<br/>first error line, at its level"]:::push
    O -->|"failed or stopped"| QP["Queue pauses"]
    E --> ALL["Any outcome: release a subagent's claims, count turns and minutes,<br/>the checkpoint into the ring of 10, linked tasks,<br/>council round, restart successor, arena, thread group,<br/>the commits it made, for Why is this line here"]:::faro
    O -->|completed| UB["The usage line under the answer, the mission's budget,<br/>a nudge to report a milestone, folders outside the limits"]:::faro
    ALL --> GR{"Last thread of a group done?"}
    GR -->|yes| GP["Push: All 3 threads done, one line each"]:::push
```

The group push needs **Notify when threads finish**, and isn't sent at night or while a Faro window has you with Calm pushes on.

### The finish push

```mermaid
flowchart TD
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    A["A turn completed"] --> C{"Quiet finish? background, subagent, thread,<br/>council, arena, restart, Auto-Run, schedule"}
    C -->|yes| Q2["No push of its own:<br/>its group, council or arena reports"]:::quiet
    C -->|no| D{"Snoozed before it ended?"}
    D -->|yes| Q3["No push"]:::quiet
    D -->|no| E{"Ends on a question?"}
    E -->|no| B{"Notify when an agent finishes?"}
    B -->|off| Q1["No push"]:::quiet
    B -->|on| N{"Night? 22:00-08:00, Quiet at night on"}
    N -->|yes| Q4["No push; unread, it shows in the morning digest"]:::quiet
    N -->|no| L
    E -->|yes| NY{"Notify when needed?"}
    NY -->|off| Q1
    NY -->|on| L["Level: question or finished<br/>your project rule, else Levels, else active"]:::faro
    L --> P{"Who gets pinged says push?"}
    P -->|no| Q5["No push; it's in the sidebar and To review"]:::quiet
    P -->|yes| CALM{"Calm pushes on, and not a question?"}
    CALM -->|yes| BUF["Calm buffer"]:::faro
    CALM -->|no| PUSH["Push now"]:::push
    BUF --> PUSH2["One push for the burst"]:::push
```

The push: title is the agent and its folder; a question makes it "… asks" with the question and its options; otherwise the gist, then the Next line (up to 100 characters), and "Not verified." when the claim wasn't checked. 220 characters in all.

### Calm pushes

```mermaid
sequenceDiagram
    participant A as Agent A
    participant B as Agent B
    participant F as Calm buffer
    participant P as Paseo push
    A->>F: finished, at 0 s
    Note over F: wait 12 s
    B->>F: finished, at 5 s
    Note over F: the wait restarts, never past 60 s from the first
    F->>F: at 17 s, flush (one note per agent, the latest)
    alt a Faro window has you
        F--xP: dropped, the app already shows them
    else you're away
        F->>P: "2 agents finished", one line each
    end
```

### Reading an answer

The recap is plain parsing, in English and Spanish, with no model call.

```mermaid
flowchart TD
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    M["The agent's last answer"] --> GI["Gist: first prose paragraph, no headings,<br/>tables, code or quotes, 220 chars"]:::faro
    M --> NX["Next: the last Next, Next step, Siguiente<br/>or Próximo paso line, 200 chars"]:::faro
    M --> O{"Lettered options at the end?<br/>A) · B. · - C: · Opción D, letters A to H"}
    O -->|"2+, from A, in a row, after a question or 'pick one'"| OP["Options, the recommended one marked;<br/>the question is the nearest line with ?"]:::faro
    O -->|no| Q{"Ends on a question?<br/>a last sentence with ?, or 'tell me', 'dime' on the Next line"}
    Q -->|yes| QQ["A question, no options"]:::faro
    O -->|no| UV{"Claims done, fixed, works, listo, hecho…<br/>and the task wasn't read-only?"}
    UV -->|"no evidence"| UN["Unverified"]:::push
    UV -->|"evidence: (measured), 42 passed, exit 0, PASS, 0 errors, ✓ check"| VV["Not flagged"]
```

### Quota limit

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    F["A turn fails"] --> D{"A quota limit?<br/>usage limit, rate limit, too many requests,<br/>or two of: 429, quota, resets in"}
    D -->|no| FL["Failure"]
    D -->|yes| EX["An OpenCode gateway (Go, Zen) is marked out until its reset,<br/>6 h when unknown: its paid lanes drop 12 points on every route"]:::faro
    EX --> G["Look up the reset time, your other accounts, the alternative:<br/>the same model's free twin when there is one, else another vendor's lane,<br/>and a Usage Auto Resume plugin"]:::faro
    G --> CARD["Limit card in the chat: your other account · Continue on model<br/>Resume now · Don't auto-resume · paid credits last, after This spends money"]:::you
    G --> OA{"Other accounts on their own, an account of this vendor<br/>has quota, and the thread may move?"}
    OA -->|yes| AC["Continue on that account, the same model<br/>paid credits only as a last resort, when Allowed"]:::agent
    OA -->|no| H{"Hand off on quota"}
    H -->|"subagents only (for a subagent), or every agent"| HO["Continue on another vendor now: the goal,<br/>latest request, last answer, uncommitted files"]:::agent
    H -->|"ask me (default)"| AR{"Resume after quota reset on,<br/>a known reset, no other resumer?"}
    AR -->|yes| TM["Timer: reset + 60 s, survives a daemon restart"]:::faro
    TM --> CONT["Sends: continue exactly where you left off"]:::agent
    HO --> LV["Notify when needed on? Then the limit's level<br/>in this project: your rule, else Levels, else active"]:::faro
    AC --> LV
    AR --> LV
    LV --> WP{"Who gets pinged says push?<br/>Quiet, Send to phone, a window that has you"}
    WP -->|"yes, moved on"| P1["Push: continued on X on its own"]:::push
    WP -->|"yes, otherwise"| P2["Push: X ran out of quota"]:::push
    WP -->|no| Q["No push: the card and Failures show it"]:::quiet
```

Council seats, chairs, judges and arena candidates are never handed off on their own: they stay pinned to their model. A hand-off onto a model that bills extra credits (Fable, Astra, a per-token lane) needs your tap on "This spends money" while **Paid credits** is Ask first, is refused whoever taps when it is Never, and happens on its own only when it is Allowed. The refusal is checked before anything is stopped, so a refused tap leaves the auto-resume armed. The limit push follows **Notify when needed**, then its level and [who gets pinged](#who-gets-pinged), like a failure. Night hours don't hold it.

### A vendor that is down

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    F["A turn fails with overloaded, not answering or the API down<br/>after the CLI's own retries"] --> M{"When a vendor is down"}
    M -->|"Off, the default"| C["A card: Retry now · Continue on another model<br/>the failure shows as any failure does"]:::quiet
    M -->|"Hand off"| H["Continue on another vendor at once, like a quota limit"]:::agent
    H -->|"no other vendor has quota"| C
    M -->|"Retry"| R["Wait 10, 20, 40, 80, 160, 320 s<br/>Anthropic overloaded · try 3 of 6 on the row, no ping"]:::faro
    R --> T["Send: continue"]:::agent
    T --> OK{"It answers?"}
    OK -->|yes| CL["Cleared"]:::quiet
    OK -->|"no, six times"| DW["Vendor down, in Needs you<br/>Retry now · Continue on another model"]:::push
    T -.->|"you wrote something, or it is working"| SD["The retry stands down"]:::quiet
```

Several agents on one vendor don't retry in the same second. A retry sends one "continue"; if the agent fails again, that is the next try. The new thread of a hand-off gets a line in its chat saying why it moved.

### Follow-up queue

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Queued: you add a follow-up, up to 3
    Queued --> Sending: a turn completes without a question
    Queued --> Sending: added or resumed while the agent is idle
    Sending --> Queued: more left, at least 8 s between sends
    Sending --> Empty: the last one went
    Queued --> Paused: the turn failed, was stopped, or asked you
    Paused --> Queued: Resume
```

---

## Turns and cost

Budgets, restore, hand-offs and time per turn.

### Mission budget

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["A turn ends, of the lead or of a thread it delegated"] --> A["Add its tokens or dollars to the lead's budget"]:::faro
    A --> B{"Share of the budget"}
    B -->|"under 80 %"| N["Nothing"]:::quiet
    B -->|"80 % or more, once"| W["A card in the lead's chat and a push, at a question's level"]:::push
    W --> Y{"You choose"}
    Y -->|"Keep going"| K["It carries on, and stops at 100 %"]:::quiet
    Y -->|"Add 50 %"| M["The budget grows by half, and asks again at its new 80 %"]:::faro
    Y -->|"Stop now"| X
    B -->|"100 % or more"| X["The mission reads stopped: threads mid-turn are told once to wrap up<br/>idle ones are left alone, the follow-up queue holds"]:::push
    X --> R["Add 50 % carries on from where it was"]:::you
```

Only a lead with a contract that sets a budget is ever stopped. Nothing reports spend while a turn runs, so a long turn can pass the line before Faro sees it. A budget in dollars on a model that reports no price can't be checked, and the card says so once.

### Restore and Branch

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    S["A top-level turn starts, Turn guard on:<br/>HEAD, branch and git stash create"]:::faro --> E["The turn ends: that checkpoint joins a ring of the last 10<br/>pinned under refs/faro/, with what you asked"]:::faro
    E --> R["Restore files, on a turn"]:::you
    R --> C{"Agent idle, the same branch, git still has it?"}
    C -->|no| X["Refused, says why"]:::quiet
    C -->|yes| K["Keep what is there as a stash"]:::faro
    K --> RS["reset --hard to that turn's HEAD, then apply its checkpoint<br/>a second tap first if it moves commits or another agent is in the folder"]:::faro
    RS --> D["Your prompt is back in the composer, a Restored line in the chat<br/>Undo for 7 s"]:::you
    E --> B["Branch from here"]:::you
    B --> W["A new worktree off the project, put back to that turn's tree"]:::faro
    W --> N["A new thread there, no turn started: it reads .faro/branch.md<br/>Branched from and Branched to lines in both chats"]:::agent
```

A checkpoint holds no untracked files, so a restore leaves the files a turn created where they are. Rewind turn in the Changes tab is Restore for the last turn. A worktree that can't be given the tree is archived again, so a retry doesn't pile them up.

### Handoff sheet

```mermaid
sequenceDiagram
    autonumber
    participant Y as You
    participant F as Faro
    participant O as Old thread
    participant N as New thread
    Y->>F: /handoff, or Hand off to a fresh thread in the Command Center
    F->>O: read, with no model: its first request, plan and recap, files changed
    F-->>Y: the sheet: goal, done so far, next, files to read first, models that could take it
    Y->>F: edit any line, pick the model, Hand off
    F->>N: a new thread whose first message is the note as you left it
    F-->>N: a card with the same note, and a line saying the model changed
    Note over O: stays as it was, for reference
```

The sheet refuses while the thread is working. Nothing runs before Hand off, and no helper starts.

### Time per turn

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["A turn completes"]:::agent --> S{"Profile on, and not a helper,<br/>a quick chat or a council seat?"}
    S -->|no| N["Nothing recorded"]:::quiet
    S -->|yes| R["Read the turn once, every update with its time,<br/>and the permission waits the hooks saw"]:::faro
    R --> L{"30 s to 6 h, and enough steps?"}
    L -->|no| C["No profile: the last one is cleared, so it isn't read as this turn's"]:::quiet
    L -->|yes| P["Split the wall time into 8 kinds, calls side by side once;<br/>up to 3 sinks, commands masked"]:::faro
    P --> M["On the agent: the Overview's Where the time went"]:::faro
    P --> A["The project's last 200 turns on the host"]:::faro
    A --> V["Settings: the shares, and one suggestion when it's clear"]:::faro
```

---

## Getting your attention

Levels, holds, pushes, the digest and the status button.

### What needs you

```mermaid
sequenceDiagram
    participant Ag as Agent
    participant P as Paseo
    participant F as Faro (daemon)
    participant App as App
    Ag->>P: permission, plan or question request
    P->>F: agent.permission.before
    F->>F: a mission limit crossed? Refuse it, with the reason
    F->>F: note the files it would create, remember the command
    alt the thread's own files, or an Always rule covers it
        F->>P: allow once, and say why on the agent
    else Approve for me settles it
        F->>P: allow once or deny, logged on the thread
    else it needs you
        F->>F: risk, What it runs, Always offers, level
        F->>P: faro.waiting on the agent
        F->>P: push at its level (Notify when needed)
        P-->>App: agent updated
        App->>App: a card in Approvals or Questions
    end
    Note over F,App: on every app load and every 10 min, Faro rebuilds the marks from Paseo's pending requests
```

```mermaid
flowchart LR
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    subgraph NEEDS["Needs you, in this order"]
        AP["Approvals<br/>permission · plan · destructive"]:::push
        QU["Questions<br/>a question tool, a turn that ended on one,<br/>or a mission that went off its plan"]:::push
        FA["Failures<br/>a failed turn · a quota limit · a vendor that stopped answering"]:::push
    end
    TR["To review<br/>unread finishes, newest first, 6 shown"]:::quiet
    CU["Coming up<br/>snoozed, by when they wake"]:::quiet
    AP --> QU --> FA --> TR --> CU
```

Inside a group, the loudest card comes first, then the one that has waited longest. **Settle** and **Ignore until it changes** take a card off the list until its thread asks again, fails or starts something new.

### How loud a notice is

```mermaid
flowchart TD
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    I["Permission, plan, question, failure, limit or finished"] --> D{"A shell command that deletes data?"}
    D -->|yes| CR["Critical: Deletes data that can't be undone<br/>nothing turns it down"]:::push
    D -->|no| R{"Your rule for this kind in this project?"}
    R -->|yes| RL["That level: Your rule for design-notes"]:::you
    R -->|no| S{"Set in Levels?"}
    S -->|yes| SL["That level: Your setting in Levels"]:::you
    S -->|no| B["The base: permission and failure urgent;<br/>plan, question, limit and finished active"]:::faro
```

### Who gets pinged

The same rule runs in the app (the notice at the top) and on the daemon (the push to your phone).

```mermaid
flowchart TD
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    L["Level"] --> P{"Passive?"}
    P -->|yes| IN["Inbox only"]:::quiet
    P -->|no| Q{"Quiet on, and active?"}
    Q -->|yes| IN
    Q -->|no| C{"Critical?"}
    C -->|yes| NOW["Notice now"]:::push
    C -->|no| B{"Busy at a window, Hold on?"}
    B -->|yes| HOLD["Held until your next pause, no push"]
    B -->|no| NOW
    NOW --> PH{"Send to phone"}
    PH -->|never| APP["In the app only"]:::quiet
    PH -->|always| PUSH["Push"]:::push
    PH -->|"when I'm away"| AW{"Away?"}
    AW -->|yes| PUSH
    AW -->|no| APP
```

| | In the app | On the daemon |
|---|---|---|
| **Away** | the window is hidden, unfocused or untouched for 2 minutes | no window reported focus in the last 90 s, or Pretend I'm away, or Calm pushes off |
| **Busy** | a key in a text field in the last 2.6 s, or Process mode open | a focused window said it was busy in the last 45 s |
| **Held** | shown together at your next pause: "While you were busy: 2 need you" | not pushed: you're at a window, which shows it |
| **Missed while unfocused** | "While you were away: 3 need you" when you come back | pushed, if Send to phone allows |

Windows report focus when it changes and every 30 s while focused. Phones don't report, so a host with only a phone open counts as away.

### Hold while busy

```mermaid
sequenceDiagram
    participant Y as You
    participant W as Faro window
    participant D as Daemon
    Y->>W: typing in a composer
    W->>D: presence: focused, busy
    D->>D: an urgent permission, you're busy at a window: no push
    W->>W: notice held
    Y->>W: stops typing
    Note over W: 2.7 s after the last key
    W-->>Y: While you were busy: 1 needs you
```

### Where a push goes

Faro hands the push to Paseo. Paseo decides per device.

```mermaid
sequenceDiagram
    participant F as Faro (daemon)
    participant P as Paseo daemon
    participant D as Desktop app
    participant M as Phone
    F->>P: notify(title, body, open target)
    P->>P: plan per device
    alt a client was active in the last 3 minutes
        P->>D: OS notification
    else nobody active
        P->>M: mobile push
    end
    Note over P,D: Nothing is shown if that agent is open and focused
    D-->>F: tap opens the agent, workspace or Mission Control
```

Limits Paseo enforces: one push per key per minute, bursts of 10 then one every 6 seconds, title 160 characters, body 500. Faro keeps bodies near 220. With Language set to Spanish, pushes are translated before they leave.

### The digest

```mermaid
flowchart LR
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Every 10 minutes"] --> A{"Digest on, and N hours<br/>since the last one? (3)"}
    A -->|no| X["Skip"]:::quiet
    A -->|yes| N{"Night, 22:00-08:00,<br/>Quiet at night on?"}
    N -->|yes| X
    N -->|no| L["Top-level agents: need you, failed,<br/>unread finishes from the last 24 h, scheduled results"]
    L --> E{"Anything, and different<br/>from the last digest?"}
    E -->|no| X
    E -->|yes| P["Push: 1 need you · 1 failed · 2 finished · 3 working<br/>up to 6 lines, opens Mission Control"]:::push
    S["/digest"]:::you --> P2["Sends now, even All clear"]:::push
```

The last send survives a daemon restart (`~/.paseo/faro-state.json`).

### Peek

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    R["The pointer rests 0.4 s on a sidebar row, or the eye button on touch"] --> K{"The row's state"}
    K -->|"needs you, or failed"| A["The ask, with the inbox's answer card and a reply box"]:::you
    K -->|working| W["The now line, the last 3 steps and a box to steer it<br/>fed live by faro.peek"]:::agent
    K -->|"finished, unread"| D["What it said"]:::quiet
    K -->|"snoozed, or read"| N["No peek"]:::quiet
    A & W & D --> H["It floats beside the list, and nothing in the list moves<br/>it hides 0.24 s after the pointer leaves, unless you are using it"]:::faro
```

The peek's feed, `faro.peek`, sends one state when the card opens and another each time the thread moves (at most twice a second), read from a small slice of its timeline. A second feed, `faro.pulse`, tells every row what its thread is doing, for the glyphs and the stall line, and is sent whole when anything changes. Both only read, and secrets in a command or a path are masked before anything leaves the daemon. Mission's cards have the same look: rest on one, or press Space on the one the keyboard is on; the daemon reads it once every two seconds while it is open.

### The status button

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    M{"Off, or a Faro screen with no workspace header?"} -->|yes| T["Notices are toasts, as before"]:::quiet
    M -->|no| V{"Always, or something needs you, or an event is on?"}
    V -->|no| HD["The button is hidden"]:::quiet
    V -->|yes| B["The button: 2 need you · 1 working, or All quiet<br/>then the lines to review"]:::faro
    E["A finish or a question arrives"] --> Q["It queues: one shows in the label for about 5 s<br/>+N waits behind it, three finishes merge into one line"]:::faro
    Q --> B
    B --> P["Its panel: answer cards, what is working, what waits for review<br/>and, at a thread you come back to, Since you looked"]:::you
```

The button's icon is the glyph of what leads: a question, a failure, work, or a quiet dot. Hovering or focusing it holds the event on show. When the button can't take an event (it is off, or no header is on screen) the toast speaks, so a notice is never lost.

### Review load

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["Each workspace's latest lead thread that isn't working"] --> L["Lines owed: its changed lines, added and removed<br/>none if you marked it reviewed at this size"]:::faro
    DR["Done reviewing"]:::you --> L
    CHG["The thread changes again"] --> L
    L --> T["The total, at about 400 lines an hour: 1,240 lines · ~3 h"]:::faro
    T --> SH["The status button, Mission's Your queue"]:::quiet
    T --> BR{"A task typed on Home, not a new project,<br/>and the total at or over the limit (600)?"}
    BR -->|no| GO["It starts as it always did"]:::quiet
    BR -->|yes| AK["Start now, or Queue this one"]:::you
    AK -->|Queue| QU["It waits on Home with Start now and Drop"]:::faro
    QU --> LW{"The total drops under the limit?"}
    LW -->|yes| TS["One toast: You're caught up, 2 queued tasks wait in Home<br/>nothing starts by itself"]:::quiet
```

Lines come from each workspace's own diff stat, so nothing here runs git. **Since you looked** works the same way: Faro keeps, per device, when you last had a thread open and its changed lines then. Coming back after 5 minutes or more, if the thread moved, three lines say how many lines changed, what waits on you and what comes next; nothing is shown when you weren't away long, hadn't looked at it before, or nothing moved.

---

## Answering

Permissions, rules and snoozes.

### Answering a permission

```mermaid
sequenceDiagram
    autonumber
    participant Y as You
    participant C as Answer card
    participant F as Faro (daemon)
    participant P as Paseo
    C->>Y: What it runs, judged by its worst part
    alt it can't be undone
        Y->>C: press and hold for 1.1 s, or Archive instead, or Deny
    else any other command
        Y->>C: Allow once, Always… or Deny
    end
    C->>Y: toast "Undo allow", 5 s, paused while hovered or focused
    opt Undo, or ⌘Z / Ctrl+Z
        Y->>C: cancelled, nothing was sent
    end
    C->>F: answer(request, action, held, rule)
    F->>P: refresh the pending request
    F->>F: judge the live command again
    alt destructive and not held
        F-->>C: refused: press and hold
    else a rule Faro didn't offer
        F-->>C: refused: look at it again
    else otherwise
        F->>P: allow once, never the provider's own "always"
        F-->>C: the rule to save in Settings, for Always
    end
```

A new answer sends the previous one at once, and leaving the screen sends it too. Lettered options answer at once, with no undo window.

### The third leg

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    R["A permission request arrives"]:::agent --> L{"Could it add a leg?<br/>a stranger's words, a secret, sending out"}
    L -->|no| N["As before: Always rules, own files,<br/>Approve for me, then you"]:::quiet
    L -->|yes| S["The agent's legs, plus one read<br/>of the turn so far"]:::faro
    S --> T{"With this request, all three?"}
    T -->|no| N
    T -->|yes| G["Answered for nobody: no rule, no own-files allow,<br/>no Approve for me"]:::faro
    G --> P["Critical: could leak data"]:::push
    P --> H["The card: the two legs and why,<br/>Hold to allow, or Deny. Never an Always rule"]:::you
    TE["A turn ends"]:::agent --> A["Add the legs its finished calls made"]:::faro
    A --> F{"All three, and nothing<br/>was put to you? (full access)"}
    F -->|yes| C["Once per completion: may have leaked data,<br/>and a card with Review the turn and Reset tracking"]:::push
    F -->|no| Q["Nothing to say"]:::quiet
```

What counts, read from the commands themselves (chains, pipes, `bash -c`, `cmd /c`, PowerShell and `wsl` included):

| Leg | Examples |
|---|---|
| A stranger's words | WebFetch and WebSearch, browser tools, third-party MCP tools, `gh issue` and `gh pr` view, list and diff, `gh api` reads, `curl` or `wget` of a page |
| A secret | reading a file Faro treats as secret (`.env`, keys, credentials), `env` and `printenv` with no name, `~/.aws/credentials`, `~/.ssh/`, `~/.netrc`, `gh auth token`, the keychain, a password manager's CLI (1Password, Bitwarden, LastPass) |
| Sending out | `curl` or `wget` with data, a form, an upload or POST; `nc`, `scp`, `rsync` or `ssh` to a host; `git push`; `npm`, `cargo`, `twine` or `docker` publishing; `gh gist create`, `gh issue` or `pr create` and `comment`, `gh api` writes; a fetch with a long query string |

Not counted: a loopback host, `--dry-run`, `curl -I`, `.env.example`, `printenv PATH`, and calls that failed or were cancelled.

### What it runs

```mermaid
flowchart TD
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    C["The command"] --> S["Split into commands at and-and, or-or, semicolon,<br/>pipe, a lone ampersand and new lines;<br/>drop VAR=x, sudo, env, nohup, time"]:::faro
    S --> D{"Any part destructive?<br/>rm -r, git reset --hard, clean -f, force push,<br/>branch -D, DROP TABLE, terraform destroy…"}
    D -->|yes| DS["Destructive: critical, Hold to run, never a rule"]:::push
    D -->|no| R{"Every part only reads?<br/>ls, cat, grep, git status, git diff…<br/>with no -delete, -exec or redirect"}
    R -->|yes| RD["Only reads. Changes nothing"]
    R -->|no| W["Writes"]
    DS & RD & W --> N["Notes: the whole folder, outside the project,<br/>downloads a script and runs it, installs packages,<br/>pushes to the remote, carries a secret"]:::faro
```

### Always rules

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["A shell command: not destructive, one line,<br/>the rule under 400 characters"] --> E["Exact rule: spaces collapsed, secrets masked"]:::faro
    A --> B{"One command, 3+ words, the second not a flag,<br/>no dollar, backtick or parenthesis,<br/>not git, ssh, curl, docker, node, python, a shell…?"}
    B -->|yes| BR["Broad rule: the first two words and a star,<br/>npm install *"]:::faro
    E & BR --> CNT["How many of this project's commands<br/>from the last 7 days it covers"]
    CNT --> Y["Always…: you pick one"]:::you
    Y --> SV["Saved in Settings, up to 100 rules"]:::faro
    SV --> M["A later request in this project"]
    M --> MC{"Destructive, or on several lines?"}
    MC -->|yes| ASK["Asks you"]:::quiet
    MC -->|no| MX{"Exact: the same command.<br/>Broad: one command, no redirect<br/>or substitution, same start"}
    MX -->|yes| OK["Allowed once for you, the card says which rule"]:::faro
    MX -->|no| ASK
```

### Files a thread made

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    R["A request opens"] --> N["Note what it would create:<br/>a new file, mkdir or touch"]:::faro
    N --> A{"Allowed, by you or by Faro?"}
    A -->|yes| OWN["Those paths are the thread's own,<br/>in memory until the daemon restarts or it's archived"]:::faro
    R2["A later request from that thread"] --> C{"Don't ask about files a thread created: on?"}
    C -->|yes| K{"An edit of its own file, or only rm, mv, cp,<br/>touch, truncate on its own plain paths?"}
    K -->|yes| OK["Allowed once for you, the card says so"]:::faro
    K -->|"recursive rm, rmdir, unlink, globs,<br/>variables, quotes, .., other paths"| ASK["Asks you"]:::quiet
    C -->|no| ASK
```

### Snooze and wake

```mermaid
stateDiagram-v2
    [*] --> Waiting
    Waiting --> Snoozed: Snooze, or When… in plain words
    Snoozed --> Back: its wake condition
    Snoozed --> Waiting: it asks again, fails or starts a turn (quietly)
    Snoozed --> Waiting: Now, in Coming up
    Back --> Waiting: pushed at its level, except When I'm back
```

| Pick | When… understands | Wakes when |
|---|---|---|
| 30 min · 1 h · 3 h | "in 45 min", "en 2 horas" | that time comes |
| Tomorrow 9:00 | "tomorrow 9:00", "mañana a las 10", "18:30" | that time comes |
| When its next turn ends | "after its turn", "cuando acabe el turno" | its next turn completes (its finish push is skipped) |
| When I'm back | "when I'm back", "cuando vuelva" | a desktop or web window gets focus after none had it |
| After the checks on the PR | "after CI", "cuando pasen los tests" | no check is pending, whatever the result (looked at every ~2 min) |
| When the PR merges | "when #212 merges", "cuando se fusione #212" | the PR is no longer open |

Snoozes live on the agent and come back after a daemon restart.

---

## Trust and the project check

What Faro may run in a repo, and the one command that says done.

### Repo trust

```mermaid
stateDiagram-v2
    state "No .faro files" as None
    state "Untrusted: ignored" as Untrusted
    state "Trusted" as Trusted
    state "Detected check allowed" as Allowed
    [*] --> None
    [*] --> Untrusted: .faro/check or .faro/config.json present
    None --> Allowed: Allow the check Faro found
    None --> Trusted: Configure repo writes and trusts a config
    Untrusted --> Trusted: Trust, on the exact bytes you were shown
    Trusted --> Untrusted: any edit changes the hash
```

- **Untrusted** means no check at all and no config: no rules, route, snippets, hooks, worktree setup or preview. A file over 64 KB is never trusted.
- **Trusted** is a SHA-256 of both files, read once and parsed from the same bytes. It lives in `~/.paseo/faro-trust.json`, keyed by the folder's real path.
- **Worktrees** share their repo's trust while their `.faro` files match the main checkout's, or they have none. A worktree with none shows the main checkout's files on its card, and Inspect files and Trust work on those.

Who may run a check:

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    W{"Who asks?"} -->|"You: Run check, Verify, Check only"| RUN["Runs, with the command in view"]:::you
    W -->|"Unattended: subagent results, Auto-Run,<br/>Arena, Schedules"| T{"The repo's .faro files trusted?"}
    T -->|yes| RUN2["Runs"]:::faro
    T -->|no| AL{"You allowed this exact detected command?"}
    AL -->|yes| RUN2
    AL -->|no| NO["No check, and the result says so"]:::quiet
```

### The project check

First found wins.

```mermaid
flowchart LR
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    U{".faro files present<br/>but untrusted?"} -->|yes| NONE["No check"]:::quiet
    U -->|no| A["1 · check in<br/>.faro/config.json"]:::faro
    A --> B["2 · .faro/check<br/>first non-comment line"]:::faro
    B --> C["3 · package.json: verify, check,<br/>validate, ci, test, typecheck"]:::faro
    C --> D["4 · Makefile, justfile:<br/>verify, check, test"]:::faro
    D --> E["5 · Cargo, go, Flutter, Dart, Gradle,<br/>Maven, Composer, .NET, pytest"]:::faro
```

Placeholder and watch scripts are skipped, a bare `vitest` gets `--run`, and the package manager comes from `packageManager` or the lockfile. A run gets 5 minutes, `CI=1`, one at a time per folder, and keeps the last 6000 characters. The command must be one line under 400 characters, without backticks.

### Worktree setup

```mermaid
sequenceDiagram
    participant P as Paseo
    participant F as Faro
    participant W as New worktree
    P->>F: worktree.create.after
    F->>F: read the source checkout's trusted .faro/config.json
    opt worktree.copyFiles
        F->>W: copy up to 30 files from the repo, 5 MB each, never over one that exists
    end
    opt worktree.ports is true
        F->>F: reserve a block of 10 free ports from 4100
        Note over W: FARO_PORT, PORT, FARO_PORT_END, FARO_WORKTREE for every agent and terminal
    end
    opt worktree.setup
        F->>W: run setup in the background, 15 min, push if it fails
    end
    P->>F: workspace archived
    F->>W: teardown, 5 min
```

Worktree cleanup in Faro's settings calls a worktree safe only with no changes, no commits ahead of the default branch, and no agent running or waiting; "can't tell" counts as not safe.

### Verify and Commit

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    V["Verify"]:::you --> H{"A check?"}
    H -->|no| ASK["Asks the agent to run tests, typecheck and lint"]:::agent
    H -->|yes| RUN["Faro runs it on the host"]:::faro
    RUN --> OK{"Passes?"}
    OK -->|yes| T["A toast. No model turn, no tokens"]:::quiet
    OK -->|no| S["The failure, 2500 chars, to the agent;<br/>onVerifyFail hook"]:::agent
    C["Commit"]:::you --> W{"Commit with"}
    W -->|"the main agent"| L["Asks the main agent to commit"]:::agent
    W -->|"fast model (default)"| F{"A fast model with quota?"}
    F -->|no| L
    F -->|yes| Q["A quick agent gets the diff stat, the diff (12k chars),<br/>the last 5 subjects and the untracked files"]:::agent
    Q --> G["Stages if nothing is, leaves out what doesn't belong,<br/>commits, never pushes"]
```

**Critic** routes one reviewer as review work away from the lead's vendor and starts it as the lead's child with the branch, up to 40 files and the check; **Cross-examine** starts two, from different vendors when there are two. **Open PR** asks the lead to run the full check (when set), push and open the PR.

### Evidence under an answer

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["A turn that changed files ends"] --> R["Read the turn's own commands and exit codes<br/>never what the answer says"]:::faro
    R --> V{"The checks among them"}
    V -->|"one failed"| F["A check failed"]:::push
    V -->|"every check passed after the last edit,<br/>or screenshots, or a checked helper result"| OK["Verified"]:::quiet
    V -->|"a check passed, then files changed"| ST["Changed after the check"]:::push
    V -->|"commands ran, none was a check"| CM["N commands ran, none was a check"]:::push
    V -->|"nothing ran"| NO["No checks ran"]:::push
    F & ST & CM & NO --> VN["Verify now: the project check, on the host<br/>a pass costs no tokens, a failure goes to the agent"]:::you
    R --> CL["Under it: how sure in words, counted claims set against the diff,<br/>how many plan steps it followed, what it did not cover"]:::faro
```

The card is written after the answer and kept on the agent, so Mission, the inbox and a push can say "Verified" or "No checks ran" without reading the chat again. A check that ran several times counts once, in the state it ended in. No model is called.

---

## Proving a change

Throwaway copies that test the tests, the coverage, the build and the speed.

### Tests for this change

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["An agent changes code"]:::agent --> C["The repo's files from git, their imports read<br/>cached per commit, no model"]:::faro
    C --> D{"A config, lockfile or shared test helper changed?"}
    D -->|yes| E["Run everything, with the reason"]:::faro
    D -->|no| F["Back from the changed files, up to 12 imports,<br/>to the test files that reach them"]:::faro
    F --> G["The test files, a chain each,<br/>and the command for the runner found"]:::faro
    G --> H["faro_affected: the agent runs those while it works,<br/>the project check once before it finishes"]:::agent
    G --> R{"Run these: your tap"}:::you
    R --> K["One run in a throwaway copy, with Stop:<br/>passed or failed, the last lines"]:::faro
    G --> T{"Tell the agent: your tap"}:::you
    T --> M["The list and the command, behind its turn"]:::agent
```

A path built while a test runs, or code reached through another program, isn't seen; a repo with no runner Faro knows gets the list without a command. Over 20,000 files it says "Too big to map".

### Proof lab

A test the agent wrote only proves something if it fails without the change. The lab runs the check where nothing of yours can be touched.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["Prove the tests: Last turn or Branch"]:::you --> B["Changed files since the turn's checkpoint<br/>or the branch's base"]:::faro
    AU["A turn that changed tests and code<br/>(Prove the tests after a turn: off by default)"]:::agent --> B
    B --> C{"Tests and code both changed,<br/>and a check to run?"}
    C -->|no| N["No tests changed · Only tests changed · No check"]:::quiet
    C -->|yes| CP["Throwaway copy: a detached worktree in the temp folder<br/>git hooks off, ignored dependency folders linked in"]:::faro
    CP --> R["Red: the old code + only the new tests<br/>run the check"]:::faro
    R --> G["Green: the old code + the whole change<br/>run the check"]:::faro
    G --> FG["An answer that looks wrong is run once more:<br/>two different answers on the same files read Flaky"]:::faro
    FG --> V{"Verdict"}
    V -->|"red fails, green passes"| P["Proven"]:::faro
    V -->|"red passes"| NP["Not proven, with Tell the agent"]:::you
    V -->|"green fails"| BR["Broken, with Tell the agent"]:::you
    V -->|"timed out, or the check can't start in the copy"| IN["Inconclusive"]:::quiet
    P --> K["A card in the agent's chat; the copy is removed"]:::quiet
    NP --> K
    BR --> K
```

**Which turn broke it** has the same shape over time: it runs the check on the state now (it must fail) and on the oldest state Faro kept (it must pass), then halves the range between them, running each state in a copy, and runs the two states that bound the answer once more. The card names the turn, with **Restore before turn N** (the same Restore as Last turns, with its Undo) and **Tell the agent**. Every check run, yours and the lab's, is logged per folder, so **Flaky here** can name files whose check passed and failed with nothing changed.

The lab runs the check you see in the Checks tab when you tap; on its own (Prove the tests after a turn) only a check Faro may run by itself, from files you trusted. A newer turn drops an automatic proof. Your index, stash, branches and files stay as they were, and no copy is left behind.

### Do the tests bite?

Passing tests prove little if they'd pass with the code broken too. On your tap, the lab breaks the change on purpose.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Do the tests bite? Last turn or Branch"]:::you --> P["The lines the change added in source files:<br/>not tests, docs, configs, comments, imports or strings"]:::faro
    P --> M["Up to 6 small faults, one per line, spread over the files:<br/>a comparison, and/or, true/false, + and -, a condition turned, a number"]:::faro
    M --> CP["One throwaway copy of your files now"]:::faro
    CP --> B{"The check, unchanged"}
    B -->|fails| NP["Nothing to probe: the check fails before any change"]:::quiet
    B -->|passes| L["Each fault: write it, run the check, put the file back<br/>3x the clean run's time at most, about 15 min in all"]:::faro
    L -->|"fails or hangs"| C["Caught"]:::faro
    L -->|passes| S["Slipped through"]:::faro
    L -->|"no longer compiles"| X["Not counted"]:::quiet
    C --> V["Caught n of m, and the unchanged check once more:<br/>if it flips, Flaky"]:::faro
    S --> V
    V --> K["A card in the agent's chat; the copy is removed"]:::quiet
    V --> TA{"Tell the agent: your tap"}:::you
    TA --> AG["Add tests that fail on these changes,<br/>without changing the code they test"]:::agent
```

"The tests bite" when every fault was caught, "Some slipped through" or "The tests don't bite" otherwise. Faults left when the time runs out are "Not tried". A fault that changes nothing a test could see (an equivalent change) also slips through; Tell the agent asks it to say so instead of writing a test for it. Settings → Agents & Alerts → Proof lab → **Changes to try when probing the tests** (3 to 12, 6 by default). It runs only on your tap: the whole check runs for each fault, so it costs about eight times the check.

### Lines no test ran

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    M["Measure: Last turn or Branch"]:::you --> C{"A coverage command?<br/>coverage in the trusted .faro/config.json,<br/>else one found in the repo's files"}
    C -->|"no, or .faro not trusted"| N["Says how to add one"]:::quiet
    C -->|yes| P["One throwaway copy of your files now,<br/>its turn at the lab's gate"]:::faro
    P --> R["Run the command, never installing anything;<br/>read the LCOV or Go profile it wrote"]:::faro
    R --> I["Keep the lines the change added in source files:<br/>not tests, docs, configs, generated files, comments"]:::faro
    I --> V["Ran, never ran, not measured; per file the ranges that never ran"]:::faro
    V --> Q["The copy is removed"]:::quiet
    V --> S["Checked by Faro says it, while the files are the same"]:::faro
    V --> T{"Tell the agent: your tap"}:::you
    T --> A["Add tests that run these lines,<br/>without changing the code under test"]:::agent
```

A line the report doesn't list is "not measured", which says nothing about the tests: most tools leave out files no test loads. A stale report already in the folder is never read, a report path that leaves the folder is refused, and **Stop** ends the run at once. It runs only on your tap and costs one run of the coverage command.

### New problems

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Compare: Last turn or Branch"]:::you --> W{"Tools?<br/>problems in the trusted .faro/config.json,<br/>else tsc, ESLint, ruff, mypy, pyright, go vet, cargo check<br/>found in the repo and installed"}
    W -->|none| N["Says what it looked for"]:::quiet
    W -->|yes| O["A copy of the old code: each tool, its turn at the lab's gate"]:::faro
    O --> Y["A copy of your files now: the same tools"]:::faro
    Y --> M["Old line numbers carried through the diff;<br/>same tool, file, code and message"]:::faro
    M --> V["New · fixed · already there"]:::faro
    V --> S["Checked by Faro says it, while the files are the same"]:::faro
    V --> TA{"Tell the agent: your tap"}:::you
    TA --> A["Fix the new ones; the rest were there before"]:::agent
    M -.->|"a tool failed on one side"| U["Couldn't compare: that tool claims nothing"]:::quiet
```

Both copies use your current dependency folders, so a dependency the branch upgraded can show up as new or fixed. ESLint reads only the changed files; `cargo check` builds from scratch in each copy.

### Does it start?

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Start it"]:::you --> C{"A start command?<br/>boot in the trusted .faro/config.json,<br/>else the dev or start script, or Django's runserver"}
    C -->|no| N["Says how to add one"]:::quiet
    C -->|yes| P["A copy of your files, the files worktree.copyFiles lists,<br/>a free port as PORT, HOST 127.0.0.1"]:::faro
    P --> R{"Its address, the ready pattern<br/>or the port, in time?"}
    R -->|yes| G["Up to 3 pages, asked on this computer only"]:::faro
    G --> OK{"Below 500?"}
    OK -->|yes| S["Starts"]:::faro
    OK -->|no| PF["Starts, but the page fails"]:::faro
    R -->|no| D["Doesn't start, with the lines that look like errors"]:::faro
    D --> B["The same at the branch's base, in its own copy"]:::faro
    B --> BV["It started before this change, or it didn't either"]:::faro
    S --> K["Stopped with everything it started; the copy is removed"]:::quiet
    PF --> TA{"Tell the agent: your tap"}:::you
    BV --> TA
    TA --> A["The error lines, and whether the change broke it"]:::agent
```

The app runs as it does when you start it, so it may reach its database or the network; Faro itself sends nothing. A command that ignores `PORT` and prints no address needs `url` and `ready` in the config.

### Build size

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Compare builds"]:::you --> C{"A build?<br/>size in the trusted .faro/config.json,<br/>else the build script and its framework's folders"}
    C -->|no| N["Says how to set one"]:::quiet
    C -->|yes| O["A copy of the old code: build, then every file it wrote, gzipped"]:::faro
    O -->|"the old build fails"| U["Couldn't compare; yours isn't built"]:::quiet
    O --> Y["A copy of your files: the same"]:::faro
    Y --> P["Files paired across hashed names; maps and server output left out"]:::faro
    P --> V["About the same, bigger or smaller: the top files, a bar per kind, the build times"]:::faro
    V --> S["Checked by Faro says it, while the files are the same"]:::faro
    V --> TA{"Tell the agent: your tap"}:::you
    TA --> A["Is the growth needed? A whole library for one function,<br/>a missing dynamic import, an inlined asset"]:::agent
```

Both builds share your dependency folders, so build times are rough. A monorepo whose build writes elsewhere needs `size.dirs`.

### Faster or slower

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Compare: Last turn or Branch"]:::you --> C{"Benchmarks?<br/>bench in the trusted .faro/config.json,<br/>else Go, criterion, pytest-benchmark, vitest bench or a bench script"}
    C -->|no| N["Says how to set one"]:::quiet
    C -->|yes| O["Two throwaway copies, behind the lab's gate:<br/>the old code and your files"]:::faro
    O --> W["One untimed run each: warms caches, shows the command works"]:::faro
    W -->|"a side fails"| U["Couldn't compare: says which side, claims nothing"]:::quiet
    W --> RO["Rounds of old, new, new, old: 5 (bench.rounds, 3 to 15), 15 minutes at most"]:::faro
    RO --> S["Per benchmark: the medians, a 95 % interval of the change, the spread"]:::faro
    S --> V{"The whole interval past 5 %?<br/>bench.minChange"}
    V -->|past| SL["Slower or faster"]:::faro
    V -->|inside| SA["The same"]:::faro
    V -->|"across it, or runs too spread out"| NO["Too noisy to say"]:::quiet
    SL --> CF["Checked by Faro says it, while the files are the same"]:::faro
    SA --> CF
    SL --> TA{"Tell the agent: your tap"}:::you
    TA --> A["Is the slowdown expected? Find what made it slower"]:::agent
```

The timings come from your computer while other things run, so a busy machine says "Too noisy to say" more often than a quiet one. Stop ends the run and keeps the last result.

---

## Safety before merge

Reads of the diff, with no model, before anything merges.

### Safety checks

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    D["The branch's diff against its base"]:::faro --> S["Added lines: secrets, hidden characters"]:::faro
    D --> M["Manifests, base against now, and the lockfile:<br/>new dependencies"]:::faro
    M --> L["Looks like a popular package · not in the lockfile<br/>install script · git, tarball or local source"]:::faro
    D --> A["Agent instruction files: what was added"]:::faro
    GL["git log, up to 500 commits"]:::faro --> CO["Usually changes with: files missing from this diff"]:::quiet
    L --> REG["Check the registry: npm, on your tap"]:::you
    S --> H{"Kept with a reason?"}
    L --> H
    H -->|no, and holds on| HOLD["Held: Merge and Merge when ready refuse<br/>Remove it, or Keep it… with a reason"]:::you
    H -->|yes| PR["The reason goes to the PR"]:::quiet
```

Only a secret, hidden characters and a lookalike package hold; a dependency that is merely odd (not in the lockfile, an install script, a git source) is listed and never holds. The popular-package lists ship with Faro (npm, PyPI, crates), so the lookalike check needs no network.

### Data at risk

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["An agent writes a migration, a schema change or a reset in a script"]:::agent --> D["The lines the branch adds, in migration, schema, script and CI files"]:::faro
    D --> K{"What it does to data"}
    K -->|"drops, truncates, deletes everything,<br/>retypes, renames, resets"| H{"Kept with a reason, or the hold off?"}
    K -->|"a down migration, a seed or fixture,<br/>a table made in this branch, an index"| W["Listed to look at; never holds"]:::quiet
    H -->|no| HOLD["Held: 1 data risk<br/>Merge and Merge when ready refuse"]:::you
    HOLD --> RM["Remove it: the agent is asked to"]:::agent
    HOLD --> KP["Keep it… with a reason"]:::you
    KP --> PR["The reason goes to the PR, and Checked by Faro says it"]:::quiet
    H -->|yes| PR
```

It reads what the branch writes; running a destructive command is [What it runs](#what-it-runs)'s job. `EXECUTE` strings inside database functions aren't read.

### Breaking for clients

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["An agent edits openapi.yaml, schema.graphql or a .proto"]:::agent --> B["The contract files the branch changed, read at the base and now"]:::faro
    B --> R{"Readable?"}
    R -->|"no: YAML anchors, too big, too slow"| N["Named as not compared"]:::quiet
    R -->|yes| C["Operations, fields, types, enums, rpcs compared;<br/>local $refs followed"]:::faro
    C --> V["Breaking first, safe additions folded"]:::faro
    V --> TA{"Tell the agent: your tap"}:::you
    TA --> AG["Keep the old shape working, deprecate first,<br/>or say who must update"]:::agent
    C --> T["faro_contract_changes answers the agent the same"]:::agent
    V --> PR["Checked by Faro: the contract line"]:::faro
```

A client breaks when a request value it sends is removed or a response value it must handle is added, so those two enum changes count, not the other way round. GraphQL and protobuf files are read together, so a type moved between files isn't reported removed. External `$ref`s are counted, not followed.

### Callers not updated

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["An agent renames a public function or changes its parameters"]:::agent --> B["The branch's diff, each changed file read whole, before and after"]:::faro
    B --> C{"A public function removed, renamed,<br/>or with a required parameter more or fewer?"}
    C -->|no| Q["Nothing shows"]:::quiet
    C -->|yes| D["git grep for its name in tracked files of that language:<br/>12 functions at most, 20 uses each, 30 s in all"]:::faro
    D --> E{"Uses still in the old shape?<br/>not the definition, a comment or a string;<br/>a call already passing the new count is fine"}
    E -->|no| Q
    E -->|yes| F["Changes tab: Callers not updated"]:::faro
    D --> T["faro_ripple answers the agent the same"]:::agent
    F --> G{"Tell the agent: your tap"}:::you
    G --> H["The list, queued behind its turn:<br/>update them or say why they're fine"]:::agent
```

The search is by name, so a method of the same name elsewhere can show up; a compat alias (`export const old = renamed`) or a re-export keeps the old name off the list. Only top-level definitions are read, and a changed parameter type or order isn't seen.

### Handle with care

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    L["git log of the last year, once per commit:<br/>no merges, no commits over 50 files, no lockfiles"]:::faro --> F["Per file: fixes, reverts,<br/>fixes within a week of a change"]:::faro
    F --> V{"Fragile or watch?"}
    V -->|calm| Q["Nothing shown"]:::quiet
    V -->|yes| C["Changes tab: Handle with care, when the change touches it"]:::faro
    C --> TA{"Tell the agent: your tap"}:::you
    TA --> AG["Add or run a test that covers it;<br/>read the last fixes first"]:::agent
    F --> O{"An agent opens in the repo,<br/>with the note on?"}
    O -->|"kept for this commit"| NOTE["One line: the files that broke often here"]:::agent
    O -->|"not read yet"| BG["Nothing this time; read in the background"]:::quiet
    F --> PR["Checked by Faro: the fragile files the PR touches"]:::faro
```

A fix is a commit whose subject says so (fix, bug, hotfix, regression, revert, crash, in English or Spanish; not `feat`, `docs`, `chore`, `refactor` or `test`). A file is fragile with at least four fixes making 30 % of its commits, or two fixes within a week of a change; it's one to watch with two fixes and a sign more. Authors are counted, never stored or shown.

### House checks

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    N["You send review notes"]:::you --> K["Kept on this computer, per repo"]:::faro
    K --> S{"The same note 3 times,<br/>on 2 days or to 2 threads?"}
    S -->|no| Q["Nothing shown"]:::quiet
    S -->|yes| SG["Make it a rule for agents here?<br/>with a check when the notes quote the code to avoid"]:::faro
    SG --> T{"Add as a rule, Add rule and check, or Not now"}:::you
    T -->|add| W["Writes .faro/config.json and trusts it in the same tap"]:::faro
    W --> C["checks: a name, a pattern, paths, a message"]:::faro
    C --> D["Run on the lines the branch adds;<br/>faro-allow on a line opts it out"]:::faro
    D --> F["Changes tab: House checks"]:::faro
    F --> TA{"Tell the agent: your tap"}:::you
    TA --> AG["Fix them, or say why with faro-allow"]:::agent
    C --> I["Agents get one line naming the checks"]:::agent
```

A pattern that could backtrack for ever is refused, lines are cut at 2,000 characters, and matching is per line. An untrusted or invalid config is never written.

### Written twice

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    B["The branch adds 6 or more meaningful lines in a row"]:::agent --> I["An index of the code at the fork commit:<br/>tokens with names and values set aside, fingerprints, once per commit"]:::faro
    I --> M{"The same steps as code already here,<br/>or as other new code? 50 tokens, 70 % alike"}
    M -->|no| Q["Nothing shown"]:::quiet
    M -->|"the old place was deleted: a move"| Q
    M -->|yes| C["Changes tab: new place → old place,<br/>same code or same shape"]:::faro
    C --> CF["Checked by Faro names them"]:::faro
    C --> TA{"Tell the agent: your tap"}:::you
    TA --> A["Reuse the old code, or say why both are needed"]:::agent
    H["An agent about to write a helper"]:::agent --> S["faro_similar_code: up to 5 places"]:::faro
```

The index is built in small steps that give the daemon back, and kept in memory for the commit. A repo over 15,000 files or 25 MB is read in part, and the card says so.

### Settings the change needs

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["The branch reads process.env.STRIPE_KEY"]:::agent --> G["git grep at the fork and now, one fixed pattern"]:::faro
    G --> N{"A name read now and not at the fork,<br/>or no longer read but still declared?"}
    N -->|no| Q["Nothing shown"]:::quiet
    N -->|yes| D["Where this repo declares settings:<br/>.env.example, compose, Dockerfile, CI, deploy files, the docs"]:::faro
    D --> L{"Look in your local .env for the names (on)"}
    L -->|on| LN["Names only, values dropped: set here, or not"]:::faro
    D --> C["Changes tab: each name, its default, where it is missing"]:::faro
    LN --> C
    C --> CF["Checked by Faro: names only, nothing about your .env"]:::faro
    C --> TA{"Tell the agent: your tap"}:::you
    TA --> AG["Add it to .env.example and the deploy config,<br/>say in the README what it is for"]:::agent
```

Only the kinds of places a repo uses are listed: a repo with no compose file gets no compose row. Test files aren't counted, since tests set and read variables for their own sake.

---

## Review and pull requests

From a reviewed branch to a pull request someone looks after.

### Guided review

```mermaid
sequenceDiagram
    autonumber
    participant Y as You
    participant F as Faro (daemon)
    participant R as Reviewer, another vendor
    Y->>F: Start, in the Changes tab
    F->>R: a read-only background helper gets the branch's diff
    R-->>F: one faro-review block: stops, findings, the order to read the files
    F->>F: check it entry by entry, a bad stop is dropped and not the review
    F-->>Y: a tour of up to 8 stops, findings by severity and confidence, the files in order
    Y->>F: Fix, Ask or Not valid on a finding
    F->>F: To address, then Fixing, then Fixed with the commit, or Not valid
    Note over F: Not valid stays out of the next review of this branch
```

It is read per branch head, so a review of an old head says "The branch changed since this review". Fix is queued for the end of the turn while the thread works. The helper is archived once it has answered.

### Approve for me

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111

    R["A permission request"] --> L{"A mission limit crossed?"}
    L -->|yes| DN["Refused first, before any rule of yours"]:::faro
    L -->|no| AL{"An Always rule, or the thread's own files?"}
    AL -->|yes| OK1["Allowed once, and the card says why"]:::faro
    AL -->|no| ON{"The setting and this thread's switch on, and not paused?"}
    ON -->|no| YOU["It comes to you"]:::you
    ON -->|yes| T{"What the request itself settles"}
    T -->|"a plan, a question, a secrets file,<br/>an edit outside the project"| YOU
    T -->|"only reads, or an edit inside the project"| A1["Allowed once, logged"]:::faro
    T -->|"can't be undone"| B1["Denied with the reason, logged"]:::faro
    T -->|"any other command"| J{"A decision model set in Routing,<br/>answers within 3 s, at 0.75 or more sure?"}
    J -->|approve| A1
    J -->|block| B1
    J -->|"unsure, silent, or none set"| YOU
    B1 --> P{"3 blocks in a row?"}
    P -->|yes| PA["Paused: from here it asks you, push<br/>Turn it back on from the panel"]:::push
```

The judge is the same Gemini Decision 1 that can name a task's kind, not an agent: it sees the command's text with secrets masked and nothing else, and its note shows on the card when it leaves a request to you. What it answers for you shows in Mission's Resolved without you.

### Split into a stack

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["A branch over 600 changed lines or 20 files"]:::agent --> P["Units: a rename, a manifest and its lockfile,<br/>a test and its code, an import cycle"]:::faro
    P --> O["Ordered so no piece uses a later one, packed to about 400 lines"]:::faro
    O --> C["Changes tab: the pieces, their files, sizes and reasons"]:::faro
    C --> K{"Check each piece: your tap"}:::you
    K --> KC["A copy per piece: the base plus pieces 1 to k,<br/>the project's check, behind the lab's gate"]:::faro
    KC --> KR["Builds, or doesn't: merge piece k into the next"]:::faro
    C --> M{"Make the branches: your tap, then confirm the names"}:::you
    M --> MP["One commit per piece with a temporary index;<br/>refused if a name exists or the last tree isn't HEAD's"]:::faro
    MP --> MB["Local branches; your working tree, index and HEAD untouched"]:::faro
    MB --> Y["You push them and open the PRs in order"]:::you
```

The pieces are made from commits: uncommitted files are left out, and the card says how many. Each piece is one new commit, so the branch's own messages and authors aren't carried over.

### Checked by Faro

A pull request's description is the agent's word for how it was tested. Faro adds what it knows itself.

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["Open PR in the Overview, or a mission's Open draft PR"]:::you --> B{"Put what Faro checked in the pull request? (on)"}
    B -->|no| O["As before"]:::quiet
    B -->|yes| R["Read now, on the host: the check's run log, the proof lab,<br/>the probe, coverage, new problems, a start, build size, benchmarks,<br/>hard and safety checks, contracts, house checks, repeats, new settings,<br/>fragile files, the radar's last look, the models"]:::faro
    R --> C{"A run on these exact files?<br/>its fingerprint is the folder's now"}
    C -->|yes| D["Check: passed (or failed) on these exact files"]:::faro
    C -->|no| E["On an earlier version, flaky, or not run"]:::quiet
    D --> K["A folded block, secrets masked:<br/>only the lines Faro knows, and when it read them"]:::faro
    E --> K
    K --> P["Open PR: the agent ends the description with it, unchanged<br/>a mission's draft: Faro puts it under the done-when list"]:::agent
```

The lines: the check on these exact files, whether the tests are proven, whether they bite, how many new lines a test ran, the type checker's new problems, whether the app starts, the build size and the benchmarks (each only when run on these exact files), the hard checks and what was kept with a reason, the safety findings by file and line (never their values), data at risk, the API contract changes, the house checks, new code that repeats old code, the settings it starts reading (by name, never your `.env`), the fragile files it touches, conflicts with the other open branches, and which models worked on it. A line Faro can't vouch for is left out rather than guessed; a block with nothing to say isn't added. Pushes to an existing PR (its Fix actions) don't refresh it.

### Look after this PR

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    PR["Pull request card, through gh"] --> FX["Fix on one failing check or one review comment,<br/>or Fix all in one message, with the job log trimmed"]:::you
    FX --> TH{"The thread is working?"}
    TH -->|yes| QD["Queued for the end of its turn<br/>a second fix replaces the first with one message"]:::faro
    TH -->|no| SD["Sent to the agent"]:::agent
    PR --> LK["Look after this PR, switched on for this PR"]:::you
    LK --> TK["Look now, then about every 2 minutes<br/>checks, reviews, and a timer of 15 to 120 min"]:::faro
    TK --> EV{"What happened?"}
    EV -->|"CI passed, a review approved"| GD["Never wakes anyone"]:::quiet
    EV -->|"CI failed, new comments, changes requested, the timer"| MD{"Your choice for that kind"}
    MD -->|React| CP{"CI fixes since it last passed under the cap (3)?"}
    CP -->|yes| FX2["Sends the fix: wakes the thread, or queues it behind its turn"]:::agent
    CP -->|no| PS["Push: PR is still red, and it needs you"]:::push
    MD -->|"As context"| CT["Kept on the agent for its next turn"]:::quiet
    MD -->|Ignore| IG["Only updates the tab"]:::quiet
    TK --> RD{"Merge when ready is on, and the PR is ready?"}
    RD -->|yes| MG["Squash-merge, and push: Merged"]:::push
    MG --> AR["Archive on merge: a minute later, with Undo"]:::quiet
```

The timer only wakes the thread when a check has failed or a comment is open and nothing is running. While a PR is looked after, a thread that finished its turn says what it waits on, in the sidebar, Mission and the chat: checks, a review, you, or ready. A thread that disappears stops the care, with a push.

**Merge**, by hand:

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    MG["Merge, two taps"]:::you --> MC{"Open, not a draft, no conflicts,<br/>no failing or running check?"}
    MC -->|no| MR["Refused, says why"]:::quiet
    MC -->|yes| SK{"Something nobody decided about? A skipped test,<br/>a secret, hidden characters, a lookalike package"}
    SK -->|yes| HL["Held: fix it, or keep it with a reason<br/>or Merge anyway on a second tap"]:::you
    SK -->|no| SQ["gh pr merge --squash --match-head-commit"]
    HL -->|"Merge anyway"| SQ
```

A reason you give for keeping a skipped test (or a secret, hidden characters or a package) goes on the PR as a comment, and a merge past a hold says so in the thread and on the PR.

### Pins

```mermaid
sequenceDiagram
    autonumber
    participant Y as You
    participant C as Before and after card
    participant F as Faro (daemon)
    participant A as Agent
    Y->>C: Mark up: tap to pin, drag to frame an area, write a note
    C->>F: the pins, kept on the agent: up to 24, so every device sees them
    opt Live page
        Y->>C: Live page
        F->>F: runs the preview capture again, a third frame to pin on
    end
    alt Send now
        Y->>C: Send now
        F->>F: draws each number onto a copy of its frame, as a PNG
        F->>A: your message, the marked frames and every note
        F-->>C: a card in the thread keeps the marked frames
    else With my next message
        C->>C: a chip joins the composer, sent with your next message
    end
```

A pin is a place on the picture, as a fraction of its width and height, so it means the same on a phone, a wide window and the PNG the agent receives. Faro reads and writes the PNG itself, with no image library; for a format it can't handle it sends the plain picture and describes the pins in words. Screenshots live in the repo's `.faro/shots/` (the newest 40, none older than two weeks).

---

## Recovery and automation

Undo, a fresh start, and work that runs on its own.

### Turn guard and Rewind

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    S["A top-level turn starts, Turn guard on"] --> CP["Checkpoint: HEAD, branch, git stash create"]:::faro
    CP --> T["The turn runs"]
    T --> RW["Rewind turn, two taps"]:::you
    RW --> R1{"Agent idle, a checkpoint,<br/>the same branch checked out?"}
    R1 -->|no| NO["Refused, says why"]:::quiet
    R1 -->|yes| R2["Keep what's there:<br/>stash 'Faro: before rewind'"]:::faro
    R2 --> R3["reset --hard to the turn's HEAD"]:::faro
    R3 --> R4["Apply the checkpoint"]:::faro
    R4 --> R5["Tracked files as before the turn;<br/>untracked files untouched"]
```

The same checkpoint backs Restore and Branch from here for any of the last ten turns: see [Restore and Branch](#restore-and-branch).

```mermaid
flowchart LR
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111

    TE["A turn ends"] --> L{"Three turns running: same files,<br/>same failing check?"}
    L -->|yes| LC["Card: Attack the premise ·<br/>Stop and rethink · Rewind"]:::you
    TE --> O{"Another agent in this folder edited<br/>the same files in 30 min?"}
    O -->|yes| OC["Card: Coordinate · Open other"]:::you
    TE --> E{"A delegated thread: BLOCKED,<br/>concerns, or failed twice?"}
    E -->|yes| EC["Card in the parent: Escalate"]:::you
    EC --> ES["New thread a tier up, away from that vendor:<br/>the task, its last answer, the diff stat"]:::agent
```

### Restart fresh

```mermaid
sequenceDiagram
    participant Y as You
    participant A as Long chat
    participant F as Faro
    participant N as New agent
    Note over A: the context meter shows from 50 %, offers Restart at 75 %
    Y->>F: Restart fresh, or /restart
    F->>F: refuse while it runs, note HEAD and changed files
    alt Restart fresh writes: the agent (default)
        F->>A: write .faro/progress-id.md
    else a fast model
        F->>F: a quick agent writes it from the last messages and the diff
    end
    A-->>F: turn ends
    F->>N: same model, effort and mode, "· continued 2"
    Note over N: the progress file, base commit, changed files, files touched
    F-->>Y: a card, and a push: X continues in a new agent
```

### Scheduled agents

```mermaid
flowchart TD
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    M["Every minute"] --> D{"On, one of its days, 0-120 min<br/>past its time, not run today?"}
    D -->|no| M
    D -->|yes| R["Route by its kind (build)"]:::faro
    R --> W["A worktree off the project, base HEAD noted"]:::faro
    W --> A["The agent runs the prompt:<br/>commit on this branch, never push"]:::agent
    A --> E{"Any commit or change?"}
    E -->|no| AR["Worktree archived quietly"]:::quiet
    E -->|yes| C["Check (trusted or allowed),<br/>count commits and uncommitted files"]:::faro
    C --> DG["Listed in the next digest"]:::push
```

A start that fails is tried again every 10 minutes. The folder must already be a Paseo project.

### Someday and spare quota

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    T["Every minute"]:::faro --> O{"Use quota that would expire on?<br/>(off by default)"}
    O -->|no| X["Nothing"]:::quiet
    O -->|yes| W{"A Someday task waits?<br/>(one that failed waits 2 h)"}
    W -->|no| X
    W -->|yes| A{"A plan's window resets within 90 min with 30 % left,<br/>and after a run of ~10 % its later windows keep<br/>35 % or the reserve, its earlier ones 30 %?"}
    A -->|no| X
    A -->|yes| C{"One run per plan, two at once,<br/>6 in 24 h?"}
    C -->|no| X
    C -->|yes| L["Route the task's kind; keep only lanes of that plan,<br/>billed by the plan (never per use or extra credits)"]:::faro
    RN["Run now"]:::you --> S
    L --> S["Its own worktree, branched off the project<br/>unattended, told never to push"]:::agent
    S --> R{"Changed anything?"}
    R -->|no| AR["Archived quietly"]:::quiet
    R -->|yes| K["Project check; the verdict on the agent<br/>and a line in the digest"]:::faro
```

Run now skips the quota rules and the daily count; it is your tap. Every source of a pooled plan must qualify. After a daemon restart, a run whose agent vanished or failed is closed, and an idle one the turn hook missed is settled.

### Hand back

```mermaid
sequenceDiagram
    participant A as Agent
    participant F as Faro
    participant Y as You
    participant E as Editor
    A-->>F: a turn ends
    F->>F: snapshot: git stash create or HEAD, hashes of up to 200 untracked files
    Y->>E: Open in editor, change things by hand
    Y->>F: Hand back to agent, with a note
    F->>F: diff the tree against the snapshot, plus new or edited untracked files
    F->>A: only your changes (12k chars): build on them, don't revert them
```

---

## Look

The painted backdrop and its effects.

### Effects on Auto

```mermaid
flowchart TD
    S[Effects: Auto] --> M{A modest machine?<br/>few cores, little memory,<br/>Reduce transparency, Data Saver}
    M -- yes --> L[Lite: no blur, grain or loops]
    M -- no --> P{Processor pressure serious<br/>or critical for 6 s?}
    P -- yes --> L
    P -- no --> B{On battery below 20 %?}
    B -- yes --> L
    B -- no --> F[Full]
    L -. calm for 30 s, or charging .-> F
```

Settings → Appearance names the reason Auto chose Lite. Full and Lite, picked by hand, ignore all of this.

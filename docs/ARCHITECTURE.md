# Faro architecture

How Faro is put together: where its code runs, which Paseo hook drives which flow, and where each file lives.


Paseo runs plugin code in two places: the **client** bundle inside every app (desktop, web, iOS, Android) and the **server** bundle in a daemon subprocess. `shared/` holds contracts and pure functions both use.

```mermaid
flowchart LR
    subgraph App["Paseo app (each device)"]
        C["client/main.tsx<br/>screens, sidebar view, panels,<br/>composer items, timeline cards, themes"]
    end
    subgraph Daemon["Paseo daemon"]
        S["server/main.ts<br/>hooks, RPCs, agent tools,<br/>notifications, timers"]
        AG["Agents: Claude Code, Codex, OpenCode"]
    end
    SH["shared/<br/>contracts, router, recap, levels, council"]
    C -- "RPC (faro.*)" --> S
    S -- "hooks" --- AG
    AG -- "faro_* tools over MCP" --> S
    C -.-> SH
    S -.-> SH
```

Which Paseo hook drives which flow:

| Hook or timer | Flows |
|---|---|
| `agent.create.before` | the starting mode: ask-first for judges, seats and critics, full access only when you chose it |
| `agent.open.before` | [What every agent gets](FLOWS.md#what-every-agent-gets), including question kinds, the mission note and [CREW.md](FLOWS.md#crewmd-and-trust) |
| `agent.create.after` | thread cards, the start snapshot for [checked results](FLOWS.md#checked-subagent-results), which agent a composer belongs to, who started whom for the Graph |
| `agent.turn.before` | [Turn start](FLOWS.md#turn-start), the sidebar's glyph feed, an outage wait ended, a drift answered, [Checks from the start](FLOWS.md#checks-from-the-start) (`autoChecks`) |
| `agent.turn.after` | [After every turn](FLOWS.md#after-every-turn), [the finish push](FLOWS.md#the-finish-push), [quota limit](FLOWS.md#quota-limit), [a vendor that is down](FLOWS.md#a-vendor-that-is-down), councils, arenas, restarts, schedules, [evidence](FLOWS.md#evidence-under-an-answer), [Run](FLOWS.md#run), [the budget](FLOWS.md#mission-budget), [the ring of turns](FLOWS.md#restore-and-branch), [linked tasks](FLOWS.md#linked-tasks), [questions](FLOWS.md#question-defaults), the checks track's hand-over and stop |
| `agent.permission.before` / `.after` | a mission's limits first ([Contract and drift](FLOWS.md#contract-and-drift)), then [What needs you](FLOWS.md#what-needs-you), [Always rules](FLOWS.md#always-rules), [files a thread made](FLOWS.md#files-a-thread-made), [Approve for me](FLOWS.md#approve-for-me) |
| `agent.archive.after` | claims, snoozes and waits forgotten, arena candidates settled |
| `worktree.create.after` · `workspace.archive.after` | [Worktree setup](FLOWS.md#worktree-setup) and teardown |
| `terminal.create.before` | the worktree's ports in every terminal |
| every 10 minutes | [the digest](FLOWS.md#the-digest), wait reconciling, stuck council seats, pace alerts |
| every 5 seconds | [question defaults](FLOWS.md#question-defaults) |
| every 15 seconds | outage retries armed again after a daemon restart |
| every minute | [scheduled agents](FLOWS.md#scheduled-agents), PR snoozes, [Look after this PR](FLOWS.md#look-after-this-pr) (each PR is read at most every 100 seconds) |

The 10-minute and 1-minute timers have no context of their own: they use the API from the latest hook or RPC. After a daemon restart with nothing reaching Faro for 15 seconds, `server/boot-link.ts` opens a local connection for them the way the `paseo` CLI does, until the first hook brings the plugin's API ([Running Faro → Running it 24/7](OPERATIONS.md#running-it-247)). Features that draw cards in a chat never use it: Paseo lets only a plugin's own session append timeline items.

```
paseo-faro/
├─ paseo-plugin.json      manifest: id, name, Paseo >= 0.18
├─ OVERVIEW.md            the listing text shown in Paseo
├─ THIRD_PARTY_NOTICES.md the vendor marks (Lobe Icons, MIT)
├─ index.client.tsx       re-exports client/faro.bundle.js, what Paseo builds for the app
├─ index.server.ts        re-exports server/faro.bundle.js, what Paseo builds for the daemon
├─ client/
│  ├─ home.tsx            Home: six modes, Auto routing, recent agents
│  ├─ home/               Home's parts: hero and mode capsule, chips, backdrop, council setup, project selector, presets, theme dock, wand
│  ├─ intro.tsx, lighthouse.ts, stage.ts   the wordmark intro and the first entrance that waits for it
│  ├─ halftone.ts         the Dots backdrop (WebGL), swept by the beam from the logo
│  ├─ mission.tsx         Mission Control: Board, List, Tree, Graph, the Captain
│  ├─ mission-state.ts, mission-data.ts, mission-chips.tsx, mission-link.tsx, mission-peek.tsx
│  │                      keys, live lines, PR chips, linked tasks, looking at a card
│  ├─ brief.tsx, crew.tsx the Captain's brief and orders, CREW.md and Resolved without you
│  ├─ graph.tsx           the agent tree and the event-log graph
│  ├─ inbox.tsx           the inbox, Process mode and its sidebar row
│  ├─ attention.ts        what needs you, grouped and ordered by level
│  ├─ answer.tsx          the answer card: verbs, What it runs, level line
│  ├─ sheets.tsx          Snooze, level and Always sheets (bottom sheets on phones)
│  ├─ hold.tsx            press and hold to confirm
│  ├─ undo.tsx            the undo toast stack and its five-second clock
│  ├─ notice.tsx          in-app notices, held while you're busy
│  ├─ rules.ts            level and Always rules, saved without dropping one another
│  ├─ sidebar.tsx         the Faro sidebar view and header items
│  ├─ peek.tsx, peek-state.ts, pulse.ts, stall.ts   the sidebar peek, what each thread is doing, the stall line
│  ├─ glyphs.tsx, glyph-state.ts, motion-mode.ts, braille.tsx   state glyphs on one clock, the working spinner, the Motion setting
│  ├─ island.tsx, island-state.ts, here.ts   the status companion in the workspace header
│  ├─ load.tsx, load-state.ts, look.ts   review you owe, the brake on Home, Since you looked
│  ├─ sound.ts, chime.ts  the four sounds and when they play
│  ├─ hold-list.ts, roving.ts   hold the list while you read, one Tab stop
│  ├─ panel.tsx           the Overview panel: git, check, critic, commit
│  ├─ more.tsx            the Overview's foot: Review, rewind and more
│  ├─ flair.tsx           rolling numbers, states that swap in, a shake, the model stack, the meter, skeletons
│  ├─ hive.tsx            the swarm card, its honeycomb, Home's size and How it works
│  ├─ prpanel.tsx, prcards.tsx   the pull request: Fix, Look after this PR, Merge
│  ├─ changes.tsx, review.tsx, tour.tsx   Changes in reading order, hard checks, the guided review
│  ├─ evidence.tsx, proofs.tsx, approve.tsx   evidence under an answer, claims and how sure, Approve for me
│  ├─ workbench.tsx       panel sections: worktree, Auto-Run, claims, review diff, handover
│  ├─ syntax.ts, diffwords.ts   a diff's hunks sent for colours and laid back on their lines, and the words that changed
│  ├─ fuzzy.ts            fuzzy search for filters (uFuzzy) and the letters that matched
│  ├─ contract.tsx, contract-sheet.tsx, contract-plan.tsx, contract-ask.tsx, contract-wire.tsx
│  │                      the contract, its sheet, the plan card, questions that don't block
│  ├─ composer.tsx, composer-wire.tsx   Tools: Structure, Sharpen, steers and templates; steer, side chat and Run wiring
│  ├─ btw.tsx, runcard.tsx, capsule.tsx, pills.tsx, pillreg.ts, self.ts, notes.ts   the side chat, Run, the activity capsule, pills above the composer
│  ├─ queue.tsx           the composer's follow-up queue
│  ├─ turns-wire.tsx, budget.tsx, rewind.tsx, handoff.tsx, density.tsx, usage.tsx, modellog.tsx, outage.tsx
│  │                      the mission budget, Restore and Branch, the handoff sheet, transcript density, cost, model changes, a vendor that is down
│  ├─ pins.tsx, visual.tsx   the before/after card and its pins
│  ├─ accounts.tsx        accounts on the limit card, the dock and settings
│  ├─ bridge.ts           DOM bridge bookmarklet, element briefs, dictation
│  ├─ draft.ts            drafts kept on this device
│  ├─ i18n.ts, i18n/      interface language: English, Spanish per surface
│  ├─ settings.tsx        the settings screen
│  ├─ settings-*.tsx      its sections: interruptions, attention, composer, contract, mission, review, turns, accounts, extras,
│  │                      and in 1.13 safety, lab, radar, memory, track, harvest, taint
│  ├─ timeline.tsx        chat cards: threads, plans, compaction, limits, choices, council
│  ├─ council.tsx         the live council card
│  ├─ choices.tsx         one-tap answer buttons, pick any, order, drafts, your call
│  ├─ fleet.tsx           quota dock and vendor colours
│  ├─ picker.tsx          model pickers for Home and chats: Auto, profiles, models, effort
│  ├─ popover.tsx, overlays.ts   the glass menu that floats from its control (a sheet on phones), and its placement rules
│  ├─ next.tsx            "next agent waiting"
│  ├─ themes.ts, themes-data.ts   sixteen themes (the table is generated by scripts/gen_themes.py)
│  ├─ art.tsx, logos.ts   vendor marks, Faro's logo, the ASCII lighthouse, empty-state art
│  ├─ tokens.ts           type scale, buckets, helpers
│  ├─ ui.tsx, motion.tsx  shared components and motion
│  ├─ guard.tsx           the turn-guard card: loops, escalation, overlaps
│  ├─ lab.tsx             the proof lab: Prove the tests, Which turn broke it, Flaky here, and their cards
│  ├─ radar.tsx           the collision radar: Mission's chip and strip, the Overview's card
│  ├─ recall.tsx          Recall: search project memory, notes, Said more than once
│  ├─ someday.tsx, harvest-words.ts   the Someday list and its quota line
│  ├─ taint.tsx           Rule of Two: the third-leg banner and the chat card
│  ├─ boundary.tsx        per-surface error boundaries
│  ├─ nav.ts              client state shared across surfaces
│  └─ web.ts              the only file that touches the DOM (desktop and web polish)
├─ server/
│  ├─ boot-link.ts        the timers' own local connection after a daemon restart, until the first hook
│  ├─ fleet.ts            provider catalogue, usage, agent tools, the checks track (`autoChecks`)
│  ├─ turns.ts            recap and choices after each turn, sweeps
│  ├─ done.ts             the "finished" push and who stays quiet
│  ├─ digest.ts           the digest
│  ├─ council.ts          council rounds
│  ├─ arena.ts            arena tracking and the judge
│  ├─ hive.ts             the swarm: planner, plan lint, rolling cheap models, gates, merge as each passes, one push
│  ├─ decider.ts          the decision model for unclear tasks
│  ├─ limits.ts           quota-limit detection, auto-resume, hand-offs
│  ├─ accounts.ts         other accounts and paid credits on the limit card
│  ├─ outage.ts           a vendor that is down: retries and hand-off
│  ├─ restart.ts, handoff.ts   restart fresh, the handoff sheet
│  ├─ check.ts            find the project's check command
│  ├─ trust.ts            repo trust for .faro files, by content hash
│  ├─ guard.ts            checkpoints, rewind, loop and overlap detection, calm pushes
│  ├─ guards.ts           wires the guard into turns and cards
│  ├─ rewind.ts           the ring of the last ten turns: Restore and Branch from here
│  ├─ log.ts              the in-memory log ring for Recent logs
│  ├─ state.ts            small daemon state that survives restarts
│  ├─ git.ts              git summary for the panel; one run for the same read asked twice
│  ├─ syntax.ts           diff colours: Shiki on its JavaScript engine, answers kept by content
│  ├─ roles.ts            discipline and role prompts
│  ├─ faro.ts             profiles, folders, auto-archive
│  ├─ waiting.ts          mirrors pending permissions, plans and questions
│  ├─ interrupt.ts        answers from cards, Always and own-file allows, snoozes, phone pushes
│  ├─ approve.ts          Approve for me
│  ├─ paseo.ts            the Paseo API type
│  ├─ scenery.ts          serves the theme paintings
│  ├─ bootstrap.ts        worktree copy files, ports, setup and teardown
│  ├─ pr.ts, watchpr.ts   pull request, checks, review threads, per-item Fix, merge (gh); Look after this PR
│  ├─ review.ts, reviewer.ts, review-wire.ts, hardchecks.ts, evidence.ts
│  │                      viewed marks, the guided review, hard checks, evidence after each turn
│  ├─ autorun.ts          Auto-Run of .faro/plan.md
│  ├─ contract.ts, contract-build.ts, contract-ask.ts, contract-wire.ts, critic.ts
│  │                      the mission contract, parallel builds and split PRs, questions that don't block, the critic and helpers
│  ├─ claims.ts           file claims and their agent tools
│  ├─ handback.ts         turn-end snapshots and Hand back to agent
│  ├─ intake.ts           GitHub issue intake
│  ├─ queue.ts            the follow-up queue
│  ├─ steer.ts, btw.ts, capsule.ts, attach.ts, self.ts, composer-wire.ts
│  │                      steer holds, the side chat, Run, the + menu's thread source, composer wiring
│  ├─ peek.ts             the peek and pulse feeds
│  ├─ tree.ts             archive a subtree of agents
│  ├─ crew.ts, links.ts, mission-pr.ts, overlaps.ts, mission-wire.ts
│  │                      the event log and CREW.md, linked tasks, PR chips, same-file pairs
│  ├─ schedules.ts        scheduled agents
│  ├─ lab.ts, lab-run.ts, lab-wire.ts   throwaway copies, proving tests red then green, the turn search, the run log
│  ├─ radar.ts, radar-wire.ts   snapshots through a temporary index, git merge-tree per pair, Tell both
│  ├─ safety.ts, safety-wire.ts, cochange.ts, context-tool.ts   new dependencies, the registry tap, agent files, faro_context
│  ├─ memory.ts, memory-wire.ts   project memory: the JSONL store, faro_recall and faro_note, corrections
│  ├─ track.ts            What worked for you: outcomes per model and kind
│  ├─ harvest.ts, harvest-wire.ts   Someday and the quota that would expire
│  ├─ taint.ts            Rule of Two: each agent's legs, the gate, the after-the-fact card
│  ├─ together.ts         Breaks together: the merge as a commit, the check on it, each side alone
│  ├─ provenance.ts, why-tool.ts   which thread made each commit, faro_why, /why
│  ├─ ship.ts, eta.ts     Checked by Faro for a PR's description; how long turns like this one take
│  ├─ profile.ts          where a turn's time went, per agent and per project
│  ├─ coverage.ts         lines no test ran: the command, the copy, the report against the added lines
│  ├─ problems.ts         new problems: the type checker and linters on the old code and on yours, matched through the diff
│  ├─ affected.ts, affected-tool.ts   tests for this change: the import graph, the runner's command, faro_affected
│  ├─ boot.ts             does it start: the app from a copy on a free port, its pages on loopback, the base on a failure
│  ├─ size.ts             build size: two builds in copies, files paired across hashes, gzipped
│  ├─ breaking.ts, breaking-tool.ts   breaking for clients: contract files at the base and now, faro_contract_changes
│  ├─ house.ts            house checks on the diff, review notes kept and clustered, a rule written on your tap
│  ├─ bench.ts            faster or slower: benchmarks in two copies, old, new, new, old, the latest result per folder
│  ├─ twice.ts, twice-tool.ts   written twice: the fingerprint index per commit, the branch's runs, faro_similar_code
│  ├─ envs.ts             settings the change needs: git grep at the fork and now, declarations, your .env's names
│  ├─ stack.ts            split into a stack: the plan, a check per piece in copies, branches made with plumbing
│  ├─ fragile.ts          handle with care: fixes and reverts per file from git log, the note for agents
│  ├─ ripple.ts, ripple-tool.ts   callers not updated: changed public functions, their uses, faro_ripple
│  ├─ events.ts           event hooks and the webhook
│  ├─ visual.ts, pins.ts  before/after screenshots, pins drawn onto a PNG
│  ├─ lastturn.ts         "Last turn": changes since the pre-turn checkpoint
│  ├─ repofiles.ts        Inspect files and Configure repo
│  ├─ spend.ts, usage.ts, modellog.ts, turns-wire.ts   turns by project and flow, cost per answer, the mission budget, model-change lines
│  └─ shell.ts            one-line commands and the GitHub CLI
├─ shared/
│  ├─ contracts.ts        settings schema, RPC contracts, card schemas
│  ├─ attention.ts        per-device attention settings, the peek and pulse feeds
│  ├─ router.ts           the model router (pure), including `routeBlocked` globs and the spend rule
│  ├─ prices.ts           OpenCode prices (models.dev), cost classes, free twins
│  ├─ recap.ts            reads an answer: gist, Next, choices, unverified
│  ├─ redact.ts           masks secrets before text leaves the machine
│  ├─ council.ts          council state shape
│  ├─ plan.ts             .faro/plan.md as a checklist, steps, waves, the rolling scheduler, the critic
│  ├─ hive.ts             the swarm's record, prompts, counts, plan lint, scope and hold gates, step budget
│  ├─ worker.ts           subagent result blocks and their verification
│  ├─ queue.ts            the follow-up queue's shape
│  ├─ interrupt.ts        levels, delivery, what a command really runs, rules, snooze times
│  ├─ waiting.ts          what an agent waits on, failures, snoozes
│  ├─ contract.ts, contract-rpc.ts, contract-ask.ts   the contract, its limits and drift, questions
│  ├─ mission.ts, mission-rpc.ts   Mission Control's logic: PR chips, orders, CREW.md, the event log, the graph
│  ├─ turns.ts, steer.ts, btw.ts, capsule.ts, blocks.ts, nextprompt.ts, notes.ts
│  │                      budget and checkpoints, steer holds, the side chat, Run's commands, the next prompt, notes as chips
│  ├─ evidence.ts, proof.ts, hardchecks.ts, hunks.ts, reviewfiles.ts, reviewdoc.ts, review-contracts.ts, prcare.ts, prfix.ts, approve.ts
│  │                      evidence, claims, hard checks, Keep and Undo, reading order, the guided review, PR care, Approve for me
│  ├─ accounts.ts, account-contracts.ts, billing.ts   accounts, paid credits, how a model is billed
│  ├─ lab.ts, radar.ts, safety.ts, deps.ts, popular.ts, cochange.ts, memory.ts, track.ts, harvest.ts, taint.ts
│  │                      1.13's pure logic: verdicts and the turn search, merge-tree output and merge order, secrets and
│  │                      hidden characters, manifests and lookalikes, co-change, BM25, outcome smoothing, windows, the three legs
│  ├─ together.ts, provenance.ts, ship.ts, eta.ts, mutate.ts
│  │                      1.14's pure logic: verdicts for a merge, records and blame, the PR block, median and p90, mutants
│  ├─ conflicts.ts, profile.ts, ripple.ts, coverage.ts
│  │                      1.15's: conflict markers, a turn's time by kind, signatures and uses, LCOV and Go profiles
│  ├─ problems.ts, boot.ts, fragile.ts, affected.ts
│  │                      1.16's: diagnostics parsers and matching, start verdicts, fix history, the import graph
│  ├─ size.ts, data.ts, breaking*.ts, house.ts
│  │                      1.17's: hashed names, destructive migrations, a YAML subset and three contract comparers, safe patterns
│  ├─ bench.ts, twice.ts, envs.ts, stack.ts
│  │                      1.18's: benchmark parsers and a bootstrap, tokens and winnowing, readers and declarations, the stack planner
│  ├─ *-contracts.ts      each 1.13 and 1.14 area's RPCs
│  └─ pins.ts, pin-contracts.ts   pins on screenshots
├─ scripts/gen_themes.py  generates client/themes-data.ts
├─ assets/wallpapers/     the paintings and their small thumbnails
├─ tests/                 node --test suites, no framework; the cards render under stand-ins for React Native
└─ docs/                  reference and screenshots
```

About 129,000 lines of TypeScript, plus 39,000 lines of tests. Two libraries are bundled: uFuzzy into the app, Shiki into the daemon; React, React Native and zod come from Paseo.

```mermaid
flowchart LR
    SRC["client/main.tsx, server/main.ts<br/>and everything they import"]:::you --> B["npm run build<br/>(esbuild, Paseo's settings)"]:::faro
    B --> CB["client/faro.bundle.js<br/>server/faro.bundle.js<br/>(committed)"]:::faro
    CB --> IX["index.client.tsx, index.server.ts<br/>re-export them"]:::faro
    IX --> P["Paseo builds the plugin<br/>~1 s, a few imports to check"]:::agent
    T["tests/bundle.test.mjs"]:::quiet -. fails when a bundle is out of date .-> CB
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111
```

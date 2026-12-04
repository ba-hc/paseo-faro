# Prose audit: inventory and pruning (Faro 1.24, branch `faro-1.24-ultra`)

Every markdown doc and agent-facing prompt source in the repository, what each section claims, and what happened to it. Done 2026-12-04 against HEAD `cdc0093`.

**Classes**

- `RESTATES_CODE_DELETE`: restates code, types, settings, defaults, limits or RPCs. The code is the source of truth; the prose was deleted (or reduced to a pointer in `REFERENCE.md`, since deleted: see section 6).
- `ENFORCE_MECHANICALLY_DELETE`: a rule that a test now checks. Converted to `tests/arch-lint.test.mjs` (or already held by `tests/architecture.test.mjs` / `tests/bundle.test.mjs`), then deleted.
- `IRREDUCIBLE_JUDGMENT_KEEP`: a short judgment call or a user-facing essential (install, egress, a design reason) that no test or type can hold. Kept, and a candidate for blinded ablation.

**Byte sizes** are of the committed blobs (`git show HEAD:<path> | wc -c`, LF line endings) before, and of the new files with LF endings after. The Windows working tree checks out with CRLF (`core.autocrlf=true`), which adds one byte per line: the ten pruned docs measured 400,258 bytes there before.

## 1. Inventory and sizes before pruning

| Source | Kind | Bytes before | In scope to prune |
|---|---|---:|---|
| `README.md` | user doc | 12,893 | yes |
| `OVERVIEW.md` | Paseo listing text (shipped) | 9,010 | yes |
| `CHANGELOG.md` | release history | 149,123 | no: a historical record; `tests/version.test.mjs` reads it |
| `docs/README.md` | doc index | 821 | yes |
| `docs/ARCHITECTURE.md` | contributor doc | 21,762 | yes |
| `docs/DEVELOPMENT.md` | contributor doc | 2,877 | yes |
| `docs/FEATURES.md` | user doc | 119,160 | yes |
| `docs/FLOWS.md` | flow diagrams | 132,319 | yes, keeping every heading the flow bench tests read |
| `docs/OPERATIONS.md` | operator doc | 14,537 | yes |
| `docs/PRIVACY.md` | user doc | 8,082 | yes |
| `docs/REFERENCE.md` | reference | 74,410 | yes |
| `bench/flows/README.md` | bench runbook | 5,900 | no: owned by the bench |
| `bench/flows/CONTRACT.md` | bench contract | 6,050 | no: owned by the bench |
| `server/roles.ts` | runtime prompts (file) | 6,295 | no: classified only (server code is out of this change's ownership) |
| `server/plugin/notes.ts` | runtime prompts (file) | 7,674 | no: classified only |
| `server/plugin/constants.ts` | runtime prompts (file) | 1,456 | no: classified only |
| `server/fleet.ts` | runtime prompts and tool descriptions (file) | 62,178 | no: classified only |

`docs/INVARIANTS.md` does not exist at HEAD.

Runtime prompt strings, measured from the modules (UTF-8 bytes; tokens by `estimateTokens(…, "prose")`, JavaScript path):

| Prompt | Bytes | Tokens |
|---|---:|---:|
| `DISCIPLINE` (`server/roles.ts`) | 1,123 | 255 |
| `DISCIPLINE_LITE` | 235 | 53 |
| `FASTLANE_NOTE` | 168 | 40 |
| `ROLE_PROMPTS.captain` | 929 | 204 |
| `ROLE_PROMPTS.critic` | 451 | 111 |
| `ROLE_PROMPTS.swarm` | 371 | 83 |
| `ROLE_PROMPTS.hive` | 393 | 93 |
| `ROLE_PROMPTS.judge` | 530 | 126 |
| `ROLE_PROMPTS.council` | 363 | 82 |
| `ROLE_PROMPTS["council-chair"]` | 201 | 45 |
| `mainNote` longest (Claude workhorses, `autoChecks`, `faro_inspect`) (`server/plugin/notes.ts`) | 3,777 | 906 |
| `mainNote` (Claude, no `autoChecks`, `faro_inspect`) | 3,289 | 783 |
| `mainNote([])` | 3,133 | 748 |
| `ORCHESTRATOR_NOTE` | 1,442 | 333 |
| `SOLO_NOTE` | 167 | 37 |
| `WORKER_NOTE` (`server/plugin/constants.ts`) | 794 | 193 |
| `RESULT_BLOCK_HELP` (`shared/worker.ts`, inside `WORKER_NOTE`) | 237 | 49 |
| `checksBrief` fixed text (`server/fleet.ts`) | ≈2,200 | n/m |
| Tool descriptions `faro_route`, `faro_delegate`, `faro_result`, `faro_council` (`server/fleet.ts`) | ≈200 each | n/m |

## 2. Before and after

| File | Before | After | Cut | Cut % |
|---|---:|---:|---:|---:|
| `README.md` | 12,893 | 11,079 | 1,814 | 14 % |
| `OVERVIEW.md` | 9,010 | 2,745 | 6,265 | 70 % |
| `docs/README.md` | 821 | 868 | −47 | −6 % (one row added: this audit) |
| `docs/ARCHITECTURE.md` | 21,762 | 3,575 | 18,187 | 84 % |
| `docs/DEVELOPMENT.md` | 2,877 | 1,932 | 945 | 33 % |
| `docs/FEATURES.md` | 119,160 | 10,184 | 108,976 | 91 % |
| `docs/FLOWS.md` | 132,319 | 106,137 | 26,182 | 20 % |
| `docs/OPERATIONS.md` | 14,537 | 5,776 | 8,761 | 60 % |
| `docs/PRIVACY.md` | 8,082 | 3,023 | 5,059 | 63 % |
| `docs/REFERENCE.md` | 74,410 | 2,969 | 71,441 | 96 % |
| **Total** | **395,871** | **148,288** | **247,583** | **63 %** |

Of FLOWS.md's 106,137 bytes after, about 98 KB are the mermaid diagrams. Its 85 `###` flow headings (which `tests/flowbench-*.test.mjs` match against each flow module's `title`), the index and the colour legend are unchanged; 104 prose paragraphs and tables went, 12 judgment lines stayed.

New: `tests/arch-lint.test.mjs` and this file.

## 3. Rules converted to tests first

Each was prose (or an unwritten convention) and is now a failing test in `tests/arch-lint.test.mjs`, which `npm test` runs:

| Rule | Was in | How it's checked |
|---|---|---|
| `shared/` never imports `node:*`, `server/` or `client/` | README "How it's built", ARCHITECTURE intro | TypeScript AST: static and type-only imports, re-exports, `import()` and `require()` |
| `client/` never imports `node:*` or `server/` | DEVELOPMENT "Client rules" | same |
| Static prompts never put the clock in the prefix (`Date.now()`, `new Date`) in `server/roles.ts`, `server/plugin/notes.ts`, `server/plugin/constants.ts` | FLOWS "What every agent gets" ("nothing time-dependent, so the providers' prompt cache stays warm") | AST |
| Every `setInterval` in `server/` is unref'd | unwritten (all six already were) | AST: `setInterval(...).unref` or the assigned identifier's `.unref` in the file; named exceptions map, empty |
| No `JSON.parse(JSON.stringify(...))` in `server/hive.ts`, `server/contract-build.ts` | 1.25 roadmap | AST |
| No hardcoded `/home/<user>` or `C:\Users\` paths in `server/`, `shared/`, `client/` | unwritten | string, template and regex literals only (a comment may describe such a path) |
| Every `useQuery` in `client/panel/` and the analyzer cards (`review`, `twice`, `envs`, `stack`, `bench`, `breaking`, `house`, `fragile`, `size`, `boot`, `coverage`, `problems`, `affected`, `ripple`, `radar`, `lab`) sets `staleTime` | 1.25 roadmap | AST: the options object has a `staleTime` property |
| Every agent tool bounds its string and array inputs with `.max()` | unwritten | AST: from each `defineAgentTool`'s `input`, following same-file consts and spreads, every `z.string()` / `z.array()` chain must include `.max` (or `.length`) |
| Repo-relative links in `README.md`, `OVERVIEW.md`, `docs/*.md` exist | unwritten | markdown links and images, outside code fences |
| Always-on prompt token ceilings | unwritten | `DISCIPLINE` ≤ 268 (255), longest `mainNote` ≤ 950 (906), `ORCHESTRATOR_NOTE` ≤ 350 (333), `SOLO_NOTE` ≤ 40 (37) |

A last test feeds the detectors made-up sources (a bare interval, an unbounded string behind a spread const, a personal path) to prove they fire.

Two tool inputs have no `.max()` today and are named exceptions with their reason, not silent passes: `faro_result.agent` (`server/fleet.ts`, an id looked up in a map; an unknown value is an error, never stored) and `faro_ask` `default` (`server/contract-ask.ts`, a union with an unbounded string and int array, only read for its bounded question). Bounding them belongs to whoever owns `server/`; the test then logs that the exception can go.

Already held by `tests/architecture.test.mjs` and deleted from ARCHITECTURE prose: no import cycles, the barrel and split-module sizes, the registered RPC and hook surface. By `tests/bundle.test.mjs`: bundles match the source.

## 4. Section by section

### README.md

| Section | Class | Result |
|---|---|---|
| Title, tagline, screenshot, version line (`**v1.23.0**`, read by `tests/version.test.mjs`) | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Why Faro (four principles) | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| What it does (area table with links) | IRREDUCIBLE_JUDGMENT_KEEP (user overview) | kept; "Sixteen" theme count dropped (it disagreed with OVERVIEW's "Seven") |
| Install, First steps, Commands | IRREDUCIBLE_JUDGMENT_KEEP (install and user-facing) | kept |
| How it's built: technology table, line counts, suite count, file tree | RESTATES_CODE_DELETE (`package.json`, the tree, `tests/`) | replaced by one paragraph |
| How it's built: layer purity of `shared/` | ENFORCE_MECHANICALLY_DELETE | arch-lint |
| How it's built: one package on purpose | IRREDUCIBLE_JUDGMENT_KEEP | moved to ARCHITECTURE → Decisions |
| Running it 24/7, Privacy | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Documentation table | RESTATES (stale "85 flows in 14 groups", Reference description) | rewritten |
| Development, Credits, License | IRREDUCIBLE_JUDGMENT_KEEP | kept |

### OVERVIEW.md

| Section | Class | Result |
|---|---|---|
| Intro line | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| What it adds: 38 feature bullets with counts, timings and setting names (e.g. "about 12 seconds", "60% context", "ten ports", "Seven themes") | RESTATES_CODE_DELETE | condensed to 13 bullets without numbers |
| Behaviour: discipline, full access off, only an unclear task leaves the machine | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Behaviour: compaction at 400K, 10K read chunks, archive after 12 quiet hours | RESTATES_CODE_DELETE | deleted |

### docs/README.md

| Section | Class | Result |
|---|---|---|
| Index table | IRREDUCIBLE_JUDGMENT_KEEP (navigation) | descriptions updated, audit row added |

### docs/ARCHITECTURE.md

| Section | Class | Result |
|---|---|---|
| Two-place runtime diagram | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Hook → flow table (13 rows) | RESTATES_CODE_DELETE (`server/hooks/`, `server/plugin/timers.ts`) | deleted; REFERENCE points there |
| Timers borrow the latest API; boot-link after a restart; cards never use it | IRREDUCIBLE_JUDGMENT_KEEP | kept as a decision |
| File map (≈180 lines) | RESTATES_CODE_DELETE (the tree itself) | deleted |
| Line counts, bundled libraries | RESTATES_CODE_DELETE | deleted |
| Build diagram | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| One-way imports, no cycles | ENFORCE_MECHANICALLY_DELETE | `architecture.test.mjs`, `arch-lint.test.mjs`; listed under "Rules the tests hold" |

### docs/DEVELOPMENT.md

| Section | Class | Result |
|---|---|---|
| Build and test commands | IRREDUCIBLE_JUDGMENT_KEEP | kept, suite count dropped |
| Why prebuilt (27 s import check) | IRREDUCIBLE_JUDGMENT_KEEP | moved to ARCHITECTURE → Decisions |
| Watch install, theme generator | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Client rules: RN primitives, theme colours, DOM only in `client/web.ts` | IRREDUCIBLE_JUDGMENT_KEEP (the node/server import half: ENFORCE_MECHANICALLY_DELETE) | moved to ARCHITECTURE → Decisions |
| Tests: CI matrix, bundle test | RESTATES_CODE_DELETE (`.github/workflows/ci.yml`, the test) | deleted |
| Tests: rerun a timing-sensitive suite alone; build from a real `npm ci` | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Releasing (6 steps) | IRREDUCIBLE_JUDGMENT_KEEP (procedure no code holds) | kept |

### docs/OPERATIONS.md

| Section | Class | Result |
|---|---|---|
| Install (`--ref v1.23.0`, read by `tests/version.test.mjs`), requirements, app settings | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Bundled libraries per side | RESTATES_CODE_DELETE | deleted |
| Update | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| 24/7: systemd unit, linger, PATH, memory drop-ins | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| What survives a restart: file list | RESTATES_CODE_DELETE | one line: state on disk, three in-memory losses |
| Timers: 15 s, 30 s, five tries a minute apart | RESTATES_CODE_DELETE (`server/plugin/constants.ts` `BOOT_*`) | numbers deleted, log lines kept |
| Idle sweep isn't a timer | RESTATES_CODE_DELETE | deleted |
| Load time: measured seconds | RESTATES (a measurement that ages) | deleted |
| Load order: list `faro` first | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Health checks | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Native sidecar: env vars, SHA-256 gate | IRREDUCIBLE_JUDGMENT_KEEP (operator knobs) | condensed |
| Spanish pack served by the daemon | RESTATES_CODE_DELETE | deleted |
| Known limits from Paseo (metadata cache #11250, unread/unarchive, toasts, phones, no transcript rail, host versions) | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Known limits: Rule of Two blind spot, full access risk, budget at turn end, lab copies without `.env`, swarm doesn't wait | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Known limits per analyzer (≈30 bullets: coverage, problems, boot, affected, size, data, breaking, bench, twice, envs, stack, house, fragile, profile, ripple, conflicts, together, ship, memory, registry, groups, restore, side chat, assumptions, pins) | RESTATES_CODE_DELETE (each analyzer's own module and tests) | deleted |

### docs/PRIVACY.md

| Section | Class | Result |
|---|---|---|
| No telemetry, no accounts, no model unless a feature says so | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Every path that can leave the machine (models on your tap, decision model and its key, Someday, Checked by Faro, `gh`, webhook, npm registry, push relay, fonts, dictation) | IRREDUCIBLE_JUDGMENT_KEEP (the egress contract) | kept, grouped |
| Per-file stores with caps (`faro-track` 4,000 rows / 180 days, memory 5,000 / 4 MB, provenance 20,000, profile 200 turns, eta 40, house 200 / 4,000, events 1 MB) | RESTATES_CODE_DELETE | one paragraph: what stays and that each store is capped and masked |
| Per-analyzer "keeps the last result in the state file" (≈12 bullets) | RESTATES_CODE_DELETE | folded into that paragraph |
| What runs locally with no model (recaps, levels, evidence…) | RESTATES_CODE_DELETE | deleted (README "Why Faro" says it) |

### docs/REFERENCE.md

| Section | Class | Result |
|---|---|---|
| Start here: 43 settings with defaults | RESTATES_CODE_DELETE (`faroSettings` in `shared/contracts.ts`) | pointer |
| Per device, Long work | RESTATES_CODE_DELETE (`faroAttention`, `faroDevice`) | pointer |
| Per repo `.faro/config.json`: key table with versions | RESTATES_CODE_DELETE (`server/project.ts`) | pointer; the JSON example kept |
| Worktree trust sharing; detected check runs on its own when trusted | RESTATES_CODE_DELETE (FLOWS → Repo trust diagram) | deleted |
| Settings (Notifications, Routing, Agents, Workbench, Workspaces, Look, Per device, Attention, Mission Control) | RESTATES_CODE_DELETE | pointer |
| Agent tools table | RESTATES_CODE_DELETE (the `defineAgentTool` schemas, now bound-checked by arch-lint) | pointer |
| Tools only for top-level agents, so delegation never nests | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| `structuredContent.report` duplicate, because some clients show only it | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Reviews avoid the author's vendor and ignore load | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| `faro-result` block shape, `UNVERIFIED` notes | RESTATES_CODE_DELETE (`shared/worker.ts`) | deleted |
| Notifications: level table, push table, who never pushes, Paseo limits | RESTATES_CODE_DELETE (`BASE_LEVEL` in `shared/interrupt.ts`, `server/done.ts`) | pointer |
| Hooks table | RESTATES_CODE_DELETE (`server/hooks/`) | pointer |
| RPCs table (≈110 rows) | RESTATES_CODE_DELETE (`defineRpc` contracts) | pointer |
| Client contributions, Chat cards, Agent metadata | RESTATES_CODE_DELETE (`client/main.tsx`, card schemas, metadata keys) | deleted |
| Files Faro writes | RESTATES_CODE_DELETE, except "`.git/info/exclude`, never `.gitignore`; add `.faro/` yourself" (IRREDUCIBLE_JUDGMENT_KEEP) | the one line kept |
| Composer templates and steers | RESTATES_CODE_DELETE (`TEMPLATES`, `STEERS` in `client/composer.tsx`) | pointer |
| Task kinds and tiers | RESTATES_CODE_DELETE (`shared/router.ts`) | pointer |

### docs/FEATURES.md

Every `##` and `###` heading is kept so the README's anchors still land; each section is now one or two sentences and its screenshots.

| Section | Class | Result |
|---|---|---|
| Inbox, Levels, Notifications, Sidebar, Status button, Mission Control, One-tap answers, Needs you in the chat | IRREDUCIBLE_JUDGMENT_KEEP for the one-line purpose; RESTATES_CODE_DELETE for every count, timing, setting name and default (≈30 KB) | summarized |
| Status button: "because Paseo gives a plugin no slot in the window's chrome" | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Rule of Two: the three legs, never answered for you, legs don't wear off "because an injected instruction doesn't" | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Rule of Two: metadata key, settings path, card copy | RESTATES_CODE_DELETE | deleted |
| Home, Routing and delegation, Council, Arena, Swarm, Contracts and questions, Someday | IRREDUCIBLE_JUDGMENT_KEEP for purpose; RESTATES_CODE_DELETE for router weights, gates, timeouts, step budgets (≈40 KB) | summarized |
| Overview panel, Review and approvals, Before and after, Project memory, Why is this line here? | same (≈25 KB) | summarized |
| Composer, Turns cost and undo, Where the time went | same (≈12 KB) | summarized |
| Accounts and credits: "Faro never reads a credential, so an account is something you name"; paid credits never without your tap | IRREDUCIBLE_JUDGMENT_KEEP | kept |
| Smaller things (≈20 bullets) | RESTATES_CODE_DELETE | one sentence listing them |
| Themes, Settings screen | IRREDUCIBLE_JUDGMENT_KEEP (screenshots) | summarized |
| Commands table | RESTATES (duplicate of README) | pointer to README |
| Command Center list, keyboard keys | IRREDUCIBLE_JUDGMENT_KEEP (user-facing, not discoverable) | kept |
| `<img src="docs/screenshots/…">` paths inside `docs/` | broken paths | fixed to `screenshots/…` |

### docs/FLOWS.md

Kept unchanged: the title, the colour legend and its diagram, the index table, every `##` group heading, all 85 `###` flow headings (the flow bench's anchors) and all 92 mermaid diagrams. `classDef` lines a diagram never used were dropped (all used ones stay; a check found no `:::class` without its `classDef`). Every prose paragraph, list and table outside the diagrams:

| Line | Flow | Claim (start) | Class |
|---|---|---|---|
| 3 | Faro flows | Every path Faro takes, as the code runs it, in one place: the big picture, then … | IRREDUCIBLE_JUDGMENT_KEEP |
| 5 | Faro flows | What each feature is for: Features. Settings, hooks and RPCs: Reference. | RESTATES_CODE_DELETE |
| 7 | Faro flows | **How to read them.** Every diagram uses the same five colours: | IRREDUCIBLE_JUDGMENT_KEEP |
| 43 | The big picture | One task, from the moment you type it to the merged pull request. Every stage ha… | RESTATES_CODE_DELETE |
| 97 | Starting work | From a prompt on Home to a running agent with the right model and prompt. | RESTATES_CODE_DELETE |
| 101 | From Home to a running agent | Runs in the app. The daemon takes over once the agent exists. | RESTATES_CODE_DELETE |
| 135 | What every agent gets | As an agent opens, Faro appends to its system prompt, always in this order and w… | ENFORCE_MECHANICALLY_DELETE: static prompts never read the clock (arch-lint) |
| 159 | Picking a model | The same router serves Auto on Home, faro_route, faro_delegate, councils, arenas… | RESTATES_CODE_DELETE |
| 187 | Picking a model | What moves a lane up or down: | RESTATES_CODE_DELETE |
| 189 | Picking a model | table, 27 rows | RESTATES_CODE_DELETE (shared/router.ts) |
| 217 | Picking a model | The strategy shifts the tier a kind wants: quality one up, saver one down, Escal… | RESTATES_CODE_DELETE |
| 221 | What worked for you | Auto learns a little from your own turns. Nothing here calls a model: the signal… | RESTATES_CODE_DELETE |
| 244 | What worked for you | The kind is the one Faro routed the agent as, or, for an agent you started on a … | RESTATES_CODE_DELETE |
| 250 | In the composer | Steering a running agent, asking on the side, running a command. | RESTATES_CODE_DELETE |
| 278 | Steer and the hold | The hold is on the agent's metadata, so every device sees it, and the daemon is … | RESTATES_CODE_DELETE |
| 302 | Side chat and Is this right? | The helper starts in the provider's ask mode, so it can read files in the folder… | RESTATES_CODE_DELETE |
| 324 | Run | A command comes from model text, so Faro never runs one by itself. A command ove… | IRREDUCIBLE_JUDGMENT_KEEP |
| 330 | Many agents | Delegation, councils, arenas, swarms, the Captain, and what keeps parallel agent… | RESTATES_CODE_DELETE |
| 365 | Checks from the start | With autoChecks on, and for every lead started from Home's **Orchestrator** tab,… | RESTATES_CODE_DELETE |
| 394 | Checks from the start | At most one track per lead, started on a build, debug or UI turn that begins wit… | RESTATES_CODE_DELETE |
| 398 | Checked subagent results | Only for agents started by faro_delegate, once they are idle, with **Check subag… | RESTATES_CODE_DELETE |
| 421 | Checked subagent results | Changes are measured from a snapshot taken when the subagent started, so another… | RESTATES_CODE_DELETE |
| 439 | File claims | A folder claim covers everything under it. Claims are advisory: they tell agents… | IRREDUCIBLE_JUDGMENT_KEEP |
| 443 | Collision radar | File claims and Same files catch two agents in one folder. Worktrees hide each o… | RESTATES_CODE_DELETE |
| 467 | Collision radar | Who merges first: main never moves, so the branch adapts; between two branches, … | RESTATES_CODE_DELETE |
| 471 | Breaks together | Two branches can each pass their check, merge without a conflict and fail togeth… | RESTATES_CODE_DELETE |
| 494 | Breaks together | A result belongs to that pair of states (the newest 20 are kept across a restart… | RESTATES_CODE_DELETE |
| 535 | Council rounds | A seat that has stopped and stayed quiet for 15 minutes counts as silent; the ch… | RESTATES_CODE_DELETE |
| 567 | Arena, start to keep | Arena pushes are held at night. Arenas are rebuilt after a daemon restart, so a … | RESTATES_CODE_DELETE |
| 621 | Swarm, plan to land | Nothing touches your branch and nothing is pushed. **Stop** archives the models … | RESTATES_CODE_DELETE |
| 648 | The Captain | /captain <task> fills the Captain's composer in Mission Control; you still press… | RESTATES_CODE_DELETE |
| 652 | Auto-Run | No model in the control loop: Faro starts the agents, runs the check, commits an… | IRREDUCIBLE_JUDGMENT_KEEP |
| 688 | Auto-Run | **Stop** takes effect after the current task. A daemon restart stops the run. | RESTATES_CODE_DELETE |
| 710 | Linked tasks | The link is yours: you wrote the task and chose the thread, and until it starts … | RESTATES_CODE_DELETE |
| 731 | CREW.md and trust | CREW.md lives in the repo, so a pull or a stranger's commit can change it, and i… | IRREDUCIBLE_JUDGMENT_KEEP |
| 755 | Memory, kept and recalled | What comes back to an agent is marked as earlier threads' words, to check agains… | RESTATES_CODE_DELETE |
| 781 | Which thread made it | Two threads at work in one folder at once are both credited, and the answer says… | RESTATES_CODE_DELETE |
| 787 | Long work | Contracts, critics and questions that don't stop the work. | RESTATES_CODE_DELETE |
| 822 | Contract and drift | The lead is asked once per milestone to say where it stands if it hasn't. Everyt… | RESTATES_CODE_DELETE |
| 847 | Critic before Auto-Run | The plan card's **Critic** button runs the same reader by hand; it only reads. A… | RESTATES_CODE_DELETE |
| 871 | Question defaults | You can reopen a closed set and change an answer: the agent is told which ones s… | RESTATES_CODE_DELETE |
| 877 | When a turn ends | What Faro reads off every finished turn, and what it does about it. | RESTATES_CODE_DELETE |
| 939 | After every turn | The group push needs **Notify when threads finish**, and isn't sent at night or … | RESTATES_CODE_DELETE |
| 970 | The finish push | The push: title is the agent and its folder; a question makes it "… asks" with t… | RESTATES_CODE_DELETE |
| 994 | Reading an answer | The recap is plain parsing, in English and Spanish, with no model call. | RESTATES_CODE_DELETE |
| 1043 | Quota limit | Council seats, chairs, judges and arena candidates are never handed off on their… | IRREDUCIBLE_JUDGMENT_KEEP |
| 1067 | A vendor that is down | Several agents on one vendor don't retry in the same second. A retry sends one "… | RESTATES_CODE_DELETE |
| 1087 | Turns and cost | Budgets, restore, hand-offs and time per turn. | RESTATES_CODE_DELETE |
| 1110 | Mission budget | Only a lead with a contract that sets a budget is ever stopped. Nothing reports … | RESTATES_CODE_DELETE |
| 1133 | Restore and Branch | A checkpoint holds no untracked files, so a restore leaves the files a turn crea… | RESTATES_CODE_DELETE |
| 1153 | Handoff sheet | The sheet refuses while the thread is working. Nothing runs before Hand off, and… | RESTATES_CODE_DELETE |
| 1179 | Getting your attention | Levels, holds, pushes, the digest and the status button. | RESTATES_CODE_DELETE |
| 1222 | What needs you | Inside a group, the loudest card comes first, then the one that has waited longe… | RESTATES_CODE_DELETE |
| 1243 | Who gets pinged | The same rule runs in the app (the notice at the top) and on the daemon (the pus… | RESTATES_CODE_DELETE |
| 1267 | Who gets pinged | table, 6 rows | RESTATES_CODE_DELETE (shared/interrupt.ts) |
| 1274 | Who gets pinged | Windows report focus when it changes and every 30 s while focused. Phones don't … | RESTATES_CODE_DELETE |
| 1294 | Where a push goes | Faro hands the push to Paseo. Paseo decides per device. | RESTATES_CODE_DELETE |
| 1313 | Where a push goes | Limits Paseo enforces: one push per key per minute, bursts of 10 then one every … | RESTATES_CODE_DELETE |
| 1334 | The digest | The last send survives a daemon restart (~/.paseo/faro-state.json). | RESTATES_CODE_DELETE |
| 1353 | Peek | The peek's feed, faro.peek, sends one state when the card opens and another each… | RESTATES_CODE_DELETE |
| 1372 | The status button | The button's icon is the glyph of what leads: a question, a failure, work, or a … | RESTATES_CODE_DELETE |
| 1395 | Review load | Lines come from each workspace's own diff stat, so nothing here runs git. **Sinc… | RESTATES_CODE_DELETE |
| 1401 | Answering | Permissions, rules and snoozes. | RESTATES_CODE_DELETE |
| 1435 | Answering a permission | A new answer sends the previous one at once, and leaving the screen sends it too… | RESTATES_CODE_DELETE |
| 1461 | The third leg | What counts, read from the commands themselves (chains, pipes, bash -c, cmd /c, … | RESTATES_CODE_DELETE |
| 1463 | The third leg | table, 5 rows | RESTATES_CODE_DELETE (shared/taint.ts) |
| 1469 | The third leg | Not counted: a loopback host, --dry-run, curl -I, .env.example, printenv PATH, a… | RESTATES_CODE_DELETE |
| 1538 | Snooze and wake | table, 8 rows | RESTATES_CODE_DELETE (shared/interrupt.ts) |
| 1547 | Snooze and wake | Snoozes live on the agent and come back after a daemon restart. | RESTATES_CODE_DELETE |
| 1553 | Trust and the project check | What Faro may run in a repo, and the one command that says done. | RESTATES_CODE_DELETE |
| 1571 | Repo trust | - **Untrusted** means no check at all and no config: no rules, route, snippets, … | RESTATES_CODE_DELETE |
| 1572 | Repo trust | - **Trusted** is a SHA-256 of both files, read once and parsed from the same byt… | RESTATES_CODE_DELETE |
| 1573 | Repo trust | - **Worktrees** share their repo's trust while their .faro files match the main … | RESTATES_CODE_DELETE |
| 1575 | Repo trust | Who may run a check: | RESTATES_CODE_DELETE |
| 1593 | The project check | First found wins. | RESTATES_CODE_DELETE |
| 1608 | The project check | Placeholder and watch scripts are skipped, a bare vitest gets --run, and the pac… | RESTATES_CODE_DELETE |
| 1633 | Worktree setup | Worktree cleanup in Faro's settings calls a worktree safe only with no changes, … | RESTATES_CODE_DELETE |
| 1658 | Verify and Commit | **Critic** routes one reviewer as review work away from the lead's vendor and st… | RESTATES_CODE_DELETE |
| 1680 | Evidence under an answer | The card is written after the answer and kept on the agent, so Mission, the inbo… | RESTATES_CODE_DELETE |
| 1686 | Proving a change | Throwaway copies that test the tests, the coverage, the build and the speed. | RESTATES_CODE_DELETE |
| 1709 | Tests for this change | A path built while a test runs, or code reached through another program, isn't s… | RESTATES_CODE_DELETE |
| 1713 | Proof lab | A test the agent wrote only proves something if it fails without the change. The… | IRREDUCIBLE_JUDGMENT_KEEP |
| 1740 | Proof lab | **Which turn broke it** has the same shape over time: it runs the check on the s… | RESTATES_CODE_DELETE |
| 1742 | Proof lab | The lab runs the check you see in the Checks tab when you tap; on its own (Prove… | RESTATES_CODE_DELETE |
| 1746 | Do the tests bite? | Passing tests prove little if they'd pass with the code broken too. On your tap,… | IRREDUCIBLE_JUDGMENT_KEEP |
| 1771 | Do the tests bite? | "The tests bite" when every fault was caught, "Some slipped through" or "The tes… | RESTATES_CODE_DELETE |
| 1794 | Lines no test ran | A line the report doesn't list is "not measured", which says nothing about the t… | RESTATES_CODE_DELETE |
| 1817 | New problems | Both copies use your current dependency folders, so a dependency the branch upgr… | RESTATES_CODE_DELETE |
| 1845 | Does it start? | The app runs as it does when you start it, so it may reach its database or the n… | RESTATES_CODE_DELETE |
| 1868 | Build size | Both builds share your dependency folders, so build times are rough. A monorepo … | RESTATES_CODE_DELETE |
| 1896 | Faster or slower | The timings come from your computer while other things run, so a busy machine sa… | RESTATES_CODE_DELETE |
| 1902 | Safety before merge | Reads of the diff, with no model, before anything merges. | RESTATES_CODE_DELETE |
| 1924 | Safety checks | Only a secret, hidden characters and a lookalike package hold; a dependency that… | IRREDUCIBLE_JUDGMENT_KEEP |
| 1946 | Data at risk | It reads what the branch writes; running a destructive command is What it runs's… | RESTATES_CODE_DELETE |
| 1968 | Breaking for clients | A client breaks when a request value it sends is removed or a response value it … | IRREDUCIBLE_JUDGMENT_KEEP |
| 1991 | Callers not updated | The search is by name, so a method of the same name elsewhere can show up; a com… | RESTATES_CODE_DELETE |
| 2014 | Handle with care | A fix is a commit whose subject says so (fix, bug, hotfix, regression, revert, c… | RESTATES_CODE_DELETE |
| 2039 | House checks | A pattern that could backtrack for ever is refused, lines are cut at 2,000 chara… | RESTATES_CODE_DELETE |
| 2061 | Written twice | The index is built in small steps that give the daemon back, and kept in memory … | RESTATES_CODE_DELETE |
| 2085 | Settings the change needs | Only the kinds of places a repo uses are listed: a repo with no compose file get… | RESTATES_CODE_DELETE |
| 2091 | Review and pull requests | From a reviewed branch to a pull request someone looks after. | RESTATES_CODE_DELETE |
| 2111 | Guided review | It is read per branch head, so a review of an old head says "The branch changed … | RESTATES_CODE_DELETE |
| 2140 | Approve for me | The judge is the same Gemini Decision 1 that can name a task's kind, not an agen… | RESTATES_CODE_DELETE |
| 2163 | Split into a stack | The pieces are made from commits: uncommitted files are left out, and the card s… | RESTATES_CODE_DELETE |
| 2167 | Checked by Faro | A pull request's description is the agent's word for how it was tested. Faro add… | IRREDUCIBLE_JUDGMENT_KEEP |
| 2187 | Checked by Faro | The lines: the check on these exact files, whether the tests are proven, whether… | RESTATES_CODE_DELETE |
| 2218 | Look after this PR | The timer only wakes the thread when a check has failed or a comment is open and… | RESTATES_CODE_DELETE |
| 2220 | Look after this PR | **Merge**, by hand: | RESTATES_CODE_DELETE |
| 2235 | Look after this PR | A reason you give for keeping a skipped test (or a secret, hidden characters or … | RESTATES_CODE_DELETE |
| 2262 | Pins | A pin is a place on the picture, as a fraction of its width and height, so it me… | RESTATES_CODE_DELETE |
| 2268 | Recovery and automation | Undo, a fresh start, and work that runs on its own. | RESTATES_CODE_DELETE |
| 2289 | Turn guard and Rewind | The same checkpoint backs Restore and Branch from here for any of the last ten t… | RESTATES_CODE_DELETE |
| 2347 | Scheduled agents | A start that fails is tried again every 10 minutes. The folder must already be a… | RESTATES_CODE_DELETE |
| 2374 | Someday and spare quota | Run now skips the quota rules and the daily count; it is your tap. Every source … | RESTATES_CODE_DELETE |
| 2396 | Look | The painted backdrop and its effects. | RESTATES_CODE_DELETE |
| 2412 | Effects on Auto | Settings → Appearance names the reason Auto chose Lite. Full and Lite, picked by… | RESTATES_CODE_DELETE |

### CHANGELOG.md, bench/flows/README.md, bench/flows/CONTRACT.md

Not pruned. CHANGELOG (39 version sections) is a dated record, not a description of the current code, and `tests/version.test.mjs` reads its top section. The two bench docs are the bench's runbook and module contract (VPS sync, arms, the flow module and `ctx` shapes); the contract half restates `bench/flows/lib.mjs` and `run.mjs` and could become a test, which belongs to the bench's owner.

## 5. Runtime prompts

Classified, not edited: `server/` is outside this change. Every line here is paid on every turn of every agent that gets it, so the KEEP lines are the ones to ablate blind (run the flow bench with and without the line, judge without knowing which arm is which). The token ceilings in arch-lint stop any of them from growing unnoticed.

### `DISCIPLINE` (`server/roles.ts`, every agent)

| Line | Class |
|---|---|
| Restate the goal; smallest change; touch nothing else | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate |
| Pick the check first; stop once it passes, no stress scripts or extra seeds | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate (overlaps `mainNote`'s stop rule) |
| Prototype to settle a doubt, ask on taste; ask before push/delete/publish/migrate/pay | IRREDUCIBLE_JUDGMENT_KEEP |
| Fix root causes; after two failed fixes test the shared premise | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate |
| Don't claim without running; tag claims; a subagent's report is a claim | IRREDUCIBLE_JUDGMENT_KEEP |
| Say when the user is wrong; lessons in the strongest layer (type, test, lint, script) | IRREDUCIBLE_JUDGMENT_KEEP |
| In large files search first | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate (models already do it) |
| «A) …» choice lines, «Assumes: …» | IRREDUCIBLE_JUDGMENT_KEEP (one-tap answers parse them; `Assumes:` lines are not shown anywhere yet, per the old known-limits list: ablation candidate) |
| «Not covered», «Sure/Unsure/Guessing» endings | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate (costs output tokens on every answer) |
| Reply in the user's language; end with «Next: …» | IRREDUCIBLE_JUDGMENT_KEEP (the finish push reads Next) |

`DISCIPLINE_LITE`, `FASTLANE_NOTE`: IRREDUCIBLE_JUDGMENT_KEEP (short forms that exist to save tokens).

### `mainNote` (`server/plugin/notes.ts`, the lead)

| Line | Class |
|---|---|
| Header, "you lead, other models execute" | IRREDUCIBLE_JUDGMENT_KEEP |
| Workhorses line (interpolated names) | IRREDUCIBLE_JUDGMENT_KEEP (data the agent can't see otherwise) |
| Two tracks / checks track brief (two variants) | IRREDUCIBLE_JUDGMENT_KEEP, the largest ablation candidate (~200 tokens); the 1.22 bench is its evidence |
| Its checks are the test suite; don't write stress runs | IRREDUCIBLE_JUDGMENT_KEEP |
| When checks and code disagree, decide from the spec | IRREDUCIBLE_JUDGMENT_KEEP |
| Review delegate after the checks pass, what to look at, three-minute grace | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate (~110 tokens) |
| What to delegate vs. keep | IRREDUCIBLE_JUDGMENT_KEEP |
| `faro_result` waits up to `TOOL_WAIT_MAX_S` | RESTATES_CODE (interpolated from the constant, so it can't drift; the tool description says it too: ablation candidate) |
| Briefs stand alone; you own what comes back | IRREDUCIBLE_JUDGMENT_KEEP |
| Stuck after two tries: read-only delegate | IRREDUCIBLE_JUDGMENT_KEEP |
| `faro_inspect` batching "(up to 6)" | RESTATES_CODE (hardcoded copy of `INSPECT_MAX_OPS`; the tool's description interpolates it: candidate to drop or interpolate) |
| Use a known standard algorithm | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate |
| Stop rule; delete placeholder tests | IRREDUCIBLE_JUDGMENT_KEEP |
| Load a design skill for UI | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate |
| Reviews go to another vendor; set `model` only with a reason | RESTATES_CODE (the router does it; the `model` field's description says it): candidate |
| `faro_council` is costly | RESTATES_CODE (the tool description says it): candidate |
| Claim files first, check the board | IRREDUCIBLE_JUDGMENT_KEEP |

### `ORCHESTRATOR_NOTE`, `SOLO_NOTE` (`server/plugin/notes.ts`)

| Line | Class |
|---|---|
| Your tokens are the dear ones | IRREDUCIBLE_JUDGMENT_KEEP |
| Ideas from a free model first | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate |
| Gate (loop 1), Strikes (loop 2) with `attempt: 2/3` | IRREDUCIBLE_JUDGMENT_KEEP (the escalation itself is code; the agent must ask for it) |
| Cross-lab review over ~150 lines | IRREDUCIBLE_JUDGMENT_KEEP |
| Rules (loop 3) via `faro_note` | IRREDUCIBLE_JUDGMENT_KEEP |
| Ship a verified diff | IRREDUCIBLE_JUDGMENT_KEEP, ablation candidate (repeats DISCIPLINE) |
| `SOLO_NOTE` | IRREDUCIBLE_JUDGMENT_KEEP |

### `WORKER_NOTE`, `RESULT_BLOCK_HELP` (subagents)

Do it yourself, verify with real commands, claim files, short search answers, report shape: IRREDUCIBLE_JUDGMENT_KEEP. The result block's JSON shape: RESTATES_CODE, but the agent must emit it and the parser in `shared/worker.ts` reads it, so it stays.

### `ROLE_PROMPTS` (`server/roles.ts`)

Captain, Critic, arena candidate, swarm worker, Judge, council seat and chair: IRREDUCIBLE_JUDGMENT_KEEP. Each is the role's whole contract (what it may touch, what counts as evidence, the reply format Faro parses). Ablation candidates: Captain steps 3 and 5 (the ledger and status words duplicate what `faro_result` reports).

### `server/fleet.ts`

`checksBrief`: IRREDUCIBLE_JUDGMENT_KEEP (the spec-only checks writer's whole brief; the `>>>` neutralizing and secret masking are code). Tool descriptions for `faro_route`, `faro_delegate`, `faro_result`, `faro_council`: IRREDUCIBLE_JUDGMENT_KEEP (the model reads them to pick a tool); limits inside them are interpolated from constants.

## 6. After the ablation

A blinded 9-replicate ablation ([ABLATION-SCORECARD.md](ABLATION-SCORECARD.md)) found the full prose 5.5 points
worse (median 88.0 vs 93.5) and no run opening any `docs/*.md` or `README.md`. Under the pre-registered rule,
the five docs opened in 0/9 runs and read by no test were deleted, and the rest were slimmed. LF bytes:

| File | Before audit | After audit (section 2) | After ablation | Fate |
|---|---:|---:|---:|---|
| `README.md` | 12,893 | 11,079 | 6,332 | slimmed; keeps `**v1.23.0**` (`tests/version.test.mjs`) |
| `OVERVIEW.md` | 9,010 | 2,745 | 421 | slimmed to the plugin summary |
| `docs/README.md` | 821 | 868 | 520 | index of the docs that remain |
| `docs/ARCHITECTURE.md` | 21,762 | 3,575 | 0 | deleted (rules live in `tests/arch-lint.test.mjs`) |
| `docs/DEVELOPMENT.md` | 2,877 | 1,932 | 0 | deleted |
| `docs/FEATURES.md` | 119,160 | 10,184 | 0 | deleted |
| `docs/FLOWS.md` | 132,319 | 106,137 | 106,137 | kept unchanged (`tests/flowbench-*.test.mjs`) |
| `docs/OPERATIONS.md` | 14,537 | 5,776 | 276 | stub; keeps `--ref v1.23.0` (`tests/version.test.mjs`) |
| `docs/PRIVACY.md` | 8,082 | 3,023 | 0 | deleted |
| `docs/REFERENCE.md` | 74,410 | 2,969 | 0 | deleted |
| **Total** | **395,871** | **148,288** | **113,686** | **71 % cut overall; 23 % more than section 2** |
| Total without `docs/FLOWS.md` | 263,552 | 42,151 | 7,549 | 97 % cut overall |

Added since section 2, and not counted above: `docs/INVARIANTS.md` (13,780) and `docs/ABLATION-SCORECARD.md` (7,183).
The ablation's recurring failure modes that apply to this repo became lints, not prose: AST `setInterval` unref
tracking for `const`, `let` and assigned timers, and a ban on TypeScript parameter properties.

# Faro reference

Everything Faro registers, stores and exposes. What each feature does: [Features](FEATURES.md). How each one runs: [Flows](FLOWS.md).

- [Start here](#start-here): the settings you'll touch first, per device, per repo
- [Settings](#settings)
- [Agent tools](#agent-tools)
- [Notifications](#notifications)
- [Hooks](#hooks)
- [RPCs](#rpcs)
- [Client contributions](#client-contributions)
- [Chat cards](#chat-cards)
- [Agent metadata](#agent-metadata)
- [Files Faro writes](#files-faro-writes)
- [Composer templates and steers](#composer-templates-and-steers)
- [Task kinds and tiers](#task-kinds-and-tiers)

---

## Start here

The settings you'll touch first. Every setting is listed under [Settings](#settings) below.

| Setting | Default | |
|---|---|---|
| Notify when needed | on | Permissions, plans, questions (mid-turn or at the end of a turn), failures and quota limits push. |
| Notify when an agent finishes | on | The finish push: summary and next step. A turn that ends on a question follows Notify when needed. |
| Digest | every 3 hours | Off, 1, 3, 6 or 12 hours. |
| Quiet at night | on | 22:00 to 08:00 in your time zone: no digest, no finish pushes. |
| Notify when threads finish | on | One push per group, plus council and arena results. |
| Calm pushes | on | Finishes grouped over ~12 s; nothing goes to your phone while a Faro window has you. |
| Quiet | off | Only urgent and critical break through; the rest wait in the inbox. |
| Hold while I type or review | on | Notices wait for your next pause. Critical ones don't. |
| Send to phone | when I'm away | Or always, or never. Passive notices never push. |
| Pretend I'm away | off | Treat every window as away, to try phone notices from a desk. |
| Don't ask about files a thread created | on | Edits and deletes of the thread's own files are allowed for you. A recursive delete still asks. |
| Levels | see [Levels](FEATURES.md#levels) | Where each kind of notice starts. Destructive commands stay critical. |
| Turn guard | on | Checkpoints for Rewind, Restore and Branch; cards for loops, stuck threads and overlapping edits. |
| Auto by default | on | Faro picks the model on Home. |
| Strategy | balanced | Or quality, or saver. |
| Minimum reserve | 10% | Below it a subscription drops to the bottom. |
| Delegation tools | on | `faro_delegate` and friends for the main agent. |
| Faro discipline | on | Working rules for every agent. |
| Full access by default | off | New agents skip permission prompts. Judges, councils and critics always ask. |
| Archive idle workspaces | off | Plain folders idle for 3 days. |
| Resume after quota reset | off | Sends "continue" a minute after the window resets. |
| Theme | Sunset | Sixteen paintings, each light and dark. |
| Background | Dots | Or the painting itself, soft colour fields, or plain. |
| Hand off on quota | ask me | Or subagents only, or every agent: continue on another vendor at once. |
| Commit with | fast model | Or the main agent. |
| Restart fresh writes | the agent | Or a fast model, from the last messages and the diff. |
| Seconds a steer waits before it is sent | 3 | 0 sends at once; up to 10. Settings → Composer. |
| Offer an answer's commands | on | A Run card under answers that contain shell commands. Nothing runs until you tap. |
| After you answer, open the next one | off | Opens the next agent that waits on you, with a few seconds to stay. |
| While it asks | Wait for me | Or Keep going: the agent states a default and works on. Never before a push, merge, delete, migration or paid API. |
| Use the default after | 5 min | 2 minutes, 5 minutes or never. Only with Keep going. |
| Critic before Auto-Run | off | Another vendor reads the plan first, and an open risk holds the run. Starts a helper agent. |
| Build plans in parallel | off | Or 2 or 3 at once, each step in its own worktree. Starts only when you tap it. |
| Evidence under answers | on | What ran after an answer that changed files, and whether it proves the work. |
| Allow Approve for me | off | Lets you switch it on per thread. Sends the command text, secrets masked, to the decision model. |
| Transcript | Everything | Or Hide passing steps, or Zen. |
| Cost of each answer | On hover | Or always, or never. |
| Suggest the next prompt | on | The agent's Next line as a pill above the composer. |
| A clock on the live step | on | "No output for 1:05" with a Nudge, after a minute of silence. |
| Log model changes | on | A line in the chat when the model or account behind a thread changes. |
| When a vendor is down | Off | Or Retry (6 tries) or Hand off at once. |
| Other accounts first | Ask me | Or On their own, or Never. Only for accounts you named. |
| Paid credits | Ask first | Or Never, or Allowed. Never spent without your tap unless Allowed. |

### Per device

On each device, not each host: **Sounds** (Chime, Knock or Off when it needs you; Bell, Drop or Off when it finishes; and a timed mute), **Also while Paseo has focus** (off), **Status companion** (When needed), **Motion** (Full), **Hold the list while you read** (on), **Offer to hold new tasks** (600 lines), and under Mission Control **A line on each card** (Live), **Look on hover** (on) and **Blocked first** (on). The **Chime** switch under Alerts is also per device, and sounds need it on.

### Long work

Under Long work, **Mission contract** decides whether Home's handshake starts on (Never, Always, or Over 30 min for a long brief), and **Check milestones with another vendor** and **Stop when it drifts** set the contract sheet's two toggles when it opens.

### Per repo: `.faro/config.json`

Once you trust a repo in the Overview panel, its `.faro/config.json` can set these. Every field is optional, and a malformed file is ignored.

| Key | Since | What it sets |
|---|---|---|
| `check` | — | The project check: the command that says done. |
| `fullCheck` | — | The fuller check to run before a pull request, when `check` is the quick one. |
| `rules` | — | Added to the instructions of agents working there, up to 20. |
| `route` | — | `overrides` and `workhorses` for the router. |
| `snippets` | — | Snippets for Tools. |
| `worktree` | 1.7 | Files to copy, setup and teardown commands, ports. |
| `hooks` | 1.7 | Commands and a webhook on events such as a failed Verify. |
| `preview` | 1.7 | The preview URL and a screenshot command. |
| `coverage` | 1.15 | `{ "command": "npx --no-install vitest run --coverage", "report": "coverage/lcov.info" }`, the report relative to the folder. |
| `problems` | 1.16 | Up to four type checker or linter commands. |
| `boot` | 1.16 | `{ "command": "pnpm dev", "url": "http://localhost:$PORT/", "ready": "ready in", "seconds": 60, "paths": ["/", "/api/health"] }`. Only `command` is required; loopback addresses only. |
| `size` | 1.17 | `{ "command": "pnpm build", "dirs": ["dist"] }`. |
| `checks` | 1.17 | Up to 20 `{ "name", "pattern", "paths", "exclude", "message", "flags" }`, each a safe pattern of at most 200 characters. |
| `bench` | 1.18 | `{ "command": "pnpm bench", "rounds": 5, "minChange": 5 }`. Only `command` is required. |

```json
{
  "check": "pnpm test",
  "worktree": { "copyFiles": [".env.local"], "setup": "pnpm install", "teardown": "docker compose down", "ports": true },
  "hooks": { "onVerifyFail": "notify-send \"Faro\" \"$FARO_TITLE\"", "webhook": "https://discord.com/api/webhooks/…" },
  "preview": { "url": "http://localhost:{port}/", "capture": "npx playwright screenshot {url} {out}" }
}
```

A worktree shares its repo's trust while its `.faro` files are the same as the main checkout's (or it has none and reads the main checkout's), so a fresh worktree doesn't need trusting again; an edit in the worktree asks again. A check Faro detected itself (`package.json`, Makefile…) runs on its own (subagent results, Auto-Run, Arena, Schedules) when the repo's `.faro` files are trusted, or after you allow that command once for the repo. Copied paths must stay inside the repo; commands are one line each, and the trust card shows each one as it will run. A command that isn't one line of at most 400 characters without backticks is refused, never cut: it doesn't run, and Doctor names it.

---

## Settings

Stored per host (`faro`, scope `host`), so every device connected to a daemon shares them. Edit them in **Settings → Plugins → Faro**.

### Notifications

| Key | Default | Meaning |
|---|---|---|
| `notifyNeedsYou` | `true` | Push when an agent asks for permission or a question (mid-turn, or a turn that ends on one), or when a top-level turn fails or hits a quota limit. |
| `notifyDone` | `true` | Push the summary when a top-level agent finishes a turn. Not while you're looking at it. A turn that ends on a question follows `notifyNeedsYou`. |
| `notifySwarmDone` | `true` | One push when every thread a captain dispatched has finished. |
| `calmPush` | `true` | Finishes wait ~12 s and go out as one push; nothing goes to the phone while a Faro window has you (focused and touched in the last 2 minutes). Off: pushes go out even while you look, as before levels. |
| `quiet` | `false` | Quiet: only urgent and critical notices break through; passive and active wait in the inbox. |
| `holdWhileBusy` | `true` | While you type or work through the inbox, notices wait for your next pause and arrive as one line. Critical ones don't wait. |
| `phoneMode` | `"away"` | When notices go to your phone: `away` (no Faro window has you), `always` or `never`. Passive notices never do. |
| `pretendAway` | `false` | Treat every window as away, to try phone notices from a desk. |
| `allowOwnFiles` | `true` | Don't ask before a thread edits or removes files it created itself, inside its project. A recursive delete still asks. |
| `levelDefaults` | `{}` | Your starting level per kind of notice (`permission`, `plan`, `question`, `failure`, `limit`, `finished`): `passive`, `active` or `urgent`. `destructive` is always critical. |
| `levelRules` | `[]` | Corrections made on a card: `{ type, project, name?, level, at }`, at most 60. They win over `levelDefaults`. |
| `allowRules` | `[]` | Always rules: `{ project, name?, pattern, at }`, at most 100. `pattern` is an exact command or a prefix ending in ` *`, with secrets masked. Never covers a destructive command or one on several lines; a broad one never covers a chain (`&&`, `||`, `;`, `|`, a lone `&`), redirect or substitution. |
| `guardTurns` | `true` | A silent `git stash create` checkpoint before each top-level turn (Rewind turn in the Overview panel), and cards for loops, stuck threads and overlapping edits. |
| `notifyPace` | `true` | One push per window when a subscription will run dry before it resets (under half left). |
| `digestHours` | `3` | A roll-up push at most every N hours, only when it changed. `0` turns it off. 0–24. |
| `digestQuiet` | `true` | Quiet at night: from 22:00 to 08:00 no digest, and finishes, thread groups, arenas and council decisions wait for the morning digest. Questions, permissions and failures still push. |
| `timeZone` | `""` | Your IANA time zone, filled in by the first device that opens Faro. Empty means the server's. |
| `pushLanguage` | `"en"` | Language of Faro's own pushes: `en` or `es`. Set with the interface language in Settings → Appearance; agents' text inside a push stays as written. |

### Routing

| Key | Default | Meaning |
|---|---|---|
| `autoRoute` | `true` | Home starts on Auto: Faro picks provider, model and effort per task. |
| `routeStrategy` | `"balanced"` | `quality` shifts every task one tier up, `saver` one tier down. Never past max (Opus, Sol): ultra models bill extra. |
| `routeReserve` | `10` | Skip a subscription when its tightest window has less than this % left. 0–50. |
| `routeOverrides` | `{}` | A lane (`provider` or `provider/model`) pinned per task kind. Ultra lanes (Fable, Astra) need the exact `provider/model`. |
| `routeTools` | `true` | Give agents `faro_route`, `faro_delegate`, `faro_result` and `faro_council`. |
| `routeWorkhorses` | `["opencode/opencode-go/deepseek-*-flash@max", "opencode/opencode/deepseek-*-flash-free@max", "antigravity*/*hydrogen*", "claude/claude-sonnet-*"]` | Globs over lane keys for the models that take build, explore and quick jobs. `@effort` makes that workhorse always run at that effort, when the model offers it. |
| `routeOpencode` | `"deepseek-go"` | OpenCode lanes the router may use: DeepSeek on Go only, all of Go (`go`), or Zen too (`all`, billed per use). |
| `routeSpend` | `"cheap"` | What OpenCode may cost, as a hard rule over every route, pin and ask: `free` ($0 models only), `cheap` (those plus models at most $0.20 in / $0.70 out per million tokens: DeepSeek, Hy4, MiMo, GLM, Qwen and MiniMax Flash, GPT-6 Luna, Haiku) or `any`. A model the price table doesn't know counts as expensive. Subscriptions (Claude, Codex, Antigravity) are not affected. |
| `routeBlocked` | `[]` | Up to 16 globs over lane keys Faro never routes to, not even when an agent asks for the model or a kind pins it: `claude*` keeps every delegated thread off Claude, `*fable*` off Fable. The settings lists hide them too. Your own manual picks are not affected. |
| `autoChecks` | `false` | Checks from the start: when a main agent's first build, debug or UI turn begins (within 3 minutes of its creation), Faro itself starts a subagent that writes the checks from the spec alone, on the best lane for the job and another vendor than the lead when one is free. The lead collects it with `faro_result` (`agent: "checks"`). A track the lead never collected is stopped when the lead's turn completes. If the lead asks for it after 6 minutes and the writer is still running, Faro stops it and tells the lead to write one suite itself. Needs `routeTools`. |
| `routeDecider` | `"off"` | Who settles the task kind when the keyword rules are unsure: rules only (`off`), or Gemini Decision 1 through OpenCode Go (`go`) or Google (`gemini`), which receive the task text. |
| `harvest` | `false` | Use quota that would expire: start the oldest Someday task when a plan's window is about to reset with plenty left. |
| `harvestMinLeft` | `30` | Least share (%) left in that window. 10–90. |
| `harvestMinutes` | `90` | How close to its reset the window must be, in minutes. 15–240. |
| `harvestDaily` | `6` | Runs Faro starts by itself in 24 hours. 1–20. Run now isn't counted. |
| `learnRouting` | `true` | Learn from outcomes: Auto nudges a model up or down (±2 points at most) by how its turns of a kind went for you. Needs six turns of that kind. |
| `autoResume` | `false` | When an agent hits a quota limit, send "continue" once the window resets. |
| `autoHandoff` | `"off"` | Unattended: when an agent runs out of quota, hand it to another vendor with quota at once instead of waiting for a click or the reset. `subagents` does it only for delegated threads and other child agents, `all` for every agent. Council seats, judges and pinned threads never move. |
| `otherAccounts` | `"ask"` | When a thread runs out and another login of the same plan has quota: `ask` offers it on the card, `own` moves on its own, `never`. Council seats and pinned threads never move on their own. |
| `paidCredits` | `"ask"` | Paid credits (an API login): `ask` confirms on the card first, `never` doesn't offer them, `allowed` lets an unattended hand-off use them as a last resort. |
| `accounts` | `[]` | Logins you named, up to 12: `{ provider, name, kind }`, a provider on this host (such as `claude-work` beside `claude`), what to call it, and whether it draws on a `plan` or on paid `credits`. Names and provider ids only: Faro never reads a key. |
| `outage` | `"off"` | When a vendor's API is down or overloaded: `retry` waits and tries again (10 s, 20 s, 40 s, up to 6 tries, then it asks you), `handoff` continues on another vendor at once, `off` only shows a card with the buttons. A try sends "continue" to the agent, so it's off by default. |
| `logSwitches` | `true` | A line in the chat when the model or account of a thread changes: from, to, why, and what it costs to read the context again. |

### Agents

| Key | Default | Meaning |
|---|---|---|
| `discipline` | `true` | Append Faro's working rules to every agent. |
| `autoJudge` | `true` | When every model in an arena finishes, start a read-only judge from another vendor. |
| `bypassByDefault` | `false` | New agents without an explicit mode start in full access (Claude `bypassPermissions`, Codex `full-access`, OpenCode `build`). Claude's `default` (Always Ask) counts as no mode, since it's what Paseo sends when nothing was picked. Judges, council seats and critics never get full access: they start in Claude `default`, Codex `auto`, OpenCode `plan`. |
| `claudeCompactAt` | `400` | Claude Code compacts at this many thousand tokens. `0` keeps its default. A Haiku session compacts at 90 at most, under its 100K price line. |
| `claudeReadCap` | `10` | Largest single Read for Claude Code, in thousands of tokens. `0` keeps its default (25). |
| `claudeShortCache` | `true` | Claude threads that run unattended (delegated work, swarm workers, Claude Code's in-process subagents) use the 5-minute prompt cache instead of the subscriber hour: writing it costs 1.25× input instead of 2×. The lead keeps the hour, which pays off when a person pauses. A `CLAUDE_CODE_PROMPT_CACHE_TTL` or `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` in the daemon's environment wins. |
| `verifyResults` | `true` | Check a subagent's `faro-result` block against git and the project check before the parent reads it. |
| `turnBudget` | `0` | One push when an agent passes this many turns (`0` = off). |
| `ruleOfTwo` | `"guard"` | Rule of Two: the request that would complete untrusted content, a secret and a way to send data out is answered for nobody and needs a hold; in full access, a turn that completed them sends a critical notice. `off` tracks nothing. |
| `contextTool` | `true` | Agents that work in a project get `faro_context` (with `routeTools` on). |
| `memory` | `true` | Project memory: keep what each finished turn asked and found in `~/.paseo/faro-memory.jsonl`, and give the lead and its threads `faro_recall` and `faro_note`. Off records nothing more; what's stored stays until you forget it. |
| `radar` | `true` | Collision radar: compare the workspaces of a repo, and the default branch, with `git merge-tree` (git 2.38+), locally. |
| `radarTogether` | `false` | Breaks together: after the radar re-reads a workspace, a pair that merges cleanly gets its merge built in a throwaway copy and the project check run on it, once per pair of states, one pair at a time, only where the repo's check may run on its own. |
| `profile` | `true` | Where the time went: split each completed turn's time by kind (checks, commands, reading, editing, web, subagents, waiting for you, thinking), name its time sinks, and keep the last 200 per project in `~/.paseo/faro-profile.json`. |
| `breakingTool` | `true` | Agents that work in a git project get `faro_contract_changes`. The Changes tab's Breaking for clients doesn't depend on it. |
| `twiceTool` | `true` | Agents that work in a git project get `faro_similar_code`. The Changes tab's Written twice doesn't depend on it. |
| `envsLocalNames` | `true` | Settings the change needs: for a new environment variable with no default in code, say whether your local `.env`, `.env.local` or `.env.development(.local)` sets it. Names only; values are dropped as they're read. Off reads none of those files. |
| `stackCard` | `true` | Split into a stack: on a branch over 600 changed lines or 20 files, the Changes tab plans a stack of small branches. Checking and making them are taps; nothing is pushed. Off hides the card. |
| `houseChecks` | `true` | Run the trusted `checks` from `.faro/config.json` on the branch's added lines, give agents one line naming them, and keep your review notes to suggest new rules. Off: none of it. |
| `affectedTool` | `true` | Agents that work in a git project get `faro_affected`. The Checks tab's Tests for this change doesn't depend on it. |
| `fragileNote` | `true` | Agents that open in a git project get one line naming the files its history says break often. The Changes tab's Handle with care doesn't depend on it. |
| `rippleTool` | `true` | Agents that work in a project get `faro_ripple`. The Changes tab's Callers not updated doesn't depend on it. |
| `provenance` | `true` | Record which thread made each commit (`~/.paseo/faro-provenance.jsonl`) and give agents that work in a project `faro_why`. |
| `provenanceNotes` | `false` | Also write a short note on each such commit under `refs/notes/faro` (local; Faro never pushes it). |
| `prEvidence` | `true` | Open PR (and a mission's draft PR) ends the description with "Checked by Faro". Off sends the old prompt. |
| `eta` | `true` | "Usually about 6 min" on working cards, from the turns like it that finished before. |
| `radarTell` | `"off"` | When two branches will conflict: `off` (the Tell both button is yours) or `tell` (each lead agent gets one note when the conflict appears; it wakes the agent). |
| `evidenceCards` | `true` | Under each final answer that changed files, a card says what actually ran (checks, screenshots) and whether it proves the work. Verified appears only for a check that passed after the last edit. |
| `approveForMe` | `false` | Lets you turn on Approve for me for a thread: a decision model answers its routine permission requests, blocks risky ones and leaves the rest to you. It sends the command text (secrets masked) to that model, so it's off by default; it needs the decision model in Routing and pauses after three blocks in a row. |
| `commitWith` | `"fast"` | Who commits from the Overview panel: `fast`, a short-lived fast model that sees only the diff, or `lead`, the main agent. |
| `restartDistill` | `"agent"` | Who writes the progress file on Restart fresh: the `agent` itself, or a `fast` model from its last messages and the diff. |
| `contractWhen` | `"never"` | When Home offers a mission contract before long work: `long` (when it looks over 30 minutes), `always` or `never`. You confirm before it starts. |
| `checkMilestones` | `true` | A checker from another vendor reads each milestone against the contract. Only for missions with a contract. |
| `stopOnDrift` | `true` | A mission that leaves its contract pauses and asks. Only for missions with a contract. |
| `askMode` | `"wait"` | While an agent asks: `wait` for you, or `go`, which has it state a default and keep working, and gives it `faro_ask`. |
| `askDefaultAfter` | `5` | With `askMode` on `go`, the stated defaults stand after this many minutes (`0` = never). 0–30. Never before push, merge, delete, migrations or paid APIs. |

### Workbench

| Key | Default | Meaning |
|---|---|---|
| `autorunRetries` | `2` | Auto-Run: new agents per plan task after the first fails the check. 0–5. |
| `prWatchMax` | `3` | Watch until green: CI fixes before Faro stops and pushes. 1–5. |
| `editor` | `"vscode"` | Open in editor: `vscode`, `cursor`, `windsurf`, `zed` or `none`. |
| `visualChecks` | `true` | Before/after screenshots of UI turns when the repo has a `preview` config. |
| `webhookUrl` | `""` | POSTed a JSON note on finishes, failed checks, council and arena results and quota limits; a repo's own `hooks.webhook` wins. |
| `labMutants` | `6` | Do the tests bite?: how many small faults to try, one per added line. 3–12. Only on your tap. |
| `labProve` | `"off"` | `auto`: after a turn that changed tests and code, prove them in throwaway copies, when the repo's check may run on its own. |
| `dataHolds` | `true` | A migration, schema change or reset in the branch that drops, truncates, deletes everything, retypes or renames data holds the merge until you remove it or keep it with a reason. Off: listed, never held. |
| `safetyHolds` | `true` | A secret, hidden characters or a lookalike package in the branch's diff hold the merge until kept with a reason. Off: listed, never held. |
| `schedules` | `[]` | Up to 20 `{ id, name, cwd, prompt, days (0 = Sunday), time "HH:MM", kind, enabled }`. |
| `criticBeforeAutorun` | `false` | Another vendor reads the plan before Auto-Run starts, and an open risk holds the run. It starts a helper agent, so it's off by default. |
| `parallelBuild` | `0` | Build plans in parallel: `0` is off; 2 or 3 is how many agents build at once, each in its own worktree. It starts only when you tap Build in parallel. 0–3. |
| `steerHold` | `3` | Seconds a steer sent from Faro's composer waits before it goes, so you can cancel or edit it. `0` sends at once. 0–10. |
| `runBlocks` | `true` | A card under an answer lists its shell commands with a Run button. It runs only when you tap it. |
| `openNext` | `false` | After you answer a card, open the next agent that waits on you, with a few seconds to stay where you are. |
| `presets` | `[]` | Up to 12 Home launch setups you saved: mode, model or arena line-up, council size and toggles. |
| `snippets` | `[]` | Up to 40 prompts of your own, saved from the composer's Tools sheet: `{ id, label, text, steer }`. A `steer` one goes before the draft. |

### Workspaces

| Key | Default | Meaning |
|---|---|---|
| `autoArchive` | `false` | Archive idle, unpinned plain-folder workspaces. Worktrees are never touched. |
| `archiveAfterDays` | `3` | Days without activity before that. 1–90. |
| `archiveThreadsAfterHours` | `12` | Archive delegated threads quiet this many hours. `0` = never. |
| `chatsDir` | `""` | Folder for quick chats. Empty means `~/Paseo/Chats`. |
| `projectsDir` | `""` | Parent folder for new projects. Empty means `~/Work`. |

### Look

| Key | Default | Meaning |
|---|---|---|
| `chatCards` | `true` | Draw Faro's chat cards: threads, plans, compaction, choices. |
| `chromePolish` | `true` | Restyle the desktop chat, composer and chrome: floating composer, tinted bubbles, calmer prose, quiet tool rows. |
| `backdrop` | `"dots"` | Behind the app: the theme's painting as `dots`, the `painting` itself under glass, soft colour `fields` from it, or `plain`. |
| `glass` | `"medium"` | How much of the painting shows through: `high`, `medium`, `low`. |
| `atmosphere` | `"vivid"` | Colour fields when the backdrop is `fields`: `off`, `soft`, `vivid`. |
| `grain` | `true` | Film grain over painted themes. |
| `wallpaperPath` | `""` | Your own PNG, JPEG or WebP instead of the theme's painting (up to 8 MB). |
| `wallpaperOpacity` | `0.06` | Opacity of that image. 0.02–0.4. |
| `dim` | `0.08` | Darkens the backdrop so text stays calm. 0–0.8, a third of it in light themes. |
| `fineScreen` | `true` | A fine screen of dots over the painting and the colour fields. Greyed out with the `dots` and `plain` backdrops. |
| `effects` | `"auto"` | `light` drops blur, grain and looping motion; `full` keeps them; `auto` picks `light` on a modest machine. |
| `listBy` | `"time"` | The sidebar's threads by `time` (Today, Yesterday, Earlier) or by `project`. |
| `dense` | `true` | A dense sidebar: one line per thread, no preview. |
| `intro` | `true` | The wordmark intro when the app opens. |
| `lookVersion` | `0` | Which look release last moved these settings on. Faro sets it: below 2, the first open changes a `painting` backdrop to `dots` and sets it to 2. |
| `density` | `"full"` | The transcript: `full` shows every step, `quiet` only the steps that failed, `zen` your message and the answer plus failures. Approvals and errors always show. |
| `costShow` | `"hover"` | Tokens, price and speed under each answer: `hover` (when you point at it), `always` or `never`. The price is the provider's own figure, so some models show none. |
| `suggestNext` | `true` | The agent's own "Next:" line offered as your next message. |
| `stallClock` | `true` | A clock on a working thread that says "No output for 1:05", with a Nudge. |

### Per device

Stored on each device (`faro-device`, scope `device`).

| Key | Default | Meaning |
|---|---|---|
| `collapsed` | `[]` | Collapsed sidebar groups. |
| `missionLayout` | `"board"` | Mission Control as columns (`board`), a `list`, the agent `tree`, or the `graph` of who messaged whom (replayable, copied as Mermaid). |
| `language` | `"en"` | Faro's interface language: `en` or `es`. Agents' text is never translated. |
| `chime` | `false` | A soft tone when an agent asks or finishes while Paseo isn't focused. Quiet at night with Quiet at night; at most one per 12 s with Calm pushes. |
| `settingsTab` | `"appearance"` | The Settings tab you were on. |
| `sideChrome` | `true` | Faro draws the sidebar's top and foot (web): the Faro menu, New thread, Settings and the quota pill. |

### Attention (per device)

Stored on each device (`faro-attention`, scope `device`). A store written by an older Faro reads its missing keys as these defaults.

| Key | Default | Meaning |
|---|---|---|
| `motion` | `"full"` | `full`: every effect; `calm`: no loops; `reduced`: fades only. |
| `soundNeeds` | `"chime"` | The sound when an agent needs you: `chime`, `knock` or `off`. |
| `soundDone` | `"bell"` | The sound when an agent finishes: `bell`, `drop` or `off`. |
| `soundFocused` | `false` | Sounds also play while Paseo has focus. |
| `soundHere` | `true` | While focused, stay quiet for the thread you are looking at. |
| `muteChoice` | `"off"` | A timed mute: `off`, `1h`, `2h` or until `morning`. |
| `muteUntil` | `0` | When that mute ends (epoch ms); one that ran out reads as off. |
| `holdList` | `true` | Rows stay put while the pointer is over the list; the new order waits behind a pill. |
| `island` | `"needed"` | The status island in the workspace header: `always`, only when something needs you (`needed`), or `off`. |
| `brake` | `600` | Home offers to hold a new task once you owe this many lines of review (0 to 5000; 0 turns it off). |
| `queue` | `[]` | Tasks held until the review load drops (up to 12): the text and Home's setup. |

### Mission Control (per device)

Stored on each device (`faro-mission`, scope `device`).

| Key | Default | Meaning |
|---|---|---|
| `peek` | `true` | Resting on a card shows its live transcript, its ask or its finish without opening it. |
| `blockedFirst` | `true` | Failures, limits and stopped threads go to the top. |
| `line` | `"live"` | A line on each working card saying what it is doing now, read from its stream with no model (`live`), or `off`. |
| `sameFiles` | `false` | Cards that touch the same files are listed above the lanes, with a Coordinate button. |
| `brief` | `true` | The Captain's brief is open (`false`: folded). |

---

## Agent tools

Given to every interactive, top-level agent when `routeTools` is on. Subagents, council members and other workers don't get them, so delegation never nests. `faro_claim` and `faro_board` also go to delegated subagents. They reach the agent through Paseo's MCP injection (`daemon.mcp.injectIntoAgents`).

| Tool | Input | Returns |
|---|---|---|
| `faro_route` | `task`, `kind?`, `avoid?` (vendors), `attempt?` | Ranked lanes with reasons. Advice only. |
| `faro_delegate` | `task` (a self-contained brief), `title?`, `kind?`, `model?` (one word, only with a reason), `avoid?` (vendors), `attempt?` (3+ escalates a tier), `wait?`, `wait_seconds?` (10–1500, used up to 45, default 45) | The subagent's id at once, or with `wait` its state and last answer; still working after 45 s, collect it with `faro_result`. |
| `faro_result` | `agent` (an id, or `"checks"` for the track `autoChecks` started), `wait_seconds?` (0–1500, used up to 45, default 45; 0 only checks) | State and last answer of a subagent, a council, or the checks track. Still working: call again, or do other work first. Claude Code cuts a tool call at about 60 s, so one call never waits longer than 45 s. Finished checks from the track come with the next step: run them, then start the review. |
| `faro_council` | `question`, `members?` (2–4, default 3), `wait?`, `wait_seconds?` (30–1800, used up to 45, default 45) | The chair's id, or with `wait` the decision; past 45 s, collect it with `faro_result`. |
| `faro_claim` | `files` (1–50 paths; a folder ends in `/`), `release?` | What was claimed, and who holds the rest. Advisory; released when a subagent's turn ends, on archive, or after 2 h. |
| `faro_board` | — | Every claim in the folder, with its holder and age. |
| `faro_context` | `paths` (1–8, relative to the project) | Per file: the files that usually change with it (with how often), the tests that likely cover it, its last 3 commits and its commits in 90 days. Git only, at most 2,500 characters. With `contextTool`. |
| `faro_recall` | `query`, `limit?` (1–8, default 5), `everywhere?` | Earlier threads' asks, findings, notes and decisions in this project (or every project), BM25. With `memory`; lead agents and delegated threads. |
| `faro_note` | `text` (3–500), `files?` | Leaves a finding for the next agent in the project; ten per thread. |
| `faro_similar_code` | `code?` (6 to about 300 lines), or `path`, `startLine`, `endLine` | Up to five places in the repo with code like it (at the fork commit, and the branch's new code): path:lines, how alike, the same code or the same shape, the first three lines with secrets masked. |
| `faro_contract_changes` | `paths?` | The OpenAPI, GraphQL and protobuf files the change touches, compared with the branch's base: what breaks existing clients and what's safe. |
| `faro_affected` | `paths?` | The test files that reach the given files (or the agent's uncommitted and branch changes) through imports, one chain each, the command that runs just those, or "run everything" with the reason. |
| `faro_ripple` | `paths?` | Public functions the change removed, renamed or gave a different number of required parameters, and the uses of their old shape still in tracked files (20 each, with a total). |
| `faro_why` | `path` (relative to the project), `line?` | The commit behind the line, the thread and model that made it, what it was asked and what that turn found; without a line, the file's last five commits. With `provenance` on. |
| `faro_ask` | `questions` (1–5), each with `kind?` (`one`, `many`, `rank` or `draft`; default `one`), `header` (the question), `why?`, `options?` (up to 8, each `label`, `detail?`, `but?`; none for `draft`), `default?` (an option index from 0, indexes for `many`, an order for `rank`, or the draft's text), `taste?` (the user's call: no default) and `lean?` (`option`, `why?`; stays hidden until the user asks) | A note that the questions were sent, telling the agent to keep working on the defaults it stated; the answers, or a note that its defaults stand after `askDefaultAfter` minutes, reach it later as a message. A taste call stays open. A question with no header, or none of the options its kind needs, comes back as an error. With `askMode` on `go`: interactive agents that aren't delegated threads, council members, judges or critics, and not in the quick chats folder. |
| `faro_milestone` | `n` (1–12, the milestone's number in the contract), `status` (`start`, `done` or `blocked`), `evidence?` (up to 600 characters; needed for `done`: a command and what it printed, a file or a log) | Where the mission stands: a finished milestone goes to the checker when the contract says so, with a note to carry on; the last one says Faro is writing the evidence report. `done` with no evidence, or a number the contract doesn't have, is an error. If you stopped the mission it says to stop and summarise; if it's paused on a drift, to wait. Only for the lead of a mission that has a contract. |

Delegated agents are asked to end with a `faro-result` block: `{"status", "files", "check", "checkPassed", "blockers"}`. With `verifyResults` on, `faro_delegate` (with `wait`) and `faro_result` prepend `Faro verified: <status> (it said …)` and notes: `UNVERIFIED` when there is no block, or DONE with no change for writing kinds (build, debug, ui, quick); `DONE_WITH_CONCERNS` when Faro's own run of the check fails; files listed but unchanged, or changed but unlisted. `structuredContent.verified` carries the status.

`faro_route`, `faro_delegate`, `faro_result` and `faro_council` return their report both as text and inside `structuredContent.report`, because some clients (Claude Code among them) show the model only the structured part when both exist. The other tools return text only.

Reviews default to avoiding the author's vendor and ignore lane load, so the best reviewer is chosen rather than the least busy one. Subagents start in the same workspace with the caller as parent, so they show as threads.

---

## Notifications

Every notice has a level, from your rule for the project, else `levelDefaults`, else the default:

| Kind | Default level | Why, as the card says it |
|---|---|---|
| `destructive` | critical (fixed) | Deletes data that can't be undone |
| `permission` | urgent | Blocked mid-turn until you answer |
| `failure` | urgent | It stopped with an error |
| `plan` | active | Nothing runs until you approve |
| `question` | active | A judgement call. It waits for yours |
| `limit` | active | Out of quota. It can wait for the reset |
| `finished` | active | Finished. Review when you have a moment |

The same rule decides the in-app notice and the push. Passive goes to the inbox only. With `quiet`, active does too. Critical notifies at once. Otherwise, while you're busy (typing or reviewing, with `holdWhileBusy`) and a window has you, the notice waits for your next pause. A push goes out only when `phoneMode` allows it: `always`, or `away` with no Faro window focused (or `pretendAway`, or `calmPush` off).

Pushes go through Paseo's plugin notification API. Paseo picks the device: the desktop if it was active in the last 3 minutes, otherwise a mobile push, and nothing when that agent is open and focused.

| When | Title | Body | Opens |
|---|---|---|---|
| A top-level agent finishes a turn | `Agent · project` | Gist, then `Next: …`. Ends with `Not verified.` when it claimed success without a check. | The agent |
| …and its answer ends on a lettered question | `Agent · project asks` | The question, then `A) … B) …` | The agent |
| An agent asks for permission, plan approval or an answer | `Agent needs permission` / `wants plan approval` / `has a question` | What it wants | The agent |
| Every thread an agent dispatched has finished | `All N threads done` or `Threads done, N failed` | ✓ or ✕ per thread | The parent agent |
| Every model in an arena has finished | `Arena "…" finished` | How many finished; the judge is comparing them | The judge |
| Digest | `N need you · N failed · N finished · N working`, or `All clear` | Up to 6 lines, `+N more` | Mission Control |

Who never pushes on finish: background agents, agents with a parent, delegated threads, council seats and chairs, arena candidates, restarted agents.

Limits from Paseo: a repeated key is dropped for 60 s; bursts of 10, then one every 6 s; title 160 characters, body 500. Faro keeps bodies under 220.

---

## Hooks

| Hook | What Faro does |
|---|---|
| `agent.create.before` | New agents start in full access unless a mode was picked on purpose; agents in a worktree with ports get `FARO_PORT`, `PORT`, `FARO_PORT_END`, `FARO_WORKTREE`. |
| `worktree.create.after` | Copies `worktree.copyFiles`, allocates a block of ten ports, starts `worktree.setup` in the background (from the source repo's trusted config). |
| `workspace.archive.after` | Runs `worktree.teardown` (in the source repo if the checkout is gone), frees the ports. |
| `terminal.create.before` | Terminals in a worktree with ports get the same port variables. |
| `agent.open.before` | Appends role prompts (Captain, Critic, Judge, arena candidate), Faro's discipline and the project check; sets Claude Code's compaction and read limits; adds the agent tools. |
| `agent.create.after` | Tracks arena candidates, council members and delegated threads; adds the thread card to the parent's chat. |
| `agent.turn.before` | A new turn cancels a pending auto-resume; starts the turn clock; takes the "before" screenshot of a UI turn; with `autoChecks`, starts the checks track for a lead's opening build, debug or UI turn. |
| `agent.turn.after` | Recap, choices card, finish push, council rounds, arena judge, quota-limit card, threads-done push; clears the wait mark; hands a finished checks track to its lead, and on a completed turn stops one the lead never collected. Since 1.7: turn-end snapshot for Hand back, the follow-up queue, the "after" screenshot, scheduled-run settling, claim release for subagents, spend and turn budget, event hooks. |
| `agent.permission.before` | Reads what the request runs or changes; allows it at once when an Always rule covers it or it only touches the thread's own files (`allowOwnFiles`); otherwise marks the agent as waiting (`faro.waiting`) and notifies at the request's level. |
| `agent.permission.after` | Clears the wait mark once nothing else is pending; an allowed write makes its files the thread's own. |
| `agent.archive.after` | Forgets the agent's arena, council and resume state. |

---

## RPCs

Client → daemon, all under `faro.*`.

| RPC | Purpose |
|---|---|
| `faro.profiles` | Agent profiles on the host, or a fallback list. Notes tags: `[faro:default]` marks the profile new chats start with (else the first), `[faro:captain]` the Captain's, `[faro:hidden]` or `[subagent]` keeps one out of the pickers. |
| `faro.captain-home` | The Captain's folder and the profile it starts with; `pinned` when a `[faro:captain]` profile fixes it, else the Captain is routed. |
| `faro.prepare-folder` | Create a chat or project folder (`git init` for projects). |
| `faro.sweep` | Archive idle plain-folder workspaces, or list them with `dryRun`. |
| `faro.auto-sweep` | Run the sweep if it's due. The sidebar calls it when the app opens, so it also re-sends wait marks. |
| `faro.git-summary` | Branch, upstream, ahead/behind, changed files, commits and the project check for a folder. |
| `faro.syntax.tokens` | Syntax colours for pieces of code (each hunk's old and new side), by language and light or dark: lines of runs and one palette, from Shiki on the daemon. Up to 400,000 characters a call; past that, plain. |
| `faro.wallpaper-key`, `faro.wallpaper` | The custom wallpaper, as a cache key and a data URL. |
| `faro.fleet` | Providers the host can run and the quota left on each subscription. |
| `faro.route` | Faro's pick for a task, with reasons and runners-up. |
| `faro.radar.hunks` | See the conflict: one file of one collision, its regions with each side and context, read from the merged tree (`rev` refuses a stale look). |
| `faro.radar.update` | Update from main: one note to the branch's lead agent with the files and regions, to bring main in, resolve, run the check and never push. Only against the default branch. |
| `faro.profile.projects`, `faro.profile.forget` | Where the time went per project (shares, sinks, one suggestion); forget one project's record. |
| `faro.ripple.read`, `faro.ripple.tell` | Callers not updated for a folder (cached per commit, bases and changed files); send the list to the lead agent. |
| `faro.radar.together` | Breaks together: check one clean pair (`id`) or a workspace against main and up to three clean branches (`workspaceId`), on your tap. |
| `faro.why.commits`, `faro.why.line` | Which thread made each of these commits; the `/why` answer for a path and line. |
| `faro.ship.evidence` | The "Checked by Faro" block for a folder and its lead agent, read now. |
| `faro.taint.reset` | Rule of Two: start tracking an agent's legs over (its card's Reset tracking). |
| `faro.someday.list`, `faro.someday.add`, `faro.someday.remove`, `faro.someday.run`, `faro.harvest.status` | The Someday list (waiting and done, with runs), add a task with its folder, remove one, run one now; and the quota right now in words, with today's runs. |
| `faro.affected.read`, `faro.affected.run`, `faro.affected.stop`, `faro.affected.tell` | Tests for this change: the test files that reach the last turn's or the branch's changes, with chains and the command; run that command once in a copy; stop it; send the list to the agent. |
| `faro.problems.state`, `faro.problems.run`, `faro.problems.stop`, `faro.problems.tell` | New problems for a folder: the tools and where each was found, the last comparison, the run going; compare the old code and your files for the last turn or the branch, each in a copy; stop at once; send the new problems to the agent. |
| `faro.boot.state`, `faro.boot.run`, `faro.boot.stop`, `faro.boot.tell` | Does it start? for a folder: the start command and where it came from, the last start, the run going; start the app from a copy (and the base on a failure); stop it and everything it started; send the verdict and error lines to the agent. |
| `faro.size.state`, `faro.size.run`, `faro.size.stop`, `faro.size.tell` | Build size for a folder: the build and folders and where they came from, the last comparison, the run going; build the old code and your files in copies and compare; stop; send what grew to the agent. |
| `faro.breaking.read`, `faro.breaking.tell` | Breaking for clients: the contract files the branch changed, what breaks and what's safe; send the breaking changes to the lead agent. |
| `faro.bench.state`, `faro.bench.run`, `faro.bench.stop`, `faro.bench.tell` | Faster or slower for a folder: the benchmark command and where it came from, the last comparison, the run going; run old and new in copies and compare; stop; send the slower ones to the agent. |
| `faro.twice.read`, `faro.twice.tell` | Written twice: new code that repeats code already in the repo or in the branch; send the best few to the lead agent. |
| `faro.envs.read`, `faro.envs.tell` | Settings the change needs: the environment variables the branch starts or stops reading and where they're declared; send the list to the lead agent. |
| `faro.stack.state`, `faro.stack.check`, `faro.stack.stop`, `faro.stack.make` | Split into a stack: the plan and the last check; check each piece in copies; stop; make the local branches after you confirm the names. |
| `faro.house.read`, `faro.house.note`, `faro.house.tell`, `faro.house.accept`, `faro.house.dismiss` | House checks: findings by check and the current suggestion; keep the review notes you send; send findings to the agent; add a suggested rule (and check) to `.faro/config.json` and trust it; never suggest it again. |
| `faro.fragile.read`, `faro.fragile.tell` | Handle with care: the changed files this repo's history says break often, with their fixes; ask the lead agent to cover them with a test. |
| `faro.coverage.state`, `faro.coverage.run`, `faro.coverage.stop`, `faro.coverage.tell` | Lines no test ran for a folder: the command it would run and where it was found, the last result and the run going; measure the last turn or the branch in a copy; stop at once; send the lines that never ran to the agent. |
| `faro.lab.state`, `faro.lab.prove`, `faro.lab.bisect`, `faro.lab.mutate`, `faro.lab.stop`, `faro.lab.tell` | The proof lab for a folder (the latest proof, search and probe, runs going, flaky files); prove the tests of the last turn or the branch; find the turn that broke the check; break the change in small ways to see whether the tests catch it; stop the run going at once; send a verdict's note to the agent (`kind` `prove`, `bisect` or `mutate`). |
| `faro.safety.keep`, `faro.safety.registry`, `faro.safety.agent-files` | Keep a secret, hidden characters or a dependency with a reason (or let it hold again); ask npm's registry about one package (your tap); scan the agent instruction files at HEAD. |
| `faro.memory.search`, `faro.memory.note`, `faro.memory.forget`, `faro.memory.forget-project`, `faro.memory.stats`, `faro.memory.suggestions`, `faro.memory.dismiss-suggestion` | Recall: search, add a note, forget one record or a project, counts and size, and corrections said in two threads, offered for CREW.md; `faro.memory.dismiss-suggestion` marks one "Not a rule", so it and any like it never come back. |
| `faro.radar.read`, `faro.radar.tell` | The collision radar's state (pairs that will conflict, their files, kind, age and merge order; `cwd` asks for that workspace to be read again when its state is a minute old), and Tell both for one collision. |
| `faro.track.table`, `faro.track.forget` | What worked for you: the scoreboard per model and kind (turns, good, bad, nudge, reason) and the number of outcomes; forget clears them. |
| `faro.limit-action` | Act on a limit card: hand off to another vendor, resume now, or stop the auto-resume. |
| `faro.council` | Convene a council in a workspace; returns the chair. Takes optional `seats` (a lane key per seat), `debate`, `quick` (one round) and `pack` (`general`, `security`, `architecture`, `product`). |
| `faro.council-action` | On a council: `force` (decide without members still thinking), then `implement`, `captain` or `adr`. Each follow-up is recorded on the council (`followUps`), so its button stays done after a reload and a second tap answers "Already …". On a failed council, `retry` convenes it again (same question, lenses and models where still available) and returns the new chair; it runs once. |
| `faro.run-check` | Run the project check in a folder on the host: command, exit code, output tail, duration. |
| `faro.trust` | Trust (or forget) a repo's `.faro/check` and `.faro/config.json`, by content hash. With `hash` (from `faro.trust-preview`), only when the files still match what the card showed. |
| `faro.guard-action` | On a guard card: `premise`, `rethink`, `escalate`, `coordinate`; or `rewind` the agent's last turn. Takes the card's `at`, recorded in `faro.guard.done`. `escalate` returns the new agent's id. |
| `faro.file-diff` | One changed file's diff for the Overview panel (`git diff HEAD`, or a new file's first 400 lines), cut at 12,000 characters. Only files git reports as changed. |
| `faro.presence` | A client's window gained or lost focus, for calm pushes; `busy` while you type or work through the inbox, repeated every 30 s while focused. |
| `faro.answer` | Answer an open permission from a card: `allow`, `deny` or `instead` (decline and ask the agent to move things aside). A destructive `allow` needs `held`. `always` is the rule the card offered; the daemon checks it again and returns it to save only when it is that exact or broad rule and not destructive. |
| `faro.snooze` | Snooze an agent out of the inbox until a time, its next turn, your return, a PR merge or its checks; `wake: null` brings it back now. |
| `faro.logs` | Faro's recent log lines on the daemon, newest first. |
| `faro.digest` | Send the digest now, even when nothing changed. |
| `faro.restart` | Restart fresh: write progress, continue in a new agent. |
| `faro.scenery` | A theme's painting as a data URL; `<key>-thumb` is its 240 × 120 thumbnail for the theme strip. |
| `faro.worktree-status` | What Faro did for this worktree: ports, copied and missing files, the setup run. |
| `faro.worktree-setup` | Run the worktree's setup again. |
| `faro.pr` | The branch's PR through `gh`: checks, unresolved review threads, watch state. |
| `faro.pr-action` | `fix` (failed log to the agent), `review` (threads to the agent), `watch` / `unwatch`, `merge` (squash). |
| `faro.autorun` | `start`, `stop` or `status` of Auto-Run, with plan progress. |
| `faro.handback` | Send the agent your edits since its last turn. |
| `faro.issue` | A GitHub issue as a brief, with a suggested task kind. |
| `faro.queue` | Read or change an agent's follow-up queue: `read`, `add`, `remove`, `move`, `clear`, `resume`, and `kick` (the composer wrote the queue; send the first item now if the agent is idle). |
| `faro.archive-tree` | Archive an agent and everything under it, or only the finished part. |
| `faro.schedule-run` | Run a schedule now. |
| `faro.shot`, `faro.visual-action` | A screenshot from `.faro/shots/` as a data URL; approve or reject a before/after card. |
| `faro.claims` | Claims held in a folder. |
| `faro.spend` | Turns and minutes by project and flow. |
| `faro.trust-preview` | The text of exactly the `.faro` files the trust hash covers (16 KB each), for Inspect files; whether the repo has a config and the check Faro found. |
| `faro.configure-repo` | Write a starting `.faro/config.json` (detected check, empty lists) and trust it. Refuses when the file exists or an untrusted `.faro/check` is there. |
| `faro.turn-changes`, `faro.turn-file-diff` | Files changed since the main agent's pre-turn checkpoint, and one file's diff against it, for Last turn. The checkpoint must be a commit id for the same folder. |
| `faro.verify` | Verify without a model: run the project check on the host. A pass is recorded on the agent and costs nothing; a failure sends the command and the lines that matter to `agentId`. With no check found and an agent given, it asks the agent to verify. |
| `faro.quick-commit` | Commit with a short-lived fast agent that gets only the diff and the repo's recent messages, started under the main agent. `noModel` when no fast model has quota. Overview's Commit uses it while `commitWith` is `fast`. |
| `faro.attach`, `faro.attach-search`, `faro.project-tools` | For the composer: the current diff or the last failed check's output as text (`what`: `diff` or `failure`); a search over other threads' recaps for the + menu; and what the repo's `.faro/config.json` adds to the Tools sheet (snippets), whether a failed check is on file and how many files changed. |
| `faro.composer-who` | Find the agent a composer belongs to from the tag the composer wrote, stamp the agent with its own id and clear the tag. |
| `faro.steer`, `faro.steer-act` | A message sent while a turn runs: an `interrupt` goes at once; a `steer` waits `steerHold` seconds on the daemon when `hold` is set, so you can cancel or edit it. Sent while a turn runs, either leaves a small "Steered" or "Interrupted" line in the chat. `faro.steer-act`: `now` sends the held steer, `cancel` drops it and returns its text for the composer. |
| `faro.btw-ask`, `faro.btw-check`, `faro.btw-claims`, `faro.btw-close` | Side chat and Is this right?: a cheap read-only helper answers a question about the thread and changes nothing; the same helper, from another vendor when there is one, rules on one claim (`right`, `partly` or `wrong`, with evidence); the last answer's sentences to pick a claim from; archive the helper when the panel closes. |
| `faro.run`, `faro.run-read` | Run one of the shell commands an answer offers, in a terminal in the agent's folder (a command that can't be undone needs `held`), and read that terminal's latest lines and exit code. |
| `faro.contract.draft`, `faro.contract.start` | Mission contract: a starting contract for a goal, drafted by a planner that reads the project or, when none can, a plain skeleton, with the checkers you could pick; write `.faro/mission.md` and start the lead with the contract you confirmed. Nothing runs before the start. |
| `faro.contract.limit`, `faro.contract.drift`, `faro.contract.evidence` | A running mission: lift or restore one limit; answer a drift card with `back` (steer it back to the plan), `allow` (allow what it did and update the contract) or `stop`; the evidence report, per done-when item: `read` builds it now, `proof` asks the agent to prove an item, `confirm` confirms the ones that are yours (and any left, with `all`), `pr` opens a draft PR. |
| `faro.contract.plan`, `faro.contract.critic`, `faro.contract.build`, `faro.contract.split` | The plan in `.faro/plan.md` as steps in waves, with the critic and the parallel build as they stand; the critic from another vendor on that plan (`read`, `run`, `apply` or `ignore` one note, `gate-fix` or `gate-as-is` to start the Auto-Run it held); build the plan in waves, each step in its own worktree (`start` or `stop`, with `parallelBuild` on); split what was built into draft PRs, `stack` or `one` (`preview` plans it without touching anything). |
| `faro.ask.answer` | On a set of questions asked with `faro_ask` (`at` says which): `answer` with your values (`before` marks a taste call you chose before seeing the agent's lean), `defaults` keeps the agent's defaults now, `save` keeps a draft, `reopen` opens a closed set again. On a lettered question, `keep` sends its default. |
| `faro.hive.start`, `faro.hive.read`, `faro.hive.stop` | Swarm: a planner splits one task into steps that cheap models build at once, each in its own worktree, checked and merged into the swarm's own worktree in waves. Start one on your tap (`size`: how many build at once, 2–8); read the swarm whose worktree a workspace is, or none; stop it once the models at work finish. |
| `faro.hive.step-diff`, `faro.hive.retry` | Swarm DAG: one step's diff (up to 50 files, 120 KB); rerun only the failed steps in their kept worktrees. |
| `faro.i18n.pack` | The Spanish interface table, served by the daemon (gzip + base64) and cached by the app per host. |
| `faro.accounts` | The logins you named in `accounts`, with what each reports (plan, share left, reset time, balance, threads running on it), and the providers on the host you could still name. `force` reads usage again. |
| `faro.limit-options`, `faro.limit-continue` | For a thread a quota limit stopped: what it may continue on inside its own vendor (another account, paid credits) under `otherAccounts` and `paidCredits`, and the other vendor the card's Continue on would use; continue it on another `account` or on `paid` credits (needs `confirmed` unless `paidCredits` is `allowed`). |
| `faro.budget-act` | On a mission's budget card: `keep` carries on past 80 %, `more` raises the budget by half, `stop` ends the mission now. |
| `faro.outage-act` | On a vendor-down card: `retry` now, `handoff` to another vendor, or `cancel` the automatic tries. |
| `faro.switch-log` | The composer reports a model change on a running thread; with `logSwitches` on, Faro adds the line to the chat. |
| `faro.turns-list`, `faro.turn-restore`, `faro.turn-branch` | The last ten turns Faro kept checkpoints for (what you asked, files edited, commits since, whether restored); put the tracked files back as they were before a turn, or `undo` the last restore, and hand your prompt back to the composer (the files as they are now are saved as a stash; it needs `force` while another agent works in the folder); a new thread on the same model from a turn's checkpoint, in its own worktree and branch, with a note of what was asked. |
| `faro.handoff-prepare`, `faro.handoff-start` | The handoff sheet: what it opens with, read without a model (goal, what's done, what's next, the files changed, the models that could take it); then start the new thread from the sheet as you edited it. The old thread stays as it was. |
| `faro.approve.set`, `faro.approve.resume` | Turn Approve for me on or off for one thread (on only while `approveForMe` is on); turn it back on after it paused itself. |
| `faro.review.hard-checks`, `faro.review.keep-skip` | Every hard check of the branch, read from git with no model: skipped or focused tests, tests removed or loosened, CI config touched or weakened, duplicate helpers, and the safety and data-at-risk findings (with `agentId`, also files that agent edited without reading); keep a skipped test with your reason, which goes to the PR as a comment, or let its hold back on (`undo`). |
| `faro.review.marks`, `faro.review.mark` | Which of these files you marked viewed and which changed since; mark one viewed as it is now, take the mark back or note that its diff was opened (`what`: `view`, `unview` or `open`). |
| `faro.review.look`, `faro.review.since`, `faro.review.since-diff` | Since I looked: note that you entered or left the Changes tab, list the files changed since you last looked, and one file's diff since then. |
| `faro.review.start`, `faro.review.read`, `faro.review.finding`, `faro.review.assumption` | Guided review: start a reviewer from another vendor on the branch's diff (only you start one); the review as it stands (running, ready, failed; stops, findings and reading order); `fix` findings, mark them `invalid` or let them back in (`open`); mark a plan's assumption not true, which denies the plan so the agent replans around it. |
| `faro.pr.read`, `faro.pr.fix`, `faro.pr.merge`, `faro.pr.care` | The branch's PR with each failing check and review comment on its own, what holds the merge and the care it is under; send one failing check, one comment or all that are open to the agent (queued for the end of its turn while it works); squash-merge, held while something is undecided and `anyway` on your second tap; Look after this PR: `on`, `off`, `set` (what CI, a review and the timer do, `timerMin`, `autoMerge`, `archiveOnMerge`), `check` now, `cancel-archive`. |
| `faro.visual-pins`, `faro.visual-pins-send`, `faro.visual-fresh` | Pins on a before/after card: keep the card's pins on the agent; send them with the marked frames and notes; take a fresh screenshot of the running page as a third frame. |
| `faro.mission.prs` | The pull request of each folder's branch, for Mission cards, read with `gh` at most once a minute or two per folder and never for `main`; `pending` counts those still being read, so ask again in a few seconds. |
| `faro.mission.overlaps`, `faro.mission.coordinate` | Threads that edited the same files in the same folder in the last half hour; send both a note with the other's files. |
| `faro.mission.events`, `faro.mission.note`, `faro.mission.tail` | The newest log events, oldest first (`kind` `decision`: only what Faro did without you); record a message you sent from Mission; what a working thread did this turn, with what you asked and its last steps (up to 12), secrets masked. |
| `faro.crew.read`, `faro.crew.write`, `faro.crew.reread` | A project's `.faro/CREW.md`: its rules and whether the file differs from what you last saved; save the rules and mark them as yours, so new and resumed threads read them; reopen the project's idle threads so they read the file now. |
| `faro.link.list`, `faro.link.add`, `faro.link.remove`, `faro.link.start` | Linked tasks (Then…): list them; start a task when a given thread finishes; remove one; start one now. Nothing starts before then or before your tap. |
| `faro.worktrees`, `faro.worktrees-archive` | Worktree workspaces with their git state (changed files, commits ahead, merged, idle days, whether archiving loses nothing); archive the ones given, checking each again first and skipping any that isn't safe. |
| `faro.insights` | What Faro saved over the last `days` (1–28, default 7), as counts: delegations (and how many went to workhorses), checks run without a model, quota handoffs, fast commits and distills, council skips. |
| `faro.doctor` | A one-second audit of the setup, with no model: Faro's settings, git, agent CLIs, quotas, the decision model's key, paintings, and for a folder (`cwd`) its project check, repo config and repo trust. |
| `faro.peek`, `faro.pulse` | Subscriptions, not calls. `faro.peek` (`agentId`): what a working thread is doing now, its phase, running tool, last output and last three steps, sent when it opens and again each time the thread moves (at most twice a second). `faro.pulse`: every working thread's phase, running tool and last output, for the sidebar's glyphs and the stall line, sent whole when anything changes. |

---

## Client contributions

| Kind | Id | What |
|---|---|---|
| Screen | `home` | Home: six modes (Chat, Single agent, Orchestrator, Swarm, Arena, Council), Auto routing, recent agents. |
| Screen | `inbox` | The inbox; `params.process` starts Process mode. |
| Screen | `mission` | Mission Control. |
| Screen | `next` | Opens the next agent waiting. |
| Sidebar header item | `home`, `inbox`, `mission` | Home, Inbox (what needs you, red when urgent, a moon while Quiet is on) and Mission Control (agents working). |
| Sidebar view | `faro` | Needs you, pinned, projects. |
| Workspace panel | `overview` | The Overview panel, in the Explorer. |
| Settings screen | `faro` | All settings above. |
| Composer items | `model`, `tools`, `queue` | The chat's model pill (web and desktop), the Tools sheet and the follow-up queue. See below. |
| Timeline renderers | see [Chat cards](#chat-cards) | |
| Timeline transformers | `council-step`, `plan`, `compaction` | Council round messages folded to one line; plans and compactions drawn as cards. |
| Themes | 7 | `Faro Sunset`, `Lavender`, `Matcha`, `Aurora`, `Ember`, `Pixel`, `Graphite`. |
| Slash commands | 13 | `/captain`, `/arena`, `/project`, `/council`, `/restart`, `/next`, `/digest`, `/doctor`, `/inbox [process]`, `/mission`, `/recall <words>`, `/someday <task>`, `/why <path>[:line]`. |
| Command Center | 13 | Home, Arena, Council, New project, Inbox, Process inbox, Mission Control, Next agent waiting, Next unread agent, Overview, Restart fresh, Toggle light / dark, Faro settings. |
| Shortcut | `Ctrl+Shift+.` | Next agent waiting. |

---

## Chat cards

Plugin timeline items Faro appends and draws.

| Kind | Shows |
|---|---|
| `faro-thread` | A delegated thread: title, model, age, state. Tap opens it. |
| `faro-plan` | A plan as a card. |
| `faro-compaction` | A divider where the context was compacted. |
| `faro-limit` | A quota limit with switch, resume now and resume-at-reset. |
| `faro-choices` | One button per lettered option. Live only while it matches the agent's latest recap. |
| `faro-council` | The live council card: stages, members, confidence, changed minds. |
| `faro-council-step` | A message Faro sent in a council round, folded into one line. |
| `faro-arena` | In the judge's chat: every arena candidate with its model, diff and state. |
| `faro-guard` | A loop (three red turns on the same files), a stuck thread (BLOCKED, concerns, two failures) or two agents editing the same files, with a button each. |
| `faro-visual` | Before and after screenshots of a UI turn, with Approve and Reject. |

---

## Agent metadata

| Key | Set on | Holds |
|---|---|---|
| `faro.recap` | Every agent after a turn | Gist, Next, question (lettered or a closing «?»), choices, unverified flag, context use, time. The question and choices are cleared when the next turn starts. |
| `faro.waiting` | Agents waiting mid-turn | `plan`, `question` or `permission`, the request's title, and when the wait began. Paseo shows plugin clients no pending permissions, so Faro mirrors them here; checked against the daemon every 10 minutes. |
| `faro.failed` | Top-level agents whose turn failed | The error's first lines (secrets masked) and when, for the inbox's Failures. Cleared when a turn succeeds. |
| `faro.snooze` | Agents you snoozed | `{ wake, at }`: when it comes back (`time`, `turn`, `back`, `merge` or `checks`) and when you snoozed it. Timers are re-armed from it after a daemon restart. |
| `faro.role` | Role agents | `captain`, `critic`, `judge`, `swarm`, `council`, `council-chair`. |
| `faro.crew` | Leads started from Home's Single agent or Orchestrator tab (also read from a label: `paseo run --label faro.crew=solo`) | `solo`: no Faro delegation tools, no checks track. `orchestrator`: delegation tools and the checks track always, plus the crew note. |
| `faro.route.kind`, `.lane`, `.why` | Routed agents | Task kind, chosen lane, reasons. |
| `faro.delegatedBy` | Threads | The id of the agent that delegated. |
| `faro.council`, `.council.id`, `.council.chair` | Council chair and members | The council's state, and pointers to it. |
| `faro.swarm.*`, `faro.arena` | Arena candidates and judge | Arena id, size, prompt, root, project. |
| `faro.restart`, `faro.restart.from`, `faro.handoff.from` | Restarted agents | Where they came from. |
| `faro.restart.file` | Restarted agents | The progress file the successor keeps writing to. |
| `faro.limit` | Agents waiting on a quota reset | `{ resumeAt }`, so a daemon restart re-arms the auto-resume. |
| `faro.limit.open` | Agents that ran out of quota | The `at` of the limit card still waiting; the next turn clears it and the card folds. |
| `faro.handoff.to` | Agents handed off after a limit | `{ to, limitAt }`: the agent that took over and the limit card it answered, which links to it. |
| `faro.council.from` | Agents started from a council decision | The chair. |
| `faro.council` → `followUps` | Council chairs | `{ built?, adr?, captain? }`: what Implement, Save as ADR and Send to captain already did (agent ids, ADR path). |
| `faro.guard.done` | Agents with guard cards | The `at` of the last 20 guard cards acted on (`x:<at>` for one dismissed as a false alarm), so a card stays answered after a reload. |
| `faro.council.retried` | Chairs of failed councils | The chair of the council Retry convened in its place, so a second Retry opens it instead of starting another. |
| `faro.escalatedFrom` | Agents started by Escalate | The thread that came back blocked or failed. |
| `faro.turnEnd` | Agents in a git repo | `{ sha, at, untracked }`: the tree when the last turn ended, for Hand back to agent. |
| `faro.queue` | Agents with queued follow-ups | `{ items, paused }`, plus a one-off `kick` tag while the composer hands the queue to the server. |
| `faro.autorun` | Auto-Run agents | The folder of the run. |
| `faro.schedule`, `faro.schedule.result` | Scheduled agents | The schedule, its base commit and workspace; then commits, dirty files and the check verdict. |
| `faro.visual` | Agents with before/after cards | The verdict per card. |
| `faro.taint` | Agents that read untrusted content, touched a secret or sent data out | Rule of Two: each leg with when and what (`why`, secrets masked), and the completion already warned about. |
| `faro.harvest`, `faro.harvest.result` | Someday runs | The task, its base commit, workspace and window; then commits, dirty files and the check verdict, for the digest. |
| `faro.lab.proof`, `faro.lab.bisect`, `faro.lab.mutate` | Agents the lab ran for | The latest proof (verdict, tests, base, red and green results) search (outcome, the turn, runs) and probe (caught, slipped through, not tried, with each change), for their chat cards. |
| `faro.prov.head` | Agents in a turn | Where HEAD stood when the turn began (hash, repository, when, turn id), so a daemon restart mid-turn still credits its commits. |
| `faro.profile` | Agents whose last completed turn ran 30 s or more | Its total, the minutes per kind and up to three time sinks, with the turn id. Cleared by a shorter turn. |
| `faro.eta` | Working agents with five or more turns like it on record | `startedAt`, `usualMs` (median), `longMs` (p90) and `n`; cleared when the turn ends. |
| `faro.breaking.told` | Lead agents told about breaking contract changes | The last list sent, so Tell the agent sends one list once. |
| `faro.twice.told` | Lead agents told about code written twice | The last list sent, so Tell the agent sends one list once. |
| `faro.envs.told` | Lead agents told about the settings a change needs | The last list sent, so Tell the agent sends one list once. |
| `faro.fragile.told` | Lead agents told about fragile files | The file lists already sent, so Tell the agent sends one list once. |
| `faro.radar.told` | Lead agents told about a collision | Collision id → when, the newest 12, so a daemon restart doesn't tell the same thing again within 12 hours. |
| `faro.checkpoint` | Top-level agents in a git repo | `{ at, head, stash, cwd }`: the tree before the latest turn, for Rewind turn. `stash` is a dangling `git stash create` commit, or null when the tree was clean. |

---

## Files Faro writes

All inside the project, under `.faro/`. Faro adds its scratch (`.faro/shots/`, `.faro/progress*.md`, `.faro/ledger.md`) to the clone's `.git/info/exclude`, never to a `.gitignore`; add `.faro/` to `.gitignore` yourself if you want none of it committed.

| File | Written by | |
|---|---|---|
| `.faro/plan.md` | The Captain | Small tasks with files, a done criterion and a check. |
| `.faro/ledger.md` | The Captain | Task, agent, status, evidence. |
| `.faro/progress-<id>.md` | Restart fresh | What the old agent learned, for the new one. One file per agent; a successor keeps writing to the file it inherited. |
| `docs/adr/NNNN-title.md` | Council → Save as ADR | The council's question, decision and seats, numbered after the ADRs already there. |
| `.faro/check` | You (optional) | The command that says "done", if Faro can't find it. |
| `.faro/plan.md` ticks | Auto-Run | `- [ ]` becomes `- [x]` in the commit for each task that passed. Its commits leave out `.faro/shots`, progress notes and secret files. |
| `.faro/shots/*.png` | Before/after | Screenshots of UI turns. The newest 40 are kept, none older than two weeks. |

---

## Composer templates and steers

All of these sit in **Tools**, the wand in the composer, with Structure and Sharpen. Steers show in chats with an agent: first when the box is empty, after Structure and Sharpen once there is a draft. Your own saved templates and steers sit under **Yours**.

**Templates:** Brainstorm (key questions, 2–3 approaches, a pick) · Prototypes (throwaway options, chosen on evidence) · Written plan (small tasks, each with its check) · Run the plan (one subagent per task, reviewed) · Strict TDD (red, green, refactor) · Debug (reproduce, isolate, root cause) · Competing hypotheses (parallel subagents, one cause each) · Verify first (no done without output) · Cold review (another vendor, proven bugs only) · Progress file (state for the next session) · Lock in the lesson · Verify script · Wrap up.

**Steers:** Prove it works (run it and quote the output) · Attack the premise (test the shared assumption) · Reproduce, don't fix (undo the fix, show the repro) · Only what I asked (revert the extras) · Smaller (least change that works) · Stop and rethink (five-line status) · Tell me if I'm wrong (no polite agreement).

---

## Task kinds and tiers

Kinds: `plan`, `build`, `debug`, `review`, `ui`, `explore`, `quick`. Keyword rules decide most tasks in English or Spanish; the decision model settles the rest.

Tiers: **ultra** (Fable, Astra) · **max** (Opus, Sol, Gemini Neon) · **std** (Sonnet, Terra) · **fast** (Haiku, Luna, Go).

# Changelog

## 2.1.0 — 2026-12-05

A quieter look, closer to Claude Code and Antigravity: neutral themes, one accent, sentence-case labels and segmented controls. The rules are written down in `DESIGN.md`.

### Look
- **Faro Dark is Graphite, Faro Light is Porcelain** (`client/main.tsx`). Both are neutral greys whose accent is the text color, so selected rows, primary buttons and the inline code Paseo derives from the accent read as ink instead of indigo. Faro Midnight keeps its blue. Every text tier clears 4.5:1 and the focus ring 3:1. This replaces 2.0.4's indigo Faro Light.
- **Sentence case** (`client/picker.tsx`, `client/project.tsx`). The picker's group headers, its Thinking header and "Recent repositories" drop tracked uppercase for small muted text.
- **Thinking levels as a segmented control** (`Effort` in `client/picker.tsx`). One grey track, the chosen level a raised step, instead of a row of bordered pills in the accent.
- **Plain level next to the current model.** The accent badge and the brain mark on rows are gone; the current model shows its level as muted text beside its check.

### Docs
- **`DESIGN.md`**: tokens for the three themes, type, spacing, shapes, motion and do's and don'ts, in the DESIGN.md alpha format. It recommends pairing Faro with the Chat Skins plugin set to "Claude Code" for the transcript itself.
- README and `docs/OPERATIONS.md` cite the current version again (2.0.4 left them at 2.0.3).

## 2.0.4 — 2026-12-05

Visual and interaction bugs found by using 2.0.3 daily in Paseo 0.19.2, on the web UI, with more than one host connected.

### Fixes
- **The sidebar's hover buttons stay under the pointer** (`useHoverIntent` in `client/kit.tsx`, `client/sidebar.tsx`). On the web, moving from a row onto a button inside it ends the row's hover before the button's starts, so a project's **+** and pin and a thread's Archive vanished before they could be clicked: you could not start a thread from a project. The row and its buttons now share one hover that waits 140 ms before it lets go, and the buttons report their own hover.
- **No reflow on hover** (`ProjectActions`, `ThreadRow`). A project's actions sit in a fixed slot and a thread's time and Archive swap in place, so the title no longer truncates differently when you point at a row. A folded project shows its thread count.
- **New thread in a project on another host** (`newThreadIn` in `client/sidebar.tsx`). Faro's New thread screen opens on the active host, so a project on another host answered "Project not on this host." The **+** now opens that project with Paseo's own navigation, which switches host.
- **The open row by key** (`client/sidebar.tsx`). The open thread was matched by its id, which is unique only on its host: two hosts could highlight two rows.

### Model picker
- **Thinking with the mouse** (`client/picker.tsx`). Levels showed only for the row under the arrow keys, and a click picked and closed: with a mouse the levels were never reachable. A click on a model with levels now selects it and keeps the picker open; a level picks and closes. The pointer moves the cursor, so the Thinking bar always names the model it applies to, and ← → change its level from the keyboard.
- **Stable and readable.** Recent is read once per open, so picking no longer moves rows; it shows only in lists longer than six. The current model carries a check and its level as a badge; models with levels show a small mark. A model with no levels (Antigravity's orchestrator models) says so instead of showing nothing.
- **Home picks a model too** (`MainAgent` in `client/home.tsx`, `mainModels` in `client/data.ts`). A new main agent was always Auto; the card now has a model chip, remembered per host, beside where it runs.

### Look
- **Faro Light, clearer** (`client/main.tsx`). A brighter page (#F6F6F9), a firmer border (#D3D3DF) so the panes read apart, darker muted text, and selected rows tinted with the accent (#DEDFF3). Every text tier still clears 4.5:1 on the page, cards, sidebar and the selected row.
- **The open row reads as selected on every theme** (`Row` in `client/kit.tsx`, `PressRow` in `client/thread-ui.tsx`): an accent tint instead of a grey one.

## 2.0.3 — 2026-12-05

The gaps left for a daily driver and for a fresh install on macOS: a new repo could not be trusted from the 2.0 app, Single mode had no checkpoints, Orchestrator ignored Auto checks, quota stops were forgotten on a restart, and Paseo Desktop opened from Finder could not find `gh`.

### Fixes
- **Trust a repo from the Review panel** (`faro.repo.trust.read` and `faro.repo.trust.approve` in `shared/contracts.ts`, `server/rpc/core.ts`, `TrustStrip` in `client/review.tsx`). 2.0 dropped the Overview panel's trust card, so a fresh clone's detected check (`npm test` from `package.json`) or its `.faro` files could not be approved anywhere: Swarm checks and review verification stayed off. The Review panel now opens with a quiet strip when something waits. A detected check shows its command and source with **Allow check**; the daemon allows it only if it is still exactly the check it detected, never a command the client names. Untrusted `.faro` files list their commands, **Inspect** shows every byte the trust hash covers, and **Trust** trusts them only while they still hash to what was shown (a file over 64 KB can't be trusted, and says so). A repo that waits for trust never reads "Nothing to review". The copy that sent you to "Overview" now names the Review panel.
- **Checkpoints in Single mode** (`server/hooks/turn-before.ts`). Since 1.24 a Single agent took no checkpoint, so `/rewind` had nothing to offer. Every top-level thread in a git repo takes one again (bounded by the same 3 s wait, off with Checkpoints); a plain chat in the chats folder takes none.
- **Orchestrator follows Auto checks** (`server/hooks/turn-before.ts`, `server/hooks/open.ts`). Orchestrator started a checks track even with Auto checks off, and its note said Faro would. Both now follow the setting: off, the lead's note tells it to start the checks itself.
- **Quota stops survive a restart** (`server/fleet.ts`, `server/state.ts`, `server/plugin/services.ts`). A real quota stop is kept in `faro-state.json` until its reset and loaded again when the daemon starts, so the next task doesn't go straight back to a spent gateway. A swarm's soft 429 hint stays in memory.
- **The Limit card settles** (`client/cards.tsx`). Its buttons now go once the agent ran again, a newer limit opened, or the thread was handed off, as the Outage card's do; before the agent's snapshot loads the card stays live.
- **Checkpoint and PR lines in the chat** (`client/cards.tsx`). `faro-restored`, `faro-branch`, `faro-prwait` and `faro-pr-event` were drawn as nothing since 2.0.0. Each is one quiet line again: a restored or undone turn, the branch a thread came from or went to, a PR waiting on checks, and each PR event (CI passed or failed, a review, a merge, a close, a timer check), in English or Spanish.
- **Home's permission rows match what the daemon accepts** (`client/live.tsx`, `client/kit.tsx`). A plan, which the daemon refuses from a card, keeps only **Open**. A command that can't be undone, or a request that completes the Rule of Two, shows **Hold to allow** (600 ms) instead of Allow, and `a` no longer allows it; a tap says to hold. `d` still denies and Enter opens.
- **Homebrew tools on macOS** (`withToolPath` in `server/shell.ts`, `run` in `server/faro.ts`, `server/projects.ts`). Paseo Desktop opened from Finder or the Dock gets launchd's bare PATH, so `gh` looked missing. `gh`, repo commands and `git` now run with `/opt/homebrew/bin` and `/usr/local/bin` appended to PATH on macOS when absent.

### Docs
- `docs/FLOWS.md`: checkpoints in every mode, the checks track and Auto checks, quota stops kept across a restart, and Hold to allow on Home.

## 2.0.2 — 2026-12-05

Found by running a real swarm on 2.0.1 with OpenCode Go's weekly limit spent: Faro did not recognize Go's own words for it, and the swarm's planner had nowhere to go.

### Fixes
- **OpenCode Go's "limit is used up" is a quota limit** (`server/limits.ts`). Go answers a spent weekly limit with "Your OpenCode Go limit is used up. Extra usage is on, but your balance is empty…". None of Faro's phrases matched it, so the turn read as an ordinary failure: no limit card, no hand-off to the free twin, and the gateway was never marked spent, so the next route picked Go again. "Limit/quota is used up" now counts as a spent quota, and 2.0.1's hand-off to the free twin fires on the real message.
- **A swarm's planner moves to a lane with quota** (`server/hive.ts`, `server/hooks/turn-after.ts`). A planner cut by a quota limit used to wait two short cooldowns on the same gateway and then fail the whole swarm. Now a spent quota (or a limit still refusing after the cooldowns) marks the gateway spent and hands the plan to a new planner on the same model's free twin, or else on the best lane the router has with quota; the old planner is archived and Home follows the new one. A passing rate limit still waits and continues on the same model. The planner thread is never handed off by the general limit handler, which would plan the swarm twice.

### Docs
- New screenshots of 2.0.2 in `docs/screenshots/` (Home with a swarm's steps and a step's diff, New thread, the modes, the model picker, Faro Light), shown in the README and listed as the plugin's `media`. The 1.x screenshots, which no page showed any more, are gone.
- `docs/FLOWS.md`: the Swarm diagram has the planner's hop; the Quota limit text names Go's message.
- `OVERVIEW.md`: the first mode is called Single, as in the app, and the limit line says what happens by default.

## 2.0.1 — 2026-12-05

Four fixes found while checking 2.0.0 as a daily driver: the automatic hand-off when OpenCode Go runs out, the Rule of Two card, a swarm you can see and steer while it builds, and full access on custom providers.

### Fixes
- **OpenCode Go out of quota goes to the free twin on its own** (`server/limits.ts`, `server/hive.ts`, `isFreeTwin` in `shared/prices.ts`). Since 1.23 the router sends a thread whose Go model ran out to the same model's free twin (`opencode-go/deepseek-v4.1-flash` to `opencode/deepseek-v4.1-flash-free`). The automatic hand-off only fired for a lane of another vendor, and a twin has the same vendor by design, so with Auto hand-off on the thread waited for the weekly reset instead. The twin now counts as an alternative. A swarm step hit by the same limit hops to the twin first, then to another vendor at the same tier, as before.
- **The Rule of Two card shows again** (`client/cards.tsx`). 2.0.0 drew `faro-taint` as nothing, so a full-access turn that read untrusted content, touched a secret and sent data out left no trace in the chat. The card is one line in red with each leg under it (secrets masked), in English or Spanish.
- **A swarm stays on Home while it builds** (`client/live.tsx`, `server/hive.ts`, `shared/hive.ts`). Once the plan was in, the planner went idle and the swarm's line with Stop left Working; the workers, each in its own workspace, filled the list instead, and their own line found no swarm. Now the daemon writes the swarm's state on its planner's mark (`state` in `faro.hive`), Home keeps that row under Working until the swarm ends, and workers get no rows of their own. `faro.hive.read` takes the swarm's `id`. The line shows steps done and total, **Stop** while it runs, **Retry N** once it ended with failed steps (the line stays under Done), and **Steps**: each step with its state and model, and **Diff** for a step that started (files with lines added and removed, then the patch's first 80 lines). A swarm a daemon restart stopped brings its planner's mark up to date at the next read.
- **Full access by default on custom providers** (`modeBase` in `shared/contracts.ts`, `server/hooks/lifecycle.ts`, `server/fleet.ts`). A provider that extends another (`claude-orq` extends `claude`, `codex-lean` extends `codex`) had no modes in Faro, so **Full access by default** left it in its default mode, and a hand-off from it in full access dropped to the default mode. It now takes the modes of the provider it extends, read from the daemon config, including a chain of them. A judge, council seat or critic on one still starts in its ask mode.

### Docs
- `docs/FLOWS.md`: the Swarm, What needs you and Quota limit sections say what changed.

## 2.0.0 — 2026-12-05

A rewrite of the client from scratch, and a backend cut down to the flows that matter. Faro now looks like a quiet part of Paseo: near-black, paper-white or midnight surfaces, hairline borders, one indigo accent, no animation, blur, gradient or shadow. The client bundle went from 1.9 MB to 243 KB and the server bundle from 2.1 MB to 1.1 MB. The TypeScript source in `client`, `server` and `shared` went from 568 files to 223.

### New client
- **New thread** (`client/compose.tsx`): one box with four chips under it: project, model, mode and worktree. The modes are Single, Orchestrator, Swarm, Arena, Council and Chat. With a hardware keyboard (the web with a mouse or trackpad) Enter sends and Shift+Enter adds a line; on a touch screen Enter adds a line. Faro remembers the last mode and worktree choice for all hosts, and the model you picked and the last project per host (a host with no pick starts on Auto). While you type in Single, Orchestrator or Chat, Auto's pick is worked out in the background (after 350 ms idle) and reused when you send, so sending makes a single `workspaces.create` call and opens the thread at `workspace_ready`. In a local test, the thread opened in about 1 s and a short answer from Sonnet arrived in 2.5 s. Auto routes by the mode and the folder: an Orchestrator routes as a plan (its checks track still follows the task's own kind), a chat never takes the top tier, and the project's `.faro` route rules apply before you send, not only after. The hint under the box says it plainly ("Opus 5.5 · plans"). The project chip's menu gets a search field from seven projects, keeps **No project** (a chat, in any mode) and ends with **Add project**.
- **Model picker** (`client/picker.tsx`): opens at once from a cached fleet snapshot (memory, then `localStorage`, refreshed in the background). It has search, ↑/↓/Enter, recent models first, models grouped by provider, each quota's "N% left", and the effort row.
- **Home** (`client/home.tsx`), in place of Mission Control. From the top:
  - **Main agent:** a long-lived Orchestrator you talk to from Home. The first message starts it in your last project (the chip beside the box picks another, or Chats), routed as a plan for that folder, or on your picked model. Later messages go to the same thread. A main agent keeps its tools even in Chats (`faro.main` metadata): only plain chats get the lite turn. Home shows its status, routed model and last recap; Open and New main agent sit beside it.
  - **Now:** *Needs you* (Allow/Deny, lettered options, and the decisions below), *Working* (crew, model, a swarm's progress with Stop) and *Done* (recaps, Archive). It sits right under the main agent, before the figures, with Plans beside it on a wide screen. The line under the title says what to do next: answer what waits, or start something.
  - **Decisions** (`faro.home.decisions`, `server/decisions.ts`, `client/decisions.tsx`): what waits on you besides a permission, in the same Needs you list. A PR under care that is ready with Merge when ready off, whose merge was held, or that is red with nobody fixing it (CI or comments that don't wake the agent, or wakes used up), read from its last look with no GitHub call. The PR of each thread in Now, read with `gh` at most every two minutes per folder, never for a folder outside git. And `/interrogate` findings that reproduced in the last day. **Merge**, **Merge anyway**, **Fix** and **Send to the agent** use the RPCs those flows already had; **Dismiss** hides a row on this device.
  - **Plans:** each subscription's windows as quota used, amber from 60 % and red from 85 %, with each reset time.
  - **Figures:** turns and tokens today and this week, turns that failed today (when any did), and what your plans covered this week at API prices (when it is above zero).
  - **Activity:** turns per hour over 24 hours, or per day over 14 days. Hovering a bar shows its time and tokens.
  - **Models:** each lane's share of the week's tokens, in its vendor's series colour, named the way people say it ("GPT-6.2 Sol", "Opus 5.5").
  - **Agent graph:** Faro → projects → threads → the workers each thread started, over the last day, as a tree of live nodes. It shows only once a thread has started workers.
- **Turn log** (`server/stats.ts`, `shared/home.ts`, `faro.home.stats`): one row per finished turn: when, lane, vendor, tokens, price, seconds, how it was paid, mode, and whether it failed. The log is kept for 30 days in `faro-stats.jsonl`, one appended line per turn. Home's numbers come from it. "Today" is the client's day.
- **Sidebar** (`client/sidebar.tsx`): a "Needs you" section, then projects, each with its last three threads by activity. Projects lists only what is current: a project stays while one of its threads needs you, works, failed, finished unread, is open, or was asked something in the last 48 hours. The rest (yesterday's scheduled runs, last week's chats) sit under "More projects"; History and Search still have them. A project's row shows a folder icon; its + for a new thread appears on hover (always, on a phone), and a thread's Archive does too. It makes no RPC and reads only live client state. A thread that needs you is listed once, on top, not again under its project, and its project stays in Projects. **Pin** a project (on hover, kept on the device) and it sorts first and stays in Projects even when idle. An idle project opens to its last three threads instead of starting a new one; its + still does. In the header: Home (with a count of what needs you) and New thread.
- **Add project** (`client/project.tsx`, `server/projects.ts`): one field that takes a folder on the host, a git URL or `owner/repo` (cloned as a background job, with git's own progress shown live), or a name (an empty project with git). It lists your recent GitHub repositories when `gh` is signed in. When it finishes, New thread opens on the project.
- **pstack** (`client/check.tsx`): `/interrogate`, `/blast-radius` and `/verify-setup` (and the Command Center) open one screen that runs the check and shows its report.
- **Chat cards** (`client/cards.tsx`) are one quiet line each: delegated thread, quota limit (with Start and the hand-off; a hand-off onto a model that bills extra credits asks for a second tap, "Spend credits: X"), model switch, loop warning, council step, arena, an answer's lettered options as buttons, the turn's time and tokens, outage and hand-off. Kinds that older versions wrote into threads are drawn as nothing, so old threads stay clean.
- **Settings** use Paseo's own settings rows: routing preset, OpenCode spend (free, free and cheap, or any model, so a value set in the file reads back as itself), five behaviour switches, **When a plan runs out** (automatic hand-off, what to do when a vendor is down, paid credits), two notifications, projects folder and language.
- Three deep themes on one electric indigo. **Faro Dark** is ink black with an indigo cast (#08080C, cards #101017, a darker sidebar #040406) and #6F63FF. **Faro Light** is a cool paper page (#F4F4F7) with white cards on it, a zinc sidebar, near-black text and #3A43C9. **Faro Midnight** is a deep navy (#050913) with #3F7DFF. Every text tier clears 4.5:1 on its page, its cards and the sidebar's selected row, the faintest included, and so does the accent; white on the accent clears 3.7:1, for the bold text buttons use. Strings follow the app's language (Paseo's `client.i18n.locale`), with Spanish built in.
- **Chart colours** (`series()` in `client/kit.tsx`): eight series in a fixed order (indigo, orange, aqua, yellow, magenta, green, violet, red), each with a light and a dark step, checked for colour-blind separation (adjacent CVD ΔE ≥ 9) and contrast. A vendor and a mode each keep their colour, whatever their rank.
- **Nothing polls a hidden page.** Home's figures (30 s), quotas (60 s), a swarm's progress (5 s) and the "3m ago" clock skip their work while the tab or window is hidden and catch up when it shows. A finished swarm stops asking.
- The agent graph reads every thread's workers in two grouped queries, instead of two queries per thread, and a worker node reads only what it draws, so a streaming worker no longer redraws the graph on every token.
- Home builds each date and time format once instead of on every render, and a phone's first frame is already the narrow layout.
- New thread no longer asks the daemon to warm an empty folder when no project is picked.
- After a daemon restart, the clock that re-arms waiting resumes and outage retries now uses the boot connection too, so it no longer waits for some hook or RPC to run first.

### Closing the loop
- **Review panel** (`client/review.tsx`, Command Center → Review): a workspace tab for after an agent finishes, centred at 1,120 px on a wide screen. Its header says who comments go to and has two actions: **Start an agent** in a workspace that has none (routed for the folder; pending comments become its first message, as **Send to a new agent**) and **Interrogate**, pstack's two-vendor check on the diff, whose findings land below. From the top:
  - **Pull request:** `#123` and its title (opens the PR), draft or review state, passing, failing and running checks, and open comments, from `faro.pr.strip` every 60 s. **Fix** sends the failing checks and open threads to the agent (`faro.pr.fix`). **Merge** merges (`faro.pr.merge`, a squash), and when something holds it (a skipped test the diff added, a secret, hidden characters or a lookalike package nobody kept), a second tap, **Merge anyway**, merges past it. **Auto-fix** turns PR care on, and **Merge when ready** lets it merge once the checks pass, nothing is open and the review is approved or not required; a hold waits for you, with one push. With no PR the strip hides, since Paseo's Commit button covers the steps before one.
  - **Findings:** the last `/interrogate` result for the folder, each finding with Send, plus Send all.
  - **Suggested rules:** see Loop 3 below.
  - **Changes:** the uncommitted files or the last turn's, each diff fetched only when opened, 400 lines at a time. Click a line to comment (tap, on a phone); line numbers and markers no longer squeeze out of an empty gutter. Comments pile up as chips and **Send N comments** sends one message with `path:line` and the quoted line for each, steering a running agent instead of interrupting it. **Put in composer** puts the same text in the agent's box so you can add words first. Closing the tab with comments pending asks first.
- **PR care is wired again** (`server/pr-wire.ts`). `faro.pr.read`, `faro.pr.fix`, `faro.pr.merge` and `faro.pr.care` sat in a file nothing registered. They now run, plus the light `faro.pr.strip` and the "waiting on checks" line after each turn. A review in which only bots commented is kept as context and wakes nobody; a person's change request still wakes the thread. CI fixes and timer nudges are capped at 3 each since CI last passed. After 10 wakes that bring only comments, the care leaves a card, sends one push and stops waking. Archived threads never wake.
- **Checkpoints** (`client/checkpoints.tsx`, `/rewind`, Command Center → Checkpoints). The checkpoint Faro takes every turn had no screen in the rewritten client. The screen lists the last ten turns: **Restore** (two taps) puts tracked files back to the turn's start, moves the branch back over later commits, saves what was there as a stash and puts your prompt back in an empty box, with Undo; **Branch from here** starts a new thread on the same model in a new worktree, with the tree from before that turn and a `.faro/branch.md` note of what was asked so far. It starts no turn: you write its first message. Files the turn created stay put unless you tick **Also move the N new files to the trash** on the armed row: each checkpoint now keeps the list of untracked files from before the turn, and the files that appeared since (untracked, not ignored, not under `.faro`, inside the repo, no link followed out, not edited before the turn) are copied into `.git/faro/trash` and only then removed. Undo puts them back without overwriting anything. More than 2,000 is refused whole, a checkpoint from before this does nothing, and the trash is pruned after 30 days. Restore waits while the agent works and refuses a turn that began on another branch; if another agent works in the same folder, the first Restore is refused and one more tap forces it.
- **Arena card:** in the candidate Faro picked by the check, the card says why (only one passed, the closest, or the same change) and offers **Judge anyway**.

### Loops with counters
Following the closed loop in the brief (build, auto-heal, cross-vendor review, a verified diff) and the research in it: a model's self-correction needs an outside signal, every loop needs a counter, and a second vendor is cheap insurance, not proof.
- **Swarm escalates to another vendor.** The escalation rung passed no vendor to avoid, so a step that failed twice on one vendor could escalate to the same vendor (the −8 avoid penalty could even push every other vendor under the cut-off). It now takes the best lane of another vendor and falls back to the same one only when no other is usable.
- **A frontier rung in Swarm.** After a failed escalation, a step gets one more try on a max or ultra lane of a vendor that has not tried it, capped at 10 % of the steps (at least one) and skipped when the spend rule or the swarm's budget forbids it. Its prompt lists every earlier try (lane, rung, the check's failing lines or the files out of scope) and what is still owed. The router learns from the rung that finally passed.
- **A cross-vendor review at the end of a swarm** (`server/hive-review.ts`). Once every step has merged and the gate passed, one reviewer from a vendor that built none of the steps (else the one that built the fewest) reads only the diff (≤ 60 KB) and the goal, with an 8-minute cap. Findings whose repro command fails get one fixer, not from the reviewer's vendor if that can be avoided, with a 10-minute cap. The fix is kept only if the check passes, at least one repro now passes, no test was weakened and the repo is still trusted; otherwise the worktree goes back to before the fix and the findings are reported open. Anything the reviewer itself edits is undone. It needs a check Faro may run, two steps or more and a non-empty diff, and the done note ends with one clause: "Review (GPT-6.2 Astra): 3 found, 1 reproduced, fixed."
- **Orchestrator strike ledger** (`shared/strikes.ts`). `faro_delegate` takes `retry_of`, and the daemon, not the lead, counts the tries per task: the vendors that failed are avoided, the second strike escalates a tier, and a fourth try is refused with "report to the user". A rate limit, quota stop or outage is not a strike, and a red check is one only when its output names one of the worker's own files. Caps: 2 fix and 2 review delegates and 6 write tries per task; for an isolated orchestrator also 12 workers and 30 minutes from its first worker.
- **A retry gets the evidence.** When a try counted as a strike, the next one starts with the tail of Faro's own check run (or the blocker it reported) and the files it changed, at most two tries and 1,500 characters, so the lead no longer pastes the failure.
- **Reviews forward only what reproduces** (`shared/review-format.ts`). An orchestrated review brief asks for findings with a `repro_cmd`, file and line, severity and a one-line fix. In a repo whose `.faro` files you trusted, or whose check you allowed, Faro re-runs each command (15 s each, 25 s per review) and forwards only those that fail as claimed, with a count of the dropped ones; anywhere else none runs and the findings go on marked unproven. This is the same rule as the project check's (`mayRunRepoCode` in `server/check.ts`), in an orchestrator's review and in the swarm's: a repo with no `.faro` files used to count as trusted, so a model-written `npm test` ran the repo's own script in a fresh clone. A command that fails only because it is itself broken (a program or npm script that is not there, a runner that found nothing, or a test file the command names that is missing or does not parse) proves nothing; a test that ran and failed because the code under test threw ENOENT, lost a module or has a SyntaxError still counts. Prose reviews pass through as before.
- **A measured footer** on the orchestrator's single wake-up: the last project check Faro saw in the folder, the diff's files and lines, and workers started, retried, repaired, escalated and refused, findings reproduced and dropped, and wall time. The daemon computes it, so the report is not only the model's word.
- **Loop 3: rules as proposals.** A reproduced finding whose fix reads as a general rule ("src/api/: Validate the limit parameter…") is saved as a rule candidate in project memory, at most three per review, never into the repo. Once a second thread raises the same rule, the Review panel offers it under **Suggested rules**: **Add to rules** writes it into `.faro/config.json` (and re-trusts exactly what it wrote) through the new `faro.memory.accept-rule`, and **Dismiss** hides it for good.
- **A green check must have run tests.** A check that exits 0 because its test runner found nothing (a misconfigured glob, a filter that matched nothing, test files deleted) used to pass every gate. `runCheck` now reads the runner's own summary (node:test, Jest, Vitest, pytest, cargo, mocha, go test), summed over the whole output so a monorepo with one empty package is fine, and when it ran zero tests in a repo that has test files (`git ls-files`) it returns red with a `vacuous` reason and a first line saying so. A repo with no tests yet, a check that is not a test runner and a git that cannot answer are left as they were.
- **A lane that fails twice sits out the swarm.** Faro keeps a tally of each lane's verdicts per swarm. A lane that has failed two steps, and more than it has merged, gets no new step of that swarm while another lane can take it, and the step's note says which lane it was kept off. It works without the router's learning, and a try cut short by a provider limit never counts. When it is the only lane left it is still used, as before.

### Attention and touch
- **Thread states in the sidebar** (`client/lifecycle.ts`), worked out from each agent, never set by hand: *Needs you* (amber dot, and the pending command or question as the second line), *Working*, *Failed* (red), *Unread* (bold title, no badge) and *Settled* (muted). "Seen" is kept per agent on the device. A thread no longer jumps to the top each time it starts or finishes working; rows sort by your last message.
- **Archive with undo:** a row shows "Archived · Undo" for five seconds before archiving, in the sidebar and on Home.
- **Touch:** the project "+", Archive and the like stay visible where no pointer can hover (`canHover`, `(any-hover: hover)`). Compact buttons get a 40 px touch target. The model, project and mode pickers open as a bottom sheet on a phone (`Popover sheet`), inputs use 16 px there so iOS does not zoom, and the picker's search no longer pops the keyboard over the list.
- **Keyboard on Home:** `j`/`k` (then the arrows) move through Needs you, Working and Done; `a` allows (or merges a ready PR), `d` denies (or dismisses findings), `f` fixes a red PR or sends findings to the agent, `1`–`9` pick an answer, Enter opens, Escape clears. They work on the web with a mouse or trackpad (not on a touch screen) and are ignored in inputs, dialogs and while Home is hidden. A hint line shows when the queue has rows.
- **Quiet while you are looking, again.** The 2.0 client never told the daemon you were at a window, so every push broke through and finishes were never batched. The web client now beats `faro.presence` every 30 s while its page is visible, focused and used, and says "away" once when it is hidden, loses focus or has had no input for 2 minutes. The daemon forgets a window after 90 s without a beat.
- **Quota in every composer** (`client/quota.tsx`, `addComposerItem`): a 22 × 4 px bar with the quota left on the plan that pays for that composer's model, amber from 80 % used and then with what is left in figures beside it (a phone has no tooltip), labelled like "Claude Max: 62% left, resets 18:00". It draws nothing when the quota is unknown.
- **Prompt history:** on the web, ↑ in an empty New thread box brings back your last prompts (20 kept on the device), ↓ goes forward.
- **Accounts in Settings:** a read-only list of the logins Faro can hand a thread to when a plan runs out. The detected routing preset now also compares auto hand-off and auto checks.
- **Accessibility:** a focus ring on buttons, chips and rows for keyboard users only, roles and selected or expanded states on rows and menu items, labels on icon buttons, and tabular figures for counts, times and tokens.

### Routing
- A free or preview lane you list as a workhorse is offered in the model picker and named to the lead among its workhorses. Before, OpenCode's $0 DeepSeek Flash twin, a workhorse in the presets and the defaults, was hidden from both as "experimental", so leads never asked for it by name.
- A new first preset, **Every subscription** (`all-subs`). Opus plans and debugs, GPT-6.2 Astra reviews, Gemini (Antigravity, on Google AI Pro) designs UI. Codex Sol, Sonnet, OpenCode Go's DeepSeek Flash and its free twin build. Free models explore. When one plan runs low the next takes over, and the hand-off reaches every agent. Providers that are not signed in are skipped.

### Faster first token
- `faro.project.warm` reads the chosen project's check, `.faro/config.json`, the provider list and the settings as soon as New thread picks a project. The open hook then finds them cached: cold, those reads took about 90 ms; cached, under 1 ms.
- The open hook no longer runs the git-history tools (`faro_why`, `faro_ripple`, `faro_affected`, `faro_contract_changes`, `faro_similar_code`), their commit-count read or the fragile and house notes. Fewer tool schemas ride on every turn.

### Removed
- The whole 1.x client: Home, Inbox, Next, Recall, Why, the onboarding wizard, the Overview panel, the swimlane, generative UI, themes and wallpapers, and the composer pills.
- Server features that only served that UI or were never used day to day: collision radar, written-twice, breaking-for-clients, affected tests, ripple, provenance, house checks, fragile files, env settings, proof lab, mission contract and its questions, quota harvest (Someday), ETA, turn profile, build size, does-it-start, new problems, benchmarks, split into a stack, token pack, "Approve for me", the side chat and the Spanish interface pack served by the daemon.
- The swarm's RPCs moved out of the deleted contract wire into `server/hive-wire.ts`.
- **RPC handlers: 209 registered before the rewrite, 56 now.** About 60 of those that went had no client caller: guided review and its marks, "Approve for me", file claims, hand back, issue intake, queue actions, schedules from the app, screenshots and visual pins, the house and fragile notes, registry and agent-file scans, doctor, logs, insights, wallpapers and scenery, profiles, worktree listing and setup, trust and repo configuration from the app, digest, the track table and the rule-of-two reset. Server modules went from 165 to 117 and contract files from 29 to 7, and `Spend` no longer keeps a second per-day ledger beside the turn log.
- Code that nothing used after the rewrite: the Captain home, quick commit and swimlane RPCs (and `server/swimlane.ts`, `shared/swimlane.ts`), the write-only Insights counters, the before/after screenshots of UI turns that drew no card, the syntax cache's idle evictor, and two metadata keys nobody read (`faro.turnEnd`, `faro.layer`).
- Tests for the removed code went with it. Tests that covered both removed and kept code were trimmed to the kept parts.

### Kept
Routing and the fleet, Orchestrator (isolated orchestrator, checks track, review hand-over), Swarm, Arena (with its judge), PR care, Council, pstack, limits with auto-resume, hand-off and other accounts, outage retry, attention, pushes, digest and quota pace, loop and same-file guards, safety holds, the rule of two, per-turn checkpoints, project memory, learned routing, schedules, auto-archive and worktree setup (ports, ignored files).

### Fixed
- A passing 429 no longer parks a whole vendor for days. Faro treats a limit as a real quota stop only when the plan's usage report says the window that stops it has 2 % or less left (then it waits for that window's own reset), or, when nothing reports a window for it, when the message itself says the quota is gone. Any other rate limit retries on its own after the time the provider names (at least 10 s, at most an hour) or about two minutes, and marks nothing out. One that keeps coming back with no turn completing in between (a fourth time) stops counting as passing and marks the provider out for 30 minutes. A turn that completes lifts a mark left behind.
- A lane with its quota used up is never picked over a healthy one. A pin, your word in the ask, a workhorse or a learned nudge used to lift a 0 % lane over the "no quota" line; a drained lane (a window at 2 % or less, or its login marked out) now scores −40, more than any of them can add back. A swarm's "this provider keeps rate-limiting" hint stays a soft nudge (−12 on paid lanes), so a one-vendor swarm can still use its lane.
- Two logins of one vendor (say `claude` and `claude-work`) no longer share a limit. Each reads its own usage and is marked out on its own; a login with no usage source of its own still falls back to its plan.
- A provider that extends OpenCode is held to the same free or cheap spend rule, Go scope and gateways as OpenCode itself.
- Add project: a source that starts with a dash (`--upload-pack=...`) is refused instead of being handed to `git clone` as an option, and the clone now ends its options with `--`.
- The trust hash of `.faro/` command files can no longer be forged by moving one file's header into another file's body. A repo you already trusted stays trusted and is saved under the new hash the first time Faro checks it; files with a NUL byte ask again.
- The outage retry no longer cancels itself because Faro's own "continue" counts as a message from you. Only a message you write ends it.
- A resume or a same-vendor move re-checks that the thread is still Faro's right before it sends or creates, so a turn you started in between is not run over.
- Files copied into a new worktree must resolve inside the repo, including through a linked folder, on both the source and the worktree side.
- Swarm: a plan that names `src/**`, `src/*.ts` or `.` in a step's files no longer fails every rung on scope, nor runs that step beside steps that touch the same files.
- Swarm: a worker that commits its own work is no longer judged "changed nothing", and a worker that switches branch in its worktree has its step merged instead of dropped without a word.
- Swarm: a step whose branch holds another branch's commits (a worker that branched from `main`, or merged it) is refused before merging, even with a wide scope such as `src/**`. The repair turn names the commits and the step's own branch to go back to.
- Swarm: the token and cost ceiling is read afresh before each escalation and frontier turn, not only after a step ends.
- Swarm: reloading the plugin archives the swarm's running workers, as Stop does; Retry also re-runs the steps skipped because a step they need failed (only once every step they need is run again or already merged); after Stop and then Retry, a worker still in its check no longer comes back to life.
- Swarm: a step whose commit was undone in the index (a staged revert) counts as changing nothing, and a route folder such as `app/[slug]/` in a step's files is a name at the scope gate, not a glob that widens the step to all of `app/`.
- Council: archiving the chair ends the council. Its members are archived and late answers no longer start a new round.
- Arena: the automatic pick no longer chooses a candidate whose turn failed.
- `faro_result` on a timeout says "still working" without the agent's half-written text.
- The "provider is down" card has its buttons back: **Retry now** and **Another model**, one action at a time, while the thread still carries the outage. In 2.0 it was one line, so `faro.outage-act` had no caller.

## 1.26.1 — 2026-12-04

A hotfix for Paseo 0.19.1, where the desktop app could freeze at startup, plus a router fix and a "Neon + Opus" preset for a Claude Team plan, Gemini AI Pro (Antigravity) and OpenCode Go/Free side by side.

### Fixed: Paseo 0.19.1 focus trap
- Paseo 0.19.1 draws its own modals, such as the plugin execution approval, into `#overlay-root` with a global focus trap. A react-native `<Modal>` brings react-native-web's `ModalFocusTrap` with it. When both were on screen they passed focus back and forth every microtask, and the Electron renderer froze at over 100 % CPU and 1 GB of RAM. The usual trigger was the startup intro.
- `hostOverlayOpen()` and `watchHostOverlay()` (`client/web/overlay.ts`) detect a host overlay. Faro's four react-native Modals (the intro, `Popover`, the pins viewer and the screenshot lightbox) no longer open while one is up, and close at once, with no exit animation, when one appears.
- `tests/overlay-guard.test.mjs` covers the detection and checks that every `client/*.tsx` file importing `Modal` from `react-native` uses both guards.

### Fixed: router
- Workhorses no longer hijack quality and escalated picks. The +5 workhorse / −2 "kept for heavy work" lean on builds, reads and quick jobs now steps aside under the `quality` strategy and on escalations (a swarm's cheap escalation, which only goes one tier up, keeps it), so the cascade's Frontier rung lands on a max or ultra lane (Opus, Sol, Neon) instead of DeepSeek V4.1 Flash (`shared/router.ts`).
- `routeOverrides` take the same `<glob>[@effort]` form as workhorses, parsed by the shared `splitHorse`/`matchesGlob` (`overrideMatch()`): `"antigravity*/*neon*"`, `"claude/claude-opus-*@xhigh"`. The pinned effort still yields to a critical job's `effortCeiling`. An explicit glob may pin an ultra lane (`"claude/claude-fable-*"`) like an exact key does; a bare provider pin (`"claude"`) still never does. A pin no available lane matches (no `agy` CLI, say) falls back to normal routing.
- An ultra lane with its own included window (`weekly_model_fable`) at or above the reserve is no longer billed as extra credits on plans, reviews, hard bugs, the `quality` strategy or an escalation. With no such window, a provider error or the window under reserve, it keeps the −10 "pin it in settings" penalty. Harvest still never takes an ultra lane.

### Neon + Opus preset
- A fifth onboarding preset, **Neon + Opus**: Antigravity's Gemini Neon plans and designs, Fable reviews, Opus at xhigh takes hard bugs, and Opus (medium), Sonnet (xhigh), DeepSeek Flash, its $0 twin and Gemini Hydrogen build. It writes its `routeOverrides` and `routeWorkhorses`; the other presets leave yours alone. Step 2's live preview and 3-rung cascade use the preset's own pins, and the preset cards wrap three to a row.
- The same tuning is a Settings route preset, **Neon + Opus & Fable** (`neon-opus`, `shared/route-presets.ts`), with Spanish strings for both.

### Tests
- `tests/router-neon.test.mjs` covers the frontier rung, glob and `@effort` pins with the Antigravity fallback, the included Fable window (and P09: no window still means no ultra), harvest, and both presets.
- `tests/perf-budget.test.mjs`: the live bundle activation budget is 150 ms under CI (50 ms uncontended), matching the p50 headroom for shared 2-vCPU runners.

## 1.26.0 — 2026-12-04

A four-step setup wizard, answers that draw their own tables and charts in a compact ChatGPT-web layout, and a lighter plugin: it activates in about 1 ms, highlights code in Rust/WASM instead of Shiki, and keeps memory nearly flat as worktrees multiply, with no artificial limits.

### Onboarding
- `/onboarding [look|router|workflow|ready]` opens a four-step setup wizard: Look & feel, Models & router, Workflow, Ready. It is also in the Command Center, and Home shows a first-run banner.
- Every choice maps onto settings that already exist; the wizard adds no behaviour of its own (`shared/onboarding.ts`, `client/onboarding.tsx`).

### ChatGPT-web Generative UI and Compact chat
- An assistant answer that holds a table, a checklist or a ` ```faro-ui ` block is drawn as interactive widgets inline with its prose: `table`, `steps`, `kpi`, `chart`, `compare` and `callout`, with CSV export, numeric-aware sort and filter (`shared/genui.ts`, `client/genui.tsx`).
- `parseGenUi()` keeps plain prose on a few `indexOf` calls: 0.0013 ms p95 on prose, 0.054 ms p95 across 5 inline widgets (`scripts/bench-perf.mjs`).
- Compact chat, on by default, gives the transcript the ChatGPT-web rhythm. Turn it off in Settings for the roomier layout.

### 180 Hz compositor motion
- The plugin CSS fits a 5.55 ms frame budget: 0 stepped keyframes, 0 hot `box-shadow` transitions, `content-visibility: auto` on user and assistant turns, and `contain: layout style paint`.
- `data-faro-still` and `prefers-reduced-motion` freeze motion. This covers Faro's own CSS and render work; the frame rate you see still depends on the display and the host's Electron compositor.

### ~1 ms lazy init and Rust/WASM syntax highlighting
- `contribute()` activates in 0.73–1.20 ms p50 (20 runs; 0.61 ms min). WASM init and RAM telemetry start on `setImmediate`, and unloading leaves 0 deferred work behind.
- `@shikijs` is gone. A zero-heap Rust/WASM scanner for the 14 `SYNTAX_LANGS` (`native/faro-core/src/syntax.rs`, a 59,458-byte `.wasm`) takes its place. The server bundle drops from ~2.51 MB to **~2.13 MB**, and activated RSS is **96.7 MB** (26.4 MB heap used).

### O(1) multi-subagent memory, with zero artificial limits
- `faro-native` has a native `common_dir` op. `affected`, `cochange` and `twice` share one immutable index per `commonDir@head` across every linked worktree, and `twice` keeps its corpus as a packed `Uint32Array` CSR.
- Measured with `scripts/bench-ram-swarm.mjs` over 20 worktrees: 0.0154 MB extra heap per extra worktree, 0 refused.
- `RamGuard` (`server/ram-guard.ts`) is telemetry plus idle cleanup of stale caches. It never disables `WorktreePool` and never throttles parallel agents.

### `compressToolOutput`
- A general condenser for any tool or worker answer (`shared/compress.ts`). On a mixed npm, bundler, node-test and diff sample it saves 94.1 % of tokens (5,098 → 300, 6.9 ms) and keeps every error, `file:line`, count and exit code.

## 1.25.0 — 2026-12-04

A big job now goes to an isolated orchestrator, and your main session wakes once, when the job is done. Three rigor commands check a diff before you trust it, and the README was rewritten from scratch.

### Wave 1: the 3-layer isolated orchestrator ("1 wake-up")
- `faro_delegate({ orchestrate: true })` starts an isolated sub-orchestrator. The main session stays free and gets no intermediate checks steers.
- The orchestrator keeps its turn open and runs build, checks and per-slice reviews in parallel. It collects workers with a batch `faro_result({ agents })` and does one fix round.
- Delegated review results go to their own lead, the orchestrator, never the main session above it. A main session that already collected its orchestrator gets no second wake-up.
- Orchestrator id sets are bounded (500), and `fleetSizes()` reports them.
- Mission Control has a **Swimlane**: one orchestrated job drawn as a Gantt chart on four tracks (`shared/swimlane.ts`, `server/swimlane.ts`, `client/mission/Swimlane.tsx`).

### Wave 2: rigor on demand (after pstack)
- `/interrogate [intent]`: two read-only adversaries on different vendors try to break the working diff. A finding is kept only when its command, re-run read-only in the repo, proves it. Style nits and unproven claims are dropped and counted.
- `/blast-radius`: sorts the branch diff onto the boundaries a grep can't follow (wire contracts, shared types, WASM/FFI, the native sidecar, hooks, config, UI) and gives an L1–L5 proof level.
- `/verify-setup`: works out how to launch, check, drive and clean up the app from its own files, and writes `.faro/verify.md`.
- All three run only when you ask, in the Overview panel's rigor row or from the composer. A normal lead pays 0 Turn-1 tokens for them (`shared/pstack.ts`).

### Wave 3: Turn-1 cut, UI polish and docs
- Always-on prompts shrank: `DISCIPLINE` 255 → 212, `mainNote` 906 → 455, `ORCHESTRATOR_NOTE` 333 → 230 tokens. A lead's Turn-1 overhead is 1,208 tokens (652 open-hook notes + 556 tool schemas), and a Fastlane small task pays 40.
- UI polish: micro-interaction CSS with a reduced-motion guard, a wallpaper scrim at WCAG AA contrast, vector feature glyphs, optical tracking in the Home hero, and a capability sheet with 27 capabilities in 4 pillars.
- New screenshots in `docs/screenshots/` (`scripts/render-screenshots.mjs`), and a ground-up README with the 3-layer diagram and the measured benchmarks.

## 1.24.0 — 2026-12-04

Faro routes on quality per dollar and paces itself against the 5-hour session, spends far fewer tokens before the first answer, and is hardened for 24/7 use, with formal invariants behind it.

### UI/UX: Liquid Glass 2.0 and an Apple-minimalist Home
- Layered depth tokens and spring transitions.
- A `TelemetryRibbon` in the mission header, and a sticky `ShipBar` that holds at 375 px.
- Diff pills at WCAG AA contrast.
- Home has a capability dock and a Bento sheet.
- The Routing Simulator shows the 3-rung cascade and a blended price view.

### Quality/price routing and turn-1 efficiency
- `faro_inspect` and a zero-exploration context capsule.
- `classifyFlight` and `capThinkingOption`; small tasks get less effort.
- `valueEfficiencyBonus` in the router, and a 5-hour session burn guard (`sessionPace`, `sessionRemaining`).
- `cascadeLadder`: fast → balanced → frontier.
- The turn-1 token tax of a lead is 38.9 % lower (1,976 → 1,208 tokens).
- `compressCheckOutput` cuts check-log tokens by 92.7 % (`scripts/bench-ab.mjs`).

### 24/7 hardening, speed and formal verification
- `WorktreePool`; tree-keyed LRU caches for `affected`, `twice`, `cochange` and git; the UI's shared feeds are deduplicated.
- `Track.flush()`, with `costUsd` filled in automatically; native v2 git operations.
- A 2,000-cycle soak script (`scripts/soak-247.mjs`) and an offline A/B benchmark (`scripts/bench-ab.mjs`).
- 33 property-test families from the bug history (`tests/prop-bugs-history.test.mjs`).
- Formal invariants of `shared/*` (`docs/INVARIANTS.md`), with all 5 counterexamples found (O1–O5) fixed. The last, O2: a lone UTF-16 surrogate now counts as one punctuation symbol in both the JS and the native token scanners, so completing it never lowers `estimateTokens`.
- An AST `arch-lint` suite.
- Docs pruned after a blinded 3×3 ablation: 71 % less prose overall, 97 % less excluding `docs/FLOWS.md`.

## 1.23.0 — 2026-12-04

Faro now keeps OpenCode to free and cheap models, and falls back to a model's free twin when a gateway runs out. Home gains Single agent and Orchestrator modes. Swarms survive rate limits and restarts, and the app is lighter and readable at AA contrast.

### Measured, with the daily routing
Four arms on the same host, all with a Claude Sonnet 5.5 lead at medium effort and no permission prompts:
- Faro Single agent;
- Faro Orchestrator, with workers on free or cheap OpenCode models;
- plain Paseo;
- plain `claude -p`.

There were four tasks: shop, invoice refactor, event bus and cache debugging. Correctness is a cross-test matrix: each arm's code runs against the test suites every earlier round wrote for that task, 5 to 18 suites each. A suite that hangs counts as failed. Cost is the API-equivalent price of the Claude transcripts; free OpenCode workers cost $0.

| | Time | Cost | Correctness |
|---|---|---|---|
| Faro Single agent | 280 s | $1.04 | 97.5 % |
| Faro Orchestrator | 317 s | $1.11 | 97.7 % |
| plain Paseo | **238 s** | **$0.97** | 97.7 % |
| plain Claude Code | 254 s | $1.18 | 94.9 % |

- **Against plain Claude Code:** Faro is 12 % cheaper, sends less fresh input per task (35–41K tokens against 40–52K) and keeps correctness higher. Two hidden suites hung on plain Claude Code's event bus. Faro is 10 % slower.
- **Against plain Paseo:** on tasks this short (half a minute to two minutes each), Faro is not ahead. Single agent costs 7 % more and takes 18 % longer for the same correctness, and Orchestrator is the slowest arm.
- **Caveats:** one run per cell; the same task has varied 2.4× between runs before.

The bench also caught a bug, fixed here: a Single agent started from the CLI still got a checks track.

### Only free or cheap OpenCode models
- **`routeSpend`, `cheap` by default: a hard rule over every route, pin and ask.**
  - OpenCode Go draws on a weekly dollar limit and Zen bills per token. Faro keeps to models that cost nothing or at most $0.20 in and $0.70 out per million tokens: DeepSeek v4.1 Flash, Hy4 Flash, MiMo Flash, GLM 5.3 Flash, Qwen 3.8 Flash, MiniMax M3.1 Flash, GPT-6 Luna, Haiku, and every `-free` model.
  - Prices are models.dev's of 2026-12-04, in `shared/prices.ts`. A model the table doesn't know counts as expensive.
  - `free` keeps OpenCode to $0 models; `any` lifts the rule. Subscriptions you sign in with are not priced.
  - In **Settings → Routing → What OpenCode may cost**.
- **Free models are scored by what they are.** One with a track record (DeepSeek, GLM, Qwen, MiniMax…) gets a small lift for builds, reads, quick jobs and reviews. A stealth or alpha model gets none, and loses points on plans, hard bugs and UI. Before, stealth free models could top plans and reviews.
- **Labs, not gateways.** Reviews tell apart the labs behind OpenCode (Zhipu, Alibaba, MiniMax, Xiaomi, Tencent, Moonshot, xAI, NVIDIA, Meituan), so "another vendor" holds between OpenCode models too.
- **New default workhorses:** DeepSeek v4.1 Flash on Go at `max`, its free twin on Zen, Gemini Hydrogen through Antigravity, and the latest Sonnet. A stored list is kept as it is. `routeWorkhorses` now takes at most 16 globs of 200 characters with three `*` at most.

### When a gateway runs out
- **The whole gateway is marked out**, not only the thread that hit the limit: until its reset, six hours when none is given, eight days at most. Its paid lanes drop 12 points on every route.
- **The free twin first.** The limit card's Continue on and a quota hand-off go to the same model's free twin (`opencode-go/deepseek-v4.1-flash` → `opencode/deepseek-v4.1-flash-free`) when there is one, else to another vendor.
- **A swarm worker that hits its quota** now follows Hand off on quota; it used to stay pinned.

### Single agent and Orchestrator
- **Two new tabs on Home.**
  - **Single agent:** one agent, no Faro delegation tools, no checks track. The fastest on small tasks.
  - **Orchestrator:** the default, replacing Project. It gets the delegation tools even with routing tools off, always starts the checks track, and its notes carry the crew's three loops: a build-and-test gate with one retry, a two-strike cap before a step goes up a tier, and rules worth keeping saved with `faro_note`.
  - From the CLI: `paseo run --label faro.crew=solo` (or `orchestrator`).
- **Small specs work alone.** A spec of 1.7 KB or less gets no checks track, and a review the lead delegates is skipped at once. On the DeepSeek bench, every small spec lost time with a track (+17 % time, ×2.2 cost), and every spec of 1.9 KB or more won (−15 % time).
- **The review reaches a working lead.** When a review the lead delegated finishes while the lead still works, its findings are steered into the lead's turn once.
- **Checks and reviews take the best lane**, even when one agent already runs on it. The checks writer's effort is capped at medium.
- **No second run of a green check.** Once the project check passed on a tree, a request to run the same check on the same tree is declined once per agent.

### Routing simulator
- **Settings → Routing simulator.** Five presets: Balanced multi-vendor, Save Claude quota, Claude lead only, Max quality, and OpenCode Go & fast. Each shows the pick for all seven task kinds before and after, the top candidates with each factor's points, and an Apply button. Every preset keeps `routeSpend` at `cheap`.

### Swarms and parallel builds
- **A DAG view.** The swarm card switches between the honeycomb and a graph of the steps. A step opens its diff (up to 50 files, 120 KB), **Retry failed (n)** reruns only the failed steps in the worktrees they kept, and a rate-limited step shows "attempt 2/3, retry in 40 s".
- **Rate limits are not failures.** A 429 retries the same model up to twice with backoff (20 s base, 5 min at most, honouring retry-after). After that the step's checks and merge run again on its worktree without a model, then it moves to another vendor at the same tier.
- **Lanes per subscription.** At most three running steps each on Claude, Codex and Google, and four on DeepSeek and OpenCode, first come first served across swarms.
- **Two running steps never write the same file.**
- **Steps survive a restart:** each holds a 3-minute lease, and a step whose lease ran out is queued again with its worktree kept.
- **Parallel builds roll.** A step starts as soon as the steps it needs are merged, rather than a wave at a time. A dependency cycle is an error. Stop archives the agents at work, and a second start of the same build is refused.
- **Archiving a workspace stops its swarm or parallel build.**

### Fixes
- **No double resume:** a quota wait and an outage retry no longer both send "continue" to one thread, and turning outage retry off survives a restart.
- **PR care:** it never merges while unresolved review threads can't be read, works with GitHub Enterprise URLs, and stops watching after three failed reads or when the thread is archived.
- **House checks:** globs take at most three `*` runs and match in linear time. Untracked symlinks are not followed, and in `faro-allow` the longest matching name wins. A rule with four or more `*` runs no longer parses.
- **Subagent results** come back as one `faro-result {...}` line; the old fenced block is still read.
- **Paths:**
  - symlink and path containment in the proof lab, trust, safety, envs, twice, approve and the reviewer;
  - problem matching is no longer quadratic;
  - many double-tap and race fixes.
- **Scope on Windows:** a swarm step's scope check ignores case there.

### Lighter and faster
- **Smaller bundles.** The app is 11 % smaller (2.05 → 1.82 MB) and the daemon 6 % (2.44 → 2.30 MB).
  - The Spanish interface now comes from the daemon, cached per host. The first Spanish load shows English until it arrives.
  - The 14 Shiki grammars and 2 themes ride gzipped.
- **Native git sidecar (Linux arm64).** One `faro-native` process answers the git reads Faro does most (top, head, status) instead of a `git` process per read.
  - It is used only when the binary's SHA-256 matches `native/faro-native/manifest.json`. Each kind of read is checked against the git CLI for its first three answers and turned off if the two disagree.
  - Other platforms use the CLI as before. `FARO_NATIVE=0` turns it off.
- **Long lists:** Mission Control and the sidebar show 50 rows at a time, with "Show N more".
- **Git-history tools stay out of small jobs:** quick and explore tasks, and folders with fewer than two commits.

### Sidebar and accessibility
- **Sidebar, after [Sidebar+](https://paseo.sh/plugins/finly/sidebar-plus):**
  - each row shows its branch (worktrees) and uncommitted `+12 −3`;
  - the view menu gains Collapse all, Expand all, and Jump to the open thread.
- **States are announced:** Faro's toggles, tabs and menus carry `aria-checked`, `aria-selected`, `aria-expanded`, `aria-disabled` and `aria-busy` (84 attributes on 71 controls), since the web app ignores React Native's `accessibilityState`.
- **Accent text meets 4.5:1:** links and "Show 25 more" in a theme's accent colour are mixed toward the text colour until they reach AA on every surface. Paseo's green `#20744A` reads as `#619C7F` on dark.
- **Mission Control's title** no longer shrinks to "M…" in a narrow panel.

### Never route to
- **`routeBlocked`: globs over lanes Faro never delegates to.**
  - This holds even when an agent asks for that model by name (`faro_delegate` with `model: "haiku"`) or a task kind is pinned to it.
  - With `claude*`, Faro never delegates to Claude: the main agent you started there keeps it, and delegated work goes to your other subscriptions when they have quota.
  - The settings lists hide blocked lanes; your own manual picks are not affected.
  - Up to 16 globs, in **Settings → Routing → Never route to**.
- **The checks hint no longer names Haiku when Haiku is blocked.** Before, the lead's notes told it to ask for Haiku whenever a Claude model was among the workhorses, and the router honoured the request.

### Checks from the start
- **`autoChecks`: Faro starts the checks track itself.** The moment a main agent's first build, debug or UI turn begins, Faro starts a checks writer on the best lane for the job, on another vendor when one is free. Its brief is your words plus "checks from the spec alone".
- **The checks reach the lead without being asked for.** When they are ready and the lead is still working, Faro steers them into its turn with the next step. The lead can also collect them with `faro_result` and `agent: "checks"`. If the lead's turn completes without them, Faro stops the writer.
- **No two suites.** While the writer works, the lead creates no test files.
- **A slow writer doesn't hold the answer:** after six minutes, Faro stops it and the lead writes one suite itself.
- **Review first, briefly:** once the code passes the checks, the lead sends its diff to a reviewer from another vendor.

### Under the hood
- **`server/main.ts` is now three lines.** The daemon lives in `server/plugin/`, `server/hooks/` and `server/rpc/`, and the app's biggest files are split into folders. `tests/architecture.test.mjs` keeps imports one-way.
- **Bugs become property tests:**
  - 211 properties cover every bug fixed since 1.0;
  - invariant tests over `shared/` and `server/`;
  - eight open counterexamples are kept as `todo` with their minimal input.
- **A flow benchmark** in `bench/flows` runs each Faro flow against one plain agent and scores it by code.

### Docs
- [Picking a model](docs/FLOWS.md#picking-a-model) gains the spend rule and the price rows. [Quota limit](docs/FLOWS.md#quota-limit) gains the gateway mark and the free twin. [Checks from the start](docs/FLOWS.md#checks-from-the-start) gains the crew modes and the small-spec rule.

## 1.22.0 — 2026-12-03

A Sonnet lead on Faro now beats plain Claude Code on the same model, finishing sooner and costing less with the same correctness and code quality. Measured on ten tasks, the two setups run side by side: 76.4 min and $9.40 against 102.8 min and $12.67.

### Measured, not guessed
Both arms ran Sonnet 5.5 at xhigh effort on the same host at the same time: plain `claude -p` against `paseo run` on Faro. There were ten tasks: six from the first kit (cron, shop, event bus, dependency resolver, invoice refactor, settings UI) and four held-out ones written later and never used for tuning (ledger, diff, cache debugging, data table). Hidden judges score correctness; the UI pages are scored by in-page behaviour, accessibility and contrast checks. Every number below is the API-equivalent price.

| | Faro 1.22 | plain Claude Code |
|---|---|---|
| Ten tasks, side by side | **76.4 min, $9.40** | 102.8 min, $12.67 |
| Correctness | the same on every task | |
| Blind code review, 1–100 | 96.0 | 96.4 |
| Before these changes (six tasks) | 93.1 min, $8.73 | 46.1 min, $6.82 |

Faro was cheaper on nine tasks of ten and quicker on eight. The dependency resolver, the task that swings most for both, took 9.5 min against 27.4. The review read both arms' code with the arms hidden, task by task, for structure, tests, docs and, on the UI tasks, the page itself. Plain Claude Code scored a little higher on seven tasks and Faro on three; no task differed by more than 1.5 points.

### The lead works in two tracks
- **Checks from the spec, in parallel.** A main agent now starts one Haiku thread before it plans in depth. That thread writes black-box checks from the spec alone while the lead builds. The lead treats those checks as the test suite. It writes no test files, stress runs or brute-force comparisons of its own, and stops when they and the project check pass. A Sonnet checks writer was a third of a task's cost; Haiku is a twentieth of Sonnet's price per token. Faro names Haiku only when Claude is among your workhorses.
- **No tuning past the spec.** Speed is measured only at the sizes the spec states. Before, a lead tested bigger inputs and rewrote a solver that already met its limits, taking 60 minutes on a task plain Claude Code finished in 14.
- **Nothing left behind.** Before it finishes, the lead deletes placeholder tests the starter shipped and any note in the checks that says failures are expected. The blind review marked Faro's solutions down for both. Rerun on four of the tasks with this rule, the leads folded their checks into the starter's test file and left nothing stale, in 31.7 min and $4.02 against 39.2 min and $4.15 before (plain Claude Code: 53.2 min, $5.93).

### Waits that fit in a tool call
- **`faro_result`, `faro_delegate` and `faro_council` wait at most 45 s per call.** Claude Code cuts a tool call at about 60 s, so the old 300–900 s waits ended in "The operation timed out" and the lead lost the result. The lead now calls again, or does other work between calls.

### Cheaper cache for threads nobody watches
- **5-minute prompt cache for unattended Claude threads.** Claude Code gives subscribers 1-hour cache entries, which cost twice the input price to write; 5-minute entries cost 1.25 times. Delegated threads, swarm workers and Claude Code's in-process subagents call the model every few seconds until they finish, so they now get the 5-minute cache. On the benchmark's transcripts that is 10–15% less per thread. The lead keeps the hour, which pays off when a person pauses and comes back. **Short cache for helpers** in Claude Code context settings turns it off. A `CLAUDE_CODE_PROMPT_CACHE_TTL` or `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` set in the daemon's own environment wins.

## 1.21.1 — 2026-12-02

Faro's timers start on their own after a daemon restart, and the documentation is reorganised. No model spend is added.

### Ready around the clock
- **Timers no longer wait for someone to connect.** Paseo 0.18 gives a plugin its API only inside a hook or an RPC, so after a daemon restart the schedules, the PR watch, the digest, quota pace pushes and Someday harvesting waited for the first app to connect or the first agent to open or finish a turn. On a host left alone after a reboot, the first scheduled run waited for you. Now, when nothing has reached Faro 15 seconds after it loads, it opens a connection of its own to the local daemon, the way the `paseo` CLI does: the daemon's address from its pid file and the local credential in Paseo's home, both read through Paseo's own modules, so nothing is added to the bundle. The timers run on it until the first hook or RPC brings the plugin's API, then move over, and Faro's connection closes 30 seconds later. Only the timers use it: features that draw cards in a chat keep the plugin's own session, the only one Paseo lets append them. If this Paseo can't give Faro a connection, Faro tries five times, a minute apart, logs one line and starts the timers with the first activity, as before. Tested against a throwaway daemon with nothing connected: the timers started 15 s after Faro was ready and moved to the plugin's API on the first hook.
- The plugin log says which happened: `timers started on a connection of their own`, `timers moved to the plugin's own API`, or `timers wait for the first activity`.

### Documentation
- **A short README.** It went from 3,390 lines to about 160: why Faro, what it does by area with links to the details, install, first steps, commands, how it's built (stack, size, layout), running it 24/7 and privacy.
- **Every flow diagram in one place.** [docs/FLOWS.md](docs/FLOWS.md) has the big picture and 84 flows in 14 groups, with one colour legend and an index. Every diagram parses with Mermaid 11, the version GitHub renders.
- **One document per topic:** [Features](docs/FEATURES.md), [Reference](docs/REFERENCE.md) (now with the settings and the per-repo `.faro/config.json` keys up front), [Architecture](docs/ARCHITECTURE.md), [Running Faro](docs/OPERATIONS.md) (install, update, running 24/7 with a systemd unit, health checks, known limits), [Faro and your data](docs/PRIVACY.md) and [Developing Faro](docs/DEVELOPMENT.md).

## 1.21.0 — 2026-12-02

New agents open at once, and swarms show what they cost and teach the router which cheap model passes. No model spend is added.

### Instant
- **An agent opens in ~100 ms instead of ~1 s.** Every open waited on the daemon's usage read (`providers.listUsage`, 0.7–1.3 s in the daemon's own slow-request log) before Faro wrote its system prompt. The providers now come with the catalogue, which is quick, and the usage read runs behind it. The open hook's other reads (the check, the repo rules, the house checks, the files that break often, the workhorses) start together instead of one after another, and the prompt is still put together in the same fixed order, so the providers' prompt cache stays warm. Against a daemon as slow as the real one: cold 1,017 → 95 ms, and 906 → 3 ms once the usage is a minute old.
- **Routes and pills never wait on quota.** The fleet is kept a minute as before; past that, a copy up to 15 minutes old answers at once and one fresh read runs behind it, however many ask. Only an explicit refresh waits. The running-agent count works the same way (8 s, then up to a minute). The first API Faro sees warms both, so the first route of the day doesn't wait either.
- The list of Claude-based providers is kept the same way: past 5 minutes the kept list answers and a fresh one is read behind it.

### Cheaper models, cheaper
- **Haiku stays under its price line.** Haiku 5.5 bills a whole request at five times the price ($0.10 → $0.50 in, $0.50 → $2.50 out) once its prompt passes 100K tokens, cache reads included. A Haiku session is now told its window is 90K, at most, so it compacts before the line. A long swarm worker or delegated thread on Haiku stays at the low price.
- **Claude's context budget reaches routed agents.** Faro opens a routed agent as `claude/<model>`, and the open hook's check for a Claude provider looked for plain `claude`, so the compaction window and read cap could miss agents Faro routed. It now matches the provider either way, as the usage meter already did.
- **Workers read less.** A swarm worker is told to read only what its step needs, starting from its files and following imports, not to survey the repo: every file read is paid again on each turn.

### Swarms that pay for themselves
- **What it cost, on the card.** The swarm card's fourth number is now **Spent**: what the planner and every worker (and every model a tier up) have cost so far, summed from the totals Faro already writes on each agent at every turn's end. It updates after each step and once more 8 s after the swarm ends; a read that misses a model never lowers it. A swarm whose models report no price shows its tokens. Until the first turn reports, the number is Models, as before. Each step's row in the timeline adds what its models spent on it, so the step that ate the budget stands out.
- **The router learns from Faro's gates, not the worker's word.** Each step gives the cheap model that built it a build outcome for **What worked for you**: verified when it passed Faro's gates (scope, hard checks, the project check), alone or after one more turn, failed when it didn't. The model a tier up gets one of its own. A swarm worker's own turn no longer counts, so nothing is counted twice. Over a few swarms the router's ±2 points steer the first pass to the cheap model that passes in your repos. **Learn from outcomes** off still stops it.

### Where the rest of the second goes
Measured on this machine, for the record: Paseo builds Faro from its two bundles each time the daemon starts or reloads it. Its worker parses every module of a bundle to check imports (~350 ms each) and minifies the app's (~400 ms): about 0.7 s for the app and 0.4 s for the daemon, then ~0.2 s to evaluate the daemon's. That time follows the amount of code, not its names or imports, so minifying or merging imports first gains nothing. Plugins are built one at a time, in the order of `~/.paseo/config.json`, after Paseo's own (~3.9 s).

## 1.20.0 — 2026-12-02

Swarms finish sooner and cheap models can't weaken tests to get a step through. No model spend is added.

### Swarms: rolling, with gates around the models
- **Steps roll instead of waiting for the batch.** A swarm used to run its steps in batches, and a batch waited for its slowest step before the next one started. Now each step starts as soon as the steps it needs are merged, no step at work touches its files, and a slot is free; each is routed as it starts and merged the moment it passes, one merge at a time. A step never jumps an earlier one it shares files with, and a free slot goes to an earlier batch first, so a swarm never ends later than batch by batch. Property tests hold it to that over 1,500 random plans. On the usual plan shapes it ends 20–29% sooner in simulation. `planBatches` stays for the card and the ETA.
- **The plan is linted before any worker starts.** A step with no `files:`, steps that wait for each other in a circle, a path that isn't in the repo and whose folder isn't either. The planner, still warm, gets one turn to fix them, and its fix is kept only if fewer are left. A step with no files runs alone.
- **Your branch is checked first.** The project check runs on the swarm's branch while the planner works. If it fails there twice, the swarm stops before any step is spent on it; if it fails once and then passes, the card says the check may be flaky. A plan where no two steps can run side by side says so.
- **Each step stays in its lane.** Before its check, a step's changes are compared with the files it named. A test beside a named file, a lockfile beside its manifest and new files in a named folder are fine; anything else goes back to its model with the list.
- **Weakened tests don't merge.** The hard checks run on each step's own diff at merge: a removed, skipped or loosened test, a deleted test file, or something secret sends the step back up the ladder with what was found. A step that asks to remove tests may remove them, but never loosen an assertion.
- **A time budget per step.** Three times the median of the steps already finished, 10 minutes at least (45 before any has finished). Past it Faro stops the turn, the gates read what it left, and the ladder takes over.
- **Stop is immediate.** It archives the models at work and the planner and ends the swarm, instead of waiting for them to finish.

### Arena: the check decides first
- **No judge when the check already decides.** When exactly one candidate that changed something passes, Faro picks it. When every one fails, the closest, by failed tests and then the smaller diff. When the ones that pass made the same change, either. The arena card goes in the picked candidate's chat with why, the push says which one, and **Judge anyway** starts a judge if you want one.
- **A mid-tier judge first.** Otherwise the judge starts on a mid-tier model and ends with `CONFIDENCE: high`, `medium` or `low`. Only a low one hands the arena to a max-tier judge, once.
- **The critic's plan read** is held to a mid-tier model too. The router takes a ceiling: lanes above it are picked only when none at or below it has quota.

## 1.19.0 — 2026-12-02

Faro opens faster, does less while you work, and every theme's text clears WCAG AA.

### Opening
- **Built before it ships.** Paseo builds a plugin from its folder each time the daemon starts or reloads it, and checks every import of every file as it goes. With Faro's ~600 files that took 27 s on Windows. The repository now carries Faro already built, one bundle for the app and one for the daemon, and Paseo's check sees a handful of imports: about a second. `npm run build` makes them, with Paseo's own esbuild version and settings, and a test fails when a bundle doesn't match the source.
- **Install from Git again.** The bundles carry Shiki and uFuzzy, so `paseo plugin install git:ba-hc/paseo-faro --ref v1.19.0` works and a checkout needs no `npm ci`.
- **A new agent starts at once.** The open hooks asked git three times whether the folder is a project (~200 ms on Windows). They now look for `.git` on disk, kept a minute: 7 ms the first time, 1–2 ms after.
- **Diff colours on the daemon.** Shiki moved out of the app: the daemon colours a diff's hunks and sends back runs and one palette (`faro.syntax.tokens`), keeping each answer by its content. The app's bundle is ~750 KB lighter (2.79 → 2.04 MB; once Paseo compiles it, 708 → 566 KB gzipped), the first colours take ~145 ms and a diff seen before under a millisecond, and **phones get colours too**. An answer that doesn't spell its lines is shown plain, never wrong.
- The Spanish strings are put together the first time they're needed, not while the app starts.

### While you work
- **A streaming answer no longer re-measures the window.** Every token changed the page, and each change re-ran the screen mark (on the next frame) and Faro's full glass pass (every 350 ms). Changes inside the chat now get the bubble's own pass, and the full pass at most every 2 s.
- **Nothing moves when nobody looks.** With the window hidden, in the background or untouched for a minute, Faro's looping animations hold their frame and the Dots beam stops drawing. The beam also rests on any screen but Home, where panes frost it over, and with Motion below Full.
- **Faro's logo** breathes in CSS while agents work, instead of in JavaScript on every frame. **The braille spinners** write their glyph straight into the page, with no render, and the ASCII lighthouse rests while nobody looks.
- The composer's beam turns only while you type in it, and it, the shimmer and Mission's flowing links repaint ~25 times a second instead of every frame.
- **Fewer redraws.** Mission's "Blocked first" re-reads stalls off the render and redraws only when the set changes, not every 5 s. The PR card's clock ticks only while an archive countdown shows. Run cards and terminal rows skip a read that brought nothing new. A look that didn't change doesn't rebuild its stylesheet.
- **The pulse.** While an answer streams, the daemon sends "last output" at most every 2 s instead of every 400 ms; a new tool or phase still goes at once. The rows show it in whole seconds.
- **Animations on the compositor.** On desktop and web, what still moved in JavaScript frame by frame now runs in the browser's compositor, on the same curves: menus and sheets open on the popover spring and close by the Web Animations API; the sidebar's rows slide in at boot, status squares pop and a waiting row hops as CSS animations; the switch's and the segmented control's thumbs glide as a transform (no layout per frame); progress bars and the usage meters glide by CSS; undo toasts come in and leave with their blur on the compositor (in JavaScript it repainted every frame), and their countdown line runs out there too. Phones keep the native driver.
- **Git, once.** The Changes tab's cards poll together, and many started with the same git command. The same read, asked while it still runs, now shares that run: 28 processes become 16 for the Changes tab (~710 ms → ~470 ms) and 6 become 2 for the Checks tab.

### Swarms: cheap that stays cheap, and fewer dead steps
- **The first pass is really cheap.** With Sonnet as a workhorse (the default), a third of a "cheap" swarm's steps ran on it, about 90 % of what its workers cost. A swarm's first pass now keeps to the fast tier (Haiku, Luna, DeepSeek Flash and their kind); a mid-tier model comes in only when no fast one has quota.
- **A missed step climbs before it fails.** A step whose check fails, or that changed nothing, used to be final, and every step after it was skipped. Now its model gets one more turn with what the check said. Its context is still warm, so the turn costs little. Then a model one tier up takes over the same worktree. At most 30 % of a swarm's steps go up, and a permission wait or an error never does. The end says "2 fixed after the check, 1 by a stronger model", and each step's note says which. Workers are also told never to skip, weaken or delete a test to make a check pass.
- **Gemini and MiniMax were read as cheap.** "mini" inside "gemini" made every Gemini lane fast tier, Gemini 4 too, which lists at Opus's price. Gemini 4 Carbon, Argon and Neon are now max tier, Hydrogen and MiniMax are mid tier, Qwen Max is max tier, and the Flash and Lite models stay fast.
- **Swarm workers no longer get the main agent's tools.** They were missing from the worker roles, so a cheap worker was told it was the main agent and handed `faro_delegate` and `faro_council`, a way out of the swarm's budget into premium runs.
- **Saver thins the doing, not the thinking.** Saver used to lower the effort of a plan, a review or a debug too. Every worker follows the plan, so those keep their effort now; builds, reads and quick jobs go light.
- Spend by flow books a swarm's agents as **swarm**, no longer as chat.

### Look
- **Every theme reads, on every surface.** Text is now held to WCAG 2.2 AA wherever it sits, not only on the page's background. Muted text is 4.5:1 on the selected and hovered rows and in the wells too (it fell to 3.5:1 there). Faint text (hints, times) is 3:1. The focus ring is 3:1. The accent is 4.5:1, since it is also text (links, the active tab). Light themes' accents deepen in OKLCH and keep their colour, so an amber turns to a deeper amber, not to brown. Faro light goes #C9781F → #9A5700, Aurora light #0F9F7C → #01795E and Ember light #D06A14 → #A24E00. White on an accent button is 4.5:1 as a result. `scripts/gen_themes.py` does it for all 32 themes, and a test holds every theme to it.

## 1.18.0 — 2026-12-02

Faro now answers four questions a reviewer asks once the checks are green: is it slower, did the agent paste code the repo already had, what does production need to know before this ships, and can a branch this big be reviewed at all. All of it runs on the host, from git and the repo's own benchmarks and check, with no model.

### Checks
- **Faster or slower.** **Compare** (Last turn or Branch) runs the repo's benchmarks on the old code and on your files, each in a copy behind the lab's gate. Commands come from `bench` in the trusted config, or Go's `-bench`, criterion, pytest-benchmark, `vitest bench` or a `bench` script found in the repo. Faro does one untimed run per side, then rounds of old, new, new, old. Each benchmark gets its medians, a 95 % bootstrap interval for the change and a noise gate. It is called slower or faster only when the whole interval is past 5 % (`bench.minChange`), and otherwise "the same" or "too noisy to say". Slower ones come first, with **Tell the agent**.

### Review
- **Written twice.** New code that repeats code already in the repo, or code the branch writes twice. The code at the fork commit is tokenized with names and values set aside, fingerprinted with winnowing and matched against every run of 6 or more lines the branch adds: "same code" or "same shape", with how alike. Moved code isn't counted, and tests repeating tests are folded. **Tell the agent** is on the card, and agents get **`faro_similar_code`** to ask before writing a helper (setting `twiceTool`, on).
- **Settings the change needs.** The environment variables a branch starts reading, in nine languages, with whether the code gives a default. Each is looked up where the repo declares its settings: example `.env` files, compose, Dockerfiles, CI, deploy files and the docs. Names no longer read but still declared are left over. With `envsLocalNames` (on), a new name with no default is checked against your local `.env` files. Only the names are read; values are dropped as each line is read.
- **Split into a stack.** A branch over 600 changed lines or 20 files gets a plan of small stacked branches. Files that must travel together stay together, pieces are ordered so none uses a later one, and each is about 400 lines.
  - **Check each piece** runs the project's check per piece in copies and suggests merges.
  - **Make the branches** makes local branches after you confirm the names: one commit per piece, made with a temporary index, refused if a name exists or the last tree isn't HEAD's. Your working tree, index and HEAD are never touched, and nothing is pushed.
  - Setting `stackCard` (on).

### Shipping
- **Checked by Faro** adds the benchmarks (on these exact files), new code repeating old code, and the settings a change starts reading (names only, never your `.env`). Its flow now lists every line it can add.

### Polish
- The Changes and Checks tabs' cards are now rendered by the tests, under stand-ins for React Native, with answers made up from each call's own schema: every field filled, both ends of every choice, empty and filled lists, folded and open. None may throw, show text outside a `<Text>`, or make a list whose items have no key or share one.
- **Written twice** no longer blames time when it stopped because the branch is large: "the branch is large or reading took too long".
- The Checks tab's sections share one command well and one set of text styles instead of six copies (the duplicates Written twice found in Faro itself).
- The tests pass on Linux and on Windows runners whose temp folder has a short 8.3 name, as CI found. A review path with a drive letter (`C:/…`) is refused on Linux too, and **Run** judges the agent's folder by the rules of the system its terminal runs on.
- **Bench**, **Size**, **Lab** and the radar read the folder through a copy of your index that keeps the index's own time, so an edit of the same size in the same second is no longer missed (git on Linux counts whole seconds). A copy's tree id leaves out the linked `node_modules`, so it matches your folder's. And Faro's own reads, such as `status`, no longer rewrite your index or take its lock while you run git yourself.
- **Install from a checkout, with `npm ci --omit=dev`.** Since 1.12 Faro bundles Shiki and uFuzzy from its own `node_modules`, and a Git install doesn't run npm, so `paseo plugin install git:…` failed to build. The README now says so.
- The reference lists every setting, including the two stores kept on each device (attention and Mission Control), every call and every agent tool, and corrects the `backdrop` default, the `graph` layout and which tools return structured content.

## 1.17.0 — 2026-12-02

Faro now reads the changes that hurt people outside the diff: the migration that drops a column in production, the API field a mobile app still reads, the library that doubles the download, and the rule your team keeps repeating in review. All of it on the host, from git and the repo's own build, with no model.

### Safety
- **Data at risk.** Migrations and schema changes the branch adds are read for what they do to data: plain SQL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `DELETE`/`UPDATE` with no `WHERE`, a type changed, `NOT NULL`, a rename), Prisma, Django, Rails, Alembic, Knex, TypeORM, Sequelize, Drizzle, and resets added to scripts and CI. A destructive one holds the merge like a leaked key ("Held: 1 data risk") until you **Remove it** or **Keep it…** with a reason that goes to the PR. Down migrations, seeds, fixtures and tables made in the same branch only warn. Setting `dataHolds` (on).
- The pull request card says what holds the merge when it isn't a skipped test.

### Review
- **Breaking for clients.** OpenAPI (JSON and YAML), GraphQL and protobuf files the branch changed are compared with its base: operations, fields and rpcs removed, required parameters added, types changed, request enum values removed, protobuf numbers reused or dropped without `reserved`. Breaking first, safe changes folded, **Tell the agent**, and **`faro_contract_changes`** for agents (setting `breakingTool`, on).
- **House checks.** `checks` in `.faro/config.json` (a name, a safe pattern, paths, a message) run on the lines the branch adds, with `faro-allow` to opt a line out; agents get one line naming them. Faro keeps the review notes you send and, after the same note three times on two days or to two threads, offers **Add as a rule** (and a check), written to `.faro/config.json` and trusted in the same tap. Setting `houseChecks` (on).

### Checks
- **Build size.** **Compare builds** builds the old code and your files in copies (`size` in the trusted config, or the `build` script and its framework's folders), pairs files across hashed names and compares them gzipped: "+42 KB gzipped (+3 %)", the top files, a bar per kind, the build times, **Tell the agent**.

### Shipping
- **Checked by Faro** adds the build size (on these exact files), data at risk, the API contract line and the house checks.

### Fixes
- Literal byte-order marks in source are written as escapes, so Faro's own safety checks stay clean on this repo.
- The README no longer repeats two bullets and a phrase of its introduction.
- Doctor's note on refused config entries covers house checks too.

## 1.16.0 — 2026-12-02

Faro now settles the arguments that start after "the tests pass": which of these errors are new, does the app still start, which tests even reach this change, and which files tend to break when touched. Each answer comes from the repo's own tools and history, run in throwaway copies or read with git, with no model.

### Checks
- **New problems.** **Compare** runs the type checker and linters on the old code and on your files, each in a copy behind the lab's gate, carries the old line numbers through the diff and splits what they report into new, fixed and already there ("3 new problems · 2 fixed · 41 already there"), with **Tell the agent**. Tools: `problems` in the trusted `.faro/config.json` (up to four), or `tsc`, ESLint on the changed files, ruff, mypy, pyright, `go vet` and `cargo check` found in the repo and installed. A tool that fails on one side claims nothing.
- **Does it start?** **Start it** runs the app's start command (`boot` in the trusted config, the `dev` or `start` script, or Django's `runserver`) from a copy on a free port, with the files `worktree.copyFiles` lists, waits for its address, asks for up to three pages on loopback only, and stops it with every process it started. When it doesn't start, the same at the branch's base says whether the change broke it.
- **Tests for this change.** The test files that reach what the last turn or the branch changed, from the repo's imports (TypeScript and JavaScript with tsconfig paths, Python, Go), each with its chain, and the command that runs just those for vitest, jest, mocha, `node --test`, pytest or `go test`; **Run these** in a copy, **Tell the agent**, and "Run everything" when a config or lockfile changed. Agents get **`faro_affected`** (setting `affectedTool`, on).

### Review
- **Handle with care.** Fixes, reverts and fixes within a week of a change, per file, from one `git log` per commit: the Changes tab names the fragile files a change touches with their last fixes and **Tell the agent**, agents opening in the repo get one line naming its most fragile files (setting `fragileNote`, on), and Checked by Faro names those a PR touches. Authors are counted, never kept.

### Shipping
- **Checked by Faro** adds the new problems, whether the app starts (each only when run on these exact files) and the fragile files the PR touches.

### Fixes
- A byte-order mark in a test is written as an escape, so Faro's own safety checks stay clean on this repo.

## 1.15.0 — 2026-12-02

Faro now answers the questions that come after "did the check pass": did any test even run the new lines, where did the twelve minutes of that turn go, which callers did the rename leave behind, and what exactly will clash when these two branches merge. All of it on the host, from git, the timeline and the repo's own tools, with no model.

### Proof lab
- **Lines no test ran.** On your tap, the Checks tab runs the repo's coverage command once in a throwaway copy (`coverage` in the trusted `.faro/config.json`, or vitest, jest, c8, pytest-cov, Go or `cargo llvm-cov` found in the repo's own files, never installed), reads the LCOV or Go profile it writes and keeps only the lines the change added in source files: "9 of 40 new lines never ran", the ranges per file, **Tell the agent**. Lines the report doesn't list are "not measured", never "never ran". Stop is immediate and the copy is removed.
- **Checked by Faro says whether the tests bite** and, when coverage was measured on these exact files, how many new lines a test ran.

### Where the time went
- **A turn's time, by kind.** For a turn of 30 seconds or more, the Overview shows a bar and the minutes spent running checks, other commands, reading, editing, on the web, in subagents, waiting for you and thinking, read from the timeline's own timestamps (calls side by side count once), with at most three time sinks ("Ran the tests 6 times (4 min of 12)").
- **Per project**, Settings → Insights & Cleanup shows the shares over the last 200 turns and at most one suggestion, such as a quicker `check` for agents with the slow one as `fullCheck`. Kept in `~/.paseo/faro-profile.json`; **Forget** clears a project. Setting `profile` (on).

### Review
- **Callers not updated.** When the branch removes, renames or changes the required parameters of a public function (TypeScript and JavaScript, Python, Go, Rust), the Changes tab lists the uses of its old shape still in tracked files, from `git grep`, each as `path:line`, with **Tell the agent**. It never holds a merge. Agents get **`faro_ripple`** to ask before they finish (setting `rippleTool`, on).

### Collision radar
- **See the conflict.** Each collision says its size ("2 regions, 14 lines") and opens one file's clashing regions read from the merge git already wrote, each side named by its branch.
- **Update from main.** Against the default branch, one tap asks the branch's lead agent to bring main in the way the repo usually does, resolve those regions keeping both intents, run the check and never push. Between two branches the card says which resolves after the other merges.

### Fixes
- A fake private key in a test is written in halves, so Faro's own safety checks don't hold this repo's merge.

## 1.14.0 — 2026-12-01

Faro now checks the checks. It breaks an agent's change on purpose to see whether its tests notice, runs the project check on the merge of two branches that git merges without a conflict, remembers which thread wrote each commit and why, and puts what it verified itself into the pull request. Like 1.13, all of it runs on your machine with git and no model; nothing new pushes, merges or starts a model.

### Proof lab
- **Do the tests bite?** On your tap, the Checks tab breaks the change in a few small ways, one added line at a time (a `<` made `<=`, `&&` made `||`, a condition turned around, `true` made `false`, a number moved), in JavaScript and TypeScript, Python, Go, Rust and the C family, and runs the check on each in a throwaway copy. "Caught 5 of 6", each change that slipped through as `path:line` with before and after, **Tell the agent** for tests that fail on exactly those, and a card in the chat. The check must pass unchanged first; a fault that stops the code compiling isn't counted, a check that flips reads Flaky, and what the time budget leaves is Not tried. Settings → Proof lab → **Changes to try when probing the tests** (6 by default).
- **Stop is immediate.** A lab run, and the process tree it started, ends when you tap Stop, for Prove, Which turn broke it and the probe alike.

### Collision radar
- **Breaks together.** A pair of branches that merges cleanly can still fail: **Check together** builds the merge as a throwaway commit (no branch, no ref), runs the project check on it in a copy and, when it fails twice, runs each side alone, so "Breaks together with …" is said only when both pass on their own. Otherwise "Fails on its own" or "Passes together". The Overview's radar card and a pair under **Clean merges** in Mission's strip both have it; **Tell both** sends each lead agent the failing lines. **Check clean merges together after turns** (off by default) does it by itself, once per pair of states, one pair at a time, through the lab's gate.

### Why is this line here?
- **Each commit a turn makes is recorded** on the host: the thread, its model, the kind of work and what it was asked, with a patch-id so a rebased or cherry-picked copy is still found (`~/.paseo/faro-provenance.jsonl`). Nothing in your repository changes, unless you turn on **Write a git note on each commit** (off), which adds a local note under `refs/notes/faro`.
- **`faro_why`** gives agents the commit, thread, model, ask and what that turn found (from project memory) behind a line; **`/why <path>[:line]`** gives you the same, and the Overview's commits say "by Parser tests · Opus".

### Shipping
- **Checked by Faro.** Open PR, and a mission's draft PR, end the description with a folded block of what Faro itself knows: the check on these exact files (by the run's fingerprint, never an earlier version's pass), whether the tests are proven, hard and safety checks with what was kept and why, conflicts with other branches, and which models worked on it. Secrets masked, lines Faro can't vouch for left out. Settings → Agents & Alerts → **Pull requests and timing**.
- **Usually about 6 min.** A working card in Mission Control, the peek and Home's recent rows say how long turns like this one took before (same project, kind of work and model, five at least; time waiting for your answer doesn't count), and "Taking longer than usual" past nine in ten of them.
- **`faro_context` says when the check is flaky here**, so an agent doesn't chase a failure that isn't its own.

### Fixes
- Faro's own repository no longer holds its merge: fake keys in tests are built from two halves and invisible characters in the source are written as escapes.
- Home shows **Someday** beside Mission Control when tasks are waiting.

## 1.13.0 — 2026-12-01

Faro now checks what agents claim before you have to: it proves the tests they wrote in throwaway copies, sees two branches heading for a merge conflict while they're still being written, holds a merge on a leaked key or a package that doesn't exist, keeps for you the one request that would let an agent leak your keys, remembers what earlier threads found, learns which models work for you, and spends quota that would expire on tasks you kept for some day. All of it runs on your machine with git and no model, unless a line below says otherwise; nothing new pushes, merges or starts a model without your tap or a setting that is off by default.

### Proof lab
- **Prove the tests.** The Checks tab can run the project check twice in throwaway copies of the repo: with only the new tests on the old code (they should fail) and with the whole change (it should pass). **Proven**, **Not proven** (the tests pass without the change) or **Broken** (the change fails its own tests), for the last turn or the whole branch, with **Tell the agent**. An answer that looks wrong runs once more, and two different answers read **Flaky**. A card lands in the agent's chat.
- **Which turn broke it.** A search over the turns Faro kept for the first one after which the check fails, with **Restore before turn N** and **Tell the agent**.
- **Flaky here.** Every check run is logged per folder with a fingerprint of the files, so a check that passed and failed on the same files is named.
- The copies are detached worktrees in your temp folder with git hooks off and ignored dependency folders linked in; your index, stash, branches and files are never touched, and no copy is left behind. **Prove the tests after a turn** (off by default) proves a turn that changed tests and code by itself, when the repo's check may run on its own.

### Collision radar
- **Branches that will conflict, before you merge.** Faro compares the workspaces of each repository, and the default branch, with `git merge-tree` on the host (git 2.38+), through a temporary index, so nothing of yours changes. Mission Control gets a **Conflicts** chip and a strip with each pair: the files, what the two did, since when and who should merge first. A workspace's Overview says "Will conflict with …".
- **Tell both** sends each lead agent one note with the files and the other side's change (120 lines, secrets masked), behind its turn if it's working. A setting can send it by itself when a conflict appears (off by default).

### Safety checks
- **Secrets** and **hidden characters** (bidirectional controls, zero-width and tag characters) in the lines a branch adds.
- **New dependencies** for npm, PyPI, Cargo and Go: a name that looks like a popular package, one that isn't in the lockfile (never installed, so it may not exist), an install script, a git, tarball or local source. **Check the registry** asks npm, only on your tap.
- **Agent instructions**: changes to CLAUDE.md, AGENTS.md, Cursor and Copilot rules, `.claude/` and MCP configs, with a note on each added line that matters (ignore earlier instructions, run a downloaded script, a hook, a new permission or MCP server…). **Scan the agent files** reads them all at HEAD.
- **Usually changes with**: files that went with the changed ones in most of their commits and aren't in this diff.
- A secret, hidden characters and a lookalike package **hold the merge** like a skipped test, until you fix them or keep them with a reason (which goes on the PR). The merge line says what holds it. A setting lists them without holding.
- Hard checks were silently empty with git's `diff.mnemonicPrefix` on; Faro now asks git for `a/` and `b/` prefixes itself.

### Project memory
- **Each finished turn is remembered** on the host: what it was asked, what it found and the files it touched, secrets masked (`~/.paseo/faro-memory.jsonl`, newest 5,000). Council decisions go in too, with their ADR.
- **Agents recall it**: `faro_recall` searches the project's earlier threads, notes and decisions (BM25, no model), and `faro_note` leaves a finding for the next agent.
- **You recall it**: **Recall** in the Command Center and `/recall <words>`.
- **Said more than once**: a correction you gave in two threads is offered as a CREW.md rule, which you save.

### Rule of Two
- **The third leg is yours.** Faro tracks, per agent, whether it read a stranger's words (a web page, an issue, a third-party tool), touched a secret (a `.env`, credentials, `printenv`, a token) and can send data out (`curl -d`, `git push`, a publish, `scp`…). The request that would complete all three is never answered for you: no Always rule, no own-files allow, no Approve for me. It comes critical ("could leak data"), the answer card names the two legs already there and why, and allowing it takes the hold.
- **In full access**, a turn that completed the three sends one critical notice ("may have leaked data") and a card with **Review the turn** and **Reset tracking**.
- Read from the commands themselves, through chains, `bash -c`, `cmd /c`, PowerShell and `wsl`; a loopback host, `--dry-run`, `curl -I` and `.env.example` don't count. Settings → Agents & Alerts → **Rule of Two**: Guard (default) or Off.

### Agents
- **`faro_context`**: before editing a file it doesn't know, an agent can ask which files usually change with it, which tests cover it and its recent history, from git.

### Someday
- **A list for spare capacity.** Small tasks you'd like done some day, in Mission Control or with `/someday <task>`. **Run now** starts one in its own worktree on the best model your plan includes.
- **Quota that would expire.** With **Use quota that would expire** on (Settings → Routing → Someday, off by default), when a plan's window resets within 90 minutes with at least 30 % left and its other windows can spare a run, Faro starts the oldest task by itself: unattended, in a worktree, on a model the plan includes (never per use or extra credits), never pushing. One run per plan, two at once, six a day. Like a scheduled job, a run that changed nothing is archived and one that did is checked and listed in the digest.

### Routing
- **What worked for you.** Each turn that changes files records how it went for that model and kind of task: verified, failed, restored, rejected, a loop the guard caught, a thread that needed Escalate. After six turns of a kind, Auto moves the model up or down by two points at most, against how every model did on that kind, with recent weeks counting more, and says why in the picker. Settings → Routing shows the table and can forget it.

### Tests
- 287 test files pass (from 253), with new ones for each area: real temporary git repositories for the proof lab, the radar, co-change and Someday, and about 190 classification rows for the Rule of Two.

## 1.12.0 — 2026-12-01

A new look, and a lot more to do with it: hand a bigger task to a swarm of cheap models, steer an agent while it works, agree a contract before long work, see what an answer really proved, undo a turn, and follow a mission from one screen. Everything that costs a model turn, spends money or changes a repo starts from your tap or from a setting you turned on.

### Look and feel
- **Sixteen themes, each in light and dark.** Silk, Sunset, Lavender, Matcha, Dune, Sakura, Ink, Glacier, Aurora, Ember, Pixel, Tide, Nebula, Prism and Beacon carry a painting; Graphite is plain. Settings → Appearance picks the painting and **Dark** flips it. Home's theme dock has a dot per painting and a light/dark switch.
- **Dots is the new background.** On the web and desktop apps the painting is redrawn as a halftone of dots, swept by a beam that turns from the sidebar's logo, and the dots near the pointer lift. A Faro set to Painting moves to Dots once; Color fields and Plain stay as you left them. The logo's beam breathes while agents work.
- **An intro at launch.** "faro" rises out of a blur while a lamp turns behind it, in under two seconds. Any key, click or tap skips it, it plays once a session, and Home and the sidebar come in as its veil lifts. With reduced motion it is one still frame. Settings → Appearance → **Lighthouse at launch** turns it off.
- **Calmer screens.** Screens enter from a soft blur, paintings crossfade over a second and the palette is quieter. The Command Center is 600 px wide. The reading column is **700 px** (it was 680): a Faro layout you applied earlier moves to it once, and a width you picked yourself stays.
- **Overlays that spring.** Popovers open out of the control that opened them. Undo toasts stack up to three, each with its own 5 seconds; point at the stack to fan it out, and a fourth answer sends the oldest at once.
- **One recipe for cards and controls.** Cards, buttons, chips, switches, segmented controls and status pills share it. **Effects** (Auto, Full, Lite), **Dim** and **Fine screen** are new in Appearance; Lite drops blur, grain and looping motion, and Auto picks it on a modest machine.
- **Numbers that roll, states that swap in.** Mission's counts, the quota pill's share and the swarm's clock and counts roll to their new value; a swarm's state and its line swap in from a blur. The Overview's Context is a meter that springs to its share, turns amber at 60% (where Restart fresh appears, marked on it) and red at 85%. The quota windows' bars fill with a gradient on the web, and a plan's step pops its check when it lands. Reduced motion keeps it all still.
- **Skeletons, not spinners.** While the Overview's changes, a file's diff, the project check or the files Trust would read are loading, rows shaped like them stand in, with a light running down them (still on Calm), and what replaces them fades in where they were.
- **Lighter motion.** Faro's spring is now a CSS curve (`linear()`), so presses, hovers and entrances land on it with no JavaScript per frame. On the web, entrances, the swarm's pings, waves and lanes, the skeleton's light and the clock's rolling digits run in CSS on the compositor. A working swarm's card went from about 50 frames of JavaScript a second to about 8.
- **Lists that glide.** When threads in a sidebar group, cards in a Mission lane or answers in the inbox change places, the others glide to their new spots instead of jumping (FLIP). A second move during the first carries on from where it is.
- **Layouts that morph.** Switching the sidebar's Group, Show or Previews, or Mission between Board, List, Tree and Graph, no longer redraws the screen at once: each thread and card on both sides moves and resizes into its new place, the ones that leave fade out quickly and the new ones fade in after them, in about half a second (View Transitions, in Chromium 111, Safari 18 and Firefox 144; elsewhere, and with Reduced motion, the change is instant).
- **Headers that stay.** In the sidebar a group's header (Today, Yesterday, a project) sticks to the top of the list while its threads scroll under it, turns frosted once it sticks, and is pushed away by the next group's header (scroll-state container queries, Chromium 133; elsewhere headers scroll with the list). Lite keeps the strip solid.
- **Effects that step aside.** On Auto, Faro also turns Lite while the machine works hard: after 6 seconds of serious processor pressure (a build, a test run, a local model) until it has been calm for 30 seconds, and on a laptop below 20 % that isn't charging. Settings → Appearance says why ("the processor is busy"). It reads the Compute Pressure API (Chromium 125) and the Battery API; nothing leaves the machine.
- **Icons that answer the pointer.** On buttons, chips and icon buttons: refresh turns, an arrow steps where it points, a bell tips, close turns a quarter, a spark pops. Leaving midway turns them back from where they are; reduced motion keeps them still.
- **Edges that say there is more.** On a phone the Captain's quick orders scroll sideways, and the row's edges fade only where there is more to see, following the scroll (scroll-driven animations, in Chromium 115 and Safari 26; elsewhere the right edge fades).
- **Motion** has three levels, Full, Calm (no loops) and Reduced (fades only), and every screen honours it. It is per device.

### Home
- **Five modes, with icons: Chat, Project, Swarm, Arena, Council.** Project is the default. On a phone only the chosen tab says its name. A new project starts from the where-picker's "New project…" (or `/project`); it has no tab of its own.
- **A why line** under the composer says what Auto picked and why ("Auto picks Opus for planning"). The model picker is a frosted popover with each vendor's mark and what's left of its quota.
- **Recent** is one glass panel, headed by "2 need you · 1 working" when there is something to say.
- **The paperclip and the contract.** The composer's paperclip attaches images and text files (web and desktop) that go with the agent's first message, each a chip you can remove. The handshake opens the mission contract before the agent starts: the workspace is made with no agent, and the contract sheet drafts the plan and starts it from your **Confirm and start**. Settings → Long work → Mission contract decides whether the handshake starts on (Always, or a long brief for Over 30 min); a tap changes it for that task.
- **A brake on new work.** When you owe 600 lines of review or more and write a task, a line asks whether to start it now or queue it until you've caught up (Settings → Review: Off, 300, 600, 1000 or 1500). Queued tasks wait under the composer with Start now and Drop. Nothing starts by itself: you get one toast when you're under the limit. New project doesn't brake.

### Swarm
- **A swarm of cheap models builds one task.** Home's **Swarm** tab (also the Command Center and `/swarm`) takes a bigger task in a git project and a size: 3, 4, 6 or 8 at once. **Start swarm** makes a worktree for it, branched off the project, and opens its workspace with the Overview.
- **Plan, build, check, land.** A planner one tier down from a planning model splits the task into 2 to 16 steps in `.faro/swarm.md`, each with its files and the steps it waits for. The steps run in batches as wide as the swarm, each built by a cheaper model in its own worktree branched off the swarm's. Routing keeps a swarm off the max tier and spreads it across your subscriptions, so no single quota pays for it all. Each finished step runs the project's check; Faro commits it and merges it into the swarm's worktree. A step whose step it waits for failed is skipped, and the others carry on. The merged whole gets a last check and one notification.
- **The swarm card** heads the Overview of the swarm's workspace: a honeycomb with one cell for the planner, then one per step, each cell coloured by its state and pinging while its model works; a progress bar and a clock; what each step built, with its model, its time and its files; the final check with its output; **The plan**, **Review changes** and **Stop**, which ends it after the models at work finish.
- **It reads like a run trace.** Under the card's title, four numbers (Merged, Working, Missed, Models) roll to their new value, and the models at work sit as a stack of marks: point at one for its name. Under the honeycomb, a timeline gives the plan and each step a bar where it ran on the swarm's clock; a bar still running grows with it. A cell that fails shakes once, and a step that merges pops its check. On a theme whose accent is red, like Silk, the planner and the cells at work take the text colour, so only a failure is red.
- **Why these models.** The why line names today's picks ("Today: Haiku 5.5, DeepSeek V4.1 Flash, GPT-6.1 mini") and **How it works** shows the four stages.
- Your branch is never touched and nothing is pushed. A repo with no check Faro may run still merges, and the card says to review it. After a daemon restart a swarm that was running reads Stopped, and its worktrees are still there.

### Sidebar and attention
- **The sidebar's top and foot.** Faro's row opens a menu with your hosts (a check on the one on screen), New workspace, History, Schedules, Add project, the rows other plugins add, What's new, Keyboard shortcuts, Language, Faro settings and Help. Beside it: Search, Mission (with a dot when a card waits) and Hide sidebar. **New thread** has the filter and view menu next to it. The foot has Settings and the quota pill, "Claude 62% · resets 3h" for the subscription that runs out first, which opens every subscription's windows and **Routing keeps a 10% reserve**. Paseo's own rows live in Faro's menu.
- **Quieter chrome.** On Home, Mission and the inbox Paseo's title bar is empty, and a pane with a single tab hides its tab row. In a browser the empty bar folds away so these screens start at the top; the desktop app keeps its height for the window's controls.
- **268 px wide.** At its first launch 1.12 moves a sidebar still at Paseo's 320 px to 268 px and reloads the window once, in its first seconds. A width you dragged yourself stays. The filter button lights while a filter, a Show other than All, Group by Project or Dense is on.
- **The inbox is a sheet** in the middle of the page, as wide as the reading column's cards: its title with what waits and the lines to review, Quiet (the moon) and Process at the top, the groups scrolling under them, and a foot that says when the rest arrives, with Rules. On a phone it fills the screen.
- **The list is grouped by time**: Today, Yesterday, This week and Earlier (the last two show eight, then "n older"). Needs you, Snoozed and Pinned stay on top. A view menu next to the filter switches Group (Time or Project), Show (All, Unread, Working) and Previews.
- **One glyph per state**: thinking, running, needs you, compacting, to review, snoozed and failed. Each has its own shape and motion, on one clock with a phase taken from the thread's id, so no two rows pulse in step. Settings → Motion shows the set.
- **Peek.** Rest on a row for about 0.4 s and a card opens beside the list. A waiting row shows the ask, its actions and a reply box. A working row shows what it is doing now, its last three steps and a box to steer it. A finished one shows what it said. Nothing in the list moves. On touch, an eye button opens it.
- **The status companion**, a button in each workspace's header: "2 need you · 1 working" or "All quiet", plus the review you owe. Its panel holds the same answer cards as the inbox. Finishes and questions arrive in its label one at a time instead of as toasts ("+2" waits behind the one on show, and three finishes merge into one line). Always, When needed (the default) or Off.
- **Hold the list while you read.** Rows don't move under your pointer; a "New order waits" pill shows the new order when you press it or look away.
- **A filter that forgives.** The sidebar's filter, Mission's search, the model picker and Home's project search are fuzzy, as Linear and Raycast search: words in any order, a slip in a longer word (a letter swapped, missing, extra or wrong) and accents ignored, so "revison pasoe" finds "Revisión de ba-hc-paseo-faro". In the sidebar the letters that matched are marked in each title. It is uFuzzy, about 8 KB minified, with no model and nothing sent anywhere.
- **Two sounds**: Chime or Knock for "needs you", Bell or Drop for "finished", each with a Play button. They stay quiet for the thread you're in, while Paseo has focus (unless you ask), at night and during a timed mute (1 hour, 2 hours, until 8:00), and at most one plays per 12 seconds. The Chime switch under Alerts still turns sounds on.
- **A stall line.** A working thread with no output for 60 seconds reads "No output for 1:05", with **Nudge**, a steer that asks it for its status. A tool that runs long on purpose reads "running `npm test` 2:10" and never offers a Nudge.
- **Review you owe.** Each finished thread's changed lines count at about 400 an hour: "1,240 lines to review · ~3 h". **Done reviewing** takes a thread off the load until it changes again. Mission shows "Your queue", and the status companion shows the total.
- **Since you looked.** Come back to a thread after 5 minutes away and, if something moved, three lines say what changed, what waits on you and what comes next. The Changes tab can show only what changed since.
- **Settle and Ignore until it changes** under every inbox card, with Undo. Settle counts the thread as read. Both come back when the thread asks again, fails or starts something new.
- **Keys.** The sidebar is one Tab stop, with the arrows, Home and End moving between rows (web).

### Composer
- **Steer now and Interrupt and send.** Tools has a "While it works" section. A steer made through Faro waits 3 seconds on the agent, with a pill above the composer: **Send now**, **Edit**, **Cancel**. The wait lives on the agent, so every device sees it and closing the window can't lose it; two messages in one window go as one. An interrupt goes at once. A "Steered" or "Interrupted" line marks where the message landed (a message sent from Paseo's own composer has no mark).
- **Side chat.** `/btw`, the Command Center or Tools opens a panel beside the chat. A cheap read-only helper reads the end of the thread and answers in plain words. The agent isn't touched. Answers come whole, **Add to chat** attaches one to your next message, and the helper is archived on Esc, a minute after you close the panel, or after 15 quiet minutes.
- **Is this right?** Pick or paste one sentence of the last answer and a model from another vendor says Right, Partly or Wrong, with its evidence. **Ask it to fix this** sends the verdict to the agent.
- **Run.** A card under an answer lists its shell commands (at most six). **Run** starts one in a terminal in the agent's folder and shows its output and exit code. Nothing runs until you tap, and a command that can't be undone needs a press and hold.
- **Notes ride along.** A side-chat answer, or a set of pins, can go with your next message as a chip above the composer. Paseo draws the chip with a remove button and keeps it until you send. The **+** menu can add another thread's result the same way. Review notes in the Overview panel still go as one message.
- **The activity capsule** above the composer counts what runs beside the agent: helpers, terminals and shells it left running, with Stop on terminals and on what it left running.
- **The next prompt.** The agent's `Next:` line waits above the composer as a pill; one tap puts it in the box.
- **The queue above the composer.** Messages queued for when the turn ends show as a pill, "Queued 1 of 3 · Then bump the version…", with **Edit** (back into the box) and **Remove from the queue**; a paused queue reads "Queue paused" and offers **Resume the queue**.
- **After you answer, open the next one** takes you to the next agent that waits on you, with a few seconds to stay (off by default).
- **Choices** take more than one kind of answer: pick any, put in order, edit a draft, or "Your call". See Contracts and questions.

### Mission and the Captain
- **Board, List, Tree and Graph.** The Graph is drawn from the event log (`~/.paseo/faro-events.jsonl`) of who told whom what, with a replay and **Copy as Mermaid**.
- **The Captain's brief** lists what waits on you as Blocks, Approvals and Decisions, most blocking first. Each line has one button that opens the same answer card as everywhere else. A taste call says "Your call" and is never settled for you, not even by Unblock.
- **Short orders.** The Captain's box understands "merge #15" (now when it's ready, otherwise when it turns green), "wait till Monday" (holds the thread in the inbox) and "approve" (the first permission that isn't destructive). A line that reads like a standing rule offers to become a CREW.md rule.
- **CREW.md.** `.faro/CREW.md` holds up to 60 one-line rules that every thread in the project reads when it starts. A thread reads it only while the file is exactly what you last saved in Faro, so a pull or a stranger's commit can't add a rule. **Reread** reopens the idle threads; working ones are left alone.
- **Resolved without you** lists what Faro answered for you today and why: an Always rule, files the thread made, Approve for me, Merge when ready. **Stop doing this** stops one kind.
- **Pull requests on cards.** A chip per card: yellow while it waits, green when nothing is left, purple once merged, with the reason on hover. One light `gh` read per folder, never for `main`.
- **Look without opening.** Rest on a card, or press Space on the one the keyboard is on, to see its live steps, its question or its summary. `j` and `k` move like the arrows, `/` searches.
- **Linked tasks.** **Then…** on a working card queues a task that starts when that thread finishes cleanly. A failed thread holds it back, and you hear about it once. Up to 12 wait at once.
- **Same files.** Threads that edited the same files in the same folder in the last half hour are listed above the lanes, with **Coordinate** (off until you tap the chip).
- **A live line** on each working card says what it is doing now, read from its stream. No model reads your threads.
- On a phone the title stacks over its counts ("0 need you · 2 working · 29 done"), so neither is cut.

### Contracts and questions
- **A mission contract before long work.** `/contract`, the Command Center and the **Mission** button in Mission Control open a sheet: the goal, milestones with the model for each, what "done" means and how each is checked (a test, a checker, the run log or you), limits, a budget, and a checker from another vendor. A planner drafts it read-only, every line is editable and **Confirm and start** writes `.faro/mission.md` and starts the lead. Nothing runs before that.
- **Milestones and a checker.** The lead calls `faro_milestone` as it goes, with the proof. A finished milestone goes to a checker from another vendor, which reads that milestone's changes against the contract.
- **Limits are enforced when the agent asks.** A request that crosses a limit (a folder it may not write, the network, a merge or push, a real message, an env file with secrets) is refused before an Always rule could allow it. In a mode that never asks, such as Full access by default, only the folders limit is checked, after each turn, and the sheet says so. A custom limit is a line the agent is told; Faro can't check it.
- **Drift.** When a mission leaves its contract, it stops and a card says what the contract says, what it did and what changed: **Back to the plan**, **Allow X for this mission** or **Stop**. It lands in Needs you.
- **An evidence report** when the mission ends: each done-when against what is on record, with Ask for proof, Confirm, and a draft PR from a branch of its own.
- **The plan card** shows steps **In order** or **In parallel** (waves from `needs:` lines). **Build in parallel** gives each step its own worktree and merges a step only after the check passes there; **Split into PRs** opens stacked draft PRs. Both start only from your tap, and the first only with its setting on.
- **A critic before Auto-Run.** With **Critic before Auto-Run** on, a reviewer from another vendor reads the plan first; an open risk holds the run until you choose Apply and run or Run as is. It starts a helper agent, so it is off until you turn it on.
- **Questions that don't block.** With **While it asks** on Keep going, an agent states the default it assumes and works on, and puts several questions in one `faro_ask` call. Your answers close them; otherwise the defaults stand after 2 or 5 minutes, never before a push, merge, delete, migration or paid API. A **Default** tag, a countdown, **Keep the defaults now** and a questions button above the composer; a tag on the sidebar row.
- **Your call.** A question about taste has no default, and the agent's own pick stays hidden until you ask, so it can't anchor yours. The Captain never settles one in bulk.

### Turns and budget
- **A budget on a mission.** Set in the contract, in millions of tokens or dollars. At 80% a card and a push ask: **Keep going**, **Add 50%** or **Stop now**. At 100% the mission reads stopped, threads that are mid-turn are told once to wrap up, idle ones are left alone, and the follow-up queue holds. It is checked when a turn ends, so one long turn can run past it. **Add 50%** carries on a mission Faro stopped.
- **Restore and Branch from here.** The Overview panel keeps the last ten turns, each with what you asked. **Restore files** puts the tracked files back as they were before that turn, hands your prompt back to the composer and offers Undo for 7 seconds. **Branch** starts a new thread on its own worktree from before that turn, with a note on what was asked, and no turn running. Untracked files aren't restored. `/branch` does it for the last turn.
- **Hand off to a fresh thread**, `/handoff` or the Command Center. The sheet opens with what Faro can read without a model (the goal, what's done, what's next, the files); you edit it and pick the model, and only then does the new thread start. The old one stays.
- **The thread header** reads "[P] paseo-faro / Faro 1.10 redesign": the project's mark and name, then the thread's title as the sidebar names it, where Paseo showed the branch or folder. A status pill ("Working 4:20", Needs you, Failed) leads the buttons and opens the Overview. Then **Transcript** (Everything, Hide passing steps or Zen), **Side chat**, and a diff pill ("+206 −322" in green and red, "+172k" on a big branch) when the branch has changes, which opens the Overview on Changes. Paseo's diff pill above the composer hides where the header shows one, and the transcript pill there is gone.
- **The Overview panel** starts with three facts: Branch (with ↑ ahead ↓ behind), Worktree or Folder ("~/Work/paseo-faro") and Model (with its effort). Its top bar keeps Overview, Changes and Checks; the thread's state moved to the header's pill, and what a PR waits on has a row of its own.
- **The transcript** shows Everything, Hide passing steps or Zen. Failures, running steps and approvals always show.
- **Cost under each answer**: tokens, price when the provider reports one, and speed, shown on hover, always or never.
- **A line when the model changes** (a hand-off, the handoff sheet, the composer's model control, the guard's escalation): from, to, why, and what the new one reads again.
- **A vendor that's down** ("Anthropic overloaded · try 3 of 6"). With **When a vendor is down** on Retry, Faro waits 10, 20, 40, 80, 160 and 320 seconds, sends "continue" each time, then asks you; Hand off continues on another vendor at once. Off, the default, only shows a card with Retry now and Continue on another model.

### Review and PRs
- **Evidence under every answer that changed files**: what ran, with its result, and screenshots. **Verified** needs every check to have passed after the last edit, and none to have failed (before and after screenshots, or a helper result Faro checked and found to hold, count too). Otherwise the card says "No checks ran", "Changed after the check" or "A check failed", lists what wasn't covered, and offers **Verify now**.
- **Claims against the diff.** "Six schemas" when the diff touches one is flagged, with **Ask for proof**. The discipline now asks agents to end with how sure they are (Sure, Unsure, Guessing) and what they didn't cover, and for a turn that ran a plan a line says how many of its steps it followed and which edited files the plan never names.
- **Hard checks, read from the diff with no model**: a skipped or focused test, tests removed or loosened, CI config touched or weakened, a new helper that may duplicate one you have, files edited without being read first. A skipped test holds the merge until you unskip it or keep it with a reason, which goes on the PR.
- **Look after this PR** replaces **Fix CI**, **Address review** and **Watch until green**. Turn it on for a PR and Faro looks every couple of minutes. For CI, a review and a timer (15, 30, 60 or 120 minutes) you choose **React**, **As context** or **Ignore**. Each failing check and each review comment has its own **Fix**, queued for the end of the turn while the thread works, and **Fix all**. A thread that finished says what it waits on: "Waiting for checks on #13".
- **Merge when ready** and **Archive on merge** are two more switches, per PR, both off. Merging squashes the PR only when every check has passed, no comment is open, it isn't a draft or in conflict, and the review is approved or none is required. Archiving waits a minute, with Undo.
- **The Changes tab** lists files in reading order (start here, then, tests and generated folded), a risk dot per file, **Ask about this file**, **Mark as viewed** and "3 of 8 viewed". A scope picks Since I looked, Last turn or Branch. **Keep** and **Undo** per change; an Undo goes to the agent as a note with your next message, and nothing is reverted.
- **Diffs in colour, with the words that changed.** A file's diff is coloured by its language (TypeScript and JavaScript, JSON, CSS and SCSS, Python, Go, Rust, shell, YAML, TOML, SQL, Markdown and Dockerfiles) in GitHub's light or dark palette, to match the theme. In a line that replaced another, only the words that changed are marked, as GitHub and Delta mark them. The colours come from Shiki on its JavaScript engine: no WebAssembly and nothing fetched. They arrive just after the diff opens; on a phone the changed words are marked without colours.
- **A guided review.** **Start** has a reviewer from another vendor read the branch's diff: a tour of up to eight stops, findings sorted by severity and confidence, and the order to read the files in. A finding goes To address, Fixing, then Fixed or Not valid, and a Not valid stays out of the next review of that branch. It costs a turn on that vendor's subscription and only you start it.
- **Approve for me**, per thread, answers routine permission requests for you: what the request itself settles is decided with no model (a command that only reads is allowed, one that can't be undone is blocked, an edit inside the project is allowed), and the rest goes to the decision model you set in Routing, which approves, blocks or leaves it to you. Every decision is logged in the thread, and three blocks in a row pause it. It needs both its setting and the thread's switch.
- **A shorter Overview.** Its foot is one quiet link, **··· Review, rewind and more**, that opens a menu: Review (Critic, Cross-examine, Notes on lines, Verify), Ship (Commit, Open a pull request), the thread (Rewind files, Last turns, Open in editor, Hand back to agent, Approve for me, Restart fresh, Configure repo, Copy summary), Pin and Archive (two taps). The last turns and the handover row fold away until you open them.
- **Context** in the Overview's facts: how full the lead's context is, as a bar and a percentage, with **Restart fresh** from 60% while the lead isn't working.

### Pins and accounts
- **Mark up** on a before/after card: tap to drop a numbered pin, drag to frame an area, write what should change. Up to 24 pins; pins live on the agent, so a phone and a desktop show the same ones. **Send now** sends the frames with the numbers drawn on them; **With my next message** adds them as a chip. A card in the thread keeps the marked frames. **Live page** takes a fresh screenshot to pin on.
- **Accounts and credits.** Settings → Routing → Accounts and credits lists the logins you name (a provider on this host and a plan or paid credits). Faro reads names and usage Paseo reports, never a key. When a thread runs out, its limit card offers your other account first, then another vendor, then waiting, then paid credits, which ask first ("This spends money"). **Other accounts first** is Ask me, On their own or Never; the quota dock shows a line per account.
- **Paid credits.** A hand-off onto a model that bills extra credits (Fable, Astra, a per-token lane) needs your tap on "This spends money" while **Paid credits** is Ask first, which is the default. Never refuses it whoever taps. Only Allowed lets an unattended hand-off use it, as a last resort and only with the unattended hand-off on.

### Settings
- **Agents & Alerts** gains Long work, Questions, Sounds, Status companion, Motion, Review, Mission Control, Composer, Transcript and cost and Review and approvals sections. **Routing** gains Accounts and credits and Outages and model changes. Sounds, the status companion, motion, the review brake and Mission Control are per device.

### Also
- Everything new is in Spanish. Doctor checks the sixteen painting files.
- **Each host runs its own Faro.** A thread on a host still on 1.11 shows 1.11's header buttons, pills and cards until that host runs 1.12; the sidebar, Home and Mission come from the Faro on this device.
- **Model names as they're written**: DeepSeek V4.1 Flash, GPT-6 Mini, Opus 4.5 (cards said "deepseek v4.1 flash").
- **Mission's header** has the views, search and New task on the title's line, Your queue under it, and the Captain's box starts at one line.
- **Home's Recent** puts where a thread runs on the right, beside its time.

### README
- **Flows**: 21 new diagrams (steer and the hold, the side chat, Run; peek, the status button, review load; contract and drift, the critic gate, question defaults; the mission budget, Restore and Branch, the handoff sheet, a vendor that is down; evidence, the guided review, Approve for me, Look after this PR and Merge, pins; linked tasks, CREW.md and trust) and nine changed (the big picture, what every agent gets, the Captain, Auto-Run, turn start, after every turn, the quota limit with accounts, and What needs you). The pull request loop is now Look after this PR.
- **What's in v1** describes 1.12 and has new sections for the status button, contracts and questions, review and approvals, before and after with pins, turns and accounts. Settings, Commands, Privacy, Known limits and the file tree are in step. The screenshots are still from 1.11.

### Off by default
- **Approve for me** (its setting and each thread's switch), **Critic before Auto-Run**, **Build in parallel**, **Keep going** while it asks, **When a vendor is down** (Off), **After you answer, open the next one**, sounds **while Paseo has focus**, the **Same files** strip, **Look after this PR** (per PR), **Merge when ready** and **Archive on merge** (per PR, each).
- No account is named until you name one, so quota limits behave as before until then.
- **Mission contract** is Never, so Home's handshake starts off.

### Removed
- **Fix CI**, **Address review** and **Watch until green** in the Pull request section. Look after this PR, with Fix on each check and comment, does the same and more. The setting still called **Watch until green** is how many CI fixes it sends before it gives up and pushes.

### Not done
- Restore doesn't bring back untracked files. A mission's budget is checked when a turn ends, and Codex reports token counts that run low.
- The side chat's answers arrive whole, not streamed.
- **Plan assumptions aren't shown.** The discipline asks agents to list what a plan takes for granted as `Assumes:` lines, and the code to mark one **Not true** (which denies the plan) is written, but no card shows it yet.
- Pins mark the screenshots Faro took before and after a turn, and a Live page you ask for. A live frame that follows the running page is not built.
- `docs/REFERENCE.md` still describes 1.11.
- **The prototype's turn rail** (dots beside the transcript, coloured by investigate, build and verify) isn't built: Paseo gives a plugin no place inside the transcript's column. Last turns in the Overview lists them.
- **A swarm doesn't wait for you.** A step whose model stops for a permission, or whose merge conflicts with the steps already merged, counts as failed and says why; the rest carry on, and its worktree is still there.

## 1.11.3 — 2026-12-01

Fixes found while drawing 1.11.2's flows.

### Notifications
- **Quota-limit pushes follow your levels.** They checked only Notify when needed, so a limit you'd made passive, Quiet and Send to phone never still pushed. They now go through the same gate as a failure: Notify when needed, the limit's level in that project, then Quiet, Send to phone and whether a Faro window has you. Like a failure, night hours don't hold them.
- **A turn that ends on a question follows Notify when needed.** It was gated by Notify when an agent finishes, so turning finishes off also silenced questions that leave the agent waiting on you. Now it's treated like a question asked mid-turn. Plain finishes still follow Notify when an agent finishes.
- **"Auto-Run is stuck" says what went wrong.** The push always said the check still fails, even when the last attempt's agent stopped with an error. It now says which happened, and so does the next attempt's brief.

### Repo trust
- **A worktree with no `.faro` files of its own can be trusted from its own panel.** Its card showed the main checkout's untrusted files, but Inspect files and Trust read only the worktree, so they showed nothing and answered "Nothing to trust". All three now read the same files, and Trust trusts the main checkout's, exactly as shown.
- **Long config commands are refused, not cut.** `.faro/config.json` cut `worktree.setup`, `worktree.teardown`, `hooks.*` and `preview.capture` to 400 characters (`check` and `fullCheck` to 500) before checking them, so an over-long command ran as its first 400 characters, and that cut version was what you trusted. A command that isn't one line of at most 400 characters without backticks is now left out whole, and Doctor names it.

### Unchanged on purpose
- **`onVerifyFail` still fires only from Verify.** Check only shows you the output itself, Auto-Run feeds each failure to its next attempt and pushes once when stuck, and Schedules report through the digest. Firing the hook from those would page a script for failures nobody needs to act on yet.

## 1.11.2 — 2026-12-01

A README that draws every flow, and a fix to Always rules found while drawing them.

### Always rules
- **A broad rule no longer covers a chain joined by a new line or a lone `&`.** `npm run *` matched `npm run build` with `npm publish` on the next line, or after `&`, and Faro allowed it without asking. Destructive commands were never covered. A new line and a background `&` now split a command the way `&&`, `;` and `|` do, no rule covers a command on several lines, and Always isn't offered for one. An exact rule saved for a multi-line command stops matching, so Faro asks again.
- **What it runs reads every line.** A multi-line command whose first line only reads (`ls`, then `npm publish`) said "Only reads"; it says it writes now.

### README
- **Flows**: about forty diagrams of every path Faro takes, from Home to a merged PR. Starting work and what every agent gets; picking a model, with the full scoring table; delegation, checked results, claims, councils, arenas, the Captain and Auto-Run; turn start and end, the finish push, calm pushes, how an answer is read, quota limits and the queue; what needs you, levels, who gets pinged and when, the digest; answering a permission, What it runs, Always rules, own files and snooze; repo trust, the check, Verify and Commit, Rewind, Restart fresh, the PR loop, worktrees, schedules and Hand back. A big-picture map on top, and which Paseo hook drives which flow.
- **Says what the code does** where it promised more:
  - A quota limit pushes as well as showing its card. The card offers Continue on, Resume now and Don't auto-resume, and "continue" goes a minute after the reset.
  - The reserve and extra-credit models are heavy penalties in the router, not exclusions. A delegated review is steered away from the calling agent's vendor. High effort gives way to the saver strategy or a workhorse's own effort.
  - Council seats come from the strongest models and can share a vendor. The arena judge needs Auto-judge and two successes. Keep archives the other agents but leaves their worktrees.
  - At night, thread, arena and council pushes are dropped, not held for the digest. Calm keeps level-based notices off your phone while a window has you, but not the digest or run reports.
  - Plan first asks for phases; it doesn't switch to plan mode. Critic starts one reviewer. Scheduled agents commit themselves (Faro doesn't). Auto-Run ignores changes under `.faro/`.
  - Inbox groups keep a fixed order. Always is for shell commands. Files a thread made aren't limited to its project. A PR snooze wakes when the checks finish, whatever the result.
- OVERVIEW: full access is off by default, the progress file is per agent, and the inbox and levels are listed.

## 1.11.1 — 2026-12-01

- **The hold texts match what Faro does.** While you type or review, active and urgent notices wait for your next pause; only critical ones come through at once. Settings → Interruptions and the inbox footer said urgent ones didn't wait. The footer now also drops the pause when Hold is off.

## 1.11.0 — 2026-12-01

Faro interrupts less, and better. Every notice has a level, you can turn the volume down, and answering is the same card everywhere.

### Levels
- **Four levels.** Passive shows up but never pings. Active pings at your next pause. Urgent breaks through Quiet. Critical always breaks through.
- **Each kind of notice starts somewhere sensible.** A blocked permission or an error is urgent; a plan, a question, a usage limit or a finished thread is active; a command that deletes data is always critical. Change any of them in Settings → Faro → Levels.
- **Corrections become rules.** Tap the level under a card to move that kind of notice in that project up or down. The card says why it sits where it does ("Your rule for design-notes"), and every rule is listed in Settings with Remove.

### Quiet, pauses and your phone
- **Quiet**, a moon in the inbox and the sidebar: only urgent and critical break through, the rest wait in the inbox.
- **Hold while I'm busy**: while you type or review, notices wait for your next pause, then arrive together ("While you were busy: 2 need you"). Critical ones don't wait.
- **Send to my phone** when you're away (or always, or never). Away means no Faro window has you; with Calm pushes off, Faro pushes even while you look, as before.

### Inbox
- **A new screen**, in the sidebar with a count and in the Command Center: what needs you grouped into Approvals, Questions and Failures, most urgent first, then To review and Coming up.
- **Process mode** shows one card at a time with "1 of 3" and a progress bar. Back and Skip, J and K, or swipe on a phone. Esc leaves.
- **All caught up** when nothing needs you, with how many threads are still working.
- `/inbox` opens it, `/inbox process` starts Process mode.

### Snooze
- **Snooze** a card for 30 minutes, 1 or 3 hours, until tomorrow at 9:00, until its next turn ends or until you're back; on a thread with a PR, until its checks pass or it merges.
- **When…** takes plain words: "in 45 min", "tomorrow 9:00", "after CI", "when #212 merges", in English or Spanish. Snoozed cards wait under Coming up, with **Now** to bring one back.

### Permissions that know the risk
- **What it runs**: the real command, judged by its worst part (`cd x && rm -rf y`), in plain words: only reads, deletes files, can't be undone, takes the whole folder, reaches outside the project, downloads a script and runs it, installs packages, carries a secret.
- **Hold to run** for a command that can't be undone, with **Archive** and **Deny** as the easy ways out. The server refuses a destructive allow that wasn't held.
- **Files the thread made itself** are allowed without asking when it changes or removes them (Settings → Interruptions, on by default). A recursive delete still asks, even inside its own folder.
- **Always…** shows the rule before it saves it, exact or broad (`npm install *`), with how many recent commands it would have covered. A rule never holds a secret, and a destructive command never gets one.

### One answer card
- The same card answers in the inbox, Mission Control and Process mode: the verbs that fit the request on top, then how loud it is and why.
- **Undo names what it undoes**: Undo allow, Undo deny, Undo snooze, Undo rule. The answer waits five seconds before it goes out, and ⌘Z / Ctrl+Z takes it back. The clock stops while you hover, touch or focus the toast.
- Reply, Snooze and Open sit on the level line at the foot of every card (icons on a phone), so the verbs never wrap. On a phone a destructive card gives Hold to run the full width.

### Also
- Everything new is in Spanish.

## 1.10.0 — 2026-11-29

A quieter Faro. Fewer things on every screen, one style of glass, and a model picker that works like a menu.

### Model picker
- **A menu, not a panel.** It floats from the control that opened it, over a dense sheet of glass, and closes on a click outside or Escape; on a phone it is a sheet from the bottom. A search on top, then Auto, your profiles and each provider's models, one 34 px line each: the vendor's mark, the name and a tick.
- **Providers are headings**, the name in small grey letters and what's left of the quota as a percentage, amber and red only when it runs low. The vendor buttons, quota rings and the bolt for workhorses are gone; the search finds a vendor by name.
- **Profiles are lines** with the model and effort they run in grey, not chips.
- **Badges only where they change the decision**: Extra, Per use and Free. Plan and Go, the usual case, stay quiet; hover says how a model is paid for.
- **The effort** is a segmented control under the list, shown only for a model with a choice of efforts. Done and the key hints are gone; the keys still work.
- **The control in the composer** is plain text at rest (the mark, the name, Auto's pick in grey) with a soft wash on hover. The effort moved to its tooltip.
- Dated build numbers are dropped from model names ("Sonnet 4.5 20250929" is "Sonnet 4.5").

### Sidebar
- **Projects are lines** with a small flat initial in the project's colour; their threads sit under the name as plain text, 30 px, with no avatar. The count, the guide lines and the second line of model and diff are gone.
- **The open thread** is a soft wash, no edge or shadow. Status sits on the right: a spinner while working, a square when it needs you, a dot when unread.
- The fold chevron shows beside a project's name on hover, and **+** only on hover.
- The filter is a quiet field. The quota dock is one line, closed; it turns amber when a window will run out before it resets.

### Home
- One headline, no greeting or subtitle. The mode tabs are words.
- **Plan first** and **Dictate** are icons beside the wand. The folder line shows only when it says more than "a chat".
- The starters live in the wand. Recent rows show the title and the project.
- The theme strip is a dot per theme and a light/dark switch.

### Mission Control
- Done rows lose their avatar and the diff bar; an unread dot sits in the margin so titles line up.
- The header's search, view switch and Ask Captain are quiet controls; **New task** is the one accent.
- Done's filters are words, no icons.

### Glass
- One recipe everywhere: fill, blur and saturation behind it, a lit edge. The highlight across the top is half as bright, and accent buttons are flat, without the glow.
- Scrollbars show only while you hover a list.

## 1.9.2 — 2026-11-29

A compact model picker that says how each model is paid for, and four fixes from an outside review.

### Model picker
- **One line per model**, about 34 px: the vendor's mark in its colour with no tile behind it, the name, a bolt for a workhorse, then how it's paid for and a small quota bar with the share left. Where the same name comes from two places (two Claude accounts, Go and Zen), the provider follows it.
- **How it's paid for**, as a badge: **Plan** (in a subscription you sign in with), **Go** (OpenCode Go), **Per use** (OpenCode Zen, billed per token), **Extra** (Fable's extra credits), **Free** (a free preview, whose terms may let the provider keep prompts). Per use and Extra are amber. Hover, or a screen reader, gives the sentence. No prices: Paseo sends none and a table of rates would go stale. A model on your own key shows no badge.
- **Vendor buttons** beside the search keep one vendor's models (and profiles). **Profiles** are a row of chips above the models; hover shows the model and effort.
- **Effort on a slider** in a dock under the list, one stop per option, that snaps and commits when you let go. The list never moves when you pick an effort. Picking a model with several efforts keeps the panel open for the slider; **Done**, Enter or a second tap on the model closes it. Alt+←/→ from the search steps it. For Auto or a profile the slider shows the effort it will run at, dimmed.
- **The pill** is shorter: the mark, the name, the effort as four rising bars (its name on hover), and an amber badge when the pick costs money on top, Auto's pick included. In a chat the effort applies on release, not at every stop.
- Arena uses the same lines, chips and filters.

### Fixes
- The timeline's delegation rows, council seats and the empty Next view showed the Pixel theme's block glyph in every theme; they use the theme's own mark now.
- Home's **Mission Control** link had two chevrons.
- The screen mark that gives Home and Mission their glass waited for the full pass (up to 350 ms), so a new screen briefly painted under the old one's glass. It follows on the next frame now.
- The sidebar's guard against a row press riding along with its inner button blocked any row tap for 300 ms after any button; it only drops the press that came with the same click now.

## 1.9.1 — 2026-11-29

An audit release: every confirmed finding from two outside reviews, fixed and tested. Safer defaults, trust that covers what actually runs, Rewind and worktree cleanup that can't lose work, and the small things that were wrong.

### Defaults
- **Full access by default**, **Archive idle workspaces** and **Resume after quota reset** are now off until you turn them on. If you relied on them, check Settings → Plugins → Faro.
- Judges, council seats and critics start in a mode that asks before edits and commands (Claude Always Ask, OpenCode Plan, Codex Auto), even when a handoff carried full access over.
- The Faro layout no longer applies itself on first load: Settings → Appearance → **Faro layout** applies it, saves your layout first, and **Restore** puts it back. It keeps what you hid in the sidebar hidden and no longer hides another plugin's items.

### Trust
- A check Faro detects itself (`package.json`, Makefile, Cargo…) runs on its own (subagent results, Auto-Run, Arena, Schedules) only after you allow that exact command on the repo's card. Run check and Verify, which you press with the command in view, work as before.
- Untrusted `.faro` files mean no check at all, instead of falling through to `package.json`.
- Trust is decided on the bytes that are then used: one read, hashed and parsed, so a file swapped in between can't slip in.
- The trust card lists every command a config would run (hooks, worktree setup and teardown, preview capture, the webhook), shows files up to the full 64 KB the hash covers, and names a file that's too big.
- A worktree shares its repo's trust while its `.faro` files match the main checkout's; an edit asks again. Stopping trust from a worktree stops it for the repo.
- A trust change drops the cached check at once.
- Trust is kept by a folder's real path, so a folder reached under another name (a Windows 8.3 short path, a symlink) is still one folder, and its worktrees find its trust.

### Work you can't lose
- Rewind refuses when another branch is checked out than the one the turn began on: `reset --hard` would have moved that branch instead. Checkpoints from older versions can't say which branch, so Rewind is off for them.
- Worktree cleanup treats "can't tell how far ahead" (a stale `origin/HEAD`, a pruned base) as not merged, never as safe to delete.
- Auto-Run doesn't tick a task whose agent stopped with an error, keeps a task open (unticked, its work unstaged in the tree) when its commit fails, gives the repo's pre-commit hooks 10 minutes, and leaves a captain's ledger out of its commits.
- Merge refuses drafts, conflicts and checks still running, and pins the head commit it showed (`--match-head-commit`).
- Faro's state, insights and trust files are written atomically.

### Privacy
- Council snapshots never read env files or keys, and redact secrets in the file heads they include.
- The webhook's title and detail are redacted before they leave.
- Faro's scratch (`.faro/shots/`, progress notes, the ledger) goes in the clone's `.git/info/exclude`, so it stays out of `git status` and commits.
- The README's Privacy section now lists dictation, Google Fonts and the decision model's key.

### Accuracy
- File diffs show exactly what git prints: repeated or passing-looking lines were folded into one.
- A question just above a `Next:` line, or a closing "waiting for your answer", counts as a question; rhetorical ones ("who knew?") don't.
- The Unverified badge ignores negated claims ("not done yet") and decorative ticks ("✓ Done"), and reads "42 tests pass" and "passed: 42" as evidence.
- Routing: "tema" alone is a topic, not a theme; "resume" alone is not "summarize"; a short task with no keyword is build work, not quick.
- Scheduled runs show in the digest with their commits and check result; Insights counts them as their own flow.
- A subagent that lists its files is judged on those, not on what a sibling changed in the same folder.

### Smaller fixes
- "gh isn't installed" only when gh is actually missing, not when an issue isn't found.
- Untracked folders in Changes list their files (up to 200), and several screens polling one folder share a git read.
- Worktree ports skip blocks holding well-known ports (Vite, Postgres, Redis…) and ports already in use, and two worktrees made at once no longer get the same block.
- Calm pushes go out within a minute even when finishes keep arriving.
- Pushes follow the interface language: pick Español and Faro's own pushes are in Spanish too (already on Español? pick it once more). Agents' text stays as written.
- Timers (schedules, the PR watch, the digest) wake after a daemon restart on any activity, not only a few kinds.
- Profiles are chosen by tags in their notes instead of fixed ids: `[faro:default]`, `[faro:captain]`, `[faro:hidden]` (`[subagent]` still works).
- CI runs the typecheck and tests on Linux and Windows. New suites cover safety, layout, privacy, accuracy, plumbing and Spanish coverage (every `t()` string has its translation).
- Removed unused code (`crewColor`, `handoffContext`, `Claims.heldBy`); the check runs through the shared shell runner.

### Not done
- Splitting `index.server.ts`, renaming the version-named test files, and loosening the DOM coupling in `client/web.ts`: refactors with no behaviour change, left for their own release.

## 1.9.0 — 2026-11-29

Visual craft and security: a trust bypass and four smaller server bugs closed, a sidebar that says what each thread is doing and starts new ones per project, a calmer Mission Control, and Home without the boxes.

### Security and correctness
- Trust fails closed on big files: a `.faro/check` or `.faro/config.json` over 64 KB was left out of the trust hash, so it could grow after you trusted the repo and still run. Now an oversized command file is never trusted, trusting it is refused with a message, and the check reader uses the same 64 KB cap.
- `faro_route` and `faro_delegate` accept `escalate: true`, which the fallback message already asked agents to send; it routes to a stronger lane on the first try instead of only from the third attempt.
- A rewind whose pre-turn changes don't apply back cleanly no longer looks like a failure with nothing done: the reset is reported, the checkpoint is cleared, and the message names the commit (`git stash apply <sha>`) and the "Faro: before rewind" stash.
- A checkpoint that took longer than 3 s to save could land after the turn had started and later rewind to the wrong point; a late checkpoint is now dropped and the slot cleared.
- Redaction catches a bare 40-character AWS secret key when "secret" or "aws" is nearby.
- Council votes read "Voto: c porque…" and "b, with a caveat" as letters; "a phased rollout" and "e.g. …" stay text.
- A turn with no checkpoint (git failed, no commit yet) clears the last turn's, so Rewind never goes back two turns.
- Setting up a repo with an oversized `.faro/check` is refused before `.faro/config.json` is written.

### Sidebar
- A plain folder or branch-named workspace (five "reports" in a row) shows its lead agent's title instead.
- Project headers have a coloured monogram, a 12.5 px title, and a "+" that's always there (dimmed until hover). It no longer also toggles the group, and works for projects without an id.
- "+" opens a small composer inside the project: type and Enter starts a thread routed by Faro, empty Enter opens an empty chat; or start it on a new worktree, or send it to Home's Arena.
- Rows show Pin, New worktree and Archive (tap twice) on hover; selected and running rows get a second line with model · diff · age.
- Avatars are role icons (captain, arena, council, judge, critic, worktree) in the agent's colour; Pixel keeps its pixel glyphs.
- The fleet dock shows each vendor as a letter over a 16×4 quota bar; in the expanded list, the tightest quota is highlighted.

### Chat and Mission Control
- The chat surface is near-opaque paper (86–97 % depending on transparency), so the stream reads like a document over the painting.
- The model pill matches dated and build-suffixed ids ("deepseek-v4.1-flash-1017") and always shows Faro's pill once models are loaded.
- Mission's frosted backdrop applies only while Mission is on screen; a hidden Home no longer frosts the chat.
- With nothing running, the Working column folds into a "0 working · New task" pill and Done takes the width.
- Done is a list of dense rows (mark, title, project · model · role · where it left off, diff, age), with actions over the right edge on hover.
- Done's filters fit one line: a project chip that unfolds its projects, Unread, Changes; Mark all read and Archive old on the right.
- The idle captain bar is gone: "Ask Captain ⌘J" in the header (Ctrl J elsewhere), or the shortcut while Mission is on screen.

### Home
- The headline sits on the painting with a soft, borderless glow behind it instead of a white box.
- The presets row isn't there until there's a preset or something to save.
- The theme strip under Home sits in one compact glass capsule.
- "Recent" and "Mission Control ›" are the Recent card's own header.

### Not done
- Stream noise from other plugins: the "unknown snapshot · excluded from totals" line and the "Usage snapshot" pill come from token-ledger, and the "已编辑 N 个文件" card from better-paseo. Their elements have no stable test ids, so Faro can't restyle or hide them safely; it's a change in those plugins.
- Composer pills: Paseo gives them no stable ids either, so they keep Paseo's style.
- The `firstRequest` cursor in the timeline: not a bug. The window carries `nextSeq` across the whole timeline, so the cursor doesn't reset between pages.

## 1.8.3 — 2026-11-29

Visual craft: the glass takes the theme's colour, the models show their marks, empty lists say what goes there, and what waits on you glows a little.

### Surfaces
- Glass is tinted by each theme's accent (indigo on Aurora, ember on Brasa, green on Pixel), and so are the composer and Paseo's own cards; the light line along each card's top fades out before the corners.
- Pixel steps every corner down (cards 6, controls 4, chips 4) to sit with its pixel type.
- On dark themes, avatars are a deep shade of their colour with pastel eyes and a faint ring, instead of glaring pastels.
- Cards that wait on you (a Needs you card, a guard, a quota) have a soft halo in their status colour.
- A keyboard focus ring in the accent on every button and link, never on a mouse click.

### Details
- Model tiles show each vendor's mark (Claude, OpenAI, Gemini, DeepSeek, OpenCode); small tiles keep the letter.
- `+12 −3` gets a small bar: its length says how big the change is, green and red how much was added and removed.
- Empty lists have a line drawing, a title and the one action that fills them: Mission's columns ("Nothing running." with New task), its search, the agent tree, the sidebar filter.
- The theme strip loads 2 KB thumbnails instead of the paintings, fades them in, shows each theme's type ("Aa") and accent, and lines the tiles up evenly.

### Not done
- A rail joining consecutive cards of one turn: Paseo draws each plugin card in its own container, so Faro can't see its neighbours or where a turn ends.

## 1.8.2 — 2026-11-29

Smoother and clearer: things open and close instead of popping, icons say what they do, hover no longer moves the layout, and the buttons the audit found missing.

### Motion
- Panels, details and lists fold open and closed (height and fade) instead of appearing at once; chevrons turn instead of swapping icons.
- Segmented controls and Home's mode tabs slide their pill to the choice; the headline crossfades.
- Changing the painting crossfades the old one out.
- Copy buttons (captain reply, check output, commits, council and arena summaries) turn into a green check in place of a toast; so does **Mark all read**.
- Archive's Undo bar empties a thin line over its 5 seconds.

### Tooltips and steady layout
- Icon-only buttons show a tooltip after a short hover, with the shortcut where there is one (quota squares, the review gutter, composer tools).
- Hover actions keep their room and fade in (agent cards, presets, option buttons, panel rows, sidebar group headers), so nothing shifts or reflows; touch screens still show them. Sidebar groups fold open and closed.
- Sidebar and Home counts leave out agents waiting on Undo.

### New buttons
- Mission Control: **New task** in the header; the Captain's reply folds back, fades at the cut and has its own collapse button; **Open workspace** on each agent card; an answered inbox option shows that it was sent.
- Agent tree: guide lines and elbows, **Expand all** / **Collapse all**, a search that keeps matches with their parents and hides the rest, and a red **Archive subtree?** on the second tap.
- Before/after: Side by side, a Slider you drag, or After only; click an image for full size.
- Council: "{n}/{total} answered" while it thinks, translated lenses and replies, and **Retry** on a failed council (same question, lenses and models; once).
- Guard cards: **Dismiss** for a false alarm, remembered after a reload.
- Overview panel: **Open running agent** (and **Open agent** on a paused run), a **Run log**, PORT opens localhost, the copied and missing files list, Cancel next to an armed Merge, "Show all" past four checks or comments, review comments open in your editor, and an optional note on Hand back. Review diffs show old and new line numbers, and notes can be edited.
- Home: one panel open at a time and one Escape to close it; the path sits in the composer's toolbar; a Clear button on long drafts; the wand lists your saved prompts and works with the arrow keys; **Refresh models** when none show; a Light / Dark switch next to the themes; presets keep their row and show Cancel when armed.
- The element picker bookmarklet names the component under the pointer, and the wheel or arrow keys move to the parent or back.

### Spanish
- Roles, ages ("now", "yesterday"), preset names, starters, lenses and every new string.

## 1.8.1 — 2026-11-29

Fixes from the post-1.8.0 audit, each checked against the code first, and a lighter web layer.

### Follow-up queue
- A message queued while the agent sits idle goes now, instead of waiting for a turn that never comes. One left behind earlier goes first.
- Each row shows two lines, moves up and down, and loads into the composer (or swaps with what is there). Remove has Restore; Clear asks for a second tap.
- The composer's send and the turn-end hook take turns per agent and read the queue as it is now, so a message never goes twice and one queued meanwhile is never dropped.
- `faro.queue` gains `move` and `kick`.

### Things that failed quietly
- Watch until green spends a fix only when Fix CI reached the agent, and stops after three failed sends with "PR watch stopped".
- A schedule whose agent couldn't start (no quota, a host error) tries again every 10 minutes that day, without leaving an empty worktree behind each time; the day counts only once an agent started.
- A council whose seats fail before the synthesis is marked failed and settles, instead of thinking forever.
- Auto-Run commits the whole repository's changes without `.faro/shots` or progress notes; env files, private keys and credential files stay out and are logged (code like `src/lib/secrets.ts` and `.env.example` go in), also for a project in a subfolder; a task that changed nothing makes no empty commit.
- Before/after checks that something listens at the preview first (1.5 s) and says "Nothing answers at …" when the dev server is down; a slow or self-signed one still counts as up. `.faro/shots` keeps the newest 40 screenshots, none older than two weeks.

### Screens
- Before/after: a loader, "Couldn't load it" and "Image gone" with Retry; Reject takes an optional note inline instead of a prompt.
- Review notes: click a line number to leave a note; the code stays selectable, and notes show under their line with a remove button.
- Home: the sidebar's **+** switches the project even while Home is already open; the council setup closes with Escape or when another panel opens, and its model list scrolls.
- Dictation shows what it hears as you speak ("Listening…") and stops when you leave Home. A sentence that describes the bug ("No spinner shows") stays in the goal; only rules ("Don't touch the API", "No toques el API") go under Limits.
- Drafts follow their chat: switching chats saves the pending text to the old one and never shows it in the new one.
- Two hosts in one window chime once, through one audio context.
- "Archived 1 agent", and Spanish for every new string.

### Smoother
- No more polling timers in the web layer: one observer and a resize listener, throttled. Elements are measured again after a resize or a class change.
- No backdrop blur on cards and bubbles inside the scrolling chat; floating chrome keeps it.
- Fonts load with a `<link>`, not a CSS `@import`.

## 1.8.0 — 2026-11-29

A pass over every screen: one design system, what needs you first, fewer blind taps, and things you can copy, undo and inspect. Spanish interface.

### One design system
- One radius scale (24 floating, 18 cards, 12 controls, 6 badges), one divider colour, Faro's own type on every card, glass from one place.
- An agent's avatar has the same colour everywhere: the sidebar seeds it with the lead agent, like Mission Control.
- Icons on amber and green badges stay readable in light themes.

### Home
- Council options fold into one pill ("General · 2 rounds"); tapping a seat opens a list of models with their quota instead of cycling through them.
- A headline per mode, and a wand next to Send with Structure, Sharpen and the starters before the workspace exists.
- Presets: no empty row when there are none; rename and × on hover (always on touch), with a second tap to delete.
- The theme gallery is one line, with painting thumbnails behind a tap.
- The sidebar's **+** on a project opens Home on that project.

### Mission Control
- **Needs you** comes before the Captain when something waits; an idle Captain folds to "Ask the captain…". Its reply is an excerpt with Expand, no nested scroller.
- A card waiting on a permission or plan has a real **Open to approve** button; the reply field says it doesn't approve.
- Card actions show on touch screens, each with its own busy state; **Archive** has 5 s to Undo.
- Done: Unread only, Has changes, per project, unread first, and **Archive old done**.
- **Mark all read**, an unread count, and `Ctrl+Shift+,` for the next unread agent.

### Sidebar and quotas
- **+** on each project, guide lines for nested worktrees, folded groups open while filtering, "No matching threads".
- The closed quota dock names each square and shows the lowest window under 35 % ("Quotas · 18%"); long window labels fit; the pace legend is behind "?".

### Overview panel
- Actions in two blocks, **Review** and **Ship**; Run check and Verify are one **Verify** with **Check only**; **Rewind · 4m** stands apart, in amber.
- **Branch | Last turn**: the files the main agent's last turn changed, with their diffs: what Rewind would undo.
- **Inspect files** on the Trust card shows the check, rules and snippets before you trust them.
- **Configure repo** writes a starting `.faro/config.json` with the check Faro found and trusts it; it never overwrites.
- **Copy output** on the check result; tap a commit to copy its hash; **Start agent here** in an empty workspace.

### Chat cards
- A finished plan folds to "Plan · 10/10 done".
- Council: a compact stepper on narrow screens, "Was: …" for members who changed their mind, **Copy summary** (Markdown) and the run's weight (rounds, models, peak context). Arena gets the same, plus **Open worktree** and **Keep & archive others** per model.
- One-tap answers show the keys ("Press A–C") and a loader on the one you chose.
- Thread cards show the thread's summary and next step; limit cards count down live and keep the provider's message under Details.
- A card that crashes has **Retry** and **Copy error**.

### Composer and settings
- Arrow keys move through the model, arena, seat and Tools lists.
- Your own prompts can be loaded without removing them, edited, and deleted with a second tap.
- Settings in four tabs (Appearance, Agents & Alerts, Routing, Insights & Cleanup); Language (English, Español); an optional **chime** when an agent asks or finishes while Paseo isn't focused (quiet at night, calm with Calm pushes); Clear for the custom image; open an agent from the routing log; logs filtered to errors and copied; worktrees archived one by one; **Export / Import** settings as JSON.

### Notes
- New RPCs: `faro.trust-preview`, `faro.configure-repo`, `faro.turn-changes`, `faro.turn-file-diff`.
- New per-device settings: `language`, `chime`, `settingsTab`.
- 24 test suites.

## 1.7.0 — 2026-11-29

What other agent workspaces do that Faro didn't, done Faro's way: on the daemon, deterministic where it can be, and trusted per repo.

### Worktrees ready to run
- `.faro/config.json` → `worktree`: `copyFiles` (ignored files like `.env.local`, never over a file the checkout has), `setup` in the background, `teardown` on archive, and `ports: true` for a block of ten ports per worktree as `FARO_PORT` / `PORT` in every agent and terminal there. Worktrees read the source repo's trusted config. The Overview panel shows the ports, copied files and setup output, with Run again.

### Review and handover
- **Review in place**: tap diff lines in the Overview panel to leave notes; **Send review** sends them as one message with `file:line`, the hunk and the note. Unsent notes are kept on the device.
- **Open in editor** (VS Code, Cursor, Windsurf, Zed) and **Hand back to agent**: Faro snapshots the tree when a turn ends and sends only your edits since then.

### Pull request and CI
- The Overview panel reads the branch's PR with the GitHub CLI: checks, unresolved review threads. **Fix CI** sends the failed job's log, trimmed; **Address review** sends the threads; **Watch until green** sends each new failure (up to 3, configurable) and pushes when green or stuck; **Merge** squash-merges with a second tap.

### Plans and subagents
- **Auto-Run** of `.faro/plan.md`: a fresh agent per open task, the project check as the gate, commit and tick on a pass, retries with the failure, a pause at `[HUMAN]` lines.
- **Typed subagent results**: subagents end with a `faro-result` block; the daemon checks it against git and the check, and reports `UNVERIFIED` or `DONE_WITH_CONCERNS` when the claim doesn't hold.
- **File claims**: `faro_claim` / `faro_board` for the main agent and its subagents; released when a subagent's turn ends.

### Mission Control and Home
- **Agent tree**: Captain → workers → critics, council chair → seats, judge → candidates, live, with Archive finished and Stop subtree.
- **GitHub issue intake**: paste the URL, Import issue, and the labels suggest the mode.
- **Dictation** into Goal / Limits / Done when; **drafts** kept across reloads for Home, the Captain and inbox replies.

### Automation
- **Scheduled agents** in Settings: own worktree, a workhorse, the check; silent when nothing changed, in the digest when something did.
- **Event hooks** (`onTurnAfter`, `onVerifyFail`, `onCouncilDone`, `onArenaDone`, `onLimit`) and a webhook, per repo or in Settings.
- **Follow-up queue** in the composer: up to three messages, sent when a turn ends well, paused on a question or failure.
- **Before/after** screenshots of UI turns with a `preview` config, as a chat card with Approve and Reject.
- **DOM bridge**: a bookmarklet copies an element's selector, React component and your note; Paste element (Tools) or Home turns it into a brief.
- **Spend**: turns and minutes by project and flow in Settings → Insights, and a soft per-agent turn budget.

### Notes
- New daemon state in `~/.paseo/faro-state.json`: worktree records, PR watches, Auto-Run, schedules' last runs, spend.
- 23 test suites.

## 1.6.1 — 2026-11-29

Fixes from a third audit: state that survives a reload, multi-host links, a calmer Overview panel and a lighter sidebar.

### Fixes
- One-tap answers no longer stay "done" on later questions: an answer is keyed to the question's turn, not the agent.
- The A–H shortcuts stay quiet while a dialog, sheet or Command Center is open.
- Several hosts: Implement, Send to captain, limit-card hand-offs and guard links open the agent on its own host.
- The panel's critic avoids the lead's real vendor (DeepSeek through OpenCode counts as DeepSeek).
- Council seats in Home are filled exactly as the daemon fills them, models repeating when vendors run out; "Reset seats" goes away once the council shrinks past the seats you changed.
- A council reloaded from metadata keeps its quick mode, lens pack and nonce.
- Presets keep the council's lens pack and quick round.
- Council follow-ups (Implement, ADR, Send to captain) and guard actions are stored on the agent, so buttons stay done after a reload and a second tap doesn't run them twice.
- Rewind's second tap and the guard's arming time out after 5 s and can be cancelled; their timers are cleaned up.
- **Escalate** now starts a new thread on a stronger model from another vendor, with the original task, the last answer and the current diff, and opens it.
- Commit hands off to the main agent only when no fast model has quota; git errors are shown as they are.
- Mission Control: the Captain's input follows the same Enter rule as Home, a prompt passed in replaces the draft, and the context meter's Restart fresh works on cards.
- Tools → This repo clears when the chat has no folder, and Enter in its search reaches the repo rows.
- Settings saves one change at a time, so two quick toggles no longer race; save errors show. The custom image has its own Apply button.

### Calmer
- Tapping a changed file in the Overview panel opens its diff (read with git: no model, no tokens). Asking the agent about it is a separate button.
- Mission search filters the inbox too, counts what it shows, and says when nothing matches.
- The sidebar filter hides groups with no match and counts what's left; a matching worktree keeps its parent row.
- Home's send button looks off while it can't start, and still says why when pressed. Changing mode or pressing Escape closes the project list.

### Lighter
- The sidebar reads which projects are working once, not once per project, and Mission cards share one count of their threads.
- The quota dock shares Home's cache instead of keeping its own copy.
- The motion styles are written per Faro copy and removed with the rest of the look.
- `home.tsx` is split into `client/home/`: council setup, project selector, presets, theme gallery and constants.

## 1.6.0 — 2026-11-29

Fixes and hardening from a second audit, plus a guard that watches turns.

### Security
- **Repo trust.** A repo's `.faro/check` and `.faro/config.json` can run commands and steer every agent, so Faro now ignores them until you trust that repo in the Overview panel. Trust is stored by content hash in `~/.paseo/faro-trust.json`, outside the repo, so any edit asks again. Commands must be one line with no backticks or control characters, at most 400 characters. Doctor shows repos waiting for trust.
- **Redaction before the decision model.** Keys, tokens, JWTs, PEM blocks, URL credentials and `SECRET=` pairs are masked, code blocks are dropped, and only the first ~800 characters of prose go out.
- **Council positions are fenced.** Each one is wrapped in `<position>` tags with a per-council nonce, and anything in a member's text that looks like the tag is defanged, so a position can't pass off its own instructions as Faro's.
- New project folders never take a Windows reserved name (`CON`, `NUL`, `COM1`…).

### Fixes
- "I recommend a phased rollout" no longer marks option A. A lower-case letter counts only when "option" names it.
- The chat's model pill hides Paseo's own picker only once it knows it can draw itself, so the composer never ends up with neither.
- Several hosts: the quota dock, Next agent and navigation are keyed per host, so two daemons no longer share or overwrite them.
- The project check never starts a watcher: `vitest` gets `--run`, `jest --watch` scripts are skipped in favour of `test:ci`, and agents are told to run checks non-interactively.
- Lower-case council votes ("vote: b)") are read; "vote: a phased rollout" stays text.
- Changed decider settings or a newly added key apply at once; a missing key is looked up again after 15 s instead of 5 minutes.

### Faster
- One shared reduced-motion listener instead of one per animated component. Glyphs draw as a single SVG on web. Hop animates only when a count goes up.
- The digest remembers its last send in `~/.paseo/faro-state.json`, so a restart or a laptop waking up neither resets the wait nor sends twice.

### Council and check
- Members answer in the decision's language; only the labels stay in English.
- **Lens packs**: General, Security, Architecture, Product. Lenses rotate across seats per council, and the chair comes from a vendor no member uses when one is free.
- **Quick council**: one round, no rebuttals.
- A council stuck on a member whose provider died moves on after 15 quiet minutes.
- Check detection for Flutter/Dart, Gradle, Maven, .NET and Composer.

### Resilience
- Each card, screen, panel and composer control has its own error boundary: one bad shape shows a line instead of taking the chat down.
- **Recent logs** in Settings → Insights: Faro's last 200 log lines on the daemon, tagged by area.
- Recaps, councils and wait marks carry a version (`v: 1`).
- Escape closes the model and arena panels and puts focus back on their button.
- The sidebar's warning and loader colours come from the theme. Lavanda and Matcha's faintest text now has at least 3:1 contrast, and a test keeps every theme there.
- Golden fixtures: 26 real-shaped answers, English and Spanish, pin down options, recommendations, closing questions, unverified claims, stances and votes.

### New
- **Rewind turn.** Before each turn Faro takes a silent checkpoint with `git stash create`; it touches nothing and stays off the stash list. "Rewind turn" in the Overview panel puts tracked files back as they were. What was there goes to a real stash first, so a rewind can be undone with `git stash pop`.
- **Going in circles?** Three turns in a row on the same files with the same red check raise a card: Attack the premise, Stop and rethink, or Rewind.
- **Escalate.** When a delegated thread comes back BLOCKED or with concerns, or fails twice, its parent gets a card that re-delegates it to the strongest model with the current diff.
- **Same files.** When two agents in one folder edit the same files within half an hour, a card names them and offers to coordinate.
- **Calm pushes.** Finishes wait about 12 seconds and arrive as one push, and none arrive while you are using Paseo (window focused and touched in the last 2 minutes, so a desktop left in front while you walk away stops counting). Questions still push at once.
- Settings → Agents: **Calm pushes** and **Turn guard**, both on by default.

## 1.5.0 — 2026-11-29

Fewer tokens per task, lighter rendering, and tools for running Faro unattended.

### Fewer tokens
- **Verify runs on the host.** A pass costs no model turn and is recorded on the agent; only a failure goes to the agent, as the command and the lines that matter.
- **Commit on a fast model.** A short-lived agent gets only the staged diff and the last five commit subjects. Settings → Routing → Commit with.
- **Pre-built context.** Critics get the branch, changed files and check up front. Councils get a repo snapshot (tree, git state, check, mentioned files) once, in round one. The arena judge sees each candidate's check result, run by Faro.
- **Council round two** quotes each position from its Vote/Stance line, capped at about 2,200 characters, and is skipped when every seat agrees: same vote with high confidence, or the same free-text stance.
- **Restart fresh** can have a fast model write `.faro/progress.md` from the last messages and the diff. Settings → Routing → Restart fresh writes.
- **Lighter discipline** for chats with no project and quick or explore tasks. The system prompt keeps a stable order with no timestamps, so caches hit.
- `faro_result` and check output drop ANSI codes, progress bars, repeated lines and long runs of passing tests.

### Faster
- Theme paintings are WebP (about 300 KB in all, down from 1.5 MB) and load as blob URLs instead of base64 in a style tag.
- Cards inside scrolling lists no longer use backdrop blur. Pulse dots and the pixel loader animate with CSS on web; progress bars scale instead of resizing.
- `git status` uses `-unormal`; timeline reads fetch two whole turns and the head of the chat instead of the whole history. Home classifies the prompt after a 350 ms pause. Wait marks reconcile five agents at a time.

### Fixes
- `git init` no longer flashes a console on Windows. The Home path hint uses your Chats folder. The Captain's folder follows your Chats folder (an existing `~/Paseo/Orquestador` keeps working).
- The check cache notices a changed `package.json`, `.faro/check` or `.faro/config.json` at once, and is cleared after every turn. Monorepos (workspaces, Turborepo, Nx, pnpm) pick a fast root script.
- The OpenCode Go key is also found under `%LOCALAPPDATA%` and `%APPDATA%` on Windows.

### New
- **`.faro/config.json`** per repo: `check`, `fullCheck` (asked for before a PR), `rules` added to the system prompt, `route` overrides and workhorses, and `snippets` shown in Tools.
- **Hand off on quota**: off, subagents only, or every agent. Faro continues on another vendor at once instead of waiting for the reset. Council seats and arena candidates never move.
- **Scope drift** card in the Overview panel: secrets or env files, a lockfile without its manifest, files `.faro/plan.md` doesn't name, or a quick task touching many files. "Only what I asked" steers the agent back.
- **Tools → This repo**: Attach git diff, Attach last check failure, and the repo's snippets.
- **Worktree cleanup** in Settings → Cleanup: lists worktrees with their git state and archives only merged ones with nothing uncommitted, checking each again first.
- **Insights** in Settings: what Faro saved this week (delegations on workhorses, checks without a model, handoffs, skipped rebuttals). Counted locally in `~/.paseo/faro-insights.json`; nothing is sent.
- **Doctor** (Settings → Insights, or `/doctor`): CLIs, quotas, decider key, paintings and the project check, with no model call.

## 1.4.0 — 2026-11-28

Fixes and improvements from a full audit, plus a few new tools.

### Fixes
- Council: seats that fail to be created or briefed no longer stall the debate. With fewer than two seats the council says why it couldn't convene. A failed rebuttal falls back to that member's first answer. The "changed mind" badge and the tally sent to the chair now use the same rule. Finished councils are dropped from memory.
- Quota limits: an ordinary 429, a `QuotaExceededError` from your own code or a stack trace no longer passes for a usage limit. Pending auto-resumes survive a daemon restart. A handoff keeps the parent, role and full access, and the stuck chat gets a card that points to the new one.
- Restart fresh: each agent writes its own `.faro/progress-<id>.md`, so two restarts in one folder no longer overwrite each other. The successor gets the commit and dirty files it started from. A failed send no longer leaves the agent marked.
- Git: file names with spaces, accents or renames are read correctly. Repos with no commits work, and untracked files count their lines.
- Arena: launches that came up short, archived candidates and gateway vendors (DeepSeek through OpenCode) are handled. The judge only starts with two finished candidates.
- Wait marks, scenery keys, the decider's cache and the unverified badge each had edge cases fixed.
- React: navigation and setup calls moved out of render, and the sidebar no longer re-renders every row on each change.

### New
- **Run check** in the Overview panel runs the project check on the host and shows the output. A failure can go straight to the agent.
- **Council actions.** "Decide without the rest" while a member is stuck. Once decided: Implement (a new agent builds it), Send to captain, and Save as ADR (`docs/adr/NNNN-title.md`).
- **Council seats** can be tapped in Home to pick each model, and "Always rebut" keeps round two even when everyone agrees.
- **Arena card** at the top of the judge's chat: every candidate with its model, diff and state.
- **Presets** in Home: save the current mode, model or arena line-up, council size and toggles; tap to restore, long-press to remove.
- **Quota pace alerts**: one push when a subscription window will run dry before it resets. Settings → Agents.
- **Routing log** in settings: the last agents Faro routed, the model it picked and why.
- **Your own prompts** in Tools: save the composer text as a template or a steer. Structure and Sharpen can be undone with "Revert prompt".
- Limit cards fold to one line once the agent runs again or hands off; "Continue on…" opens the new agent.
- Option buttons answer with A–H (Shift for a note), show a pencil for a note, and can't send twice. The context meter offers "Restart fresh" past 75 %.
- Home says why Start is off, keeps recent projects first with a search for the rest, and Enter sends only where it should.
- Searches in the pickers have a clear button, Enter picks the first match and Escape clears.
- The quota dock ticks while open, explains the pace mark and has a refresh button. Opened in a short window, it scrolls instead of covering the footer rows.
- Shadows have native equivalents on iOS and Android. A glass capsule keeps the Home title readable over paintings.
- Fallback profiles come from the models the host runs instead of fixed IDs. Theme detection tolerates rgb() and rounded colours.

## 1.3.1 — 2026-11-28

- Fix: a chat on a model alias such as "haiku" shows its model checked, with its effort.
- Fix: a chat on an older, long-context or out-of-scope model keeps that model at the top of the sheet. Until Faro can show the chat's model, Paseo's own picker stays.
- Fix: a new model gets the effort you picked even when Paseo resets it, and two quick taps no longer mix two picks.
- Fix: with chats from two hosts open, closing one no longer brings Paseo's picker back in the other.
- Tools says "Already structured" or "Already sharpened" instead of closing, and a failed focus no longer throws.
- Colours in rgb() or short hex work in tints, tiles and chips, for themes that aren't Faro's.
- OVERVIEW, README and the reference describe the model pill and Tools. The settings hint no longer mentions Geist.

## 1.3.0 — 2026-11-28

- In a chat, Faro's model pill takes the place of Paseo's on web and desktop. It shows the model and effort; its sheet lists the provider's models and their effort, Low to Max. A running chat keeps its provider. When the composer is narrow, Paseo folds plugin controls into its overflow menu and keeps its own picker.
- Tools: one wand for Structure, Sharpen, the steers and the templates, in a sheet with search. It replaces four composer controls.
- New type: SF Pro on Apple devices, Inter elsewhere, in place of Geist. Theme headings use the same face, set tighter. If you never changed Faro's font, it switches on the next load.
- Calmer chat. Your messages sit in a bubble tinted with the theme accent. Answers get more line height, semibold instead of bold, and inline code in the text colour. Copy, fork and timing show on hover, and the "Ctrl+L to focus" hint is gone.

## 1.2.0 — 2026-11-28

- A new model picker in the Home composer. The pill shows what will run, such as "Auto · Sonnet 5.5". Open it for Auto with its current pick and why, your Paseo profiles, and every current model on the host with the quota it has left. Pick a model, then its effort from Low to Max, in two taps. Workhorses and models that bill extra credits are marked.
- Arena uses the same picker: Auto, or any 2–4 models or profiles. It's no longer limited to profiles.
- A cleaner look. Section labels in sentence case, chips without borders that tint with the accent when on, an accent send button, segmented controls for effort and council size, inset separators in Recent, glass Needs you cards and plain empty states. The keyboard hints and the route line under the composer are gone; the picker says the same.
- Home fits narrow panes, not only phones: the title and mode tabs shrink, and the send button stays bottom-right when the controls wrap.
- Fix: Auto arenas stored their size as 0, so the judge could start once two of three models had finished.

## 1.1.1 — 2026-11-28

- A workhorse can keep a fixed effort: `deepseek-*-flash@max` runs DeepSeek Flash at max for every job it takes. Settings has an effort picker under each workhorse; Auto still follows the task kind.
- Default workhorses are the latest Sonnet, and DeepSeek Flash on OpenCode Go at max. Codex is no longer a default workhorse: 1.1.0 added it, but it should carry little of the bulk work.
- The main agent's note names each workhorse's fixed effort.

## 1.1.0 — 2026-11-28

### Signals
- An agent that ends its turn on a question waits on you: lettered options, or a plain question such as "Shall I push?" (with or without a `Next:` label). It shows in Needs you on the sidebar, Mission Control, Home, `/next` and the digest, and its push says "asks". Threads, council seats and arena candidates still answer to their parent or card.
- The question and its option buttons clear when the next turn starts, so a turn you stop after answering doesn't reopen it.
- Open questions show after a reload too: Faro re-sends them when the app opens, as it does for plan and permission waits.
- Needs you cards on the board take the full width when two don't fit, instead of cutting the title.
- A top-level turn that fails pushes "X failed" with the error's first line. Quota limits keep their own card.
- A second permission request within a minute is no longer dropped: each request has its own push.
- Quiet at night (the old "No digest at night", still on by default) now also holds finishes, thread groups, arenas and council decisions from 22:00 to 08:00. They show in the morning digest. Questions, permissions and failures still push.

### Costs
- Models that bill extra credits (Fable, Astra) are never picked on their own: not by the quality strategy, not after failed tries, not when an agent asks for them. Pin the exact lane in settings to use one.
- Plans, council seats, the chair and the Captain run at `high` instead of `xhigh`.
- New defaults: the decision model is off (rules only, nothing leaves the machine), and Codex joins the workhorses. Saved settings keep their values.

## 1.0.3 — 2026-11-28

- The theme and painted background stay when you're connected to more than one host. The app loads one copy of Faro per host, and when one copy stopped (a plugin reload, a host going offline) it wiped the look the others had drawn. Each copy now hands the look back to the one still running, and the page is only cleaned when the last copy stops.
- The window title shows one waiting count, not one per host, and Ctrl+Shift+. opens Next once.

## 1.0.2 — 2026-11-28

- Mission Control, Home and `/next` now count agents waiting on a plan approval or a question mid-turn as Needs you. Paseo shows plugin clients no pending permissions, so Faro mirrors them into the agent's metadata (`faro.waiting`) from the permission hooks, clears it when the request is answered or the turn ends, and checks it against the daemon every 10 minutes.
- Needs you cards say what the agent waits on (Plan approval, Question, Permission) with the request's title, and how long it has waited.
- The sidebar row says "Wants plan approval" or "Has a question" instead of a generic "Waiting for you".
- Waits show after a reload too. Paseo's app caches agents without plugin metadata, so Faro re-sends wait marks each time the app opens.
- On a narrow screen, Needs you cards use the full width instead of shrinking to their content.

## 1.0.1 — 2026-11-28

- Installs from Git. The server took a type from `@getpaseo/client`, which Paseo doesn't provide at install, so `paseo plugin install git:…` failed to build. It now comes from `@getpaseo/plugin/server`.

## 1.0.0 — 2026-11-28

First public release.

### Hear back without watching

- Push when an agent finishes: summary and `Next:` line, or its question with the options, and "Not verified." when it claimed success without a check.
- Push when an agent needs a permission, a plan approval or an answer.
- One push when a group of threads or an arena ends; threads, council seats and restarts stay quiet on their own.
- Digest every few hours with what waits on you, what failed and what finished, only when that changed and never at night. `/digest` sends one now.
- Window title counts what waits on you.

### Find what needs you

- Faro sidebar view: Needs you on top, then pinned, then projects with five recent workspaces each. Unread finishes are bold with a dot; branch-named checkouts show the agent's title.
- Mission Control: Needs you, Working and Done, threads nested, inline replies, and the Captain.
- One-tap answers for lettered options.
- Next agent waiting: `Ctrl+Shift+.` or `/next`.

### Work across models

- Router: provider, model and effort per task from task kind, vendor strengths, load, quota left, pace and reset, with reasons.
- Agent tools: `faro_route`, `faro_delegate`, `faro_result`, `faro_council`. Build, explore and quick work goes to two workhorses.
- Council: positions, unsigned rebuttals, a fresh chair, dissent kept.
- Arena: 2–4 models in worktrees, judged by another vendor.
- Quota limits: switch subscription, resume now, or resume at reset.

### Keep agents honest

- Faro discipline appended to every agent.
- Project check found per project and given to every agent.
- Overview panel: git state, check, Critic, Cross-examine, Verify, Commit, Open PR.
- Restart fresh through `.faro/progress.md`.
- Composer: Templates, Steer, Structure, Sharpen.

### Look

- Seven themes, six with an original painting behind frosted glass, adjustable glass, grain and backdrop, custom wallpaper, reduced motion.

### Fixed before release

- Providers still loading their models no longer produce a lane Paseo can't launch ("provider/model" format), and routing waits once for the catalogue right after a daemon start.
- Tool reports now reach the model on clients that only read `structuredContent`, so `faro_delegate` with `wait` and `faro_result` return the subagent's answer.
- Bold option text (`A) **Name**`) no longer leaves stray `**` on the buttons.
- The finish push keeps the whole `Next:` line and shortens the summary instead.

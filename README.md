# Faro

A [Paseo](https://paseo.sh) plugin for people who run many coding agents and don't want to watch them.

Agents tell you when they finish, what they found and what they need, only as loudly as it deserves. You answer from one inbox, a notification or Mission Control. Faro also picks the model for each task, lets the main agent hand work to cheaper models, runs councils and arenas, and paints the app.

![Home](docs/screenshots/home.jpg)

**v1.11.0** · Paseo 0.18 or later · Claude Code, Codex and OpenCode · MIT

*Screenshots come from a demo host with three made-up projects and real agents.*

---

## Contents

- [The idea](#the-idea)
- [What's in v1](#whats-in-v1)
- [How it works](#how-it-works)
- [Install](#install)
- [Settings](#settings)
- [Commands](#commands)
- [Architecture](#architecture)
- [Development](#development)
- [Privacy](#privacy)
- [Known limits](#known-limits)
- [Credits](#credits)

Full tables of settings, RPCs, hooks, agent tools and contributions: [docs/REFERENCE.md](docs/REFERENCE.md).

---

## The idea

Most agent apps assume you sit in front of them and review every chat. In practice you start five agents, walk away, and come back to a wall of "Done". Faro is built for the other way of working:

1. **Agents report to you.** When one finishes, you get a push with its summary and its next step, or its question with the options. If it claimed success without running a check, the push says so.
2. **Only what needs you rises, at its own volume.** Every notice has a level. A command that deletes data always breaks through; a finished thread waits for your next pause; you can turn any kind down for a project. Finished work is a dot, not a task.
3. **Nothing reads your agents with a model to do this.** Summaries, questions and options come from parsing the agent's last answer. No extra tokens, nothing leaves the machine.

---

## What's in v1

### Inbox

![Inbox](docs/screenshots/inbox.jpg)

Everything that waits on you, on one screen: **Approvals**, **Questions** and **Failures**, most urgent first, then **To review** (finished work) and **Coming up** (what you snoozed). It sits first in the sidebar with a count, and in the Command Center; `/inbox` opens it.

Each card answers in place, and it's the same card in Mission Control. The verbs that fit the request sit on top: Allow once, Always… and Deny on a permission; the options of a question the agent ended on; Retry on a failure. A plan, or a question asked mid-turn, has **Open to approve** or **Open to answer**. Below the verbs, one line says how loud the notice is and why, with Reply, Snooze and Open at its end. An answer waits five seconds before it goes out, and the toast names what it undoes (Undo allow, Undo deny, Undo snooze). ⌘Z / Ctrl+Z takes it back.

<img src="docs/screenshots/inbox-more.jpg" width="600" alt="A question with its options, To review and Coming up">

- **Permissions that know the risk.** **What it runs** shows the real command, judged by its worst part (`cd x && rm -rf y`), in plain words: only reads, deletes files, can't be undone, takes the whole folder, reaches outside the project, downloads a script and runs it, installs packages, carries a secret.
- **Hold to run.** A command that can't be undone needs a press and hold, with **Archive** and **Deny** as the easy ways out. The daemon refuses a destructive allow that wasn't held.
- **Always…** shows the rule before it saves it: exactly this command, or anything that starts the same (`npm install *`), with how many requests from the last week it would have covered. Secrets never go into a rule, a destructive command never gets one, and a chain of commands never matches a broad rule.
- **Files the thread made.** When a thread edits or deletes files it created itself, inside its project, Faro allows it for you and says so on the card. A recursive delete still asks.
- **Snooze** for 30 minutes, 1 or 3 hours, until tomorrow at 9:00, until its next turn ends or until you're back; on a thread with a PR, until its checks pass or it merges. **When…** takes plain words ("in 45 min", "after CI", "when #212 merges"), in English or Spanish. A snoozed card comes back early if it asks again, fails or someone replies.

| Always… | Snooze |
|---|---|
| ![The Always sheet](docs/screenshots/inbox-always.png) | ![The Snooze sheet](docs/screenshots/inbox-snooze.png) |

**Process mode** shows one card at a time, with "1 of 3" and a progress bar. Back and Skip, J and K, or a swipe on a phone; Esc leaves. `/inbox process` starts it. When nothing is left, the inbox says **All caught up** and how many threads are still working.

![Process mode](docs/screenshots/inbox-process.png)

On a phone the sheets rise from the bottom, Reply, Snooze and Open become icons, and Hold to run takes the full width.

![The inbox on a phone](docs/screenshots/inbox-phone.jpg)

### Levels

Every notice has one of four levels.

| Level | What it does | Starts here |
|---|---|---|
| **Passive** | Shows in the inbox, never pings. | Nothing, until you move it there. |
| **Active** | A notice at your next pause. | Plans, questions, usage limits, finished threads. |
| **Urgent** | Breaks through Quiet. | Permissions (the agent is blocked mid-turn) and failures. |
| **Critical** | Always breaks through. | A command that deletes data. Always, and nothing else. |

Change the starting levels in **Settings → Faro → Levels**, or correct a card: tap its level line to move that kind of notice in that project up or down. The card then says why it sits there ("Your rule for design-notes"), and Settings lists every rule with Remove.

- **Quiet**, the moon in the inbox and on its sidebar row: only urgent and critical break through, the rest wait in the inbox.
- **Hold while I type or review.** While you type or work through the inbox, notices wait for your next pause and arrive together ("While you were busy: 2 need you"). Critical ones don't wait.
- **Send to phone** when you're away (no Faro window has you), always, or never. Passive notices never go to your phone.

### Notifications

![Notifications](docs/screenshots/notifications.jpg)

*Rendered from real payloads captured on a demo host.*

- **Finished.** Title is the agent and its project. Body is the first real paragraph of the answer, then its `Next:` line. The Next line always fits, the summary is cut to make room.
- **Asks.** When the answer ends on a question, lettered options or a plain "Shall I push?", the push carries the question and any options. The title ends in "asks", and the agent stays in Needs you until you answer.
- **Not verified.** When an answer says "done" or "works" without a command output, a test count or a `(measured)` tag, the push ends with "Not verified."
- **Needs you.** Permission requests, plan approvals and questions notify as they open, one notice per request, at their level.
- **Failed.** A turn that ends in an error pushes with the error's first line. Quota limits get their own card instead.
- **Digest.** Every few hours (default 3) a single push lists what waits on you, what failed and what finished. It's sent only when that list changed, and `/digest` sends one now. Tapping it opens Mission Control.
- **Quiet at night.** From 22:00 to 08:00 in your time zone, finishes, thread groups, arenas, council decisions and the digest wait for the morning digest. Questions, permissions and failures still push.
- **Calm.** Finishes wait about 12 seconds and a burst arrives as one push. While a Faro window has you (focused and touched in the last 2 minutes), nothing is pushed: notices show inside the app. Turn **Calm pushes** off to push even while you look.
- **Quiet by design.** Subagents, council seats, arena candidates and restarted agents don't push on their own. Their group sends one push when it ends. Paseo itself never pings you about the agent you're looking at.

While you're in the app, a notice is a small card at the top that opens the inbox. When you're away, Faro pushes through Paseo's own notification system, which shows it on the desktop if you were there in the last 3 minutes and on your phone if not.

### Sidebar

<img src="docs/screenshots/sidebar.png" width="320" align="right" alt="Faro sidebar">

Select it in **Settings → Sidebar → View → Faro**.

- **Inbox** first, with what needs you counted (red when something is urgent) and a moon while Quiet is on. Mission Control below it shows how many agents are working.
- **Needs you** on top of the list: every agent waiting on a permission, a plan approval, a question or a failure, with its project and what it waits on.
- **Pinned**, then **projects**, five recent workspaces each with "N older" behind a tap. The active one always shows.
- Checkouts named after a branch (`main`, `master`, `dev`…) show the lead agent's title instead.
- Each project is a line with its initial; its threads sit under its name as plain text. Unread finishes are bold with a dot. Working rows have a spinner.
- The window title counts what's in the inbox: `(2) Paseo`.
- **+** on a project (on hover) starts a thread there. Nested worktrees sit indented under their workspace. While you filter, folded groups open and empty ones hide.
- The quota dock is one line, closed: it shows the lowest window once one drops under 35 %, and turns amber when a window will run out before it resets.

<br clear="right">

### Mission Control

![Mission Control](docs/screenshots/mission-control.jpg)

Every agent on the host: **Needs you** across the top, then **Working** and **Done** side by side, or all as a list. Needs you cards say what the agent waits on (Plan approval, Question, Permission or Failed) and take a reply inline. Threads sit under the agent that started them. Cards show the model, the next step, thread count and context use; chats past 60% context get a "restart fresh" hint. Search filters by title, project or provider.

The third layout, **Tree**, draws who started whom, live: Captain → workers → critics, council chair → seats, judge → arena candidates. Each node shows its state, time, model, context and diff. A node with children can **archive its finished part** or **stop the whole subtree** (Paseo has no cancel, so stopping archives; it takes a second tap).

Needs you comes first, above the Captain whenever something waits, and its cards are the inbox's answer card: allow, deny or pick an option right there. A plan opens in its chat to approve (typing a reply doesn't approve). Card actions show on touch screens, and **Archive** can be undone for 5 seconds. Done filters by project, unread or changes, lists unread first, and **Archive old done** clears what you've read. **Mark all read** clears Faro's unread marks; `Ctrl+Shift+,` opens the next unread agent.

On top sits the **Captain**: a long-lived orchestrator agent; idle, it folds to one line. It writes `.faro/plan.md`, keeps a ledger, delegates one task per agent, reviews each result and checks the whole branch at the end. Shortcuts: Status, Review done, Unblock, Plan today.

### Home

One composer, five modes.

| Mode | What it does |
|---|---|
| **Chat** | A quick agent in `~/Paseo/Chats`, no project needed. |
| **Project** | An agent in one of your projects. |
| **New** | Creates a folder with `git init` under `~/Work` and starts an agent in it. |
| **Arena** | Same task to 2–4 models in separate worktrees, then a judge. |
| **Council** | 2–4 models from different vendors debate a decision. |

With **Auto** on, Faro picks provider, model and effort for the task. The model control shows its pick (the effort on hover); open it for a menu: a search, Auto, your profiles, then each provider's models under its name and what's left of its quota. A model with a choice of efforts shows them under the list (Alt+←/→ from the search), so choosing one never moves the list. Arena takes Auto or 2–4 models of your choice.

- **How it's paid for.** **Plan**: included in a subscription you sign in with (Claude, Codex). **Go**: included in OpenCode Go. **Per use**: billed per token (OpenCode Zen). **Extra**: bills extra credits (Fable). **Free**: a free preview, whose terms may let the provider keep prompts. Per use and Extra are amber, in the menu and on the model control; Free is green. Paseo sends no prices, so Faro shows none: a table of rates would go stale. Only Extra, Per use and Free show a badge in the list; hover says how the rest are paid for. **Plan first** (the checklist icon) starts the agent in plan mode. Below, the recent agents.

- **Issue intake.** Paste a GitHub issue URL and press **Import issue**: Faro reads it with the GitHub CLI on the host (title, body without template comments, the latest comments, labels) and writes a clean brief. The labels suggest the mode (a bug routes as debug work) while the brief is unchanged.
- **Dictate** (the microphone, web and desktop): speech becomes text, sorted into Goal, Limits ("don't…") and Done when ("make sure…"). A short dictation stays as you said it.
- **Drafts survive a reload**: Home, the Captain and inbox replies, on this device only.
- Pasting a DOM bridge line (see Composer) turns it into a brief about that element.
- The **wand** next to Send has Structure, Sharpen and the starters (Fix a bug, Feature, Review repo, Write tests, Polish UI), so a prompt can be shaped before the workspace exists. Each mode has its own headline.
- Council: tap a seat to pick its model from a list with quotas; lens packs, Quick and Always rebut sit behind one pill.
- Presets can be renamed and deleted (×, second tap). Under Home, a dot per theme (named on hover) and a light/dark switch.

| Arena | Council |
|---|---|
| ![Arena mode](docs/screenshots/home-arena.jpg) | ![Council mode](docs/screenshots/home-council.jpg) |

### One-tap answers

![Choices card](docs/screenshots/choices-card.png)

When an answer ends on lettered options, they become buttons under it. The recommended one is marked. "Other answer…" focuses the composer. The parser reads `A) …`, `**B.** …`, `- C: …` and `Opción D — …`, in English or Spanish.

### Needs you, in the chat

![Plan approval](docs/screenshots/needs-you-plan.jpg)

A plan waiting for approval sits at the top of the sidebar until you answer it.

### Routing and delegation

![Delegation card](docs/screenshots/delegation-card.png)

The main agent gets four tools:

| Tool | What it does |
|---|---|
| `faro_route` | Advice only: which provider, model and effort fit a task, and why. |
| `faro_delegate` | Starts a subagent in the same workspace on the model Faro picks. Returns at once, or waits and returns the answer. |
| `faro_result` | Waits for a subagent or council and returns its state and last answer. |
| `faro_council` | Convenes a council from inside a chat. |
| `faro_claim` / `faro_board` | Claim the files you'll edit before editing; see who holds what. Subagents get these too. |

**Typed, checked results.** Subagents end with a small `faro-result` JSON block (status, files, check, whether it passed, blockers). Before the main agent reads the answer, the daemon checks it against git and, for writing work that says DONE, runs the project check itself. "DONE" with no file changed becomes **UNVERIFIED**; a failing check turns it into **DONE_WITH_CONCERNS**; files it lists that git doesn't show, or changes it didn't list, are noted. The verdict is the first line `faro_result` returns.

**File claims.** Parallel agents in one folder claim files or folders (`src/api/`) before editing. A claim another agent holds comes back as a conflict with who holds it. Claims are advisory, in memory, released when a subagent's turn ends, when an agent is archived, or after two hours. The Overview panel lists them while agents work.

Build, explore and quick jobs go to two **workhorses** (by default the latest Sonnet, and DeepSeek Flash on OpenCode Go at `max` effort). A workhorse can keep a fixed effort; otherwise the effort follows the task kind. Planning, UI, hard bugs and reviews stay on strong models. A review never goes to the vendor that wrote the code. Each delegated thread shows as a card in the parent's chat, with model, time and state.

The router ranks every provider/model/effort lane from:

- the task kind: plan, build, debug, review, ui, explore, quick;
- which vendor leads for that kind;
- how many agents already run on that subscription;
- quota left in each window, the pace you're burning it at, and when it resets;
- a reserve (default 10%) below which a subscription is left alone;
- your strategy: balanced, quality (one tier up) or saver (one tier down), never past Opus-class models;
- model age, free or preview tiers, pay-per-use lanes;
- pins per task kind in settings.

Models that bill extra credits (Fable, Astra) are never picked on their own: not by the quality strategy, not after failed tries, not when an agent asks for them by name. Pin the exact lane for a task kind in settings to use one. Plans, council seats and the Captain run at `high` effort.

Every pick carries its reasons, so the picker can say "Claude leads for plan · 1 agent already on this plan".

### Council

![Council card](docs/screenshots/council-card.png)

For decisions, not code. 2–4 models from different vendors each get a lens from a pack (General, Security, Architecture or Product), rotated across seats. The chair comes from a vendor no member uses when one is free. Members answer in your language:

1. **Positions.** Each answers alone, with a confidence.
2. **Rebuttals.** Each reads the others' positions, unsigned and shuffled, and may change its mind. Skipped when everyone already agrees at 80% or more.
3. **Synthesis.** A fresh chair reads the final positions and decides: decision, confidence, why, the strongest dissent, what would change the decision, next step.

**Quick (1 round)** skips the rebuttals. Positions reach each reader inside `<position>` tags with a per-council nonce, so one member's text can't pose as Faro's instructions. A council stuck on a member whose provider died moves on after 15 quiet minutes.

The card in the chair's chat tracks the stages live. The decision lands below it.

![Council decision](docs/screenshots/council-decision.jpg)

### Arena

The same task goes to 2–4 models, each in its own worktree. When the last one finishes, a judge from another vendor compares the diffs and scores them, read-only. You keep the winner.

### Overview panel

<img src="docs/screenshots/overview-card.png" width="320" align="right" alt="Overview panel">

A tab in the Explorer of every workspace:

- branch, divergence, changed files with line counts, latest commits; tap a file for its diff, read with git (no model, no tokens), or use its **Ask** button to have the agent explain it;
- the agents in the workspace and their state;
- **Branch | Last turn**: everything on the branch, or only what the main agent's last turn changed (what Rewind would undo), each with its diff;
- the project check (see below), with **Copy output**; tap a commit to copy its hash;
- actions in two blocks: **Review** (Critic, Cross-examine) and **Ship** (Verify, Commit, Open PR), with **Rewind · 4m** apart;
- **Critic**: one or two reviewers from other vendors read the diff;
- **Cross-examine**: two critics from different vendors review the same changes on their own, so their blind spots differ;
- **Verify**: Faro runs the check itself; a pass costs no tokens and only a failure goes to the agent, trimmed to the lines that matter. **Check only** runs it without verifying the agent's claim;
- **Commit**: a fast model gets only the diff and recent commit subjects (or the main agent, if you prefer);
- **Open PR**, which asks for the repo's full check first when `.faro/config.json` sets one;
- **Rewind turn**: tracked files go back to how they were before the main agent's last turn, from a silent `git stash create` checkpoint; what was there is kept as a stash first;
- a **Trust** card when the repo has a `.faro/check` or `.faro/config.json` you haven't trusted yet: Faro ignores them until you do, and asks again after any edit. **Inspect files** shows what you'd trust first;
- **Configure repo** when there's no `.faro/config.json`: a starting one with the check Faro found, trusted in the same tap, never over an existing file;
- a **Scope drift** card when the changes touch secrets, a lone lockfile, files the plan doesn't name, or too many files for a quick task, with an "Only what I asked" steer;
- **Review in place**: tap any line of a file's diff to leave a note. Notes collect in a bar above the files and go to the agent as **one** message, each with `file:line`, the hunk around it and your note. Unsent notes are kept on this device;
- **Open in editor** (VS Code, Cursor, Windsurf or Zed; the open file when there is one) and **Hand back to agent**: when a turn ends Faro notes where the tree stood, so after you edit by hand the agent gets only your changes since then, told to build on them, not revert them;
- **Pull request** (GitHub CLI on the host, no OAuth of Faro's own): checks passing, failing and running, unresolved review comments, and:
  - **Fix CI** sends the failed job's log, trimmed to the lines that matter, to the agent;
  - **Address review** sends the unresolved threads;
  - **Watch until green** checks every two minutes and sends each new failure, up to 3 fixes (Settings), then pushes when it's green or stuck;
  - **Merge** squash-merges, with a second tap, only when nothing fails;
- **Plan** and **Auto-Run** for `.faro/plan.md` (see below);
- **Worktree**: the ports, copied files and setup run Faro gave a new worktree, with the setup output and Run again.

<br clear="right">

### Composer

![Chat](docs/screenshots/chat.jpg)

| Model | Tools |
|---|---|
| ![Model sheet](docs/screenshots/chat-model.png) | ![Tools sheet](docs/screenshots/chat-tools.png) |

In a chat on web and desktop, Faro's model control replaces Paseo's. It shows the model (the effort on hover); open it for the provider's models, with the efforts under the list. A running chat keeps its provider. In a narrow composer Paseo folds plugin controls into its overflow menu and keeps its own picker.

**Tools**, the wand, holds everything Faro adds to a prompt, with search:

- **Structure** wraps your prompt in a short spec: Goal, Context, Done when, Check.
- **Sharpen** (after poteto's `/sharpen`) asks the agent for a deeper version of the task, not a bigger one.
- **Steer**, in a chat, puts a common course correction before your message: Prove it works, Attack the premise, Reproduce don't fix, Only what I asked, Smaller, Stop and rethink, Tell me if I'm wrong. With an empty box they come first; with a draft, Structure and Sharpen do.
- **Yours**: save the composer text as your own template or steer; load it without removing it, edit it, or remove it with the × (second tap). Structure and Sharpen can be undone with **Revert prompt**.
- **This repo**: Attach git diff, Attach last check failure, and the snippets in the repo's `.faro/config.json`.
- **Paste element** reads a DOM bridge line from the clipboard (Settings → DOM bridge has the bookmarklet: click it on your running app, click an element, write a note) and adds the element's selector, React component, text and your note as a brief.
- **Templates** add a work pattern: Brainstorm, Prototypes, Written plan, Run the plan, Strict TDD, Debug, Competing hypotheses, Verify first, Cold review, Progress file, Lock in the lesson, Verify script, Wrap up.

Arrow keys move through the model, arena and Tools lists; Enter picks.

**Queue**, next to Tools in a chat, parks up to three follow-ups while the agent works. When a turn ends without a question or a failure, the first one goes; queued while the agent sits idle, it goes at once. Rows move up and down and load back into the composer. A question, a failure or a stopped turn pauses the queue until you resume it or move the next message into the composer.

### Smaller things

- **Project check.** Faro finds the command that says "done" in each project: `.faro/check` (once trusted), `package.json` scripts, Makefile, justfile, pytest, cargo, go, Flutter, Gradle, Maven, .NET, Composer. Watch modes are avoided. Every agent in the workspace gets it in its instructions. No model call.
- **Turn guard.** Quiet cards when an agent edits the same files three turns running with the same red check (Attack the premise, Stop and rethink, Rewind), when a delegated thread comes back BLOCKED or fails twice (Escalate opens a new thread on a stronger model from another vendor, with the task, the last answer and the current diff), and when two agents in one folder edit the same files (Coordinate).
- **Recent logs.** Settings → Insights shows Faro's last log lines on the daemon, tagged by area, without SSH.
- **Faro discipline.** Short working rules appended to every agent: smallest change, pick the check first, prototype when an experiment can decide, fix root causes, verify before claiming, tag claims (measured) / (inferred) / (guess), end with `Next:`. On by default.
- **Restart fresh.** A long chat writes its own progress file (`.faro/progress-<id>.md`), then a new agent with an empty context continues from it, on the same model, mode and effort, told which commit and files it started from. `/restart`, or the button on the context meter past 75 %.
- **Check only.** The Overview panel runs the project check on the host and shows the output; a failure goes to the agent in one tap.
- **Chime.** Off by default: a soft tone when something that isn't passive arrives while Paseo isn't focused, following each project's levels. With Quiet on, only urgent and critical. Quiet at night, at most one per 12 s with Calm pushes.
- **Español.** Settings → Appearance → Language switches Faro's own screens, cards and pushes to Spanish. What agents write is never translated.
- **Faro layout.** Off until you tap it: Settings → Appearance → **Faro layout** changes Paseo's own settings (theme and fonts, a 680 px reading column, collapsed tool turns, Home and Mission Control first in the sidebar). Your layout is saved first; **Restore** puts it back.
- **Profile tags.** Words in a Paseo profile's notes that Faro reads: `[faro:default]` is the profile new chats start with, `[faro:captain]` the Captain's, `[faro:hidden]` (or `[subagent]`) keeps a profile out of the pickers. Untagged, the first profile is the default and the Captain is routed.
- **Copy summary.** Council and Arena cards copy their result as Markdown, and show how heavy the run was.
- **Council actions.** Decide without a stuck member, then Implement, Send to captain or Save as ADR (`docs/adr/`).
- **Presets.** Save a Home setup (mode, models, council size, lens pack, quick round, toggles) and restore it in one tap.
- **Pace alerts and routing log.** A push when a quota will run dry before it resets; settings list the last routing picks and why.
- **Quota limits.** When a turn hits a usage limit, a card offers another subscription, resume now, or resume when the window resets. With auto-resume on, Faro sends "continue" after the reset.
- **Unverified badge.** A quiet mark on answers that claim done without a check.
- **Claude Code context.** Claude sessions compact at 400K tokens and cap single reads at 10K, so long sessions stay useful.
- **Full access by default.** Off unless you turn it on. Then new agents skip permission prompts unless you picked a mode (Claude's Always Ask counts as none, since Paseo sends it by default). Judges, council seats and critics always start in a mode that asks before edits and commands (Claude's Always Ask, OpenCode's Plan; Codex has no read-only mode in Paseo, so they get Auto, which keeps writes inside the folder).
- **Auto-archive.** Off unless you turn it on: plain-folder workspaces idle for 3 days are archived. Delegated threads quiet for 12 hours are archived either way. Never worktrees, never pinned, never deleted.
- **Next agent.** `Ctrl+Shift+.` or `/next` opens the next agent waiting on you; `Ctrl+Shift+,` the next unread one.
- **Auto-Run.** In the Overview panel, **Auto-Run plan** works through `.faro/plan.md` with no model in the control loop: a fresh agent for each open `- [ ]` task, the project check as the gate, a commit and a ticked `[x]` for each pass. A failing task gets a new agent with the failure (2 retries by default), then the run pauses and pushes. A `[HUMAN]` line pauses it for you. It refuses to start on uncommitted changes, since it commits.
- **Worktrees ready to run.** With `worktree` in the repo's trusted `.faro/config.json`, a new worktree gets the ignored files it lists (`.env.local`…), its own block of ten ports as `FARO_PORT` / `PORT` for every agent and terminal in it, a setup command in the background, and a teardown when it's archived.
- **Scheduled agents.** Settings → Schedules: days, time in your zone, folder, prompt, kind. Each run gets its own worktree and a workhorse. No change: archived quietly. Changes: checked, committed on its branch, listed in the digest. Never pushed.
- **Event hooks.** `.faro/config.json` can run a command on `onTurnAfter`, `onVerifyFail`, `onCouncilDone`, `onArenaDone` and `onLimit` (with `FARO_EVENT` and friends in the environment), and post a JSON note to a webhook; Discord webhooks work as they are. Settings has a webhook for every repo.
- **Before / after.** With `preview` in `.faro/config.json`, UI turns get a screenshot when they start and when they end, shown in the chat as one card with Approve and Reject (which sends your note back).
- **Where the turns go.** Settings → Insights splits agent turns and minutes by project and flow (chat, captain, delegated, critic, council, arena, Auto-Run, schedule). A soft **turn budget** pushes once when an agent passes it.

### Themes

![Themes](docs/screenshots/themes.jpg)

Seven themes. Six carry an original oil or pixel painting behind frosted glass: **Sunset** (Mediterranean bay), **Lavender** (lavender fields), **Matcha** (alpine valley in mist), **Aurora** (fjord under the northern lights), **Ember** (dunes at dusk, lo-fi), **Pixel** (pixel-art lighthouse, green phosphor). **Graphite** is plain. Backdrop (painting, colour fields, plain), glass level and film grain are adjustable, and you can use your own image. Reduced motion stops all animation.

### Settings

![Settings](docs/screenshots/settings.jpg)

Under **Settings → Plugins → Faro**, in four tabs: Appearance, Agents & Alerts, Routing, Insights & Cleanup. **Export / Import** copies every setting as JSON to set up another host. Every option is listed in [docs/REFERENCE.md](docs/REFERENCE.md#settings).

**Agents & Alerts** opens with **Interruptions**: Quiet, Hold while I type or review, Send to phone, and Don't ask about files a thread created. Under it, **Levels** sets where each kind of notice starts, and **Rules from your corrections** lists the levels and Always rules you made on cards, each with Remove.

![Interruptions, Levels and your rules](docs/screenshots/settings-interrupt.jpg)

---

## How it works

### After every turn

Nothing here calls a model.

```mermaid
flowchart TD
    A["Agent finishes a turn"] --> B["agent.turn.after"]
    B --> C["Read the last answer from the timeline"]
    C --> D["Recap: gist, Next line, question and options, unverified claim, context use"]
    D --> E["Store the recap on the agent's metadata"]
    D --> F{"Ends on lettered options?"}
    F -- yes --> G["Append the choices card to the chat"]
    D --> H{"Quiet finish? (thread, council seat, arena run, restart, background)"}
    H -- no --> I{"Notify when an agent finishes?"}
    I -- yes --> Q{"Asks you, or daytime?"}
    Q -- yes --> J["Notice at its level: summary + Next, or question + options, or 'Not verified.'"]
    Q -- no --> R["Waits for the morning digest"]
    H -- yes --> K["Group push when the last one ends"]
    B --> L{"Outcome is a quota limit?"}
    L -- yes --> M["Limit card: switch, resume now, resume at reset"]
    L -- no, other failure --> N["Push: agent failed + first error line"]
```

### How loud a notice is

The same rule runs in the app (the notice at the top) and on the daemon (the push to your phone).

```mermaid
flowchart TD
    A["New item: permission, plan, question, failure, limit, finished"] --> L["Level: your rule for this project, else Settings → Levels, else the default.<br/>A command that deletes data is always critical."]
    L --> P{"Passive?"}
    P -- yes --> I["Inbox only"]
    P -- no --> Q{"Quiet on, and active?"}
    Q -- yes --> I
    Q -- no --> C{"Critical?"}
    C -- yes --> N["Notice now"]
    C -- no --> B{"Typing or reviewing, with Hold on?"}
    B -- yes --> H["Held: 'While you were busy: 2 need you' at your next pause"]
    B -- no --> N
    N --> W{"Send to phone: always, or away and no Faro window has you?"}
    W -- yes --> F["Push through Paseo"]
    W -- no --> K["In the app only"]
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

Limits Paseo enforces: one push per key per minute, bursts of 10 then one every 6 seconds, title 160 characters, body 500. Faro keeps bodies near 220.

### The digest

```mermaid
flowchart LR
    T["Every 10 minutes"] --> A{"Digest on, and N hours since the last one?"}
    A -- no --> X["Skip"]
    A -- yes --> N{"Night (22:00–08:00, your time zone)?"}
    N -- yes --> X
    N -- no --> L["List agents: needs you, failed, finished in the last 24 h"]
    L --> E{"Anything? Different from the last digest?"}
    E -- no --> X
    E -- yes --> P["Push: '1 need you · 1 finished · 2 working', up to 6 lines, opens Mission Control"]
```

### Delegation

```mermaid
sequenceDiagram
    participant U as You
    participant A as Main agent
    participant F as Faro
    participant R as Router
    participant W as Workhorse
    U->>A: task
    A->>F: faro_delegate(task, kind?, wait?)
    F->>F: kind from keywords, or the decision model when unsure
    F->>R: rank lanes (kind, quotas, load, reserve, strategy)
    R-->>F: pick + reasons
    F->>W: new agent in the same workspace, parent = A
    F-->>A: thread card in A's chat
    W-->>F: answers
    A->>F: faro_result(agent)
    F-->>A: state + last answer
    A-->>U: checked summary
```

### Council

```mermaid
stateDiagram-v2
    [*] --> Positions: chair + 2-4 members from different vendors
    Positions --> Rebuttals: positions differ
    Positions --> Synthesis: everyone agrees at 80% or more
    Rebuttals --> Synthesis: final positions, unsigned and shuffled
    Synthesis --> Decided: chair writes decision, dissent, what would change it
    Decided --> [*]
```

### Arena

```mermaid
flowchart LR
    T["Task"] --> W1["Model A in worktree 1"]
    T --> W2["Model B in worktree 2"]
    T --> W3["Model C in worktree 3"]
    W1 --> J{"All finished?"}
    W2 --> J
    W3 --> J
    J -- yes --> K["Judge from another vendor compares diffs, read-only"]
    K --> V["Scores and a pick"]
```

### Picking a model

```mermaid
flowchart TD
    A["Task text"] --> B{"Keyword rules sure?"}
    B -- yes --> K["Kind"]
    B -- no --> D["Rules only (default), or a decision model: Gemini Decision 1 via OpenCode Go or Google"]
    D --> K
    K --> L["Every enabled provider/model/effort lane"]
    L --> S["Score: vendor lead, tier, load, quota and pace, reserve, age, pins, strategy"]
    S --> P["Top pick + reasons"]
```

---

## Install

From GitHub, on the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.11.0
```

Or from a checkout:

```bash
git clone https://github.com/ba-hc/paseo-faro.git
paseo plugin install ./paseo-faro
```

Then, in the app:

1. **Settings → Sidebar → View → Faro** for the sidebar.
2. **Settings → Appearance** to pick a Faro theme, or choose one in Faro's settings.
3. **Settings → Notifications**: keep plugin notifications on. You can leave Paseo's own "Agent finished" off; Faro's is more useful.

Faro works with whatever providers your daemon has. Routing and councils get better with more than one vendor.

---

## Settings

The ones you'll touch first. All of them: [docs/REFERENCE.md](docs/REFERENCE.md#settings).

| Setting | Default | |
|---|---|---|
| Notify when needed | on | Permissions, questions and failures push. |
| Notify when an agent finishes | on | Summary, question or next step. |
| Digest | every 3 hours | Off, 1, 3, 6 or 12 hours. |
| Quiet at night | on | 22:00 to 08:00 in your time zone: no digest, no finish pushes. |
| Notify when threads finish | on | One push per group. |
| Calm pushes | on | Finishes grouped over ~12 s; nothing goes to your phone while a Faro window has you. |
| Quiet | off | Only urgent and critical break through; the rest wait in the inbox. |
| Hold while I type or review | on | Notices wait for your next pause. Critical ones don't. |
| Send to phone | when I'm away | Or always, or never. Passive notices never push. |
| Don't ask about files a thread created | on | Edits and deletes of the thread's own files in its project are allowed for you. A recursive delete still asks. |
| Levels | see [Levels](#levels) | Where each kind of notice starts. Destructive commands stay critical. |
| Turn guard | on | Checkpoints for Rewind; cards for loops, stuck threads and overlapping edits. |
| Auto by default | on | Faro picks the model on Home. |
| Strategy | balanced | Or quality, or saver. |
| Minimum reserve | 10% | Below it a subscription is skipped. |
| Delegation tools | on | `faro_delegate` and friends for the main agent. |
| Faro discipline | on | Working rules for every agent. |
| Full access by default | off | New agents skip permission prompts. Judges, councils and critics always ask. |
| Archive idle workspaces | off | Plain folders idle for 3 days. |
| Resume after quota reset | off | Sends "continue" when the window resets. |
| Theme | Sunset | Seven themes. |
| Hand off on quota | ask me | Or subagents only, or every agent: continue on another vendor at once. |
| Commit with | fast model | Or the main agent. |
| Restart fresh writes | the agent | Or a fast model, from the last messages and the diff. |

Per repo, once you trust it in the Overview panel, `.faro/config.json` can set `check`, `fullCheck`, `rules` (added to every agent's instructions), `route` (`overrides`, `workhorses`), `snippets` for Tools, and since 1.7 `worktree`, `hooks` and `preview`. Every field is optional; a malformed file is ignored.

```json
{
  "check": "pnpm test",
  "worktree": { "copyFiles": [".env.local"], "setup": "pnpm install", "teardown": "docker compose down", "ports": true },
  "hooks": { "onVerifyFail": "notify-send \"Faro\" \"$FARO_TITLE\"", "webhook": "https://discord.com/api/webhooks/…" },
  "preview": { "url": "http://localhost:{port}/", "capture": "npx playwright screenshot {url} {out}" }
}
```

A worktree shares its repo's trust while its `.faro` files are the same as the main checkout's (or it has none and reads the main checkout's), so a fresh worktree doesn't need trusting again; an edit in the worktree asks again. A check Faro detected itself (`package.json`, Makefile…) runs on its own (subagent results, Auto-Run, Arena, Schedules) only after you allow that command once for the repo. Copied paths must stay inside the repo; commands follow the same one-line rule as the check.

---

## Commands

| Slash command | Does |
|---|---|
| `/captain <task>` | Send a task to the Captain. |
| `/arena <task>` | Same task, several models. |
| `/project <name>: <what to build>` | New folder with git and an agent. |
| `/council <decision>` | Models from several vendors debate a decision. |
| `/restart` | Save progress, continue in a fresh agent. |
| `/next` | Open the next agent waiting (`Ctrl+Shift+.`; next unread: `Ctrl+Shift+,`). |
| `/digest` | Push what waits on you now. |
| `/inbox` | Open the inbox. `/inbox process` starts Process mode. |
| `/mission` | Open Mission Control. |
| `/doctor` | Check the setup: CLIs, quotas, decider key, paintings, project check. |

Command Center: Home, Arena, Council, New project, Inbox, Process inbox, Mission Control, Next agent waiting, Next unread agent, Overview, Restart fresh, Toggle light / dark, Faro settings.

In the inbox and Process mode, the first card takes keys: ⏎ answers, D denies, S snoozes, R replies, O opens, J and K move, Esc leaves. ⌘Z / Ctrl+Z undoes the last answer.

---

## Architecture

Paseo runs plugin code in two places: the **client** bundle inside every app (desktop, web, iOS, Android) and the **server** bundle in a daemon subprocess. `shared/` holds contracts and pure functions both use.

```mermaid
flowchart LR
    subgraph App["Paseo app (each device)"]
        C["index.client.tsx<br/>screens, sidebar view, panels,<br/>composer items, timeline cards, themes"]
    end
    subgraph Daemon["Paseo daemon"]
        S["index.server.ts<br/>hooks, RPCs, agent tools,<br/>notifications, digest timer"]
        AG["Agents: Claude Code, Codex, OpenCode"]
    end
    SH["shared/<br/>contracts, router, recap, council"]
    C -- "RPC (faro.*)" --> S
    S -- "hooks" --- AG
    AG -- "faro_* tools over MCP" --> S
    C -.-> SH
    S -.-> SH
```

```
paseo-faro/
├─ paseo-plugin.json      manifest: id, name, Paseo >= 0.18
├─ OVERVIEW.md            the listing text shown in Paseo
├─ index.client.tsx       registers every client contribution
├─ index.server.ts        hooks, RPC handlers, agent tools, timers
├─ client/
│  ├─ home.tsx            Home: five modes, Auto routing, recent agents
│  ├─ home/               Home's parts: council setup, project selector, presets, theme gallery, wand
│  ├─ mission.tsx         Mission Control and the Captain
│  ├─ inbox.tsx           the inbox, Process mode and its sidebar row
│  ├─ attention.ts        what needs you, grouped and ordered by level
│  ├─ answer.tsx          the answer card: verbs, What it runs, level line
│  ├─ sheets.tsx          Snooze, level and Always sheets (bottom sheets on phones)
│  ├─ hold.tsx            press and hold to confirm
│  ├─ undo.tsx            the undo toast and its five-second clock
│  ├─ notice.tsx          in-app notices, held while you're busy
│  ├─ rules.ts            level and Always rules, saved without dropping one another
│  ├─ settings-interrupt.tsx  Interruptions, Levels and your rules
│  ├─ sidebar.tsx         the Faro sidebar view and header items
│  ├─ panel.tsx           the Overview panel: git, check, critic, commit, PR
│  ├─ workbench.tsx       panel sections: worktree, pull request, Auto-Run, claims, review diff, handover
│  ├─ graph.tsx           Mission Control's agent tree
│  ├─ queue.tsx           the composer's follow-up queue
│  ├─ visual.tsx          the before/after card
│  ├─ bridge.ts           DOM bridge bookmarklet, element briefs, dictation
│  ├─ draft.ts            drafts kept on this device
│  ├─ chime.ts            the optional chime
│  ├─ i18n.ts, i18n/      interface language: English, Spanish per surface
│  ├─ settings-extra.tsx  workbench settings, schedules, DOM bridge, spend
│  ├─ timeline.tsx        chat cards: threads, plans, compaction, limits, choices, council
│  ├─ council.tsx         the live council card
│  ├─ choices.tsx         one-tap answer buttons
│  ├─ composer.tsx        Tools: Structure, Sharpen, steers and templates
│  ├─ fleet.tsx           quota dock and vendor colours
│  ├─ picker.tsx          model pickers for Home and chats: Auto, profiles, models, effort
│  ├─ popover.tsx         the glass menu that floats from its control (a sheet on phones)
│  ├─ settings.tsx        the settings screen
│  ├─ next.tsx            "next agent waiting"
│  ├─ themes.ts           seven themes and their palettes
│  ├─ tokens.ts           type scale, buckets, helpers
│  ├─ ui.tsx              shared components and motion
│  ├─ guard.tsx           the turn-guard card: loops, escalation, overlaps
│  ├─ boundary.tsx        per-surface error boundaries
│  ├─ nav.ts              client state shared across surfaces
│  └─ web.ts              the only file that touches the DOM (desktop and web polish)
├─ server/
│  ├─ fleet.ts            provider catalogue, usage, agent tools
│  ├─ turns.ts            recap and choices after each turn, sweeps
│  ├─ done.ts             the "finished" push and who stays quiet
│  ├─ digest.ts           the digest
│  ├─ council.ts          council rounds
│  ├─ arena.ts            arena tracking and the judge
│  ├─ decider.ts          the decision model for unclear tasks
│  ├─ limits.ts           quota-limit detection and auto-resume
│  ├─ restart.ts          restart fresh
│  ├─ check.ts            find the project's check command
│  ├─ trust.ts            repo trust for .faro files, by content hash
│  ├─ guard.ts            checkpoints, rewind, loop and overlap detection, calm pushes
│  ├─ guards.ts           wires the guard into turns and cards
│  ├─ log.ts              the in-memory log ring for Recent logs
│  ├─ state.ts            small daemon state that survives restarts
│  ├─ git.ts              git summary for the panel
│  ├─ roles.ts            discipline and role prompts
│  ├─ faro.ts             profiles, folders, auto-archive
│  ├─ waiting.ts          mirrors pending permissions, plans and questions
│  ├─ interrupt.ts        answers from cards, Always and own-file allows, snoozes, phone pushes
│  ├─ paseo.ts            the Paseo API type
│  ├─ scenery.ts          serves the theme paintings
│  ├─ bootstrap.ts        worktree copy files, ports, setup and teardown
│  ├─ pr.ts               pull request, checks, review threads, Fix CI, watch, merge (gh)
│  ├─ autorun.ts          Auto-Run of .faro/plan.md
│  ├─ claims.ts           file claims and their agent tools
│  ├─ handback.ts         turn-end snapshots and Hand back to agent
│  ├─ intake.ts           GitHub issue intake
│  ├─ queue.ts            the follow-up queue
│  ├─ tree.ts             archive a subtree of agents
│  ├─ schedules.ts        scheduled agents
│  ├─ events.ts           event hooks and the webhook
│  ├─ visual.ts           before/after screenshots
│  ├─ lastturn.ts         "Last turn": changes since the pre-turn checkpoint
│  ├─ repofiles.ts        Inspect files and Configure repo
│  ├─ spend.ts            turns by project and flow, turn budget
│  └─ shell.ts            one-line commands and the GitHub CLI
├─ shared/
│  ├─ contracts.ts        settings schema, RPC contracts, card schemas
│  ├─ router.ts           the model router (pure)
│  ├─ recap.ts            reads an answer: gist, Next, choices, unverified
│  ├─ redact.ts           masks secrets before text leaves the machine
│  ├─ council.ts          council state shape
│  ├─ plan.ts             .faro/plan.md as a checklist
│  ├─ worker.ts           subagent result blocks and their verification
│  ├─ queue.ts            the follow-up queue's shape
│  ├─ interrupt.ts        levels, delivery, what a command really runs, rules, snooze times
│  └─ waiting.ts          what an agent waits on, failures, snoozes
├─ assets/wallpapers/     the six paintings and their small thumbnails
├─ tests/                 node --test suites, no framework
└─ docs/                  reference and screenshots
```

About 35,600 lines of TypeScript, plus 5,000 lines of tests. No runtime dependencies beyond what Paseo provides (React, React Native, zod).

---

## Development

```bash
npm install          # types only: Paseo bundles the plugin itself
npm run typecheck
npm test             # 37 suites with node --test, against the TypeScript sources
```

Point a daemon at your checkout and reload after edits:

```bash
paseo plugin install /absolute/path/to/paseo-faro
paseo plugin reload faro
```

Client rules that keep it working on phones: React Native primitives only, every colour from the theme, DOM code only in `client/web.ts` behind `Platform.OS === "web"`.

---

## Privacy

- Recaps, choices, the unverified check, the project check and the digest run locally with no model call. So do levels, What it runs and the plain-words snooze times.
- Your level and Always rules live in Faro's host settings. A rule never holds a secret: tokens and passwords are masked before the rule is shown or saved.
- By default nothing leaves your machine because of Faro. If you set **Decision model** to Gemini Decision 1 (through OpenCode Go or Google), the start of an **unclear** task goes to it so it can name the task kind: at most ~800 characters of prose, with code blocks dropped and keys, tokens and credentials masked first.
- Repo trust (`~/.paseo/faro-trust.json`), the digest's last send (`~/.paseo/faro-state.json`) and checkpoints (dangling git objects in your repo) stay local.
- Notifications travel through Paseo's own relay and push service, like Paseo's built-in ones.
- The decision model's key comes from `GEMINI_API_KEY` / `GOOGLE_API_KEY` or `OPENCODE_API_KEY`, or else from OpenCode's own login file (`opencode/auth.json` under your data folder). Faro only reads it, only when that model is picked, and sends it only to that provider.
- The pull request, CI and issue features call the GitHub CLI (`gh`) on the host, with its own login. The webhook, when you set one, gets a short JSON note (event, title, a line of detail, folder) and nothing else, with keys and tokens masked.
- Drafts and unsent review notes live in this device's local storage; screenshots go to the repo's `.faro/shots/`. Faro adds its scratch files (`.faro/progress-*`, `.faro/shots/`, the ledger) to the repo's `.git/info/exclude`, which is never committed, so they stay out of `git status` and commits.
- **Dictation** on Home uses your browser's speech recognizer. In Chrome and Edge that sends the audio to the browser maker's speech service; Faro never sees the audio, only the text. The native app and Firefox have no dictation button.
- On desktop and web, Faro's fonts load from Google Fonts (`fonts.googleapis.com`), which sees your IP address and browser like any web font request.
- No telemetry and no accounts. **Insights** are counters kept on your machine (`~/.paseo/faro-insights.json`) and never sent. Apart from the fonts and the optional decision model, Faro makes no network call of its own.

---

## Known limits

- **Agent metadata after a reload.** Paseo 0.18's app caches agents without the metadata plugins store on them, so after a reload older agents can lose their recap line and choice buttons until they change again. Faro re-sends waits (permissions, plans, questions) each time the app opens, so Needs you stays right. Reported as [getpaseo/paseo#11250](https://github.com/getpaseo/paseo/issues/11250).
- **Unread and unarchive.** Paseo 0.18's plugin API can't clear an agent's unread state or unarchive it. **Mark all read** keeps Faro's own marks on this device (Paseo's dot clears when you open the agent), and **Undo** works by waiting 5 s before archiving.
- **Desktop toasts** need the app to have been active in the last 3 minutes; otherwise Paseo sends the push to your phone instead.
- **Files a thread made** are remembered while the daemon runs. After a daemon restart Faro asks again about files a thread created before it.
- **Full access by default** is convenient and risky, so it's off until you turn it on. Leave it off if your agents touch anything you can't undo.
- Tested on Paseo 0.18.1 with Claude Code, Codex and OpenCode on Linux and Windows.

---

## Credits

- [Paseo](https://paseo.sh) for the app and the plugin API.
- Working patterns from [Superpowers](https://github.com/obra/superpowers), poteto's pstack and `/sharpen`, Karpathy's notes on working with LLMs, and Anthropic's writing on long-running agent harnesses.
- Ideas borrowed from other agent workspaces: Capy, Orca, T3 Code, Factory Droid, Conductor, Emdash, Nimbalyst, Warp and Cursor's agents.
- The paintings were generated for Faro.

## License

[MIT](LICENSE)

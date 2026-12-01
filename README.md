# Faro

A [Paseo](https://paseo.sh) plugin for people who run many coding agents and don't want to watch them.

Agents tell you when they finish, what they found and what they need, only as loudly as it deserves. You answer from one inbox, a notification or Mission Control. Faro also picks the model for each task, lets the main agent hand work to cheaper models, runs councils and arenas, and paints the app.

![Home](docs/screenshots/home.jpg)

**v1.11.3** · Paseo 0.18 or later · Claude Code, Codex and OpenCode · MIT

*Screenshots come from a demo host with three made-up projects and real agents.*

---

## Contents

- [The idea](#the-idea)
- [The big picture](#the-big-picture)
- [What's in v1](#whats-in-v1)
- [Flows](#flows): every path, step by step, with diagrams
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

## The big picture

One task, from the moment you type it to the merged pull request. Every stage has its own flows under [Flows](#flows).

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    subgraph S1["1 · Start"]
        H["Home: Chat, Project, New"]:::you
        AC["Arena · Council"]:::you
        CP["Captain"]:::you
        SC["Schedules · Auto-Run"]:::faro
    end
    subgraph S2["2 · Work"]
        RT["Router: provider, model, effort"]:::faro
        AG["Agent"]:::agent
        SUB["Subagents on workhorses<br/>file claims · checked results"]:::agent
    end
    subgraph S3["3 · Turn ends"]
        RC["Recap: gist, Next, question,<br/>options, unverified"]:::faro
        GD["Turn guard · queue · quota limits"]:::faro
    end
    subgraph S4["4 · Your attention"]
        LV["Level: passive to critical"]:::faro
        IN["Inbox · Mission Control · sidebar"]:::quiet
        PU["Notice · push · digest"]:::push
    end
    subgraph S5["5 · Ship"]
        OV["Overview: verify, critic, commit"]:::faro
        PR["PR: Fix CI, watch until green, merge"]:::faro
    end
    H & AC & CP & SC --> RT --> AG
    AG <--> SUB
    AG --> RC --> GD --> LV
    LV --> IN
    LV --> PU
    IN --> YOU["You: allow, pick an option,<br/>reply, snooze"]:::you
    PU --> YOU
    YOU --> AG
    AG --> OV --> PR
```

Colours, here and in every flow: **amber** is you, **green** an agent, **blue** Faro, **red** a ping or a push, **grey** something that stays quiet.

---

## What's in v1

### Inbox

![Inbox](docs/screenshots/inbox.jpg)

Everything that waits on you, on one screen: **Approvals**, **Questions** and **Failures**, in that order and the loudest, then the oldest, first within each; then **To review** (finished work) and **Coming up** (what you snoozed). It sits first in the sidebar with a count, and in the Command Center; `/inbox` opens it.

Each card answers in place, and it's the same card in Mission Control. The verbs that fit the request sit on top: Allow once, Always… and Deny on a permission; the options of a question the agent ended on; Retry on a failure. A plan, or a question asked mid-turn, has **Open to approve** or **Open to answer**. Below the verbs, one line says how loud the notice is and why, with Reply, Snooze and Open at its end. An allow or a deny waits five seconds before it goes out, and the toast names what it undoes (Undo allow, Undo deny). Snoozes and level changes apply at once, and the same toast undoes them. ⌘Z / Ctrl+Z takes the last one back.

<img src="docs/screenshots/inbox-more.jpg" width="600" alt="A question with its options, To review and Coming up">

- **Permissions that know the risk.** **What it runs** shows the real command, judged by its worst part (`cd x && rm -rf y`), in plain words: only reads, deletes files, can't be undone, takes the whole folder, reaches outside the project, downloads a script and runs it, installs packages, carries a secret.
- **Hold to run.** A command that can't be undone needs a press and hold, with **Archive** and **Deny** as the easy ways out. The daemon refuses a destructive allow that wasn't held.
- **Always…** (for shell commands) shows the rule before it saves it: exactly this command, or anything that starts the same (`npm install *`), with how many requests from the last week it would have covered. Secrets never go into a rule and a destructive command never gets one. A broad rule never matches a chain (`&&`, `||`, `;`, `|`, `&` or a new line), a redirect or a `$(…)`, and no rule matches a command on several lines.
- **Files the thread made.** When a thread edits or deletes files it created itself, through a request that was allowed, Faro allows it for you and says so on the card. A recursive delete still asks. Faro remembers these files while the daemon runs.
- **Snooze** for 30 minutes, 1 or 3 hours, until tomorrow at 9:00, until its next turn ends or until you're back; on a thread with a PR, until its checks finish or the PR closes. **When…** takes plain words ("in 45 min", "after CI", "when #212 merges"), in English or Spanish. A snoozed card comes back early, quietly, if it asks again, fails or starts a new turn.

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

Change the starting levels in Faro's settings under **Agents & Alerts → Levels**, or correct a card: tap its level line to move that kind of notice in that project up or down. The card then says why it sits there ("Your rule for design-notes"), and Settings lists every rule with Remove. Picking the starting level again removes the rule.

- **Quiet**, the moon in the inbox and on its sidebar row: only urgent and critical break through, the rest wait in the inbox.
- **Hold while I type or review.** While you type or work through the inbox, notices wait for your next pause and arrive together ("While you were busy: 2 need you"). Critical ones don't wait.
- **Send to phone** when you're away (no Faro window has you), always, or never. Passive notices never go to your phone.

### Notifications

![Notifications](docs/screenshots/notifications.jpg)

*Rendered from real payloads captured on a demo host.*

- **Finished.** Title is the agent and its folder. Body is the first real paragraph of the answer, then its `Next:` line. The Next line is kept (up to 100 characters) and the summary is cut to make room.
- **Asks.** When the answer ends on a question, with or without lettered options, the push carries the question and any options. The title ends in "asks", it never waits for Calm or the night, and the agent stays in Needs you until you answer. Like a question asked mid-turn, it follows **Notify when needed**, so it still pushes with Notify when an agent finishes off.
- **Not verified.** When an answer says "done" or "works" without a command output, a test count or a `(measured)` tag, the push ends with "Not verified."
- **Needs you.** Permission requests, plan approvals and mid-turn questions notify as they open, one notice per request, at their level.
- **Failed.** A turn that ends in an error pushes with the error's first line. A quota limit gets its own card and push (see [Quota limits](#quota-limits)).
- **Digest.** Every few hours (default 3) a single push lists what waits on you, what failed and what finished. It's sent only when that list changed, and `/digest` sends one now. Tapping it opens Mission Control.
- **Quiet at night.** From 22:00 to 08:00 in your time zone, plain finishes aren't pushed (unread ones show in the morning digest), thread groups, arenas and council decisions aren't pushed, and the digest waits for the morning. Questions, permissions, failures and quota limits still push.
- **Calm.** Finishes wait about 12 seconds and a burst arrives as one push. While a Faro window has you (focused and touched in the last 2 minutes), notices that follow your levels show inside the app instead of on your phone. Turn **Calm pushes** off to push even while you look. The digest and reports on runs (arenas, councils, Auto-Run, Watch until green) push either way.
- **Quiet by design.** Subagents, threads, council seats, arena candidates, restarted agents, Auto-Run tasks and scheduled agents don't push when they finish. Threads send one push when the last one ends; councils and arenas push their result; a restart pushes when the new agent takes over. Paseo itself never pings you about the agent you're looking at.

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

The third layout, **Tree**, draws who started whom, live: Captain → workers → critics, council chair → seats, judge → arena candidates. Each node shows its state, time, model, context and diff. A node with children can **archive its finished part** (anything running, starting or waiting on a permission stays) or **stop the whole subtree** (Paseo has no cancel, so stopping archives; it takes a second tap).

Needs you comes first, above the Captain whenever something waits, and its cards are the inbox's answer card: allow, deny or pick an option right there. A plan opens in its chat to approve (typing a reply doesn't approve). Card actions show on touch screens, and **Archive** can be undone for 5 seconds. Done filters by project, unread or changes, lists unread first, and **Archive old done** clears what you've read. **Mark all read** clears Faro's unread marks; `Ctrl+Shift+,` opens the next unread agent.

On top sits the **Captain**: a long-lived orchestrator agent; idle, it folds to one line. Its instructions have it write `.faro/plan.md`, keep a ledger, delegate one task per agent, review each result and check the whole branch at the end. Shortcuts: Status, Review done, Unblock, Plan today. See [the Captain's flow](#the-captain).

### Home

One composer, five modes.

| Mode | What it does |
|---|---|
| **Chat** | A quick agent in `~/Paseo/Chats`, no project needed. |
| **Project** | An agent in one of your projects, in its folder or (Worktree) a new worktree. |
| **New** | Creates a folder with `git init` under `~/Work` and starts an agent in it. |
| **Arena** | Same task to 2–4 models in separate worktrees, then a judge. |
| **Council** | 2–4 models debate a decision, a chair decides. |

With **Auto** on, Faro picks provider, model and effort for the task, at the moment you press Start so the pick reflects quota right then. The model control shows its pick (the effort on hover); open it for a menu: a search, Auto, your profiles, then each provider's models under its name and what's left of its quota. A model with a choice of efforts shows them under the list (Alt+←/→ from the search), so choosing one never moves the list. Arena takes Auto (three picks, different vendors first) or 2–4 models of your choice.

- **How it's paid for.** **Plan**: included in a subscription you sign in with (Claude, Codex). **Go**: included in OpenCode Go. **Per use**: billed per token (OpenCode Zen). **Extra**: bills extra credits (Fable). **Free**: a free preview, whose terms may let the provider keep prompts. Per use and Extra are amber, in the menu and on the model control; Free is green. Paseo sends no prices, so Faro shows none: a table of rates would go stale. Only Extra, Per use and Free show a badge in the list; hover says how the rest are paid for.
- **Plan first** (the checklist icon) asks the agent to work in phases: plan briefly, build, then verify and summarize what changed. Below, the recent agents.
- **Issue intake.** Paste a GitHub issue URL and press **Import issue**: Faro reads it with the GitHub CLI on the host (title, body without template comments, the last six comments, labels) and writes a clean brief. The labels suggest the kind of task (a bug routes as debug work) while the brief is unchanged.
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

When an answer ends on lettered options, they become buttons under it. The recommended one is marked. "Other answer…" focuses the composer. The parser reads `A) …`, `**B.** …`, `- C: …` and `Opción D — …`, in English or Spanish. A tap sends the answer at once.

### Needs you, in the chat

![Plan approval](docs/screenshots/needs-you-plan.jpg)

A plan waiting for approval sits at the top of the sidebar until you answer it.

### Routing and delegation

![Delegation card](docs/screenshots/delegation-card.png)

The main agent gets these tools:

| Tool | What it does |
|---|---|
| `faro_route` | Advice only: which provider, model and effort fit a task, and why. |
| `faro_delegate` | Starts a subagent in the same workspace on the model Faro picks. Returns at once, or waits and returns the answer. |
| `faro_result` | Waits for a subagent or council and returns its state and last answer. |
| `faro_council` | Convenes a council from inside a chat. |
| `faro_claim` / `faro_board` | Claim the files you'll edit before editing; see who holds what. Subagents get these too. |

**Typed, checked results.** Subagents end with a small `faro-result` JSON block (status, files, check, whether it passed, blockers). Before the main agent reads the answer, the daemon checks it against git and, for writing work that says DONE and changed files, runs the project check itself (when the repo trusts it or you allowed it). "DONE" with no file changed becomes **UNVERIFIED**; a failing check turns it into **DONE_WITH_CONCERNS**; files it lists that git doesn't show, or changes it didn't list, are noted. The verdict comes right after the line with the subagent's state.

**File claims.** Parallel agents in one folder claim files or folders (`src/api/`) before editing. A claim another agent holds comes back as a conflict with who holds it. Claims are advisory, in memory, released when a subagent's turn ends, when an agent is archived, or two hours after the last refresh. The Overview panel lists them while agents work.

Build, explore and quick jobs go to two **workhorses** (by default the latest Sonnet, and DeepSeek Flash on OpenCode Go at `max` effort). A workhorse can keep a fixed effort; otherwise the effort follows the task kind. Planning, UI, hard bugs and reviews stay on strong models. A delegated review is steered away from the calling agent's vendor. Each delegated thread shows as a card in the parent's chat, with model, time and state.

The router scores every provider/model lane from:

- the task kind: plan, build, debug, review, ui, explore, quick;
- which vendor leads for that kind;
- how many agents already run on that subscription;
- quota left in each window, the pace you're burning it at, and when it resets;
- a reserve (default 10%): a subscription below it drops to the bottom of the list;
- your strategy: balanced, quality (one tier up) or saver (one tier down), never past Opus-class models;
- model age, free or preview tiers, pay-per-use lanes;
- pins per task kind in settings or in the repo.

Faro doesn't reach for models that bill extra credits (Fable, Astra) on its own: unpinned, they carry a heavy penalty, so one wins only when every other lane is out of quota or broken. Pin the exact lane for a task kind in settings to use one. Plans, council seats and the Captain prefer `high` effort, unless the saver strategy, a workhorse's fixed effort or a pinned profile says otherwise. The full scoring is in [Picking a model](#picking-a-model).

Every pick carries its reasons, so the picker can say "Claude leads for plan · 1 agent already on this plan".

### Council

![Council card](docs/screenshots/council-card.png)

For decisions, not code. 2–4 seats come from the strongest models you have, each with a lens from a pack (General, Security, Architecture or Product), rotated across seats. The chair comes from a vendor no seat uses when one is free. Members answer in your language:

1. **Positions.** Each answers alone, with a vote, a stance and a confidence.
2. **Rebuttals.** Each reads the others' positions, unsigned and shuffled, and may change its mind. Skipped when everyone votes the same at 80% or more each, or 85% on average; **Always rebut** keeps them.
3. **Synthesis.** A fresh chair reads the final positions and decides: decision, confidence, why, the strongest dissent, what would change the decision, next step.

**Quick (1 round)** skips the rebuttals. Positions reach each reader inside `<position>` tags with a per-council nonce, so one member's text can't pose as Faro's instructions. A seat that has stopped and stayed quiet for 15 minutes counts as silent, and **Decide now** moves on with the answers in.

The card in the chair's chat tracks the stages live. The decision lands below it, with **Implement**, **Send to captain** (whoever convened it) and **Save as ADR**.

![Council decision](docs/screenshots/council-decision.jpg)

### Arena

The same task goes to 2–4 models, each in its own worktree. When the last one finishes and at least two succeeded, Faro runs the project check in each worktree and a judge (**Auto-judge**, on by default), steered away from the candidates' vendors and started in a mode that asks before edits, compares the diffs and scores them. **Keep** archives the other candidates' agents; their worktrees and branches stay.

### Overview panel

<img src="docs/screenshots/overview-card.png" width="320" align="right" alt="Overview panel">

A tab in the Explorer of every workspace:

- branch, divergence, changed files with line counts, latest commits; tap a file for its diff, read with git (no model, no tokens), or use its **Ask** button to have the agent explain it;
- the agents in the workspace and their state;
- **Branch | Last turn**: everything on the branch, or only what the main agent's last turn changed (what Rewind would undo), each with its diff;
- the project check (see below), with **Copy output**; tap a commit to copy its hash;
- actions in two blocks: **Review** (Critic, Cross-examine) and **Ship** (Verify, Commit, Open PR), with **Rewind · 4m** apart;
- **Critic**: a reviewer from another vendor reads the diff;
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
  - **Merge** squash-merges, with a second tap, only when nothing fails or is still running;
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

- **Project check.** Faro finds the command that says "done" in each project: `check` in `.faro/config.json` or `.faro/check` (once trusted), then `package.json` scripts, Makefile, justfile, cargo, go, Flutter, Gradle, Maven, Composer, .NET, pytest. Watch modes are avoided. With Faro discipline on, every agent that works in the project gets it in its instructions (not council seats, plain chats or explore tasks). No model call.
- **Turn guard.** Quiet cards when an agent edits the same files three turns running with the same red check (Attack the premise, Stop and rethink, Rewind), when a delegated thread comes back BLOCKED or with concerns, or fails twice (Escalate opens a new thread on a stronger tier, steered away from that vendor, with the task, the last answer and the diff stat), and when two agents in one folder edit the same files within 30 minutes (Coordinate).
- **Recent logs.** Settings → Insights shows Faro's last log lines on the daemon, tagged by area, without SSH.
- **Faro discipline.** Short working rules appended to every agent: smallest change, pick the check first, prototype when an experiment can decide, fix root causes, verify before claiming, tag claims (measured) / (inferred) / (guess), end with `Next:`. Plain chats and quick or explore tasks get a two-line version. On by default.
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
- <a id="quota-limits"></a>**Quota limits.** When a turn hits a usage limit, a card offers **Continue on** another vendor's model, **Resume now** and, while a timer is armed, **Don't auto-resume**, and a push says so at its level, like a failure. With **Resume after quota reset** on and a known reset time, Faro sends "continue" a minute after the reset. **Hand off on quota** can move the work to another vendor at once.
- **Unverified badge.** A quiet mark on answers that claim done without a check.
- **Claude Code context.** Claude sessions compact at 400K tokens and cap single reads at 10K, so long sessions stay useful.
- **Full access by default.** Off unless you turn it on. Then new agents skip permission prompts unless you picked a mode (Claude's Always Ask counts as none, since Paseo sends it by default). Judges, council seats and critics always start in a mode that asks before edits and commands (Claude's Always Ask, OpenCode's Plan; Codex has no read-only mode in Paseo, so they get Auto, which keeps writes inside the folder).
- **Auto-archive.** Off unless you turn it on: plain-folder workspaces idle for 3 days are archived. Delegated threads and council members quiet for 12 hours are archived either way. Never worktrees, never pinned, never deleted.
- **Next agent.** `Ctrl+Shift+.` or `/next` opens the next agent waiting on you; `Ctrl+Shift+,` the next unread one.
- **Auto-Run.** In the Overview panel, **Auto-Run plan** works through `.faro/plan.md` with no model in the control loop: a fresh agent for each open `- [ ]` task, the project check as the gate, a commit and a ticked `[x]` for each pass. A failing task gets a new agent with the failure (2 retries by default), then the run pauses and pushes. A `[HUMAN]` line pauses it for you. It needs a check the repo trusts or you allowed, and refuses to start on uncommitted changes outside `.faro/`, since it commits.
- **Worktrees ready to run.** With `worktree` in the repo's trusted `.faro/config.json`, a new worktree gets the files it lists (`.env.local`…, up to 5 MB each, never over an existing file), with `"ports": true` its own block of ten ports as `FARO_PORT` / `PORT` for every agent and terminal in it, a setup command in the background, and a teardown when it's archived.
- **Scheduled agents.** Settings → Schedules: days, time in your zone, folder, prompt, kind. Each run gets its own worktree and a model routed for its kind, and is told to commit on its branch and never push. No change: archived quietly. Changes: checked and listed in the digest, with what's still uncommitted.
- **Event hooks.** `.faro/config.json` can run a command on `onTurnAfter`, `onVerifyFail` (from Verify), `onCouncilDone`, `onArenaDone` and `onLimit` (with `FARO_EVENT` and friends in the environment), and post a JSON note to a webhook; Discord webhooks work as they are. Settings has a webhook for every repo.
- **Before / after.** With `preview` in `.faro/config.json`, UI turns get a screenshot when they start and when they end, shown in the chat as one card with Approve and Reject (which sends your note back).
- **Where the turns go.** Settings → Insights splits agent turns and minutes by project and flow (chat, captain, delegated, critic, council, arena, Auto-Run, schedule). A soft **turn budget** pushes once when an agent passes it.

### Themes

![Themes](docs/screenshots/themes.jpg)

Seven themes. Six carry an original oil or pixel painting behind frosted glass: **Sunset** (Mediterranean bay), **Lavender** (lavender fields), **Matcha** (alpine valley in mist), **Aurora** (fjord under the northern lights), **Ember** (dunes at dusk, lo-fi), **Pixel** (pixel-art lighthouse, green phosphor). **Graphite** is plain. Backdrop (painting, colour fields, plain), glass level and film grain are adjustable, and you can use your own image. Reduced motion stops all animation.

### Settings screen

![Settings](docs/screenshots/settings.jpg)

Under **Settings → Plugins → Faro**, in four tabs: Appearance, Agents & Alerts, Routing, Insights & Cleanup. **Export / Import** copies every setting as JSON to set up another host. Every option is listed in [docs/REFERENCE.md](docs/REFERENCE.md#settings).

**Agents & Alerts** opens with **Interruptions**: Quiet, Hold while I type or review, Send to phone, Pretend I'm away, and Don't ask about files a thread created. Under it, **Levels** sets where each kind of notice starts, and **Rules from your corrections** lists the levels and Always rules you made on cards, each with Remove.

![Interruptions, Levels and your rules](docs/screenshots/settings-interrupt.jpg)

---

## Flows

Every path Faro takes, as the code runs it. Numbers are the defaults; the setting that changes one is named next to it. Nothing in these flows calls a model unless it says so.

| Group | Flows |
|---|---|
| **Starting work** | [From Home to a running agent](#from-home-to-a-running-agent) · [What every agent gets](#what-every-agent-gets) · [Picking a model](#picking-a-model) |
| **Many agents** | [Delegation](#delegation) · [Checked subagent results](#checked-subagent-results) · [File claims](#file-claims) · [Council rounds](#council-rounds) · [Arena, start to keep](#arena-start-to-keep) · [The Captain](#the-captain) · [Auto-Run](#auto-run) |
| **When a turn ends** | [Turn start](#turn-start) · [After every turn](#after-every-turn) · [The finish push](#the-finish-push) · [Calm pushes](#calm-pushes) · [Reading an answer](#reading-an-answer) · [Quota limit](#quota-limit) · [Follow-up queue](#follow-up-queue) |
| **Getting your attention** | [What needs you](#what-needs-you) · [How loud a notice is](#how-loud-a-notice-is) · [Who gets pinged](#who-gets-pinged) · [Hold while busy](#hold-while-busy) · [Where a push goes](#where-a-push-goes) · [The digest](#the-digest) |
| **Answering** | [Answering a permission](#answering-a-permission) · [What it runs](#what-it-runs) · [Always rules](#always-rules) · [Files a thread made](#files-a-thread-made) · [Snooze](#snooze-and-wake) |
| **Shipping** | [Repo trust](#repo-trust) · [The project check](#the-project-check) · [Verify and Commit](#verify-and-commit) · [Turn guard and Rewind](#turn-guard-and-rewind) · [Restart fresh](#restart-fresh) · [Pull request loop](#pull-request-loop) · [Worktree setup](#worktree-setup) · [Scheduled agents](#scheduled-agents) · [Hand back](#hand-back) |

### Starting work

#### From Home to a running agent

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

#### What every agent gets

As an agent opens, Faro appends to its system prompt, always in this order and with nothing time-dependent, so the providers' prompt cache stays warm.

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
    H --> I["8 · Environment: Claude's context budget,<br/>the worktree's ports"]:::faro
```

#### Picking a model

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
    L --> SC["Score each lane, table below"]:::faro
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
| Free, alpha, preview or beta, not pinned | −3 |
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

The strategy shifts the tier a kind wants: quality one up, saver one down, Escalate one up. Effort by kind: plan high, build medium, debug high, review high, ui high, explore low, quick low; saver puts low and medium first, quality high and xhigh.

### Many agents

#### Delegation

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
    Note over F: a review with no avoid list avoids the caller's vendor
    F->>R: rank lanes for this kind, from the caller's folder
    R-->>F: top pick and reasons
    F->>S: new agent in the same workspace, parent is the main agent
    F-->>A: thread card in the main chat
    alt wait
        F->>F: waits up to 600 s (max 1500)
    else no wait
        F-->>A: the thread's id, at once
        A->>F: faro_result(id), later, waits up to 300 s
    end
    S->>F: faro_claim(files), then works
    S-->>F: answer ending in a faro-result block
    F->>F: check the claim against git and the check
    F-->>A: state, "Faro verified: VERDICT", notes, last answer (8000 chars)
    A-->>U: a checked summary
```

#### Checked subagent results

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

#### File claims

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

#### Council rounds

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

#### Arena, start to keep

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
    CK --> J["Judge routed as review, away from the candidates' vendors,<br/>in a mode that asks before edits, in a new workspace"]:::agent
    J --> JR["Rubric of 4-6 criteria, Scores, Base, Grafts, Risks, Next<br/>a candidate whose check fails is out"]
    JR --> P2["Push: Arena finished"]:::push
    P2 --> K["Keep, two taps within 5 s"]:::you
    K --> KA["The other candidates' agents are archived;<br/>their worktrees and branches stay"]
```

Arena pushes are held at night. Arenas are rebuilt after a daemon restart, so a judge still starts.

#### The Captain

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111

    Y["Mission Control composer, a quick order,<br/>/captain task or Ctrl+J"]:::you --> E{"A Captain exists, and not Fresh?"}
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

`/captain <task>` fills the Captain's composer in Mission Control; you still press send. The steps inside the Captain are its instructions, not code: Faro gives it the tools and the role prompt.

#### Auto-Run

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
    P -->|yes| N["Next open - [ ] task in .faro/plan.md"]:::faro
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

### When a turn ends

#### Turn start

```mermaid
flowchart TD
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    A["agent.turn.before"] --> B["Cancel a pending auto-resume, settle an open limit card"]:::faro
    B --> C["End a snooze quietly, unless it waits for this turn's end"]:::faro
    C --> D["Clear the failure mark and the question it ended on:<br/>the agent leaves Needs you"]:::faro
    D --> E["Mark the thread running in its group, start the turn clock"]:::faro
    E --> F{"A UI task with preview in the trusted config?"}
    F -->|yes| G["Before screenshot, if the URL answers within 1.5 s"]:::faro
    F -->|no| H
    G --> H{"Top-level agent, Turn guard on?"}
    H -->|yes| I["Checkpoint: HEAD, branch, git stash create<br/>waits 3 s at most"]:::faro
    H -->|no| J["Turn runs"]:::quiet
    I --> J
```

#### After every turn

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
    RC --> TOP{"Not background?"}
    TOP -->|yes| HB["Hand-back snapshot, queue,<br/>after screenshot, onTurnAfter hook"]:::faro
    RC --> SCH{"A scheduled agent?"}
    SCH -->|yes| SS["Archive if nothing changed,<br/>else check and list in the digest"]:::faro
    RC --> FP["The finish push"]:::push
    O -->|"failed, quota"| LM["Quota limit"]:::push
    O -->|"failed, other"| FL{"Quiet finish?"}
    FL -->|no| FM["Failure mark, push: X failed,<br/>first error line, at its level"]:::push
    O -->|"failed or stopped"| QP["Queue pauses"]
    E --> ALL["Any outcome: release a subagent's claims, count turns and minutes,<br/>council round, restart successor, arena, thread group"]:::faro
    ALL --> GR{"Last thread of a group done?"}
    GR -->|yes| GP["Push: All 3 threads done, one line each"]:::push
```

The group push needs **Notify when threads finish**, and isn't sent at night or while a Faro window has you with Calm pushes on.

#### The finish push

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

#### Calm pushes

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

#### Reading an answer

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

#### Quota limit

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    F["A turn fails"] --> D{"A quota limit?<br/>usage limit, rate limit, too many requests,<br/>or two of: 429, quota, resets in"}
    D -->|no| FL["Failure"]
    D -->|yes| G["Look up the reset time, another vendor's lane,<br/>and a Usage Auto Resume plugin"]:::faro
    G --> CARD["Limit card in the chat:<br/>Continue on model · Resume now · Don't auto-resume"]:::you
    G --> H{"Hand off on quota"}
    H -->|"subagents only (for a subagent), or every agent"| HO["Continue on another vendor now: the goal,<br/>latest request, last answer, uncommitted files"]:::agent
    H -->|"ask me (default)"| AR{"Resume after quota reset on,<br/>a known reset, no other resumer?"}
    AR -->|yes| TM["Timer: reset + 60 s, survives a daemon restart"]:::faro
    TM --> CONT["Sends: continue exactly where you left off"]:::agent
    HO --> LV["Notify when needed on? Then the limit's level<br/>in this project: your rule, else Levels, else active"]:::faro
    AR --> LV
    LV --> WP{"Who gets pinged says push?<br/>Quiet, Send to phone, a window that has you"}
    WP -->|"yes, handed off"| P1["Push: continued on X on its own"]:::push
    WP -->|"yes, otherwise"| P2["Push: X ran out of quota"]:::push
    WP -->|no| Q["No push: the card and Failures show it"]:::quiet
```

Council seats, chairs, judges and arena candidates are never handed off on their own: they stay pinned to their model. The limit push follows **Notify when needed**, then its level and [who gets pinged](#who-gets-pinged), like a failure. Night hours don't hold it.

#### Follow-up queue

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

### Getting your attention

#### What needs you

```mermaid
sequenceDiagram
    participant Ag as Agent
    participant P as Paseo
    participant F as Faro (daemon)
    participant App as App
    Ag->>P: permission, plan or question request
    P->>F: agent.permission.before
    F->>F: note the files it would create, remember the command
    alt the thread's own files, or an Always rule covers it
        F->>P: allow once, and say why on the agent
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
        QU["Questions<br/>a question tool, or a turn that ended on one"]:::push
        FA["Failures<br/>a failed turn · a quota limit"]:::push
    end
    TR["To review<br/>unread finishes, newest first, 6 shown"]:::quiet
    CU["Coming up<br/>snoozed, by when they wake"]:::quiet
    AP --> QU --> FA --> TR --> CU
```

Inside a group, the loudest card comes first, then the one that has waited longest.

#### How loud a notice is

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

#### Who gets pinged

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

#### Hold while busy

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

#### Where a push goes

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

#### The digest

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

### Answering

#### Answering a permission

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

#### What it runs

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

#### Always rules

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

#### Files a thread made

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

#### Snooze and wake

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

### Shipping

#### Repo trust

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

#### The project check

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

#### Verify and Commit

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

#### Turn guard and Rewind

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

#### Restart fresh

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

#### Pull request loop

```mermaid
flowchart TD
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef push fill:#fecaca,stroke:#b91c1c,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111

    PR["Pull request card, through gh"] --> FX["Fix CI: failed runs on the head commit,<br/>2 logs trimmed to 6000 chars, to the agent"]:::agent
    PR --> AD["Address review: up to 20 unresolved threads"]:::agent
    PR --> WT["Watch until green"]:::you
    WT --> TK["Look now, then every 2 minutes"]
    TK --> ST{"Merged or closed, green, agent gone,<br/>3 fixes sent, or 3 sends failed?"}
    ST -->|yes| PS["Stop and push"]:::push
    ST -->|no| PE{"Checks running, agent working,<br/>or this commit already sent?"}
    PE -->|yes| TK
    PE -->|no| FX2["Send the new failure to the agent"]:::agent --> TK
    PR --> MG["Merge, two taps"]:::you
    MG --> MC{"Open, not a draft, no conflicts,<br/>no failing or running checks?"}
    MC -->|no| MR["Refused, says why"]:::quiet
    MC -->|yes| SQ["gh pr merge --squash<br/>--match-head-commit"]
```

#### Worktree setup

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

#### Scheduled agents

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

#### Hand back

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

## Install

From GitHub, on the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.11.3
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
| Levels | see [Levels](#levels) | Where each kind of notice starts. Destructive commands stay critical. |
| Turn guard | on | Checkpoints for Rewind; cards for loops, stuck threads and overlapping edits. |
| Auto by default | on | Faro picks the model on Home. |
| Strategy | balanced | Or quality, or saver. |
| Minimum reserve | 10% | Below it a subscription drops to the bottom. |
| Delegation tools | on | `faro_delegate` and friends for the main agent. |
| Faro discipline | on | Working rules for every agent. |
| Full access by default | off | New agents skip permission prompts. Judges, councils and critics always ask. |
| Archive idle workspaces | off | Plain folders idle for 3 days. |
| Resume after quota reset | off | Sends "continue" a minute after the window resets. |
| Theme | Sunset | Seven themes. |
| Hand off on quota | ask me | Or subagents only, or every agent: continue on another vendor at once. |
| Commit with | fast model | Or the main agent. |
| Restart fresh writes | the agent | Or a fast model, from the last messages and the diff. |

Per repo, once you trust it in the Overview panel, `.faro/config.json` can set `check`, `fullCheck`, `rules` (added to the instructions of agents working there, up to 20), `route` (`overrides`, `workhorses`), `snippets` for Tools, and since 1.7 `worktree`, `hooks` and `preview`. Every field is optional; a malformed file is ignored.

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

## Commands

| Slash command | Does |
|---|---|
| `/captain <task>` | Open Mission Control with the task drafted for the Captain. |
| `/arena <task>` | Same task, several models. |
| `/project <name>: <what to build>` | New folder with git and an agent. |
| `/council <decision>` | Several models debate a decision. |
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
        S["index.server.ts<br/>hooks, RPCs, agent tools,<br/>notifications, timers"]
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
| `agent.open.before` | [What every agent gets](#what-every-agent-gets) |
| `agent.create.after` | thread cards, the start snapshot for [checked results](#checked-subagent-results) |
| `agent.turn.before` | [Turn start](#turn-start) |
| `agent.turn.after` | [After every turn](#after-every-turn), [the finish push](#the-finish-push), [quota limit](#quota-limit), councils, arenas, restarts, schedules |
| `agent.permission.before` / `.after` | [What needs you](#what-needs-you), [Always rules](#always-rules), [files a thread made](#files-a-thread-made) |
| `agent.archive.after` | claims, snoozes and waits forgotten, arena candidates settled |
| `worktree.create.after` · `workspace.archive.after` | [Worktree setup](#worktree-setup) and teardown |
| `terminal.create.before` | the worktree's ports in every terminal |
| every 10 minutes | [the digest](#the-digest), wait reconciling, stuck council seats, pace alerts |
| every minute | [scheduled agents](#scheduled-agents), PR snoozes |
| every 2 minutes | [Watch until green](#pull-request-loop) |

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
npm test             # 38 suites with node --test, against the TypeScript sources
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
- Repo trust (`~/.paseo/faro-trust.json`), the digest's last send and recent commands for Always counts (`~/.paseo/faro-state.json`), and checkpoints (dangling git objects in your repo) stay local.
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
- **When I'm back** ends only on a desktop or web window; phones don't report presence.
- **Thread groups** live in the daemon's memory: a daemon restart mid-group loses its "all done" push.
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

# Faro

A [Paseo](https://paseo.sh) plugin for people who run many coding agents and don't want to watch them.

Agents tell you when they finish, what they found and what they need, only as loudly as it deserves. You answer from one inbox, a notification, the status button in the header or Mission Control. Faro also picks the model for each task and learns which ones work for you, lets the main agent hand work to cheaper models, runs councils and arenas, keeps long work to a contract, shows what an answer really proved, proves the tests it wrote, breaks the code to see whether they notice and finds the new lines no test runs, tells new type and lint errors from ones that were already there, starts the app from a copy to see whether it still comes up, weighs what a change adds to the download, times the benchmarks old against new and only calls a change when it beats the noise, sees two branches heading for a conflict (or a clean merge that fails) before anyone merges and shows you the clash, holds a merge on a leaked key, a package that doesn't exist or a migration that drops data, says which API changes break clients, checks the rules your team keeps and learns new ones from your review notes, finds new code that repeats code the repo already has, names the settings a change starts reading and where they're missing, splits a big branch into a stack of small ones, remembers what earlier threads found and which one wrote each line, says where a turn's time went, which tests reach a change, which callers it left behind and which files this repo's history says break often, puts what it checked into the pull request, spends quota that would expire on your Someday list, and paints the app.

![Home](docs/screenshots/home.jpg)

**v1.19.0** · Paseo 0.18 or later · Claude Code, Codex and OpenCode · MIT

*Screenshots come from a demo host with three made-up projects and real agents. They were taken on Faro 1.11, so Home, the sidebar and the panels look different now.*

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
4. **A claim is checked, not trusted.** Under an answer that changed files, a card lists what actually ran. It says Verified only for a check that passed after the last edit, and "No checks ran" when none did. Long work starts from a contract with limits, and a checker from another vendor reads each milestone.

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

Colours, here and in every flow: **amber** is you, **green** an agent, **blue** Faro, **red** a ping or a push, **grey** something that stays quiet.

---

## What's in v1

### Inbox

![Inbox](docs/screenshots/inbox.jpg)

Everything that waits on you, on one sheet in the middle of the page: **Approvals**, **Questions** and **Failures**, in that order and the loudest, then the oldest, first within each; then **To review** (finished work) and **Coming up** (what you snoozed). Its top says what waits and the lines you owe, with **Quiet** (the moon) and **Process**; its foot says when the rest arrives and opens the rules. On a phone the sheet fills the screen. It sits first in the sidebar with a count, and in the Command Center; `/inbox` opens it.

A mission that left its contract waits here as a question ("Off the plan"), and a thread whose vendor stopped answering as a failure. Each card answers in place, and it's the same card in Mission Control. The verbs that fit the request sit on top: Allow once, Always… and Deny on a permission; the options of a question the agent ended on; Retry on a failure. A plan, or a question asked mid-turn, has **Open to approve** or **Open to answer**. Below the verbs, one line says how loud the notice is and why, with Reply, Snooze and Open at its end. An allow or a deny waits five seconds before it goes out, and the toast names what it undoes (Undo allow, Undo deny). Snoozes and level changes apply at once, and the same toast undoes them. ⌘Z / Ctrl+Z takes the last one back. Up to three toasts stack, each with its own five seconds; point at the stack to fan it out, and a fourth answer sends the oldest at once.

<img src="docs/screenshots/inbox-more.jpg" width="600" alt="A question with its options, To review and Coming up">

- **Permissions that know the risk.** **What it runs** shows the real command, judged by its worst part (`cd x && rm -rf y`), in plain words: only reads, deletes files, can't be undone, takes the whole folder, reaches outside the project, downloads a script and runs it, installs packages, carries a secret.
- **Hold to run.** A command that can't be undone needs a press and hold, with **Archive** and **Deny** as the easy ways out. The daemon refuses a destructive allow that wasn't held.
- **Always…** (for shell commands) shows the rule before it saves it: exactly this command, or anything that starts the same (`npm install *`), with how many requests from the last week it would have covered. Secrets never go into a rule and a destructive command never gets one. A broad rule never matches a chain (`&&`, `||`, `;`, `|`, `&` or a new line), a redirect or a `$(…)`, and no rule matches a command on several lines.
- **Files the thread made.** When a thread edits or deletes files it created itself, through a request that was allowed, Faro allows it for you and says so on the card. A recursive delete still asks. Faro remembers these files while the daemon runs.
- **Snooze** for 30 minutes, 1 or 3 hours, until tomorrow at 9:00, until its next turn ends or until you're back; on a thread with a PR, until its checks finish or the PR closes. **When…** takes plain words ("in 45 min", "after CI", "when #212 merges"), in English or Spanish. A snoozed card comes back early, quietly, if it asks again, fails or starts a new turn.
- **Settle** and **Ignore until it changes**, under each card. Settle says you dealt with it elsewhere: it leaves the list and counts as read. Ignore stops telling you. Both wait out the same five seconds as an answer, with an Undo, and both lapse when the thread asks again, fails or starts something new.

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
- **Needs you.** Permission requests, plan approvals and mid-turn questions notify as they open, one notice per request, at their level. A mission that left its contract, or reached 80 % of its budget, notifies as a question.
- **Failed.** A turn that ends in an error pushes with the error's first line. A quota limit gets its own card and push (see [Quota limits](#quota-limits)). A vendor that is down or overloaded stays quiet while Faro retries it, if you chose that (see [Turns](#turns-cost-and-undo)).
- **Digest.** Every few hours (default 3) a single push lists what waits on you, what failed and what finished. It's sent only when that list changed, and `/digest` sends one now. Tapping it opens Mission Control.
- **Quiet at night.** From 22:00 to 08:00 in your time zone, plain finishes aren't pushed (unread ones show in the morning digest), thread groups, arenas and council decisions aren't pushed, and the digest waits for the morning. Questions, permissions, failures and quota limits still push.
- **Calm.** Finishes wait about 12 seconds and a burst arrives as one push. While a Faro window has you (focused and touched in the last 2 minutes), notices that follow your levels show inside the app instead of on your phone. Turn **Calm pushes** off to push even while you look. The digest and reports on runs (arenas, councils, Auto-Run, a PR Faro looks after) push either way.
- **Quiet by design.** Subagents, threads, council seats, arena candidates, restarted agents, Auto-Run tasks and scheduled agents don't push when they finish. Threads send one push when the last one ends; councils and arenas push their result; a restart pushes when the new agent takes over. Paseo itself never pings you about the agent you're looking at.

While you're in the app, a notice is a small card at the top that opens the inbox. With the status button on, finishes and questions arrive as a line in that button instead. When you're away, Faro pushes through Paseo's own notification system, which shows it on the desktop if you were there in the last 3 minutes and on your phone if not.

### Sidebar

<img src="docs/screenshots/sidebar.png" width="320" align="right" alt="Faro sidebar">

Select it in **Settings → Sidebar → View → Faro**.

- **Faro's row** on top: the logo (its beam breathes while agents work) opens a menu with your hosts, New workspace, History, Schedules, Add project, the rows other plugins add, What's new, Keyboard shortcuts, Language, Faro settings and Help. Beside it, Search (Ctrl K), Mission (Ctrl M, with a dot when a card waits) and Hide sidebar (Ctrl B). Paseo's own rows live in that menu.
- **New thread** opens Home; the filter next to it holds the view menu, and lights while a filter, a Show other than All, Group by Project or Dense is on.
- **A filter that forgives.** The sidebar's filter, Mission's search, the model picker and Home's project search are fuzzy, as Linear and Raycast search: words in any order, a slip in a longer word (a letter swapped, missing, extra or wrong) and accents ignored, so "revison pasoe" finds "Revisión de ba-hc-paseo-faro". In the sidebar the letters that matched are marked in each title. It is uFuzzy, about 8 KB minified, with no model and nothing sent anywhere.
- **268 px wide**, as the prototype. The first launch of 1.12 moves a sidebar still at Paseo's 320 px there and reloads the window once; a width you dragged stays.
- **Needs you** on top of the list: every agent waiting on a permission, a plan approval, a question or a failure, or a mission that went off its plan, with its project and what it waits on. A small tag counts the questions an agent asked without stopping.
- **Snoozed**, **Pinned**, then the rest **by time** (Today, Yesterday, This week and Earlier; the last two show eight, then "n older") or **by project** (five recent workspaces each, "n older" behind a tap). The view menu at the end of the filter switches Group (Time or Project), Show (All, Unread or Working) and Previews (a line per thread, or its preview too). The active workspace always shows.
- **One glyph per state**: thinking, running, needs you, compacting, to review, snoozed and failed. Each has its own shape and motion, on one clock with a phase taken from the thread's id, so no two rows pulse in step. Settings → Agents & Alerts → Motion draws the set. A vendor that is down shows as "Anthropic overloaded · try 3 of 6" in place of the preview.
- **Peek.** Rest on a row for about 0.4 s and a card opens beside the list. A waiting row shows the ask and the same answer card as the inbox, with a reply box. A working row shows what it is doing now, its last three steps and a box to steer it. A finished one shows what it said. Nothing in the list moves, and on touch an eye button opens the card.
- **Hold the list while you read.** While the pointer rests on the list, rows keep the order they had and a "New order waits" pill shows the new one when you press it or look away.
- **A stall line.** A working thread with no output for a minute reads "No output for 1:05", with **Nudge**, a steer that asks it for its status (the next Nudge waits a minute). A tool that runs long on purpose reads "running `npm test` 2:10", and a shell the agent left running is counted, never nudged.
- Checkouts named after a branch (`main`, `master`, `dev`…) show the lead agent's title instead.
- In the project view each project is a line with its initial, and its threads sit under its name. Unread finishes are bold with a dot.
- The window title counts what's in the inbox: `(2) Paseo`.
- **+** on a project (on hover) starts a thread there. Nested worktrees sit indented under their workspace. While you filter, folded groups open and empty ones hide.
- On the web the list is one Tab stop: the arrows, Home and End move between rows and section headers.
- **The foot**: Settings, and the quota pill, "Claude 62% · resets 3h" for the subscription that runs out first (amber under 35 %, red under 15 % or when a window will run out before it resets). It opens every subscription's windows, a line per named account, and **Routing keeps a 10% reserve**.

<br clear="right">

### Status button and review load

**The thread header** reads "[P] paseo-faro / Faro 1.10 redesign": the project's mark and name, then the thread's title as the sidebar names it, where Paseo shows the branch or folder. Faro's buttons follow: a status pill while the thread works, waits or failed ("Working 4:20"), which opens the Overview; the status button; **Transcript** (Everything, Hide passing steps or Zen); **Side chat**; and a diff pill in green and red ("+206 −322", "+172k" on a big branch) that opens the Overview on Changes. Where the header shows the diff, Paseo's copy above the composer hides.

A button in each workspace's header, because Paseo gives a plugin no slot in the window's own chrome. Its icon is the glyph of what leads, and its label says "2 need you · 1 working" or "All quiet", then "· 1,240 lines to review" when you owe some. Its panel holds the same answer cards as the inbox, the threads working, and what waits for review; back at a thread it adds "Since you looked".

- **Events arrive in it one at a time**, in place of toasts: a finish or a question shows in the label for about five seconds, "+2" says how many wait behind it, and three finishes merge into one line. Hover or focus keeps one up while you read. On a Faro screen there is no workspace header, so notices fall back to toasts there. The setting is **Always**, **When needed** (the default) or **Off**, per device.
- **Review you owe.** Each finished or waiting thread's changed lines count, at about 400 an hour: "1,240 lines to review · ~3 h". **Done reviewing**, in the Changes tab and on the inbox card, takes a thread off the load until it changes again. Mission shows the total as "Your queue", with the oldest thread to open first.
- **A brake on new work.** When you owe 600 lines or more and write a task on Home, a line asks whether to start it now or queue it. Queued tasks wait under the composer with **Start now** and **Drop**, and nothing starts by itself: you get one toast once you're under the limit. Settings → Review moves the limit (300, 600, 1000, 1500) or turns it off. New project doesn't brake.
- **Since you looked.** Come back to a thread after 5 minutes away, and if something moved, three lines say what changed, what waits on you and what comes next. The Changes tab can show only what changed since.

### Mission Control

![Mission Control](docs/screenshots/mission-control.jpg)

Every agent on the host, in four layouts: **Board** (Needs you across the top, then **Working** and **Done** side by side), **List**, **Tree** and **Graph**. The header counts what needs you, what works and what's done. Needs you cards say what the agent waits on (Plan approval, Question, Permission, Failed or Off the plan) and take a reply inline. Threads sit under the agent that started them. Cards show the model, the next step, thread count and context use; chats past 60% context get a "restart fresh" hint. `/` focuses the search, which filters by title, project or provider.

- **A live line** on each working card says what it is doing now, read from its own stream. No model reads your threads for it. Under it, **Usually about 6 min**, from the turns like it that finished before (the same project, kind of work and model, five at least; time spent waiting for your answer doesn't count), or **Taking longer than usual** once it's past nine in ten of them. The peek and Home's recent rows say it too. **Blocked first** (on) puts failures and limits ahead of questions in Needs you, and threads that went quiet at the top of Working.
- **A chip per pull request**: yellow while it waits (a draft, a conflict, a failing or running check, a review), green when nothing is left, purple once merged, with the reason on hover. "Merges when green" shows when Merge when ready is on for it. Faro makes one light `gh` read per folder, never for `main`.
- **Look without opening.** Rest on a card, or press Space on the one the keyboard is on, to see a working thread's steps, a question and its answer card, or a finished thread's summary, PR and checks. `↑` `↓` (or `j` `k`) move through the cards, `←` `→` between lanes, `↵` opens, Esc leaves. On a phone, a long press looks.
- **Same files.** Threads that edited the same files in the same folder in the last half hour are listed above the lanes, with **Coordinate**. The strip is off until you tap its chip.
- **Conflicts.** The collision radar compares the workspaces of each repository, and the default branch, the way git would merge them (`git merge-tree`), on the host and with no model; nothing in your files, index or stash changes. A **Conflicts** chip in Working opens a strip with each pair that will clash: the files, what the two did ("both edit", "one deletes what the other edits"), since when, and who should merge first (main never moves; then a finished branch before one still working, then the smaller change). The strip opens by itself while a collision exists, and a workspace's Overview says "Will conflict with 'Add cache' in src/api/session.ts". **Tell both** sends each lead agent one note with the files and the other side's change (120 lines, secrets masked), behind its turn if it's working; it never asks for a push. Settings → Agents & Alerts → **Collision radar** turns it off, or tells both agents by itself when a conflict appears (off by default: a note wakes an agent). It needs git 2.38 or later. See [Collision radar](#collision-radar).
- **See the conflict.** Each collision says how big it is ("2 regions, 14 lines"). **See the conflict** opens one file's clashing regions, read from the merge git already wrote when you open it, each side named by its branch, the lines that differ marked. Against main, **Update from main** asks the branch's lead agent to bring main in the way the repo usually does, resolve those regions keeping both intents, run the check and never push (one note, on your tap, behind its turn if it's working). Between two branches there's nothing to update yet: the card says which one resolves after the other merges.
- **Breaks together.** A merge without a conflict can still break: one branch renames a function the other starts calling. **Check together**, on the Overview's radar card or on a pair under **Clean merges** in the strip, builds the merge as a throwaway commit (no branch, no ref), runs the project check on it in a throwaway copy and, when it fails twice, runs each side alone, so "Breaks together with 'Add cache'" is said only when both pass on their own; otherwise it's "Fails on its own" or "Passes together". **Tell both** sends each lead agent the failing lines. **Check clean merges together after turns** (Settings → Agents & Alerts → Collision radar, off by default) does it by itself, once per pair of states, one pair at a time, in a repo whose check may run on its own. See [Breaks together](#breaks-together).
- **Then…** on a working card queues a task that starts when that thread finishes cleanly. It waits under the card; a thread that failed holds it back, and you hear about it once. A thread that stopped or asked something keeps it waiting. **Start now** starts it at once and **Unlink** drops it. Up to 12 wait at once. See [Linked tasks](#linked-tasks).

The **Tree** draws who started whom, live: Captain → workers → critics, council chair → seats, judge → arena candidates. Each node shows its state, time, model, context and diff. A node with children can **archive its finished part** (anything running, starting or waiting on a permission stays) or **stop the whole subtree** (Paseo has no cancel, so stopping archives; it takes a second tap).

The **Graph** draws who told whom what, from the event log in `~/.paseo/faro-events.jsonl`: you starting a thread, a worker reporting back, a message to the Captain, what Faro answered for you, a Coordinate. The same log always draws the same graph. **Replay** steps through the messages, and **Copy as Mermaid** puts the diagram on the clipboard.

Needs you comes first, above the Captain whenever something waits, and its cards are the inbox's answer card: allow, deny or pick an option right there. A plan opens in its chat to approve (typing a reply doesn't approve). Card actions show on touch screens, and **Archive** can be undone for 5 seconds. Done filters by project, unread or changes, lists unread first, and **Archive old done** clears what you've read. **Mark all read** clears Faro's unread marks; `Ctrl+Shift+,` opens the next unread agent.

On top sits the **Captain**: a long-lived orchestrator agent; idle, it folds to one line. Its instructions have it write `.faro/plan.md`, keep a ledger, delegate one task per agent, review each result and check the whole branch at the end. Shortcuts: Status, Review done, Unblock, Plan today. The **Mission** button next to it opens a [contract](#contracts-and-questions) with the Captain as lead. See [the Captain's flow](#the-captain).

- **The brief** lists what waits on you as Blocks (a failure, a limit, a drift), Approvals (a permission, a plan, a command that can't be undone) and Decisions (a question), most blocking first, five at a time. Each line has one button that opens the same answer card as everywhere else; nothing is answered from the brief that a card wouldn't answer. A taste call says "Your call", and **Unblock** names the threads that wait on one and tells the Captain to leave them alone.
- **Short orders** in the Captain's box: "merge #15" (now when it's ready, otherwise when it turns green), "wait till Monday" (holds the thread in the inbox) and "approve" (allows the first permission that isn't destructive). Suggestions narrow as you type; Tab fills one, Enter runs it. Only a short line that is clearly an order counts; anything else goes to the Captain as it always did.
- **CREW.md.** `.faro/CREW.md` holds up to 60 one-line rules that every thread in the project reads when it starts. A line you type that reads like a standing rule ("never push to main") offers to become one. See [CREW.md and trust](#crewmd-and-trust).
- **Resolved without you** lists what Faro answered for you today and why: an Always rule, files the thread made, Approve for me, Merge when ready. **Stop doing this** stops one kind.

### Home

One composer, five modes, as icons in a capsule under a headline that fits the mode ("What's on your mind?" for a chat, "What should we decide?" for a council). Faro's logo sits on the Home row in the sidebar, and a theme dock under the composer has a dot per painting and a light/dark switch.

| Mode | What it does |
|---|---|
| **Chat** | A quick agent in `~/Paseo/Chats`, no project needed. |
| **Project** | The default. An agent in one of your projects, in its folder or (Worktree) a new worktree. **New project…** in the where-picker creates a folder with `git init` under `~/Work` and starts an agent in it; `/project` does the same. |
| **Swarm** | A bigger task split by a planner and built by 3–8 cheap models at once, each step in its own worktree, checked and merged. See [Swarm](#swarm). |
| **Arena** | Same task to 2–4 models in separate worktrees, then a judge. |
| **Council** | 2–4 models debate a decision, a chair decides. |

With **Auto** on, Faro picks provider, model and effort for the task, at the moment you press Start so the pick reflects quota right then, and a line under the composer says what it picked and why ("Auto picks Opus for planning"). The model control shows its pick (the effort on hover); open it for a frosted menu: a search, Auto, your profiles, then each provider's models under its name, with its vendor's mark and what's left of its quota. A model with a choice of efforts shows them under the list (Alt+←/→ from the search), so choosing one never moves the list. Arena takes Auto (three picks, different vendors first) or 2–4 models of your choice.

- **How it's paid for.** **Plan**: included in a subscription you sign in with (Claude, Codex). **Go**: included in OpenCode Go. **Per use**: billed per token (OpenCode Zen). **Extra**: bills extra credits (Fable). **Free**: a free preview, whose terms may let the provider keep prompts. Per use and Extra are amber, in the menu and on the model control; Free is green. Paseo sends no prices, so the list shows none: a table of rates would go stale. (The line under an answer shows a price only when the provider reports one.) Only Extra, Per use and Free show a badge in the list; hover says how the rest are paid for.
- **Plan first** (the checklist icon) asks the agent to work in phases: plan briefly, build, then verify and summarize what changed.
- **The paperclip** (web and desktop) attaches images and text files that go with the agent's first message; each shows as a chip you can remove.
- **The handshake** (Project mode) opens the [mission contract](#contracts-and-questions) before the agent starts: the workspace is made with no agent, and the sheet drafts the plan. Settings → Long work → Mission contract decides whether it starts on.
- **Recent.** Below the composer, a glass panel lists your recent agents, headed by "2 need you · 1 working" when there is something to say.
- **A brake on new work.** When you owe a lot of review, Home asks whether to start a new task now or queue it until you've caught up. See [Status button and review load](#status-button-and-review-load).
- **Issue intake.** Paste a GitHub issue URL and press **Import issue**: Faro reads it with the GitHub CLI on the host (title, body without template comments, the last six comments, labels) and writes a clean brief. The labels suggest the kind of task (a bug routes as debug work) while the brief is unchanged.
- **Dictate** (the microphone, web and desktop): speech becomes text, sorted into Goal, Limits ("don't…") and Done when ("make sure…"). A short dictation stays as you said it.
- **Drafts survive a reload**: Home, the Captain and inbox replies, on this device only.
- Pasting a DOM bridge line (see Composer) turns it into a brief about that element.
- The **wand** next to Send has Structure, Sharpen and the starters (Fix a bug, Feature, Review repo, Write tests, Polish UI), so a prompt can be shaped before the workspace exists. Each mode has its own headline.
- Council: tap a seat to pick its model from a list with quotas; lens packs, Quick and Always rebut sit behind one pill.
- Presets can be renamed and deleted (×, second tap). The theme dock's dots are named on hover.

| Arena | Council |
|---|---|
| ![Arena mode](docs/screenshots/home-arena.jpg) | ![Council mode](docs/screenshots/home-council.jpg) |

### One-tap answers

![Choices card](docs/screenshots/choices-card.png)

When an answer ends on lettered options, they become buttons under it. The recommended one is marked. "Other answer…" focuses the composer. The parser reads `A) …`, `**B.** …`, `- C: …` and `Opción D — …`, in English or Spanish. A tap sends the answer at once. On the web, the letter key does too, and Shift with it adds a note; a long press does that on a phone.

Four more kinds of question, when the agent asks for them (the discipline tells it how):

- **Pick any**, "(pick any)" after the question: tick several, then **Send n chosen** or **Send none**.
- **Put in order**, "(order them)": move the options up and down, then **Send order**.
- **A draft**, a line "Draft: …": edit the text in place and send it.
- **Your call**, "(your call)", for a matter of taste. There is no recommended option and no default. Each option has one line for it and one starting "But …", and the agent's own pick stays hidden until you press **What would you pick?**, so it can't anchor yours. The card remembers whether you decided before or after seeing it.

See [Contracts and questions](#contracts-and-questions) for questions an agent asks without stopping.

### Needs you, in the chat

![Plan approval](docs/screenshots/needs-you-plan.jpg)

A plan waiting for approval sits at the top of the sidebar until you answer it.

### Rule of Two

An agent is dangerous when, in one session, it has read something a stranger wrote (a web page, an issue, a third-party tool's output), touched a secret (a `.env`, a credentials file, `printenv`, `gh auth token`) and can send data out (`curl -d`, `git push`, `npm publish`, `scp`…). Any two are fine; all three is how an injected instruction walks off with your keys. Faro keeps the three **legs** per agent from what it actually ran, and:

- **the request that would complete the three is never answered for you**: no Always rule, no own-files allow, no Approve for me. It comes critical ("could leak data"), and the answer card says which two legs are already there and why ("read https://… (a web page)", "read .env"). Allowing it takes the hold, and it can't become a rule;
- **in full access**, where no request reaches Faro, a turn that completed the three sends one critical notice ("may have leaked data") and a card in the chat with **Review the turn** and **Reset tracking**.

The legs live on the agent (`faro.taint`) until you reset them or archive it; they don't wear off with time, because an injected instruction doesn't. Settings → Agents & Alerts → **Rule of Two**: Guard (default) or Off. Nothing here calls a model or leaves the machine. See [The third leg](#the-third-leg).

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
| `faro_ask` | Only with **While it asks** on Keep going: several questions in one call, each with the default the agent assumes. |
| `faro_milestone` | Only for the lead of a mission contract: where it is (start, done, blocked), with the proof. |
| `faro_context` | Before editing a file it doesn't know: the files that usually change with it in the repo's history, the tests that likely cover it, its last commits, and whether the project check is flaky here. Git only. |
| `faro_recall` / `faro_note` | Search what earlier threads of the project asked, found and decided; leave a finding for the next agent. See [Project memory](#project-memory). |
| `faro_affected` | The test files that import the code the agent changed, a chain each, and the command that runs just those. See [Tests for this change](#tests-for-this-change). |
| `faro_similar_code` | Before writing a helper: whether the repo already has code like it, up to five places with how alike they are. See [Written twice](#written-twice). |
| `faro_contract_changes` | What the change does to the OpenAPI, GraphQL and protobuf contracts it touches: what breaks clients and what's safe. See [Breaking for clients](#breaking-for-clients). |
| `faro_ripple` | Before finishing a change to a public function: which uses of its old shape are still in the repo. Git only. See [Callers not updated](#callers-not-updated). |
| `faro_why` | Which thread made a line (or a file's last commits): the commit, the thread, its model, what it was asked and what that turn found. See [Why is this line here?](#why-is-this-line-here). |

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
- pins per task kind in settings or in the repo;
- your own record: how that model's turns of this kind of task went for you (below).

**What worked for you.** Each top-level turn that changes files leaves one line on the host: which model, what kind of task, and what its evidence said (verified, failed, stale or unverified). Restoring a turn, rejecting its before/after, a loop the guard caught and a thread you had to escalate count against that model for that kind; the restore's Undo takes it back. After six turns of a kind, Auto moves the model up or down by two points at most, measured against how every model did on that kind, with recent weeks counting more. The picker says why ("verified 14 of 16 debug turns for you"), Settings → Routing → **What worked for you** shows the table, and **Forget the record** clears it. It's on by default and stays on the host.

Faro doesn't reach for models that bill extra credits (Fable, Astra) on its own: unpinned, they carry a heavy penalty, so one wins only when every other lane is out of quota or broken. Pin the exact lane for a task kind in settings to use one. Plans, council seats and the Captain prefer `high` effort, unless the saver strategy, a workhorse's fixed effort or a pinned profile says otherwise. The full scoring is in [Picking a model](#picking-a-model).

Every pick carries its reasons, so the picker can say "Claude leads for plan · 1 agent already on this plan".

### Someday

Subscriptions reset on a clock, and what's left in a window when it resets is gone. **Someday** is a list of small tasks for when there's spare capacity ("write the missing tests for the parser", "look into that flaky test"), in Mission Control, or `/someday <task>` in a workspace (it starts nothing, and keeps the task with that workspace's folder).

- **Run now** starts one at once, in its own worktree, on the best model your plan includes.
- **Use quota that would expire** (Settings → Routing → Someday, off by default): when a plan's window (the 5-hour one, say) resets within 90 minutes with at least 30 % left, and its other windows keep their margin after a run (the week at least 35 % or your reserve, an earlier one your minimum), Faro starts the oldest waiting task by itself: in its own worktree branched off the project, unattended, on a model the plan includes (never per-use or extra credits), told never to push. One run per plan, two at once, six a day by default.
- **Like a scheduled job**, a run that changed nothing is archived quietly; one that did runs the project check, and the digest lists it ("1 commit on its branch, check passes"). Its finish doesn't push.
- The settings show the quota right now in words ("5-hour window resets in 40 min with 62 % left; the week would keep 71 %") or "Nothing to harvest now".

The list is kept on the host (`~/.paseo/faro-someday.json`, up to 100 tasks, secrets masked). See [Someday and spare quota](#someday-and-spare-quota).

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

The same task goes to 2–4 models, each in its own worktree. When the last one finishes and at least two succeeded, Faro runs the project check in each worktree (**Auto-judge**, on by default). Often the check already decides, and no judge starts: when exactly one candidate that changed something passes, Faro picks it; when every one fails, the closest (fewest failed tests, then the smaller diff); when the ones that pass made the same change, either. The arena card then sits in the picked candidate's chat and says why, and **Judge anyway** starts a judge if you want one. Otherwise a judge, steered away from the candidates' vendors and started in a mode that asks before edits, compares the diffs and scores them. It starts on a mid-tier model and ends with how sure it is: only `CONFIDENCE: low` hands the arena to a max-tier judge for a second look. **Keep** archives the other candidates' agents; their worktrees and branches stay.

### Swarm

For a task too big for one turn but made of parts: an endpoint, the screen that calls it, its tests, its docs. Home's **Swarm** tab (also the Command Center and `/swarm <task>`) takes the task in a git project and how many models build at once: 3, 4 (the default), 6 or 8.

1. **Plan.** Faro makes a worktree for the swarm, branched off the project, and starts a planner one tier down from a planning model. It writes `.faro/swarm.md`: 2 to 16 steps, each with the files it touches and the steps it waits for. Before any worker starts, Faro lints the plan: a step with no `files:`, steps that wait for each other in a circle, a path that isn't in the repo and whose folder isn't either. The planner, still warm, gets one turn to fix them, and its fix is kept only if fewer are left. Meanwhile the project check runs on the swarm's branch. If it fails there twice, the swarm stops before spending a step on it; if it fails once and then passes, the card says the check may be flaky. A plan where no two steps can run side by side says so: one agent would do it for less.
2. **Build.** Steps roll. Each starts as soon as the steps it waits for are merged and no step at work touches its files, up to the swarm's width; a step with no files runs alone. A step never jumps an earlier one it shares files with, and a free slot goes to an earlier batch's step first, so the swarm never ends later than it would batch by batch. In simulation it ends 20–29% sooner on the usual plan shapes. Each step is routed as it starts and built by a cheap model in its own worktree, branched off the swarm's. Routing keeps a swarm's first pass on the fast tier (Haiku, Luna, DeepSeek Flash and their kind), even when a mid-tier model such as Sonnet is one of your workhorses, and spreads it across your subscriptions, so no single quota pays for all of it. Each step has a time budget: three times the median of the steps already finished, 10 minutes at least (45 before any has finished). Past it, Faro stops the turn and the gates below read what it left.
3. **Check.** Each finished step goes through three gates in its worktree, cheapest first. **Scope:** what it changed against the files it named; a test beside a named file, a lockfile beside its manifest and new files in a named folder are fine. **Hard checks** on the step's own diff: a removed, skipped or loosened test, or something secret, stops the merge. Then **the project check**. A step that passes all three is committed and merged into the swarm's worktree at once, one merge at a time. A step that misses a gate or changes nothing goes up a ladder first. Its model gets one more turn with what the gate said; its context is still warm, so that costs little. If it still misses, a model one tier up takes over the same worktree, with what the first one left. At most 30% of a swarm's steps are handed up; past that, the plan or the lane is the problem. Every worker is told never to skip, weaken or delete a test to make it pass, and to read only what its step needs. A Haiku worker compacts before 90K tokens, under the line past which Haiku bills the whole request five times over. A step that still fails, stops for a permission or an error, or conflicts with what is already merged counts as failed and says why. Steps that wait on it are skipped; the rest carry on. The end says how many were fixed after the check and how many by a stronger model.
4. **Land.** The merged whole gets a last check and one notification: done, with gaps, or failed. Your branch is untouched and nothing is pushed. Review the swarm's worktree like any other: its Overview has the changes, Verify and Open a pull request.

The **swarm card** heads the Overview of the swarm's workspace: four numbers that roll as they change (Merged, Working, Missed, and Spent: what the planner and every worker have cost so far, summed from each one's own totals after every step; Models until the first turn reports) and the models at work as a stack of marks; a honeycomb with a cell for the planner and one per step, each coloured by its state and pinging while its model works; a progress bar and a clock; a line for each gate that fired (the plan's lint, a check that fails or flakes on your branch, a plan that runs one step at a time); a timeline, with the plan and each step as a bar where it ran on the swarm's clock, its model, its time, what its models spent on it and its files; the final check with its output; **The plan**, **Review changes** and **Stop**, which archives the models at work and ends the swarm now. On Home the why line names today's picks ("Today: Haiku 5.5, DeepSeek V4.1 Flash, GPT-6.1 mini") and **How it works** shows the four stages. After a daemon restart a swarm that was running reads Stopped, and its worktrees are still there.

### Contracts and questions

For long work, agree the terms first. `/contract <goal>`, **Mission contract** in the Command Center, the handshake in Home's composer and the **Mission** button in Mission Control open a sheet. A mission is the lead that holds a contract and the threads it delegates to. Nothing runs until you press **Confirm and start**, and no model sits in the control loop afterwards: the lead says where it is, and Faro reads git, the timeline and the lead's metadata.

- **The sheet.** The goal; the **milestones**, each with the model that does it, what it waits for and the files it works in; **done when**, the facts that say it's finished, each checked by a test (a command), a checker, the run log or you; the **limits**; a **budget**; and **Checked by**, a model from another vendor than the lead's. Three toggles: Check each milestone, Stop if it drifts, Commit at each milestone (so the work can be split into PRs later; it never pushes). A planner, a read-only helper routed as plan work, drafts it from the goal and the repo; if it can't, you start from a plain skeleton. The goal, milestones and done-when lines are editable. **Confirm and start** writes `.faro/mission.md`, plain text you can read and edit, and starts the lead on a model routed for the work, or a Captain when you pick it as the lead (the Mission button in Mission Control starts that way).
- **Milestones and the checker.** The lead calls `faro_milestone` (start, done or blocked) and must say what proves a milestone, a command and its result, a file or a log; "done" without proof is refused. A finished milestone goes to the checker, which reads only that milestone's changes against the contract and says it holds or flags what's off. A checker that can't answer never blocks the mission. A lead that forgets to report is asked once per milestone.
- **Limits.** The skeleton has four: only this project, no merge or push, network for package registries only, and only `.env.example` may be read; the planner may add one on real messages or a line of its own. A request that crosses a limit is refused before an Always rule could allow it, with a message the agent reads; a tap on a limit chip lifts it for this mission. Limits are checked when the agent asks for permission. In a mode that never asks, such as Full access by default, only the folders limit is checked, after each turn, and the sheet says so. A custom limit is a line the agent is told; Faro can't check it.
- **Drift.** With **Stop if it drifts** on, which it is to start with, a mission that leaves its contract stops: a request that crosses a limit, a file outside its folders, or a milestone the checker found off. A card says what the contract says, what it did and what changed, and the thread waits in Needs you as "Off the plan". **Back to the plan** sends it on, **Allow X for this mission** adds that one thing to the contract and **Stop** ends the mission. With it off, a refused request only tells the agent no.
- **The evidence report.** When the last milestone is done, a card lists each done-when against what is on record: confirmed, not confirmed, or yours to check. Faro runs the repo's trusted check for the ones a test proves, and nothing else. **Ask for proof** asks the agent for one, **Confirm the rest** settles what is yours, and **Open draft PR** pushes the branch and opens a draft, from a branch of its own, never `main`.
- **A budget.** Millions of tokens or dollars. See [Turns, cost and undo](#turns-cost-and-undo).

**Plans in parallel.** A line in `.faro/plan.md` can say what it waits for and where it works: `- [ ] Add Back and Next (needs: 1, 3; files: src/Progress.tsx; owner: Sonnet 5.5; min: 4)`, with numbers counting the checklist from 1. Plans written from a contract or by a Captain carry these; a provider's own todo list doesn't, so it has no parallel view. With them the plan card shows the steps **In order** or **In parallel**, grouped in waves, and how many minutes the waves save when every step has a time.

- **Build in parallel** gives each step its own worktree, branched from one worktree for the whole build, and runs up to 2 or 3 agents at once (Settings → Long work), never two on the same file in one batch. A step is merged into the build only after the project check passes in its own worktree, in wave order, so a later wave sees what an earlier one built. Nothing is pushed and your branch isn't touched. It starts only when you tap it, and only with the setting on.
- **Split into PRs** after a finished build: one draft PR per wave, stacked (each based on the one before) or one PR instead. It pushes the branches and opens the drafts, only from its tap.
- **The critic.** The plan card's **Critic** has a reviewer from another vendor read the plan: up to five notes, each a risk, a gap or an "ok", with the step as it should read. **Apply** or **Ignore** each; a note about a plan that has changed since is refused. With **Critic before Auto-Run** on, Auto-Run asks it first, and an open risk holds the run until you choose **Apply and run** or **Run as is**. A critic that can't read the plan never blocks the run. It starts a helper agent, so it is off until you turn it on.

**Questions that don't block.** Settings → Questions → **While it asks** is **Wait for me** by default, which changes nothing: an agent that asks stops and waits. On **Keep going**, the agent is told to state the default it assumes when it is unsure and keep working, and gets `faro_ask` to put up to five questions in one call, each to pick one, pick any, put in order or edit a draft.

- A **Default** tag marks what stands, and a clock counts down. When it runs out (2 or 5 minutes, or never) the defaults stand and the agent is told. A lettered question at the end of an answer gets the same clock, and when it runs out Faro sends the recommended option, or the first.
- The defaults never stand before something that can't be undone: a push, a merge, a delete, a migration, a deploy or release, a paid API. Faro looks for those words in the question and its options. A taste call, "your call", has no default and never goes ahead without you. **Keep the defaults now** ends the wait early.
- A questions button above the composer opens the set. Your answers close it and the agent is told what you chose; change your mind later and it's told again. The sidebar row carries a tag with the count: "2 questions · going with the defaults".
- The Captain never settles a taste call, singly or in bulk.

### Overview panel

<img src="docs/screenshots/overview-card.png" width="320" align="right" alt="Overview panel">

A tab in the Explorer of every workspace, with three tabs inside: **Overview**, **Changes** and **Checks**.

**Overview**

- three facts on top: **Branch** with ↑ ahead ↓ behind, **Worktree** or **Folder** ("~/Work/paseo-faro") and **Model** with its effort; the changed lines are the header's diff pill, and the thread's state its status pill;
- **Context**: how full the lead's context is, as a meter with a mark at 60% and a percentage, amber from 60% and red from 85%, with **Restart fresh** from 60% while the lead isn't working;
- the **swarm card** in a swarm's workspace. See [Swarm](#swarm);
- the agents in the workspace with their state;
- a card that says whether the work is **Verified**: a check passed after the agent's last edit. Otherwise it says why not (the check failed, the agent changed files after it, only other commands ran, nothing ran) and what the agent said it didn't cover, with **Verify now**. See [Evidence under an answer](#evidence-under-an-answer);
- a **Trust** card when the repo has a `.faro/check` or `.faro/config.json` you haven't trusted yet: Faro ignores them until you do, and asks again after any edit. **Inspect files** shows what you'd trust first;
- **Configure repo** when there's no `.faro/config.json`: a starting one with the check Faro found, trusted in the same tap, never over an existing file;
- a **Scope drift** card when the changes touch secrets, a lone lockfile, files the plan doesn't name, or too many files for a quick task, with an "Only what I asked" steer;
- the **mission**, when the lead holds a [contract](#contracts-and-questions): milestones with who does each and what the checker said, the limits (a tap lifts one for this mission), the budget, and the done-when evidence;
- **Worktree**: the ports, copied files and setup run Faro gave a new worktree, with the setup output and Run again;
- **Pull request** (GitHub CLI on the host, no OAuth of Faro's own): checks passing, failing and running, unresolved review comments, each failing check and each comment with its own **Fix**, **Look after this PR** and **Merge**. See [Look after this PR](#look-after-this-pr);
- **Plan** and **Auto-Run** for `.faro/plan.md`, and the plan card: steps in order or in parallel, the **Critic**, **Build in parallel** and **Split into PRs**. See [Contracts and questions](#contracts-and-questions) and [Auto-Run](#auto-run);
- **Last turns**, folded until you open them: the last ten, each with **Restore files** and **Branch**. See [Turns, cost and undo](#turns-cost-and-undo);
- **Where the time went** for the lead's last turn: the bar, the minutes per kind and its time sinks. See [Where the time went](#where-the-time-went);
- the file claims agents hold while they work;
- at the foot, one quiet link, **··· Review, rewind and more**, that opens a menu: **Review** (Critic, Cross-examine, Notes on lines, Verify), **Ship** (Commit, Open a pull request), the thread (Rewind files, Last turns, Open in editor, Hand back to agent, Approve for me, Restart fresh, Configure repo, Copy summary), then Pin and **Archive** (two taps):
  - **Critic**: a reviewer from another vendor reads the diff;
  - **Cross-examine**: two critics from different vendors review the same changes on their own, so their blind spots differ;
  - **Verify**: Faro runs the check itself; a pass costs no tokens and only a failure goes to the agent, trimmed to the lines that matter. **Check only** runs it without verifying the agent's claim;
  - **Commit**: a fast model gets only the diff and recent commit subjects (or the main agent, if you prefer);
  - **Open PR**, which asks for the repo's full check first when `.faro/config.json` sets one, and has the agent end the description with **Checked by Faro**: what Faro itself ran and saw on the branch. See [Checked by Faro](#checked-by-faro);
- **Approve for me**, a switch for this thread. See [Review and approvals](#review-and-approvals);
- **Open in editor** (VS Code, Cursor, Windsurf or Zed; the open file when there is one) and **Hand back to agent**: when a turn ends Faro notes where the tree stood, so after you edit by hand the agent gets only your changes since then, told to build on them, not revert them.

**Changes**

- a scope: **Since I looked**, **Last turn** (what the main agent's last turn changed, which is what Rewind would undo) or **Branch**, each with its diffs, read with git (no model, no tokens);
- the files in reading order, with a risk dot, **Ask about this file**, **Mark as viewed** and "3 of 8 viewed", the hard checks and the guided review. See [Review and approvals](#review-and-approvals);
- **Done reviewing**, which takes the thread off the [review you owe](#status-button-and-review-load) until it changes again;
- **Rewind turn**: tracked files go back to how they were before the main agent's last turn, from a silent `git stash create` checkpoint; what was there is kept as a stash first;
- **Review in place**: tap any line of a file's diff to leave a note. Notes collect in a bar above the files and go to the agent as **one** message, each with `file:line`, the hunk around it and your note. Unsent notes are kept on this device;
- **Keep** and **Undo** per change in a diff. A decision follows the change when the agent edits other parts of the file and lapses when the change itself is rewritten. An Undo goes to the agent as a note with your next review message; nothing is reverted on the host;
- **Diffs in colour, with the words that changed.** A file's diff is coloured by its language (TypeScript and JavaScript, JSON, CSS and SCSS, Python, Go, Rust, shell, YAML, TOML, SQL, Markdown and Dockerfiles) in GitHub's light or dark palette, to match the theme. In a line that replaced another, only the words that changed are marked, as GitHub and Delta mark them. The colours come from Shiki on its JavaScript engine, run by the daemon: no WebAssembly, nothing fetched, and nothing heavy in the app. They arrive just after the diff opens, on a phone too, and a diff seen before is coloured at once.
- **Callers not updated**, **Handle with care**, **Breaking for clients**, **House checks**, **Written twice** and **Settings the change needs**, under the hard checks, when they have something to say. See [Callers not updated](#callers-not-updated), [Handle with care](#handle-with-care), [Breaking for clients](#breaking-for-clients), [House checks](#house-checks), [Written twice](#written-twice) and [Settings the change needs](#settings-the-change-needs);
- **Split into a stack**, on a big branch: a plan of small local branches, each checked in a copy and made only on your tap. See [Split into a stack](#split-into-a-stack);
- latest commits, each with the thread that made it when Faro recorded one ("by Parser tests · Opus", which opens it); tap a commit to copy its hash. See [Why is this line here?](#why-is-this-line-here)

**Checks**

- the project check (see below), with **Verify**, **Check only**, **Copy output** and, after a failure, **Send failure to agent**;
- **Tests for this change**: the test files that reach what the last turn or the branch changed, through the repo's imports, with the command that runs just those. See [Tests for this change](#tests-for-this-change);
- the **proof lab**: **Prove the tests** (for the last turn or the whole branch), **Which turn broke it**, **Do the tests bite?** and **Flaky here**. See [Proof lab](#proof-lab);
- **Lines no test ran**: the repo's coverage command, run once in a copy on your tap, and which of the lines the change added no test ran. See [Lines no test ran](#lines-no-test-ran);
- **New problems**: the type checker and linters on the old code and on your files, each in a copy, split into new, fixed and already there. See [New problems](#new-problems);
- **Does it start?**: the app started from a copy on a free port and asked for a page, and on a failure the same at the base. See [Does it start?](#does-it-start);
- **Build size**: the old code and your files built in copies, and what users download compared file by file, gzipped. See [Build size](#build-size);
- **Faster or slower**: the repo's benchmarks on the old code and on your files, in copies, in alternating rounds, and only a change bigger than the noise counted. See [Faster or slower](#faster-or-slower).

<br clear="right">

### Review and approvals

What an answer claims, set against what the turn did. None of it calls a model unless it says so.

- **Evidence under an answer.** After a turn that changed files, a quiet card lists what ran, read from the turn's own commands and exit codes and never from what the answer says: each check with its result ("42 passed"), other commands, screenshots, and a helper's result Faro checked. **Verified** needs every check to have passed after the last edit and none to have failed; before and after screenshots, or a helper result that held, count too. Otherwise it says "No checks ran", "Changed after the check", "A check failed" or "1 command ran, none was a check", lists what the answer said it didn't cover, and offers **Verify now**, which runs the project check on the host. It is on by default (Settings → Review and approvals). The same verdict shows on Mission's cards.
- **How sure, and claims against the diff.** The discipline asks agents to end a changing answer with how sure they are in words, never a percentage (Sure, Unsure with what they'd need, or Guessing), and with what they didn't cover. Faro sets a counted claim against the changed paths: "six schemas" when the diff touches one is flagged with **Ask for proof**, as is any sentence tagged (inferred) or (guess). For a turn that ran a plan, a line says "Followed 4 of 4 steps · 1 file outside the plan", with **Ask why** and **That's fine**.
- **Hard checks**, read from the diff with git and no model, always listed and green when clean: a skipped or focused test, tests removed or loosened, CI config touched or weakened, a new helper that may duplicate one the repo has, and files the agent edited without reading first. A skipped test **holds the merge** until you decide: **Unskip and fix** asks the agent to, **Keep skipped…** asks why and puts your reason on the PR, and **merge anyway**, on a second tap, leaves it and says so in the thread and on the PR.
- **Safety checks** join them in 1.13, on the lines the branch adds:
  - **Secrets**: a key, token, private key or password in an added line (masked on screen), even in a test file, since a real key there still leaks.
  - **Hidden characters**: bidirectional controls, zero-width and tag characters that make code read differently from what runs (the "Trojan Source" and invisible-prompt tricks).
  - **New dependencies**, read from the manifests against the branch's base and the lockfile, for npm, PyPI, Cargo and Go: a name that **looks like** a popular package (one letter off, swapped, a scope dropped), one **not in the lockfile** (never installed here, so it may not exist: what an agent that invented a package name leaves behind), an **install script**, and one from a git URL, a tarball or a local path. **Check the registry** asks npm's public registry whether it exists and since when; it sends the package name, only when you tap it.
  - **Agent instructions**: a change to the files that steer agents and decide what they may run (CLAUDE.md, AGENTS.md, GEMINI.md, `.claude/`, Cursor and Copilot rules, MCP configs), with a note on each added line that matters: it tells the agent to ignore earlier instructions or to hide something from you, downloads and runs a script, links an uncommon host, carries a long encoded blob or a comment hidden when rendered, adds a hook, a permission it may use without asking, a mode that skips prompts, an MCP server or a command it will start. **Scan the agent files** reads every one at HEAD the same way.
  - **Usually changes with**: files that went together with the changed ones in most of their commits and aren't in this diff, from the repo's own history, with **Ask about it**.

- **Data at risk** joins them in 1.17. Coding agents have wiped databases with migrations nobody read, so Faro reads the migrations and schema changes the branch adds: plain SQL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, a `DELETE` or `UPDATE` with no `WHERE`, a column's type changed, made `NOT NULL` or renamed), Prisma, Django, Rails, Alembic, Knex, TypeORM, Sequelize and Drizzle, and reset commands added to scripts and CI (`prisma migrate reset`, `db push --accept-data-loss`, `rails db:drop`, `dropdb`, `terraform destroy`…). "Drops the column users.email: its data is gone once this runs" holds the merge like a leaked key until you **Remove it** or **Keep it…** with a reason; down migrations, seeds, test fixtures and tables created in the same branch only warn or don't count. **Data in migrations holds the merge** turns the hold off. See [Data at risk](#data-at-risk).

  A secret, hidden characters and a lookalike package hold the merge like a skipped test: **Remove it** asks the agent to, **Keep it…** takes your reason (on the PR, like a kept skip), and the merge line says what holds it ("Held: 1 secret · 1 skipped test"). Settings → Agents & Alerts → Safety and context → **Hold the merge on safety findings** lists them without holding.
- **Callers not updated.** When the branch removes, renames or changes the parameters of a public function (TypeScript and JavaScript, Python, Go, Rust), Faro looks for the places that still use the old shape, with `git grep` and no model: "parseConfig: one parameter fewer. 7 uses in 4 files not in this change", each use as `path:line` with the line. **Tell the agent** sends the list; agents can ask themselves with `faro_ripple` before they finish. It never holds a merge. See [Callers not updated](#callers-not-updated).
- **Breaking for clients.** Callers in the repo can be searched; the mobile app, partners and other services that read your API can't. When the branch changes an OpenAPI spec (JSON or YAML), a GraphQL schema or `.proto` files, Faro reads them at the base and now and names what breaks existing clients: an operation or field removed, a required parameter added, a type changed, a request enum value removed, a protobuf field number reused or dropped without `reserved`. "Removes GET /users/{id}: clients calling it get 404", safe additions folded, **Tell the agent** to keep the old shape working or say who must update. Agents ask the same with **`faro_contract_changes`**. A file it can't read (YAML anchors, say) is named, never guessed. See [Breaking for clients](#breaking-for-clients).
- **House checks.** The rules a linter doesn't know ("use our logger, not console.log", "no fetch in components") as `checks` in `.faro/config.json`: a name, a pattern, the paths it covers and a message. Faro runs them on the lines the branch adds; a line can opt out with `faro-allow: <name>`. Patterns that could hang are refused. And when you've written the same review note three times, on two days or to two threads, Faro offers to make it a rule for agents here, with a check when the notes quote the code to avoid: **Add as a rule** writes `.faro/config.json` and trusts it in the same tap. See [House checks](#house-checks).
- **Written twice.** Assistants make it easy to paste a new copy instead of reusing the old code: GitClear counted 8 times more duplicated blocks in 2024. Faro fingerprints the code the branch forked from, with names and values set aside as the MOSS plagiarism detector does, and looks up every run of 6 or more lines the branch adds: "src/a.ts:10-31 → src/util/date.ts:4-25 · same shape · 92 %". Code that moved isn't counted, and tests repeating tests are folded. **Tell the agent** asks it to reuse the old code or say why both are needed. Agents get **`faro_similar_code`** to ask before they write a helper (setting `twiceTool`, on). The hard checks' duplicate helper goes by name; this reads the code itself. See [Written twice](#written-twice).
- **Settings the change needs.** An agent adds `process.env.STRIPE_KEY` and the app fails only after deploy. Faro reads which environment variables the branch starts reading, and whether the code gives each a default. It reads JavaScript and TypeScript, Python, Go, Rust, Ruby, Java, C#, PHP and Elixir. It then looks for each name where this repo declares its settings: an example `.env`, compose, Dockerfiles, CI, deploy files and the docs. The card says, for example, "2 new settings, 1 missing from .env.example", with the missing places marked. Names no longer read but still declared show as left over. With **Look in your local .env for the names** on, a new name with no default is checked against your local `.env` files. Only the names are read: values are dropped as each line is read. See [Settings the change needs](#settings-the-change-needs).
- **Split into a stack.** A 3,000-line branch gets skimmed. On a branch over 600 changed lines or 20 files, Faro plans a stack of small branches from its commits:
  - Files that must travel together stay together: a rename, a manifest and its lockfile, a test and its code, an import cycle.
  - Pieces are ordered so none uses code from a later one, and each is about 400 lines.
  - **Check each piece** runs the project check on each piece in a throwaway copy, and says which piece doesn't build alone.
  - **Make the branches** lists the names, asks you to confirm, and makes local branches with git's plumbing and a temporary index. Your working tree, index and HEAD are untouched, no branch is overwritten, and nothing is pushed.
  - When your commits already split the branch cleanly, Faro says so and uses them.

  See [Split into a stack](#split-into-a-stack).
- **Handle with care.** Some files break more than others, and the repo's history says which: commits that fix things, reverts, fixes that land within a week of a change. Faro reads it with one `git log` per commit (no model) and, when the change touches such a file, the Changes tab says "Fixed 9 times this year, 4 of them within a week of a change" with the last fixes and **Tell the agent**. Agents that open in the repo get one line naming its most fragile files, so they add a test when they change one (**Tell agents which files break often**, on), and Checked by Faro names the fragile files a pull request touches. See [Handle with care](#handle-with-care).
- **The proof lab.** **Prove the tests** runs the project check twice in throwaway copies of the repo: with only the turn's (or the branch's) new tests on the old code, where they should fail, and with the whole change, where they should pass. **Proven** means both happened; **Not proven** (the tests pass without the change) and **Broken** (the change fails its own tests) come with **Tell the agent**. **Which turn broke it** looks through the turns Faro kept for the first one after which the check fails, with **Restore before turn N**. **Flaky here** lists files whose check both passed and failed with nothing changed. **Do the tests bite?** breaks the change in a few small ways (a `<` made `<=`, an `&&` made `||`, a condition turned around, `true` made `false`), one line at a time, and runs the check on each in a copy: a test that still passes missed it. It reads "Caught 5 of 6", lists each change that slipped through as `path:line` with before and after, and **Tell the agent** asks for tests that would fail on exactly those. **Stop** ends a lab run at once. See [Proof lab](#proof-lab) and [Do the tests bite?](#do-the-tests-bite).
- **Lines no test ran.** The third question after "do they fail without it" and "do they notice it broken": did any test even run this code? **Measure** (Last turn or Branch) runs the repo's coverage command once in a throwaway copy, reads the LCOV or Go cover profile it writes, and keeps only the lines the change added in source files (not tests, docs, configs, generated files, comments or blank lines). It reads "9 of 40 new lines never ran", then, per file, the ranges that never ran (`src/parse.ts 12–15, 40`), and **Tell the agent** asks for tests that run them without changing the code under test. The command is `coverage` in the trusted `.faro/config.json`, or one Faro finds in the repo's own files (vitest or jest with a coverage provider, c8 around the check, pytest-cov, Go, `cargo llvm-cov` where the repo mentions it), shown before you tap and never installed. When it was measured on the files as they are, Checked by Faro says it too. See [Lines no test ran](#lines-no-test-ran).
- **New problems.** "Those errors were already there" is easy to say. **Compare** (Last turn or Branch) runs the repo's type checker and linters on the old code and on your files, each in a throwaway copy, carries the old line numbers through the diff and splits what they report: "3 new problems · 2 fixed · 41 already there", the new ones by file as `path:line` with the message, and **Tell the agent**. The tools are the trusted `problems` commands in `.faro/config.json`, or what the repo sets up: `tsc` for a `tsconfig.json`, ESLint on the changed files, ruff, mypy, pyright, `go vet`, `cargo check`. A tool that can't run on one side claims nothing ("Couldn't compare"). See [New problems](#new-problems).
- **Does it start?** Tests can pass while the app no longer comes up. **Start it** runs the app's start command (`boot` in the trusted `.faro/config.json`, else the `dev` or `start` script, or Django's `runserver`) from a throwaway copy on a free port, with the files `worktree.copyFiles` lists, waits for its address, asks it for up to three pages on this computer, and stops it with everything it started. "Starts", "Starts, but the page fails" or "Doesn't start", with the lines that look like errors; when it doesn't, the same at the branch's base says "It started before this change" or "It didn't start before either". See [Does it start?](#does-it-start).
- **Build size.** Agents add a library for one function and the app gets heavier without anyone deciding it. **Compare builds** builds the old code and your files, each in a throwaway copy (`size` in the trusted `.faro/config.json`, else the `build` script and the folders its framework writes: `dist`, `.next/static`, `build/static`…), pairs the files across hashed names (`app.3f2a1b.js` with `app.9c0d2e.js`) and compares them gzipped, as a browser downloads them: "+42 KB gzipped (+3 %): a new chunk vendor-chart.js 61 KB, app.js +38 KB", a bar per kind, the build times, and **Tell the agent**. Source maps and server-only output don't count. See [Build size](#build-size).
- **Faster or slower.** "It feels slower" is hard to settle when the numbers move on every run. **Compare** (Last turn or Branch) runs the repo's benchmarks (`bench` in the trusted `.faro/config.json`, else Go's `-bench`, criterion, pytest-benchmark, `vitest bench` or a `bench` script, found in the repo) on the old code and on your files, each in a throwaway copy, in rounds of old, new, new, old, so a computer that slows down mid-run slows both sides alike. Each benchmark gets its median on each side and a 95 % interval for the change, and is called slower or faster only when the whole interval is past 5 % (`bench.minChange`). Runs that vary too much say "Too noisy to say" instead of guessing. The slower ones come first, with **Tell the agent**. A command whose output Faro can't read is timed as a whole. See [Faster or slower](#faster-or-slower).
- **Tests for this change.** Agents spend much of a turn re-running the whole suite. Faro reads the repo's imports (TypeScript and JavaScript with `tsconfig` paths and `#` imports, Python, Go; no model) and walks back from the changed files to the test files that reach them: "4 test files reach this change", each with its chain (`tests/a.test.ts → src/x.ts → src/changed.ts`), and the command that runs just those for the runner it found (vitest, jest, mocha, `node --test`, pytest, `go test`). **Run these** runs it once in a copy; **Tell the agent** sends the list. A changed config, lockfile or shared test helper says "Run everything" with the reason. Agents get **`faro_affected`** to ask the same while they work, and run the project check once before they finish. See [Tests for this change](#tests-for-this-change).
- **Reading order.** The Changes tab lists the files to read first, then the rest, with tests and generated files folded away, and a risk dot per file. All of it comes from paths and line counts. Changes that arrive while you read wait behind a dot ("2 new changes · Show") instead of reordering the list. A viewed mark is tied to the file's content: a file that changed since you marked it counts as unviewed again. A **Not looked at closely** list names what was folded and never opened, and what you marked viewed without opening its diff.
- **A guided review.** **Start** has a reviewer from another vendor read the branch's diff, as a read-only background helper. It answers with a tour of up to eight stops, each with a risk and "Go deeper", findings sorted by severity and confidence, and the order to read the files in. A finding is **To address**, then **Fixing** once you send it (queued for the end of the turn while the thread works), then **Fixed** with the commit it landed in, or **Not valid**, which stays out of the next review of that branch. It costs a turn on that vendor's subscription and only you start it.
- **Look after this PR.** In the Pull request section each failing check and each unresolved review comment has its own **Fix**, and **Fix all** sends them as one message; while the thread works, a Fix waits for the end of its turn. **Look after this PR** is a switch per PR, off until you turn it on. Faro then looks every couple of minutes and, for CI finishing, a review landing and a timer (every 15, 30, 60 or 120 minutes), does what you set: **React** wakes the thread (or queues the fix behind its turn), **As context** keeps the event for its next turn, **Ignore** only updates the tab. The starting choices are React for CI, React for reviews and As context for the timer. Good news never wakes anyone. CI fixes stop after 3 (the setting called Watch until green) and push "PR #13 is still red". A thread that finished its turn says what it waits on: "Waiting for checks on #13", "Waiting for you", "Ready to merge".
  - **Merge** squash-merges, with a second tap, only when the PR is open, not a draft, without conflicts, with no failing or running check, and with nothing held: no skipped test, secret, hidden characters or lookalike package left undecided.
  - **Merge when ready** and **Archive on merge** are two more switches per PR, both off. The first merges when every check has passed, no comment is open and the review is approved or not required; the second archives the thread a minute after the merge, with Undo, since Paseo can't unarchive.
- **Approve for me.** For a thread you turn it on for (a switch in the Overview panel, only while Settings → Review and approvals allows it), Faro answers routine permission requests. What the request itself settles is decided with no model: a command that only reads is allowed, one that can't be undone is blocked, an edit inside the project is allowed, and a plan, a question, an edit outside the project or a secrets file is yours. Any other command goes to the decision model you set in Routing (Gemini Decision 1), which sees the command with secrets masked, has 3 seconds to answer and approves, blocks or leaves it to you; unsure or silent, it leaves it to you with its note on the card. With no decision model set, only what the rules settle is decided. Every decision is logged in the thread with a tick or a stop, a risk word and the reason, and three blocks in a row pause it. Off by default, twice.

### Before and after, with pins

With `preview` in the repo's trusted `.faro/config.json`, a UI turn gets a screenshot when it starts and one when it ends, shown as one card with Approve and Reject. **Mark up** lets you say what should change on the pictures themselves.

- **Pins.** Tap a frame to drop a numbered pin, or drag to frame an area, and write what should change there. Drag a pin to move it. On the web the arrow keys nudge the selected pin, Delete removes it and Esc steps back one level (Enter saves a note, Esc drops the pin you were placing). A removed pin can be undone, and **Pin the middle** drops one at the centre. A card holds up to 24 pins, each note up to 500 characters. A pin is a position on the picture, not on the box it sits in, so it means the same on a phone, a wide window and the PNG the agent receives.
- **Send now** sends your message with the marked frames attached, each pin's number drawn on the picture and each note in the text. **With my next message** adds them as a chip instead. A card in the thread keeps the marked frames, with a viewer.
- **Live page** takes a fresh screenshot of the running page, a third frame to pin on. It uses the same `preview` command.
- Pins live on the agent, so a phone and a desktop show the same ones. Faro draws the numbers into the PNG itself, with no image library; for an image it can't read it sends the plain picture and describes the pins in words.

### Project memory

Each finished turn leaves a line on the host: what it was asked, what it found (its recap) and the files it touched, kept in `~/.paseo/faro-memory.jsonl` with secrets masked, the newest 5,000 (up to 4 MB). A council's decision goes in too, with its ADR when you save one. Nothing reads it with a model: search is BM25 over the words, on the host, in a few milliseconds.

- **Agents recall it.** The lead and its threads get `faro_recall` (search this project's earlier threads, notes and decisions; `everywhere` searches every project) and `faro_note` (leave a finding for the next agent: a trap, a decision and why; ten per thread). The tool says that what it returns may be out of date and should be checked against the code.
- **You recall it.** **Recall** in the Command Center, or `/recall <words>` in a workspace, searches the same memory: each hit with its thread, date and files, the words that matched in bold, and Forget. You can add a note there yourself.
- **Said more than once.** When you correct agents the same way in two different threads ("don't use any in TypeScript", "no, use pnpm"), Recall offers the rule for CREW.md: it opens Mission's CREW.md sheet with the line filled in, and you press Save. Nothing is written to CREW.md without you.

Settings → Agents & Alerts → **Project memory**: Remember finished turns (on), what's remembered for this project, and **Forget this project's memory**. Off, nothing more is recorded and new agents get no memory tools. See [Memory, kept and recalled](#memory-kept-and-recalled).

### Why is this line here?

Months later someone reads a line an agent wrote and asks why. git blame names a commit; Faro also remembers which thread made it.

- **Each commit a turn makes is recorded** on the host when the turn ends: the thread, its model, the kind of work and what it was asked (secrets masked), with the commit's patch-id, so a rebased or cherry-picked copy is still found. `~/.paseo/faro-provenance.jsonl`, the newest 20,000. Nothing in your repository changes.
- **Agents ask** with `faro_why` and a file and line: the commit, the thread and model that made it, what it was asked and what that turn found (from [project memory](#project-memory)); without a line, the file's last five commits.
- **You ask** with `/why src/api/session.ts:42`, or read it under each commit in the Overview ("by Parser tests · Opus"; a tap opens the thread). When two threads worked in one folder at once it says "maybe by", since it can't tell which.

Settings → Agents & Alerts → **Provenance**: **Record which thread made each commit** (on) and **Write a git note on each commit** (off), a short note under `refs/notes/faro` too, which `git log --notes=faro` shows. Notes stay local: Faro never pushes them. See [Which thread made it](#which-thread-made-it).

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

**Queue**, next to Tools in a chat, parks up to three follow-ups while the agent works. When a turn ends without a question or a failure, the first one goes; queued while the agent sits idle, it goes at once. Rows move up and down and load back into the composer. A question, a failure or a stopped turn pauses the queue until you resume it or move the next message into the composer. While messages wait, a pill above the composer shows the first, "Queued 1 of 3 · Then bump the version…", with **Edit** (back into the box) and **Remove from the queue**; a paused queue reads "Queue paused" and offers **Resume the queue**.

**Around the composer:**

- **Steer now** and **Interrupt and send**, in Tools under "While it works" once you've written a message. A steer joins at the agent's next step; an interrupt stops the turn and starts on your message. A steer made through Faro waits 3 seconds (Settings → Composer, 0 to 10) in a pill above the composer with **Send now**, **Edit** and **Cancel**. Two messages in one window go as one, and an interrupt goes at once. The wait lives on the agent, so every device sees it and closing the window can't lose it. A "Steered" or "Interrupted" line marks where the message landed. Paseo's own Send already steers, so a message sent from it is left as it is, with no hold and no mark. See [Steer and the hold](#steer-and-the-hold).
- **Side chat.** `/btw <question>`, **Ask on the side** in the Command Center or the Side chat row in Tools opens a panel beside the chat. A cheap read-only helper reads the end of the thread and answers in plain words; the agent keeps working and isn't touched. Answers arrive whole, not streamed. **Add to chat** attaches one to your next message, **Copy** copies it. Esc in the box clears the answers and archives the helper at once; closing the panel does the same after a minute, in case it was a tab switch; an idle helper goes after 15 minutes. It costs one small model turn per question. See [Side chat and Is this right?](#side-chat-and-is-this-right).
- **Is this right?**, a tab in the same panel: pick or paste one sentence of the last answer and a model from another vendor says **Right**, **Partly** or **Wrong**, with its evidence. **Ask it to fix this** sends the verdict to the agent.
- **Run.** When an answer has shell code blocks, a card under it lists the commands (at most six), each shown in full with what it does. **Run** starts one in a terminal in the agent's folder, where Paseo shows it, and brings the last lines of output and the exit code back to the card. Nothing runs until you tap, and a command that can't be undone needs a press and hold. See [Run](#run).
- **The activity capsule**, a pill above the composer: "2 helpers · 1 terminal". Its popover lists the helpers the agent started, the terminals (what they run, a port when they print one, the last lines, **Stop**) and the shells it left running (**Stop**).
- **The next prompt.** The agent's `Next:` line waits above the composer as a pill; one tap puts it in the box, in your voice ("I'll run the migration" becomes "Go ahead and run the migration").
- **Notes ride along.** A side-chat answer, or a set of pins, goes with your next message as a chip above the composer. Paseo draws the chip with a remove button and keeps it until you send. The **+** menu can add another thread's result the same way (its recap: what it said and what it suggests next).
- **After you answer, open the next one.** Off by default. After an answer from a card, Faro opens the next agent that waits on you, in the toast's few seconds, with **Stay here**.

### Turns, cost and undo

What a turn costs and leaves behind. Nothing here calls a model, and nothing runs unless you tap it.

- **Cost under each answer**: tokens, price when the provider reports one ("≈" inside a subscription, since the plan covers it) and speed. By default it is a small coin that opens when you point at it; Settings → Transcript and cost shows it always or never. Councils, arenas and critics draw their own cards and get no line.
- **A budget on a mission.** Set on the contract, in millions of tokens or dollars. At 80 % a card and a push ask: **Keep going**, **Add 50 %** or **Stop now**. At 100 % the mission reads stopped, threads that are mid-turn are told once to wrap up, idle ones are left alone, and the follow-up queue holds. It is checked when a turn ends, so one long turn can run past it. A dollar budget on a model that reports no price can't be checked, and the card says so once.
- **Restore and Branch from here.** The Overview panel keeps the last ten turns of the main agent, each with what you asked. **Restore files** puts the tracked files back as they were before that turn (what is there now is kept as a stash), hands your prompt back to the composer and offers **Undo** for 7 seconds. A restore that would move commits, or that another agent in the folder could feel, asks for a second tap. **Branch** starts a new thread on its own worktree from before that turn, with a note on what was asked, and runs no turn. Untracked files aren't restored. It needs Turn guard on, and `/branch` branches from the last turn or the number the panel shows.
- **Hand off to a fresh thread**, `/handoff` or the Command Center. The sheet opens with what Faro can read without a model: the thread's first request, what is done, what comes next and the files it changed. You edit it, pick the model, and only then does the new thread start, with a card showing the same note. The old thread stays. It's the same idea as Restart fresh, with a note you check first.
- **Transcript density**: **Everything** (the default), **Hide passing steps** (steps that passed leave the chat; failures and anything still running stay) or **Zen** (also finished thinking). Approvals live outside the transcript and always show.
- **A line when the model changes**: a hand-off after a quota limit or an outage, the handoff sheet, the composer's model control and the guard's escalation each leave one in the chat: from, to, why, and what the new model reads again with a cold cache, in tokens and a share of its window.
- **A vendor that is down.** Claude Code and Codex retry inside their own CLI, so Faro sees the failure after they gave up ("overloaded", "not answering"). With **When a vendor is down** on **Off**, the default, a card offers **Retry now** and **Continue on another model** and nothing runs on its own. On **Retry**, Faro waits 10, 20, 40, 80, 160 and 320 seconds, sends "continue" each time ("Anthropic overloaded · try 3 of 6" shows on the row), and after the sixth failure asks you. On **Hand off**, it continues on another vendor at once, as a quota limit does. A retry never runs if you wrote something since, and a completed turn clears it.

### Where the time went

A turn took twelve minutes. Faro reads its timeline (each step has a time) and says where they went, with no model.

- **The lead's last turn**, in the Overview: a thin bar and the minutes for **Running checks**, **Other commands**, **Reading**, **Editing**, **Web**, **Subagents**, **Waiting for you** (from a permission request to your answer) and **Thinking and writing** (the rest). Calls that ran side by side count once.
- **Time sinks**, at most three and only when they're real: "Ran the tests 6 times (4 min of 12)", "Read src/big.ts 5 times", "The same command 4 times: npm run build", "Waited 3 min for your answer", "One command took 5 min".
- **Per project**, in Settings → Insights & Cleanup: the share of each kind over the last turns, and at most one suggestion when the numbers clearly support it ("Agents here spend 41 % of their time running a 2-minute check, 5 times a turn. A quicker `check` for agents, with this one as `fullCheck`, would save about 6 min a turn."). **Forget** clears a project.

Kept on the host (`~/.paseo/faro-profile.json`, the last 200 turns of each project) and on the agent; **Show where a turn's time went** turns it off. A turn under 30 seconds has no profile. See [Time per turn](#time-per-turn).

### Accounts and credits

Paseo has no call that ties a usage report to a login, and Faro never reads a credential, so an account is something you name. Settings → Routing → **Accounts and credits** lists the other logins Faro finds on this host (a provider that shares a plan with another, such as `claude-work` beside `claude`), and **Use as an account** adds one with a name (Personal, Work, Team, Backup or API credits) and what it draws on: a plan or paid credits. Names and provider ids are all that is stored.

- **On a quota limit** the card offers, in this order, your other account of the same vendor (the same model, the one with the most quota left), then another vendor, then waiting for the reset, and paid credits last. An account that is empty, signed out or missing from the host is never offered.
- **Other accounts first** is **Ask me** (a button on the card), **On their own** (the thread moves by itself) or **Never**. Council seats, arena candidates and pinned threads never move on their own.
- **Paid credits** are **Ask first** (the default: the card asks "This spends money" and needs a second tap), **Never**, or **Allowed**, which lets an unattended hand-off use them as a last resort, only with **Hand off on quota** on. A hand-off onto a model that bills extra credits (Fable, Astra, a per-token lane) follows the same rule, and is refused whoever taps when the setting is Never. Faro shows the balance a source reports and prices nothing itself.
- The quota dock has a line per account.

### Smaller things

- **Project check.** Faro finds the command that says "done" in each project: `check` in `.faro/config.json` or `.faro/check` (once trusted), then `package.json` scripts, Makefile, justfile, cargo, go, Flutter, Gradle, Maven, Composer, .NET, pytest. Watch modes are avoided. With Faro discipline on, every agent that works in the project gets it in its instructions (not council seats, plain chats or explore tasks). No model call.
- **Turn guard.** Quiet cards when an agent edits the same files three turns running with the same red check (Attack the premise, Stop and rethink, Rewind), when a delegated thread comes back BLOCKED or with concerns, or fails twice (Escalate opens a new thread on a stronger tier, steered away from that vendor, with the task, the last answer and the diff stat), and when two agents in one folder edit the same files within 30 minutes (Coordinate).
- **Recent logs.** Settings → Insights shows Faro's last log lines on the daemon, tagged by area, without SSH.
- **Faro discipline.** Short working rules appended to every agent: smallest change, pick the check first, prototype when an experiment can decide, fix root causes, verify before claiming, tag claims (measured) / (inferred) / (guess), end with `Next:`. Plain chats and quick or explore tasks get a two-line version. On by default.
- **Restart fresh.** A long chat writes its own progress file (`.faro/progress-<id>.md`), then a new agent with an empty context continues from it, on the same model, mode and effort, told which commit and files it started from. `/restart`, or the button on the context meter past 75 %. `/handoff` is the same idea with a note you check first (see [Turns, cost and undo](#turns-cost-and-undo)).
- **Check only.** The Overview panel runs the project check on the host and shows the output; a failure goes to the agent in one tap.
- **Sounds.** Off until you turn on **Chime** under Alerts (this device). Then two sounds play when something that isn't passive arrives while Paseo isn't focused: Chime or Knock when an agent needs you, Bell or Drop when one finishes, each with a Play button in Settings → Agents & Alerts → Sounds. They follow each project's levels (with Quiet on, only urgent and critical). They stay quiet at night and during a timed mute (1 hour, 2 hours, until 8:00), and at most one plays per 12 seconds. With **Also while Paseo has focus** on they play for other threads while you work, still quiet for the one you're in.
- **Español.** Settings → Appearance → Language switches Faro's own screens, cards and pushes to Spanish. What agents write is never translated.
- **Faro layout.** Off until you tap it: Settings → Appearance → **Faro layout** changes Paseo's own settings (theme and fonts, a 700 px reading column, collapsed tool turns, Home and Mission Control first in the sidebar). Your layout is saved first; **Restore** puts it back.
- **Profile tags.** Words in a Paseo profile's notes that Faro reads: `[faro:default]` is the profile new chats start with, `[faro:captain]` the Captain's, `[faro:hidden]` (or `[subagent]`) keeps a profile out of the pickers. Untagged, the first profile is the default and the Captain is routed.
- **Copy summary.** Council and Arena cards copy their result as Markdown, and show how heavy the run was.
- **Council actions.** Decide without a stuck member, then Implement, Send to captain or Save as ADR (`docs/adr/`).
- **Presets.** Save a Home setup (mode, models, council size, lens pack, quick round, toggles) and restore it in one tap.
- **Pace alerts and routing log.** A push when a quota will run dry before it resets; settings list the last routing picks and why.
- <a id="quota-limits"></a>**Quota limits.** When a turn hits a usage limit, a card offers **Continue on** another vendor's model, **Resume now** and, while a timer is armed, **Don't auto-resume**, and a push says so at its level, like a failure. With **Resume after quota reset** on and a known reset time, Faro sends "continue" a minute after the reset. **Hand off on quota** can move the work to another vendor at once. With other accounts named, the card offers your other account of the same vendor first, and paid credits come last and ask first. See [Accounts and credits](#accounts-and-credits).
- **Unverified badge.** A quiet mark on answers that claim done without a check.
- **Claude Code context.** Claude sessions compact at 400K tokens and cap single reads at 10K, so long sessions stay useful. Haiku sessions compact at 90K at most: past 100K prompt tokens Haiku 5.5 bills the whole request at five times the price.
- **Full access by default.** Off unless you turn it on. Then new agents skip permission prompts unless you picked a mode (Claude's Always Ask counts as none, since Paseo sends it by default). Judges, council seats and critics always start in a mode that asks before edits and commands (Claude's Always Ask, OpenCode's Plan; Codex has no read-only mode in Paseo, so they get Auto, which keeps writes inside the folder).
- **Auto-archive.** Off unless you turn it on: plain-folder workspaces idle for 3 days are archived. Delegated threads and council members quiet for 12 hours are archived either way. Never worktrees, never pinned, never deleted.
- **Next agent.** `Ctrl+Shift+.` or `/next` opens the next agent waiting on you; `Ctrl+Shift+,` the next unread one.
- **Auto-Run.** In the Overview panel, **Auto-Run plan** works through `.faro/plan.md` with no model in the control loop: a fresh agent for each open `- [ ]` task, the project check as the gate, a commit and a ticked `[x]` for each pass. A failing task gets a new agent with the failure (2 retries by default), then the run pauses and pushes. A `[HUMAN]` line pauses it for you. It needs a check the repo trusts or you allowed, and refuses to start on uncommitted changes outside `.faro/`, since it commits. With **Critic before Auto-Run** on, a reviewer from another vendor reads the plan first (see [Contracts and questions](#contracts-and-questions)).
- **Worktrees ready to run.** With `worktree` in the repo's trusted `.faro/config.json`, a new worktree gets the files it lists (`.env.local`…, up to 5 MB each, never over an existing file), with `"ports": true` its own block of ten ports as `FARO_PORT` / `PORT` for every agent and terminal in it, a setup command in the background, and a teardown when it's archived.
- **Scheduled agents.** Settings → Schedules: days, time in your zone, folder, prompt, kind. Each run gets its own worktree and a model routed for its kind, and is told to commit on its branch and never push. No change: archived quietly. Changes: checked and listed in the digest, with what's still uncommitted.
- **Event hooks.** `.faro/config.json` can run a command on `onTurnAfter`, `onVerifyFail` (from Verify), `onCouncilDone`, `onArenaDone` and `onLimit` (with `FARO_EVENT` and friends in the environment), and post a JSON note to a webhook; Discord webhooks work as they are. Settings has a webhook for every repo.
- **Before / after.** With `preview` in `.faro/config.json`, UI turns get a screenshot when they start and when they end, shown in the chat as one card with Approve and Reject (which sends your note back). **Mark up** pins notes on a frame and sends them with the picture: see [Before and after, with pins](#before-and-after-with-pins).
- **Where the turns go.** Settings → Insights splits agent turns and minutes by project and flow (chat, captain, delegated, critic, council, arena, Auto-Run, schedule). A soft **turn budget** pushes once when an agent passes it.

### Themes

![Themes](docs/screenshots/themes.jpg)

Sixteen themes, each in light and dark. Fifteen carry a painting behind frosted glass: **Silk** (silk ribbons, pastel and midnight), **Sunset** (Mediterranean bay), **Lavender** (lavender fields), **Matcha** (alpine valley in mist), **Dune** (desert dunes at dawn), **Sakura** (cherry blossom in watercolour), **Ink** (ink-wash mountains, red sun), **Glacier** (a glacier in soft light), **Aurora** (fjord under the northern lights), **Ember** (dunes at dusk, lo-fi), **Pixel** (pixel-art lighthouse, green phosphor), **Tide** (night sea under the moon), **Nebula** (violet nebula), **Prism** (iridescent glass ribbon) and **Beacon** (a lighthouse beam at night). **Graphite** is plain. Settings → Appearance picks the painting and **Dark** flips it; Home's theme dock has a dot per painting.

- **Dots**, the default background on the web and desktop apps: the painting redrawn as a halftone of dots, swept by a beam that turns from the sidebar's logo, with the dots near the pointer lifting. **Painting** (the painting itself under glass), **Color fields** (soft colour fields drawn from it) and **Plain** are the other choices. A Faro set to Painting before 1.12 moved to Dots once; Fields and Plain stayed.
- **Dim** darkens the backdrop so text stays calm, **Fine screen** adds a screen of dots over a painting or the colour fields, **Film grain** and **Glass** (Clear, Frosted or Solid) set how much shows through the sidebar, and you can use your own image.
- **Effects** are Auto, Full or Lite. Lite drops blur, grain and looping motion, and Auto picks it on a modest machine. **Motion** (Full, Calm or Reduced) is separate, per device and honoured by every screen: Calm keeps the fades and drops the loops, Reduced keeps only fades.
- **An intro** plays once a session when the app opens: "faro" rises out of a blur while a lamp turns behind it, in under two seconds. Any key, click or tap skips it, and with reduced motion it is one still frame. Settings → Appearance → **Lighthouse at launch** turns it off.
- Screens enter from a soft blur and paintings crossfade over a second. The reading column is 700 px and the Command Center 600 px.
- **Skeletons, not spinners.** While the Overview's changes, a file's diff, the project check or the files Trust would read are loading, rows shaped like them stand in, with a light running down them (still on Calm), and what replaces them fades in where they were.
- **Lighter motion.** Faro's spring is now a CSS curve (`linear()`), so presses, hovers and entrances land on it with no JavaScript per frame. On the web, entrances, the swarm's pings, waves and lanes, the skeleton's light and the clock's rolling digits run in CSS on the compositor. A working swarm's card went from about 50 frames of JavaScript a second to about 8.
- **Lists that glide.** When threads in a sidebar group, cards in a Mission lane or answers in the inbox change places, the others glide to their new spots instead of jumping (FLIP). A second move during the first carries on from where it is.
- **Layouts that morph.** Switching the sidebar's Group, Show or Previews, or Mission between Board, List, Tree and Graph, no longer redraws the screen at once: each thread and card on both sides moves and resizes into its new place, the ones that leave fade out quickly and the new ones fade in after them, in about half a second (View Transitions, in Chromium 111, Safari 18 and Firefox 144; elsewhere, and with Reduced motion, the change is instant).
- **Headers that stay.** In the sidebar a group's header (Today, Yesterday, a project) sticks to the top of the list while its threads scroll under it, turns frosted once it sticks, and is pushed away by the next group's header (scroll-state container queries, Chromium 133; elsewhere headers scroll with the list). Lite keeps the strip solid.
- **Effects that step aside.** On Auto, Faro also turns Lite while the machine works hard: after 6 seconds of serious processor pressure (a build, a test run, a local model) until it has been calm for 30 seconds, and on a laptop below 20 % that isn't charging. Settings → Appearance says why ("the processor is busy"). It reads the Compute Pressure API (Chromium 125) and the Battery API; nothing leaves the machine.
- **Icons that answer the pointer.** On buttons, chips and icon buttons: refresh turns, an arrow steps where it points, a bell tips, close turns a quarter, a spark pops. Leaving midway turns them back from where they are; reduced motion keeps them still.
- **Edges that say there is more.** On a phone the Captain's quick orders scroll sideways, and the row's edges fade only where there is more to see, following the scroll (scroll-driven animations, in Chromium 115 and Safari 26; elsewhere the right edge fades).

### Settings screen

![Settings](docs/screenshots/settings.jpg)

Under **Settings → Plugins → Faro**, in four tabs: Appearance, Agents & Alerts, Routing, Insights & Cleanup. **Export / Import** copies every setting as JSON to set up another host. Every option is listed in [docs/REFERENCE.md](docs/REFERENCE.md#settings).

**Agents & Alerts** opens with **Interruptions**: Quiet, Hold while I type or review, Send to phone, Pretend I'm away, and Don't ask about files a thread created. Under it, **Levels** sets where each kind of notice starts, and **Rules from your corrections** lists the levels and Always rules you made on cards, each with Remove.

![Interruptions, Levels and your rules](docs/screenshots/settings-interrupt.jpg)

Further down the same tab, in this order: **Long work** and **Questions** (see [Contracts and questions](#contracts-and-questions)); **Sounds**, **Status companion**, **Motion** and **Review** (the brake on new work); **Mission Control**; **Composer** (how long a steer waits, whether answers offer Run, whether answering opens the next agent); **Transcript and cost**; the workbench settings (subagent checks, Auto-Run retries, CI fixes for a PR, editor, before/after, turn budget, webhook); **Review and approvals** (evidence and Approve for me); schedules; the DOM bridge; and folders. **Routing** adds **Accounts and credits** and **Outages and model changes**. Sounds, the status companion, motion, the brake and Mission Control are per device; the rest are per host.

---

## Flows

Every path Faro takes, as the code runs it. Numbers are the defaults; the setting that changes one is named next to it. Nothing in these flows calls a model unless it says so.

| Group | Flows |
|---|---|
| **Starting work** | [From Home to a running agent](#from-home-to-a-running-agent) · [What every agent gets](#what-every-agent-gets) · [Picking a model](#picking-a-model) · [What worked for you](#what-worked-for-you) |
| **In the composer** | [Steer and the hold](#steer-and-the-hold) · [Side chat and Is this right?](#side-chat-and-is-this-right) · [Run](#run) |
| **Many agents** | [Delegation](#delegation) · [Checked subagent results](#checked-subagent-results) · [File claims](#file-claims) · [Collision radar](#collision-radar) · [Breaks together](#breaks-together) · [Council rounds](#council-rounds) · [Arena, start to keep](#arena-start-to-keep) · [Swarm, plan to land](#swarm-plan-to-land) · [The Captain](#the-captain) · [Auto-Run](#auto-run) · [Linked tasks](#linked-tasks) · [CREW.md and trust](#crewmd-and-trust) · [Memory, kept and recalled](#memory-kept-and-recalled) · [Which thread made it](#which-thread-made-it) |
| **Long work** | [Contract and drift](#contract-and-drift) · [Critic before Auto-Run](#critic-before-auto-run) · [Question defaults](#question-defaults) |
| **When a turn ends** | [Turn start](#turn-start) · [After every turn](#after-every-turn) · [The finish push](#the-finish-push) · [Calm pushes](#calm-pushes) · [Reading an answer](#reading-an-answer) · [Quota limit](#quota-limit) · [A vendor that is down](#a-vendor-that-is-down) · [Follow-up queue](#follow-up-queue) |
| **Turns and cost** | [Mission budget](#mission-budget) · [Restore and Branch](#restore-and-branch) · [Handoff sheet](#handoff-sheet) · [Time per turn](#time-per-turn) |
| **Getting your attention** | [What needs you](#what-needs-you) · [How loud a notice is](#how-loud-a-notice-is) · [Who gets pinged](#who-gets-pinged) · [Hold while busy](#hold-while-busy) · [Where a push goes](#where-a-push-goes) · [The digest](#the-digest) · [Peek](#peek) · [The status button](#the-status-button) · [Review load](#review-load) |
| **Answering** | [Answering a permission](#answering-a-permission) · [The third leg](#the-third-leg) · [What it runs](#what-it-runs) · [Always rules](#always-rules) · [Files a thread made](#files-a-thread-made) · [Snooze](#snooze-and-wake) |
| **Shipping** | [Repo trust](#repo-trust) · [The project check](#the-project-check) · [Tests for this change](#tests-for-this-change) · [Verify and Commit](#verify-and-commit) · [Evidence under an answer](#evidence-under-an-answer) · [Proof lab](#proof-lab) · [Do the tests bite?](#do-the-tests-bite) · [Lines no test ran](#lines-no-test-ran) · [New problems](#new-problems) · [Does it start?](#does-it-start) · [Build size](#build-size) · [Faster or slower](#faster-or-slower) · [Safety checks](#safety-checks) · [Data at risk](#data-at-risk) · [Callers not updated](#callers-not-updated) · [Handle with care](#handle-with-care) · [Breaking for clients](#breaking-for-clients) · [House checks](#house-checks) · [Written twice](#written-twice) · [Settings the change needs](#settings-the-change-needs) · [Split into a stack](#split-into-a-stack) · [Guided review](#guided-review) · [Approve for me](#approve-for-me) · [Turn guard and Rewind](#turn-guard-and-rewind) · [Restart fresh](#restart-fresh) · [Look after this PR](#look-after-this-pr) · [Checked by Faro](#checked-by-faro) · [Pins](#pins) · [Worktree setup](#worktree-setup) · [Scheduled agents](#scheduled-agents) · [Someday and spare quota](#someday-and-spare-quota) · [Hand back](#hand-back) |
| **Look** | [Effects on Auto](#effects-on-auto) |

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
    L --> Q["Quota from the daemon's usage read: kept a minute;<br/>up to 15 min old it answers at once and a new read runs behind it"]:::quiet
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
| Your record with this model for this kind of task (six turns or more) | up to ±2 |

The strategy shifts the tier a kind wants: quality one up, saver one down, Escalate one up. Effort by kind: plan high, build medium, debug high, review high, ui high, explore low, quick low; saver puts low and medium first, quality high and xhigh.

#### What worked for you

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

### In the composer

#### Steer and the hold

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

#### Side chat and Is this right?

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

#### Run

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

#### Collision radar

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

#### Breaks together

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

#### Swarm, plan to land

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

#### The Captain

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

#### Linked tasks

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

#### CREW.md and trust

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

#### Memory, kept and recalled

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

#### Which thread made it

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

### Long work

#### Contract and drift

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

#### Critic before Auto-Run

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

#### Question defaults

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

### When a turn ends

#### Turn start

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
    D -->|yes| G["Look up the reset time, your other accounts,<br/>another vendor's lane, and a Usage Auto Resume plugin"]:::faro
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

#### A vendor that is down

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

### Turns and cost

#### Mission budget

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

#### Restore and Branch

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

#### Handoff sheet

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

#### Time per turn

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

#### Peek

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

#### The status button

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

#### Review load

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

#### The third leg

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

#### Tests for this change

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

#### Evidence under an answer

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

#### Proof lab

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

#### Do the tests bite?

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

#### Lines no test ran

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

#### New problems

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

#### Does it start?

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

#### Build size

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

#### Faster or slower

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

#### Safety checks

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

#### Data at risk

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

#### Callers not updated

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

#### Handle with care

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

#### Breaking for clients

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

#### House checks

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

#### Written twice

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

#### Settings the change needs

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

#### Split into a stack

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

#### Guided review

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

#### Approve for me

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

#### Look after this PR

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

#### Checked by Faro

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

#### Pins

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

#### Someday and spare quota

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

### Look

#### Effects on Auto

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

---

## Install

On the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.19.0
```

Or from a checkout, `paseo plugin install /absolute/path/to/paseo-faro`. Either way there is nothing to install with npm: the repository carries Faro already built, one file for the app and one for the daemon, with uFuzzy (search) in the app's and Shiki (code colours) in the daemon's. To update, install the new tag (or check it out) and `paseo plugin reload faro`.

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

On each device, not each host: **Sounds** (Chime, Knock or Off when it needs you; Bell, Drop or Off when it finishes; and a timed mute), **Also while Paseo has focus** (off), **Status companion** (When needed), **Motion** (Full), **Hold the list while you read** (on), **Offer to hold new tasks** (600 lines), and under Mission Control **A line on each card** (Live), **Look on hover** (on) and **Blocked first** (on). The **Chime** switch under Alerts is also per device, and sounds need it on.

Under Long work, **Mission contract** decides whether Home's handshake starts on (Never, Always, or Over 30 min for a long brief), and **Check milestones with another vendor** and **Stop when it drifts** set the contract sheet's two toggles when it opens.

Per repo, once you trust it in the Overview panel, `.faro/config.json` can set `check`, `fullCheck`, `rules` (added to the instructions of agents working there, up to 20), `route` (`overrides`, `workhorses`), `snippets` for Tools, since 1.7 `worktree`, `hooks` and `preview`, since 1.15 `coverage` (`{ "command": "npx --no-install vitest run --coverage", "report": "coverage/lcov.info" }`, the report relative to the folder), and since 1.16 `problems` (up to four type checker or linter commands) and `boot` (`{ "command": "pnpm dev", "url": "http://localhost:$PORT/", "ready": "ready in", "seconds": 60, "paths": ["/", "/api/health"] }`, only `command` required, loopback addresses only), and since 1.17 `size` (`{ "command": "pnpm build", "dirs": ["dist"] }`) and `checks` (up to 20 `{ "name", "pattern", "paths", "exclude", "message", "flags" }`, a safe pattern of at most 200 characters), and since 1.18 `bench` (`{ "command": "pnpm bench", "rounds": 5, "minChange": 5 }`, only `command` required). Every field is optional; a malformed file is ignored.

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
| `/swarm <task>` | A bigger task, split and built by cheap models at once. |
| `/project <name>: <what to build>` | New folder with git and an agent. |
| `/council <decision>` | Several models debate a decision. |
| `/restart` | Save progress, continue in a fresh agent. |
| `/next` | Open the next agent waiting (`Ctrl+Shift+.`; next unread: `Ctrl+Shift+,`). |
| `/digest` | Push what waits on you now. |
| `/inbox` | Open the inbox. `/inbox process` starts Process mode. |
| `/mission` | Open Mission Control. |
| `/doctor` | Check the setup: CLIs, quotas, decider key, paintings, project check. |
| `/btw <question>` | Ask about this thread on the side. A cheap helper reads it and changes nothing. |
| `/contract <goal>` | Agree a mission contract before long work. |
| `/handoff` | Hand this thread to a fresh one, with a note you check first. |
| `/branch [turn]` | A new thread on its own worktree, from before a turn: the last one, or the number the Overview panel shows. |
| `/recall <words>` | Search what earlier threads of this project asked, found and decided. |
| `/someday <task>` | Keep a task for when there's spare quota, with this workspace's folder. Starts nothing. |
| `/why <path>[:line]` | Which thread made a line, what it was asked and what that turn found. |

Command Center: Home, Swarm, Arena, Council, New project, Recall, Inbox, Process inbox, Mission Control, Next agent waiting, Next unread agent, Overview, Restart fresh, Toggle light / dark, Faro settings, and in a chat Ask on the side, Is this right?, Mission contract and Hand off to a fresh thread.

In the inbox and Process mode, the first card takes keys: ⏎ answers, D denies, S snoozes, R replies, O opens, J and K move, Esc leaves. ⌘Z / Ctrl+Z undoes the last answer.

In Mission Control: ↑ ↓ (or J K) move through the cards, ← → change lane on the board, Space looks, ⏎ opens, Esc leaves, `/` searches. On a choices card on the web, A to H answer and Shift with a letter adds a note. In the sidebar, Tab lands on one row and the arrows, Home and End move.

---

## Architecture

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
| `agent.open.before` | [What every agent gets](#what-every-agent-gets), including question kinds, the mission note and [CREW.md](#crewmd-and-trust) |
| `agent.create.after` | thread cards, the start snapshot for [checked results](#checked-subagent-results), which agent a composer belongs to, who started whom for the Graph |
| `agent.turn.before` | [Turn start](#turn-start), the sidebar's glyph feed, an outage wait ended, a drift answered |
| `agent.turn.after` | [After every turn](#after-every-turn), [the finish push](#the-finish-push), [quota limit](#quota-limit), [a vendor that is down](#a-vendor-that-is-down), councils, arenas, restarts, schedules, [evidence](#evidence-under-an-answer), [Run](#run), [the budget](#mission-budget), [the ring of turns](#restore-and-branch), [linked tasks](#linked-tasks), [questions](#question-defaults) |
| `agent.permission.before` / `.after` | a mission's limits first ([Contract and drift](#contract-and-drift)), then [What needs you](#what-needs-you), [Always rules](#always-rules), [files a thread made](#files-a-thread-made), [Approve for me](#approve-for-me) |
| `agent.archive.after` | claims, snoozes and waits forgotten, arena candidates settled |
| `worktree.create.after` · `workspace.archive.after` | [Worktree setup](#worktree-setup) and teardown |
| `terminal.create.before` | the worktree's ports in every terminal |
| every 10 minutes | [the digest](#the-digest), wait reconciling, stuck council seats, pace alerts |
| every 5 seconds | [question defaults](#question-defaults) |
| every 15 seconds | outage retries armed again after a daemon restart |
| every minute | [scheduled agents](#scheduled-agents), PR snoozes, [Look after this PR](#look-after-this-pr) (each PR is read at most every 100 seconds) |

```
paseo-faro/
├─ paseo-plugin.json      manifest: id, name, Paseo >= 0.18
├─ OVERVIEW.md            the listing text shown in Paseo
├─ THIRD_PARTY_NOTICES.md the vendor marks (Lobe Icons, MIT)
├─ index.client.tsx       re-exports client/faro.bundle.js, what Paseo builds for the app
├─ index.server.ts        re-exports server/faro.bundle.js, what Paseo builds for the daemon
├─ client/
│  ├─ home.tsx            Home: four modes, Auto routing, recent agents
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
│  ├─ fleet.ts            provider catalogue, usage, agent tools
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
│  ├─ router.ts           the model router (pure)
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

About 126,000 lines of TypeScript, plus 37,000 lines of tests. Two libraries are bundled: uFuzzy into the app, Shiki into the daemon; React, React Native and zod come from Paseo.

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

---

## Development

```bash
npm install          # esbuild, Shiki, uFuzzy and the types
npm run build        # client/faro.bundle.js and server/faro.bundle.js, from client/main.tsx and server/main.ts
npm run typecheck
npm test             # 116 suites with node --test, against the TypeScript sources
```

Paseo builds a plugin from its folder every time the daemon starts or reloads it, and it checks every import of every file on the way: with Faro's ~600 files that took 27 s on Windows. So Faro ships prebuilt. `index.client.tsx` and `index.server.ts` only re-export the two bundles, and Paseo's check sees a handful of imports. `scripts/build.mjs` uses Paseo's own esbuild version and settings. The bundles are committed, and `tests/bundle.test.mjs` fails when one doesn't match the source, so run `npm run build` after every change.

Point a daemon at your checkout and reload after edits:

```bash
paseo plugin install /absolute/path/to/paseo-faro
npm run build -- --watch   # rebuilds on every save
paseo plugin reload faro
```

The theme table, `client/themes-data.ts`, is generated: change `scripts/gen_themes.py` and run `python scripts/gen_themes.py client/themes-data.ts`.

Client rules that keep it working on phones: React Native primitives only, every colour from the theme, DOM code only in `client/web.ts` behind `Platform.OS === "web"`.

---

## Privacy

- Recaps, choices, the unverified check, the project check and the digest run locally with no model call. So do levels, What it runs and the plain-words snooze times, and so do evidence under an answer, hard checks, the reading order of changes, the peek, the review load and the stall line.
- Some features start a model on purpose, only from your tap or your setting, and say so where you start them: the **side chat** and **Is this right?** (the end of the thread, up to 7,000 characters, and the claim, to a read-only helper; Is this right? picks another vendor when one has quota), the **guided review** (the branch's diff, to a reviewer of another vendor), **Critic** and **Critic before Auto-Run** (the plan), a contract's **planner** and **checker** (the goal and the repo, and one milestone's diff). They go to your own providers, through Paseo, with secrets masked where Faro builds the text.
- Your level and Always rules live in Faro's host settings. A rule never holds a secret: tokens and passwords are masked before the rule is shown or saved.
- By default nothing leaves your machine because of Faro. If you set **Decision model** to Gemini Decision 1 (through OpenCode Go or Google), the start of an **unclear** task goes to it so it can name the task kind: at most ~800 characters of prose, with code blocks dropped and keys, tokens and credentials masked first. With **Allow Approve for me** on and the switch on for a thread, a command that its rules can't settle goes to the same model, as the command text with secrets masked, up to 600 characters, and nothing else.
- Repo trust (`~/.paseo/faro-trust.json`), the digest's last send and recent commands for Always counts (`~/.paseo/faro-state.json`), and checkpoints (dangling git objects in your repo, the last ten per thread pinned under `refs/faro/`) stay local. So does the event log behind the Graph (`~/.paseo/faro-events.jsonl`: who told whom what, secrets masked, trimmed to its newest lines at 1 MB).
- Notifications travel through Paseo's own relay and push service, like Paseo's built-in ones.
- The decision model's key comes from `GEMINI_API_KEY` / `GOOGLE_API_KEY` or `OPENCODE_API_KEY`, or else from OpenCode's own login file (`opencode/auth.json` under your data folder). Faro only reads it, only when that model is picked, and sends it only to that provider.
- The pull request, CI and issue features call the GitHub CLI (`gh`) on the host, with its own login. The webhook, when you set one, gets a short JSON note (event, title, a line of detail, folder) and nothing else, with keys and tokens masked.
- Drafts, unsent review notes and when you last looked at each thread live in this device's local storage; screenshots go to the repo's `.faro/shots/`. Faro adds its scratch files (`.faro/progress-*`, `.faro/shots/`, the ledger) to the repo's `.git/info/exclude`, which is never committed, so they stay out of `git status` and commits.
- **Dictation** on Home uses your browser's speech recognizer. In Chrome and Edge that sends the audio to the browser maker's speech service; Faro never sees the audio, only the text. The native app and Firefox have no dictation button.
- On desktop and web, Faro's fonts load from Google Fonts (`fonts.googleapis.com`), which sees your IP address and browser like any web font request.
- **What worked for you** (`~/.paseo/faro-track.json`) holds one line per turn that changed files: when, the provider and model, the kind of task and how it went. No text from the turn. The newest 4,000 from the last 180 days are kept.
- **Project memory** (`~/.paseo/faro-memory.jsonl`) holds what each finished turn asked and found, the files it touched, notes agents left and council decisions, with secrets masked; the newest 5,000, up to 4 MB. No model reads it. Agents of the same project (or, when they ask for `everywhere`, of any project on the host) can search it. Settings → Project memory turns it off or forgets a project.
- **Someday** (`~/.paseo/faro-someday.json`) keeps your tasks, their folders and their runs. With **Use quota that would expire** on (off by default), Faro starts a model by itself, on your own subscriptions, in a worktree, and never pushes.
- **Provenance** (`~/.paseo/faro-provenance.jsonl`) holds one line per commit a thread made: its hash and patch-id, the thread, model, kind and the ask with secrets masked; the newest 20,000. **Write a git note** (off by default) adds a ref to your repository, `refs/notes/faro`, that Faro never pushes.
- **Where the time went** (`~/.paseo/faro-profile.json`) keeps, per project, the last 200 turns' minutes per kind of work and their time sinks, with commands masked and shortened. No other text from the turns.
- **How long** (`~/.paseo/faro-eta.json`) keeps the last 40 turn durations per project folder, kind of work and model. No text from the turns.
- **Checked by Faro** goes into a pull request's description, so it leaves with the PR: file paths, branch names, the check's command and the reasons you gave for keeping a finding, secrets masked. Turn it off and Open PR sends the old prompt.
- **The proof lab** makes its throwaway copies under your temp folder (`faro-lab-*`), removes each when it's done and sweeps leftovers when the daemon starts. Its run log (per folder: when, the check's exit, a fingerprint of the files) is in `~/.paseo/faro-state.json`.
- **Lines no test ran** runs in the proof lab's kind of throwaway copy and keeps, per folder, only the last result (counts, file paths and line ranges) in Faro's state file. Nothing is sent anywhere.
- **New problems** and **Does it start?** run in the proof lab's kind of throwaway copy and keep, per folder, only the last result (counts, paths, line numbers and messages or error lines, secrets masked) in Faro's state file. Does it start? asks for pages on this computer only; the app it starts may reach the network as it does when you run it.
- **Tests for this change** keeps the import graph in memory and, per folder, the last Run these result (pass or fail, the files, the last lines, secrets masked) in Faro's state file.
- **Build size** keeps, per folder, the last comparison (file names, sizes, the build's last lines with secrets masked) in Faro's state file.
- **Faster or slower** keeps, per folder, the last comparison (benchmark names, timings, the command's last lines with secrets masked) in Faro's state file.
- **Written twice** keeps its index of the code in memory only, per commit, gone when the daemon restarts; the snippets it shows you and gives agents have secrets masked.
- **Settings the change needs** keeps nothing on disk. With **Look in your local .env for the names** on, it reads the names in your local `.env` files; each value is dropped as its line is read and is never kept, shown, logged or sent, and Checked by Faro says nothing about your `.env`.
- **Split into a stack** keeps, per folder, the last piece-by-piece check (with the check's last lines, secrets masked) in Faro's state file. It writes to your repository only when you confirm **Make the branches**: new local branches, one unsigned commit each, with no hook run.
- **House checks** keeps your review notes per repository (`~/.paseo/faro-house.jsonl`: the last 200 per repo and 4,000 in all, secrets masked) and the suggestions you answered. It writes `.faro/config.json` only on your tap.
- **Handle with care** keeps, per repository, counts for the files that broke often (no author, no email) in Faro's state file.
- **Check the registry**, only when you tap it on a new npm dependency, runs `npm view` and so sends that package name to npm's public registry. Nothing else in the safety checks uses the network.
- No telemetry and no accounts. **Insights** are counters kept on your machine (`~/.paseo/faro-insights.json`) and never sent. Apart from the fonts and the optional decision model, Faro makes no network call of its own.

---

## Known limits

- **Agent metadata after a reload.** Paseo 0.18's app caches agents without the metadata plugins store on them, so after a reload older agents can lose their recap line and choice buttons until they change again. Faro re-sends waits (permissions, plans, questions) each time the app opens, so Needs you stays right. Reported as [getpaseo/paseo#11250](https://github.com/getpaseo/paseo/issues/11250).
- **Unread and unarchive.** Paseo 0.18's plugin API can't clear an agent's unread state or unarchive it. **Mark all read** keeps Faro's own marks on this device (Paseo's dot clears when you open the agent), and **Undo** works by waiting 5 s before archiving.
- **Desktop toasts** need the app to have been active in the last 3 minutes; otherwise Paseo sends the push to your phone instead.
- **Files a thread made** are remembered while the daemon runs. After a daemon restart Faro asks again about files a thread created before it.
- **When I'm back** ends only on a desktop or web window; phones don't report presence.
- **The collision radar** keeps "since when" in memory, so a daemon restart starts the clock again. Its throwaway commits are unreachable objects in your repo that git's normal garbage collection removes. It sees text conflicts only.
- **Rule of Two** reads what an agent runs, not what a script it runs does: `python send.py` or an npm script adds no leg, and a subagent's answer read by its parent isn't counted as a stranger's words. Paseo's own permission prompt, outside Faro's card, has no hold.
- **Someday** treats a run like a scheduled job: a permission prompt or a quota limit waits for you in its thread. It reads the quota windows Paseo reports; a plan that reports none is never harvested.
- **The proof lab's copies** have your tracked files and ignored dependency folders, but not other ignored files or secrets (`.env`): a check that needs them comes out Inconclusive. **Stop** ends the run going at once, its whole process tree. Untracked files are in no older state, so Which turn broke it can't see them.
- **Provenance** credits a thread with every commit in its folder during its turn, including one you made by hand; commits from the Overview's Commit button and those made before 1.14 aren't recorded, and a squash merge isn't found.
- **Lines no test ran** trusts the report: a file no test loads is usually missing from it, so it shows as not measured rather than never ran. A Go line counts as ran if any block on it ran; a pure rename counts as all lines added. Detected Python and Rust commands use the toolchain on your PATH, and a Rust run recompiles in the copy (5 minutes at most).
- **New problems** matches a problem only by its exact message: a reworded message from a tool upgrade reads as one fixed and one new. Both sides use your current dependency folders.
- **Does it start?** reads its output from a log file in your temp folder while it runs (removed afterwards); a dev server that ignores `PORT` and prints no address reads as "Doesn't start" until `url` and `ready` are set. Only "Doesn't start" is tried at the base.
- **Tests for this change** follows static imports only; a mocha `spec` in `.mocharc` is added to the files it passes; any changed `.rs` file means run everything, since Rust tests live beside the code.
- **Build size** shares your dependency folders between both builds, so a changed dependency version isn't rebuilt from scratch, and build times are rough.
- **Data at risk** reads the lines a branch adds and, for a few changed migration files, the file around them; `EXECUTE` strings in database functions aren't read, and a Prisma or Drizzle removal points at the old line.
- **Breaking for clients** reads a YAML subset (no anchors, aliases or tags), follows only local `$ref`s, and compares a spec moved without `git add` as deleted and added.
- **Faster or slower** times on your computer while other things run, so a busy machine says "too noisy" more often; a whole-command timing includes the process starting; `vitest bench`'s JSON is read loosely; a large Rust build can use up its 5 minutes in the untimed run.
- **Written twice** sets names and values aside, so the same steps doing different things can match (it says "same shape"); Python indentation and Ruby heredocs aren't modelled, and a JavaScript regex right after `)` reads as a division.
- **Settings the change needs** reads the nine languages above and only literal names; test and fixture files aren't counted; a local `.env` is looked for at the repository's top only.
- **Split into a stack** reads imports for JavaScript and TypeScript, Python and Go; other files are ordered by folder, and Check each piece shows what breaks. A branch with a merge in its history is planned by size, and each check makes a full copy per piece, which is slow on big repos.
- **House checks** match line by line; a worktree that reads its main checkout's `.faro` files can't add a rule from there.
- **Handle with care** reads commit subjects: a repo whose commits don't say "fix" looks calm, and "Add revert button" counts as a fix. The first agent in a repository not read yet gets no note.
- **Where the time went** reads the timeline's own updates (Paseo's canonical projection); a daemon that only returns folded entries gives no profile rather than a wrong one. Waits are seen only since the plugin loaded, and "thinking" includes the model's latency.
- **Callers not updated** searches by name, without types, in tracked files of the same language; methods, type exports and dynamic uses aren't read.
- **See the conflict** shows what the radar's last look saw; a file that changed since is refused and looked at again. A `=======` line inside one side can split a region wrongly.
- **Breaks together** runs in a clean copy without ignored files such as `.env`, so "Fails on its own" means "in a clean copy". After a daemon restart the setting waits for the next turn to check anything, and a break is told only on your tap.
- **Checked by Faro** is written in English, and its proof line is taken as fresh from the run log, since a proof doesn't keep the tree it ran on.
- **Project memory** matches words, not meaning: "redirect" won't find "redirects". Corrections are read only in your own top-level threads.
- **Check the registry** covers npm only, through its public registry: a private registry isn't asked. The lookalike lists can flag a real package with a near name; keep it with a reason.
- **Thread groups** live in the daemon's memory: a daemon restart mid-group loses its "all done" push.
- **Full access by default** is convenient and risky, so it's off until you turn it on. Leave it off if your agents touch anything you can't undo. In that mode a mission's limits are checked, not enforced: only the folders limit is looked at, after each turn.
- **Restore** puts tracked files back; a checkpoint holds no untracked files, so the files a turn created stay.
- **A mission's budget** is checked when a turn ends, since nothing reports spend while one runs. Codex reports token counts that run low, so its cost line and a token budget undercount.
- **The side chat** answers whole, not streamed.
- **Plan assumptions** (`Assumes:` lines the discipline asks for) aren't shown yet, not on the plan's approval card and not under the answer, so there is nothing to mark not true.
- **Each host runs its own Faro.** A thread on a host that still runs an older Faro shows that version's header buttons, pills and cards.
- **Pins** mark the screenshots Faro took before and after a turn, and a Live page you ask for. A live frame that follows the running page is not built.
- **A swarm doesn't wait for you.** A step whose model stops for a permission counts as failed; answer it in that model's chat and start again. A swarm that a daemon restart stopped doesn't resume.
- **No turn rail beside the transcript.** Paseo gives a plugin no place inside the transcript's column, so the prototype's rail of turns isn't built; Last turns in the Overview lists them.
- Tested on Paseo 0.18.1 with Claude Code, Codex and OpenCode on Linux and Windows.

---

## Credits

- [Paseo](https://paseo.sh) for the app and the plugin API.
- Working patterns from [Superpowers](https://github.com/obra/superpowers), poteto's pstack and `/sharpen`, Karpathy's notes on working with LLMs, and Anthropic's writing on long-running agent harnesses.
- Ideas borrowed from other agent workspaces: Capy, Orca, T3 Code, Factory Droid, Conductor, Emdash, Nimbalyst, Warp and Cursor's agents.
- The paintings were generated for Faro.
- The vendor marks are vector copies from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)

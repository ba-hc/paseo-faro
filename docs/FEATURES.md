# Faro features

Everything Faro adds to Paseo, area by area. How each one runs, step by step, is in [Flows](FLOWS.md); every setting is in the [Reference](REFERENCE.md).

- **[Your attention](#your-attention)**: [Inbox](#inbox) · [Levels](#levels) · [Notifications](#notifications) · [Sidebar](#sidebar) · [Status button and review load](#status-button-and-review-load) · [Mission Control](#mission-control) · [One-tap answers](#one-tap-answers) · [Needs you, in the chat](#needs-you-in-the-chat) · [Rule of Two](#rule-of-two)
- **[Starting and running work](#starting-and-running-work)**: [Home](#home) · [Routing and delegation](#routing-and-delegation) · [Council](#council) · [Arena](#arena) · [Swarm](#swarm) · [Contracts and questions](#contracts-and-questions) · [Someday](#someday)
- **[Reviewing and shipping](#reviewing-and-shipping)**: [Overview panel](#overview-panel) · [Review and approvals](#review-and-approvals) · [Before and after, with pins](#before-and-after-with-pins) · [Project memory](#project-memory) · [Why is this line here?](#why-is-this-line-here)
- **[While you work](#while-you-work)**: [Composer](#composer) · [Turns, cost and undo](#turns-cost-and-undo) · [Where the time went](#where-the-time-went) · [Accounts and credits](#accounts-and-credits) · [Smaller things](#smaller-things)
- **[Look and settings](#look-and-settings)**: [Themes](#themes) · [Settings screen](#settings-screen)
- **[Commands and keys](#commands-and-keys)**

---

## Your attention

What waits on you, at the volume it deserves, wherever you are.

### Inbox

![Inbox](screenshots/inbox.jpg)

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
| ![The Always sheet](screenshots/inbox-always.png) | ![The Snooze sheet](screenshots/inbox-snooze.png) |

**Process mode** shows one card at a time, with "1 of 3" and a progress bar. Back and Skip, J and K, or a swipe on a phone; Esc leaves. `/inbox process` starts it. When nothing is left, the inbox says **All caught up** and how many threads are still working.

![Process mode](screenshots/inbox-process.png)

On a phone the sheets rise from the bottom, Reply, Snooze and Open become icons, and Hold to run takes the full width.

![The inbox on a phone](screenshots/inbox-phone.jpg)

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

![Notifications](screenshots/notifications.jpg)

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
- **Branch and changes on each row** (after [Sidebar+](https://paseo.sh/plugins/finly/sidebar-plus)): a worktree's row shows its branch, and a row with uncommitted work shows `+12 −3`, in colours that keep 4.5:1 contrast.
- **Collapse all, Expand all and Jump to the open thread** in the view menu. Jump opens the section that holds the thread you have open, clears the filter and scrolls it into view.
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

![Mission Control](screenshots/mission-control.jpg)

Every agent on the host, in four layouts: **Board** (Needs you across the top, then **Working** and **Done** side by side), **List**, **Tree** and **Graph**. The header counts what needs you, what works and what's done. Needs you cards say what the agent waits on (Plan approval, Question, Permission, Failed or Off the plan) and take a reply inline. Threads sit under the agent that started them. Cards show the model, the next step, thread count and context use; chats past 60% context get a "restart fresh" hint. `/` focuses the search, which filters by title, project or provider.

- **A live line** on each working card says what it is doing now, read from its own stream. No model reads your threads for it. Under it, **Usually about 6 min**, from the turns like it that finished before (the same project, kind of work and model, five at least; time spent waiting for your answer doesn't count), or **Taking longer than usual** once it's past nine in ten of them. The peek and Home's recent rows say it too. **Blocked first** (on) puts failures and limits ahead of questions in Needs you, and threads that went quiet at the top of Working.
- **A chip per pull request**: yellow while it waits (a draft, a conflict, a failing or running check, a review), green when nothing is left, purple once merged, with the reason on hover. "Merges when green" shows when Merge when ready is on for it. Faro makes one light `gh` read per folder, never for `main`.
- **Look without opening.** Rest on a card, or press Space on the one the keyboard is on, to see a working thread's steps, a question and its answer card, or a finished thread's summary, PR and checks. `↑` `↓` (or `j` `k`) move through the cards, `←` `→` between lanes, `↵` opens, Esc leaves. On a phone, a long press looks.
- **Same files.** Threads that edited the same files in the same folder in the last half hour are listed above the lanes, with **Coordinate**. The strip is off until you tap its chip.
- **Conflicts.** The collision radar compares the workspaces of each repository, and the default branch, the way git would merge them (`git merge-tree`), on the host and with no model; nothing in your files, index or stash changes. A **Conflicts** chip in Working opens a strip with each pair that will clash: the files, what the two did ("both edit", "one deletes what the other edits"), since when, and who should merge first (main never moves; then a finished branch before one still working, then the smaller change). The strip opens by itself while a collision exists, and a workspace's Overview says "Will conflict with 'Add cache' in src/api/session.ts". **Tell both** sends each lead agent one note with the files and the other side's change (120 lines, secrets masked), behind its turn if it's working; it never asks for a push. Settings → Agents & Alerts → **Collision radar** turns it off, or tells both agents by itself when a conflict appears (off by default: a note wakes an agent). It needs git 2.38 or later. See [Collision radar](FLOWS.md#collision-radar).
- **See the conflict.** Each collision says how big it is ("2 regions, 14 lines"). **See the conflict** opens one file's clashing regions, read from the merge git already wrote when you open it, each side named by its branch, the lines that differ marked. Against main, **Update from main** asks the branch's lead agent to bring main in the way the repo usually does, resolve those regions keeping both intents, run the check and never push (one note, on your tap, behind its turn if it's working). Between two branches there's nothing to update yet: the card says which one resolves after the other merges.
- **Breaks together.** A merge without a conflict can still break: one branch renames a function the other starts calling. **Check together**, on the Overview's radar card or on a pair under **Clean merges** in the strip, builds the merge as a throwaway commit (no branch, no ref), runs the project check on it in a throwaway copy and, when it fails twice, runs each side alone, so "Breaks together with 'Add cache'" is said only when both pass on their own; otherwise it's "Fails on its own" or "Passes together". **Tell both** sends each lead agent the failing lines. **Check clean merges together after turns** (Settings → Agents & Alerts → Collision radar, off by default) does it by itself, once per pair of states, one pair at a time, in a repo whose check may run on its own. See [Breaks together](FLOWS.md#breaks-together).
- **Then…** on a working card queues a task that starts when that thread finishes cleanly. It waits under the card; a thread that failed holds it back, and you hear about it once. A thread that stopped or asked something keeps it waiting. **Start now** starts it at once and **Unlink** drops it. Up to 12 wait at once. See [Linked tasks](FLOWS.md#linked-tasks).

The **Tree** draws who started whom, live: Captain → workers → critics, council chair → seats, judge → arena candidates. Each node shows its state, time, model, context and diff. A node with children can **archive its finished part** (anything running, starting or waiting on a permission stays) or **stop the whole subtree** (Paseo has no cancel, so stopping archives; it takes a second tap).

The **Graph** draws who told whom what, from the event log in `~/.paseo/faro-events.jsonl`: you starting a thread, a worker reporting back, a message to the Captain, what Faro answered for you, a Coordinate. The same log always draws the same graph. **Replay** steps through the messages, and **Copy as Mermaid** puts the diagram on the clipboard.

Needs you comes first, above the Captain whenever something waits, and its cards are the inbox's answer card: allow, deny or pick an option right there. A plan opens in its chat to approve (typing a reply doesn't approve). Card actions show on touch screens, and **Archive** can be undone for 5 seconds. Done filters by project, unread or changes, lists unread first, and **Archive old done** clears what you've read. **Mark all read** clears Faro's unread marks; `Ctrl+Shift+,` opens the next unread agent.

On top sits the **Captain**: a long-lived orchestrator agent; idle, it folds to one line. Its instructions have it write `.faro/plan.md`, keep a ledger, delegate one task per agent, review each result and check the whole branch at the end. Shortcuts: Status, Review done, Unblock, Plan today. The **Mission** button next to it opens a [contract](#contracts-and-questions) with the Captain as lead. See [the Captain's flow](FLOWS.md#the-captain).

- **The brief** lists what waits on you as Blocks (a failure, a limit, a drift), Approvals (a permission, a plan, a command that can't be undone) and Decisions (a question), most blocking first, five at a time. Each line has one button that opens the same answer card as everywhere else; nothing is answered from the brief that a card wouldn't answer. A taste call says "Your call", and **Unblock** names the threads that wait on one and tells the Captain to leave them alone.
- **Short orders** in the Captain's box: "merge #15" (now when it's ready, otherwise when it turns green), "wait till Monday" (holds the thread in the inbox) and "approve" (allows the first permission that isn't destructive). Suggestions narrow as you type; Tab fills one, Enter runs it. Only a short line that is clearly an order counts; anything else goes to the Captain as it always did.
- **CREW.md.** `.faro/CREW.md` holds up to 60 one-line rules that every thread in the project reads when it starts. A line you type that reads like a standing rule ("never push to main") offers to become one. See [CREW.md and trust](FLOWS.md#crewmd-and-trust).
- **Resolved without you** lists what Faro answered for you today and why: an Always rule, files the thread made, Approve for me, Merge when ready. **Stop doing this** stops one kind.

### One-tap answers

![Choices card](screenshots/choices-card.png)

When an answer ends on lettered options, they become buttons under it. The recommended one is marked. "Other answer…" focuses the composer. The parser reads `A) …`, `**B.** …`, `- C: …` and `Opción D — …`, in English or Spanish. A tap sends the answer at once. On the web, the letter key does too, and Shift with it adds a note; a long press does that on a phone.

Four more kinds of question, when the agent asks for them (the discipline tells it how):

- **Pick any**, "(pick any)" after the question: tick several, then **Send n chosen** or **Send none**.
- **Put in order**, "(order them)": move the options up and down, then **Send order**.
- **A draft**, a line "Draft: …": edit the text in place and send it.
- **Your call**, "(your call)", for a matter of taste. There is no recommended option and no default. Each option has one line for it and one starting "But …", and the agent's own pick stays hidden until you press **What would you pick?**, so it can't anchor yours. The card remembers whether you decided before or after seeing it.

See [Contracts and questions](#contracts-and-questions) for questions an agent asks without stopping.

### Needs you, in the chat

![Plan approval](screenshots/needs-you-plan.jpg)

A plan waiting for approval sits at the top of the sidebar until you answer it.

### Rule of Two

An agent is dangerous when, in one session, it has read something a stranger wrote (a web page, an issue, a third-party tool's output), touched a secret (a `.env`, a credentials file, `printenv`, `gh auth token`) and can send data out (`curl -d`, `git push`, `npm publish`, `scp`…). Any two are fine; all three is how an injected instruction walks off with your keys. Faro keeps the three **legs** per agent from what it actually ran, and:

- **the request that would complete the three is never answered for you**: no Always rule, no own-files allow, no Approve for me. It comes critical ("could leak data"), and the answer card says which two legs are already there and why ("read https://… (a web page)", "read .env"). Allowing it takes the hold, and it can't become a rule;
- **in full access**, where no request reaches Faro, a turn that completed the three sends one critical notice ("may have leaked data") and a card in the chat with **Review the turn** and **Reset tracking**.

The legs live on the agent (`faro.taint`) until you reset them or archive it; they don't wear off with time, because an injected instruction doesn't. Settings → Agents & Alerts → **Rule of Two**: Guard (default) or Off. Nothing here calls a model or leaves the machine. See [The third leg](FLOWS.md#the-third-leg).

## Starting and running work

One composer, a router that picks the model, and ways to put several models on one task.

### Home

One composer, six modes, as icons in a capsule under a headline that fits the mode ("What's on your mind?" for a chat, "What should we decide?" for a council). Faro's logo sits on the Home row in the sidebar, and a theme dock under the composer has a dot per painting and a light/dark switch.

| Mode | What it does |
|---|---|
| **Chat** | A quick agent in `~/Paseo/Chats`, no project needed. |
| **Single agent** | One agent in one of your projects, alone: no Faro delegation tools and no checks track, so nothing waits on a second model. The fastest on small tasks. From the CLI: `paseo run --label faro.crew=solo`. |
| **Orchestrator** | The default (it was called Project): the agent leads a crew. It gets Faro's delegation tools even when the routing tools are off in settings, the [checks track](#routing-and-delegation) always starts on its first build turn, and its notes carry the crew's three loops: a build-and-test gate with one retry, a two-strike cap before a step goes up a tier, and rules worth keeping saved with `faro_note`. From the CLI: `paseo run --label faro.crew=orchestrator`. Like Project before it, an agent in one of your projects, in its folder or (Worktree) a new worktree. **New project…** in the where-picker creates a folder with `git init` under `~/Work` and starts an agent in it; `/project` does the same. |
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
| ![Arena mode](screenshots/home-arena.jpg) | ![Council mode](screenshots/home-council.jpg) |

### Routing and delegation

![Delegation card](screenshots/delegation-card.png)

The main agent gets these tools:

| Tool | What it does |
|---|---|
| `faro_route` | Advice only: which provider, model and effort fit a task, and why. |
| `faro_delegate` | Starts a subagent in the same workspace on the model Faro picks. Returns at once, or waits and returns the answer. |
| `faro_result` | Waits for a subagent, a council, or the checks track (`agent: "checks"`) and returns its state and last answer. |
| `faro_council` | Convenes a council from inside a chat. |
| `faro_claim` / `faro_board` | Claim the files you'll edit before editing; see who holds what. Subagents get these too. |
| `faro_ask` | Only with **While it asks** on Keep going: several questions in one call, each with the default the agent assumes. |
| `faro_milestone` | Only for the lead of a mission contract: where it is (start, done, blocked), with the proof. |
| `faro_context` | Before editing a file it doesn't know: the files that usually change with it in the repo's history, the tests that likely cover it, its last commits, and whether the project check is flaky here. Git only. |
| `faro_recall` / `faro_note` | Search what earlier threads of the project asked, found and decided; leave a finding for the next agent. See [Project memory](#project-memory). |
| `faro_affected` | The test files that import the code the agent changed, a chain each, and the command that runs just those. See [Tests for this change](FLOWS.md#tests-for-this-change). |
| `faro_similar_code` | Before writing a helper: whether the repo already has code like it, up to five places with how alike they are. See [Written twice](FLOWS.md#written-twice). |
| `faro_contract_changes` | What the change does to the OpenAPI, GraphQL and protobuf contracts it touches: what breaks clients and what's safe. See [Breaking for clients](FLOWS.md#breaking-for-clients). |
| `faro_ripple` | Before finishing a change to a public function: which uses of its old shape are still in the repo. Git only. See [Callers not updated](FLOWS.md#callers-not-updated). |
| `faro_why` | Which thread made a line (or a file's last commits): the commit, the thread, its model, what it was asked and what that turn found. See [Why is this line here?](#why-is-this-line-here). |

**Typed, checked results.** Subagents end with a small `faro-result` JSON block (status, files, check, whether it passed, blockers). Before the main agent reads the answer, the daemon checks it against git and, for writing work that says DONE and changed files, runs the project check itself (when the repo trusts it or you allowed it). "DONE" with no file changed becomes **UNVERIFIED**; a failing check turns it into **DONE_WITH_CONCERNS**; files it lists that git doesn't show, or changes it didn't list, are noted. The verdict comes right after the line with the subagent's state.

**Checks while it builds.** On a coding task with a spec, the main agent delegates one quick thread that writes black-box checks from the spec alone, then builds the code itself. With **Checks from the start** on, Faro starts that thread for it; otherwise the lead's notes ask it to, naming Haiku when Claude is among your workhorses and Haiku isn't blocked. Those checks are the test suite: the main agent writes no tests of its own, waits for them with `faro_result` when its code is ready first, and stops when they and the project check pass and the review is handled. It measures speed only at the sizes the spec states, and before it finishes it deletes placeholder tests the starter left. On ten benchmark tasks this made a Sonnet lead on Faro about a quarter quicker and cheaper than plain Claude Code on the same model, with the same results (see the [1.22.0 changelog](../CHANGELOG.md#1220--2026-12-03)).

**Checks from the start** (`autoChecks`, off by default). Left to the main agent, the checks track came late or not at all: a Sonnet lead thinks for two to four minutes before its first tool call, and with no Claude workhorse it often wrote its own tests instead. With this on, Faro starts the checks writer itself the moment a main agent's first build, debug or UI turn begins, on the best lane for the job and another vendor when one is free. Its brief is your request, with instructions to find the spec and write the checks from it. The lead creates no test files while it writes. Faro hands the checks to the lead in its turn as soon as they are ready, together with the next step: run them and the project check, then send the diff to a reviewer from another vendor. If the lead asks for the checks after six minutes and the writer is still running, Faro stops it and tells the lead to write one suite itself. See [Checks from the start](FLOWS.md#checks-from-the-start).

**Never route to** (`routeBlocked`, empty by default). Globs over lanes Faro never delegates to, even when an agent asks for that model by name or a kind is pinned to it. With `claude*`, delegation stays on your other subscriptions when they have quota, while the main agent you started on Claude keeps it. The settings lists hide blocked lanes; your own manual picks are not affected. The Haiku hint for the checks track goes away when Haiku is blocked.

**File claims.** Parallel agents in one folder claim files or folders (`src/api/`) before editing. A claim another agent holds comes back as a conflict with who holds it. Claims are advisory, in memory, released when a subagent's turn ends, when an agent is archived, or two hours after the last refresh. The Overview panel lists them while agents work.

Build, explore and quick jobs go to the **workhorses** (by default DeepSeek v4.1 Flash on OpenCode Go at `max` effort, its free twin on OpenCode Zen, Gemini Hydrogen through Antigravity, and the latest Sonnet). A workhorse can keep a fixed effort; otherwise the effort follows the task kind. Planning, UI, hard bugs and reviews stay on strong models. A delegated review is steered away from the calling agent's vendor and ignores lane load, so the best reviewer is chosen rather than the least busy one. Each delegated thread shows as a card in the parent's chat, with model, time and state.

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

Faro doesn't reach for models that bill extra credits (Fable, Astra) on its own: unpinned, they carry a heavy penalty, so one wins only when every other lane is out of quota or broken. Pin the exact lane for a task kind in settings to use one. Plans, council seats and the Captain prefer `high` effort, unless the saver strategy, a workhorse's fixed effort or a pinned profile says otherwise. The full scoring is in [Picking a model](FLOWS.md#picking-a-model).
Every pick carries its reasons, so the picker can say "Claude leads for plan · 1 agent already on this plan".

**Only free or cheap OpenCode models** (`routeSpend`, `cheap` by default). OpenCode Go draws on a weekly dollar limit and Zen bills per token, so Faro keeps to models that cost nothing or very little: at most $0.20 in and $0.70 out per million tokens (DeepSeek v4.1 Flash, Hy4 Flash, MiMo Flash, GLM 5.3 Flash, Qwen 3.8 Flash, MiniMax M3.1 Flash, GPT-6 Luna, Haiku) and every `-free` model. The prices are models.dev's of 2026-12-04, and a model the table doesn't know counts as expensive. It is a filter, not a preference: neither a pin nor an agent asking for a model by name gets past it. `free` keeps OpenCode to $0 models and `any` lifts the rule. Subscriptions you sign in with (Claude, Codex, Antigravity) are not priced here.

Free models with a track record (DeepSeek, GLM, Qwen, MiniMax…) get a small lift for builds, reads, quick jobs and reviews. Stealth and alpha models of unknown quality get none, and lose points on plans, hard bugs and UI. Reviews tell apart the labs behind one gateway (Zhipu, Alibaba, MiniMax, Xiaomi, Tencent, Moonshot, xAI, NVIDIA, Meituan), so "another vendor" holds between OpenCode models too.

**When a gateway runs out.** A quota error on one OpenCode Go thread means the whole gateway is out. Faro marks it until its reset (six hours when none is given, eight days at most), and its paid lanes drop 12 points on every route until then. The limit card's **Continue on**, and a hand-off when **Hand off on quota** allows one, go to the same model's free twin (`opencode-go/deepseek-v4.1-flash` → `opencode/deepseek-v4.1-flash-free`) when there is one, else to another vendor.

**Routing simulator** (Settings). Five presets: Balanced multi-vendor, Save Claude quota, Claude lead only, Max quality, and OpenCode Go & fast. For each, the pick for all seven task kinds before and after, the top candidates with every factor's points, and **Apply**. Every preset keeps `routeSpend` at `cheap`.

### Council

![Council card](screenshots/council-card.png)

For decisions, not code. 2–4 seats come from the strongest models you have, each with a lens from a pack (General, Security, Architecture or Product), rotated across seats. The chair comes from a vendor no seat uses when one is free. Members answer in your language:

1. **Positions.** Each answers alone, with a vote, a stance and a confidence.
2. **Rebuttals.** Each reads the others' positions, unsigned and shuffled, and may change its mind. Skipped when everyone votes the same at 80% or more each, or 85% on average; **Always rebut** keeps them.
3. **Synthesis.** A fresh chair reads the final positions and decides: decision, confidence, why, the strongest dissent, what would change the decision, next step.

**Quick (1 round)** skips the rebuttals. Positions reach each reader inside `<position>` tags with a per-council nonce, so one member's text can't pose as Faro's instructions. A seat that has stopped and stayed quiet for 15 minutes counts as silent, and **Decide now** moves on with the answers in.

The card in the chair's chat tracks the stages live. The decision lands below it, with **Implement**, **Send to captain** (whoever convened it) and **Save as ADR**.

![Council decision](screenshots/council-decision.jpg)

### Arena

The same task goes to 2–4 models, each in its own worktree. When the last one finishes and at least two succeeded, Faro runs the project check in each worktree (**Auto-judge**, on by default). Often the check already decides, and no judge starts: when exactly one candidate that changed something passes, Faro picks it; when every one fails, the closest (fewest failed tests, then the smaller diff); when the ones that pass made the same change, either. The arena card then sits in the picked candidate's chat and says why, and **Judge anyway** starts a judge if you want one. Otherwise a judge, steered away from the candidates' vendors and started in a mode that asks before edits, compares the diffs and scores them. It starts on a mid-tier model and ends with how sure it is: only `CONFIDENCE: low` hands the arena to a max-tier judge for a second look. **Keep** archives the other candidates' agents; their worktrees and branches stay.

### Swarm

For a task too big for one turn but made of parts: an endpoint, the screen that calls it, its tests, its docs. Home's **Swarm** tab (also the Command Center and `/swarm <task>`) takes the task in a git project and how many models build at once: 3, 4 (the default), 6 or 8.

1. **Plan.** Faro makes a worktree for the swarm, branched off the project, and starts a planner one tier down from a planning model. It writes `.faro/swarm.md`: 2 to 16 steps, each with the files it touches and the steps it waits for. Before any worker starts, Faro lints the plan: a step with no `files:`, steps that wait for each other in a circle, a path that isn't in the repo and whose folder isn't either. The planner, still warm, gets one turn to fix them, and its fix is kept only if fewer are left. Meanwhile the project check runs on the swarm's branch. If it fails there twice, the swarm stops before spending a step on it; if it fails once and then passes, the card says the check may be flaky. A plan where no two steps can run side by side says so: one agent would do it for less.
2. **Build.** Steps roll. Each starts as soon as the steps it waits for are merged and no step at work touches its files, up to the swarm's width; a step with no files runs alone. A step never jumps an earlier one it shares files with, and a free slot goes to an earlier batch's step first, so the swarm never ends later than it would batch by batch. In simulation it ends 20–29% sooner on the usual plan shapes. Each step is routed as it starts and built by a cheap model in its own worktree, branched off the swarm's. Routing keeps a swarm's first pass on the fast tier (Haiku, Luna, DeepSeek Flash and their kind), even when a mid-tier model such as Sonnet is one of your workhorses, and spreads it across your subscriptions, so no single quota pays for all of it. Each step has a time budget: three times the median of the steps already finished, 10 minutes at least (45 before any has finished). Past it, Faro stops the turn and the gates below read what it left.
3. **Check.** Each finished step goes through three gates in its worktree, cheapest first. **Scope:** what it changed against the files it named; a test beside a named file, a lockfile beside its manifest and new files in a named folder are fine. **Hard checks** on the step's own diff: a removed, skipped or loosened test, or something secret, stops the merge. Then **the project check**. A step that passes all three is committed and merged into the swarm's worktree at once, one merge at a time. A step that misses a gate or changes nothing goes up a ladder first. Its model gets one more turn with what the gate said; its context is still warm, so that costs little. If it still misses, a model one tier up takes over the same worktree, with what the first one left. At most 30% of a swarm's steps are handed up; past that, the plan or the lane is the problem. Every worker is told never to skip, weaken or delete a test to make it pass, and to read only what its step needs. A Haiku worker compacts before 90K tokens, under the line past which Haiku bills the whole request five times over. A step that still fails, stops for a permission or an error, or conflicts with what is already merged counts as failed and says why. Steps that wait on it are skipped; the rest carry on. The end says how many were fixed after the check and how many by a stronger model.
4. **Land.** The merged whole gets a last check and one notification: done, with gaps, or failed. Your branch is untouched and nothing is pushed. Review the swarm's worktree like any other: its Overview has the changes, Verify and Open a pull request.

The **swarm card** heads the Overview of the swarm's workspace: four numbers that roll as they change (Merged, Working, Missed, and Spent: what the planner and every worker have cost so far, summed from each one's own totals after every step; Models until the first turn reports) and the models at work as a stack of marks; a honeycomb with a cell for the planner and one per step, each coloured by its state and pinging while its model works; a progress bar and a clock; a line for each gate that fired (the plan's lint, a check that fails or flakes on your branch, a plan that runs one step at a time); a timeline, with the plan and each step as a bar where it ran on the swarm's clock, its model, its time, what its models spent on it and its files; the final check with its output; **The plan**, **Review changes** and **Stop**, which archives the models at work and ends the swarm now. On Home the why line names today's picks ("Today: Haiku 5.5, DeepSeek V4.1 Flash, GPT-6.1 mini") and **How it works** shows the four stages. After a daemon restart a swarm that was running reads Stopped, and its worktrees are still there.

- **DAG view.** The card switches between the honeycomb and a graph of the steps. A step opens its diff (up to 50 files, 120 KB), **Retry failed (n)** reruns only the failed steps in the worktrees they kept, and a rate-limited step reads "attempt 2/3, retry in 40 s".
- **Rate limits are not failures.** A 429 retries the same model up to twice with backoff (20 s base, 5 min at most, retry-after honoured); then the step's checks and merge run again on its worktree without a model, then it moves to another vendor at the same tier.
- **Lanes per subscription.** At most three running steps each on Claude, Codex and Google, four on DeepSeek and OpenCode, first come first served across swarms. Two running steps never write the same file.
- **Restarts.** A running step holds a 3-minute lease; after a daemon restart a step whose lease ran out is queued again with its worktree kept. Archiving the workspace stops the swarm.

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

### Someday

Subscriptions reset on a clock, and what's left in a window when it resets is gone. **Someday** is a list of small tasks for when there's spare capacity ("write the missing tests for the parser", "look into that flaky test"), in Mission Control, or `/someday <task>` in a workspace (it starts nothing, and keeps the task with that workspace's folder).

- **Run now** starts one at once, in its own worktree, on the best model your plan includes.
- **Use quota that would expire** (Settings → Routing → Someday, off by default): when a plan's window (the 5-hour one, say) resets within 90 minutes with at least 30 % left, and its other windows keep their margin after a run (the week at least 35 % or your reserve, an earlier one your minimum), Faro starts the oldest waiting task by itself: in its own worktree branched off the project, unattended, on a model the plan includes (never per-use or extra credits), told never to push. One run per plan, two at once, six a day by default.
- **Like a scheduled job**, a run that changed nothing is archived quietly; one that did runs the project check, and the digest lists it ("1 commit on its branch, check passes"). Its finish doesn't push.
- The settings show the quota right now in words ("5-hour window resets in 40 min with 62 % left; the week would keep 71 %") or "Nothing to harvest now".

The list is kept on the host (`~/.paseo/faro-someday.json`, up to 100 tasks, secrets masked). See [Someday and spare quota](FLOWS.md#someday-and-spare-quota).

## Reviewing and shipping

What a branch changed, what really ran, and the way to a pull request.

### Overview panel

<img src="docs/screenshots/overview-card.png" width="320" align="right" alt="Overview panel">

A tab in the Explorer of every workspace, with three tabs inside: **Overview**, **Changes** and **Checks**.

**Overview**

- three facts on top: **Branch** with ↑ ahead ↓ behind, **Worktree** or **Folder** ("~/Work/paseo-faro") and **Model** with its effort; the changed lines are the header's diff pill, and the thread's state its status pill;
- **Context**: how full the lead's context is, as a meter with a mark at 60% and a percentage, amber from 60% and red from 85%, with **Restart fresh** from 60% while the lead isn't working;
- the **swarm card** in a swarm's workspace. See [Swarm](#swarm);
- the agents in the workspace with their state;
- a card that says whether the work is **Verified**: a check passed after the agent's last edit. Otherwise it says why not (the check failed, the agent changed files after it, only other commands ran, nothing ran) and what the agent said it didn't cover, with **Verify now**. See [Evidence under an answer](FLOWS.md#evidence-under-an-answer);
- a **Trust** card when the repo has a `.faro/check` or `.faro/config.json` you haven't trusted yet: Faro ignores them until you do, and asks again after any edit. **Inspect files** shows what you'd trust first;
- **Configure repo** when there's no `.faro/config.json`: a starting one with the check Faro found, trusted in the same tap, never over an existing file;
- a **Scope drift** card when the changes touch secrets, a lone lockfile, files the plan doesn't name, or too many files for a quick task, with an "Only what I asked" steer;
- the **mission**, when the lead holds a [contract](#contracts-and-questions): milestones with who does each and what the checker said, the limits (a tap lifts one for this mission), the budget, and the done-when evidence;
- **Worktree**: the ports, copied files and setup run Faro gave a new worktree, with the setup output and Run again;
- **Pull request** (GitHub CLI on the host, no OAuth of Faro's own): checks passing, failing and running, unresolved review comments, each failing check and each comment with its own **Fix**, **Look after this PR** and **Merge**. See [Look after this PR](FLOWS.md#look-after-this-pr);
- **Plan** and **Auto-Run** for `.faro/plan.md`, and the plan card: steps in order or in parallel, the **Critic**, **Build in parallel** and **Split into PRs**. See [Contracts and questions](#contracts-and-questions) and [Auto-Run](FLOWS.md#auto-run);
- **Last turns**, folded until you open them: the last ten, each with **Restore files** and **Branch**. See [Turns, cost and undo](#turns-cost-and-undo);
- **Where the time went** for the lead's last turn: the bar, the minutes per kind and its time sinks. See [Where the time went](#where-the-time-went);
- the file claims agents hold while they work;
- at the foot, one quiet link, **··· Review, rewind and more**, that opens a menu: **Review** (Critic, Cross-examine, Notes on lines, Verify), **Ship** (Commit, Open a pull request), the thread (Rewind files, Last turns, Open in editor, Hand back to agent, Approve for me, Restart fresh, Configure repo, Copy summary), then Pin and **Archive** (two taps):
  - **Critic**: a reviewer from another vendor reads the diff;
  - **Cross-examine**: two critics from different vendors review the same changes on their own, so their blind spots differ;
  - **Verify**: Faro runs the check itself; a pass costs no tokens and only a failure goes to the agent, trimmed to the lines that matter. **Check only** runs it without verifying the agent's claim;
  - **Commit**: a fast model gets only the diff and recent commit subjects (or the main agent, if you prefer);
  - **Open PR**, which asks for the repo's full check first when `.faro/config.json` sets one, and has the agent end the description with **Checked by Faro**: what Faro itself ran and saw on the branch. See [Checked by Faro](FLOWS.md#checked-by-faro);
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
- **Callers not updated**, **Handle with care**, **Breaking for clients**, **House checks**, **Written twice** and **Settings the change needs**, under the hard checks, when they have something to say. See [Callers not updated](FLOWS.md#callers-not-updated), [Handle with care](FLOWS.md#handle-with-care), [Breaking for clients](FLOWS.md#breaking-for-clients), [House checks](FLOWS.md#house-checks), [Written twice](FLOWS.md#written-twice) and [Settings the change needs](FLOWS.md#settings-the-change-needs);
- **Split into a stack**, on a big branch: a plan of small local branches, each checked in a copy and made only on your tap. See [Split into a stack](FLOWS.md#split-into-a-stack);
- latest commits, each with the thread that made it when Faro recorded one ("by Parser tests · Opus", which opens it); tap a commit to copy its hash. See [Why is this line here?](#why-is-this-line-here)

**Checks**

- the project check (see below), with **Verify**, **Check only**, **Copy output** and, after a failure, **Send failure to agent**;
- **Tests for this change**: the test files that reach what the last turn or the branch changed, through the repo's imports, with the command that runs just those. See [Tests for this change](FLOWS.md#tests-for-this-change);
- the **proof lab**: **Prove the tests** (for the last turn or the whole branch), **Which turn broke it**, **Do the tests bite?** and **Flaky here**. See [Proof lab](FLOWS.md#proof-lab);
- **Lines no test ran**: the repo's coverage command, run once in a copy on your tap, and which of the lines the change added no test ran. See [Lines no test ran](FLOWS.md#lines-no-test-ran);
- **New problems**: the type checker and linters on the old code and on your files, each in a copy, split into new, fixed and already there. See [New problems](FLOWS.md#new-problems);
- **Does it start?**: the app started from a copy on a free port and asked for a page, and on a failure the same at the base. See [Does it start?](FLOWS.md#does-it-start);
- **Build size**: the old code and your files built in copies, and what users download compared file by file, gzipped. See [Build size](FLOWS.md#build-size);
- **Faster or slower**: the repo's benchmarks on the old code and on your files, in copies, in alternating rounds, and only a change bigger than the noise counted. See [Faster or slower](FLOWS.md#faster-or-slower).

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

- **Data at risk** joins them in 1.17. Coding agents have wiped databases with migrations nobody read, so Faro reads the migrations and schema changes the branch adds: plain SQL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, a `DELETE` or `UPDATE` with no `WHERE`, a column's type changed, made `NOT NULL` or renamed), Prisma, Django, Rails, Alembic, Knex, TypeORM, Sequelize and Drizzle, and reset commands added to scripts and CI (`prisma migrate reset`, `db push --accept-data-loss`, `rails db:drop`, `dropdb`, `terraform destroy`…). "Drops the column users.email: its data is gone once this runs" holds the merge like a leaked key until you **Remove it** or **Keep it…** with a reason; down migrations, seeds, test fixtures and tables created in the same branch only warn or don't count. **Data in migrations holds the merge** turns the hold off. See [Data at risk](FLOWS.md#data-at-risk).

  A secret, hidden characters and a lookalike package hold the merge like a skipped test: **Remove it** asks the agent to, **Keep it…** takes your reason (on the PR, like a kept skip), and the merge line says what holds it ("Held: 1 secret · 1 skipped test"). Settings → Agents & Alerts → Safety and context → **Hold the merge on safety findings** lists them without holding.
- **Callers not updated.** When the branch removes, renames or changes the parameters of a public function (TypeScript and JavaScript, Python, Go, Rust), Faro looks for the places that still use the old shape, with `git grep` and no model: "parseConfig: one parameter fewer. 7 uses in 4 files not in this change", each use as `path:line` with the line. **Tell the agent** sends the list; agents can ask themselves with `faro_ripple` before they finish. It never holds a merge. See [Callers not updated](FLOWS.md#callers-not-updated).
- **Breaking for clients.** Callers in the repo can be searched; the mobile app, partners and other services that read your API can't. When the branch changes an OpenAPI spec (JSON or YAML), a GraphQL schema or `.proto` files, Faro reads them at the base and now and names what breaks existing clients: an operation or field removed, a required parameter added, a type changed, a request enum value removed, a protobuf field number reused or dropped without `reserved`. "Removes GET /users/{id}: clients calling it get 404", safe additions folded, **Tell the agent** to keep the old shape working or say who must update. Agents ask the same with **`faro_contract_changes`**. A file it can't read (YAML anchors, say) is named, never guessed. See [Breaking for clients](FLOWS.md#breaking-for-clients).
- **House checks.** The rules a linter doesn't know ("use our logger, not console.log", "no fetch in components") as `checks` in `.faro/config.json`: a name, a pattern, the paths it covers and a message. Faro runs them on the lines the branch adds; a line can opt out with `faro-allow: <name>`. Patterns that could hang are refused. And when you've written the same review note three times, on two days or to two threads, Faro offers to make it a rule for agents here, with a check when the notes quote the code to avoid: **Add as a rule** writes `.faro/config.json` and trusts it in the same tap. See [House checks](FLOWS.md#house-checks).
- **Written twice.** Assistants make it easy to paste a new copy instead of reusing the old code: GitClear counted 8 times more duplicated blocks in 2024. Faro fingerprints the code the branch forked from, with names and values set aside as the MOSS plagiarism detector does, and looks up every run of 6 or more lines the branch adds: "src/a.ts:10-31 → src/util/date.ts:4-25 · same shape · 92 %". Code that moved isn't counted, and tests repeating tests are folded. **Tell the agent** asks it to reuse the old code or say why both are needed. Agents get **`faro_similar_code`** to ask before they write a helper (setting `twiceTool`, on). The hard checks' duplicate helper goes by name; this reads the code itself. See [Written twice](FLOWS.md#written-twice).
- **Settings the change needs.** An agent adds `process.env.STRIPE_KEY` and the app fails only after deploy. Faro reads which environment variables the branch starts reading, and whether the code gives each a default. It reads JavaScript and TypeScript, Python, Go, Rust, Ruby, Java, C#, PHP and Elixir. It then looks for each name where this repo declares its settings: an example `.env`, compose, Dockerfiles, CI, deploy files and the docs. The card says, for example, "2 new settings, 1 missing from .env.example", with the missing places marked. Names no longer read but still declared show as left over. With **Look in your local .env for the names** on, a new name with no default is checked against your local `.env` files. Only the names are read: values are dropped as each line is read. See [Settings the change needs](FLOWS.md#settings-the-change-needs).
- **Split into a stack.** A 3,000-line branch gets skimmed. On a branch over 600 changed lines or 20 files, Faro plans a stack of small branches from its commits:
  - Files that must travel together stay together: a rename, a manifest and its lockfile, a test and its code, an import cycle.
  - Pieces are ordered so none uses code from a later one, and each is about 400 lines.
  - **Check each piece** runs the project check on each piece in a throwaway copy, and says which piece doesn't build alone.
  - **Make the branches** lists the names, asks you to confirm, and makes local branches with git's plumbing and a temporary index. Your working tree, index and HEAD are untouched, no branch is overwritten, and nothing is pushed.
  - When your commits already split the branch cleanly, Faro says so and uses them.

  See [Split into a stack](FLOWS.md#split-into-a-stack).
- **Handle with care.** Some files break more than others, and the repo's history says which: commits that fix things, reverts, fixes that land within a week of a change. Faro reads it with one `git log` per commit (no model) and, when the change touches such a file, the Changes tab says "Fixed 9 times this year, 4 of them within a week of a change" with the last fixes and **Tell the agent**. Agents that open in the repo get one line naming its most fragile files, so they add a test when they change one (**Tell agents which files break often**, on), and Checked by Faro names the fragile files a pull request touches. See [Handle with care](FLOWS.md#handle-with-care).
- **The proof lab.** **Prove the tests** runs the project check twice in throwaway copies of the repo: with only the turn's (or the branch's) new tests on the old code, where they should fail, and with the whole change, where they should pass. **Proven** means both happened; **Not proven** (the tests pass without the change) and **Broken** (the change fails its own tests) come with **Tell the agent**. **Which turn broke it** looks through the turns Faro kept for the first one after which the check fails, with **Restore before turn N**. **Flaky here** lists files whose check both passed and failed with nothing changed. **Do the tests bite?** breaks the change in a few small ways (a `<` made `<=`, an `&&` made `||`, a condition turned around, `true` made `false`), one line at a time, and runs the check on each in a copy: a test that still passes missed it. It reads "Caught 5 of 6", lists each change that slipped through as `path:line` with before and after, and **Tell the agent** asks for tests that would fail on exactly those. **Stop** ends a lab run at once. See [Proof lab](FLOWS.md#proof-lab) and [Do the tests bite?](FLOWS.md#do-the-tests-bite).
- **Lines no test ran.** The third question after "do they fail without it" and "do they notice it broken": did any test even run this code? **Measure** (Last turn or Branch) runs the repo's coverage command once in a throwaway copy, reads the LCOV or Go cover profile it writes, and keeps only the lines the change added in source files (not tests, docs, configs, generated files, comments or blank lines). It reads "9 of 40 new lines never ran", then, per file, the ranges that never ran (`src/parse.ts 12–15, 40`), and **Tell the agent** asks for tests that run them without changing the code under test. The command is `coverage` in the trusted `.faro/config.json`, or one Faro finds in the repo's own files (vitest or jest with a coverage provider, c8 around the check, pytest-cov, Go, `cargo llvm-cov` where the repo mentions it), shown before you tap and never installed. When it was measured on the files as they are, Checked by Faro says it too. See [Lines no test ran](FLOWS.md#lines-no-test-ran).
- **New problems.** "Those errors were already there" is easy to say. **Compare** (Last turn or Branch) runs the repo's type checker and linters on the old code and on your files, each in a throwaway copy, carries the old line numbers through the diff and splits what they report: "3 new problems · 2 fixed · 41 already there", the new ones by file as `path:line` with the message, and **Tell the agent**. The tools are the trusted `problems` commands in `.faro/config.json`, or what the repo sets up: `tsc` for a `tsconfig.json`, ESLint on the changed files, ruff, mypy, pyright, `go vet`, `cargo check`. A tool that can't run on one side claims nothing ("Couldn't compare"). See [New problems](FLOWS.md#new-problems).
- **Does it start?** Tests can pass while the app no longer comes up. **Start it** runs the app's start command (`boot` in the trusted `.faro/config.json`, else the `dev` or `start` script, or Django's `runserver`) from a throwaway copy on a free port, with the files `worktree.copyFiles` lists, waits for its address, asks it for up to three pages on this computer, and stops it with everything it started. "Starts", "Starts, but the page fails" or "Doesn't start", with the lines that look like errors; when it doesn't, the same at the branch's base says "It started before this change" or "It didn't start before either". See [Does it start?](FLOWS.md#does-it-start).
- **Build size.** Agents add a library for one function and the app gets heavier without anyone deciding it. **Compare builds** builds the old code and your files, each in a throwaway copy (`size` in the trusted `.faro/config.json`, else the `build` script and the folders its framework writes: `dist`, `.next/static`, `build/static`…), pairs the files across hashed names (`app.3f2a1b.js` with `app.9c0d2e.js`) and compares them gzipped, as a browser downloads them: "+42 KB gzipped (+3 %): a new chunk vendor-chart.js 61 KB, app.js +38 KB", a bar per kind, the build times, and **Tell the agent**. Source maps and server-only output don't count. See [Build size](FLOWS.md#build-size).
- **Faster or slower.** "It feels slower" is hard to settle when the numbers move on every run. **Compare** (Last turn or Branch) runs the repo's benchmarks (`bench` in the trusted `.faro/config.json`, else Go's `-bench`, criterion, pytest-benchmark, `vitest bench` or a `bench` script, found in the repo) on the old code and on your files, each in a throwaway copy, in rounds of old, new, new, old, so a computer that slows down mid-run slows both sides alike. Each benchmark gets its median on each side and a 95 % interval for the change, and is called slower or faster only when the whole interval is past 5 % (`bench.minChange`). Runs that vary too much say "Too noisy to say" instead of guessing. The slower ones come first, with **Tell the agent**. A command whose output Faro can't read is timed as a whole. See [Faster or slower](FLOWS.md#faster-or-slower).
- **Tests for this change.** Agents spend much of a turn re-running the whole suite. Faro reads the repo's imports (TypeScript and JavaScript with `tsconfig` paths and `#` imports, Python, Go; no model) and walks back from the changed files to the test files that reach them: "4 test files reach this change", each with its chain (`tests/a.test.ts → src/x.ts → src/changed.ts`), and the command that runs just those for the runner it found (vitest, jest, mocha, `node --test`, pytest, `go test`). **Run these** runs it once in a copy; **Tell the agent** sends the list. A changed config, lockfile or shared test helper says "Run everything" with the reason. Agents get **`faro_affected`** to ask the same while they work, and run the project check once before they finish. See [Tests for this change](FLOWS.md#tests-for-this-change).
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

Settings → Agents & Alerts → **Project memory**: Remember finished turns (on), what's remembered for this project, and **Forget this project's memory**. Off, nothing more is recorded and new agents get no memory tools. See [Memory, kept and recalled](FLOWS.md#memory-kept-and-recalled).

### Why is this line here?

Months later someone reads a line an agent wrote and asks why. git blame names a commit; Faro also remembers which thread made it.

- **Each commit a turn makes is recorded** on the host when the turn ends: the thread, its model, the kind of work and what it was asked (secrets masked), with the commit's patch-id, so a rebased or cherry-picked copy is still found. `~/.paseo/faro-provenance.jsonl`, the newest 20,000. Nothing in your repository changes.
- **Agents ask** with `faro_why` and a file and line: the commit, the thread and model that made it, what it was asked and what that turn found (from [project memory](#project-memory)); without a line, the file's last five commits.
- **You ask** with `/why src/api/session.ts:42`, or read it under each commit in the Overview ("by Parser tests · Opus"; a tap opens the thread). When two threads worked in one folder at once it says "maybe by", since it can't tell which.

Settings → Agents & Alerts → **Provenance**: **Record which thread made each commit** (on) and **Write a git note on each commit** (off), a short note under `refs/notes/faro` too, which `git log --notes=faro` shows. Notes stay local: Faro never pushes them. See [Which thread made it](FLOWS.md#which-thread-made-it).

## While you work

The composer, cost, time and accounts, turn by turn.

### Composer

![Chat](screenshots/chat.jpg)

| Model | Tools |
|---|---|
| ![Model sheet](screenshots/chat-model.png) | ![Tools sheet](screenshots/chat-tools.png) |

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

- **Steer now** and **Interrupt and send**, in Tools under "While it works" once you've written a message. A steer joins at the agent's next step; an interrupt stops the turn and starts on your message. A steer made through Faro waits 3 seconds (Settings → Composer, 0 to 10) in a pill above the composer with **Send now**, **Edit** and **Cancel**. Two messages in one window go as one, and an interrupt goes at once. The wait lives on the agent, so every device sees it and closing the window can't lose it. A "Steered" or "Interrupted" line marks where the message landed. Paseo's own Send already steers, so a message sent from it is left as it is, with no hold and no mark. See [Steer and the hold](FLOWS.md#steer-and-the-hold).
- **Side chat.** `/btw <question>`, **Ask on the side** in the Command Center or the Side chat row in Tools opens a panel beside the chat. A cheap read-only helper reads the end of the thread and answers in plain words; the agent keeps working and isn't touched. Answers arrive whole, not streamed. **Add to chat** attaches one to your next message, **Copy** copies it. Esc in the box clears the answers and archives the helper at once; closing the panel does the same after a minute, in case it was a tab switch; an idle helper goes after 15 minutes. It costs one small model turn per question. See [Side chat and Is this right?](FLOWS.md#side-chat-and-is-this-right).
- **Is this right?**, a tab in the same panel: pick or paste one sentence of the last answer and a model from another vendor says **Right**, **Partly** or **Wrong**, with its evidence. **Ask it to fix this** sends the verdict to the agent.
- **Run.** When an answer has shell code blocks, a card under it lists the commands (at most six), each shown in full with what it does. **Run** starts one in a terminal in the agent's folder, where Paseo shows it, and brings the last lines of output and the exit code back to the card. Nothing runs until you tap, and a command that can't be undone needs a press and hold. See [Run](FLOWS.md#run).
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

Kept on the host (`~/.paseo/faro-profile.json`, the last 200 turns of each project) and on the agent; **Show where a turn's time went** turns it off. A turn under 30 seconds has no profile. See [Time per turn](FLOWS.md#time-per-turn).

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

## Look and settings

Paintings, glass and the settings screen.

### Themes

![Themes](screenshots/themes.jpg)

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

![Settings](screenshots/settings.jpg)

Under **Settings → Plugins → Faro**, in four tabs: Appearance, Agents & Alerts, Routing, Insights & Cleanup. **Export / Import** copies every setting as JSON to set up another host. Every option is listed in [docs/REFERENCE.md](REFERENCE.md#settings).

**Agents & Alerts** opens with **Interruptions**: Quiet, Hold while I type or review, Send to phone, Pretend I'm away, and Don't ask about files a thread created. Under it, **Levels** sets where each kind of notice starts, and **Rules from your corrections** lists the levels and Always rules you made on cards, each with Remove.

![Interruptions, Levels and your rules](screenshots/settings-interrupt.jpg)

Further down the same tab, in this order: **Long work** and **Questions** (see [Contracts and questions](#contracts-and-questions)); **Sounds**, **Status companion**, **Motion** and **Review** (the brake on new work); **Mission Control**; **Composer** (how long a steer waits, whether answers offer Run, whether answering opens the next agent); **Transcript and cost**; the workbench settings (subagent checks, Auto-Run retries, CI fixes for a PR, editor, before/after, turn budget, webhook); **Review and approvals** (evidence and Approve for me); schedules; the DOM bridge; and folders. **Routing** adds **Never route to**, **Checks from the start**, **Accounts and credits** and **Outages and model changes**. Sounds, the status companion, motion, the brake and Mission Control are per device; the rest are per host.

## Commands and keys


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

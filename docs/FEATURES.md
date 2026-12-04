# Faro features

What Faro adds to Paseo, area by area, in a sentence or two each. How each one runs is in [Flows](FLOWS.md); where its settings live is in the [Reference](REFERENCE.md). Numbers and defaults are left to the code and the settings screen.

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

Everything that waits on you on one screen: approvals, questions and failures first, then finished work and what you snoozed. Process mode takes them one at a time from the keyboard.

### Levels

Every notice is **passive** (inbox only), **active** (at your next pause), **urgent** (breaks through Quiet) or **critical** (always breaks through; a command that deletes data, and nothing else). Correct a card's level and it becomes your rule for that kind of notice in that project. **Quiet**, **Hold while I type or review** and **Send to phone** decide who gets pinged.

### Notifications

![Notifications](screenshots/notifications.jpg)

A finish push carries the agent's summary and its next step, or its question with the options, and says when a claim wasn't checked. Subagents, council seats, arena candidates and other helpers stay quiet: a group pushes once when it ends. A digest lists what waits on you, only when that changed and never at night.

### Sidebar

<img src="screenshots/sidebar.png" width="320" align="right" alt="Faro sidebar">

Needs you on top, with what each agent waits on, then pinned, then projects. Resting on a row peeks at the thread without opening it.

### Status button and review load

A button in each workspace's header, because Paseo gives a plugin no slot in the window's own chrome. It says what leads ("2 need you · 1 working") and how many changed lines you owe a review.

### Mission Control

![Mission Control](screenshots/mission-control.jpg)

Every agent at once, as a board (Needs you, Working, Done), a list, a live tree or a graph of who told whom what, with inline replies and the Captain for orchestration.

### One-tap answers

![Choices card](screenshots/choices-card.png)

Lettered options at the end of an answer become buttons: pick one, pick several, put them in order, or draft your own.

### Needs you, in the chat

![Plan approval](screenshots/needs-you-plan.jpg)

Permissions, plans and questions get an answer card in the chat that says what the request really runs; a destructive one needs a press and hold, and Always shows the rule before saving it.

### Rule of Two

An agent is dangerous when, in one session, it has read something a stranger wrote, touched a secret and can send data out. Any two are fine; all three is how an injected instruction walks off with your keys. The request that would complete the three is never answered for you: it comes critical, and allowing it can't become a rule. The legs don't wear off with time, because an injected instruction doesn't.

## Starting and running work

One composer, a router that picks the model, and ways to put several models on one task.

### Home

One composer with a mode per kind of work (chat, project, new folder, arena, council, swarm), and **Single agent** or **Orchestrator** for how the lead works.

| ![Arena mode](screenshots/home-arena.jpg) | ![Council mode](screenshots/home-council.jpg) |
|---|---|

### Routing and delegation

![Delegation card](screenshots/delegation-card.png)

**Auto** picks provider, model and effort per task from the quota each subscription has left, and learns which models work for you. The main agent leads and hands build, search and quick work to cheap workhorses; planning, hard bugs and reviews stay on strong models, and a review goes to another vendor. On OpenCode Faro only uses free or cheap models.

### Council

![Council card](screenshots/council-card.png)

2–4 models from different vendors debate a decision: they answer alone, rebut each other's unsigned positions, and a chair from another vendor decides with the dissent visible. Save the decision as an ADR.

### Arena

The same task goes to 2–4 models, each in its own worktree. The project check decides when it can; otherwise a judge steered away from the candidates' vendors scores them. You pick the branch.

### Swarm

For a task too big for one turn but made of parts. A planner splits it, cheap models build the steps at once in their own worktrees, and each step goes through scope, hard checks and the project check before it merges. Nothing touches your branch and nothing is pushed.

### Contracts and questions

For long work, agree the terms first: goal, milestones, limits and budget. Nothing runs until you confirm. The agent can ask questions that don't stop the work, stating the default it goes on with; a taste call never goes ahead without you.

### Someday

A list of small tasks for spare capacity. With its setting on, quota about to expire unused runs them in a worktree, never pushing.

## Reviewing and shipping

What a branch changed, what really ran, and the way to a pull request.

### Overview panel

<img src="screenshots/overview-card.png" width="320" align="right" alt="Overview panel">

A branch's changes in reading order, what really ran, the proof lab and the safety checks, then Verify, Commit and Open PR, and the pull request's checks and review threads until it merges.

### Review and approvals

What an answer claims, set against what the turn did: evidence under the answer, hard checks on the diff, and a guided review from another vendor. **Approve for me** can answer routine requests in a thread you switch it on for.

### Before and after, with pins

With `preview` in the repo's trusted config, a UI turn gets a screenshot before and after, with Approve and Reject; **Mark up** pins what should change onto the picture.

### Project memory

What earlier threads asked, found and decided, searchable by agents and by you, on the machine, with no model.

### Why is this line here?

Months later someone reads a line an agent wrote and asks why. git blame names a commit; Faro also remembers which thread made it, its model and what it was asked.

## While you work

The composer, cost, time and accounts, turn by turn.

### Composer

![Chat](screenshots/chat.jpg)

Faro's model pill with effort, **Tools** (Structure, Sharpen, templates and steers), a queue for follow-ups, a side chat that changes nothing, and Run for the commands in an answer.

| ![Model sheet](screenshots/chat-model.png) | ![Tools sheet](screenshots/chat-tools.png) |
|---|---|

### Turns, cost and undo

What a turn costs and leaves behind: its cost, a checkpoint for Restore and Branch from here, a mission budget, and a handoff to a fresh thread. Nothing runs unless you tap it.

### Where the time went

A long turn split into checks, commands, reading, editing, waiting for you and thinking, with its time sinks, from the timeline alone.

### Accounts and credits

Paseo has no call that ties a usage report to a login, and Faro never reads a credential, so an account is something you name. On a quota limit the card offers your other account of the same vendor first, then another vendor, then waiting, and paid credits last; paid credits are never spent without your tap unless you allow it.

### Smaller things

The project check every agent is given, repo trust for `.faro` files, the turn guard (loops, escalation, overlapping edits), restart fresh, Auto-Run of `.faro/plan.md`, schedules, worktrees with their own ports, GitHub issue intake and a webhook on Faro's events.

## Look and settings

Paintings, glass and the settings screen.

### Themes

![Themes](screenshots/themes.jpg)

Painted themes, each light and dark, behind frosted glass, with text that meets WCAG AA contrast. Reduced motion stops the effects.

### Settings screen

![Settings](screenshots/settings.jpg)

Faro's settings, grouped by area, each with what it changes in plain words.

## Commands and keys

The slash commands are in the [README](../README.md#commands).

**Command Center:** Home, Swarm, Arena, Council, New project, Recall, Inbox, Process inbox, Mission Control, Next agent waiting, Next unread agent, Overview, Restart fresh, Toggle light / dark, Faro settings, and in a chat Ask on the side, Is this right?, Mission contract and Hand off to a fresh thread.

**Inbox and Process mode** (first card): ⏎ answers, D denies, S snoozes, R replies, O opens, J and K move, Esc leaves. ⌘Z / Ctrl+Z undoes the last answer.

**Mission Control:** ↑ ↓ (or J K) move through the cards, ← → change lane on the board, Space looks, ⏎ opens, Esc leaves, `/` searches.

**Elsewhere:** `Ctrl+Shift+.` opens the next agent waiting and `Ctrl+Shift+,` the next unread. On a choices card on the web, A to H answer and Shift with a letter adds a note. In the sidebar, Tab lands on one row and the arrows, Home and End move.

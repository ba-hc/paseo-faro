# Faro

**One box to start work. One Home to see everything.**

Faro is a [Paseo](https://paseo.sh) plugin for running many coding agents at once. You write a task, pick a mode, and Faro routes it to the best model your subscriptions can pay for right now. It tells you when an agent needs you, and stays out of the way otherwise.

**v2.1.0** · Paseo 0.18 or later (tested on 0.19.2) · Claude Code, Codex, OpenCode, Antigravity · desktop, web, iOS and Android · MIT

![Home: the main agent, a finished swarm with its steps and one step's diff, and each plan's quota](docs/screenshots/home.png)

---

## What you get

- **New thread.** One box and four chips: project, model, mode, worktree. Enter sends where there is a hardware keyboard; on a touch screen it adds a line. The thread opens right away: Auto has already picked the model while you typed.
- **Six modes.** *Single* is one agent with nothing extra, the fastest. *Orchestrator* is a lead that plans and delegates to routed agents. In *Swarm*, a planner splits the task and cheap models build the steps at once; Home shows its progress, Stop, Retry and each step's diff. *Arena* runs the same task on several models and compares them. In *Council*, models from different vendors debate a decision. *Chat* is a plain conversation with no project.
- **Model picker.** Opens instantly from a cached snapshot. It has search, the keyboard, recent models first and each plan's quota left. On a phone it is a bottom sheet. Every Paseo composer also shows a thin bar with the quota left on the plan paying for it, amber from 80 % used.
- **Home.** Your **main agent** (a long-lived Orchestrator you talk to from here) comes first. Then *Needs you*, *Working* and *Done* (allow, deny or answer in one tap; on the web with a mouse or trackpad also from the keyboard: `j`/`k`, `a`, `d`, `f`, `1`–`9`, Enter), beside each plan's quota used and its reset. *Needs you* also holds the decisions: a PR ready to merge, held, or red with nobody fixing it, and findings that reproduced. Below are today's numbers (turns, tokens, failed turns, what your plans covered), activity over 24 hours or 14 days, each model's share of the week, and, once a thread starts workers, an **agent graph** of projects, threads and their workers.
- **Sidebar.** What needs you first (listed once), then each project's latest threads, pinned projects first. An idle project opens to its last threads. Each row's state is worked out for you: needs you (with the question itself as its second line), working, failed, unread (bold) and settled (muted). Counts, chevrons and buttons wait for a hover on desktop and stay visible on a phone. Archive gives you five seconds to undo.
- **Review panel.** A workspace tab that closes the loop after an agent finishes, with **Start an agent** where there is none and **Interrogate** on the diff: the pull request's checks and open comments with **Fix**, **Merge**, **Auto-fix** and **Merge when ready**; pstack findings to send on; and the changed files, where you comment on lines and send them all as one message.
- **Checkpoints.** Every turn saves one. `/rewind` lists the last ten: put a turn's files back (two taps, with undo, and optionally the files it created into a trash folder) or branch a new agent from it.
- **Add project.** Takes a folder, a git URL or `owner/repo` (cloned in the background, with progress) or a name (empty project with git). Your recent GitHub repositories are one tap away.
- **Routing across every subscription.** The **Every subscription** preset: Opus plans and debugs, GPT-6.2 Astra reviews, Gemini designs UI. Codex Sol, Sonnet, DeepSeek Flash and its free twin build, and free models explore. When one plan runs low, the next takes over; when an OpenCode Go model runs out, the hand-off goes to its free twin. OpenCode stays on free or cheap models.
- **pstack.** `/interrogate`: two vendors try to break your diff, and only findings that fail again in your repo are kept. `/blast-radius`: which boundaries the change crosses, with proof. `/verify-setup`: how to prove this repo works.
- **Quiet chat.** Faro's cards are one line each: delegated thread, quota limit with resume or hand-off, model switch, outage, an answer's options as buttons, the turn's time and tokens.

No animations, blur, gradients or shadows. Hover changes a background, nothing else.

| New thread | Modes | Model picker |
|---|---|---|
| ![New thread with a Swarm task on a project](docs/screenshots/new-thread.png) | ![The six modes](docs/screenshots/modes.png) | ![The model picker with each plan's quota left](docs/screenshots/model-picker.png) |

## Install

```
paseo plugin install ./paseo-faro
```

The bundles are prebuilt (`client/faro.bundle.js`, `server/faro.bundle.js`), so an install needs no `npm`. After a change, run `npm run build`, then `paseo plugin reload faro`.

In Paseo, pick **Faro** under Settings → Sidebar → View for Faro's sidebar, and **Faro Dark**, **Faro Light** or **Faro Midnight** under Appearance.

![Home in Faro Light](docs/screenshots/home-light.png)

## Slash commands

| Command | What it does |
|---|---|
| `/orchestrate <task>` | New thread in Orchestrator mode on this project |
| `/swarm <task>` | New thread in Swarm mode |
| `/arena <task>` | New thread in Arena mode |
| `/council <decision>` | New thread in Council mode |
| `/project [source]` | Add project: folder, git URL, `owner/repo` or name |
| `/home` | Open Home |
| `/interrogate [intent]` | Two vendors try to break the diff |
| `/blast-radius` | Boundaries the change crosses, with proof |
| `/verify-setup` | Write `.faro/verify.md`: how to prove this repo works |
| `/restart` | Save progress and continue in a fresh agent |
| `/rewind` | Checkpoints: restore a turn's files or branch from it |

The same actions are in the Command Center.

## Behind the scenes

The daemon side keeps the parts that make many agents workable:

- **Router and fleet.** It scores each lane on task kind, tier, quota left and what it learned from your results. The isolated orchestrator, the checks track and the review hand-over are part of it.
- **Loops with counters.** A failed step is repaired on the same model, then escalated to another vendor, then (in Swarm) to a frontier model that sees every earlier try. The daemon counts the strikes, not the model, and refuses a fourth try; a retry starts with the failing lines Faro saw. Review findings are forwarded only when their repro command fails in your repo, and only in a repo whose `.faro` files you trusted or whose check you allowed. A check that passes without running any test is not green when the repo has tests, and a lane that fails two steps sits out the rest of the swarm. Wake-ups end with a footer Faro measures itself.
- **Limits.** When a quota runs out, the card offers a hand-off to another model and Start; a swarm's planner moves to a lane with quota without asking. Faro resumes by itself once the window resets only with *Resume after a quota limit resets* on (off by default); your other login or paid credits are used on their own only if the settings file says so.
- **Attention.** Pushes only for what needs you, a digest, and a warning when a quota will run dry before it resets.
- **Guards.** Loop and same-file warnings, safety holds on risky commands, the rule of two, and a checkpoint every turn so you can rewind.
- **Worktrees.** Each gets its own ports, the ignored files it needs and your setup script.

## Development

```
npm run build       # both bundles
npm run typecheck   # tsc --noEmit
npm test            # node --test
```

`tests/bundle.test.mjs` fails when a committed bundle doesn't match the source.

## Documentation

- [Flows](docs/FLOWS.md): how each mode and flow runs, as diagrams
- [Changelog](CHANGELOG.md)
- [Running Faro](docs/OPERATIONS.md)
- [Invariants](docs/INVARIANTS.md)
- [Design](DESIGN.md): themes, type and the rules the UI follows

MIT

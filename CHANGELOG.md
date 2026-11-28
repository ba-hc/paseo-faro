# Changelog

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

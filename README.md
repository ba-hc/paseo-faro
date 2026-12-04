# Faro

**Hand off the work. Get one message when it's done.**

Faro is a [Paseo](https://paseo.sh) plugin for running many coding agents without watching them. Agents report back when they finish, ask only when they need you, and prove their work before anything merges.

![Home](docs/screenshots/home.png)

**v1.26.0** · Paseo 0.18 or later · Claude Code, Codex and OpenCode · desktop, web, iOS and Android · MIT

[Why Faro](#why-faro) · [Showcase](#highlights--ui-showcase) · [Architecture](#architecture--measured-performance) · [Install](#install--first-steps) · [Commands](#slash-commands) · [Docs](#documentation)

---

## Why Faro

- **Notification-first.** Start a task and walk away. A push brings back the summary and the next step, or the question with its options as buttons. Every notice has a level, so only what needs you breaks through.
- **Three layers, one wake-up.** Your main session hands a big job to an isolated orchestrator and stays free. The orchestrator runs the workers, checks and reviews, then wakes your session once, with the result.
- **Proof before trust.** Under every answer that changed files, a card lists what actually ran. It only says Verified when a check passed after the last edit. `/interrogate` keeps a finding only if its command fails again in your repo.
- **No always-on prose.** A lead pays 1,208 tokens of Faro on turn 1, and a small Fastlane task pays 40. Summaries, questions and options are parsed from the agent's own last answer, so they cost no model call.

## Highlights & UI showcase

### Onboarding

A four-step setup wizard (Look & feel, Models & router, Workflow, Ready) sets the theme, the router and how agents interrupt you. Open it from Home's first-run banner or with `/onboarding`. Every choice is an existing setting you can change later.

![Onboarding](docs/screenshots/onboarding.png)

### Generative UI and Compact chat

When an answer holds a table, a checklist or a `faro-ui` block, Faro draws it inline as widgets: sortable tables with CSV export, steps, KPIs, charts, comparisons and callouts. Compact chat, on by default, gives the transcript a tighter ChatGPT-web rhythm.

![Generative UI in a compact chat](docs/screenshots/chat-genui.png)

### Mission Control swimlane

One orchestrated job as a Gantt chart on four tracks: you, the main session, the orchestrator, and its workers (build, checks, reviews, fix). The main session sleeps until the single wake-up at the end.

![Mission Control swimlane](docs/screenshots/mission-swimlane.png)

### Routing simulator

See what Auto would pick for a task before you spend anything: provider, model, effort, the fast → balanced → frontier cascade, and the blended price.

![Routing simulator](docs/screenshots/route-sim.png)

### Review and interrogate

The Overview panel shows what changed and what really ran. Its rigor row runs **Interrogate** (two vendors try to break the diff), **Blast radius** (which boundaries the diff crosses, with an L1–L5 proof level) and **Verify setup**.

![Review and interrogate](docs/screenshots/review-interrogate.png)

### Capabilities

27 capabilities in 4 pillars, one tap away from Home.

![Capabilities](docs/screenshots/capabilities-bento.png)

### Themes

Liquid Glass themes with painted wallpapers, legible at WCAG AA contrast in light and dark.

![Themes](docs/screenshots/themes.png)

## Architecture & measured performance

### The 3-layer isolated orchestrator

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Main as Main session<br/>(always free)
    participant Orch as Isolated orchestrator<br/>(turn stays open)
    participant Workers as Cheap workers
    You->>Main: Task
    Main->>Orch: faro_delegate({ orchestrate: true })
    Note over Main: Sleeps. No intermediate steers reach it.
    par Build
        Orch->>Workers: Build slices
    and Checks
        Orch->>Workers: Checks track
    and Reviews
        Orch->>Workers: One review per slice
    end
    Workers-->>Orch: faro_result({ agents }), collected as a batch
    Orch->>Workers: One fix round, if a review found something
    Orch-->>Main: Final summary: 1 wake-up
    Main-->>You: Push with the result and the next step
```

The main session never sees worker chatter, so it stays cheap and ready for your next request. Every flow is drawn in [docs/FLOWS.md](docs/FLOWS.md).

### Measured on this tree

Node v26.13.1 on win32-x64, with the live `faro-core.wasm` and `faro-native` 0.1.0, measured with `scripts/bench-micro.mjs`, `scripts/bench-ab.mjs`, `scripts/soak-247.mjs`, `scripts/bench-perf.mjs` and `scripts/bench-ram-swarm.mjs`.

| What | Result |
|---|---|
| Turn-1 lead overhead | **1,208 tokens**: 652 open-hook notes + 556 tool schemas. 40 tokens for a Fastlane small task. The longest `mainNote` variant measures 1,223 in `tests/arch-lint.test.mjs`. |
| Quality/price routing vs fixed frontier Opus pricing | **73.02 %** saved (balanced), **80.52 %** (saver), **87.55 %** (fast → balanced → frontier cascade) |
| Check-log compression (vitest, node, tsc) | **92.72 %** fewer tokens on average: 15,021 → 1,094 |
| Rate-limit 429 storms (1,000 storms) | **1,543** wasted retries prevented, **5,851,056** prompt tokens saved; 0-token micro-rungs handle 487 storms |
| Parallel DAG scheduling (cap = 4) | Median makespan speedup over serial: **1.625×** (n = 8), **2.269×** (n = 16), **3.202×** (n = 32; 3.955× p90) |
| Native sidecar vs `git` CLI | `rev-parse HEAD` **17.2×** p50 / 23.5× p95 (2.97 ms vs 51.24 ms) · `status --porcelain` **6.55×** p50 / 9.13× p95 (20.55 ms vs 134.58 ms) · `rev-list --count HEAD` **12.77×** p50 / 19.73× p95 (3.88 ms vs 49.61 ms) |
| WASM accelerator | `estimateTokens` **2.20×** p50 on a 1 MB source corpus, same count as JS (257,741 = 257,741) · `kgrams + winnow` fingerprints **1.74×** p95 |
| Router decision | **0.032 ms** p50 / 0.109 ms p95 over 1,000 `route-sim` calls |
| 24/7 soak | 400 cycles (80 h simulated): **0** errors, 0 unhandled rejections, 0 leaked claims or timers; 2,800 routes at 0.059 ms p50 |
| Plugin activation (`contribute()`, 20 runs) | **0.73–1.20 ms** p50 across measurements (0.61 ms min). WASM init and RAM telemetry are deferred with `setImmediate`; 0 deferred work leaked on unload |
| Resident memory (`server/faro.bundle.js`, 2 s after activation) | **96.7 MB** RSS (26.4 MB heap used; 39.5 MB above Node's 57.2 MB baseline). Replacing JS `@shikijs` with zero-heap Rust/WASM syntax highlighting (`native/faro-core/src/syntax.rs`, a 59,458-byte `.wasm`) removed a ~31–50 MB runtime spike. `RamGuard` (`server/ram-guard.ts`) is telemetry plus idle cleaning of stale caches: **0** artificial caps or throttles |
| Multi-worktree swarm RAM (`scripts/bench-ram-swarm.mjs`: 20 linked worktrees of a 240-file repo) | **+0.0154 MB** heap per extra worktree (0.292 MB extra heap across 19 extra worktrees; 134.1 MB RSS for all 20), **0** refused worktrees. One shared `affected` base, one `cochange` history and one packed `Uint32Array` CSR `twice` corpus (254 KB), keyed by native `common_dir@head` |
| Generative UI parser (`parseGenUi()`, 400 runs) | **0.0013 ms** p95 on plain prose, **0.054 ms** p95 across 5 inline widgets (`table`, `steps`, `kpi`, `chart`, `callout`), inside a 5.55 ms (180 Hz) frame budget |
| 180 Hz CSS pipeline | **0** stepped keyframes, 0 hot `box-shadow` transitions, `content-visibility: auto` on user and assistant turns, `contain: layout style paint`, motion frozen by `data-faro-still` and `prefers-reduced-motion`. This covers Faro's CSS and render work; the frame rate you see still depends on the display and the host's Electron compositor |
| Tool-log condenser (`compressToolOutput`) | **94.1 %** fewer tokens: 5,098 → 300 on a mixed npm, bundler, node-test and diff sample in 6.9 ms, keeping every error, `file:line`, count and exit code |

### The stack

| Folder | Runs in | Holds |
|---|---|---|
| `client/` | Every Paseo app | The UI, written with React Native primitives so one codebase covers desktop, web, iOS and Android. Ships as `client/faro.bundle.js` (~1.92 MB). |
| `server/` | The Paseo daemon | Hooks, routing, fleet, checks and RPCs. Ships as `server/faro.bundle.js` (~2.13 MB, 331 KB smaller without Shiki). |
| `shared/` | Both | Pure logic with no `node:*` imports, held to the invariants in [docs/INVARIANTS.md](docs/INVARIANTS.md). |
| `native/` | Optional accelerators | `faro-core` (Rust → WASM, `server/faro-core.wasm`, 59.5 KB: tokens, fingerprints and zero-heap syntax highlighting for all 14 `SYNTAX_LANGS`) and `faro-native` (Rust sidecar: git, including `common_dir`). Prebuilt for win32-x64, linux-x64, linux-arm64 and darwin-arm64, each checked by SHA-256 against [the manifest](native/faro-native/manifest.json). Without them, Faro falls back to TypeScript and the `git` CLI. |

## Install & first steps

On the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.26.0
```

Faro ships prebuilt, so there's nothing to build and no npm install. To update, install the new tag and run `paseo plugin reload faro`.

Then, in the app:

1. **Settings → Sidebar → View → Faro** to add the sidebar.
2. **Settings → Appearance** to pick a Faro theme.
3. **Settings → Notifications**, and keep plugin notifications on.

First steps:

1. **Type a task on Home** and leave **Auto** on. The model pill shows what Faro picked and why.
2. **Walk away.** When the agent finishes, a push brings the summary and the next step.
3. **Answer from anywhere**: the push, the inbox, the header status button, or Mission Control.
4. **Open the Overview panel** to see what changed and what ran, then Verify, Commit and Open PR.
5. **For bigger work**, pick Orchestrator on Home, or try Arena, Council or Swarm.

## Slash commands

| Command | What it does |
|---|---|
| `/captain <task>` | Open Mission Control with the task drafted for the Captain. |
| `/arena <task>` | Run the same task on several models. |
| `/swarm <task>` | Cheap models split a task and build the parts at once. |
| `/council <decision>` | Models from several vendors debate a decision. |
| `/project <name>: <what to build>` | Create a new folder with git and an agent. |
| `/contract <goal>` | Agree a mission contract before long work. |
| `/btw <question>` | Ask about this thread on the side. A cheap helper reads it and changes nothing. |
| `/interrogate [intent]` | Two vendors try to break your diff. A finding stays only if its command fails again in the repo. |
| `/blast-radius` | What your diff could break, by boundary, with an L1–L5 proof from the project's check. |
| `/verify-setup` | Work out how to launch, drive and check this app end to end, and save it to `.faro/verify.md`. |
| `/inbox [process]` | Open the inbox. Add `process` to take items one at a time. |
| `/mission` | Open Mission Control. |
| `/next` | Open the next agent waiting (Ctrl+Shift+.; unread: Ctrl+Shift+,). |
| `/digest` | Push what's waiting on you now. |
| `/restart` | Save progress and continue in a fresh agent. |
| `/handoff` | Hand this thread to a fresh one, with a note you check. |
| `/branch [turn]` | Start a new thread on its own worktree from before a turn. |
| `/recall <words>` | Search what earlier threads of this project found. |
| `/why <path>[:line]` | See which thread made a line, and what it was asked. |
| `/someday <task>` | Keep a task for when there's spare quota. |
| `/doctor` | Check the setup: CLIs, quotas, keys and the project check. |
| `/onboarding [step]` | Open the setup wizard, optionally at a step: `look`, `router`, `workflow` or `ready`. |

## 24/7 operations & privacy

Faro runs inside the Paseo daemon. For overnight work, run a standalone daemon as a boot service (on Linux, a systemd user unit with linger) and connect every device to it. Faro's state and timers survive a restart. The full runbook is in [docs/OPERATIONS.md](docs/OPERATIONS.md).

There is no telemetry and no account. Faro makes no model call unless a feature says it does, and those calls go to your own providers through Paseo, with secrets masked. What Faro keeps stays on your machines, mostly in `~/.paseo/` on the host.

## Documentation

| Doc | For |
|---|---|
| [docs/README.md](docs/README.md) | Index of all docs |
| [docs/FLOWS.md](docs/FLOWS.md) | Every flow, as diagrams |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Running Faro 24/7 |
| [docs/INVARIANTS.md](docs/INVARIANTS.md) | Formal invariants of `shared/` |
| [OVERVIEW.md](OVERVIEW.md) | Codebase overview |
| [CHANGELOG.md](CHANGELOG.md) | Release history |

## Development

```bash
npm ci
npm run build       # rebuilds both bundles
npm run typecheck
npm test
```

Run `npm run build` before committing. A test fails when a committed bundle doesn't match its source.

## Credits

- [Paseo](https://paseo.sh) for the app and the plugin API.
- Working patterns from [Superpowers](https://github.com/obra/superpowers), poteto's pstack (the source of Interrogate, Blast radius and Verify setup) and `/sharpen`, Karpathy's notes on working with LLMs, and Anthropic's writing on long-running agent harnesses.
- Ideas borrowed from other agent workspaces: Capy, Orca, T3 Code, Factory Droid, Conductor, Emdash, Nimbalyst, Warp and Cursor's agents.
- The paintings were generated for Faro.
- Vendor marks are vector copies from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)

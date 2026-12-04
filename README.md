# Faro

**Run many coding agents without watching them.** Faro is a [Paseo](https://paseo.sh) plugin. Your agents report back when they finish and ask only when they need you, and their work is checked before anything merges.

![Home](docs/screenshots/home.jpg)

**v1.23.0** · Paseo 0.18 or later · Claude Code, Codex and OpenCode · desktop, web, iOS and Android · MIT

<sub>Screenshots come from a demo host with made-up projects, taken on Faro 1.11. Home, the sidebar and the panels look different now.</sub>

[Why Faro](#why-faro) · [What it does](#what-it-does) · [Install](#install) · [First steps](#first-steps) · [Commands](#commands) · [How it's built](#how-its-built) · [Running it 24/7](#running-it-247) · [Privacy](#privacy) · [Documentation](#documentation) · [Development](#development)

---

## Why Faro

Most agent apps assume you sit in front of them and read every chat. In practice you start five agents, walk away, and come back to a wall of "Done". Faro is built for the other way of working:

1. **Agents report to you.** When one finishes you get a push with its summary and its next step, or with its question and the options. If it claimed success without running a check, the push says so.
2. **Only what needs you rises, at its own volume.** Every notice has a level, from a quiet dot to a critical one that always breaks through.
3. **No model reads your agents to do this.** Summaries, questions and options are parsed from the agent's last answer. That costs no extra tokens, and nothing leaves the machine.
4. **A claim is checked, not trusted.** Under an answer that changed files, a card lists what actually ran. It reads Verified only when a check passed after the last edit.

## What it does

| Area | What you get |
|---|---|
| **Your attention** | One [inbox](docs/FEATURES.md#inbox) for approvals, questions and failures. Every notice has a [level](docs/FEATURES.md#levels), from passive to critical. [Pushes](docs/FEATURES.md#notifications) carry the summary, the question or the next step, plus a quiet digest. A [sidebar](docs/FEATURES.md#sidebar) puts Needs you on top. [Mission Control](docs/FEATURES.md#mission-control) shows every agent at once. You can [answer in one tap](docs/FEATURES.md#one-tap-answers), and [Rule of Two](docs/FEATURES.md#rule-of-two) guards risky requests. |
| **Models and routing** | [Auto](docs/FEATURES.md#routing-and-delegation) picks the provider, model and effort for each task from the quota each subscription has left, and learns which models work for you. The main agent hands build and search work to cheap models, and on OpenCode Faro [only uses free or cheap ones](docs/FEATURES.md#routing-and-delegation), falling back to a model's free twin when a gateway runs out. Home starts a [Single agent or an Orchestrator](docs/FEATURES.md#home). You can keep chosen vendors out of delegation, and Faro can start the spec checks itself. Quota limits and outages can move the work to [another account or vendor](docs/FEATURES.md#accounts-and-credits). |
| **Many models, one task** | A [Council](docs/FEATURES.md#council) has 2–4 models debate a decision. An [Arena](docs/FEATURES.md#arena) gives several models the same task and lets the check pick the winner. A [Swarm](docs/FEATURES.md#swarm) splits a big task across cheap models, then checks and merges each step. The [Captain](docs/FEATURES.md#mission-control) and [mission contracts](docs/FEATURES.md#contracts-and-questions) keep long work on track. [Someday](docs/FEATURES.md#someday) spends quota that would otherwise expire. |
| **Proof before merge** | [Evidence](docs/FLOWS.md#evidence-under-an-answer) under every answer. A [proof lab](docs/FLOWS.md#proof-lab) in a throwaway copy: [do the tests bite](docs/FLOWS.md#do-the-tests-bite), [lines no test ran](docs/FLOWS.md#lines-no-test-ran), [new type and lint errors](docs/FLOWS.md#new-problems), [does it still start](docs/FLOWS.md#does-it-start), [build size](docs/FLOWS.md#build-size), [faster or slower](docs/FLOWS.md#faster-or-slower). |
| **Safety** | Merges are held on [a leaked key or a made-up package](docs/FLOWS.md#safety-checks) and on [migrations that drop data](docs/FLOWS.md#data-at-risk). Faro also flags [API changes that break clients](docs/FLOWS.md#breaking-for-clients), [your team's house rules](docs/FLOWS.md#house-checks), [callers a change left behind](docs/FLOWS.md#callers-not-updated), [code written twice](docs/FLOWS.md#written-twice) and [settings a change needs](docs/FLOWS.md#settings-the-change-needs). A [collision radar](docs/FLOWS.md#collision-radar) warns before two branches clash. |
| **Review and ship** | The [Overview panel](docs/FEATURES.md#overview-panel) shows a branch's changes, review, Verify, Commit and Open PR. A [guided review](docs/FLOWS.md#guided-review) comes from another vendor. You can [split a branch into a stack](docs/FLOWS.md#split-into-a-stack). The pull request carries [Checked by Faro](docs/FLOWS.md#checked-by-faro), and Faro can [look after it](docs/FLOWS.md#look-after-this-pr) until it merges. |
| **Memory and history** | [Project memory](docs/FEATURES.md#project-memory) of what earlier threads found. [Which thread wrote each line](docs/FEATURES.md#why-is-this-line-here). [Where a turn's time went](docs/FEATURES.md#where-the-time-went). [The cost of each turn, with Rewind and Restore](docs/FEATURES.md#turns-cost-and-undo). |
| **Look** | Sixteen painted [themes](docs/FEATURES.md#themes), each light and dark, behind frosted glass, with text that meets WCAG AA contrast. |

Everything above, area by area: **[Features](docs/FEATURES.md)**. How each piece runs, as diagrams: **[Flows](docs/FLOWS.md)**.

## Install

On the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.23.0
```

There is nothing to build and nothing to install with npm: the repository carries Faro prebuilt. Then, in the app:

1. **Settings → Sidebar → View → Faro** for the sidebar.
2. **Settings → Appearance** to pick a Faro theme.
3. **Settings → Notifications**: keep plugin notifications on.

To update, install the new tag and run `paseo plugin reload faro`. Requirements, a checkout install and updates are covered in [Running Faro](docs/OPERATIONS.md#install).

## First steps

1. **Type a task on Home** and leave **Auto** on. The model pill shows which model Faro picked, and why.
2. **Walk away.** When the agent finishes, a push brings its summary and next step. A question comes with its options as buttons.
3. **Answer from wherever you are**: the push, the inbox, the status button in the header, or Mission Control.
4. **Open the Overview panel** to see what changed and what really ran, then Verify, Commit and Open PR.
5. **For bigger work**, try Arena (several models race), Council (several models decide) or Swarm (cheap models build the parts at once).

## Commands

| Command | Does |
|---|---|
| `/captain <task>` | Open Mission Control with the task drafted for the Captain. |
| `/arena <task>` | The same task, several models. |
| `/swarm <task>` | A bigger task, split and built by cheap models at once. |
| `/council <decision>` | Several models debate a decision. |
| `/project <name>: <what to build>` | A new folder with git and an agent. |
| `/contract <goal>` | Agree a mission contract before long work. |
| `/btw <question>` | Ask about this thread on the side. A cheap helper reads it and changes nothing. |
| `/inbox`, `/mission`, `/next` | Open the inbox, Mission Control, or the next agent waiting. |
| `/digest` | Push what waits on you now. |
| `/restart`, `/handoff`, `/branch [turn]` | Continue in a fresh agent, hand the thread off, or branch from before a turn. |
| `/recall <words>`, `/why <path>[:line]` | Search what earlier threads found; see which thread made a line. |
| `/someday <task>` | Keep a task for when there's spare quota. |
| `/doctor` | Check the setup: CLIs, quotas, keys, paintings, the project check. |

Every command and keyboard shortcut is listed in [Features → Commands and keys](docs/FEATURES.md#commands-and-keys).

## How it's built

| Layer | Technology |
|---|---|
| Host | [Paseo](https://paseo.sh) 0.18 plugin API (`@getpaseo/plugin`): app and daemon contributions, lifecycle hooks, RPCs, agent tools over MCP |
| App side (`client/`) | TypeScript, React 19 with React Native 0.81 primitives (one codebase for desktop, web, iOS and Android), TanStack Query |
| Daemon side (`server/`) | TypeScript on Node, Paseo's client API, `git`, and the GitHub CLI for pull requests and CI |
| Shared (`shared/`) | Pure TypeScript used by both sides: Zod contracts, the router, the recap parser, levels, plan and diff readers |
| Build | esbuild 0.25 with Paseo's own settings produces two committed bundles; TypeScript 5.9 typechecks |
| Bundled libraries | Shiki (diff colours, daemon side), uFuzzy (search, app side) |
| Tests | 121 `node:test` suites against the TypeScript sources; CI on Ubuntu and Windows |
| Agents | Claude Code, Codex and OpenCode (DeepSeek, Gemini and others through OpenCode); optional Gemini Decision 1 to name unclear tasks |

About 129,000 lines of TypeScript (app 60K, daemon 34K, shared 35K) and 39,000 lines of tests.

```
paseo-faro/
├─ index.client.tsx   app entry: re-exports client/faro.bundle.js
├─ index.server.ts    daemon entry: re-exports server/faro.bundle.js
├─ client/            screens, sidebar, panels, composer items, chat cards, themes
│  ├─ home/           Home and its composer
│  └─ i18n/           Spanish strings
├─ server/            hooks, RPCs, agent tools, notifications, timers
├─ shared/            contracts and pure logic both sides use
├─ tests/             node:test suites
├─ scripts/           build.mjs (the bundles), gen_themes.py (the theme table)
├─ assets/            wallpapers
└─ docs/              features, flows, reference, architecture, operations, privacy, development
```

It is one package on purpose. Paseo loads a plugin from one folder with one app entry and one daemon entry. `shared/` is already the common layer, so splitting into a monorepo would add a build per package and nothing for users. More in [Architecture](docs/ARCHITECTURE.md).

## Running it 24/7

Faro runs inside the Paseo daemon, so it is up whenever the daemon is. The desktop app's daemon stops with the app. For agents that work overnight, run a standalone daemon as a service that starts at boot and restarts on its own (on Linux, a systemd user unit with linger), and connect every device to it. Faro keeps its state on disk and picks it up after a restart, and its timers (schedules, the PR watch, the digest, Someday) start on their own, with no app connected. [Running Faro](docs/OPERATIONS.md#running-it-247) has a unit file and what survives a restart.

## Privacy

There is no telemetry and no account. Faro makes no model call unless a feature says it does, and those calls go to your own providers through Paseo, with secrets masked. What Faro keeps stays on your own machines, mostly in `~/.paseo/` on the host. Details, file by file: [Faro and your data](docs/PRIVACY.md).

## Documentation

| Document | What's in it |
|---|---|
| [Features](docs/FEATURES.md) | Everything Faro does, area by area, plus every command and shortcut |
| [Flows](docs/FLOWS.md) | Every path Faro takes as the code runs it: the big picture and 85 flows in 14 groups |
| [Reference](docs/REFERENCE.md) | Settings, per-repo `.faro/config.json`, agent tools, hooks, RPCs, metadata and files |
| [Architecture](docs/ARCHITECTURE.md) | Where the code runs, which hook drives which flow, the file map, the build |
| [Running Faro](docs/OPERATIONS.md) | Install, update, running 24/7, health checks and known limits |
| [Faro and your data](docs/PRIVACY.md) | What is kept, where, and what can leave the machine |
| [Developing Faro](docs/DEVELOPMENT.md) | Build, test and release |
| [Changelog](CHANGELOG.md) | What changed in each version |

## Development

```bash
npm ci
npm run build       # the two bundles
npm run typecheck
npm test
```

Run `npm run build` before committing: a test fails when a committed bundle doesn't match the source. See [Developing Faro](docs/DEVELOPMENT.md).

## Credits

- [Paseo](https://paseo.sh) for the app and the plugin API.
- Working patterns from [Superpowers](https://github.com/obra/superpowers), poteto's pstack and `/sharpen`, Karpathy's notes on working with LLMs, and Anthropic's writing on long-running agent harnesses.
- Ideas borrowed from other agent workspaces: Capy, Orca, T3 Code, Factory Droid, Conductor, Emdash, Nimbalyst, Warp and Cursor's agents.
- The paintings were generated for Faro.
- The vendor marks are vector copies from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)

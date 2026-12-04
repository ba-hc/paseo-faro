# Faro

**Run many coding agents without watching them.** Faro is a [Paseo](https://paseo.sh) plugin. Your agents report back when they finish and ask only when they need you, and their work is checked before anything merges.

![Home](docs/screenshots/home.jpg)

**v1.24.0** · Paseo 0.18 or later · Claude Code, Codex and OpenCode · desktop, web, iOS and Android · MIT

<sub>Screenshots come from a demo host with made-up projects, taken on Faro 1.11. Home, the sidebar and the panels look different now.</sub>

[Install](#install) · [First steps](#first-steps) · [Commands](#commands) · [Documentation](#documentation) · [Development](#development)

---

## Why Faro

Most agent apps assume you sit in front of them and read every chat. In practice you start five agents, walk away, and come back to a wall of "Done". Faro is built for the other way of working:

1. **Agents report to you.** When one finishes you get a push with its summary and its next step, or with its question and the options. If it claimed success without running a check, the push says so.
2. **Only what needs you rises, at its own volume.** Every notice has a level, from a quiet dot to a critical one that always breaks through.
3. **No model reads your agents to do this.** Summaries, questions and options are parsed from the agent's last answer. That costs no extra tokens, and nothing leaves the machine.
4. **A claim is checked, not trusted.** Under an answer that changed files, a card lists what actually ran. It reads Verified only when a check passed after the last edit.

## What it does

- **Your attention:** one inbox for approvals, questions and failures, levelled notices, pushes with the summary or the question, Mission Control, one-tap answers and Rule of Two.
- **Models and routing:** Auto picks provider, model and effort per task from remaining quota; cheap workhorses build and search; on OpenCode only free or cheap models.
- **Many models, one task:** Council, Arena and Swarm.
- **Proof before merge:** evidence under every answer, a [proof lab](docs/FLOWS.md#proof-lab) and [safety checks](docs/FLOWS.md#safety-checks).
- **Review and ship:** the Overview panel, a [guided review](docs/FLOWS.md#guided-review) from another vendor, Verify, Commit and Open PR.

How each piece runs, as diagrams: **[Flows](docs/FLOWS.md)**.

## Install

On the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.24.0
```

There is nothing to build and nothing to install with npm: the repository carries Faro prebuilt. Then, in the app:

1. **Settings → Sidebar → View → Faro** for the sidebar.
2. **Settings → Appearance** to pick a Faro theme.
3. **Settings → Notifications**: keep plugin notifications on.

To update, install the new tag and run `paseo plugin reload faro`.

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

## How it's built

A [Paseo](https://paseo.sh) 0.18 plugin in TypeScript: `client/` runs in every app (React Native primitives, so one codebase covers desktop, web, iOS and Android), `server/` runs in the daemon, and `shared/` is the pure logic both use. Two prebuilt bundles are committed, so installing needs no build.

## Running it 24/7

Faro runs inside the Paseo daemon. For overnight work, run a standalone daemon as a boot service (on Linux, a systemd user unit with linger) and connect every device to it. Faro's state and timers survive a restart.

## Privacy

There is no telemetry and no account. Faro makes no model call unless a feature says it does, and those calls go to your own providers through Paseo, with secrets masked. What Faro keeps stays on your own machines, mostly in `~/.paseo/` on the host.

## Documentation

[Docs index](docs/README.md) · [Flows](docs/FLOWS.md) · [Running Faro](docs/OPERATIONS.md) · [Changelog](CHANGELOG.md)

## Development

```bash
npm ci
npm run build       # the two bundles
npm run typecheck
npm test
```

Run `npm run build` before committing: a test fails when a committed bundle doesn't match the source.

## Credits

- [Paseo](https://paseo.sh) for the app and the plugin API.
- Working patterns from [Superpowers](https://github.com/obra/superpowers), poteto's pstack and `/sharpen`, Karpathy's notes on working with LLMs, and Anthropic's writing on long-running agent harnesses.
- Ideas borrowed from other agent workspaces: Capy, Orca, T3 Code, Factory Droid, Conductor, Emdash, Nimbalyst, Warp and Cursor's agents.
- The paintings were generated for Faro.
- The vendor marks are vector copies from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)

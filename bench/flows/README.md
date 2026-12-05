# Flow bench

Short benchmarks that run every Faro flow against the same job done by **one main model alone**.
The contract between the runner and the flow modules is [`CONTRACT.md`](./CONTRACT.md); read it
before adding a flow.

- **faro arm:** the Faro flow on the bench daemon (a plugin RPC, a Faro agent tool, or `paseo run`
  with Faro's hooks, routing and notes).
- **plain arm:** one `opencode run --agent build -m opencode-go/deepseek-v4.1-flash#max --format json --auto`
  in the same kind of folder, with the task tool disabled.
- **No model judges:** every flow scores its own canned answer with pure code.

## Sync to the VPS and start the bench daemon

The plugin deploy already copies this repo to `~/Work/paseo-faro-bench`; the bench folder is
`~/Work/paseo-faro-bench/bench/flows`. On a Linux host:

```bash
export PATH="$HOME/.local/share/mise/installs/node/26.13.0/bin:$HOME/.local/bin:$PATH"
~/.cache/kata-runner/bench-daemon.sh start
export PASEO_HOME="$HOME/.paseo-bench"          # only the bench daemon, never ~/.paseo
cd ~/Work/paseo-faro-bench
node bench/flows/run.mjs --list                 # sanity check: the flows arrived
```

`PASEO_HOME` is the bench daemon home (`ws://127.0.0.1:6797/ws`, no password). The runner pins
`~/.paseo-bench` for `paseo run` itself (set `FARO_BENCH_HOME` only if your bench home differs), so a
shell that points `PASEO_HOME` at `~/.paseo` still cannot send the bench at the user's own daemon.
Never point it at `~/.paseo`.

## Run

```bash
# every flow, both arms, three items in parallel across flows
node bench/flows/run.mjs --round fl1

# only these flows / items / arms
node bench/flows/run.mjs --round fl1 --flows council,hive --items q1,q2 --arms faro,plain
node bench/flows/run.mjs --round fl1 --flows _example      # the runner's own smoke example
```

| flag | meaning |
|---|---|
| `--round <id>` | required to run; results go under `~/.cache/kata-runner/flows/<id>` |
| `--flows a,b` | flow ids; default is every `flows/*.mjs` not starting with `_` |
| `--arms faro,plain` | default both; smoke flows always run the faro arm only |
| `--par <n>` | items in parallel across flows (default 3); an item's two arms never overlap |
| `--items q1,q2` | only these item ids (a flow without one simply skips it) |
| `--list` | print flow id, kind, per-arm limit and item count |
| `--dry` | validate every module's shape and its optional `dry(ctx)` RPC inputs; starts nothing |

`--dry` imports each flow and calls `flow.dry(ctx)` when it exports one. In that ctx,
`ctx.rpc(method, input)` parses `input` with the real zod contract from `shared/*.ts` and returns
the parsed input; it never contacts the daemon. Everything that would start work throws.

Each item gets a fresh `git init` + commit folder:
`~/Work/katas/flows-<round>-<arm>-<flow>-<item>-<rand6>`. A flow's `setup(ctx, item)` runs once per
arm (so each arm gets its own folder) and may return `{ cwd }`; `faro`/`plain` receive that prep
value. The runner measures `ms` around `setup` plus the arm and reads the cost afterwards.

A broken flow, item or arm records `error`, writes its result, and the round continues.

## Results and report

```
~/.cache/kata-runner/flows/<round>/
  progress.log              one line per finished arm
  run.log                   timestamped ctx.log lines
  DONE                      written after the last item
  <flow>/<item>/<arm>.json  { ms, usd, tokens, sessions, score|pass, details, output, error }
```

Every arm JSON also carries `flow`, `title`, `item`, `arm` and `kind`. `output` is the first 4 KB.
`FARO_FLOWBENCH_OUT` moves the results root and `FARO_FLOW_KATAS` moves the work folders; the unit
tests use both to stay inside a temp directory.

```bash
node bench/flows/report.mjs fl1          # markdown: per flow per arm, then totals and smoke
node bench/flows/report.mjs fl1 --json   # the same data as JSON
```

The report shows, per arm: items, mean score (`sum(score)/sum(max)`), total minutes, USD, fresh
tokens (input + output + reasoning, not cache reads) and error count. The verdict compares Faro
with plain on score (higher wins), time (lower wins) and cost (lower wins); ties are within a
relative 1e-6. Smoke flows are listed as PASS/FAIL.

## Cost

`prices.json` prices models in `$/MTok` as `[input, output, cache read]`. `ctx.cost(cwd)` reads the
OpenCode usage database read-only (`node:sqlite`), counts every session whose directory is inside
`cwd`, and prices input, output + reasoning, and cache reads. A model missing from `prices.json`
is priced as flash and listed in `unknownModels`. The bench daemon and the plain arm share
`~/.local/share/opencode/opencode.db`; the runner also probes `$OPENCODE_DB`, `$XDG_DATA_HOME`,
`~/.paseo/opencode-state` and `~/.paseo-bench/**` for an `opencode.db`.

## Adding a flow

1. Read [`CONTRACT.md`](./CONTRACT.md).
2. Create `bench/flows/flows/<id>.mjs` (ESM, Node built-ins only, default export). `id` must equal
   the file name, `limitS` must be ≤ 900, and `title` must be a heading in `docs/FLOWS.md` (2.0) or `docs/archive/FLOWS-1.x.md` (the 1.x flows).
3. Put the fixture at `bench/flows/fixtures/<flow>/…`, under 30 KB, Node-only, `npm test` =
   `node --test`. Hidden answers belong in the flow module or in `answers.json` **outside** the
   folder the agents see.
4. Make `score(item, result, prep)` pure and synchronous; it returns `{ score, max, details }` for
   a quality flow or `{ pass, details }` for a smoke flow.
5. Optionally export `async dry(ctx)` that calls `ctx.rpc(method, input)` for every RPC the flow can
   build, so `--dry` catches a bad input before a round.
6. Run the unit tests:

```bash
node --no-warnings --import ./tests/register.mjs --test tests/flowbench-harness.test.mjs
```

## The example

`flows/_example.mjs` is a smoke flow the runner skips by default. It checks the ctx plumbing
(workdir, write/read) and demonstrates `dry(ctx)`. Run it with `--flows _example`.

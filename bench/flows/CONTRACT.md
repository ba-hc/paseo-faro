# Flow bench contract

Short benchmarks that run every Faro flow against the same work done by **one main model alone**,
on the bench daemon of the VPS. Models: `opencode-go/deepseek-v4.1-flash` only. **Never Claude, never a
model judge**: every score is computed by code from fixtures with known answers.

## Where it runs

- a Linux host with Node 26, and `paseo` and `opencode` on `PATH`
  with `$HOME/.local/bin`.
- Bench daemon only: `PASEO_HOME=$HOME/.paseo-bench`, WebSocket `ws://127.0.0.1:6797/ws`, no password,
  started with `~/.cache/kata-runner/bench-daemon.sh start`. **Never** touch `~/.paseo` (the user's own daemon).
- The plugin under test is `~/Work/paseo-faro-bench` (a copy of this repo); this folder is at
  `~/Work/paseo-faro-bench/bench/flows`.
- Work folders: `~/Work/katas/flows-<round>-<arm>-<flow>-<item>-<rand6>`, each a fresh `git init` + commit of a fixture.
- Results: `~/.cache/kata-runner/flows/<round>/<flow>/<item>/<arm>.json`.

## Arms

- `faro`: the Faro flow itself (a plugin RPC, a Faro agent tool, or `paseo run` on the bench daemon so Faro's
  hooks, routing and notes apply). Lead model when one is needed: provider `opencode`, model
  `opencode-go/deepseek-v4.1-flash`, thinking `max`, mode `build`.
- `plain`: the same job done by one `opencode run --agent build -m opencode-go/deepseek-v4.1-flash#max --format json --auto`
  in the same kind of folder, with the task tool disabled
  (`OPENCODE_CONFIG_CONTENT='{"agent":{"build":{"tools":{"task":false},"permission":{"task":"deny"}}}}'`, `PASEO_HOME` unset).
  When the Faro flow answers a question (council, routing), the plain arm gets the same
  question as a prompt and must answer in the same machine-readable format.

## Flow module (`bench/flows/flows/<id>.mjs`, ESM, no dependencies beyond Node built-ins)

```js
export default {
  id: "council",                       // unique, kebab-case, = file name
  title: "Council rounds",             // the heading it covers, in docs/FLOWS.md or docs/archive/FLOWS-1.x.md
  kind: "quality",                     // "quality": both arms, scored. "smoke": faro arm only, asserted.
  limitS: 600,                         // per arm per item, at most 900
  items: [{ id: "q1", /* any data */ }],
  async setup(ctx, item) { return { cwd: await ctx.workdir(item.id, "council/base") }; }, // optional
  async faro(ctx, item, prep) { return { output: "...", meta: {} }; },
  async plain(ctx, item, prep) { return { output: "...", meta: {} }; },   // quality only
  score(item, result, prep) { return { score: 0.75, max: 1, details: "3/4 seeded bugs" }; },  // pure, sync
  // smoke only: return { pass: true|false, details } from score().
};
```

`score` must be deterministic and pure (no I/O, no model), so the unit tests can feed it canned results.

## `ctx` (implemented by `bench/flows/lib.mjs`)

| Member | What it does |
|---|---|
| `ctx.round`, `ctx.arm`, `ctx.flow`, `ctx.item` | Identifiers of the current run. |
| `ctx.log(...args)` | Timestamped line to the run log. |
| `await ctx.workdir(name, fixture)` | Copies `bench/flows/fixtures/<fixture>` to a fresh work folder, `git init` + commit, returns its absolute path. |
| `await ctx.workspace(cwd)` | Registers/opens the folder on the bench daemon, returns `{ projectId, workspaceId }` for RPCs that need them. |
| `await ctx.rpc(method, input)` | `invokePluginRpc("faro", method, input)` on the bench daemon (method names as in `shared/*.ts` `defineRpc({ name })`, e.g. `faro.hive.start`). Throws on error. |
| `await ctx.poll(fn, { everyS, limitS })` | Calls `fn()` until it returns a truthy value or the limit passes (then throws `timeout`). |
| `await ctx.paseoRun({ cwd, prompt, title, model?, thinking?, settleS? })` | `paseo run` on the bench daemon (defaults: opencode, flash, max, build), then waits until no agent under `cwd` has been busy for `settleS` (default 60). Returns `{ agentId, text, ms }` (`text` = the lead's last answer). `model: null` leaves the pick to Faro's router. |
| `await ctx.plainRun({ cwd, prompt, title })` | The plain arm's `opencode run` (see Arms). Returns `{ text, ms }`. |
| `await ctx.agentText(agentId)` | Last assistant answer of a Paseo agent. |
| `await ctx.agents(cwd)` | Paseo agents whose cwd is inside `cwd`: `{ id, provider, model, status, title, parentAgentId, metadata }[]`. |
| `await ctx.sh(cmd, { cwd, timeoutS })` | Runs a shell command, returns `{ code, out }` (stdout+stderr, last 64 KB). |
| `await ctx.cost(cwd)` | Tokens and USD of every OpenCode session whose directory is inside `cwd` (both arms land in `~/.local/share/opencode/opencode.db`), priced from `prices.json` (flash: 0.15 in / 0.60 out+reasoning / 0.003 cache read, $/MTok; unknown models priced as flash and listed in `unknownModels`). Returns `{ usd, tokens: { input, output, reasoning, cacheRead }, sessions, unknownModels }`. |
| `ctx.readFile(cwd, rel)` / `ctx.writeFile(cwd, rel, text)` | Small helpers. |

The runner records for every arm: `{ ms, usd, tokens, sessions, score|pass, details, output (first 4 KB), error }`.
`ms` and cost are measured by the runner around `setup`+`faro`/`plain`; flows never compute them.

## Runner

```
node bench/flows/run.mjs --round fl1 [--flows council,hive] [--arms faro,plain] [--par 3] [--items q1,q2]
node bench/flows/report.mjs fl1            # markdown: per flow, per arm: score, minutes, USD, tokens, verdict
node bench/flows/run.mjs --list            # every flow, kind, items, limit
```

Items of different flows run in parallel up to `--par` (default 3); one item's two arms never overlap.
A flow that throws records `error` and the run goes on. `--dry` validates every module (shape, item ids,
RPC inputs against the real zod schemas from `shared/*.ts`) without starting anything.

## Fixtures

`bench/flows/fixtures/<flow>/...`: small, self-contained, Node-only projects (`npm test` = `node --test`),
each under 30 KB. Hidden answers (expected bugs, expected callers, decision keys) live in the flow module
or in `fixtures/<flow>/answers.json`, **never inside the folder the agents see**.

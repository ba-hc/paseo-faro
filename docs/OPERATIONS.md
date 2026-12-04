# Running Faro

How to install Faro, keep it up to date, run it around the clock and know where its edges are.

- [Install](#install)
- [Update](#update)
- [Running it 24/7](#running-it-247)
- [Checking that it's healthy](#checking-that-its-healthy)
- [Known limits](#known-limits)

---

## Install

**You need** Paseo 0.18 or later, and at least one agent provider set up in the daemon: Claude Code, Codex or OpenCode. Routing, councils and arenas get better with more than one vendor. `git` is required for anything that touches a repository. The GitHub CLI (`gh`, signed in) is optional and powers the pull request, CI and issue features.

On the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.23.0
```

Or from a checkout: `paseo plugin install /absolute/path/to/paseo-faro`. Either way there is nothing to install with npm. The repository carries Faro already built, one file for the app and one for the daemon. The app's file includes uFuzzy (search) and the daemon's includes Shiki (code colours).

Then, in the app:

1. **Settings → Sidebar → View → Faro** for the sidebar.
2. **Settings → Appearance** to pick a Faro theme, or choose one in Faro's settings.
3. **Settings → Notifications**: keep plugin notifications on. You can leave Paseo's own "Agent finished" off; Faro's is more useful.

Each host runs its own Faro: install it on every daemon you connect to.

## Update

Install the new tag, or pull your checkout, then reload:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref vX.Y.Z   # or: git pull in the checkout
paseo plugin reload faro
```

There is no build step and no `npm` on update: the bundles are in the repository. A reload takes a few seconds, while Paseo compiles the plugin. Agents keep running; Faro's panels come back when it's ready. What changed in each version is in the [changelog](../CHANGELOG.md).

## Running it 24/7

Faro has no process of its own. It runs inside the Paseo daemon, so it is up exactly when the daemon is up.

- **The desktop app's daemon** runs while the app is open. That's fine for a laptop, but not for agents that work overnight.
- **A standalone daemon** keeps running with no app open, and every device (desktop, web, phone) connects to it. On Linux, run it as a systemd user service that starts at boot and restarts on its own:

```ini
# ~/.config/systemd/user/paseo-daemon.service
[Unit]
Description=Paseo daemon
After=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
ExecStart=%h/.local/bin/paseo daemon run
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now paseo-daemon.service
loginctl enable-linger "$USER"     # keep user services running with nobody logged in
```

Make sure the unit's `PATH` reaches your agent CLIs (`claude`, `codex`, `opencode`), `git` and `gh`, for example with an `Environment=PATH=…` drop-in. A `MemoryHigh=` / `MemoryMax=` drop-in keeps a runaway agent from taking the whole machine down, and `OnFailure=` can alert you when the unit fails.

**What survives a daemon restart.** Settings, levels and Always rules live in Paseo's plugin settings. The rest of Faro's state is in `~/.paseo/faro-*.json` and `~/.paseo/faro-*.jsonl`: repo trust, the routing record, project memory, provenance, schedules, Someday and turn times. After a restart:

- A swarm that was running reads **Stopped**. Its worktrees and merged steps are still there.
- A thread group in flight loses its single "all done" push. Each thread still pushes its own finish.
- Faro asks again about files a thread created before the restart.
- The collision radar starts its "since when" clock again.

**Timers start on their own.** Paseo 0.18 gives a plugin its API only inside a hook or an RPC, never at load. So when nothing has reached Faro 15 seconds after it loads (no app connected, no agent at work), Faro opens a connection of its own to the local daemon, the way the `paseo` CLI does: the address from the daemon's pid file and the local credential in Paseo's home, both read through Paseo's own modules. The schedules, the PR watch, the digest, quota pace pushes and Someday harvesting run on it from the first minute. The first hook or RPC brings the plugin's own API, and the timers move to it; Faro's connection closes 30 seconds later. A host left alone right after a reboot runs its first scheduled job on time. The plugin log says which happened:

- `Faro: timers started on a connection of their own, until the first hook.`
- `Faro: timers moved to the plugin's own API.`
- `Faro: timers wait for the first activity (…)`: this Paseo couldn't give Faro a connection (five tries, a minute apart). The timers start with the first activity, as before 1.21.1.

The idle-workspace sweep isn't a timer: it runs, throttled, when Faro is called.

**Load time.** Each daemon start or plugin reload compiles Faro: about 2.5 s on a fast Windows machine and about 4 s on a small Linux VPS. Paseo compiles plugins one at a time, in the order of `plugins` in `~/.paseo/config.json`, after its own. Listing `faro` first makes it ready before the others.

## Checking that it's healthy

```bash
paseo plugin ls                 # faro: running, enabled
paseo plugin logs faro          # "Loading plugin" … "Plugin ready", and any Faro: error lines
```

In the app, `/doctor` checks the setup: the agent CLIs, quotas, the decision model's key, the paintings and the project check. The daemon's own log is `~/.paseo/daemon.log`.

## Native git sidecar

On Linux arm64 Faro ships `native/faro-native`, one process that answers the git reads Faro makes most (top, head, status) instead of a `git` process per read. It starts only when the binary's SHA-256 matches `native/faro-native/manifest.json`. Each kind of read is compared with the git CLI for its first three answers and turned off if they ever disagree, and a crash restarts it once. Other platforms use the git CLI as before.

- `FARO_NATIVE=0` in the daemon's environment turns it off.
- `FARO_NATIVE_BIN` and `FARO_NATIVE_MANIFEST` point at another build and manifest. `node scripts/build-native.mjs` builds one (needs Rust).

The Spanish interface is served by the daemon since 1.23 (`faro.i18n.pack`), so the app's bundle carries English only. The first Spanish load on a host shows English until the table arrives; after that it is cached.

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

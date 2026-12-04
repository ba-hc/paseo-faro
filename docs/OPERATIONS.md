# Running Faro

How to install Faro, keep it up to date, run it around the clock and know where its edges are.

## Install

**You need** Paseo 0.18 or later and at least one agent provider set up in the daemon: Claude Code, Codex or OpenCode. Routing, councils and arenas get better with more than one vendor. `git` is required for anything that touches a repository; the GitHub CLI (`gh`, signed in) powers the pull request, CI and issue features.

On the machine that runs the Paseo daemon:

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.23.0
```

Or from a checkout: `paseo plugin install /absolute/path/to/paseo-faro`. Either way there is nothing to install with npm: the repository carries Faro prebuilt.

Then, in the app:

1. **Settings → Sidebar → View → Faro** for the sidebar.
2. **Settings → Appearance** to pick a Faro theme.
3. **Settings → Notifications**: keep plugin notifications on. You can leave Paseo's own "Agent finished" off; Faro's is more useful.

Each host runs its own Faro: install it on every daemon you connect to.

## Update

```bash
paseo plugin install git:ba-hc/paseo-faro --ref vX.Y.Z   # or: git pull in the checkout
paseo plugin reload faro
```

No build and no `npm` on update. Agents keep running during the reload; Faro's panels come back when it's ready. What changed: the [changelog](../CHANGELOG.md).

## Running it 24/7

Faro runs inside the Paseo daemon, so it is up exactly when the daemon is. The desktop app's daemon stops with the app; for agents that work overnight, run a standalone daemon that every device connects to. On Linux, a systemd user service that starts at boot and restarts on its own:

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

Make sure the unit's `PATH` reaches your agent CLIs (`claude`, `codex`, `opencode`), `git` and `gh`, for example with an `Environment=PATH=…` drop-in. A `MemoryHigh=` / `MemoryMax=` drop-in keeps a runaway agent from taking the machine down, and `OnFailure=` can alert you.

**After a restart.** Faro's state is on disk (`~/.paseo/faro-*`) and is picked up again. What lived only in memory is lost: a running swarm reads **Stopped** (its worktrees and merged steps stay), a thread group loses its single "all done" push, and the collision radar starts its clock again.

**Timers start on their own.** When nothing reaches Faro shortly after it loads, it opens its own local connection for the schedules, the PR watch, the digest and Someday, and hands over to the plugin's API at the first hook. The plugin log says which happened:

- `Faro: timers started on a connection of their own, until the first hook.`
- `Faro: timers moved to the plugin's own API.`
- `Faro: timers wait for the first activity (…)`: this Paseo couldn't give Faro a connection; the timers start with the first activity.

**Load time.** Paseo compiles plugins one at a time, in the order of `plugins` in `~/.paseo/config.json`, after its own. List `faro` first to have it ready before the others.

## Checking that it's healthy

```bash
paseo plugin ls                 # faro: running, enabled
paseo plugin logs faro          # "Loading plugin" … "Plugin ready", and any Faro: error lines
```

In the app, `/doctor` checks the agent CLIs, quotas, the decision model's key, the paintings and the project check. The daemon's own log is `~/.paseo/daemon.log`.

## Native git sidecar

On Linux arm64 Faro ships `native/faro-native`, which answers its most frequent git reads in one process. It starts only when the binary's SHA-256 matches its manifest, and a kind of read is turned off if it ever disagrees with the git CLI. `FARO_NATIVE=0` turns it off; `FARO_NATIVE_BIN` and `FARO_NATIVE_MANIFEST` point at another build (`node scripts/build-native.mjs`, needs Rust).

## Known limits

Limits that come from Paseo or from where Faro sits, not from a bug to fix:

- **Agent metadata after a reload.** Paseo 0.18's app caches agents without plugin metadata, so older agents can lose their recap line and choice buttons until they change again. Faro re-sends waits each time the app opens, so Needs you stays right ([getpaseo/paseo#11250](https://github.com/getpaseo/paseo/issues/11250)).
- **Unread and unarchive.** The plugin API can't clear an agent's unread state or unarchive it: **Mark all read** keeps Faro's own marks on this device, and **Undo** works by waiting before archiving.
- **Desktop toasts** need the app active in the last few minutes; otherwise Paseo sends the push to your phone. Phones don't report presence.
- **Rule of Two** reads what an agent runs, not what a script it runs does, and Paseo's own permission prompt, outside Faro's card, has no hold.
- **Full access by default** is convenient and risky, so it's off until you turn it on. Leave it off if your agents touch anything you can't undo.
- **A mission's budget** is checked when a turn ends, since nothing reports spend while one runs.
- **The proof lab's copies** have your tracked files and dependency folders but not other ignored files or secrets (`.env`): a check that needs them comes out Inconclusive.
- **A swarm doesn't wait for you.** A step whose model stops for a permission counts as failed.
- **No turn rail beside the transcript.** Paseo gives a plugin no place inside the transcript's column.
- **Each host runs its own Faro.** A thread on a host with an older Faro shows that version's buttons and cards.

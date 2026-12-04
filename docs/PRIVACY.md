# Faro and your data

No telemetry, no accounts, no model call unless a feature says so.

## What can leave your machine

Nothing leaves because of Faro except these, each from your tap or a setting you turned on:

- **Models you start on purpose.** The side chat, Is this right?, the guided review, Critic, Cross-examine, a contract's planner and checker, councils, arenas and swarms go to your own providers through Paseo, with secrets masked where Faro builds the text.
- **The decision model**, only if you pick one (Gemini Decision 1, through OpenCode Go or Google): the start of an **unclear** task, prose only, code dropped and secrets masked; and with **Approve for me** on for a thread, the text of a command its rules can't settle, secrets masked. Its key comes from `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENCODE_API_KEY` or OpenCode's login file, is read only when that model is picked, and goes only to that provider.
- **Someday**, with **Use quota that would expire** on (off by default), starts a model by itself on your own subscriptions, in a worktree, never pushing.
- **Checked by Faro** goes into a pull request's description, so it leaves with the PR: paths, branch names, the check's command and the reasons you gave, secrets masked.
- **GitHub** through the `gh` CLI on the host, with its own login, for pull requests, CI and issues.
- **Your webhook**, if you set one: a short JSON note (event, title, a line of detail, folder), secrets masked.
- **Check the registry**, on your tap for a new npm dependency, sends that package name to npm's public registry.
- **Notifications** travel through Paseo's own relay and push service.
- **Fonts** load from Google Fonts on desktop and web, which sees your IP address like any web font request.
- **Dictation** uses your browser's speech recognizer; in Chrome and Edge that sends the audio to the browser maker. Faro only sees the text.

## What stays on your machine

- On the host, in `~/.paseo/faro-*.json` and `faro-*.jsonl`: repo trust, Faro's state, the event log, project memory, provenance, what worked for you, time per turn, Someday, house-check notes and insights. Each is capped and trimmed, and where they hold text, secrets are masked first. The routing record, the time profile and the turn durations keep no text from your turns. Settings → Project memory turns memory off or forgets a project.
- In your repository: checkpoints as dangling git objects (the last ten per thread pinned under `refs/faro/`), screenshots in `.faro/shots/`, and scratch files Faro lists in `.git/info/exclude`, never committed. **Write a git note** (off by default) adds `refs/notes/faro`, which Faro never pushes. Faro writes `.faro/config.json` or new branches only on your tap.
- The proof lab's throwaway copies live in your temp folder and are removed when done. Settings Faro reads from your local `.env` are names only: each value is dropped as its line is read.
- On each device: drafts, unsent review notes and when you last looked at each thread.

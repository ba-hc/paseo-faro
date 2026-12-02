Faro makes Paseo a calm place to start work and hear back from every agent without watching them. Painted scenery sits behind frosted glass.

## What it adds

- **Routing.** Auto picks provider, model and effort per task from what each subscription has left. The model pill shows the pick; open it to see why.
- **Delegation.** The main agent gets `faro_delegate`, `faro_result`, `faro_route` and `faro_council`. Build, explore and quick work goes to two cheap workhorses; planning, UI, hard bugs and reviews stay on strong models.
- **Quotas.** A dock in the sidebar shows every window, its reset and its pace.
- **Quota limits.** When a turn hits a limit, a card offers another subscription, resume now, or resume after the reset.
- **Home.** One composer with five modes: Chat, Project, New, Arena and Council.
- **Arena.** The same task goes to 2–4 models in their own worktrees; Faro runs each one's check, then a judge steered away from their vendors scores them.
- **Council.** 2–4 strong models debate a decision, each through its own lens. They answer alone, rebut each other's unsigned positions, and a fresh chair from another vendor decides with the dissent visible. The rebuttal is skipped when everyone votes the same at 80% or more.
- **Inbox and levels.** Everything that waits on you on one screen: approvals, questions and failures, then finished work and what you snoozed. Every notice is passive, active, urgent or critical; Quiet, Hold while busy and Send to phone decide who gets pinged. Permissions show what the command really runs, a destructive one needs a press and hold, and Always shows the rule before saving it.
- **Notifications.** When an agent finishes, a push carries its summary, its question with the options, or its next step, and says when a claim wasn't checked. Questions and permissions push too. Threads, council seats and arena runs send one push when the group ends. Every few hours a digest lists what waits on you and what finished, only when that changed and never at night. `/digest` sends one now.
- **Sidebar.** Needs you on top with what each agent waits on, then pinned, then projects. Unread finishes are bold with a dot. Checkouts named after a branch show the agent's title. The window title counts what waits on you.
- **Mission Control.** Agents grouped into Needs you, Working and Done, or as a live tree, with inline replies and a Captain for orchestration.
- **Overview panel.** Branch, changes, commits, agents, the project check, and Critic, Cross-examine, Verify, Commit and Open PR.
- **Project check.** Faro finds the command that says "done" (`.faro/check`, package.json, Makefile, justfile, pytest, cargo, go) and gives it to every agent.
- **Repo trust.** A repo's `.faro/check` and `.faro/config.json` are ignored until you trust them in the Overview panel; any edit asks again.
- **Turn guard.** Quiet cards when an agent goes in circles, a delegated thread comes back blocked (Escalate starts a stronger model from another vendor), or two agents edit the same files.
- **Rewind turn.** A silent checkpoint before each turn; one button puts tracked files back, and what was there is kept as a stash.
- **Calm pushes.** Finishes are grouped over about 12 seconds and stay off your phone while you're using Paseo. Questions still push at once.
- **Restart fresh.** The agent writes `.faro/progress-<id>.md`, then a new agent with a clean context carries on from it. Mission Control flags chats past 60% context.
- **One-tap answers.** Lettered options at the end of an answer become buttons.
- **Unverified.** A quiet badge when an answer claims done without a check.
- **Composer.** In chats, Faro's model pill with effort. Tools holds Structure, Sharpen (poteto's `/sharpen`), the steers, the templates and Paste element. Queue parks up to three follow-ups for when the turn ends well.
- **Review in place.** Tap diff lines in the Overview panel to leave notes; they go to the agent as one review. Open in editor, then Hand back to agent with only your edits.
- **Pull request and CI.** Checks and review threads through the GitHub CLI; Fix CI, Address review, Watch until green and Merge in the panel.
- **Auto-Run.** `.faro/plan.md` task by task: a fresh agent each, the check as the gate, a commit per pass, a pause at `[HUMAN]` lines or repeated failures.
- **Checked subagents.** Subagents end with a typed result; Faro checks it against git and the check, and claims files so parallel agents don't collide.
- **Worktrees ready to run.** Copied `.env` files, ten ports of their own, setup and teardown, from the repo's `.faro/config.json`.
- **Agent tree, schedules, hooks.** A live tree in Mission Control with subtree actions; recurring agents that report through the digest; commands and a webhook on Faro's events; GitHub issue intake, dictation and before/after screenshots.
- **Proof lab.** Prove the tests an agent wrote: they must fail on the old code and pass with the change, run in throwaway copies. Find the turn that broke the check, the checks that flake, whether the tests would catch the change broken in a few small ways, and which new lines no test runs. Which test files reach a change, from the repo's imports, and the command that runs only those (`faro_affected` for agents).
- **Collision radar.** Branches that will conflict when merged, measured with `git merge-tree` while they're still being written, with who should merge first and Tell both; and, on a tap, pairs that merge cleanly but fail the check together. See the conflict region by region, and ask an agent to update from main.
- **Before the merge, the questions after "it passed".** New type and lint errors told apart from ones already there; the app started from a copy to see whether it still comes up, and at the base when it doesn't; the files this repo's history says break often, for you, the PR and the agents that change them. What a change adds to the download, built old and new in copies; which OpenAPI, GraphQL and protobuf changes break clients (`faro_contract_changes`). The benchmarks old against new, in alternating rounds, with a change called only when it beats the noise. New code that repeats code the repo already has (`faro_similar_code` for agents), and the environment variables a change starts reading with the places they're missing.
- **Split into a stack.** A big branch planned as small stacked branches, ordered so none uses a later one, each checked in a copy, and made as local branches on your tap, never pushed.
- **Safety checks.** Secrets, hidden characters, lookalike or never-installed packages, migrations that drop or rewrite data, and changes to agent instruction files in the branch's diff; all but the last hold the merge until you decide.
- **House checks.** Your team's own rules as patterns checked on the lines a change adds, and new ones offered when you keep writing the same review note.
- **Rule of Two.** An agent that read a stranger's words and touched a secret never gets a way to send data out answered for it: that request comes critical and takes a hold.
- **Project memory.** What earlier threads asked, found and decided, searchable by agents (`faro_recall`, `faro_note`) and by you (Recall), on the machine, with no model.
- **Why is this line here?** Which thread made each commit, with its model and what it was asked, for `faro_why`, `/why` and the Overview's commits.
- **Callers not updated.** A public function renamed or given different parameters, and the uses of its old shape still in the repo, from git alone; agents can ask with `faro_ripple`.
- **Where the time went.** Each long turn split into checks, commands, reading, editing, waiting for you and thinking, with its time sinks; per project, one suggestion when the numbers support it.
- **Checked by Faro.** Open PR ends the description with what Faro itself ran and saw on these exact files; working cards say how long turns like it usually take.
- **What worked for you.** Auto nudges each model by how its turns went for you: verified, failed or undone.
- **Someday.** Small tasks for spare capacity; with its setting on, quota about to expire unused runs them in a worktree, never pushing.
- **Look.** Seven themes, six with an original painting, liquid glass on desktop, quiet motion. Reduced motion stops all of it.

## Behaviour

- **Faro discipline** (on by default) adds short working rules to every agent: smallest change, check first, prototype when an experiment can decide, verify before claiming, reply in the user's language.
- Claude sessions compact at 400K tokens and read files in 10K chunks.
- Full access is off by default. Turned on, new agents start in it unless you picked a mode; judges, council seats and critics always ask first.
- Delegated threads and council members are archived after 12 quiet hours. Nothing is deleted.
- Only an unclear task's text leaves the machine, to the decision model you chose. Set it to rules only to keep everything local.

Requires Paseo 0.18 or later.

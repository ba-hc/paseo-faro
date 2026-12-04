import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** The kinds of notice a level can be set for (mirrors AlertType in shared/interrupt.ts). */
const ALERT_TYPE_KEYS = ["destructive", "permission", "plan", "question", "failure", "limit", "finished"] as const;

/**
 * A glob over a lane key. Bounded in length and wildcard count: `keyBlocked` turns it into a
 * regular expression, and a hand-edited settings file must not be able to make that regex crawl.
 */
const routeGlob = z
  .string()
  .max(200)
  .refine((glob) => (glob.match(/\*/g)?.length ?? 0) <= 3, "A route glob can use at most 3 wildcards.");

/**
 * The workers when you name none (1.23): DeepSeek Flash on Go and its free twin on Zen, Gemini
 * Hydrogen on a Google subscription, and Sonnet. The spend rule keeps OpenCode to free and cheap
 * models, so a Zen-billed Hydrogen never qualifies, only the subscription one.
 */
export const DEFAULT_WORKHORSES = [
  "opencode/opencode-go/deepseek-*-flash@max",
  "opencode/opencode/deepseek-*-flash-free@max",
  "antigravity*/*hydrogen*",
  "claude/claude-sonnet-*",
];

// ── Settings ──────────────────────────────────────────────────────────────────────────────────

export const faroSettings = defineSettings({
  id: "faro",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Archive idle, unpinned, non-worktree workspaces after `archiveAfterDays` without activity. Off by default. */
    autoArchive: z.boolean().default(false),
    archiveAfterDays: z.number().int().min(1).max(90).default(3),
    /** Archive threads faro_delegate started once they have been quiet this many hours (0 = never). */
    archiveThreadsAfterHours: z.number().int().min(0).max(168).default(12),
    /** Claude Code compacts at this many thousand tokens instead of near the end of the window (0 = its default). */
    claudeCompactAt: z.number().int().min(0).max(1000).default(400),
    /** Largest single Read result for Claude Code, in thousands of tokens (0 = its default, 25). */
    claudeReadCap: z.number().int().min(0).max(25).default(10),
    /** Unattended Claude threads (delegated work, swarm workers, in-process subagents) use the 5-minute prompt cache. */
    claudeShortCache: z.boolean().default(true),
    /** Folder for quick chats with no project. Empty means ~/Paseo/Chats. */
    chatsDir: z.string().default(""),
    /** Parent folder for new projects. Empty means ~/Work. */
    projectsDir: z.string().default(""),
    /**
     * New agents without an explicit mode start without permission prompts. Claude's "default"
     * counts as no mode here: it is what Paseo sends when nothing was picked, so it is upgraded
     * too. Read-only helpers (judge, council, critic) never are. Off by default.
     */
    bypassByDefault: z.boolean().default(false),
    /** Push a notification when every thread a captain dispatched has finished. */
    notifySwarmDone: z.boolean().default(true),
    /** Push a notification when an agent asks for permission or a question. */
    notifyNeedsYou: z.boolean().default(true),
    /** Push a notification with the summary when a top-level agent finishes a turn. */
    notifyDone: z.boolean().default(true),
    /** Quiet: only urgent and critical notices break through; the rest wait in the inbox. */
    quiet: z.boolean().default(false),
    /** Notices that can wait hold while you type or work through the inbox, and arrive at your next pause. */
    holdWhileBusy: z.boolean().default(true),
    /** When Faro's notices go to your phone: when no Faro window has you, always, or never. */
    phoneMode: z.enum(["away", "always", "never"]).default("away"),
    /** Treat every window as away, to try the phone notices from a desk. */
    pretendAway: z.boolean().default(false),
    /** Don't ask before an agent edits or removes files it created itself in this run. */
    allowOwnFiles: z.boolean().default(true),
    /** Settings → Levels: your level per kind of notice, for every project. Destructive stays critical. */
    levelDefaults: z.record(z.string(), z.enum(["passive", "active", "urgent"])).default({}),
    /** Corrections you made on a card: this kind of notice, in this project, at this level. */
    levelRules: z
      .array(z.object({ type: z.enum(ALERT_TYPE_KEYS), project: z.string().max(200), name: z.string().max(120).optional(), level: z.enum(["passive", "active", "urgent"]), at: z.string().max(40) }))
      .max(60)
      .default([]),
    /** "Always…": commands Faro allows without asking, per project. Secrets never go in; destructive commands still ask. */
    allowRules: z
      .array(z.object({ project: z.string().max(200), name: z.string().max(120).optional(), pattern: z.string().min(1).max(400), at: z.string().max(40) }))
      .max(100)
      .default([]),
    /** Language of Faro's pushes. Set with the interface language (which is per device); agents' text is never translated. */
    pushLanguage: z.enum(["en", "es"]).default("en"),
    /** Finishes wait ~12 s and go out as one push, and none go out while Paseo has focus. */
    calmPush: z.boolean().default(true),
    /**
     * A silent git checkpoint before each turn (Rewind), and quiet cards when an agent goes in
     * circles, a delegated thread is stuck, or two agents edit the same files. On by default:
     * it only reads, and the checkpoints are dangling git objects that git's own gc removes.
     */
    guardTurns: z.boolean().default(true),
    /** A roll-up push of what waits on you at most every this many hours, only when it changed (0 = off). */
    digestHours: z.number().int().min(0).max(24).default(3),
    /** No digest from 22:00 to 08:00. */
    digestQuiet: z.boolean().default(true),
    /** The user's IANA time zone, filled in from the first device that opens Faro. Empty means the server's. */
    timeZone: z.string().default(""),
    /** Draw the cards Faro adds to the chat: delegated threads, plans and compaction dividers. */
    chatCards: z.boolean().default(true),
    /** Under each final answer that changed files: what actually ran (checks, screenshots) and whether it proves the work. */
    evidenceCards: z.boolean().default(true),
    /**
     * Lets a thread turn on "Approve for me": a decision model answers its routine permission
     * requests, blocks risky ones and leaves the rest to you. Off by default, because it sends the
     * command text (secrets masked) to that model. Needs the decision model in Routing to be set.
     */
    approveForMe: z.boolean().default(false),
    /** Restyle the desktop chat, composer and chrome. */
    chromePolish: z.boolean().default(true),
    /** Colour fields painted over the window by atmospheric themes (used when backdrop is "fields"). */
    atmosphere: z.enum(["off", "soft", "vivid"]).default("vivid"),
    /**
     * What sits behind the app: the theme's painting as a halftone of dots, the painting itself under
     * glass, soft colour fields drawn from it, or nothing.
     */
    backdrop: z.enum(["dots", "painting", "fields", "plain"]).default("dots"),
    /** How much of the painting shows through the sidebar: Clear (high), Frosted (medium), Solid (low). */
    glass: z.enum(["high", "medium", "low"]).default("medium"),
    /** Darkens the backdrop so text stays calm, 0 to 0.8 (a third of it in light themes). */
    dim: z.number().min(0).max(0.8).default(0.08),
    /** A fine screen of dots over the painting and the colour fields. */
    fineScreen: z.boolean().default(true),
    /** Light effects drop blur, grain and looping motion; Auto picks them on a modest machine. */
    effects: z.enum(["auto", "full", "light"]).default("auto"),
    /** The sidebar's threads by time (Today, Yesterday, Earlier) or by project. */
    listBy: z.enum(["time", "project"]).default("time"),
    /** A dense sidebar: one line per thread, no preview. */
    dense: z.boolean().default(true),
    /** The wordmark intro when the app opens. */
    intro: z.boolean().default(true),
    /** Which look release last moved these settings on (1.12 brings Dots in place of the old default). */
    lookVersion: z.number().int().default(0),
    /** Append Faro's working discipline (poteto-mode + Superpowers) to every agent. */
    discipline: z.boolean().default(true),
    /** When every model in a swarm finishes, start a read-only judge that compares them. */
    autoJudge: z.boolean().default(true),
    /** Home starts on "Auto": Faro picks provider, model and effort per task. */
    autoRoute: z.boolean().default(true),
    /** Shifts every task one tier up (quality) or down (saver). */
    routeStrategy: z.enum(["balanced", "quality", "saver"]).default("balanced"),
    /** Skip a subscription when its tightest window has less than this share left. */
    routeReserve: z.number().int().min(0).max(50).default(10),
    /** Lane key ("provider" or "provider/model") pinned per task kind. */
    routeOverrides: z.record(z.string(), z.string()).default({}),
    /** Give agents faro_route and faro_delegate so they can route subagents themselves. */
    routeTools: z.boolean().default(true),
    /** Globs over lane keys for the models that carry building, exploring and quick jobs; "@max" pins an effort. */
    routeWorkhorses: z.array(routeGlob).max(16).default(DEFAULT_WORKHORSES),
    /** OpenCode lanes the router may use: DeepSeek on Go only, all of Go, or Zen too (billed per use). */
    routeOpencode: z.enum(["deepseek-go", "go", "all"]).default("deepseek-go"),
    /** What OpenCode may cost (1.23): only $0 models, those plus cheap ones (Flash models, Haiku), or anything. A hard rule. */
    routeSpend: z.enum(["free", "cheap", "any"]).default("cheap"),
    /** Globs over lane keys Faro never routes to, even when asked or pinned (1.23). */
    routeBlocked: z.array(routeGlob).max(16).default([]),
    /** Faro starts the checks track itself when a main agent's first build turn begins, on another vendor when one is free (1.23). */
    autoChecks: z.boolean().default(false),
    /** Who settles the task kind when the keyword rules are unsure: Gemini Decision 1 through Go or Google, or nobody. Off by default: it sends the task text out. */
    routeDecider: z.enum(["go", "gemini", "off"]).default("off"),
    /** When an agent hits a quota limit, send "continue" once the window resets. Off by default. */
    autoResume: z.boolean().default(false),
    /**
     * Unattended mode: when an agent runs out of quota, hand it to another vendor with quota at
     * once instead of waiting for a click or the reset. "subagents": only threads Faro delegated.
     */
    autoHandoff: z.enum(["off", "subagents", "all"]).default("off"),
    // ── 1.12 G: other accounts and paid credits. Every default keeps today's behaviour. ──
    /** When a thread runs out and another login of the same plan has quota: offer it on the card (ask), move on its own, or never. */
    otherAccounts: z.enum(["ask", "own", "never"]).default("ask"),
    /** Paid credits (an API login): confirm on the card first, never offer them, or allow an unattended hand-off to use them as a last resort. */
    paidCredits: z.enum(["ask", "never", "allowed"]).default("ask"),
    /**
     * Logins you named: a provider on this host (such as claude-work beside claude), what to call it, and
     * whether it draws on a plan or on paid credits. Names and provider ids only: Faro never reads a key.
     */
    accounts: z
      .array(z.object({ provider: z.string().min(1).max(80), name: z.string().max(40).default(""), kind: z.enum(["plan", "credits"]).default("plan") }))
      .max(12)
      .default([]),
    /** Who commits from the Overview panel: a short-lived fast model with only the diff, or the main agent. */
    commitWith: z.enum(["fast", "lead"]).default("fast"),
    /** Who writes the progress file on Restart fresh: the agent itself, or a fast model from its last messages and the diff. */
    restartDistill: z.enum(["agent", "fast"]).default("agent"),
    /** Push once when a subscription window is on course to run dry before it resets. */
    notifyPace: z.boolean().default(true),
    /** Film grain over the backdrop, under the panes. */
    grain: z.boolean().default(true),
    /** Optional image that replaces the theme's painting. Absolute path to PNG, JPEG, WebP. */
    wallpaperPath: z.string().default(""),
    wallpaperOpacity: z.number().min(0.02).max(0.4).default(0.06),
    /** Home launch setups saved by the user: mode, model or arena line-up, council size and toggles. */
    presets: z
      .array(
        z.object({
          id: z.string(),
          name: z.string().max(60),
          mode: z.enum(["chat", "solo", "project", "new", "swarm", "hive", "council"]),
          choice: z
            .object({ kind: z.enum(["auto", "profile", "lane"]), id: z.string().optional(), key: z.string().optional(), effort: z.string().nullable().optional() })
            .nullable()
            .default(null),
          arenaIds: z.array(z.string()).max(4).default([]),
          councilSize: z.number().int().min(2).max(4).default(3),
          debate: z.boolean().default(false),
          isolate: z.boolean().default(false),
          planFirst: z.boolean().default(false),
          councilPack: z.enum(["general", "security", "architecture", "product"]).optional(),
          quickCouncil: z.boolean().optional(),
          /** Swarm: how many cheap models build at once. */
          hiveSize: z.number().int().min(2).max(8).optional(),
        }),
      )
      .max(12)
      .default([]),
    /** Check what a subagent claims (its faro-result block) against git and the project check before its parent reads it. */
    verifyResults: z.boolean().default(true),
    /** Auto-Run: new attempts per task after the first fails the check. */
    autorunRetries: z.number().int().min(0).max(5).default(2),
    // ── 1.12 D: long work and questions that don't block. Every default keeps today's behaviour. ──
    /** When Home offers a mission contract before long work: when it looks over 30 minutes, always, or never. */
    contractWhen: z.enum(["long", "always", "never"]).default("never"),
    /** A checker from another vendor reads each milestone against the contract. Applies only to missions with a contract. */
    checkMilestones: z.boolean().default(true),
    /** A mission that leaves its contract pauses and asks. Applies only to missions with a contract. */
    stopOnDrift: z.boolean().default(true),
    /** Another vendor reads the plan before Auto-Run starts, and an open risk holds the run. Starts a helper agent, so off by default. */
    criticBeforeAutorun: z.boolean().default(false),
    /** Build plans in parallel: off, or this many agents at once, each in its own worktree. Needs your tap each time. */
    parallelBuild: z.number().int().min(0).max(3).default(0),
    /** While an agent asks: wait for you (today), or keep going with the default it states. */
    askMode: z.enum(["wait", "go"]).default("wait"),
    /** With "keep going", the defaults stand after this many minutes (0 = never). Never before push, merge, delete, migrations or paid APIs. */
    askDefaultAfter: z.number().int().min(0).max(30).default(5),
    /** Watch until green: fixes Faro sends before it gives up and pushes. */
    prWatchMax: z.number().int().min(1).max(5).default(3),
    /** "Open in editor" in the Overview panel. */
    editor: z.enum(["vscode", "cursor", "windsurf", "zed", "none"]).default("vscode"),
    /** POSTed a small JSON note on turn ends, failed checks, council and arena results and quota limits. Empty = off. */
    webhookUrl: z.string().default(""),
    /** Screenshot UI turns before and after when the repo's config has a preview command. */
    visualChecks: z.boolean().default(true),
    /** One push when an agent passes this many turns on one task (0 = off). */
    turnBudget: z.number().int().min(0).max(200).default(0),
    // ── 1.12 E: what a turn costs and leaves behind. Every default keeps today's behaviour. ──
    /** The transcript: every step, only the steps that failed, or Zen (your message and the answer, plus failures). */
    density: z.enum(["full", "quiet", "zen"]).default("full"),
    /** Tokens, price and speed under each answer: when you point at it, always, or never. */
    costShow: z.enum(["hover", "always", "never"]).default("hover"),
    /** The agent's own "Next:" line offered as your next message. */
    suggestNext: z.boolean().default(true),
    /** A clock on a working thread that says "No output for 1:05" with a Nudge. */
    stallClock: z.boolean().default(true),
    /** A line in the chat when the model or account of a thread changes, and what it costs to read the context again. */
    logSwitches: z.boolean().default(true),
    /**
     * When a vendor's API is down or overloaded: wait and try again (10 s, 20 s, up to 6 tries, then it
     * asks you), hand the thread to another vendor at once, or only show a card with the buttons. A try
     * sends "continue" to the agent, so it is off by default.
     */
    outage: z.enum(["off", "retry", "handoff"]).default("off"),
    /** Recurring agents: each run opens a worktree, works, checks, and only reports through the digest. */
    schedules: z
      .array(
        z.object({
          id: z.string(),
          name: z.string().max(60),
          cwd: z.string().max(500),
          prompt: z.string().max(4000),
          days: z.array(z.number().int().min(0).max(6)).max(7).default([1, 2, 3, 4, 5]),
          time: z.string().regex(/^\d{2}:\d{2}$/).default("08:00"),
          kind: z.enum(["build", "explore", "review", "debug", "quick"]).default("build"),
          enabled: z.boolean().default(true),
        }),
      )
      .max(20)
      .default([]),
    /** How long a steer made from the composer waits before it is sent, so you can cancel or edit it (0 = send at once). */
    steerHold: z.number().int().min(0).max(10).default(3),
    /** A card under an answer that offers its shell commands with a Run button (it runs only when you tap it). */
    runBlocks: z.boolean().default(true),
    /** After you answer a card, open the next agent that waits on you, with a few seconds to stay. Off by default. */
    openNext: z.boolean().default(false),
    /** The user's own prompts, saved from the composer's Tools sheet. `steer` ones go before the draft. */
    snippets: z
      .array(z.object({ id: z.string(), label: z.string().max(60), text: z.string().max(4000), steer: z.boolean().default(false) }))
      .max(40)
      .default([]),
    // 1.13 P settings (proof lab)
    /** Prove the tests after a turn that changed both tests and code: off, or in the background (it runs the check twice, in throwaway copies). */
    labProve: z.enum(["off", "auto"]).default("off"),
    // end 1.13 P settings
    // 1.13 R settings (collision radar)
    /** Collision radar: which branches will conflict when merged, measured with local git only (no model, no network). */
    radar: z.boolean().default(true),
    /** What the radar does about a collision: nothing (the "Tell both" button is yours) or tell both agents when it appears. A note wakes an agent, so off by default. */
    radarTell: z.enum(["off", "tell"]).default("off"),
    // end 1.13 R settings
    // 1.13 S settings (safety and context)
    /** Agents that work in a project get `faro_context`: which files usually change with a file, which tests cover it, and its recent history. */
    contextTool: z.boolean().default(true),
    /** A secret, hidden characters or a lookalike package in the branch's diff hold Merge when ready until you keep them with a reason, like a skipped test. They are listed either way. */
    safetyHolds: z.boolean().default(true),
    // end 1.13 S settings
    // 1.13 M settings (project memory)
    /**
     * Project memory: what each finished turn asked and found, kept on this machine (`~/.paseo/faro-memory.jsonl`)
     * and searchable by Recall and, as `faro_recall`, by the agents of the same project. No model reads it. Off
     * records nothing more and gives new agents no memory tools; what is already stored stays until you forget it.
     */
    memory: z.boolean().default(true),
    // end 1.13 M settings
    // 1.13 L settings (learned routing)
    /** Auto nudges each model up or down (two points at most) by how its turns went for you: verified, failed, undone. */
    learnRouting: z.boolean().default(true),
    // end 1.13 L settings
    // 1.13 H settings (quota harvest)
    /**
     * Use quota that would expire: when a plan's window is about to reset with plenty left and its longer windows can spare it,
     * Faro starts the oldest Someday task in its own worktree on that plan, unattended. It starts a model on its own, so it is
     * off by default. Only models your plan includes; it never pushes.
     */
    harvest: z.boolean().default(false),
    /** A window is used only with at least this share left (percent). */
    harvestMinLeft: z.number().int().min(10).max(90).default(30),
    /** ...and when it resets within this many minutes. */
    harvestMinutes: z.number().int().min(15).max(240).default(90),
    /** The most runs Faro starts by itself in a day. */
    harvestDaily: z.number().int().min(1).max(20).default(6),
    // end 1.13 H settings
    // 1.13 T settings (rule of two)
    /**
     * Rule of Two: an agent that read untrusted content, touched a secret and can send data out has all three
     * ways of leaking a key. Guard tracks the three from what each agent did; the request that would complete
     * them is never answered for you (no Always rule, no own-files allowance, no Approve for me) and is allowed
     * only with a hold. Off changes nothing from Faro 1.12.
     */
    ruleOfTwo: z.enum(["guard", "off"]).default("guard"),
    // end 1.13 T settings
    // 1.14 A settings (mutation probe)
    /** "Do the tests bite?" breaks at most this many lines of the change, one small fault each, and runs the check on every one. Only on your tap. */
    labMutants: z.number().int().min(3).max(12).default(6),
    // end 1.14 A settings
    // 1.14 B settings (break together)
    /**
     * Check clean merges together: after the radar re-reads a workspace, a pair that git merges cleanly gets its merge built in
     * a throwaway copy and the project's check run on it, once per pair of states, one pair at a time. Only in a repository whose
     * check Faro may run by itself. It spends the computer's time, not a model's, so it is off until you turn it on.
     */
    radarTogether: z.boolean().default(false),
    // end 1.14 B settings
    // 1.14 C settings (provenance)
    /**
     * Provenance: when a turn ends, the commits it made are noted on this machine (`~/.paseo/faro-provenance.jsonl`,
     * the newest 20,000): which thread, which model, what it was asked. `faro_why` and the Overview's commits read
     * it. Nothing in your repository changes and nothing is sent anywhere. Off records nothing more and gives new
     * agents no `faro_why`; what is stored stays.
     */
    provenance: z.boolean().default(true),
    /**
     * Also write a short note on each such commit under `refs/notes/faro` (`git log --notes=faro` shows it). Notes
     * are local: Faro never pushes them, and git doesn't either unless you push `refs/notes/faro` yourself. Off by
     * default, because it adds a ref to your repository.
     */
    provenanceNotes: z.boolean().default(false),
    // end 1.14 C settings
    // 1.14 D settings (proof in the PR, how long it usually takes)
    /**
     * "Checked by Faro": Open PR asks the agent to end the description with what Faro itself knows (the check it ran on
     * these exact files, whether the tests are proven, hard checks and safety findings, conflicts with other branches,
     * which models worked on it). Read-only; the agent writes it into the description. Off sends the old prompt.
     */
    prEvidence: z.boolean().default(true),
    /** "Usually about 6 min" on a working card, from the turns like it that finished before (kept on this computer, never sent). */
    eta: z.boolean().default(true),
    // end 1.14 D settings
    // 1.15 A settings (diff coverage)
    // end 1.15 A settings
    // 1.15 B settings (turn profile)
    /**
     * "Where the time went": after each turn over 30 s, Faro splits its time into running checks, other commands, reading,
     * editing, the web, subagents, waiting for you and thinking, and names what cost the most. The summary is written on the
     * agent and added to a per-project record on this computer (`faro-profile.json`, the last 200 turns per project). Read from
     * the timeline; no model is called and nothing is sent. Off records nothing more and hides the card; what is stored stays.
     */
    profile: z.boolean().default(true),
    // end 1.15 B settings
    // 1.15 C settings (ripple)
    /**
     * `faro_ripple`: an agent that works in a project can ask which uses of a public function it renamed, removed or gave
     * other parameters were not updated. Read from git by name (`git grep`) on this computer; no model, nothing is sent.
     * The Changes tab's "Callers not updated" card reads the same and doesn't depend on this. Off gives new agents no tool.
     */
    rippleTool: z.boolean().default(true),
    // end 1.15 C settings
    // 1.15 D settings (conflict preview)
    // end 1.15 D settings
    // 1.16 A settings (new problems)
    // end 1.16 A settings
    // 1.16 B settings (affected tests)
    /**
     * `faro_affected`: an agent that works in a git project can ask which test files import the code it changed, with one
     * chain each and the command that runs just those, so it runs those while it works and the project check once at the
     * end. Read from the repository's imports on this computer; no model, nothing is sent. The Checks tab's "Tests for this
     * change" card reads the same and doesn't depend on this. Off gives new agents no tool.
     */
    affectedTool: z.boolean().default(true),
    // end 1.16 B settings
    // 1.16 C settings (does it start)
    // end 1.16 C settings
    // 1.16 D settings (fragile files)
    /**
     * "Handle with care": an agent that opens in a git project gets one short note naming the files that broke most often after
     * changes, read from the repository's own history (fix commits, reverts, fixes within a week of a change). Read with git on
     * this computer; no model, nothing is sent. Only the note: the Changes tab's card shows whatever this says. Off adds no note
     * for new agents.
     */
    fragileNote: z.boolean().default(true),
    // end 1.16 D settings
    // 1.17 A settings (build size)
    // end 1.17 A settings
    // 1.17 B settings (data at risk)
    /**
     * A migration or schema change the branch adds that drops, truncates or rewrites data (a dropped column or table, a TRUNCATE, a
     * DELETE or UPDATE with no WHERE, a type change, a reset command in CI or a deploy file) holds Merge when ready until you remove it
     * or keep it with a reason, like a leaked key. Read from the diff, with no model. Off lists them and holds nothing.
     */
    dataHolds: z.boolean().default(true),
    // end 1.17 B settings
    // 1.17 C settings (breaking for clients)
    /**
     * `faro_contract_changes`: an agent that works in a git project can ask which changes to the API contract files (OpenAPI or
     * Swagger, GraphQL schema, protobuf) break clients built for the old one. Read from git, old file against new, on this
     * computer; no model, nothing is sent. The Changes tab's "Breaking for clients" card reads the same and doesn't depend on
     * this. Off gives new agents no tool.
     */
    breakingTool: z.boolean().default(true),
    // end 1.17 C settings
    // 1.17 D settings (house checks)
    /**
     * "House checks": the repo's own pattern checks (`checks` in the trusted .faro/config.json) run on the lines a branch adds, a
     * line in the agent's instructions naming them, and the rule Faro suggests when you've left the same review note several times
     * (the notes are kept on this computer). Read with git on this computer; no model, nothing is sent. Off: no checks, no note for
     * new agents, no suggestions, and no review notes kept.
     */
    houseChecks: z.boolean().default(true),
    // end 1.17 D settings
    // 1.18 A settings (benchmarks)
    // end 1.18 A settings
    // 1.18 B settings (written twice)
    /**
     * `faro_similar_code`: before writing a helper, an agent that works in a git project can ask whether the repository already
     * has code like it (up to five places as path:lines, how alike, the same code or the same shape). Read from git, the code at
     * the commit the branch forked from and the branch's new code, on this computer; no model, nothing is sent. The Changes tab's
     * "Written twice" card reads the same index and doesn't depend on this. Off gives new agents no tool.
     */
    twiceTool: z.boolean().default(true),
    // end 1.18 B settings
    // 1.18 C settings (settings the change needs)
    /**
     * "Settings the change needs": for a new environment variable the branch reads and the code gives no default for, the Changes tab
     * says whether your own .env, .env.local or .env.development(.local) sets it, so a missing one is caught before the app fails.
     * Only the names are read, up to the "=": a value is never kept, shown or sent. Read with files on this computer; no model, nothing
     * is sent. Off reads none of those files; the card still lists the new settings and where this repository declares them.
     */
    envsLocalNames: z.boolean().default(true),
    // end 1.18 C settings
    // 1.18 D settings (split into a stack)
    /**
     * "Split into a stack": on a big branch (over 600 changed lines or over 20 files) the Changes tab proposes a stack of small branches, each one
     * reviewable alone and each one building on the one before. The plan is read with git on this computer; no model, nothing is sent. Checking each
     * piece runs the project's check in a throwaway copy, and making the branches creates local ones, each only on your tap: Faro never pushes, never
     * changes your files, your index or HEAD, and never overwrites a branch. Off hides the card.
     */
    stackCard: z.boolean().default(true),
    // end 1.18 D settings
    // 1.26 A1 settings (onboarding)
    /** The setup wizard was finished or skipped on this host. Settings saved before 1.26 read as false (Home offers the wizard). */
    onboarded: z.boolean().default(false),
    /** Inline generative UI in the chat: small interactive cards an answer can carry. */
    genUi: z.boolean().default(true),
    /** A compact chat: a narrower reading column and tighter turns. */
    chatCompact: z.boolean().default(true),
    // end 1.26 A1 settings
  }),
});
export type FaroValues = z.output<typeof faroSettings.schema>;

/** Collapsed sidebar groups, kept on each device. */
export const faroDevice = defineSettings({
  id: "faro-device",
  scope: "device",
  version: 1,
  schema: z.object({
    collapsed: z.array(z.string()).default([]),
    missionLayout: z.enum(["board", "list", "tree", "graph"]).default("board"),
    /** Interface language. Agents' text is never translated. */
    language: z.enum(["en", "es"]).default("en"),
    /** A soft tone when an agent asks or finishes while Paseo isn't focused. Off by default. */
    chime: z.boolean().default(false),
    /** The Settings tab you were on. */
    settingsTab: z.enum(["appearance", "agents", "routing", "insights"]).default("appearance"),
    /** Faro draws the sidebar's top and foot (web): the Faro menu, New thread, Settings and the quota pill. */
    sideChrome: z.boolean().default(true),
  }),
});

/** Full-access mode per provider. Providers without modes are left alone. */
export const BYPASS_MODES: Readonly<Record<string, string>> = {
  claude: "bypassPermissions",
  codex: "full-access",
  opencode: "build",
};

/**
 * The mode a read-only helper starts in, per provider: reading is free, edits and commands ask
 * you (Codex has no read-only mode in Paseo; its default sandbox keeps writes inside the folder).
 * Never a plan mode that ends in a plan approval: the helper's answer is its last message.
 */
export const ASK_MODES: Readonly<Record<string, string>> = {
  claude: "default",
  codex: "auto",
  opencode: "plan",
  copilot: "https://agentclientprotocol.com/protocol/session-modes#plan",
  omp: "ask",
};

/** Labels Faro puts on agents so hooks can recognise their role. */
export const LABEL_ROLE = "faro/role";
export const ROLE_CAPTAIN = "captain";
export const ROLE_CRITIC = "critic";
export const ROLE_SWARM = "swarm";
/** A planner or a worker of a swarm of cheap models (Home → Swarm). */
export const ROLE_HIVE = "hive";
export const ROLE_JUDGE = "judge";
export const ROLE_COUNCIL = "council";
export const ROLE_COUNCIL_CHAIR = "council-chair";
/** Helpers that only read and report: they never start in full access. */
/** The side chat's helper (/btw, "Is this right?"): reads the thread and answers, changes nothing. */
export const ROLE_BTW = "btw";
export const READ_ONLY_ROLES: ReadonlySet<string> = new Set([ROLE_CRITIC, ROLE_JUDGE, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROLE_BTW]);
/**
 * Agents Faro starts to do one job for another: they get the worker's notes, never the main
 * agent's routing tools (faro_delegate, faro_council), so a cheap swarm can't start premium runs.
 */
export const WORKER_ROLES: ReadonlySet<string> = new Set([ROLE_SWARM, ROLE_HIVE, ROLE_JUDGE, ROLE_CRITIC, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR]);
/**
 * 1.25: the isolated orchestrator a lead starts with `faro_delegate({ orchestrate: true })`. It sits
 * between the main session and the workers: it fans the build out, collects it in one held-open
 * `faro_result({ agents })`, runs the checks and reviews, and wakes the main session once, when it ends.
 * Deliberately in neither set above: it keeps faro_delegate, faro_result, faro_claim and faro_board, and
 * it edits and runs checks, so it never starts read-only. It gets ROLE_PROMPTS[ROLE_ORCHESTRATOR] instead
 * of the lead's mainNote.
 */
export const ROLE_ORCHESTRATOR = "orchestrator";
/**
 * On an orchestrator: `silent` (true) keeps its workers' handovers, checks and reviews inside its own
 * sub-tree, so the main session hears only the one final wake-up; `layer` names the swimlane row
 * ("orchestrator" on it, "worker" on what it starts).
 */
export const ORCHESTRATOR_META = { silent: "faro.orchestrator.silent", layer: "faro.layer" } as const;
/** Metadata key some Faro helpers carry their role in (the label `faro/role` is the other place). */
export const ROLE_META = "faro.role";

/** Whether an agent's metadata or labels name it Faro's isolated orchestrator. */
export function isOrchestratorAgent(metadata: Readonly<Record<string, unknown>> | null | undefined, labels?: Readonly<Record<string, unknown>> | null): boolean {
  return metadata?.[ROLE_META] === ROLE_ORCHESTRATOR || labels?.[LABEL_ROLE] === ROLE_ORCHESTRATOR;
}

/**
 * The mode a new agent starts in, or undefined to leave the request as it is. A judge, council
 * seat or critic reads and reports: it never starts in full access, even when a handoff carried
 * the mode over or the provider's own default is looser. Anyone else gets full access only with
 * "Full access by default" on and no mode picked (Claude's "default" is what Paseo sends when
 * nothing was picked, so it counts as none).
 */
export function startMode(provider: string, current: string | null | undefined, role: unknown, bypassByDefault: boolean): string | undefined {
  const base = provider.split("/")[0] ?? "";
  const bypass = BYPASS_MODES[base];
  if (typeof role === "string" && READ_ONLY_ROLES.has(role)) {
    const ask = ASK_MODES[base];
    return ask && (!current || current === bypass) ? ask : undefined;
  }
  if (!bypassByDefault || !bypass) return undefined;
  return !current || (base === "claude" && current === "default") ? bypass : undefined;
}

/** Metadata key on agents that faro_delegate started: the id of the agent that delegated. */
export const DELEGATED_BY = "faro.delegatedBy";

/** Where a council keeps its state: on the chair, and a pointer on each member. */
export const COUNCIL_META = { state: "faro.council", id: "faro.council.id", chair: "faro.council.chair" } as const;

/** Metadata Faro puts on swarm candidates so the daemon can judge them together. */
/** The arena's scoreboard, at the top of the judge's chat. */
export const ARENA_KIND = "faro-arena";
/**
 * Why Faro picked a candidate without a judge (1.20): the only one whose check passes, the closest
 * when every check fails, or the passing ones made the same change.
 */
export const ARENA_WHY = ["only-pass", "closest", "same"] as const;
export type ArenaWhy = (typeof ARENA_WHY)[number];
/** The arena card: in the judge's chat, or, when Faro decided by the check (`pick`), in the picked candidate's. */
export const arenaCard = z.object({ swarmId: z.string(), title: z.string(), pick: z.object({ agentId: z.string(), why: z.enum(ARENA_WHY) }).optional() });
/** On a judge: its tier ("std" hands over to a max-tier judge when unsure, "max", "profile"), whether it did, and the judge before it. */
export const JUDGE_META = { tier: "faro.judge.tier", handed: "faro.judge.handed", after: "faro.judge.after" } as const;

/** "Judge anyway": a judge for an arena Faro decided by its check. */
export const arenaJudge = defineRpc({
  name: "faro.arena.judge",
  input: z.object({ swarmId: z.string() }),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), message: z.string() }),
});

export const SWARM_META = {
  id: "faro.swarm.id",
  size: "faro.swarm.size",
  prompt: "faro.swarm.prompt",
  root: "faro.swarm.root",
  project: "faro.swarm.project",
  title: "faro.swarm",
} as const;

// ── Profiles and folders ──────────────────────────────────────────────────────────────────────

export const profile = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  thinkingOptionId: z.string().nullable(),
  modeId: z.string().nullable(),
});
export type FaroProfile = z.output<typeof profile>;

export const listProfiles = defineRpc({
  name: "faro.profiles",
  input: z.object({}),
  /** `configured` is false when the host has no agent profiles and the list is only a fallback. */
  output: z.object({ profiles: z.array(profile), defaultId: z.string().nullable(), configured: z.boolean(), captainId: z.string().nullable().optional() }),
});

/** The captain's home folder and the profile it starts with (null when the host has none). */
export const captainHome = defineRpc({
  name: "faro.captain-home",
  input: z.object({}),
  output: z.object({ path: z.string(), profile: profile.nullable(), pinned: z.boolean().default(false) }),
});

export const prepareFolder = defineRpc({
  name: "faro.prepare-folder",
  input: z.object({
    kind: z.enum(["chat", "project"]),
    name: z.string().max(80).optional(),
  }),
  output: z.object({ path: z.string(), created: z.boolean() }),
});

// ── Workspace hygiene ─────────────────────────────────────────────────────────────────────────

export const sweepWorkspaces = defineRpc({
  name: "faro.sweep",
  input: z.object({ dryRun: z.boolean() }),
  output: z.object({
    archived: z.array(z.object({ id: z.string(), name: z.string(), idleDays: z.number() })),
    kept: z.number(),
  }),
});

export const autoSweep = defineRpc({
  name: "faro.auto-sweep",
  input: z.object({}),
  output: z.object({ ran: z.boolean() }),
});

// ── Git summary for the Overview panel ─────────────────────────────────────────────────────────

export const gitFile = z.object({
  path: z.string(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
});
export type GitFile = z.output<typeof gitFile>;

export const gitSummary = defineRpc({
  name: "faro.git-summary",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    isRepo: z.boolean(),
    branch: z.string().nullable(),
    upstream: z.string().nullable(),
    ahead: z.number(),
    behind: z.number(),
    files: z.array(gitFile),
    additions: z.number(),
    deletions: z.number(),
    commits: z.array(z.object({ hash: z.string(), subject: z.string(), relative: z.string() })),
    /** The project's own check command (`npm test`, `make verify`…), when Faro can name it. */
    check: z.string().nullable().optional(),
    /** `fullCheck` from .faro/config.json: the one to run before a PR. */
    fullCheck: z.string().nullable().optional(),
    /** Changes that look out of scope: sensitive files, and files the plan in .faro/plan.md never names. */
    drift: z
      .object({ sensitive: z.array(z.string()), unplanned: z.array(z.string()), planned: z.number() })
      .nullable()
      .optional(),
    /**
     * What waits for your OK: the repo's .faro/check or .faro/config.json while you haven't trusted
     * them (every command they hold in `commands`), or a check Faro detected (`detected`: where).
     */
    untrusted: z
      .object({
        check: z.string().nullable(),
        fullCheck: z.string().nullable(),
        rules: z.number(),
        snippets: z.number(),
        commands: z.array(z.string()).optional(),
        tooBig: z.array(z.string()).optional(),
        detected: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
});

/**
 * Trust (or stop trusting) the repo's own .faro/check and .faro/config.json, as they are now; or,
 * with `check`, let Faro run the check it detected (exactly that command) on its own.
 */
export const trustProject = defineRpc({
  name: "faro.trust",
  /** `hash`: the files as the trust card showed them; when they changed since, nothing is trusted. */
  input: z.object({ cwd: z.string(), trust: z.boolean(), hash: z.string().regex(/^[0-9a-f]{64}$/).optional(), check: z.string().max(500).optional() }),
  output: z.object({ files: z.array(z.string()) }),
});

const checkRunOut = z.object({
  command: z.string().nullable(),
  ok: z.boolean(),
  code: z.number().nullable(),
  output: z.string(),
  ms: z.number(),
  timedOut: z.boolean(),
});

/** Runs the project's check on the daemon, without a model, and returns pass/fail with the output's tail. */
export const runCheck = defineRpc({
  name: "faro.run-check",
  input: z.object({ cwd: z.string() }),
  output: checkRunOut,
});

/**
 * Verify without waking a model: the daemon runs the check. A pass is recorded on the agent as
 * evidence and costs nothing; only a failure goes to `agentId`, as the command and the lines that
 * matter. With no check to run, the agent is asked to verify as before.
 */
export const verifyWorkspace = defineRpc({
  name: "faro.verify",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: checkRunOut.extend({ sent: z.boolean(), message: z.string() }),
});
/** Evidence of the latest local check on an agent: `{ ok, command, ms, at }`. */
export const CHECK_META = "faro.check.last";

/** Commit in a short-lived fast agent that gets only the diff and the repo's recent messages. */
export const quickCommit = defineRpc({
  name: "faro.quick-commit",
  input: z.object({ workspaceId: z.string(), cwd: z.string(), parentAgentId: z.string().nullable().optional() }),
  /** `noModel`: no fast model had quota; only then is the main agent a sensible fallback. */
  output: z.object({ agentId: z.string().nullable(), message: z.string(), noModel: z.boolean().optional() }),
});

/** One changed file's diff for the Overview panel, read with git; no model involved. */
export const fileDiff = defineRpc({
  name: "faro.file-diff",
  input: z.object({ cwd: z.string(), path: z.string().min(1).max(1000) }),
  output: z.object({ diff: z.string(), cut: z.boolean() }),
});

/** Text for the composer's Tools: the current diff, or the last failed check's output. */
export const attachContext = defineRpc({
  name: "faro.attach",
  input: z.object({ cwd: z.string(), what: z.enum(["diff", "failure"]) }),
  output: z.object({ text: z.string().nullable(), message: z.string() }),
});

/** What the repo's .faro/config.json adds to the Tools sheet, and whether a failed check is on file. */
export const projectTools = defineRpc({
  name: "faro.project-tools",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    snippets: z.array(z.object({ label: z.string(), text: z.string(), steer: z.boolean() })),
    lastFailure: z.boolean(),
    changed: z.number(),
  }),
});
/** Where an agent works, stamped on it so the composer (which has no cwd) can find its repo. */
export const CWD_META = "faro.cwd";

// ── Worktree GC ──────────────────────────────────────────────────────────────────────────────

export const worktreeInfo = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  changed: z.number(),
  ahead: z.number(),
  /** Its branch is already in the base it was cut from. */
  merged: z.boolean(),
  idleDays: z.number(),
  /** Nothing uncommitted and nothing that isn't merged: archiving it loses nothing. */
  safe: z.boolean(),
});
export const listWorktrees = defineRpc({
  name: "faro.worktrees",
  input: z.object({}),
  output: z.object({ worktrees: z.array(worktreeInfo) }),
});
/** Archives worktree workspaces. Each is checked again first; one that isn't safe is skipped. */
export const archiveWorktrees = defineRpc({
  name: "faro.worktrees-archive",
  input: z.object({ ids: z.array(z.string()).max(200) }),
  output: z.object({ archived: z.array(z.string()), skipped: z.array(z.object({ id: z.string(), why: z.string() })) }),
});

// ── Insights and doctor ──────────────────────────────────────────────────────────────────────

export const insightCounts = z.object({
  delegations: z.number(),
  workhorse: z.number(),
  localChecks: z.number(),
  localPasses: z.number(),
  verifySaved: z.number(),
  handoffs: z.number(),
  autoHandoffs: z.number(),
  councilSkips: z.number(),
  fastCommits: z.number(),
  fastDistills: z.number(),
});
export type InsightCounts = z.output<typeof insightCounts>;
/** What Faro saved over the last seven days. */
export const readInsights = defineRpc({
  name: "faro.insights",
  input: z.object({ days: z.number().int().min(1).max(28).optional() }),
  output: z.object({ days: z.number(), counts: insightCounts }),
});

/** Faro's last log lines on the daemon, newest first, for Settings → Diagnostics. */
export const readLogs = defineRpc({
  name: "faro.logs",
  input: z.object({ limit: z.number().int().min(1).max(200).optional() }),
  output: z.object({
    entries: z.array(z.object({ at: z.string(), level: z.enum(["error", "warn", "info"]), area: z.string(), text: z.string() })),
  }),
});

export const doctorItem = z.object({ area: z.string(), ok: z.boolean(), warn: z.boolean().optional(), detail: z.string() });
/** A one-second audit of the setup: CLIs, quotas, decider key, paintings, the project's check. */
export const runDoctor = defineRpc({
  name: "faro.doctor",
  input: z.object({ cwd: z.string().optional() }),
  output: z.object({ items: z.array(doctorItem) }),
});

// ── Wallpaper ─────────────────────────────────────────────────────────────────────────────────

export const wallpaperKey = defineRpc({
  name: "faro.wallpaper-key",
  input: z.object({}),
  output: z.object({ key: z.string().nullable() }),
});

export const readWallpaper = defineRpc({
  name: "faro.wallpaper",
  input: z.object({}),
  output: z.object({ dataUrl: z.string().nullable(), opacity: z.number(), error: z.string().nullable() }),
});

// ── Routing ───────────────────────────────────────────────────────────────────────────────────

export const taskKind = z.enum(["plan", "build", "debug", "review", "ui", "explore", "quick"]);

export const providerInfo = z.object({
  provider: z.string(),
  label: z.string(),
  status: z.string(),
  enabled: z.boolean(),
  models: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      isDefault: z.boolean().optional(),
      selectable: z.boolean().optional(),
      thinking: z.array(z.string()),
      defaultThinking: z.string().nullable().optional(),
    }),
  ),
});

export const quotaInfo = z.object({
  sourceId: z.string(),
  label: z.string(),
  status: z.enum(["available", "unavailable", "error"]),
  problem: z.string().nullable(),
  plan: z.string().nullable(),
  windows: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      remainingPct: z.number().nullable(),
      resetsAt: z.string().nullable(),
      runsOutAt: z.string().nullable(),
      durationSeconds: z.number().nullable().optional(),
    }),
  ),
  /** An API balance the source reports (money or credits left), when it does. */
  balances: z
    .array(z.object({ id: z.string(), label: z.string(), unit: z.enum(["usd", "credits", "requests", "tokens"]), used: z.number().nullable(), remaining: z.number().nullable(), limit: z.number().nullable() }))
    .optional(),
});

/** Providers the host can run and the quota left on each subscription. */
export const readFleet = defineRpc({
  name: "faro.fleet",
  input: z.object({ force: z.boolean().optional() }),
  output: z.object({ providers: z.array(providerInfo), quotas: z.array(quotaInfo), fetchedAt: z.string() }),
});

export const routePick = z.object({
  key: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  vendor: z.string(),
  model: z.string().nullable(),
  modelLabel: z.string().nullable(),
  tier: z.enum(["ultra", "max", "std", "fast"]),
  thinking: z.string().nullable(),
  label: z.string(),
  score: z.number(),
  reasons: z.array(z.string()),
  quota: z.object({ remaining: z.number(), window: z.string(), resetsAt: z.string().nullable() }).nullable(),
});
export type RoutePickOut = z.output<typeof routePick>;

/** Faro's pick for a task, with the reasons and the runners-up. */
export const routeTask = defineRpc({
  name: "faro.route",
  input: z.object({
    kind: taskKind.optional(),
    text: z.string().max(8000).optional(),
    avoidVendors: z.array(z.string()).optional(),
    count: z.number().int().min(1).max(4).optional(),
    escalate: z.boolean().optional(),
    /** A swarm's workers: cheaper and faster models first. */
    cheap: z.boolean().optional(),
  }),
  output: z.object({ kind: taskKind, picks: z.array(routePick), ranked: z.array(routePick), blocked: z.array(z.string()) }),
});

/** Metadata keys Faro stores on agents it routed. */
export const ROUTE_META = { lane: "faro.route.lane", kind: "faro.route.kind", why: "faro.route.why" } as const;

/**
 * How a lead started from Home works (1.23): "solo" alone, with no Faro delegation, checks track
 * or review delegate; "orchestrator" leads a crew (cheap workers, a test gate that heals, a
 * review from another lab, two strikes before escalating, lessons kept as rules). Absent: the
 * settings decide, as before. Read from the agent's metadata (Home) or its labels, so the CLI
 * can pick it too: `paseo run --label faro.crew=solo`.
 */
export const CREW_META = "faro.crew";
export type Crew = "solo" | "orchestrator";
export function crewOf(metadata: Record<string, unknown> | null | undefined): Crew | null {
  const v = metadata?.[CREW_META];
  return v === "solo" || v === "orchestrator" ? v : null;
}

// ── Timeline cards ────────────────────────────────────────────────────────────────────────────

/** A thread the agent dispatched. Appended by the daemon to the parent's chat. */
export const delegationCard = z.object({
  childId: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  role: z.string().nullable(),
  /** Why Faro routed this thread where it did, when it did. */
  route: z.string().nullable().optional(),
});
export const DELEGATION_KIND = "faro-thread";

/** The agent's live plan (todo list), drawn as a checklist card. */
export const planCard = z.object({
  items: z.array(z.object({ text: z.string(), status: z.enum(["pending", "in_progress", "completed"]) })),
  phase: z.enum(["streaming", "complete"]),
});
export const PLAN_KIND = "faro-plan";

/** A quota limit stopped an agent: when it resets and who could take over. */
export const limitCard = z.object({
  agentId: z.string(),
  provider: z.string(),
  message: z.string(),
  resetsAt: z.string().nullable(),
  alternative: z.string().nullable(),
  autoResume: z.boolean(),
  /** Another plugin, such as Usage Auto Resume, resumes this agent; Faro stays out of it. */
  resumedBy: z.string().nullable().optional(),
  /** When the card was added, so it can tell whether the agent ran again since. */
  at: z.string().optional(),
});
export const LIMIT_KIND = "faro-limit";
/** A pending auto-resume, `{ resumeAt }`, so a daemon restart can re-arm it. */
export const LIMIT_META = "faro.limit";
/**
 * The `at` of the limit card still waiting on the user, set on the agent that ran out. The next turn
 * clears it, so the card folds only once the agent really runs again.
 */
export const LIMIT_OPEN_META = "faro.limit.open";
/** A quota handoff, `{ to, limitAt }`: the agent that took over and the limit card it answered. */
export const HANDOFF_TO_META = "faro.handoff.to";

/** Reads a handoff mark: `to` is the agent that took over, `limitAt` the card it answered. */
export function readHandoff(value: unknown): { to: string; limitAt: string | null } | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { to?: unknown; limitAt?: unknown };
  return typeof v.to === "string" ? { to: v.to, limitAt: typeof v.limitAt === "string" ? v.limitAt : null } : null;
}

/** Acts on a limit card: hand the work to another vendor, resume now, or stop the auto-resume. */
export const limitAction = defineRpc({
  name: "faro.limit-action",
  input: z.object({ agentId: z.string(), action: z.enum(["handoff", "resume", "cancel"]) }),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), message: z.string() }),
});

/** A slim divider in place of the compaction row. */
export const compactionCard = z.object({
  status: z.enum(["loading", "completed"]),
  trigger: z.string().nullable(),
  preTokens: z.number().nullable(),
});
export const COMPACTION_KIND = "faro-compaction";

/** Lettered options an answer ended on, drawn as buttons under it. */
export const choicesCard = z.object({
  /** Matches the agent's recap while this is still the question on the table. */
  at: z.string(),
  question: z.string().nullable(),
  choices: z.array(z.object({ letter: z.string(), text: z.string(), recommended: z.boolean() })),
});
export const CHOICES_KIND = "faro-choices";

/** A quiet card when an agent loops, a thread is stuck, or two agents edit the same files. */
export const guardCard = z.object({
  at: z.string(),
  variant: z.enum(["thrash", "escalate", "overlap"]),
  title: z.string(),
  body: z.string(),
  files: z.array(z.string()).max(12),
  /** The thread an escalation is about, or the agent an overlap is with. */
  otherId: z.string().nullable(),
});
export const GUARD_KIND = "faro-guard";
/** The tree before the agent's latest turn, `{ at, head, stash, cwd }`, for Rewind. */
export const CHECKPOINT_META = "faro.checkpoint";
/** The `at` of guard cards already acted on in this chat (newest 20), so they stay folded everywhere. */
export const GUARD_DONE_META = "faro.guard.done";

export function readGuardDone(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").slice(-20) : [];
}

/** Acts on a guard card, or rewinds the agent's last turn. */
export const guardAction = defineRpc({
  name: "faro.guard-action",
  input: z.object({
    agentId: z.string(),
    /** `dismiss`: a false alarm; the card folds as dismissed (marked `x:<at>`) and nothing runs. */
    action: z.enum(["premise", "rethink", "escalate", "coordinate", "rewind", "dismiss"]),
    otherId: z.string().nullable().optional(),
    /** The card acted on, marked done on the agent so it folds on every device. */
    at: z.string().max(40).optional(),
  }),
  /** `agentId`: the agent an escalation started, to open it. */
  output: z.object({ ok: z.boolean(), message: z.string(), agentId: z.string().nullable().optional() }),
});

/**
 * A client's window gained or lost focus; finishes don't push while one has it. `busy`: you are
 * typing or working through the inbox, so notices that can wait hold for your next pause.
 */
export const reportPresence = defineRpc({
  name: "faro.presence",
  input: z.object({ client: z.string().min(1).max(80), focused: z.boolean(), busy: z.boolean().optional() }),
  output: z.object({ ok: z.boolean() }),
});

/**
 * Answers an open permission from a Faro card. `allow` on a destructive command needs `held`
 * (the press-and-hold). `always` is the rule the card offered (exact or broad), checked again
 * here: the server returns it to save only when it really is one of the two and not destructive.
 * `instead` declines and asks the agent to move things aside instead of deleting them.
 */
export const answerWait = defineRpc({
  name: "faro.answer",
  input: z.object({
    agentId: z.string(),
    requestId: z.string().max(200),
    action: z.enum(["allow", "deny", "instead"]),
    held: z.boolean().optional(),
    always: z.string().max(400).optional(),
    message: z.string().max(2000).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    /** The rule to add, when `always` was accepted. */
    rule: z.object({ project: z.string(), name: z.string(), pattern: z.string() }).nullable().optional(),
  }),
});

const wakeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("time"), at: z.string().max(40) }),
  z.object({ kind: z.literal("turn") }),
  z.object({ kind: z.literal("back") }),
  z.object({ kind: z.literal("merge"), pr: z.number().int().positive() }),
  z.object({ kind: z.literal("checks"), pr: z.number().int().positive().nullable() }),
]);

/** Snoozes an agent out of the inbox until `wake`, or wakes it now (`wake: null`). */
export const snoozeAgent = defineRpc({
  name: "faro.snooze",
  input: z.object({ agentId: z.string(), wake: wakeSchema.nullable() }),
  output: z.object({ ok: z.boolean() }),
});

/** The council's live card in the chair's chat; the state itself is on the chair's metadata. */
export const councilCard = z.object({ id: z.string() });
export const COUNCIL_KIND = "faro-council";
/** A message Faro sent in a council round, folded into one line in the chat. */
export const councilStep = z.object({ step: z.enum(["brief", "rebuttal", "synthesis"]), text: z.string() });
export const COUNCIL_STEP_KIND = "faro-council-step";

/** Convenes a council in a workspace and returns the chair, whose chat shows the debate. */
export const startCouncil = defineRpc({
  name: "faro.council",
  input: z.object({
    question: z.string().min(3).max(8000),
    workspaceId: z.string(),
    size: z.number().int().min(2).max(4).default(3),
    parentAgentId: z.string().nullable().optional(),
    /** A lane key per seat, chosen in Home's preview; seats left out follow the router. */
    seats: z.array(z.string()).max(4).optional(),
    /** Hold the rebuttal round even when everyone agrees in round one. */
    debate: z.boolean().optional(),
    /** One round only: the chair decides on the first answers. */
    quick: z.boolean().optional(),
    /** Which lenses the seats get. */
    pack: z.enum(["general", "security", "architecture", "product"]).optional(),
  }),
  output: z.object({ chairId: z.string(), members: z.array(z.string()) }),
});

/**
 * What the council card can do. `force`: decide without the members still thinking. After the
 * decision: `implement` starts an agent on it, `captain` sends it to whoever convened the council,
 * `adr` writes it to `docs/adr/NNNN-title.md` in the chair's folder. After a failed council:
 * `retry` convenes it again (same question, models and lenses) and returns the new chair.
 */
export const councilAction = defineRpc({
  name: "faro.council-action",
  input: z.object({ chairId: z.string(), action: z.enum(["force", "implement", "captain", "adr", "retry"]) }),
  output: z.object({ message: z.string(), agentId: z.string().nullable(), path: z.string().nullable() }),
});
/** On a failed council's chair: the chair of the council Retry convened in its place, so it runs once. */
export const COUNCIL_RETRY_META = "faro.council.retried";

/** Marks an agent asked to write its progress file; its successor opens when that turn ends. */
export const RESTART_META = "faro.restart";
/** The progress file a restart chain shares, carried from each agent to its successor. */
export const RESTART_FILE_META = "faro.restart.file";

/** Send the digest now, even when nothing changed. */
export const sendDigest = defineRpc({
  name: "faro.digest",
  input: z.object({ force: z.boolean().optional() }),
  output: z.object({ sent: z.boolean(), message: z.string() }),
});

/** Restart fresh: the agent writes its progress, then a new agent carries on from it. */
export const restartAgent = defineRpc({
  name: "faro.restart",
  input: z.object({ agentId: z.string() }),
  output: z.object({ message: z.string() }),
});

/** The painting a theme shows behind the glass, as a data URL. */
export const readScenery = defineRpc({
  name: "faro.scenery",
  input: z.object({ key: z.string().regex(/^[a-z0-9-]+$/) }),
  output: z.object({ dataUrl: z.string().nullable() }),
});

// ── 1.7.0: worktrees, PR loop, Auto-Run, handback, intake, queue, tree, schedules, visual QA, spend ──

export const setupState = z.object({ command: z.string(), state: z.enum(["running", "ok", "failed"]), output: z.string(), at: z.string(), ms: z.number() });
export const worktreeRecord = z.object({
  path: z.string(),
  source: z.string(),
  branch: z.string(),
  port: z.number().nullable(),
  copied: z.array(z.string()),
  missing: z.array(z.string()),
  setup: setupState.nullable(),
  createdAt: z.string(),
});

/** What Faro did when this worktree was created: copied files, its ports, the setup run. */
export const worktreeStatus = defineRpc({
  name: "faro.worktree-status",
  input: z.object({ cwd: z.string() }),
  output: z.object({ record: worktreeRecord.nullable() }),
});

/** Runs the worktree's setup command again. */
export const worktreeSetup = defineRpc({
  name: "faro.worktree-setup",
  input: z.object({ cwd: z.string() }),
  output: z.object({ message: z.string() }),
});

export const prState = z.object({
  available: z.boolean(),
  reason: z.string().nullable(),
  pr: z
    .object({
      number: z.number(),
      url: z.string(),
      title: z.string(),
      state: z.string(),
      draft: z.boolean(),
      mergeable: z.string(),
      review: z.string().nullable(),
      branch: z.string(),
      head: z.string(),
    })
    .nullable(),
  checks: z.object({ passing: z.number(), failing: z.number(), pending: z.number(), failed: z.array(z.string()) }),
  threads: z.array(z.object({ path: z.string(), line: z.number().nullable(), author: z.string(), body: z.string() })),
  watching: z.object({ attempts: z.number(), max: z.number() }).nullable(),
});

/** The branch's pull request through the GitHub CLI: checks and unresolved review threads. */
export const readPr = defineRpc({
  name: "faro.pr",
  input: z.object({ cwd: z.string() }),
  output: prState,
});

/** `fix`: failed CI log to the agent. `review`: unresolved threads to the agent. `watch`: fix until green. `merge`: squash. */
export const prAction = defineRpc({
  name: "faro.pr-action",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), action: z.enum(["fix", "review", "watch", "unwatch", "merge"]) }),
  output: z.object({ message: z.string() }),
});

export const autorunState = z.object({
  cwd: z.string(),
  workspaceId: z.string(),
  state: z.enum(["running", "paused", "done", "stopped", "failed"]),
  task: z.string().nullable(),
  agentId: z.string().nullable(),
  attempt: z.number(),
  done: z.number(),
  total: z.number(),
  message: z.string(),
  log: z.array(z.object({ at: z.string(), text: z.string() })),
  startedAt: z.string(),
});

/** Auto-Run of .faro/plan.md: a fresh agent per open task, the check as the gate, a commit per pass. */
export const autorunAction = defineRpc({
  name: "faro.autorun",
  input: z.object({ cwd: z.string(), workspaceId: z.string().optional(), action: z.enum(["start", "stop", "status"]) }),
  output: z.object({
    state: autorunState.nullable(),
    plan: z.object({ done: z.number(), total: z.number(), next: z.string().nullable(), human: z.boolean() }).nullable(),
  }),
});

/** Where the tree stood when the agent's last turn ended, so edits made by hand since can be handed back. */
export const TURN_END_META = "faro.turnEnd";
/** The tree when a delegated agent was created, so its result is checked against its own changes only. */
export const START_TREE_META = "faro.startTree";

/** Hand back to agent: what you edited by hand since its last turn, as one message. */
export const handBack = defineRpc({
  name: "faro.handback",
  input: z.object({ agentId: z.string(), note: z.string().max(2000).optional() }),
  output: z.object({ message: z.string(), files: z.number() }),
});

/** A GitHub issue read with the GitHub CLI and turned into a clean brief. */
export const readIssue = defineRpc({
  name: "faro.issue",
  input: z.object({ url: z.string().min(8).max(500), cwd: z.string().optional() }),
  output: z.object({ number: z.number(), url: z.string(), title: z.string(), labels: z.array(z.string()), kind: taskKind, prompt: z.string() }),
});

/** Messages waiting for the agent's turn to end green. */
export const QUEUE_META = "faro.queue";
export const queueState = z.object({ items: z.array(z.string()), paused: z.string().nullable() });
export const queueAction = defineRpc({
  name: "faro.queue",
  input: z.object({
    /** Required except for `kick`, which can find the agent by its tag instead. */
    agentId: z.string().optional(),
    action: z.enum(["add", "remove", "clear", "resume", "read", "move", "kick"]),
    text: z.string().max(8000).optional(),
    index: z.number().int().min(0).optional(),
    /** `move`: where the item at `index` goes. */
    to: z.number().int().min(0).optional(),
    /**
     * `kick`: the tag the composer wrote on the queue (a composer can't name its agent). An idle
     * agent with an unpaused queue gets the first message now.
     */
    kick: z.string().max(64).optional(),
  }),
  output: queueState,
});

/** Archives an agent and the agents under it: all of them, or only the finished ones. */
export const archiveTree = defineRpc({
  name: "faro.archive-tree",
  input: z.object({ rootId: z.string(), finishedOnly: z.boolean() }),
  output: z.object({ archived: z.number(), kept: z.number() }),
});

/** Runs a scheduled agent now instead of at its time. */
export const runSchedule = defineRpc({
  name: "faro.schedule-run",
  input: z.object({ id: z.string() }),
  output: z.object({ message: z.string(), agentId: z.string().nullable() }),
});

/** Before/after screenshots of a UI turn, with approve and reject. */
export const VISUAL_KIND = "faro-visual";
export const visualCard = z.object({ id: z.string(), url: z.string(), cwd: z.string(), before: z.string().nullable(), after: z.string().nullable(), error: z.string().nullable() });
export const VISUAL_META = "faro.visual";
export const readShot = defineRpc({
  name: "faro.shot",
  input: z.object({ cwd: z.string(), file: z.string().regex(/^[\w.-]+\.png$/) }),
  output: z.object({ dataUrl: z.string().nullable() }),
});
export const visualAction = defineRpc({
  name: "faro.visual-action",
  input: z.object({ agentId: z.string(), id: z.string(), verdict: z.enum(["approve", "reject"]), note: z.string().max(2000).optional() }),
  output: z.object({ message: z.string() }),
});

/** Claims agents hold in a folder, for the Overview panel. */
export const readClaims = defineRpc({
  name: "faro.claims",
  input: z.object({ cwd: z.string() }),
  output: z.object({ claims: z.array(z.object({ path: z.string(), agentId: z.string(), title: z.string(), at: z.number() })) }),
});

/** Agent turns and minutes by project and flow: where the subscriptions go. */
export const spendRow = z.object({ project: z.string(), flow: z.string(), turns: z.number(), minutes: z.number() });
export const readSpend = defineRpc({
  name: "faro.spend",
  input: z.object({ days: z.number().int().min(1).max(90).optional() }),
  output: z.object({ days: z.number(), rows: z.array(spendRow) }),
});

/**
 * The repo's .faro/check and .faro/config.json as text, exactly the files trust covers, so you can
 * read them before tapping Trust. `hasConfig`: the folder (or a worktree's source) has a config;
 * `check`: what "Configure repo" would write when it hasn't.
 */
export const trustPreview = defineRpc({
  name: "faro.trust-preview",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    files: z.array(z.object({ path: z.string(), text: z.string(), cut: z.boolean() })),
    /** The trust hash of exactly these files, for Trust to send back. Null when there are none. */
    hash: z.string().nullable(),
    trusted: z.boolean(),
    hasConfig: z.boolean(),
    check: z.string().nullable(),
  }),
});

/** Writes a starting .faro/config.json with the detected check and trusts it. Never overwrites. */
export const configureRepo = defineRpc({
  name: "faro.configure-repo",
  input: z.object({ cwd: z.string() }),
  output: z.object({ path: z.string(), check: z.string().nullable(), trusted: z.array(z.string()) }),
});

/** Files changed since the lead's pre-turn checkpoint: what Rewind would put back. */
export const turnChanges = defineRpc({
  name: "faro.turn-changes",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ at: z.string().nullable(), base: z.string().nullable(), files: z.array(gitFile), additions: z.number(), deletions: z.number() }),
});

/** One file's diff against the lead's pre-turn checkpoint. */
export const turnFileDiff = defineRpc({
  name: "faro.turn-file-diff",
  input: z.object({ cwd: z.string(), agentId: z.string(), path: z.string().min(1).max(1000) }),
  output: z.object({ diff: z.string(), cut: z.boolean() }),
});

// ── 1.12 A composer ─────────────────────────────────────────────────────────────────────────────

/** The agent's own id, stamped on its metadata so its composer (which can't name it) can find it. */
export const SELF_META = "faro.me";
/** A tag a composer writes when its agent isn't stamped yet; `composerWho` finds the agent by it. */
export const WHO_META = "faro.who";
export const composerWho = defineRpc({
  name: "faro.composer-who",
  input: z.object({ kick: z.string().min(4).max(64) }),
  output: z.object({ agentId: z.string() }),
});

/** A message sent while a turn runs: a steer waits a few seconds on the daemon, an interrupt goes at once. */
export const steerSend = defineRpc({
  name: "faro.steer",
  input: z.object({ agentId: z.string(), text: z.string().min(1).max(8000), mode: z.enum(["steer", "interrupt"]), hold: z.boolean() }),
  output: z.object({ held: z.boolean() }),
});
/** `now` sends the held steer at once; `cancel` drops it and returns its text (Edit puts that back in the composer). */
export const steerAct = defineRpc({
  name: "faro.steer-act",
  input: z.object({ agentId: z.string(), action: z.enum(["now", "cancel"]) }),
  output: z.object({ text: z.string().nullable() }),
});

/** The little line Faro adds to the chat after a steer or an interrupt it sent. */
export const MARK_KIND = "faro-mark";

/** The side chat: a question about the thread, answered by a cheap read-only helper that changes nothing. */
export const btwAsk = defineRpc({
  name: "faro.btw-ask",
  input: z.object({ agentId: z.string(), question: z.string().min(1).max(2000) }),
  output: z.object({ answer: z.string(), by: z.string() }),
});
/** "Is this right?": the same helper from another vendor when there is one, asked for a verdict on one claim. */
export const btwCheck = defineRpc({
  name: "faro.btw-check",
  input: z.object({ agentId: z.string(), claim: z.string().min(1).max(1500) }),
  output: z.object({ verdict: z.enum(["right", "partly", "wrong"]).nullable(), evidence: z.string(), by: z.string(), otherVendor: z.boolean() }),
});
/** The last answer's sentences, to pick one to check. */
export const btwClaims = defineRpc({
  name: "faro.btw-claims",
  input: z.object({ agentId: z.string() }),
  output: z.object({ claims: z.array(z.string()) }),
});
/** Archives the helper the side chat started. Called when the panel closes. */
export const btwClose = defineRpc({
  name: "faro.btw-close",
  input: z.object({ agentId: z.string() }),
  output: z.object({ closed: z.boolean() }),
});

/** Shell commands an answer offers, as a card under it. Nothing runs until a tap. */
export const COMMANDS_KIND = "faro-commands";
export const commandsCard = z.object({
  commands: z
    .array(
      z.object({
        command: z.string(),
        risk: z.enum(["read", "write", "destructive"]),
        notes: z.array(z.object({ text: z.string(), tone: z.enum(["info", "warn", "bad", "ok"]), vars: z.record(z.string(), z.string()).optional() })).max(6),
      }),
    )
    .max(6),
});
/** Runs one of them in a terminal in the agent's folder. A destructive one needs `held` (press and hold). */
export const runCommand = defineRpc({
  name: "faro.run",
  input: z.object({ agentId: z.string(), command: z.string().min(1).max(700), held: z.boolean().optional() }),
  output: z.object({ terminalId: z.string(), name: z.string() }),
});
/** The terminal's latest lines, and the exit code once the command ended. */
export const runRead = defineRpc({
  name: "faro.run-read",
  input: z.object({ terminalId: z.string(), command: z.string().max(700) }),
  output: z.object({ lines: z.array(z.string()), exit: z.number().nullable(), alive: z.boolean() }),
});
/** Searches the attachment source Faro registers for the composer's + menu: other threads' recaps. */
export const attachSearch = defineRpc({
  name: "faro.attach-search",
  input: z.object({ query: z.string().max(200).default("") }),
  output: z.object({
    items: z.array(
      z.object({ id: z.string(), identifier: z.string(), title: z.string(), subtitle: z.string().optional(), url: z.string(), text: z.string(), resourceType: z.string() }),
    ),
  }),
});

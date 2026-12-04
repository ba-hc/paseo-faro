/**
 * Approve for me, on the daemon: from the `agent.permission.before` hook, for a thread you turned
 * it on for (and only while the setting is on), decide what the request itself settles with no
 * model, ask a judge from another vendor about the rest, and answer with `respondToPermission`.
 * Every decision is logged on the agent and in a card in the chat; a judge that is unsure leaves
 * the request to you with its note; three blocks in a row pause it. Off unless both switches are on.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { PaseoApi } from "./paseo";
import { denyAction, fileOf, onceAction, shellOf } from "./interrupt";
import { realOf, realUnder } from "./trust";
import { redactSecrets } from "../shared/redact";
import {
  AP_KIND,
  APPROVALS_META,
  JUDGE_CRITERIA,
  JUDGE_INSTRUCTIONS,
  fromJudge,
  isApproving,
  judgeText,
  readApprovals,
  record,
  resumed,
  triage,
  type Approvals,
  type Entry,
  type Verdict,
} from "../shared/approve";

export type JudgeAnswer = { choice: string; confidence: number | null };
export type Judge = { label: string; ask: (text: string) => Promise<JudgeAnswer | null> };

type Request = { id?: string; kind?: string; actions?: unknown } & Record<string, unknown>;
type HookAgent = { id: string; background: boolean; cwd?: string | null; metadata?: Readonly<Record<string, unknown>> | null };

export type ApproveDeps = {
  /** The judge, or null when none is configured (then only what rules settle is decided). */
  judge: () => Promise<Judge | null>;
  respond: (agentId: string, requestId: string, response: { behavior: "allow" | "deny"; selectedActionId?: string; message?: string }) => Promise<void>;
  setMeta: (agentId: string, patch: Record<string, unknown>) => Promise<void>;
  append: (agentId: string, id: string, data: { id: string; at: string }) => Promise<void>;
  push: (title: string, body: string, key: string, agentId: string) => Promise<void>;
  now: () => number;
  /** Faro answered a request for you: Mission's "Resolved without you". */
  decided?: (agentId: string, what: string) => void;
};

const CARD_WINDOW_MS = 10 * 60_000;

export class ApproveForMe {
  private readonly deps: ApproveDeps;
  /** One request at a time per agent, so the log and the block count never race. */
  private readonly chains = new Map<string, Promise<unknown>>();
  /** The card in the chat that new entries go under; a turn's end or ten quiet minutes starts another. */
  private readonly cards = new Map<string, { id: string; at: number }>();
  /** Keeps two cards made in the same millisecond (a turn ending and the next one asking) distinct. */
  private cardSeq = 0;

  constructor(deps: ApproveDeps) {
    this.deps = deps;
  }

  /** A turn ended: the next decision opens a new card. */
  endTurn(agentId: string): void {
    this.cards.delete(agentId);
    this.latest.delete(agentId);
  }

  /**
   * Answers the request, or returns false to leave it to you. `enabled` is the Faro setting: when
   * it is off nothing here runs, whatever a thread's own switch says.
   */
  async handle(agent: HookAgent, request: Request, enabled: boolean): Promise<boolean> {
    if (!enabled || agent.background || !isApproving(agent.metadata) || typeof request.id !== "string") return false;
    // The hook's snapshot can predate a resume: `latest` has what this daemon last wrote.
    const state = this.latest.get(agent.id) ?? readApprovals(agent.metadata);
    if (state.paused) return false;
    const run = (this.chains.get(agent.id) ?? Promise.resolve()).then(() => this.decide(agent, request, request.id as string), () => this.decide(agent, request, request.id as string));
    const settled = run.catch(() => false);
    this.chains.set(agent.id, settled);
    // The queue only needs the previous request while it runs; keeping it forever leaks one entry per agent.
    void settled.then(() => {
      if (this.chains.get(agent.id) === settled) this.chains.delete(agent.id);
    });
    return run;
  }

  private async decide(agent: HookAgent, request: Request, requestId: string): Promise<boolean> {
    // Fresh state: an earlier request in the chain may have changed it since the hook read it.
    // A plan or a question is yours, never decided here and never logged.
    if (request.kind === "plan" || request.kind === "question") return false;
    const state = this.latest.get(agent.id) ?? readApprovals(agent.metadata);
    if (state.paused) return false;
    const shell = shellOf(request as never);
    const rawFile = shell ? null : fileOf(request as never, agent.cwd);
    const cwd = shell?.cwd ?? agent.cwd ?? null;
    // Resolve ".." (file and cwd the same way): "inside the project" must not be fooled by a path
    // that climbs out of it, and a Windows-style cwd must compare against a Windows-style file.
    const file = rawFile && isAbsolute(rawFile) ? resolve(rawFile) : rawFile;
    let facts = { kind: request.kind ?? null, command: shell?.command ?? null, cwd: cwd && isAbsolute(cwd) ? resolve(cwd) : cwd, file };
    // A symlink inside the project can point out of it. Compare the real paths, not the spelling:
    // when the real file leaves, keep its outside path so triage asks instead of allowing it.
    if (file && isAbsolute(file) && cwd && isAbsolute(cwd)) {
      const realCwd = await realOf(cwd);
      const realFile = await realUnder(realCwd, file);
      facts = { ...facts, cwd: realCwd, file: realFile ?? (await realOf(file)) };
    }
    let t = triage(facts);
    let by: Entry["by"] = "rules";
    let judgeLabel = state.judge;
    if (t.v === "judge" && shell) {
      const judge = await this.deps.judge().catch(() => null);
      if (judge) {
        const answer = await judge.ask(judgeText(redactSecrets(shell.command), agent.cwd ? basename(agent.cwd.replace(/[\\/]+$/, "")) : null)).catch(() => null);
        const v = fromJudge(answer);
        t = v;
        by = "judge";
        judgeLabel = judge.label;
      } else t = { v: "ask", r: 1, why: "No judge is set up, so this one is yours." };
    }
    // The daemon answers a bare allow with the first allow option offered. If the only allow options
    // remember the grant ("Always allow", "Don't ask again"), Faro must not grant more than this request.
    if (t.v === "ok" && Array.isArray(request.actions) && request.actions.length > 0 && !onceAction(request.actions)) {
      t = { v: "ask", r: t.r, why: "Its only way to allow would also remember it, so this one is yours." };
    }
    const v: Verdict = t.v === "judge" ? "ask" : t.v;
    const at = new Date(this.deps.now()).toISOString();
    const card = this.cardFor(agent.id, at);
    const label = shell ? shell.command : (file ?? String(request.kind ?? "request"));
    let entry: Entry = { req: requestId, at, cmd: redactSecrets(label).replace(/\s+/g, " ").slice(0, 200), v, r: t.r, why: t.why, by, card: card.id };
    // Answer first: a decision that didn't go through is logged as left to you, not as approved or blocked.
    let answered = false;
    if (v !== "ask") {
      try {
        const once = v === "ok" ? onceAction(request.actions) : undefined;
        const deny = v === "no" ? denyAction(request.actions) : undefined;
        const response = v === "ok" ? { behavior: "allow" as const, ...(once ? { selectedActionId: once } : {}) } : { behavior: "deny" as const, message: `Faro blocked this: ${t.why} Choose another way, or ask the user.`, ...(deny ? { selectedActionId: deny } : {}) };
        await this.answer(agent.id, requestId, response);
        answered = true;
        // A logging hook must never turn a delivered answer into a logged "left to you".
        try {
          this.deps.decided?.(agent.id, entry.cmd);
        } catch (error) {
          console.error("Faro: approve decided:", error);
        }
      } catch (error) {
        console.error(`Faro: approve ${agent.id.slice(0, 8)}:`, error);
        entry = { ...entry, v: "ask", why: "Faro couldn't answer it, so it's yours." };
      }
    }
    const { next, pausedNow } = record({ ...state, judge: judgeLabel }, entry);
    this.latest.set(agent.id, next);
    this.trimCaches();
    await this.deps.setMeta(agent.id, { [APPROVALS_META]: next as unknown as Record<string, unknown> }).catch(() => undefined);
    if (card.fresh) await this.deps.append(agent.id, card.id, { id: card.id, at }).catch((error) => console.error("Faro: approvals card:", error));
    if (pausedNow) await this.deps.push("Approve for me paused", `${PAUSE_TEXT} Open the thread to turn it back on.`, `approve-paused:${agent.id}:${at}`.slice(0, 128), agent.id).catch(() => undefined);
    return answered;
  }

  /** The hook runs as the request opens; the daemon may register it a beat later, so a refused answer is retried. */
  private async answer(agentId: string, requestId: string, response: Parameters<ApproveDeps["respond"]>[2]): Promise<void> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.deps.respond(agentId, requestId, response);
        return;
      } catch (error) {
        last = error;
        if (attempt < 2) await new Promise((done) => setTimeout(done, 200 * (attempt + 1)));
      }
    }
    throw last;
  }

  /** What was last written, so the next request in the chain doesn't read the hook's older snapshot. Cleared when a turn ends. */
  private readonly latest = new Map<string, Approvals>();

  private cardFor(agentId: string, at: string): { id: string; fresh: boolean } {
    const now = this.deps.now();
    const hit = this.cards.get(agentId);
    if (hit && now - hit.at < CARD_WINDOW_MS) return { id: hit.id, fresh: false };
    const id = `approvals-${agentId.slice(0, 8)}-${at.replace(/[^0-9]/g, "").slice(0, 17)}-${++this.cardSeq}`;
    this.cards.set(agentId, { id, at: now });
    this.trimCaches();
    return { id, fresh: true };
  }

  /**
   * A turn only calls `endTurn` when it completes. Failed and canceled turns (and agents archived
   * without one) would otherwise leave a cache entry per agent for the daemon's whole life.
   */
  private trimCaches(): void {
    for (const key of this.cards.keys()) {
      if (this.cards.size <= 1_000) break;
      this.cards.delete(key);
    }
    // Never drop a paused entry: losing it could let a request be decided after the pause.
    for (const [id, state] of this.latest) {
      if (this.latest.size <= 1_000) break;
      if (!state.paused) this.latest.delete(id);
    }
  }

  /** Turn it back on after a pause: the count starts over. */
  async resume(agentId: string, metadata: Readonly<Record<string, unknown>> | null | undefined): Promise<void> {
    const next = resumed(readApprovals(metadata));
    this.latest.set(agentId, next);
    this.trimCaches();
    await this.deps.setMeta(agentId, { [APPROVALS_META]: next as unknown as Record<string, unknown> });
  }

}

const PAUSE_TEXT = "Three requests in a row were blocked, so something is off; from here Faro asks you.";

// ── A judge over HTTP ──────────────────────────────────────────────────────────────────────────

const ENDPOINT = { go: "https://opencode.ai/inference/go/systemone/v1/systemone", gemini: "https://generativelanguage.googleapis.com/v1beta/decisions" } as const;
const TIMEOUT_MS = 3000;

async function keyFor(mode: "go" | "gemini", env: Record<string, string | undefined>): Promise<string | null> {
  if (mode === "gemini") return env.GEMINI_API_KEY || env.GOOGLE_API_KEY || null;
  if (env.OPENCODE_API_KEY) return env.OPENCODE_API_KEY;
  const roots = [env.XDG_DATA_HOME, join(homedir(), ".local", "share"), env.LOCALAPPDATA, env.APPDATA].filter((d): d is string => !!d);
  for (const root of roots) {
    try {
      const auth = JSON.parse(await readFile(join(root, "opencode", "auth.json"), "utf8")) as Record<string, { key?: unknown }>;
      const found = auth["opencode-go"]?.key ?? auth.opencode?.key;
      if (typeof found === "string" && found) return found;
    } catch {
      // No OpenCode login under this root.
    }
  }
  return null;
}

/**
 * A judge from the decision model Faro already uses for routing (Settings → Routing), asked one
 * multiple-choice question about one redacted command. `mode` "off" has no judge. Any failure or
 * a slow answer is "no answer", and no answer means the request comes to you.
 */
export function httpJudge(mode: "go" | "gemini" | "off" | undefined, deps: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): Judge | null {
  if (!mode || mode === "off") return null;
  const doFetch = deps.fetch ?? fetch;
  const env = deps.env ?? (process.env as Record<string, string | undefined>);
  return {
    label: mode === "go" ? "Gemini Decision 1 (OpenCode Go)" : "Gemini Decision 1",
    ask: async (text) => {
      const key = await keyFor(mode, env);
      if (!key) return null;
      const body = { model: "gemini-decision-1", [mode === "go" ? "state" : "input"]: text, questions: { verdict: { type: "choice", instructions: JUDGE_INSTRUCTIONS, criteria: JUDGE_CRITERIA } } };
      const auth: Record<string, string> = mode === "go" ? { authorization: `Bearer ${key}` } : { "x-goog-api-key": key };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const res = await doFetch(ENDPOINT[mode], { method: "POST", headers: { "content-type": "application/json", "user-agent": "paseo-faro", ...auth }, body: JSON.stringify(body), signal: controller.signal });
        if (!res.ok) return null;
        const json = (await res.json()) as { answers?: { verdict?: { choice?: unknown; confidence?: unknown; probabilities?: Record<string, unknown> } } };
        const answer = json.answers?.verdict;
        const choice = answer?.choice;
        if (typeof choice !== "string" || !["approve", "block", "ask"].includes(choice)) return null;
        const p = answer?.confidence ?? answer?.probabilities?.[choice];
        return { choice, confidence: typeof p === "number" ? p : null };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** The real dependencies, made from one call's Paseo API. */
export function approveDeps(paseo: PaseoApi, extra: { judge: ApproveDeps["judge"]; push: ApproveDeps["push"]; decided?: ApproveDeps["decided"] }): ApproveDeps {
  return {
    ...(extra.decided ? { decided: extra.decided } : {}),
    judge: extra.judge,
    respond: (agentId, requestId, response) => paseo.agents.ref(agentId).respondToPermission({ requestId, response }),
    setMeta: (agentId, patch) => paseo.agents.ref(agentId).setMetadata(patch as never),
    append: async (agentId, id, data) => {
      await paseo.agents.ref(agentId).timeline.append({ type: "plugin", id, kind: AP_KIND, version: 1, data });
    },
    push: extra.push,
    now: Date.now,
  };
}

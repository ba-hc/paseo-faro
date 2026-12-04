import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FaroValues } from "../shared/contracts";
import { TASK_KINDS, classifyDetail, type TaskKind } from "../shared/router";
import { classifierText } from "../shared/redact";

/**
 * Task kinds from a decision model when the keyword rules are not sure.
 *
 * The rules settle most prompts for free. A prompt with no keyword, or with keywords of two
 * kinds ("arregla el layout del botón"), goes to Gemini Decision 1: a classifier that answers a
 * multiple-choice question with probabilities in a few hundred milliseconds. Only the start of
 * the task's prose is sent, with code blocks dropped and secrets redacted (shared/redact.ts). Any failure falls back to the rules, so routing never waits on the network for long.
 */

export type Decider = "go" | "gemini" | "off";
export type KindDecision = { kind: TaskKind; by: "rules" | "go" | "gemini"; confidence: number | null };

const MODEL = "gemini-decision-1";
const ENDPOINT: Record<Exclude<Decider, "off">, string> = {
  go: "https://opencode.ai/inference/go/systemone/v1/systemone",
  gemini: "https://generativelanguage.googleapis.com/v1beta/decisions",
};
export const DECIDER_LABEL: Record<Exclude<Decider, "off">, string> = { go: "Gemini Decision 1 (OpenCode Go)", gemini: "Gemini Decision 1" };

/** Below this the model is guessing too; the rules' first hit is as good. */
const MIN_CONFIDENCE = 0.6;
const TIMEOUT_MS = 2500;
/** After an auth or network failure, skip the model for a while instead of slowing every route. */
const BACKOFF_MS = 10 * 60_000;

const INSTRUCTIONS = "Which kind of software task does this request to a coding agent ask for? Pick the main one.";
const CRITERIA: Record<TaskKind, string> = {
  plan: "Design or plan before coding: architecture, approach, spec, trade-offs, a roadmap.",
  build: "Implement a feature or a substantial code change, with its tests.",
  debug: "Find and fix a bug, an error, a crash or a failing test.",
  review: "Review, audit or critique existing code, a diff or a pull request.",
  ui: "Visual or interaction work on a user interface: layout, styles, components, animation.",
  explore: "Read, search and explain code or answer a question without changing anything.",
  quick: "A tiny mechanical change: rename, typo, version bump, formatting, a one-liner.",
};

/** Keyed by mode and text: an answer from one model never stands in for another's. */
const cache = new Map<string, KindDecision>();
let keys: { mode: Decider; key: string | null; at: number } | null = null;
/** Backoff per mode, so a bad OpenCode Go key doesn't also block the Gemini API. */
const downUntil: Record<Exclude<Decider, "off">, number> = { go: 0, gemini: 0 };
let lastError = "";

/** OPENCODE_API_KEY, else the Go key OpenCode itself saved; GEMINI_API_KEY for Google directly. */
async function keyFor(mode: Exclude<Decider, "off">): Promise<string | null> {
  // A found key is kept 5 minutes; a missing one only 15 s, so a key set just now is seen.
  if (keys && keys.mode === mode && Date.now() - keys.at < (keys.key ? 5 * 60_000 : 15_000)) return keys.key;
  let key: string | null = null;
  if (mode === "gemini") {
    key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
  } else {
    key = process.env.OPENCODE_API_KEY || null;
    // OpenCode under WSL or Git Bash uses the XDG paths; a native Windows install uses AppData.
    const roots = [process.env.XDG_DATA_HOME, join(homedir(), ".local", "share"), process.env.LOCALAPPDATA, process.env.APPDATA].filter(
      (d): d is string => !!d,
    );
    for (const root of key ? [] : roots) {
      try {
        const auth = JSON.parse(await readFile(join(root, "opencode", "auth.json"), "utf8")) as Record<string, { key?: unknown }>;
        const found = auth["opencode-go"]?.key ?? auth.opencode?.key;
        if (typeof found === "string" && found) {
          key = found;
          break;
        }
      } catch {
        // No OpenCode login under this root.
      }
    }
  }
  keys = { mode, key, at: Date.now() };
  return key;
}

class Timeout extends Error {
  constructor() {
    super(`no answer in ${TIMEOUT_MS} ms`);
  }
}

/** A non-2xx answer. Only 429 and 5xx are worth asking again. */
class HttpStatus extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Two retries (three asks at most) with a bounded, short backoff: routing never waits long. */
const RETRIES = 2;
const RETRY_DELAYS_MS = [200, 500];

const isTransient = (error: unknown): boolean => (error instanceof HttpStatus ? error.status === 429 || error.status >= 500 : !(error instanceof Timeout));
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function report(message: string, key: string): void {
  const safe = message.split(key).join("***").slice(0, 300);
  if (safe === lastError) return;
  lastError = safe;
  console.error(`Faro: decision model failed, using rules: ${safe}`);
}

/** `AbortSignal.timeout` is newer than the TypeScript lib this plugin compiles against, but present in every Node it runs on. */
const timeoutSignal = (ms: number): AbortSignal => (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout(ms);

async function askOnce(mode: Exclude<Decider, "off">, key: string, text: string): Promise<{ kind: TaskKind; confidence: number | null } | null> {
  const body = {
    model: MODEL,
    [mode === "go" ? "state" : "input"]: text,
    questions: { kind: { type: "choice", instructions: INSTRUCTIONS, criteria: CRITERIA } },
  };
  const auth: Record<string, string> = mode === "go" ? { authorization: `Bearer ${key}` } : { "x-goog-api-key": key };
  // A signal that owns its own timer: the fetch is aborted even if the socket never answers,
  // and there is no separate timer left to clear or forget.
  const signal = timeoutSignal(TIMEOUT_MS);
  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetch(ENDPOINT[mode], {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "paseo-faro", ...auth },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw new Timeout();
    throw error;
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new HttpStatus(res.status, `HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    // A malformed body is a bad answer, not an outage: fall back to the rules and let the next
    // route ask again. The caller remembers the fallback for this exact text.
    return null;
  }
  const parsed = json as { answers?: { kind?: { choice?: unknown; confidence?: unknown; probabilities?: Record<string, unknown> } } };
  const answer = parsed.answers?.kind;
  const choice = answer?.choice;
  if (typeof choice !== "string" || !(TASK_KINDS as readonly string[]).includes(choice)) return null;
  const p = answer?.confidence ?? answer?.probabilities?.[choice];
  return { kind: choice as TaskKind, confidence: typeof p === "number" ? p : null };
}

async function ask(mode: Exclude<Decider, "off">, key: string, text: string): Promise<{ kind: TaskKind; confidence: number | null } | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await askOnce(mode, key, text);
    } catch (error) {
      if (attempt >= RETRIES || !isTransient(error)) throw error;
      await pause(RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]!);
    }
  }
}

function remember(cacheKey: string, decision: KindDecision): KindDecision {
  cache.set(cacheKey, decision);
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return decision;
}

/** The kind of a task: the rules when they are sure, the decision model when they are not. */
export async function decideKind(text: string, values: FaroValues | null): Promise<KindDecision> {
  const rules = classifyDetail(text);
  const fallback: KindDecision = { kind: rules.kind, by: "rules", confidence: null };
  const mode: Decider = values?.routeDecider ?? "off";
  const trimmed = classifierText(text);
  if (mode === "off" || rules.sure || trimmed.length < 12 || Date.now() < downUntil[mode]) return fallback;
  const cacheKey = `${mode}:${trimmed}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const key = await keyFor(mode);
  if (!key) return fallback;
  try {
    const answer = await ask(mode, key, trimmed);
    if (!answer) return remember(cacheKey, fallback);
    // A weak answer still breaks a tie between kinds the rules both matched.
    const trusted = (answer.confidence ?? 1) >= MIN_CONFIDENCE || rules.hits.includes(answer.kind);
    const decision: KindDecision = trusted ? { kind: answer.kind, by: mode, confidence: answer.confidence } : fallback;
    if (trusted && answer.kind !== rules.kind) {
      console.log(`Faro: ${DECIDER_LABEL[mode]} changed kind ${rules.kind} → ${answer.kind} (${Math.round((answer.confidence ?? 1) * 100)}%).`);
    }
    return remember(cacheKey, decision);
  } catch (error) {
    report(error instanceof Error ? error.message : String(error), key);
    // Bad keys and outages would cost a timeout on every route; timeouts alone just fall back.
    if (!(error instanceof Timeout)) downUntil[mode] = Date.now() + BACKOFF_MS;
    return fallback;
  }
}

/** Forget the cached key and any backoff: called when Faro's settings change and by Doctor. */
export function resetDecider(): void {
  keys = null;
  downUntil.go = 0;
  downUntil.gemini = 0;
}

/** Whether a key for `mode` is on this machine (env or OpenCode's own login). No network call. */
export async function hasDeciderKey(mode: Exclude<Decider, "off">): Promise<boolean> {
  return !!(await keyFor(mode));
}

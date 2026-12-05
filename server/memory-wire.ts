/**
 * Faro 1.13 M, wired to the daemon in one place so index.server.ts needs a registration block, a line
 * in the turn hook and the tools in the open hook: what a finished turn leaves in the project's memory,
 * the corrections you make more than once, the rule candidates a reproduced review finding leaves (Loop 3,
 * accepted into `.faro/config.json` only when you say so), a council's decision, and the calls Recall makes. Every
 * handler is in `server/memory.ts` or `shared/memory.ts`; this file only connects them.
 */
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import type { Recap } from "../shared/recap";
import type { TurnEntry } from "./turns";
import type { Councils } from "./council";
import { stanceOf, adrTitle } from "../shared/council";
import { relPath } from "../shared/hardchecks";
import {
  bestSentence,
  CAPS,
  cleanRecord,
  clipText,
  decisionRecord,
  noteRecord,
  recentRecords,
  ruleRecord,
  searchMemory,
  standingRules,
  suggestRules,
  turnRecord,
  userMessages,
  type Dismissed,
  type Hit,
  type MemoryRecord,
} from "../shared/memory";
import { memoryAcceptRule, memoryDismissSuggestion, memoryForget, memoryForgetProject, memoryNote, memorySearch, memorySuggestions, memoryStats } from "../shared/memory-contracts";
import { faroState } from "./state";
import { crewView } from "./crew";
import { onReviewReproduced } from "./fleet";
import { MemoryStore, memory, memoryTools, projectOf, type ProjectId } from "./memory";
import { suggestHouseRuleFromNotes, type HouseRuleCandidate } from "./house";
import { addRuleToConfig } from "./repofiles";
import { REVIEW_SEVERITIES, type ProvenFinding } from "./reviewer";

export type MemoryDeps = {
  values: () => Promise<FaroValues | null>;
  /** A folder in the quick-chats area: no project, so nothing to remember. */
  plainChat: (cwd: string, values: FaroValues | null) => boolean;
  /** The store; Faro's own by default. */
  store?: MemoryStore;
};

type HookAgent = { id: string; title: string | null; cwd: string; background: boolean; parentAgentId: string | null; metadata?: Readonly<Record<string, unknown>> | null };

export type MemoryWire = {
  /** From `agent.turn.after` for a completed turn, with what that hook already read. Never throws. */
  afterTurn(agent: HookAgent, turnId: string | null, entries: readonly TurnEntry[], recap: Recap | null, values: FaroValues | null): Promise<void>;
  /** `faro_recall` and `faro_note`, for `agent.open.before`. */
  tools(): AgentToolDefinition[];
  /** A council's decision becomes a record when it settles. */
  watchCouncils(councils: Councils, paseo: () => PaseoApi | null): void;
  /** An ADR Faro saved from a council: the decision's record gets the file. */
  adrSaved(chair: { id: string; cwd: string }, question: string, decision: string, path: string): Promise<void>;
  dispose(): void;
};

/** Threads whose first words are Faro's or another agent's, not yours: nothing there counts as something you said. */
const NOT_YOURS = ["faro.role", "faro.autorun", "faro.arena", "faro.schedule", "faro.harvest", "faro.council", "faro.council.id", "faro.swarm", "faro.swarm.id", "faro.hive", "faro.delegatedBy", "faro.restart.from", "faro.handoff.from"] as const;

/** A council's seats and its chair: their words are positions, and the decision is kept as its own record. */
export function councilThread(agent: Pick<HookAgent, "metadata">): boolean {
  const meta = agent.metadata ?? {};
  return ["faro.council", "faro.council.id", "faro.council.chair"].some((key) => meta[key] !== undefined && meta[key] !== null) || meta["faro.role"] === "council" || meta["faro.role"] === "council-chair";
}

/** A thread you started and typed into yourself, where a correction is yours. */
export function yourThread(agent: Pick<HookAgent, "parentAgentId" | "metadata">): boolean {
  if (agent.parentAgentId) return false;
  const meta = agent.metadata ?? {};
  return !NOT_YOURS.some((key) => meta[key] !== undefined && meta[key] !== null && meta[key] !== false);
}

const DISMISSED = "memoryDismissed";
const DISMISSED_MAX = 200;

function readDismissed(): Dismissed[] {
  const raw = faroState.get(DISMISSED) as unknown;
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is Dismissed => !!d && typeof d === "object" && typeof (d as Dismissed).project === "string" && typeof (d as Dismissed).text === "string");
}

function writeDismissed(list: readonly Dismissed[]): void {
  faroState.set(DISMISSED, list.slice(-DISMISSED_MAX).map((d) => ({ project: d.project, text: d.text })));
}

const plainMarkup = (text: string): string => text.replace(/\*\*|__|`/g, "");

function view(hit: Hit) {
  const r = hit.record;
  const terms = hit.terms;
  return {
    id: r.id,
    kind: r.kind,
    project: r.project,
    root: r.root ?? r.cwd,
    agentId: r.agentId,
    title: r.title,
    at: r.at,
    ask: bestSentence(r.ask, terms, 240),
    // A note is short and meant to be read whole.
    found: r.kind === "note" ? r.said : bestSentence(r.said, terms, 320),
    next: r.next,
    files: r.files,
    terms,
    score: Math.round(hit.score * 1000) / 1000,
  };
}

/**
 * Loop 3: the House Check that what memory learned asks for. Notes and rules (and turns that read as a failure or a
 * review finding) of one project go to `suggestHouseRuleFromNotes`; null when no lesson repeats. No RPC changes:
 * callers (the House screen, a tool) pass the records and the checks the project has.
 */
export function houseRuleFromMemory(records: readonly MemoryRecord[], existing: readonly { id?: string; pattern?: string }[] = [], project?: string): HouseRuleCandidate | null {
  const notes = records
    .filter((r) => (!project || r.project === project) && r.kind !== "decision")
    .map((r) => ({ id: r.id, text: r.kind === "turn" ? [r.ask, r.said].filter(Boolean).join(" ") : r.said || r.ask, kind: r.kind === "turn" ? "turn" : r.kind, files: r.files }));
  return suggestHouseRuleFromNotes(notes, existing);
}

// ── Loop 3: a reproduced review finding, kept as a rule candidate ───────────────────────────────

/** The longest fix kept, before the scope: a rule line is read on every turn, and a broad or long one is noise. */
export const CANDIDATE_FIX_MAX = 160;
/** One review leaves at most this many: it is one thread, and a rule seen once is only a candidate. */
export const CANDIDATES_PER_REVIEW = 3;
/** The scope ("server/api/: ") may take this many characters of the sentence. */
const SCOPE_MAX = 48;
// A fix that points at a place ("line 12", "this function", "above") says nothing about the next time.
const PLACE = /\b(?:lines?|ln|l)\s*#?\d+\b|:\d+\b|\bthis (?:line|function|method|file|call|test|check|branch|block|case)\b|\b(?:here|above|below)\b/i;
const NOT_A_RULE = /^(?:this|that|these|those|it|its|here|there|i|we|you|they|the (?:line|code|function|method|file|call|test))\b/i;

/** The fix as a one-line rule, or null when it doesn't read as one: too short, a question, or about one place. */
function generalFix(fix: unknown, max: number): string | null {
  if (typeof fix !== "string") return null;
  const flat = fix.replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  if (flat.length < 12 || flat.split(" ").length < 3 || flat.endsWith("?") || PLACE.test(flat) || NOT_A_RULE.test(flat)) return null;
  const clipped = clipText(flat, max);
  // A secret in the sentence was masked: what is left would not read as a rule.
  return /\[redacted/i.test(clipped) ? null : clipped;
}

/** The finding's file relative to the project, or null when it is outside it or not a plain path. */
function projectFile(file: unknown, cwd: string): string | null {
  if (typeof file !== "string") return null;
  const rel = relPath(file.trim(), cwd).replace(/^(?:\.\/)+/, "");
  // eslint-disable-next-line no-control-regex
  if (!rel || /^(?:[a-z]:)?\//i.test(rel) || rel.split("/").includes("..") || /[\u0000-\u001f\u007f]/.test(rel)) return null;
  return rel;
}

export type RuleCandidate = { text: string; file: string };

/**
 * The rule candidates a review's reproduced findings give: the fix sentence, in the scope of its file's folder ("server/: …";
 * a file at the root is its own scope), for the findings whose fix reads as a general rule. Worst findings first, the same
 * words once, at most `CANDIDATES_PER_REVIEW`. Nothing is written here and nothing reaches the repo: `suggestRules` offers a
 * candidate only once it comes from two threads, and `memoryAcceptRule` is what writes it, when you say so.
 */
export function ruleCandidates(findings: ReadonlyArray<Pick<ProvenFinding, "file" | "sev" | "fix">>, cwd: string): RuleCandidate[] {
  const rank = (sev: string): number => {
    const i = (REVIEW_SEVERITIES as readonly string[]).indexOf(sev);
    return i < 0 ? 2 : i;
  };
  const out: RuleCandidate[] = [];
  const seen = new Set<string>();
  for (const f of [...findings].sort((a, b) => rank(a.sev) - rank(b.sev))) {
    const file = projectFile(f.file, cwd);
    if (!file) continue;
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const named = `${dir ? `${dir}/` : file}: `;
    // A long path is left out of the sentence rather than cutting the fix: the record keeps the file.
    const scope = named.length <= SCOPE_MAX ? named : "";
    const fix = generalFix(f.fix, Math.min(CANDIDATE_FIX_MAX, CAPS.rule - scope.length));
    if (!fix) continue;
    const text = `${scope}${fix}`;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, file });
    if (out.length >= CANDIDATES_PER_REVIEW) break;
  }
  return out;
}

/**
 * The `rule` record for one candidate, from the thread that asked for the review (so the second thread to raise the same rule
 * is what makes it a suggestion). The id is of thread and words, so the same thread saying it again keeps one record.
 */
export function candidateRecord(candidate: RuleCandidate, input: { thread: string; cwd: string; project: ProjectId; at: string }): MemoryRecord {
  const base = ruleRecord({ sentence: candidate.text, agent: { id: input.thread, title: `Review finding in ${candidate.file}`, cwd: input.cwd }, project: input.project, at: input.at });
  return cleanRecord({ ...base, files: [candidate.file] });
}

export function registerMemory(server: PluginServerContext, deps: MemoryDeps): MemoryWire {
  const store = deps.store ?? memory;
  const tools = memoryTools({ store, enabled: async () => (await deps.values())?.memory !== false });
  let restoreCouncils: (() => void) | null = null;

  // ── RPCs ──
  server.handle(memorySearch, async ({ query, cwd, everywhere, limit, kinds }) => {
    const all = await store.records();
    const id = !everywhere && cwd ? await projectOf(cwd) : null;
    const opts = { project: id?.project ?? null, limit, ...(kinds?.length ? { kinds } : {}) };
    const q = query.trim();
    const hits: Hit[] = q ? searchMemory(all, q, opts) : recentRecords(all, opts).map((record) => ({ record, score: 0, terms: [], snippet: "" }));
    const total = all.filter((r) => r.kind !== "rule" && (!id || r.project === id.project)).length;
    return { hits: hits.map(view), scope: id ? ("project" as const) : ("everywhere" as const), name: id ? (id.root.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? id.root) : null, total };
  });

  server.handle(memoryForget, async ({ id }) => ({ ok: await store.forget(id) }));

  server.handle(memoryForgetProject, async ({ cwd }) => {
    const id = await projectOf(cwd);
    const removed = await store.forgetProject(id.project);
    writeDismissed(readDismissed().filter((d) => d.project !== id.project));
    return { removed };
  });

  server.handle(memoryStats, async () => {
    const s = await store.stats();
    return { total: s.total, bytes: s.bytes, kinds: s.kinds, projects: s.projects.slice(0, 200), path: store.path };
  });

  /** The rules offered for a project (the one `cwd` belongs to) or every project: corrections and reproduced review findings alike. */
  const suggestionsFor = async (cwd: string | undefined) => {
    const all = await store.records();
    const id = cwd ? await projectOf(cwd) : null;
    const rules = all.filter((r) => r.kind === "rule" && (!id || r.project === id.project));
    // What CREW.md already says is not offered again.
    const covered: Array<{ project: string; text: string }> = [];
    const roots = new Map<string, string>();
    for (const r of rules) if (!roots.has(r.project)) roots.set(r.project, r.root ?? r.cwd);
    for (const [project, root] of roots) {
      const crew = await crewView(root).catch(() => null);
      for (const text of crew?.rules ?? []) covered.push({ project, text });
    }
    return suggestRules(rules, { dismissed: readDismissed(), covered }).slice(0, 20);
  };

  /** "Not a rule": this one, and any alike, is not offered again. */
  const dismiss = (project: string, text: string): void => {
    const list = readDismissed();
    const sentence = clipText(text, 200);
    if (!list.some((d) => d.project === project && d.text === sentence)) writeDismissed([...list, { project, text: sentence }]);
  };

  server.handle(memorySuggestions, async ({ cwd }) => ({ items: await suggestionsFor(cwd) }));

  server.handle(memoryDismissSuggestion, async ({ project, text }) => {
    dismiss(project, text);
    return { ok: true };
  });

  // Loop 3, the one place a suggestion reaches the repo: only a sentence this project is offered, only when you ask, and
  // through `addRuleToConfig`, which refuses an untrusted or changed `.faro` file and trusts the file again as it writes it.
  server.handle(memoryAcceptRule, async ({ cwd, text }) => {
    const id = await projectOf(cwd);
    const wanted = text.trim();
    const offered = (await suggestionsFor(cwd)).find((s) => s.project === id.project && s.text === wanted);
    if (!offered) return { ok: false, message: "That rule isn't offered any more. Refresh the list." };
    const written = await addRuleToConfig(cwd, { rule: offered.text, check: null });
    if (!written.ok) return { ok: false, message: written.message };
    dismiss(id.project, offered.text);
    // The file is part of what trust covers: if it could not be trusted again, Faro ignores the whole config until it is.
    return { ok: true, message: written.trusted ? written.message : `${written.message} Faro ignores .faro/config.json until it is trusted again.` };
  });

  server.handle(memoryNote, async ({ cwd, text, files }) => {
    const project = await projectOf(cwd);
    const record = noteRecord({ text, ...(files ? { files } : {}), agent: { id: "you", title: "Note from you", cwd }, project });
    if (!record) return { ok: false, id: null };
    await store.add(record);
    return { ok: true, id: record.id };
  });

  /** Remembers a record, when there is one. */
  const keep = async (record: MemoryRecord | null, opts?: { replace?: boolean }): Promise<void> => {
    if (record) await store.add(record, opts);
  };

  // Loop 3: a review whose findings reproduced leaves rule candidates in memory (never in the repo). They stay
  // invisible until a second thread raises the same rule, and nothing is written to `.faro` without `memoryAcceptRule`.
  const stopLearning = onReviewReproduced(async ({ thread, cwd, reproduced }) => {
    const values = await deps.values();
    if (values?.memory === false || deps.plainChat(cwd, values)) return;
    const candidates = ruleCandidates(reproduced, cwd);
    if (!candidates.length) return;
    const project = await projectOf(cwd);
    const at = new Date().toISOString();
    for (const candidate of candidates) await keep(candidateRecord(candidate, { thread, cwd, project, at }));
  });

  return {
    async afterTurn(agent, turnId, entries, recap, values) {
      try {
        if (values?.memory === false || agent.background || !agent.cwd || !recap?.gist || councilThread(agent)) return;
        if (deps.plainChat(agent.cwd, values)) return;
        const project = await projectOf(agent.cwd);
        await keep(turnRecord({ entries, recap, agent, project, turnId }));
        // What you typed that sounds like a rule. Faro's own prompts and other agents' briefs are not you.
        if (!yourThread(agent)) return;
        for (const message of userMessages(entries)) for (const sentence of standingRules(message)) await keep(ruleRecord({ sentence, agent, project, at: recap.at }));
      } catch (error) {
        console.error("Faro: memory:", error instanceof Error ? error.message : error);
      }
    },

    tools: () => tools,

    watchCouncils(councils, paseo) {
      const prior = councils.onSettled;
      const mine: NonNullable<Councils["onSettled"]> = (e) => {
        prior?.(e);
        if (!e.decided) return;
        void (async () => {
          const api = paseo();
          const values = await deps.values();
          if (!api || values?.memory === false) return;
          const { state, text } = await councils.decision(api, e.chairId);
          const handle = api.agents.ref(e.chairId);
          await handle.refresh();
          const chair = handle.current();
          if (!chair?.cwd || deps.plainChat(chair.cwd, values)) return;
          const project = await projectOf(chair.cwd);
          await keep(decisionRecord({ question: state.question, decision: plainMarkup(stanceOf(text, "Decision|Decisión").stance ?? text), title: adrTitle(state.question, text), agent: { id: e.chairId, cwd: chair.cwd }, project }), { replace: true });
        })().catch((error) => console.error("Faro: memory (council):", error instanceof Error ? error.message : error));
      };
      councils.onSettled = mine;
      restoreCouncils = () => {
        if (councils.onSettled === mine) councils.onSettled = prior;
      };
    },

    async adrSaved(chair, question, decision, path) {
      try {
        if ((await deps.values())?.memory === false || deps.plainChat(chair.cwd, await deps.values())) return;
        const project = await projectOf(chair.cwd);
        await keep(
          decisionRecord({ question, decision: plainMarkup(stanceOf(decision, "Decision|Decisión").stance ?? decision), title: adrTitle(question, decision), files: [relPath(path, chair.cwd)], agent: chair, project }),
          { replace: true },
        );
      } catch (error) {
        console.error("Faro: memory (ADR):", error instanceof Error ? error.message : error);
      }
    },

    dispose() {
      stopLearning();
      restoreCouncils?.();
      restoreCouncils = null;
    },
  };
}

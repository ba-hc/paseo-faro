/**
 * Home's decisions (2.0): the PRs that wait on you (ready to merge, a held merge, red with nobody fixing it) and the
 * findings pstack reproduced today, as rows in Now beside the permissions and questions, each with its action and
 * a key: `a` merges, `f` fixes or sends, `d` dismisses, Enter opens the thread. One read a minute, for the folders
 * of the threads Now lists; the daemon reads each folder's PR at most every two minutes.
 */
import { useAgent, usePaseo, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { memo, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { normPath } from "../shared/path";
import { interrogateRead } from "../shared/pstack";
import { fixPr, homeDecisions, mergePrHeld, type DecisionFindings, type DecisionPr } from "../shared/review-contracts";
import { useEvery } from "./data";
import { t } from "./i18n";
import { Btn, Dot, Ico, T, type C } from "./kit";
import { cursorBg, useRowSlot, type RegisterRow } from "./live";
import { errorText, findingsMessage } from "./review-model";
import { PressRow } from "./thread-ui";

/** Threads whose folders Home asks about. */
const PROBES = 8;

// ── Dismissed and acted-on rows, kept on this device ──────────────────────────────────────────

const GONE_KEY = "faro.decisions.gone.v1";
let gone: Set<string> | null = null;
const goneListeners = new Set<() => void>();
function goneSet(): Set<string> {
  if (gone) return gone;
  try {
    gone = new Set(JSON.parse((globalThis as { localStorage?: Storage }).localStorage?.getItem(GONE_KEY) ?? "[]") as string[]);
  } catch {
    gone = new Set();
  }
  return gone;
}
/** Hides a row for good (findings dismissed or sent: their key carries the report's time, so a new report shows). */
export function forget(key: string): void {
  const next = new Set(goneSet());
  next.add(key);
  gone = new Set([...next].slice(-200));
  try {
    (globalThis as { localStorage?: Storage }).localStorage?.setItem(GONE_KEY, JSON.stringify([...gone]));
  } catch {
    // Memory only.
  }
  for (const l of goneListeners) l();
}
function useGone(): Set<string> {
  return useSyncExternalStore(
    (l) => {
      goneListeners.add(l);
      return () => goneListeners.delete(l);
    },
    goneSet,
    goneSet,
  );
}

export const prKey = (p: Pick<DecisionPr, "cwd" | "number" | "state">) => `pr:${normPath(p.cwd)}#${p.number}:${p.state}`;
export const findingsKey = (f: Pick<DecisionFindings, "cwd" | "ranAt">) => `finding:${normPath(f.cwd)}|${f.ranAt}`;

// ── The threads Home lists, by folder ─────────────────────────────────────────────────────────

const NO_AGENT = { kind: "agent", key: "", hostId: "", id: "" } as AgentRef;
type Probe = { id: string; hostId: string; key: string; cwd: string; title: string };
const pickProbe = (a: PluginAgentSnapshot): Probe => ({ id: a.id, hostId: a.hostId, key: a.ref.key, cwd: a.cwd, title: a.title || a.provider });
const sameProbe = (x: Probe | null, y: Probe | null) => x === y || (!!x && !!y && x.id === y.id && x.cwd === y.cwd && x.title === y.title);

/** The folder of each of the first few threads: a fixed number of reads, so the hooks never change in number. */
function useProbes(refs: readonly AgentRef[]): Probe[] {
  const out: Probe[] = [];
  for (let i = 0; i < PROBES; i++) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a fixed count, the same on every render
    const p = useAgent(refs[i] ?? NO_AGENT, pickProbe, sameProbe);
    if (p && refs[i]) out.push(p);
  }
  return out;
}

/** The thread for a folder: the one in it, else the one in the repository it belongs to. */
export function threadFor(probes: readonly Probe[], cwd: string): Probe | null {
  const key = normPath(cwd);
  return probes.find((p) => normPath(p.cwd) === key) ?? probes.find((p) => normPath(p.cwd).startsWith(`${key}/`)) ?? null;
}

export type Decisions = { prs: Array<DecisionPr & { thread: Probe | null }>; findings: Array<DecisionFindings & { thread: Probe | null }>; count: number };

export function useDecisions(hostId: string, refs: readonly AgentRef[]): Decisions {
  const read = useRpc(homeDecisions);
  const probes = useProbes(refs);
  const goneNow = useGone();
  const [data, setData] = useState<{ prs: DecisionPr[]; findings: DecisionFindings[] }>({ prs: [], findings: [] });
  const cwds = [...new Set(probes.map((p) => p.cwd).filter(Boolean))];
  const alive = useRef(true);
  alive.current = true;
  useEvery(
    () =>
      void read({ cwds })
        .then((r) => alive.current && setData(r))
        .catch(() => undefined),
    60_000,
    [cwds.join("|")],
  );
  const prs = data.prs
    .filter((p) => !goneNow.has(prKey(p)))
    .map((p) => ({ ...p, thread: p.agentId ? (probes.find((x) => x.id === p.agentId) ?? { id: p.agentId, hostId, key: `agent:${p.agentId}`, cwd: p.cwd, title: p.title || t("PR #{number}", { number: p.number }) }) : threadFor(probes, p.cwd) }))
    // A PR nobody here can act on (no thread for its folder) is not a decision you can take from Home.
    .filter((p) => p.thread !== null);
  const findings = data.findings.filter((f) => !goneNow.has(findingsKey(f))).map((f) => ({ ...f, thread: threadFor(probes, f.cwd) }));
  return { prs, findings, count: prs.length + findings.length };
}

// ── The rows ──────────────────────────────────────────────────────────────────────────────────

type RowBase = { c: C; active?: boolean; reg?: RegisterRow; open: (ref: AgentRef) => void };
const refOf = (p: Probe): AgentRef => ({ kind: "agent", key: p.key, hostId: p.hostId, id: p.id }) as AgentRef;
const plural = (n: number, one: string, many: string) => (n === 1 ? t(one) : t(many, { count: n }));

export const PrDecisionRow = memo(function PrDecisionRow({ c, pr, active, reg, open }: RowBase & { pr: Decisions["prs"][number] }) {
  const toast = useToast();
  const fix = useRpc(fixPr);
  const merge = useRpc(mergePrHeld);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const key = prKey(pr);
  const slot = useRowSlot(reg, key);
  const node = useRef<unknown>(null);
  const thread = pr.thread!;
  const act = async (job: () => Promise<{ message: string }>, done: boolean) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    try {
      const r = await job();
      toast.show(r.message);
      // Acted on: gone until its state changes (the key carries it), so a PR that turns red again comes back.
      if (done) forget(key);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };
  const doMerge = (anyway: boolean) => void act(() => merge({ cwd: pr.cwd, agentId: thread.id, ...(anyway ? { anyway: true } : {}) }), true);
  const doFix = () => void act(() => fix({ cwd: pr.cwd, agentId: thread.id, items: [] }), true);
  slot.current = {
    kind: pr.state === "red" ? "fix" : pr.state === "ready" ? "merge" : "plain",
    choices: 0,
    node,
    run: (action) => {
      if (action.type === "open") open(refOf(thread));
      else if (action.type === "allow" && pr.state === "ready") doMerge(false);
      else if (action.type === "fix" && pr.state === "red") doFix();
    },
  };
  const what =
    pr.state === "ready"
      ? t("PR #{number} ready to merge", { number: pr.number })
      : pr.state === "held"
        ? t("PR #{number} merge held", { number: pr.number })
        : [t("PR #{number}", { number: pr.number }), pr.failed.length ? plural(pr.failed.length, "1 check failing", "{count} checks failing") : null, pr.threads ? plural(pr.threads, "1 open comment", "{count} open comments") : null]
            .filter(Boolean)
            .join(" · ");
  const detail = pr.state === "held" ? pr.held : pr.state === "red" && pr.failed.length ? pr.failed.join(", ") : null;
  const tone = pr.state === "ready" ? c.statusSuccess : pr.state === "held" ? c.statusWarning : c.statusDanger;
  return (
    <View ref={node as never} style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, gap: 4, backgroundColor: active ? cursorBg(c) : undefined }}>
      <PressRow c={c} onPress={() => open(refOf(thread))} active={active || undefined} label={`${thread.title}, ${what}`} style={[{ paddingHorizontal: 0 }, active ? { backgroundColor: "transparent" } : null]}>
        <Ico name="GitPullRequest" size={13} color={tone} />
        <T c={c} weight="600" lines={1} style={{ flexShrink: 1 }}>
          {pr.title || thread.title}
        </T>
        <T c={c} size="small" color={tone} lines={1} style={{ flexShrink: 1 }}>
          {what}
        </T>
      </PressRow>
      {detail ? (
        <T c={c} size="small" muted lines={2} selectable style={{ paddingLeft: 21 }}>
          {detail}
        </T>
      ) : null}
      <View style={{ flexDirection: "row", gap: 6, paddingLeft: 17, flexWrap: "wrap" }}>
        {pr.state === "ready" ? <Btn c={c} compact kind="primary" icon="GitMerge" label={t("Merge")} disabled={busy} onPress={() => doMerge(false)} /> : null}
        {pr.state === "held" ? <Btn c={c} compact kind="danger" label={t("Merge anyway")} disabled={busy} onPress={() => doMerge(true)} /> : null}
        {pr.state === "red" ? <Btn c={c} compact kind="primary" icon="Wrench" label={t("Fix")} disabled={busy} onPress={doFix} /> : null}
        <Btn c={c} compact label={t("Open")} icon="ArrowUpRight" onPress={() => open(refOf(thread))} />
      </View>
    </View>
  );
});

export const FindingsDecisionRow = memo(function FindingsDecisionRow({ c, f, active, reg, open }: RowBase & { f: Decisions["findings"][number] }) {
  const paseo = usePaseo();
  const toast = useToast();
  const readReport = useRpc(interrogateRead);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const key = findingsKey(f);
  const slot = useRowSlot(reg, key);
  const node = useRef<unknown>(null);
  const thread = f.thread;
  const project = f.cwd.split(/[\\/]/).filter(Boolean).pop() ?? f.cwd;
  const send = async () => {
    if (inflight.current || !thread) return;
    inflight.current = true;
    setBusy(true);
    try {
      // The whole report, read now: the row only carries the first few titles.
      const r = await readReport({ cwd: f.cwd });
      const kept = (r.report?.findings ?? []).filter((x) => x.verified);
      if (!kept.length) throw new Error(t("Those findings are gone: the report changed."));
      await paseo.agents.ref(refOf(thread)).send(findingsMessage(kept));
      toast.show(t("Sent to {agent}", { agent: thread.title }));
      forget(key);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };
  slot.current = {
    kind: "finding",
    choices: 0,
    node,
    run: (action) => {
      if (action.type === "open" && thread) open(refOf(thread));
      else if (action.type === "fix") void send();
      else if (action.type === "deny") forget(key);
    },
  };
  const first = f.items[0];
  const what = plural(f.count, "1 finding reproduced", "{count} findings reproduced");
  return (
    <View ref={node as never} style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, gap: 4, backgroundColor: active ? cursorBg(c) : undefined }}>
      <PressRow c={c} onPress={thread ? () => open(refOf(thread)) : undefined} active={active || undefined} label={`${project}, ${what}`} style={[{ paddingHorizontal: 0 }, active ? { backgroundColor: "transparent" } : null]}>
        <Dot color={c.statusDanger} />
        <T c={c} weight="600" lines={1} style={{ flexShrink: 1 }}>
          {thread?.title ?? project}
        </T>
        <T c={c} size="small" color={c.statusDanger} lines={1}>
          {what}
        </T>
      </PressRow>
      {first ? (
        <T c={c} size="small" muted lines={2} selectable style={{ paddingLeft: 15 }}>
          {first.where ? `${first.title}  ·  ${first.where}` : first.title}
        </T>
      ) : null}
      <View style={{ flexDirection: "row", gap: 6, paddingLeft: 11, flexWrap: "wrap" }}>
        <Btn c={c} compact kind="primary" label={t("Send to the agent")} disabled={busy || !thread} onPress={() => void send()} />
        <Btn c={c} compact label={t("Dismiss")} disabled={busy} onPress={() => forget(key)} />
      </View>
    </View>
  );
});

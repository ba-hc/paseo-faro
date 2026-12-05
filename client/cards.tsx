/**
 * The few cards Faro adds to a chat, each one quiet line: a delegated thread, a quota limit (with
 * resume and hand off), a model switch, a loop warning, a council or arena step, an answer's options,
 * the turn's time and tokens, an outage, a hand-off, a Rule of Two warning, a restore or branch from a
 * checkpoint, a PR waiting on checks or a PR event. Kinds older versions wrote are drawn as nothing.
 */
import { useAgent, usePaseo, useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useRef, useState } from "react";
import { View } from "react-native";
import { z } from "zod";
import { ARENA_KIND, CHOICES_KIND, COUNCIL_KIND, COUNCIL_STEP_KIND, DELEGATION_KIND, GUARD_KIND, HANDOFF_TO_META, LIMIT_KIND, LIMIT_OPEN_META, arenaCard, arenaJudge, type ArenaWhy, choicesCard, councilCard, councilStep, delegationCard, guardCard, limitAction, limitCard } from "../shared/contracts";
import { BRANCH_KIND, HANDOFF_KIND, OUTAGE_KIND, RESTORED_KIND, SWITCH_KIND, USAGE_KIND, branchCard, handoffCard, outageAct, outageCard, readOutage, restoredCard, switchCard, usageCard } from "../shared/turns";
import { PR_EVENT_KIND, WAIT_KIND } from "../shared/review-contracts";
import { readRecap } from "../shared/recap";
import { LEG_LABEL, TAINT_KIND, type Leg } from "../shared/taint";
import { ago, t } from "./i18n";
import { Btn, Ico, T, alpha, type C } from "./kit";

function Line({ c, icon, tone, children, actions }: { c: C; icon: string; tone?: string; children: string; actions?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4, paddingHorizontal: 2 }}>
      <Ico name={icon} size={13} color={tone ?? c.foregroundMuted} />
      <T c={c} size="small" muted lines={2} style={{ flexShrink: 1 }}>
        {children}
      </T>
      {actions ? <View style={{ flexDirection: "row", gap: 4, marginLeft: "auto" }}>{actions}</View> : null}
    </View>
  );
}

function Delegation({ theme, item }: PluginTimelineItemProps<z.output<typeof delegationCard>>) {
  const d = item.data;
  const who = [d.title, d.provider].filter(Boolean).join(" · ");
  return <Line c={theme.colors} icon="CornerDownRight">{t("Delegated to {who}", { who })}</Line>;
}

/** "↻ 14:30" for a reset today, "↻ Sat, Dec 12, 14:30" for another day, as the device writes them; nothing for a date that is not one. */
export function resetLabel(iso: string | null, now = Date.now()): string | null {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const day = new Date(at);
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  return `↻ ${day.toLocaleString([], day.toDateString() === new Date(now).toDateString() ? time : { weekday: "short", day: "numeric", month: "short", ...time })}`;
}

/** The daemon's words for a limit or outage card's answer, in the app's language (its lane name stays as it is). */
const said = (message: string): string => {
  const lane = /^Handoff to (.+)\.$/.exec(message)?.[1];
  if (lane) return t("Handoff to {lane}.", { lane });
  const moved = /^Continued on (.+)\.$/.exec(message)?.[1];
  return moved ? t("Continued on {lane}.", { lane: moved }) : t(message);
};

function Limit({ theme, item, agentId }: PluginTimelineItemProps<z.output<typeof limitCard>>) {
  const c = theme.colors;
  const act = useRpc(limitAction);
  const d = item.data;
  // 2.0.3: the buttons live while this episode is still open on the agent (the next turn clears the mark, a hand-off
  // answers it). Until the agent's snapshot is loaded the card stays live, as before.
  const snap = useAgent(agentId ?? d.agentId, (a) => ({ open: a.metadata[LIMIT_OPEN_META], handoff: a.metadata[HANDOFF_TO_META] }));
  const live = snap === null || (!snap.handoff && typeof snap.open === "string" && (!d.at || snap.open === d.at));
  // An answer that worked ends the card's buttons; one that failed keeps them, with the reason.
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The daemon said this hand-off bills extra credits and needs your tap: the next tap confirms it.
  const [confirm, setConfirm] = useState(false);
  const inflight = useRef(false);
  // One action at a time: a second tap while one is in flight would resume twice, or resume and hand off.
  const run = (action: "handoff" | "resume") => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    const confirmed = action === "handoff" && confirm;
    act({ agentId: d.agentId, action, ...(confirmed ? { confirmed: true } : {}) })
      .then((r) => {
        if (r.ok) return setDone(said(r.message));
        setConfirm(action === "handoff" && r.confirm === true);
        setError(said(r.message));
      })
      .catch((e: unknown) => setError(said(e instanceof Error ? e.message : String(e))))
      .finally(() => {
        inflight.current = false;
        setBusy(false);
      });
  };
  const summary = [t("Quota limit"), d.provider, resetLabel(d.resetsAt)].filter(Boolean).join(" · ");
  return (
    <Line
      c={c}
      icon="Gauge"
      tone={c.statusWarning}
      actions={
        done || !live ? null : (
          <>
            {d.alternative ? (
              <Btn c={c} compact label={confirm ? t("Spend credits: {who}", { who: d.alternative }) : d.alternative} icon="ArrowRightLeft" disabled={busy} onPress={() => void run("handoff")} />
            ) : null}
            <Btn c={c} compact label={t("Start")} icon="Play" disabled={busy} onPress={() => void run("resume")} />
          </>
        )
      }
    >
      {done ?? (error ? `${summary}\n${error}` : summary)}
    </Line>
  );
}

function Switch({ theme, item }: PluginTimelineItemProps<z.output<typeof switchCard>>) {
  const d = item.data;
  return <Line c={theme.colors} icon="ArrowRightLeft">{`${t("Switched to {who}", { who: d.to })} · ${d.why}`}</Line>;
}

function Guard({ theme, item }: PluginTimelineItemProps<z.output<typeof guardCard>>) {
  const c = theme.colors;
  return (
    <Line c={c} icon="TriangleAlert" tone={c.statusWarning}>
      {`${item.data.title} ${item.data.body}`}
    </Line>
  );
}

function Council({ theme }: PluginTimelineItemProps<z.output<typeof councilCard>>) {
  return <Line c={theme.colors} icon="Scale">{t("Council")}</Line>;
}

function CouncilStep({ theme, item }: PluginTimelineItemProps<z.output<typeof councilStep>>) {
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const text = item.data.text.trim();
  return (
    <View style={{ borderLeftWidth: 2, borderLeftColor: alpha(c.accent, 0.5), paddingLeft: 10, marginVertical: 2 }}>
      <T c={c} size="small" muted lines={open ? undefined : 2} selectable>
        {`${t("Council")} · ${item.data.step} — ${text}`}
      </T>
      {text.length > 160 ? <Btn c={c} compact label={open ? t("Show less") : "…"} onPress={() => setOpen((v) => !v)} /> : null}
    </View>
  );
}

const PICKED: Record<ArenaWhy, string> = {
  "only-pass": "Only this one passes the check, so Faro picked it.",
  closest: "None passes the check; this one came closest.",
  same: "The ones that pass made the same change; Faro kept this one.",
};

/**
 * The arena card. In a judge's chat it is one line. In the candidate Faro picked by the check it says
 * why, and **Judge anyway** asks a judge to compare them all when you doubt the check.
 */
function Arena({ theme, item, timestamp }: PluginTimelineItemProps<z.output<typeof arenaCard>>) {
  const c = theme.colors;
  const judge = useRpc(arenaJudge);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = item.data.pick;
  const head = `${t("Arena")} · ${item.data.title} · ${ago(timestamp.toISOString())}`;
  if (!pick) return <Line c={c} icon="Columns3">{head}</Line>;
  const run = () => {
    setBusy(true);
    void judge({ swarmId: item.data.swarmId })
      .then((r) => setNote(t(r.message)))
      .catch((e: unknown) => setNote(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Line c={c} icon="Trophy" tone={c.statusSuccess} actions={note ? null : <Btn c={c} compact kind="outline" label={t("Judge anyway")} disabled={busy} onPress={run} />}>
      {`${head}\n${note ?? t(PICKED[pick.why])}`}
    </Line>
  );
}

/** The letter sent for each question (agent and recap time), so a card drawn again does not offer it twice. */
const answered = new Map<string, string>();

/**
 * Lettered options the answer ended on: one tap sends the letter. The card is live only while its question is
 * still the one the agent holds (its recap has the same time): once the agent has moved on, a tap would answer
 * something it did not ask.
 */
function Choices({ theme, item, agentId }: PluginTimelineItemProps<z.output<typeof choicesCard>>) {
  const c = theme.colors;
  const paseo = usePaseo();
  const key = `${agentId}|${item.data.at}`;
  const [sent, setSent] = useState<string | null>(() => answered.get(key) ?? null);
  const current = useAgent(agentId, (a) => readRecap(a.metadata)?.at ?? null);
  const open = current === item.data.at;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 4 }}>
      {item.data.choices.map((ch) => (
        <Btn
          key={ch.letter}
          c={c}
          compact
          kind={sent === ch.letter || (!sent && ch.recommended) ? "primary" : "outline"}
          disabled={!!sent || !open}
          label={`${ch.letter}. ${ch.text}`.slice(0, 60)}
          onPress={() => {
            if (sent || !open) return;
            setSent(ch.letter);
            answered.set(key, ch.letter);
            if (answered.size > 100) answered.delete(answered.keys().next().value as string);
            void paseo.agents
              .ref(agentId)
              .send(ch.letter)
              .catch(() => {
                answered.delete(key);
                setSent(null);
              });
          }}
        />
      ))}
    </View>
  );
}

const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));

/** Under an answer: how long it took and how many tokens, in the smallest type. */
function Usage({ theme, item }: PluginTimelineItemProps<z.output<typeof usageCard>>) {
  const c = theme.colors;
  const d = item.data;
  const parts = [d.secs != null ? `${d.secs} s` : null, `${tokens(d.tokens)} tok`, d.billed === "api" && d.usd != null ? `$${d.usd.toFixed(d.usd < 0.1 ? 3 : 2)}` : null];
  return (
    <T c={c} size="tiny" muted style={{ opacity: 0.7, paddingVertical: 2 }}>
      {parts.filter(Boolean).join(" · ")}
    </T>
  );
}

function Outage({ theme, item, agentId }: PluginTimelineItemProps<z.output<typeof outageCard>>) {
  const c = theme.colors;
  const back = item.data.kind === "back";
  const act = useRpc(outageAct);
  // The buttons live while the agent still carries this outage (the daemon clears it once a turn gets through).
  const live = useAgent(agentId, (a) => readOutage(a.metadata)?.since ?? null) !== null;
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  // One action at a time, as on the Limit card: a retry and a hand-off must not race.
  const run = (action: "retry" | "handoff") => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    act({ agentId, action })
      .then((r) => (r.ok ? setDone(said(r.message)) : setError(said(r.message))))
      .catch((e: unknown) => setError(said(e instanceof Error ? e.message : String(e))))
      .finally(() => {
        inflight.current = false;
        setBusy(false);
      });
  };
  if (back) {
    return (
      <Line c={c} icon="CircleCheck" tone={c.statusSuccess}>
        {t("The provider is back.")}
      </Line>
    );
  }
  const summary = t("The provider is down.");
  return (
    <Line
      c={c}
      icon="CloudOff"
      tone={c.statusWarning}
      actions={
        done || !live ? null : (
          <>
            <Btn c={c} compact label={t("Retry now")} icon="RotateCw" disabled={busy} onPress={() => void run("retry")} />
            <Btn c={c} compact label={t("Another model")} icon="ArrowRightLeft" disabled={busy} onPress={() => void run("handoff")} />
          </>
        )
      }
    >
      {done ?? (error ? `${summary}\n${error}` : summary)}
    </Line>
  );
}

function Handoff({ theme, item }: PluginTimelineItemProps<z.output<typeof handoffCard>>) {
  return <Line c={theme.colors} icon="ArrowRightLeft">{`${t("Handed on")} · ${item.data.goal}`}</Line>;
}

const LEG_ICON: Readonly<Record<Leg, string>> = { untrusted: "Globe", secrets: "KeyRound", egress: "Send" };
/** What server/taint.ts writes: when the three were complete, and each leg in plain words (secrets masked). */
export const taintCard = z.object({ at: z.string(), legs: z.array(z.object({ leg: z.enum(["untrusted", "secrets", "egress"]), what: z.string() })) });

/**
 * Rule of Two (2.0.1, silenced in 2.0.0): a full-access turn read untrusted content, touched a
 * secret and sent data out without asking, so nothing held it back. It stays as a record of the turn.
 */
function Taint({ theme, item }: PluginTimelineItemProps<z.output<typeof taintCard>>) {
  const c = theme.colors;
  return (
    <View accessibilityRole="alert" style={{ paddingVertical: 2 }}>
      <Line c={c} icon="ShieldAlert" tone={c.statusDanger}>
        {t("Rule of Two: this turn read untrusted content, touched a secret and sent data out, without asking. Look at what it did.")}
      </Line>
      {item.data.legs.map((l) => (
        <View key={l.leg} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 23, paddingVertical: 1 }}>
          <Ico name={LEG_ICON[l.leg]} size={12} color={c.foregroundMuted} />
          <T c={c} size="tiny" muted lines={1} style={{ flexShrink: 1 }}>
            {`${t(LEG_LABEL[l.leg])} · ${l.what}`}
          </T>
        </View>
      ))}
    </View>
  );
}

/** Where a checkpoint put the files back (or the restore was undone): one quiet line. */
function Restored({ theme, item }: PluginTimelineItemProps<z.output<typeof restoredCard>>) {
  const d = item.data;
  const text = d.undone
    ? t("Restore undone")
    : d.turn == null
      ? t("Files restored")
      : d.files > 0
        ? t("Restored turn {n} · {files} files", { n: d.turn, files: d.files })
        : t("Restored turn {n}", { n: d.turn });
  return <Line c={theme.colors} icon={d.undone ? "Undo2" : "History"}>{text}</Line>;
}

/** "Branched from turn N" on the new thread, "Branched to turn N" on the old one. */
function Branch({ theme, item }: PluginTimelineItemProps<z.output<typeof branchCard>>) {
  const d = item.data;
  const head = d.dir === "from" ? t("Branched from turn {n}", { n: d.turn }) : t("Branched to turn {n}", { n: d.turn });
  return <Line c={theme.colors} icon="GitBranch">{[head, d.title, d.branch].filter(Boolean).join(" · ")}</Line>;
}

/** What server/watchpr.ts writes when a turn ends waiting on the PR: its number and the turn. */
export const prWaitCard = z.object({ pr: z.number().optional(), turnAt: z.string().optional() }).passthrough();

/** The turn ended with the thread waiting on its PR's checks. */
function PrWait({ theme, item }: PluginTimelineItemProps<z.output<typeof prWaitCard>>) {
  const n = item.data?.pr;
  return <Line c={theme.colors} icon="Clock">{typeof n === "number" ? t("Waiting for checks on #{n}", { n }) : t("Waiting for checks")}</Line>;
}

/** What server/watchpr.ts and server/pr-wire.ts write for a PR event: `{ at, tone, code, vars, how }`. */
export const prEventCard = z
  .object({
    tone: z.string().optional(),
    code: z.string().optional(),
    vars: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    how: z.string().nullable().optional(),
  })
  .passthrough();

/** Each PR event's line by `code`, as English keys (`t()` translates); `{n}` the PR, `{what}`, `{k}` and `{why}` its details. */
const PR_LINES: Readonly<Record<string, string>> = {
  "ci-passed": "All checks passed on #{n}",
  "ci-failed": "CI failed on #{n}: {what}",
  approved: "Approved #{n}",
  "review-comments": "New review comments on #{n}",
  "changes-requested": "Changes requested on #{n}",
  merged: "Merged #{n}",
  "merged-anyway": "Merged #{n} anyway",
  closed: "#{n} was closed",
  "archive-soon": "Merged #{n}; this thread archives soon",
  timer: "Checked #{n}: {what}",
  hold: "Merge held on #{n}",
  capped: "PR #{n} is still red after {k} fixes",
  "comments-capped": "PR #{n} keeps getting comments",
  "fix-asked": "Asked for a fix on #{n}: {what}",
  "fix-asked-many": "Asked for {k} fixes on #{n}",
  "fix-asked-comment": "Asked for a fix on #{n}",
};
const PR_HOW: Readonly<Record<string, string>> = { woke: "the thread is on it", queued: "queued for the thread", context: "kept for the next turn", you: "needs you" };
const PR_TONE: Readonly<Record<string, string>> = { ok: "CircleCheck", bad: "CircleX", warn: "TriangleAlert", note: "GitPullRequest" };

/** The line for a PR event (exported for tests); an unknown code still says which PR. */
export function prEventText(data: { code?: string; vars?: Readonly<Record<string, string | number>>; how?: string | null }): string {
  const vars = data.vars ?? {};
  const n = vars.n ?? "?";
  const key = data.code ? PR_LINES[data.code] : undefined;
  const fill: Record<string, string | number> = { what: "", k: "", why: "", ...vars, n };
  const head = key ? t(key, fill).replace(/:\s*$/, "") : t("Update on #{n}", { n });
  const how = data.how ? PR_HOW[data.how] : undefined;
  return how ? `${head} · ${t(how)}` : head;
}

/** A line about the PR the thread looks after: CI, a review, a merge. */
function PrEvent({ theme, item }: PluginTimelineItemProps<z.output<typeof prEventCard>>) {
  const c = theme.colors;
  const d = item.data ?? {};
  const tone = d.tone === "ok" ? c.statusSuccess : d.tone === "bad" ? c.statusDanger : d.tone === "warn" ? c.statusWarning : undefined;
  return (
    <Line c={c} icon={PR_TONE[d.tone ?? ""] ?? "GitPullRequest"} tone={tone}>
      {prEventText(d)}
    </Line>
  );
}

/** Kinds older Faro versions wrote into threads; drawn as nothing so old threads stay clean. */
const SILENT_KINDS = [
  "faro-compaction",
  "faro-plan",
  "faro-visual",
  "faro-mark",
  "faro-commands",
  "faro-evidence",
  "faro-proof",
  "faro-bisect",
  "faro-mutate",
  "faro-pins",
  "faro-approvals",
  "faro-budget",
  "faro-contract",
  "faro-milestone",
  "faro-drift",
  "faro-mission-evidence",
  "faro-ask",
  "faro-prsplit",
];
const Silent = () => null;

export function addCards(client: PluginClientContext): Array<() => void | Promise<void>> {
  return [
    client.addTimelineRenderer({ kind: CHOICES_KIND, version: 1, schema: choicesCard, Component: Choices }),
    client.addTimelineRenderer({ kind: USAGE_KIND, version: 1, schema: usageCard, Component: Usage }),
    client.addTimelineRenderer({ kind: OUTAGE_KIND, version: 1, schema: outageCard, Component: Outage }),
    client.addTimelineRenderer({ kind: HANDOFF_KIND, version: 1, schema: handoffCard, Component: Handoff }),
    client.addTimelineRenderer({ kind: TAINT_KIND, version: 1, schema: taintCard, Component: Taint }),
    client.addTimelineRenderer({ kind: RESTORED_KIND, version: 1, schema: restoredCard, Component: Restored }),
    client.addTimelineRenderer({ kind: BRANCH_KIND, version: 1, schema: branchCard, Component: Branch }),
    client.addTimelineRenderer({ kind: WAIT_KIND, version: 1, schema: prWaitCard, Component: PrWait }),
    client.addTimelineRenderer({ kind: PR_EVENT_KIND, version: 1, schema: prEventCard, Component: PrEvent }),
    ...SILENT_KINDS.map((kind) => client.addTimelineRenderer({ kind, version: 1, schema: z.unknown(), Component: Silent })),
    client.addTimelineRenderer({ kind: DELEGATION_KIND, version: 1, schema: delegationCard, Component: Delegation }),
    client.addTimelineRenderer({ kind: LIMIT_KIND, version: 1, schema: limitCard, Component: Limit }),
    client.addTimelineRenderer({ kind: SWITCH_KIND, version: 1, schema: switchCard, Component: Switch }),
    client.addTimelineRenderer({ kind: GUARD_KIND, version: 1, schema: guardCard, Component: Guard }),
    client.addTimelineRenderer({ kind: COUNCIL_KIND, version: 1, schema: councilCard, Component: Council }),
    client.addTimelineRenderer({ kind: COUNCIL_STEP_KIND, version: 1, schema: councilStep, Component: CouncilStep }),
    client.addTimelineRenderer({ kind: ARENA_KIND, version: 1, schema: arenaCard, Component: Arena }),
  ];
}

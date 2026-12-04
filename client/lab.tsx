/**
 * The proof lab (Faro 1.13), for the Overview panel's Checks tab and as cards in the chat:
 * "Prove the tests" (the check on the old code with only the new tests, which should fail, then
 * with the whole change, which should pass), "Which turn broke it" (the check before each turn the
 * agent made, halved down to the first that fails), "Do the tests bite?" (Faro 1.14: the check run
 * after breaking the change in a few small ways, to see which breaks no test notices) and "Flaky
 * here" (the same files, passing and failing). The checks run on the daemon in throwaway copies of
 * the repo. Nothing runs until you tap; a run is polled every couple of seconds, with the time it
 * has taken and a Stop that ends it at once.
 *
 * `<LabSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} />` goes
 * under the project check on the Checks tab. `addLabTimeline(client)` registers the three cards.
 */
import { useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { BISECT_KIND, MUTATE_KIND, PROOF_KIND, mutateTitle, proofTitle, type MutateVerdict, type Verdict } from "../shared/lab";
import { bisectRecord, labBisect, labMutate, labProve, labState, labStop, labTell, mutateRecord, proofRecord } from "../shared/lab-contracts";
import { MUTANT_WORDS, type MutantOp } from "../shared/mutate";
import { turnRestore, turnsList } from "../shared/turns";
import { guarded } from "./boundary";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { cardsEnabled } from "./nav";
import { MONO, R, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { offerUndo } from "./undo";
import { Button, Elapsed, Label, Segmented, Tag, ring, soft } from "./ui";
import { note } from "./well";

type Proof = z.output<typeof proofRecord>;
type Bisect = z.output<typeof bisectRecord>;
type Mutate = z.output<typeof mutateRecord>;

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** The colour a verdict reads in: green only for what is proven; amber for what can't be trusted yet. */
function verdictTone(c: Colors, v: Verdict): string {
  if (v === "proven") return c.statusSuccess;
  if (v === "broken") return c.statusDanger;
  if (v === "not-proven" || v === "flaky" || v === "inconclusive") return c.statusWarning;
  return c.foregroundMuted;
}

/** The colour a probe's verdict reads in: green when every change was caught, red when none was. */
function mutateTone(c: Colors, v: MutateVerdict): string {
  if (v === "bites") return c.statusSuccess;
  if (v === "none") return c.statusDanger;
  if (v === "some" || v === "flaky" || v === "inconclusive" || v === "fails-first") return c.statusWarning;
  return c.foregroundMuted;
}

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string; n: number; of: number }): string {
  switch (step.code) {
    case "baseline":
      return t("Running the check on your files as they are");
    case "mutant":
      return t("Running the check with small change {n} of {of}", { n: step.n, of: step.of });
    case "red":
      return t("Running the check with only the new tests");
    case "green":
      return t("Running the check with the whole change");
    case "again":
      return t("Running it again to be sure");
    case "now":
      return t("Running the check on the files as they are now");
    case "state":
      return t("Running the check before turn {n} of {of}", { n: step.n, of: step.of });
    case "confirm":
      return t("Running one state again to be sure");
    default:
      return t("Making a copy of the repo");
  }
}

/** The last lines of a run, in a quiet well. */
function Tail({ c, label, text }: { c: Colors; label: string; text: string }) {
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
      <View style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        <Text selectable style={{ color: c.foreground, fontSize: 11.5, lineHeight: 17, fontFamily: MONO }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

// ── Prove the tests ────────────────────────────────────────────────────────────────────────────

/** One side of the proof as a tag: what ran, how it ended, how long. Failing on the old code is what is expected. */
function SideTag({ c, t, side, tag }: { c: Colors; t: Translate; side: "red" | "green"; tag: NonNullable<Proof["red"]> }) {
  const s = tag.secs;
  const label =
    side === "red"
      ? tag.ok
        ? t("Without the change: passed in {s} s", { s })
        : t("Without the change: failed in {s} s", { s })
      : tag.ok
        ? t("With the change: passed in {s} s", { s })
        : t("With the change: failed in {s} s", { s });
  // The new tests failing on the old code, and everything passing with the change, are the good answers.
  const good = side === "red" ? !tag.ok : tag.ok;
  return <Tag c={c} tone={tag.flaky ? c.statusWarning : good ? c.statusSuccess : side === "red" ? c.statusWarning : c.statusDanger} icon={tag.ok ? "Check" : "X"} label={label} />;
}

/** The result of a proof: the verdict in words, both runs, the tests, the lines that matter, and what to tell the agent. */
export function ProofView({ c, d, agentId }: { c: Colors; d: Proof; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(labTell);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const tone = verdictTone(c, d.verdict);
  const send = async () => {
    if (!agentId || busy) return;
    setBusy(true);
    try {
      const r = await tell({ agentId, kind: "proof" });
      if (r.ok) setTold(true);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const more = d.testsTotal - d.tests.length;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={d.verdict === "proven" ? "ShieldCheck" : d.verdict === "broken" ? "ShieldX" : "ShieldAlert"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t(proofTitle[d.verdict])}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {d.red || d.green ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {d.red ? <SideTag c={c} t={t} side="red" tag={d.red} /> : null}
          {d.green ? <SideTag c={c} t={t} side="green" tag={d.green} /> : null}
        </View>
      ) : null}
      {d.tests.length ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          <Text style={{ fontWeight: "600", fontFamily: SANS }}>{t("Tests:")}</Text> <Text style={{ fontFamily: MONO }}>{d.tests.join(", ")}</Text>
          {more > 0 ? ` ${t("and {n} more", { n: more })}` : ""}
        </Text>
      ) : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
        {d.scope === "turn" && d.turn ? t("Compared with before turn {n}", { n: d.turn }) : t("Compared with where the branch forked")}
        {d.base ? ` · ${d.base}` : ""}
      </Text>
      {d.verdict === "broken" ? <Tail c={c} label={t("What failed with the change")} text={d.greenTail} /> : d.red ? <Tail c={c} label={t("The last lines of the run on the old code")} text={d.redTail} /> : null}
      {d.flakyBefore ? <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("This check has passed and failed on these same files before.")}</Text> : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={d.verdict === "broken" ? t("Tell the agent: send it the lines that failed") : t("Tell the agent: ask for a test that fails before the change and passes after it")} />
          <Text style={{ flex: 1, minWidth: 140, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {d.verdict === "broken" ? t("Sends the lines that failed. It goes in at the end of the turn if the agent is working.") : t("Asks for a test that fails before the change and passes after it. It goes in at the end of the turn if the agent is working.")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

// ── Which turn broke it ────────────────────────────────────────────────────────────────────────

/** The result of the search: the turn that broke it, with Restore before it and Tell the agent; or why there is none. */
export function BisectView({ c, d, agentId }: { c: Colors; d: Bisect; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(labTell);
  const restore = useRpc(turnRestore);
  const list = useRpc(turnsList);
  const [busy, setBusy] = useState<string | null>(null);
  const [told, setTold] = useState(false);
  /** A restore that needs a second look: what it would move, and whether another agent works here. */
  const [ask, setAsk] = useState<{ why: string; force: boolean } | null>(null);
  useEffect(() => {
    if (!ask || ask.force) return;
    const timer = setTimeout(() => setAsk(null), 6000);
    return () => clearTimeout(timer);
  }, [ask]);
  const turn = d.turn;
  const tone = d.outcome === "broke" ? c.statusDanger : d.outcome === "passes-now" ? c.statusSuccess : c.statusWarning;
  const title =
    d.outcome === "broke" && turn
      ? t("Turn {n} broke it", { n: turn.n })
      : d.outcome === "passes-now"
        ? t("It passes now")
        : d.outcome === "already-failing"
          ? t("It already failed before the last {n} turns", { n: d.turns })
          : d.outcome === "flaky"
            ? t("Flaky")
            : t("Inconclusive");

  const sendIt = async () => {
    if (!agentId || busy) return;
    setBusy("tell");
    try {
      const r = await tell({ agentId, kind: "bisect" });
      if (r.ok) setTold(true);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };

  /** Puts the tracked files back as they were before that turn: the same RPC the turn list uses, with the same undo. */
  const doRestore = async (force: boolean) => {
    if (!agentId || !turn) return;
    const r = await restore({ agentId, turnId: turn.id, action: "restore", ...(force ? { force: true } : {}) });
    if (r.needsForce) {
      setAsk({ why: r.message, force: true });
      return;
    }
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    setAsk(null);
    if (r.undo) {
      offerUndo({
        label: "Restored files",
        detail: t("before turn {n}", { n: turn.n }),
        icon: "RotateCcw",
        ms: 7_000,
        revert: async () => {
          const u = await restore({ agentId, turnId: turn.id, action: "undo" });
          if (!u.ok) throw new Error(u.message);
        },
        onError: (m) => toast.error(m),
      });
    } else toast.show(r.message);
  };

  const press = async () => {
    if (!agentId || !turn || busy) return;
    setBusy("restore");
    try {
      // A restore that moves commits back says so first; the second tap does it.
      if (!ask) {
        const row = (await list({ agentId })).turns.find((x) => x.id === turn.id);
        if (!row) {
          toast.error(t("That turn is no longer kept."));
          return;
        }
        if (row.elsewhere) {
          toast.error(t("It began on another branch than the one checked out now."));
          return;
        }
        if (row.commits > 0) {
          setAsk({ why: t(row.commits === 1 ? "It also moves the branch back over 1 commit." : "It also moves the branch back over {n} commits.", { n: row.commits }), force: false });
          return;
        }
      }
      await doRestore(!!ask?.force);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={d.outcome === "broke" ? "ShieldX" : d.outcome === "passes-now" ? "ShieldCheck" : "ShieldAlert"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>
            {title}
            {d.outcome === "broke" && turn?.prompt ? <Text style={{ fontWeight: "400", color: c.foregroundMuted }}>{`: «${turn.prompt}»`}</Text> : null}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {d.outcome === "broke" ? <Tail c={c} label={t("What failed right after it")} text={d.tail} /> : null}
      {d.outcome === "broke" && d.stat ? <Tail c={c} label={t("What changed between the two (git diff --stat)")} text={d.stat} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
        {t("{n} runs in throwaway copies.", { n: d.probes })}
        {d.untracked > 0 ? ` ${t(d.untracked === 1 ? "1 file git doesn't track yet is in no copy but the one for now." : "{n} files git doesn't track yet are in no copy but the one for now.", { n: d.untracked })}` : ""}
      </Text>
      {d.outcome === "broke" && turn && agentId ? (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button c={c} size="xs" variant="secondary" icon="RotateCcw" label={t("Restore before turn {n}", { n: turn.n })} busy={busy === "restore"} armed={!!ask && !ask.force} disabled={!!busy && busy !== "restore"} onPress={() => void press()} accessibilityLabel={t("Restore files to before turn {n}; an undo waits for a few seconds", { n: turn.n })} />
            <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy === "tell"} disabled={(!!busy && busy !== "tell") || told} onPress={() => void sendIt()} accessibilityLabel={t("Tell the agent: which turn broke it, what changed and what failed")} />
          </View>
          {ask ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name="TriangleAlert" size={12} color={c.statusWarning} />
              <Text style={{ flex: 1, color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                {ask.why} {ask.force ? t("Restore anyway?") : t("Press again to restore.")}
              </Text>
              {ask.force ? <Button c={c} size="xs" variant="secondary" label={t("Restore anyway")} onPress={() => void press()} /> : null}
            </View>
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("Restoring puts tracked files back and saves what is there as a stash. Files the turn created stay.")}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

// ── Do the tests bite? ─────────────────────────────────────────────────────────────────────────

/** One change no test noticed: where, what kind, and the line as it is and as Faro broke it. */
function Slip({ c, t, slip }: { c: Colors; t: Translate; slip: Mutate["slips"][number] }) {
  const k = neutral(isLight(c.surface0));
  const word = MUTANT_WORDS[slip.op as MutantOp];
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Text selectable style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
          {`${slip.path}:${slip.line}`}
        </Text>
        {word ? <Tag c={c} label={t(word)} /> : null}
      </View>
      <View style={{ gap: 2, paddingVertical: 7, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        <Text selectable style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 17, fontFamily: MONO }}>
          {slip.before}
        </Text>
        <Text selectable style={{ color: c.foreground, fontSize: 11.5, lineHeight: 17, fontFamily: MONO }}>
          {`→ ${slip.after}`}
        </Text>
      </View>
    </View>
  );
}

/** The result of a probe: how many changes the check caught, the ones it missed, and what to tell the agent. */
export function MutateView({ c, d, agentId }: { c: Colors; d: Mutate; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(labTell);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const tone = mutateTone(c, d.verdict);
  const counted = d.caught + d.slipped;
  const send = async () => {
    if (!agentId || busy) return;
    setBusy(true);
    try {
      const r = await tell({ agentId, kind: "mutate" });
      if (r.ok) setTold(true);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const more = d.slipped - d.slips.length;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={d.verdict === "bites" ? "ShieldCheck" : d.verdict === "none" ? "ShieldX" : "ShieldAlert"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t(mutateTitle[d.verdict])}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {counted > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Tag c={c} tone={tone} icon={d.slipped ? "X" : "Check"} label={t("Caught {c} of {n}", { c: d.caught, n: counted })} />
          {d.secs > 0 ? <Tag c={c} label={t("{s} s a run", { s: d.secs })} /> : null}
        </View>
      ) : null}
      {d.slips.length ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("Slipped through")}</Text>
          {d.slips.map((s) => (
            <Slip key={`${s.path}:${s.line}`} c={c} t={t} slip={s} />
          ))}
          {more > 0 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("and {n} more", { n: more })}</Text> : null}
        </View>
      ) : null}
      {d.broke > 0 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{d.broke === 1 ? t("1 change stopped the code compiling, so it isn't counted.") : t("{n} changes stopped the code compiling, so they aren't counted.", { n: d.broke })}</Text> : null}
      {d.untried > 0 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("Not tried: {n}", { n: d.untried })}</Text> : null}
      {d.planned > 0 ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {d.scope === "turn" && d.turn ? t("Compared with before turn {n}", { n: d.turn }) : t("Compared with where the branch forked")}
          {d.base ? ` · ${d.base}` : ""}
        </Text>
      ) : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={t("Tell the agent: ask for tests that would fail on these changes")} />
          <Text style={{ flex: 1, minWidth: 140, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {t("Asks for tests that would fail on exactly these changes, without changing the code under test. It goes in at the end of the turn if the agent is working.")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

// ── The chat cards ─────────────────────────────────────────────────────────────────────────────

function CardFrame({ c, label, icon, children }: { c: Colors; label: string; icon: string; children: ReactNode }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <View style={{ gap: 8, padding: 10, borderRadius: R.control, backgroundColor: k.well, ...ring(k.line2) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <Icon name={icon} size={13} color={c.foregroundMuted} />
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
        </View>
        {children}
      </View>
    </View>
  );
}

export function ProofCard({ item, theme, agentId }: PluginTimelineItemProps<Proof>) {
  const t = useT();
  if (!cardsEnabled()) return null;
  return (
    <CardFrame c={theme.colors} icon="FlaskConical" label={t("Proof lab")}>
      <ProofView c={theme.colors} d={item.data} agentId={agentId} />
    </CardFrame>
  );
}

export function BisectCard({ item, theme, agentId }: PluginTimelineItemProps<Bisect>) {
  const t = useT();
  if (!cardsEnabled()) return null;
  return (
    <CardFrame c={theme.colors} icon="Search" label={t("Proof lab")}>
      <BisectView c={theme.colors} d={item.data} agentId={agentId} />
    </CardFrame>
  );
}

export function MutateCard({ item, theme, agentId }: PluginTimelineItemProps<Mutate>) {
  const t = useT();
  if (!cardsEnabled()) return null;
  return (
    <CardFrame c={theme.colors} icon="Hammer" label={t("Proof lab")}>
      <MutateView c={theme.colors} d={item.data} agentId={agentId} />
    </CardFrame>
  );
}

/** The three cards the lab leaves in the chat; index.client.tsx calls this once. */
export function addLabTimeline(client: PluginClientContext): Array<() => void> {
  return [
    client.addTimelineRenderer({ kind: PROOF_KIND, version: 1, schema: proofRecord, Component: guarded("proof card", ProofCard) }),
    client.addTimelineRenderer({ kind: BISECT_KIND, version: 1, schema: bisectRecord, Component: guarded("bisect card", BisectCard) }),
    client.addTimelineRenderer({ kind: MUTATE_KIND, version: 1, schema: mutateRecord, Component: guarded("mutate card", MutateCard) }),
  ];
}

// ── The Checks tab ─────────────────────────────────────────────────────────────────────────────

/** How many runs a search over `turns` turns takes at most: now, the oldest, the halvings, two to confirm. */
const runsFor = (turns: number): number => 2 + Math.ceil(Math.log2(Math.max(2, turns))) + 2;

export function LabSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const state = useRpc(labState);
  const prove = useRpc(labProve);
  const bisect = useRpc(labBisect);
  const mutate = useRpc(labMutate);
  const stop = useRpc(labStop);
  const [picked, setPicked] = useState<"turn" | "branch" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const q = useQuery({
    queryKey: ["faro-lab", hostId, workspaceId, cwd, agentId ?? ""],
    queryFn: () => state({ cwd, agentId }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    // While a job runs, look every couple of seconds; otherwise a slow look is enough.
    refetchInterval: (query) => (query.state.data?.job ? 2000 : 20_000),
    retry: false,
  });
  const d = q.data;
  const job = d?.job ?? null;
  const turns = d?.turns ?? 0;
  const scope = picked ?? (turns > 0 ? "turn" : "branch");
  const checkText = d?.check?.command ?? null;

  const begin = async (what: string, run: () => Promise<{ ok: boolean; message: string }>) => {
    if (busy || job) return;
    setBusy(what);
    try {
      const r = await run();
      toast[r.ok ? "show" : "error"](t(r.message));
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const stopIt = async () => {
    try {
      const r = await stop({ cwd });
      toast[r.ok ? "show" : "error"](t(r.message));
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    }
  };

  const running = (kind: "proof" | "bisect" | "mutate") =>
    job?.kind === kind ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
        <Icon name="LoaderCircle" size={13} color={c.accent} />
        <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {job.stopping ? t("Stopping…") : stepText(t, job.step)}
        </Text>
        <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
        <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the copy is removed")} />
      </View>
    ) : null;

  if (!d) return q.isLoading ? <Skeleton c={c} kind="lines" rows={3} label={t("Loading")} /> : null;

  const noCheck = !d.check;
  const flake = d.flaky;
  const flakeTimes = flake
    ? [
        { at: flake.pass, text: t("{time} pass", { time: clock(flake.pass) }) },
        { at: flake.fail, text: t("{time} fail", { time: clock(flake.fail) }) },
      ]
        .sort((a, b) => (a.at < b.at ? -1 : 1))
        .map((x) => x.text)
        .join(", ")
    : "";
  const proofTag = d.proof ? <Tag c={c} tone={verdictTone(c, d.proof.verdict)} label={t(proofTitle[d.proof.verdict])} /> : undefined;
  const mutateTag = d.mutate ? <Tag c={c} tone={mutateTone(c, d.mutate.verdict)} label={t(mutateTitle[d.mutate.verdict])} /> : undefined;
  const bisectTag = d.bisect ? <Tag c={c} tone={d.bisect.outcome === "broke" ? c.statusDanger : d.bisect.outcome === "passes-now" ? c.statusSuccess : c.statusWarning} label={d.bisect.outcome === "broke" && d.bisect.turn ? t("Turn {n}", { n: d.bisect.turn.n }) : d.bisect.outcome === "passes-now" ? t("Passes now") : t("No culprit")} /> : undefined;

  return (
    <View style={{ gap: 16 }}>
      {/* Prove the tests */}
      <View style={{ gap: 8 }}>
        <Label c={c} small trailing={proofTag}>
          {t("Prove the tests")}
        </Label>
        <Text style={note(c)}>{t("Runs the check on a throwaway copy of the old code, twice: with only the new tests (they should fail), then with the whole change (it should pass). Your files and git index aren't touched.")}</Text>
        {checkText ? (
          <View style={{ flexDirection: "row", gap: 8, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text>
            <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
              {checkText}
            </Text>
          </View>
        ) : (
          <Text style={note(c)}>{t("No check found")}</Text>
        )}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {turns > 0 ? (
            <Segmented
              c={c}
              stretch={false}
              label={t("Compare with")}
              value={scope}
              onChange={setPicked}
              options={[
                { key: "turn", label: t("Last turn") },
                { key: "branch", label: t("Branch") },
              ]}
            />
          ) : null}
          <Button
            c={c}
            size="sm"
            variant="primary"
            icon="FlaskConical"
            label={t("Prove")}
            busy={busy === "prove" || job?.kind === "proof"}
            disabled={noCheck || !!job || !!busy}
            onPress={() => void begin("prove", () => prove({ cwd, agentId, scope }))}
            accessibilityLabel={checkText ? t("Prove the tests: run {command} twice in throwaway copies; nothing in your folder changes", { command: checkText }) : t("Prove")}
          />
        </View>
        {turns === 0 ? <Text style={note(c)}>{t("Compared with where the branch forked. Once the agent has worked a turn, Faro can compare with what that turn changed.")}</Text> : null}
        {running("proof")}
        {d.proof ? <ProofView c={c} d={d.proof} agentId={agentId} /> : null}
      </View>

      {/* Which turn broke it */}
      <View style={{ gap: 8 }}>
        <Label c={c} small trailing={bisectTag}>
          {t("Which turn broke it")}
        </Label>
        <Text style={note(c)}>
          {turns > 0
            ? t("Runs the check before each of the last {n} turns the agent made, and halves the range to find the first one after which it fails: at most {runs} runs, each in a throwaway copy.", { n: turns, runs: runsFor(turns) })
            : t("Faro keeps the last ten turns of a thread. None here yet.")}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Button
            c={c}
            size="sm"
            variant="secondary"
            icon="Search"
            label={t("Find")}
            busy={busy === "find" || job?.kind === "bisect"}
            disabled={noCheck || turns === 0 || !agentId || !!job || !!busy}
            onPress={() => void begin("find", () => bisect({ cwd, agentId: agentId! }))}
            accessibilityLabel={t("Find which turn broke the check")}
          />
        </View>
        {running("bisect")}
        {d.bisect ? <BisectView c={c} d={d.bisect} agentId={agentId} /> : null}
      </View>

      {/* Do the tests bite? */}
      <View style={{ gap: 8 }}>
        <Label c={c} small trailing={mutateTag}>
          {t("Do the tests bite?")}
        </Label>
        <Text style={note(c)}>{t("Breaks your change in a few small ways and runs the check; tests that still pass missed it.")}</Text>
        <Text style={note(c)}>{scope === "turn" ? t("It breaks lines the last turn added. Change that under Prove the tests.") : t("It breaks lines the branch added since it forked. Change that under Prove the tests.")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Button
            c={c}
            size="sm"
            variant="secondary"
            icon="Hammer"
            label={t("Probe")}
            busy={busy === "mutate" || job?.kind === "mutate"}
            disabled={noCheck || !!job || !!busy}
            onPress={() => void begin("mutate", () => mutate({ cwd, agentId, scope }))}
            accessibilityLabel={checkText ? t("Probe the tests: break your change in a few small ways and run {command} after each; nothing in your folder changes", { command: checkText }) : t("Probe")}
          />
        </View>
        <Text style={note(c)}>{t("One run of the check per change, in a throwaway copy: 15 minutes at most. Nothing is pushed or sent, and your files aren't touched.")}</Text>
        {running("mutate")}
        {d.mutate ? <MutateView c={c} d={d.mutate} agentId={agentId} /> : null}
      </View>

      {/* Flaky here */}
      <View style={{ gap: 6 }}>
        <Label c={c} small trailing={flake ? <Tag c={c} tone={c.statusWarning} icon="Shuffle" label={t("Flaky")} /> : undefined}>
          {t("Flaky here")}
        </Label>
        {flake ? (
          <>
            <Text style={{ color: c.statusWarning, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
              {flake.lab ? t("Flaky in a copy: it passed and failed on the same files ({times})", { times: flakeTimes }) : t("Flaky here: it passed and failed on the same files ({times})", { times: flakeTimes })}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }} numberOfLines={1}>
              {flake.command}
            </Text>
          </>
        ) : (
          <Text style={note(c)}>
            {d.runs > 0 ? t("No flaky runs seen. Faro notes each check it runs ({n} so far) and says when the same files pass and fail.", { n: d.runs }) : t("Faro notes each check it runs, and says when the same files both pass and fail.")}
          </Text>
        )}
      </View>
    </View>
  );
}

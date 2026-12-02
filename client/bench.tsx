/**
 * "Faster or slower" (Faro 1.18), for the Overview panel's Checks tab: agents change code that used to be
 * fast, and no test says so. On your tap Faro runs the repo's benchmarks on the old code and on your files,
 * each in a throwaway copy, in the order old, new, new, old for every round, and compares each
 * benchmark's median with the noise taken into account: "slower" or "faster" only when the whole 95 %
 * interval of the change lies beyond the limit (5 % unless the config says otherwise), "the same" only
 * when it lies inside it, and "too noisy to say" for the rest. Before a run the command is shown with
 * where it was found; while it runs a skeleton, "Round 2 of 5" and a Stop that ends it at once; after it,
 * the verdict, the list with the slower ones first (the old and new median in a readable unit, the change
 * and its interval, a small bar), and Tell the agent. Nothing runs until you tap Compare, nothing is sent
 * anywhere, and the timings are a rough guide: they are taken on this computer while other things run.
 *
 * `<BenchSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} />` goes
 * right after `<SizeSection … />` on the Checks tab.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { FOOTNOTE, NOISY_NOTE, WHOLE_NOTE, benchTitles, benchWhy, formatWords, intervalWords, noisyVars, noisyWhy, percentWords, timeWords, type BenchVerdict } from "../shared/bench";
import { benchRun, benchState, benchStop, benchTell, type BenchResult, type BenchRowResult } from "../shared/bench-contracts";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { MONO, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, Elapsed, Label, LinkButton, Segmented, Tag, ring, soft } from "./ui";

/** Benchmarks that show before "Show all". */
const ROWS_SHOWN = 8;
/** New and gone benchmarks that are named under their own line. */
const NAMES_SHOWN = 4;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Amber when something got slower, green when something got faster and nothing slower; the rest is quiet. */
function verdictTone(c: Colors, v: BenchVerdict): string | undefined {
  if (v === "slower" || v === "failed") return c.statusWarning;
  if (v === "faster") return c.statusSuccess;
  return undefined;
}

const verdictIcon = (v: BenchVerdict): string => (v === "slower" ? "TrendingUp" : v === "faster" ? "TrendingDown" : v === "same" ? "CircleCheck" : v === "noisy" ? "Activity" : "ShieldQuestion");

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string; n: number; of: number }): string {
  switch (step.code) {
    case "copy-new":
      return t("Making a copy of your files");
    case "warm-old":
      return t("Trying the command on the old code");
    case "warm-new":
      return t("Trying the command on your files");
    case "round":
      return t("Round {n} of {of}", { n: step.n, of: step.of });
    case "read":
      return t("Comparing the timings");
    default:
      return t("Making a copy of the old code");
  }
}

/** A sentence of explanation under a label. */
const note = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS });
const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS });
const small = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500" as const, fontFamily: SANS });

/** A command or a few lines of output, in a quiet well. */
function Well({ c, label, text, prompt }: { c: Colors; label?: string; text: string; prompt?: boolean }) {
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  return (
    <View style={{ gap: 4 }}>
      {label ? <Text style={small(c)}>{label}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {prompt ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text> : null}
        <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

/** What a benchmark did, in the tone it deserves. */
const rowTone = (c: Colors, v: BenchRowResult["verdict"]): string => (v === "slower" ? c.statusWarning : v === "faster" ? c.statusSuccess : c.foregroundMuted);

const pct = (n: number): `${number}%` => `${Math.round(n * 10) / 10}%`;

/** The widest a bar goes: a change of 10, 25, 50 or 100 % reaches the edge, whichever first holds every row. */
function scaleOf(rows: readonly BenchRowResult[]): number {
  const most = Math.max(0, ...rows.flatMap((r) => (r.cause === "few" || r.cause === "zero" ? [Math.abs(r.change)] : [Math.abs(r.lo), Math.abs(r.hi), Math.abs(r.change)])));
  return [0.1, 0.25, 0.5, 1].find((s) => most <= s) ?? 1;
}

/**
 * A change on a line with zero in the middle: slower to the right, faster to the left. The thick part is
 * the change, the thin line its 95 % interval, and the pale band the limit under which a change doesn't
 * count. All rows share one scale, so bars can be compared.
 */
function ChangeBar({ c, row, scale, limit }: { c: Colors; row: BenchRowResult; scale: number; limit: number }) {
  const at = (x: number): number => 50 + 50 * Math.max(-1, Math.min(1, x / scale));
  const tone = row.verdict === "slower" ? c.statusWarning : row.verdict === "faster" ? c.statusSuccess : alpha(c.foreground, 0.45);
  const from = at(Math.min(0, row.change));
  const to = at(Math.max(0, row.change));
  const ranged = row.cause !== "few" && row.cause !== "zero";
  return (
    <View style={{ height: 8, justifyContent: "center" }}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.07) }} />
      <View style={{ position: "absolute", top: 0, bottom: 0, left: pct(at(-limit)), width: pct(at(limit) - at(-limit)), borderRadius: 2, backgroundColor: alpha(c.foreground, 0.07) }} />
      {ranged ? <View style={{ position: "absolute", top: 3, height: 2, left: pct(at(row.lo)), width: pct(Math.max(1, at(row.hi) - at(row.lo))), backgroundColor: alpha(tone, 0.5) }} /> : null}
      <View style={{ position: "absolute", top: 2, height: 4, left: pct(from), width: pct(Math.max(1, to - from)), borderRadius: 2, backgroundColor: tone }} />
      <View style={{ position: "absolute", top: 0, bottom: 0, left: "50%", width: 1, backgroundColor: alpha(c.foreground, 0.35) }} />
    </View>
  );
}

const rowWord = (t: Translate, v: BenchRowResult["verdict"]): string => (v === "slower" ? t("slower") : v === "faster" ? t("faster") : v === "same" ? t("the same") : t("too noisy to say"));

/** One benchmark: its name, old median to new median, the change and how sure Faro is, and a bar. */
function Row({ c, t, row, scale, minChange }: { c: Colors; t: Translate; row: BenchRowResult; scale: number; minChange: number }) {
  const sure = row.cause !== "few" && row.cause !== "zero";
  const tone = rowTone(c, row.verdict);
  const change = row.cause === "few" || row.cause === "zero" ? "" : percentWords(row.change);
  const memory = [
    row.allocs && row.allocs.old !== row.allocs.now ? t("Allocations per run: {old} → {now}", { old: row.allocs.old, now: row.allocs.now }) : "",
    row.bytes && row.bytes.old !== row.bytes.now ? t("Bytes per run: {old} → {now}", { old: row.bytes.old, now: row.bytes.now }) : "",
  ].filter(Boolean);
  const label = `${row.name}: ${rowWord(t, row.verdict)}, ${timeWords(row.old)} → ${timeWords(row.now)}${change ? `, ${change}` : ""}${sure ? `, ${t("95 % interval: {range}", { range: intervalWords(row.lo, row.hi) })}` : ""}`;
  return (
    <View accessible accessibilityLabel={label} style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <Text selectable numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
          {row.name}
        </Text>
        {change ? <Text style={{ color: tone, fontSize: 11.5, fontWeight: "600", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{change}</Text> : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ ...meta(c), fontVariant: ["tabular-nums"] }}>{`${timeWords(row.old)} → ${timeWords(row.now)}`}</Text>
        {sure ? <Text style={{ ...meta(c), fontVariant: ["tabular-nums"] }}>{t("95 % interval: {range}", { range: intervalWords(row.lo, row.hi) })}</Text> : null}
      </View>
      <ChangeBar c={c} row={row} scale={scale} limit={minChange / 100} />
      {row.verdict === "noisy" && row.cause ? <Text style={meta(c)}>{t(noisyWhy[row.cause], noisyVars(row, minChange))}</Text> : null}
      {memory.map((line) => (
        <Text key={line} style={{ ...meta(c), fontVariant: ["tabular-nums"] }}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** Names in a sentence, with how many were left out. */
const namesLine = (t: Translate, label: string, names: readonly string[], total: number): string => {
  const shown = names.slice(0, NAMES_SHOWN).join(", ");
  const more = Math.max(0, total - Math.min(names.length, NAMES_SHOWN));
  return more > 0 ? `${label} ${shown}, ${t("and {n} more", { n: more })}` : `${label} ${shown}`;
};

/** How many of each, in a line: `2 slower · 1 faster · 12 the same`. */
function countsLine(t: Translate, counts: BenchResult["counts"]): string {
  return [counts.slower ? t("{n} slower", { n: counts.slower }) : "", counts.faster ? t("{n} faster", { n: counts.faster }) : "", counts.same ? t("{n} the same", { n: counts.same }) : "", counts.noisy ? t("{n} too noisy to say", { n: counts.noisy }) : ""].filter(Boolean).join(" · ");
}

/** The result of a run: the verdict, the benchmarks with the slower ones first, how it was measured, and what to tell the agent. */
export function BenchView({ c, d, cwd, agentId }: { c: Colors; d: BenchResult; cwd: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(benchTell);
  const k = neutral(isLight(c.surface0));
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [all, setAll] = useState(false);
  const tone = verdictTone(c, d.verdict);
  // The claims and what couldn't be told come first; the ones that stayed the same wait behind Show all.
  const collapsed = d.benchmarks.filter((r) => r.verdict !== "same").slice(0, ROWS_SHOWN);
  const shown = all ? d.benchmarks : collapsed;
  const scale = scaleOf(d.benchmarks);
  const counted = countsLine(t, d.counts);
  const send = async () => {
    if (!agentId || busy) return;
    setBusy(true);
    try {
      const r = await tell({ cwd, agentId });
      if (r.ok) setTold(true);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={verdictIcon(d.verdict)} size={15} color={tone ?? c.foregroundMuted} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t(benchTitles[d.verdict])}</Text>
          {counted ? <Text style={{ color: tone ?? c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{counted}</Text> : null}
          <Text style={meta(c)}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {d.endedEarly ? <Text style={meta(c)}>{t("The 15 minute limit came first: {done} of {planned} rounds were done, and only those count.", { done: d.rounds.done, planned: d.rounds.planned })}</Text> : null}
      {d.counts.noisy > 0 ? <Text style={meta(c)}>{t(NOISY_NOTE)}</Text> : null}
      {d.benchmarks.length ? (
        <View style={{ gap: 4 }}>
          {shown.length ? (
            <View style={{ gap: 10, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
              {shown.map((row, i) => (
                <Row key={`${row.name}:${i}`} c={c} t={t} row={row} scale={scale} minChange={d.minChange} />
              ))}
            </View>
          ) : null}
          {d.benchmarks.length > collapsed.length ? (
            <View style={{ alignSelf: "flex-start" }}>
              <LinkButton c={c} label={all ? t("Show fewer") : t("Show all ({n})", { n: d.benchmarks.length })} onPress={() => setAll((v) => !v)} />
            </View>
          ) : null}
          {d.total > d.benchmarks.length ? <Text style={meta(c)}>{t("and {n} more benchmarks, not listed", { n: d.total - d.benchmarks.length })}</Text> : null}
        </View>
      ) : null}
      {d.addedTotal > 0 ? <Text style={meta(c)}>{namesLine(t, t("Only in your files:"), d.added, d.addedTotal)}</Text> : null}
      {d.removedTotal > 0 ? <Text style={meta(c)}>{namesLine(t, t("Only in the old code:"), d.removed, d.removedTotal)}</Text> : null}
      {d.failedOn && d.tail ? <Well c={c} label={d.failedOn === "old" ? t("What the command printed on the old code") : t("What the command printed on your files")} text={d.tail} /> : null}
      {d.format === "whole" && d.benchmarks.length ? <Text style={meta(c)}>{t(WHOLE_NOTE)}</Text> : null}
      {d.rounds.done > 0 ? (
        <Text style={meta(c)}>
          {t("{n} rounds, each old, new, new, old. Read as {what}. A change under {m} % doesn't count.", { n: d.rounds.done, what: t(formatWords[d.format]), m: d.minChange })}
        </Text>
      ) : null}
      {d.benchmarks.length || d.rounds.done > 0 ? <Text style={meta(c)}>{t(FOOTNOTE)}</Text> : null}
      {d.base ? (
        <Text style={meta(c)}>
          {d.scope === "turn" && d.turn ? t("Compared with before turn {n}", { n: d.turn }) : t("Compared with where the branch forked")}
          {` · ${d.base}`}
          {d.secs > 0 ? ` · ${t("Took {s} s", { s: d.secs })}` : ""}
        </Text>
      ) : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={t("Tell the agent: name the benchmarks that got slower and ask whether the slowdown is expected")} />
          <Text style={{ flex: 1, minWidth: 140, ...meta(c) }}>{t("Names the benchmarks that got slower and asks whether the slowdown is expected. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── The Checks tab ─────────────────────────────────────────────────────────────────────────────

/** Why a benchmark Faro knows of can't run here. */
const skipWords = {
  exe: "{name} isn't on this computer, so its benchmarks can't run.",
  node: "{name} isn't in node_modules, so its benchmarks can't run without installing it, which Faro never does.",
} as const;

export function BenchSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const state = useRpc(benchState);
  const run = useRpc(benchRun);
  const stop = useRpc(benchStop);
  const [picked, setPicked] = useState<"turn" | "branch" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const q = useQuery({
    queryKey: ["faro-bench", hostId, workspaceId, cwd, agentId ?? ""],
    queryFn: () => state({ cwd, agentId }),
    enabled: !!cwd,
    // While a run is under way, look every couple of seconds; otherwise a slow look is enough.
    refetchInterval: (query) => (query.state.data?.job ? 2000 : 20_000),
    retry: false,
  });
  const d = q.data;
  const job = d?.job ?? null;
  const turns = d?.turns ?? 0;
  const scope = picked ?? (turns > 0 ? "turn" : "branch");
  const command = d?.setup?.command ?? null;

  const compare = async () => {
    if (busy || job) return;
    setBusy(true);
    try {
      const r = await run({ cwd, agentId, scope });
      toast[r.ok ? "show" : "error"](t(r.message));
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (alive.current) setBusy(false);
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

  if (!d) return q.isLoading ? <Skeleton c={c} kind="lines" rows={3} label={t("Loading")} /> : null;

  const result = d.result;
  const tag = result && !job ? <Tag c={c} tone={verdictTone(c, result.verdict)} label={t(benchTitles[result.verdict])} /> : undefined;

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} small trailing={tag}>
        {t("Faster or slower")}
      </Label>
      <Text style={note(c)}>{t("Agents change code that used to be fast, and no test says so. This runs your benchmarks on the old code and on your files, each in a throwaway copy, and says which got slower or faster, with the noise on this computer taken into account.")}</Text>
      {d.setup ? (
        <>
          <Well c={c} label={t("Runs:")} text={d.setup.command} prompt />
          <Text style={meta(c)}>{t("Found in {source}", { source: d.setup.source })}</Text>
          <Text style={meta(c)}>{t("{n} rounds of old, new, new, old; a change under {m} % doesn't count", { n: d.setup.rounds, m: d.setup.minChange })}</Text>
          {d.setup.format === "auto" ? <Text style={meta(c)}>{t("If what it prints isn't benchmark lines Faro can read, the whole command is timed.")}</Text> : null}
          {d.also.length ? <Text style={meta(c)}>{t("Also found: {commands}. To run something else, put it in the config as bench.", { commands: d.also.map((x) => x.command).join(", ") })}</Text> : null}
        </>
      ) : (
        <>
          <Text style={note(c)}>{t(d.why ?? benchWhy.noBench)}</Text>
          {d.why === benchWhy.noBench ? (
            <>
              <Text style={meta(c)}>{t("Faro runs Go benchmarks, criterion, pytest-benchmark and vitest bench, or a package.json bench script, when the repo shows them, and never installs anything. For anything else, trust a config with this in it:")}</Text>
              <Well c={c} text={'{ "bench": { "command": "node bench.js", "rounds": 5, "minChange": 5 } }'} />
            </>
          ) : null}
        </>
      )}
      {d.skipped.map((x) => (
        <Text key={x.label} style={meta(c)}>
          {t(skipWords[x.why], { name: x.label })}
        </Text>
      ))}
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
          variant="secondary"
          icon="Timer"
          label={t("Compare")}
          busy={busy || !!job}
          disabled={!d.setup || !!job || busy}
          onPress={() => void compare()}
          accessibilityLabel={command ? t("Compare: run {command} on the old code and on your files, in throwaway copies; nothing in your folder changes", { command }) : t("Compare")}
        />
      </View>
      <Text style={meta(c)}>{scope === "turn" ? t("It compares with the code from before the last turn.") : t("It compares with the code from where the branch forked.")}</Text>
      <Text style={meta(c)}>{t("Each run may take 5 minutes and all the runs together 15; when the time is up, the rounds already done count. Nothing is pushed or sent, and your files aren't touched.")}</Text>
      {job ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
            <Icon name="LoaderCircle" size={13} color={c.accent} />
            <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
              {job.stopping ? t("Stopping…") : stepText(t, job.step)}
            </Text>
            <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
            <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the command is stopped and the copies are removed")} />
          </View>
          <Skeleton c={c} kind="lines" rows={3} label={t("Timing your benchmarks")} />
        </View>
      ) : result ? (
        <BenchView c={c} d={result} cwd={cwd} agentId={agentId} />
      ) : null}
    </View>
  );
}

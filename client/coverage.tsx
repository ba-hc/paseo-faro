/**
 * "Lines no test ran" (Faro 1.15), for the Overview panel's Checks tab: your coverage command run
 * once in a throwaway copy of the repo, and which of the lines the change added never ran in any
 * test. A small bar says how many ran, never ran or weren't measured; under it, per file, the lines
 * that never ran. Nothing runs until you tap Measure; the command is shown first, and a run is
 * polled every couple of seconds with the time it has taken and a Stop that ends it at once.
 *
 * `<CoverageSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} />`
 * goes right after `<LabSection … />` on the Checks tab.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { FAILED_NOTE, STALE_NOTE, coverTitle, coverWhy, rangesText, type CoverVerdict } from "../shared/coverage";
import { coverageRun, coverageState, coverageStop, coverageTell, type CoverageResult } from "../shared/coverage-contracts";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { MONO, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, Elapsed, Label, LinkButton, Segmented, Tag, ring, soft } from "./ui";

/** Files that show before "Show all". */
const FILES_SHOWN = 8;
/** The most ranges the daemon keeps for a file: one more than this and the line ends in "…". */
const RANGES_KEPT = 40;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Green only when every line that could be measured ran; amber for lines that never did and for what can't be trusted yet. */
function verdictTone(c: Colors, v: CoverVerdict): string {
  if (v === "covered") return c.statusSuccess;
  if (v === "gaps" || v === "inconclusive") return c.statusWarning;
  return c.foregroundMuted;
}

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string }): string {
  switch (step.code) {
    case "run":
      return t("Running your coverage command");
    case "read":
      return t("Reading the coverage report");
    default:
      return t("Making a copy of the repo");
  }
}

/** A sentence of explanation under a label. */
const note = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS });
const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS });

/** A command or a few lines of output, in a quiet well. */
function Well({ c, label, text, prompt }: { c: Colors; label?: string; text: string; prompt?: boolean }) {
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  return (
    <View style={{ gap: 4 }}>
      {label ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{label}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {prompt ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text> : null}
        <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

/** How the new lines split: ran, never ran, not measured. */
function Bar({ c, t, ran, never, unmeasured }: { c: Colors; t: Translate; ran: number; never: number; unmeasured: number }) {
  if (ran + never + unmeasured <= 0) return null;
  const part = (n: number, color: string) => (n > 0 ? <View style={{ flexGrow: n, flexBasis: 0, backgroundColor: color }} /> : null);
  return (
    <View style={{ gap: 6 }}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={t("{ran} ran, {never} never ran, {unmeasured} not measured", { ran, never, unmeasured })}
        style={{ flexDirection: "row", height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: alpha(c.foreground, 0.08) }}
      >
        {part(ran, c.statusSuccess)}
        {part(never, c.statusWarning)}
        {part(unmeasured, alpha(c.foreground, 0.22))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("{n} ran", { n: ran })} />
        <Tag c={c} tone={never ? c.statusWarning : undefined} icon={never ? "X" : undefined} label={t("{n} never ran", { n: never })} />
        {unmeasured > 0 ? <Tag c={c} label={t("{n} not measured", { n: unmeasured })} /> : null}
      </View>
    </View>
  );
}

/** One file and the lines in it that never ran. */
function FileRow({ c, f }: { c: Colors; f: CoverageResult["files"][number] }) {
  return (
    <View style={{ gap: 2 }}>
      <Text selectable style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
        {f.path}
      </Text>
      <Text selectable style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 17, fontFamily: MONO }}>
        {`${rangesText(f.ranges)}${f.ranges.length >= RANGES_KEPT ? " …" : ""}`}
      </Text>
    </View>
  );
}

/** The result of a run: the verdict in words, the bar, the files with lines that never ran, and what to tell the agent. */
export function CoverageView({ c, d, cwd, agentId }: { c: Colors; d: CoverageResult; cwd: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(coverageTell);
  const k = neutral(isLight(c.surface0));
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [all, setAll] = useState(false);
  const tone = verdictTone(c, d.verdict);
  const title = coverTitle(d);
  const gaps = d.files.filter((f) => f.never > 0);
  const shown = all ? gaps : gaps.slice(0, FILES_SHOWN);
  const absent = d.files.filter((f) => !f.measured);
  const cut = gaps.length === d.files.length ? d.filesTotal - d.files.length : 0;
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
          <Icon name={d.verdict === "covered" ? "ShieldCheck" : d.verdict === "gaps" ? "ShieldAlert" : "ShieldQuestion"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t(title.key, title.vars)}</Text>
          <Text style={meta(c)}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      <Bar c={c} t={t} ran={d.ran} never={d.never} unmeasured={d.unmeasured} />
      {gaps.length ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("Never ran")}</Text>
          <View style={{ gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
            {shown.map((f) => (
              <FileRow key={f.path} c={c} f={f} />
            ))}
            {cut > 0 ? <Text style={meta(c)}>{t("and {n} more", { n: cut })}</Text> : null}
          </View>
          {gaps.length > FILES_SHOWN ? (
            <View style={{ alignSelf: "flex-start" }}>
              <LinkButton c={c} label={all ? t("Show fewer") : t("Show all ({n})", { n: gaps.length })} onPress={() => setAll((v) => !v)} />
            </View>
          ) : null}
        </View>
      ) : null}
      {absent.length ? (
        <View style={{ gap: 2 }}>
          <Text style={meta(c)}>
            <Text style={{ fontWeight: "600", fontFamily: SANS }}>{t("Not in the report:")}</Text> <Text style={{ fontFamily: MONO }}>{absent.slice(0, 4).map((f) => f.path).join(", ")}</Text>
            {absent.length > 4 ? ` ${t("and {n} more", { n: absent.length - 4 })}` : ""}
          </Text>
          <Text style={meta(c)}>{t(STALE_NOTE)}</Text>
        </View>
      ) : null}
      {d.failed ? <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t(FAILED_NOTE)}</Text> : null}
      {d.failed ? <Well c={c} label={t("What the command printed")} text={d.tail} /> : null}
      {d.base ? (
        <Text style={meta(c)}>
          {d.scope === "turn" && d.turn ? t("Compared with before turn {n}", { n: d.turn }) : t("Compared with where the branch forked")}
          {` · ${d.base}`}
          {d.secs > 0 ? ` · ${t("Took {s} s", { s: d.secs })}` : ""}
        </Text>
      ) : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={t("Tell the agent: ask for tests that run the lines that never ran")} />
          <Text style={{ flex: 1, minWidth: 140, ...meta(c) }}>{t("Asks for tests that run these lines, without changing the code under test. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── The Checks tab ─────────────────────────────────────────────────────────────────────────────

export function CoverageSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const state = useRpc(coverageState);
  const run = useRpc(coverageRun);
  const stop = useRpc(coverageStop);
  const [picked, setPicked] = useState<"turn" | "branch" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const q = useQuery({
    queryKey: ["faro-coverage", hostId, workspaceId, cwd, agentId ?? ""],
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

  const measure = async () => {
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
  const title = result ? coverTitle(result) : null;
  const tag = result && title ? <Tag c={c} tone={verdictTone(c, result.verdict)} label={t(title.key, title.vars)} /> : undefined;

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} small trailing={tag}>
        {t("Lines no test ran")}
      </Label>
      <Text style={note(c)}>{t("Runs your tests with coverage on, in a throwaway copy, and shows which lines the change added that no test ran. Your files and git index aren't touched.")}</Text>
      {d.setup ? (
        <>
          <Well c={c} label={t("Runs:")} text={d.setup.command} prompt />
          <Text style={meta(c)}>{t("Found in {source}", { source: d.setup.source })}</Text>
        </>
      ) : (
        <>
          <Text style={note(c)}>{t(d.why ?? coverWhy.noSetup)}</Text>
          {d.why === coverWhy.noSetup ? (
            <>
              <Text style={meta(c)}>{t("Faro looks for vitest with a coverage provider, jest, c8, pytest-cov, Go or cargo llvm-cov in the repo's own files, and never installs anything. To use your own command, trust a config with this in it:")}</Text>
              <Well c={c} text={'{ "coverage": { "command": "…", "report": "coverage/lcov.info" } }'} />
            </>
          ) : null}
        </>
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
          variant="secondary"
          icon="Target"
          label={t("Measure")}
          busy={busy || !!job}
          disabled={!d.setup || !!job || busy}
          onPress={() => void measure()}
          accessibilityLabel={command ? t("Measure: run {command} once in a throwaway copy; nothing in your folder changes", { command }) : t("Measure")}
        />
      </View>
      <Text style={meta(c)}>{scope === "turn" ? t("It measures lines the last turn added.") : t("It measures lines the branch added since it forked.")}</Text>
      <Text style={meta(c)}>{t("One run of your coverage command, in a throwaway copy: 5 minutes at most. Nothing is pushed or sent, and your files aren't touched.")}</Text>
      {job ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
          <Icon name="LoaderCircle" size={13} color={c.accent} />
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {job.stopping ? t("Stopping…") : stepText(t, job.step)}
          </Text>
          <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
          <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the copy is removed")} />
        </View>
      ) : null}
      {result ? <CoverageView c={c} d={result} cwd={cwd} agentId={agentId} /> : null}
    </View>
  );
}

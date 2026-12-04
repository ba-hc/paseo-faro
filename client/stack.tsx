/**
 * "Split into a stack" (Faro 1.18 D), for the Changes tab under "House checks": an agent's big branch is hard to review as
 * one piece, so on a branch over 600 changed lines or 20 files Faro proposes a stack of small branches, each one reviewable
 * alone, each one built on the one before, ordered so that no piece uses code from a later one. The plan is read from the
 * branch's commits with git on the daemon (no model, nothing leaves the machine) and is quiet below that size, outside a
 * branch and on a branch that can't be split. Each piece opens to its files, with a bar for its size and the reasons it
 * holds what it holds.
 *
 * Two things only happen on your tap. "Check each piece" runs the project's own check once for each piece, in a throwaway
 * copy with a Stop that ends it at once. "Make the branches" first lists the exact names and asks you to confirm, then
 * makes local branches, one commit each. Faro never pushes, never touches your files, index or HEAD, and never overwrites
 * a branch. Files that aren't committed yet are left out, and the card says how many.
 *
 *   `<StackCard c={c} cwd={cwd} hostId={host.id} />` goes right after `<HouseCard … />`, with `cwd && data?.isRepo && !turnView`.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ADVICE, shortPath, stackWhy, verdictWords, type Verdict } from "../shared/stack";
import { stackCheck, stackMake, stackState, stackStop, type StackCheckRecord, type StackPieceView } from "../shared/stack-contracts";
import { useT, type Translate } from "./i18n";
import { Chevron, Fold } from "./motion";
import { MONO, R, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, DiffStat, Elapsed, Tag, ring, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Files listed in an opened piece before "and N more". The daemon sends at most 60 of each. */
const FILES_SHOWN = 30;

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }) as const;

function verdictTag(c: Colors, t: Translate, v: Verdict) {
  const icon = v === "builds" ? "Check" : v === "fails" ? "X" : v === "slow" ? "Clock" : "Minus";
  const tone = v === "builds" ? c.statusSuccess : v === "fails" ? c.statusDanger : v === "slow" ? c.statusWarning : undefined;
  return <Tag c={c} icon={icon} tone={tone} label={t(verdictWords[v])} />;
}

/** One reason, in a quiet pill that wraps when it is long. */
function Reason({ c, t, r }: { c: Colors; t: Translate; r: StackPieceView["reasons"][number] }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ maxWidth: "100%", paddingVertical: 2, paddingHorizontal: 7, borderRadius: R.badge, backgroundColor: k.well, ...ring(k.line2) }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: SANS }}>{t(r.key, r.vars)}</Text>
    </View>
  );
}

const STATUS_WORD: Record<string, string> = { A: "A", M: "M", D: "D", R: "R" };

function FileRow({ c, f }: { c: Colors; f: StackPieceView["files"][number] }) {
  const tone = f.status === "A" ? c.statusSuccess : f.status === "D" ? c.statusDanger : c.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, opacity: f.bulk ? 0.6 : 1 }}>
      <Text style={{ width: 12, color: tone, fontSize: 11, fontWeight: "600", fontFamily: MONO }}>{STATUS_WORD[f.status] ?? "M"}</Text>
      <Text selectable numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: MONO }}>
        {f.was ? `${shortPath(f.was)} → ${shortPath(f.path)}` : shortPath(f.path, 64)}
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 16, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{`+${f.additions} −${f.deletions}`}</Text>
    </View>
  );
}

function PieceRow({
  c,
  t,
  p,
  share,
  open,
  verdict,
  tail,
  onToggle,
}: {
  c: Colors;
  t: Translate;
  p: StackPieceView;
  /** From 0 to 1: this piece's size against the biggest piece's. */
  share: number;
  open: boolean;
  verdict: Verdict | null;
  tail: string;
  onToggle: () => void;
}) {
  const k = neutral(isLight(c.surface0));
  const more = p.filesTotal - Math.min(p.files.length, FILES_SHOWN);
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        accessibilityLabel={t("Piece {n}: {title}. {files} files, {add} added and {del} removed lines. Show or hide its files", { n: p.n, title: p.title, files: p.filesTotal, add: p.additions, del: p.deletions })}
        onPress={onToggle}
      >
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
            <View style={{ width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: alpha(c.foreground, 0.08) }}>
              <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{p.n}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={2} style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 17, fontFamily: SANS }}>
                {p.title}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
                <Text style={meta(c)}>{p.filesTotal === 1 ? t("1 file") : t("{n} files", { n: p.filesTotal })}</Text>
                <DiffStat c={c} add={p.additions} del={p.deletions} size={11} bar={false} />
                {p.large ? <Tag c={c} tone={c.statusWarning} label={t("Large")} /> : null}
              </View>
            </View>
            {verdict ? verdictTag(c, t, verdict) : null}
            <View style={{ paddingTop: 2 }}>
              <Chevron open={open} color={c.foregroundMuted} size={14} />
            </View>
          </View>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1), overflow: "hidden" }}>
            <View style={{ width: `${Math.round(share * 100)}%`, height: 4, borderRadius: 2, backgroundColor: p.large ? c.statusWarning : c.accent }} />
          </View>
        </View>
      </Pressable>
      {p.reasons.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {p.reasons.map((r, i) => (
            <Reason key={`${r.key}:${i}`} c={c} t={t} r={r} />
          ))}
        </View>
      ) : null}
      <Fold open={open} gap={5}>
        <View style={{ gap: 5, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
          {p.files.slice(0, FILES_SHOWN).map((f) => (
            <FileRow key={f.path} c={c} f={f} />
          ))}
          {more > 0 ? <Text style={meta(c)}>{t("and {n} more", { n: more })}</Text> : null}
          {p.bulk > 0 ? <Text style={meta(c)}>{t("{n} more changed lines in lockfiles and generated files, not counted in the size", { n: p.bulk })}</Text> : null}
        </View>
        <Text selectable style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
          {p.name}
        </Text>
        {verdict === "fails" && tail ? (
          <View style={{ gap: 3 }}>
            <Text style={meta(c)}>{t("What the check printed")}</Text>
            <View style={{ paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
              <Text selectable style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
                {tail}
              </Text>
            </View>
          </View>
        ) : null}
      </Fold>
    </View>
  );
}

/** What a running check says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string; n: number; of: number }): string {
  if (step.code === "base") return t("Checking the base branch, to compare");
  if (step.code === "run") return t("Checking piece {n} of {of}", { n: step.n, of: step.of });
  return step.n === 0 ? t("Making a copy of the base branch") : t("Making a copy for piece {n} of {of}", { n: step.n, of: step.of });
}

/** What the last check found, in words, with the pieces to merge. */
function Found({ c, t, r, total }: { c: Colors; t: Translate; r: StackCheckRecord; total: number }) {
  const bad = r.results.filter((x) => x.verdict === "fails" || x.verdict === "slow").length;
  const none = r.results.every((x) => x.verdict === "none");
  const ink = none ? c.foregroundMuted : bad ? c.statusWarning : c.statusSuccess;
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name={none ? "Minus" : bad ? "TriangleAlert" : "CircleCheck"} size={14} color={ink} />
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 17, fontFamily: SANS }}>
          {none ? t("No check command, so nothing was checked.") : bad ? t("{n} of {total} pieces don't build on their own", { n: bad, total }) : t("Every piece builds on its own")}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(r.at)}</Text>
      </View>
      {r.advice.map((a) => (
        <Text key={a.from} style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
          {t(ADVICE, { from: a.from, into: a.into })}
        </Text>
      ))}
      {r.baseBuilds === false ? <Text style={meta(c)}>{t("The check fails on the base branch too, so a piece that fails says little.")}</Text> : null}
      {r.command ? <Text style={meta(c)}>{t("Ran {command} for each piece", { command: r.command })}</Text> : null}
    </View>
  );
}

export function StackCard({ c, cwd, hostId }: { c: Colors; cwd: string; hostId: string }) {
  const t = useT();
  const toast = useToast();
  const state = useRpc(stackState);
  const check = useRpc(stackCheck);
  const stop = useRpc(stackStop);
  const make = useRpc(stackMake);
  const [opened, setOpened] = useState<Record<number, boolean>>({});
  const [starting, setStarting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [making, setMaking] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const q = useQuery({
    queryKey: ["faro-stack", hostId, cwd],
    queryFn: () => state({ cwd }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    // While a check is under way, look every couple of seconds; otherwise a slow look is enough.
    refetchInterval: (query) => (query.state.data?.job ? 2000 : 30_000),
    retry: false,
  });
  // Quiet: no loading state, no error, nothing when the branch isn't big, isn't on a branch or can't be split.
  const data = q.data;
  if (!data || !data.enabled) return null;
  const note = { color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS } as const;
  const wrap = { gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, c.accent) } as const;
  const k = neutral(isLight(c.surface0));

  if (data.status === "toobig") {
    return (
      <View style={wrap}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
          <View style={{ paddingTop: 1 }}>
            <Icon name="Layers" size={15} color={c.foregroundMuted} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{t("Split into a stack")}</Text>
            <Text style={note}>{t(stackWhy.tooBig, { n: data.files })}</Text>
          </View>
        </View>
      </View>
    );
  }
  if (data.status === "whole") {
    // A branch that touches many files but few lines needs no stack; one that can't be split says why.
    if (!data.why || data.why === stackWhy.fits) return null;
    return (
      <View style={wrap}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
          <View style={{ paddingTop: 1 }}>
            <Icon name="Layers" size={15} color={c.foregroundMuted} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{t("Split into a stack")}</Text>
            <Text style={note}>{t(data.why)}</Text>
          </View>
        </View>
      </View>
    );
  }
  if (data.status !== "stack" || !data.pieces.length) return null;

  const pieces = data.pieces;
  const job = data.job;
  const result = data.result;
  const most = Math.max(1, ...pieces.map((p) => p.lines));
  const verdicts = new Map<number, { verdict: Verdict; tail: string }>();
  for (const r of result?.results ?? []) verdicts.set(r.n, { verdict: r.verdict, tail: r.tail });
  // A run under way shows each piece as it finishes.
  for (const r of job?.done ?? []) verdicts.set(r.n, { verdict: r.verdict, tail: r.tail });
  const taken = pieces.filter((p) => p.exists);
  const allMade = taken.length === pieces.length;
  const command = data.check.command;

  const begin = async () => {
    if (starting || job) return;
    setStarting(true);
    try {
      const r = await check({ cwd });
      toast[r.ok ? "show" : "error"](t(r.message));
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (alive.current) setStarting(false);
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

  const confirm = async () => {
    if (making || !data.head) return;
    setMaking(true);
    try {
      const r = await make({ cwd, head: data.head, names: pieces.map((p) => p.name) });
      toast[r.ok ? "show" : "error"](t(r.message, r.vars));
      if (alive.current) setConfirming(false);
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (alive.current) setMaking(false);
    }
  };

  const summary = data.fromCommits
    ? t("Your commits already split it: {n} commits, each one reviewable alone and each one building on the one before.", { n: pieces.length })
    : t("This branch changes {lines} lines in {files} files. As {n} small branches it is easier to review: each one stands alone and builds on the one before.", { lines: data.lines, files: data.files, n: pieces.length });

  return (
    <View style={wrap}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="Layers" size={15} color={c.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{t("Split into a stack")}</Text>
          <Text style={note}>{summary}</Text>
        </View>
      </View>

      {data.why ? <Text style={meta(c)}>{t(data.why)}</Text> : null}
      {data.uncommitted > 0 ? (
        <Text style={meta(c)}>{data.uncommitted === 1 ? t("1 uncommitted file is left out. Commit it first to include it.") : t("{n} uncommitted files are left out. Commit them first to include them.", { n: data.uncommitted })}</Text>
      ) : null}

      <View style={{ gap: 12 }}>
        {pieces.map((p) => (
          <PieceRow
            key={p.n}
            c={c}
            t={t}
            p={p}
            share={Math.max(0.04, p.lines / most)}
            open={!!opened[p.n]}
            verdict={verdicts.get(p.n)?.verdict ?? null}
            tail={verdicts.get(p.n)?.tail ?? ""}
            onToggle={() => setOpened((cur) => ({ ...cur, [p.n]: !cur[p.n] }))}
          />
        ))}
      </View>

      <View style={{ gap: 7 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button
            c={c}
            size="xs"
            variant="secondary"
            icon="ListChecks"
            label={t("Check each piece")}
            busy={starting || !!job}
            disabled={!command || starting || !!job}
            onPress={() => void begin()}
            accessibilityLabel={command ? t("Check each piece: run {command} once for each piece, in throwaway copies; nothing in your folder changes", { command }) : t("Check each piece")}
          />
          {!allMade ? (
            <Button
              c={c}
              size="xs"
              variant="primary"
              icon="GitBranchPlus"
              label={t("Make the branches")}
              disabled={confirming || making || taken.length > 0}
              onPress={() => setConfirming(true)}
              accessibilityLabel={t("Make the branches: list the {n} branch names to confirm first", { n: pieces.length })}
            />
          ) : null}
        </View>
        {command ? (
          <Text style={meta(c)}>{t("Check each piece runs {command} in a copy of the base with the pieces up to that one laid over it, only when you tap. Each run may take up to 5 minutes. Nothing is pushed or sent, and your files aren't touched.", { command })}</Text>
        ) : data.check.why ? (
          <Text style={meta(c)}>{t(data.check.why)}</Text>
        ) : null}
      </View>

      {job ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
          <Icon name="LoaderCircle" size={13} color={c.accent} />
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {job.stopping ? t("Stopping…") : stepText(t, job.step)}
          </Text>
          <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
          <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the check is stopped and the copy is removed")} />
        </View>
      ) : null}
      {data.error && !job ? <Text style={{ ...meta(c), color: c.statusWarning }}>{t(data.error)}</Text> : null}
      {result && !job ? <Found c={c} t={t} r={result} total={pieces.length} /> : null}

      {confirming && !allMade ? (
        <View style={{ gap: 8, padding: 10, borderRadius: 9, backgroundColor: k.well, ...ring(k.line2) }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{t("Make these {n} branches?", { n: pieces.length })}</Text>
          <View style={{ gap: 3 }}>
            {pieces.map((p) => (
              <Text key={p.n} selectable style={{ color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: MONO }}>
                {p.name}
              </Text>
            ))}
          </View>
          <Text style={meta(c)}>{t("One commit each, the first on top of where your branch forked and each of the others on the one before. They are local branches: Faro never pushes, never touches your files, index or HEAD, and never overwrites a branch.")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button c={c} size="xs" variant="primary" icon="Check" label={t("Make {n} branches", { n: pieces.length })} busy={making} disabled={making} onPress={() => void confirm()} accessibilityLabel={t("Confirm: make the {n} branches listed", { n: pieces.length })} />
            <Button c={c} size="xs" variant="ghost" label={t("Cancel")} disabled={making} onPress={() => setConfirming(false)} />
          </View>
        </View>
      ) : null}

      {taken.length > 0 && !allMade ? (
        <Text style={{ ...meta(c), color: c.statusWarning }}>{t("Some of these branches exist already: {names}. Faro never overwrites a branch, so it can't make the stack until they are renamed or removed.", { names: taken.map((p) => p.name).join(", ") })}</Text>
      ) : null}

      {allMade ? (
        <View style={{ gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Icon name="CircleCheck" size={14} color={c.statusSuccess} />
            <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 17, fontFamily: SANS }}>{t("The branches are made")}</Text>
          </View>
          {pieces.map((p) => (
            <Text key={p.n} selectable style={{ color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: MONO }}>
              {`${p.n}. ${p.name}`}
            </Text>
          ))}
          <Text style={note}>{t(stackWhy.nopush)}</Text>
        </View>
      ) : null}
    </View>
  );
}

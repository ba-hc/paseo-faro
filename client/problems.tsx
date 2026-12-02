/**
 * "New problems" (Faro 1.16), for the Overview panel's Checks tab: was it already broken? The repo's
 * own type checker and linters run on the old code and on your files as they are now, each in a
 * throwaway copy, and what they report is split into new (this change introduced it), fixed and
 * already there. Before a run the tools Faro would run are shown with where each was found; the
 * result says "3 new problems · 2 fixed · 41 already there" and lists the new ones by file, with
 * Tell the agent. Nothing runs until you tap Compare and nothing is sent anywhere; a run is polled
 * every couple of seconds with the step, the time it has taken and a Stop that ends it at once.
 *
 * `<ProblemsSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} />`
 * goes right after `<CoverageSection … />` on the Checks tab.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { problemsPieces, problemsTitle, problemsWhy, sideWords, skipWords, type ProblemsVerdict } from "../shared/problems";
import { problemsRun, problemsState, problemsStop, problemsTell, type ProblemsItem, type ProblemsResult } from "../shared/problems-contracts";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { MONO, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { Button, Elapsed, Label, LinkButton, Segmented, Tag, ring, soft } from "./ui";

/** Files that show before "Show all". */
const FILES_SHOWN = 8;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Green only when every tool was compared and nothing is new; amber for new problems and for what couldn't be compared. */
function verdictTone(c: Colors, v: ProblemsVerdict): string {
  if (v === "clean") return c.statusSuccess;
  return c.statusWarning;
}

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string; n: number; of: number; label: string }): string {
  const which = step.label && step.of > 0 ? ` · ${step.label} (${step.n}/${step.of})` : "";
  switch (step.code) {
    case "run-old":
      return `${t("Running the checks on the old code")}${which}`;
    case "copy-new":
      return t("Making a copy of your files");
    case "run-new":
      return `${t("Running the checks on your files")}${which}`;
    case "read":
      return t("Comparing what they reported");
    default:
      return t("Making a copy of the old code");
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

/** The problems of a list, one group for each file in the order they come. */
function byFile(items: readonly ProblemsItem[]): Array<{ path: string; items: ProblemsItem[] }> {
  const groups: Array<{ path: string; items: ProblemsItem[] }> = [];
  const at = new Map<string, { path: string; items: ProblemsItem[] }>();
  for (const p of items) {
    let g = at.get(p.path);
    if (!g) {
      g = { path: p.path, items: [] };
      at.set(p.path, g);
      groups.push(g);
    }
    g.items.push(p);
  }
  return groups;
}

/** One file and the problems in it: `path:line` for each, with the tool's code and what it said. */
function FileGroup({ c, t, g }: { c: Colors; t: Translate; g: { path: string; items: ProblemsItem[] } }) {
  return (
    <View style={{ gap: 3 }}>
      <Text selectable style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
        {g.path}
      </Text>
      {g.items.map((p, i) => (
        <View key={`${p.line}:${p.col ?? 0}:${i}`} accessible accessibilityLabel={t("{path} line {line}: {message}", { path: g.path, line: p.line, message: p.message })} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
          <Text style={{ minWidth: 34, color: p.severity === "error" ? c.statusDanger : p.severity === "warning" ? c.statusWarning : c.foregroundMuted, fontSize: 11.5, lineHeight: 17, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{`:${p.line}`}</Text>
          <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 17, fontFamily: SANS }}>
            {p.code ? <Text style={{ color: c.foregroundMuted, fontFamily: MONO }}>{`${p.code}  `}</Text> : null}
            {p.message}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A tool that couldn't run on a side, and why. */
function Failed({ c, t, tool }: { c: Colors; t: Translate; tool: ProblemsResult["tools"][number] }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
        <Text style={{ fontWeight: "600" }}>{tool.label}</Text>
        {` — ${tool.side ? t(sideWords[tool.side]) : ""} ${t(tool.why)}`}
      </Text>
      <Well c={c} text={tool.tail} />
    </View>
  );
}

/** The result of a run: the verdict in words, the three counts, the new problems by file, the fixed ones folded, and what to tell the agent. */
export function ProblemsView({ c, d, cwd, agentId }: { c: Colors; d: ProblemsResult; cwd: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(problemsTell);
  const k = neutral(isLight(c.surface0));
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [all, setAll] = useState(false);
  const [showFixed, setShowFixed] = useState(false);
  const tone = verdictTone(c, d.verdict);
  const title = problemsTitle(d);
  // "3 new problems · 2 fixed · 41 already there": nothing is said of fixed ones when none were, and nothing of counts when a tool could not be compared.
  const summary =
    d.verdict === "unknown"
      ? t(title.key)
      : [t(title.key, title.vars), d.fixedTotal > 0 ? t(problemsPieces.fixed, { n: d.fixedTotal }) : "", t(problemsPieces.kept, { n: d.kept })].filter(Boolean).join(" · ");
  const groups = byFile(d.fresh);
  const shown = all ? groups : groups.slice(0, FILES_SHOWN);
  const cut = d.freshTotal - d.fresh.length;
  const fixedGroups = byFile(d.fixed);
  const failed = d.tools.filter((x) => x.status === "failed");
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
          <Icon name={d.verdict === "clean" ? "ShieldCheck" : d.verdict === "new" ? "TriangleAlert" : "ShieldQuestion"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{summary}</Text>
          <Text style={meta(c)}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {failed.map((x) => (
        <Failed key={x.id} c={c} t={t} tool={x} />
      ))}
      {groups.length ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("New in this change")}</Text>
          <View style={{ gap: 10, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
            {shown.map((g) => (
              <FileGroup key={g.path} c={c} t={t} g={g} />
            ))}
            {cut > 0 ? <Text style={meta(c)}>{t("and {n} more", { n: cut })}</Text> : null}
          </View>
          {groups.length > FILES_SHOWN ? (
            <View style={{ alignSelf: "flex-start" }}>
              <LinkButton c={c} label={all ? t("Show fewer") : t("Show all ({n})", { n: groups.length })} onPress={() => setAll((v) => !v)} />
            </View>
          ) : null}
        </View>
      ) : null}
      {d.fixedTotal > 0 ? (
        <View style={{ gap: 4 }}>
          <View style={{ alignSelf: "flex-start" }}>
            <LinkButton c={c} label={showFixed ? t("Hide the fixed ones") : t("Show the fixed ones ({n})", { n: d.fixedTotal })} onPress={() => setShowFixed((v) => !v)} />
          </View>
          {showFixed ? (
            <View style={{ gap: 10, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
              {fixedGroups.map((g) => (
                <FileGroup key={g.path} c={c} t={t} g={g} />
              ))}
              {d.fixedTotal > d.fixed.length ? <Text style={meta(c)}>{t("and {n} more", { n: d.fixedTotal - d.fixed.length })}</Text> : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {d.base ? (
        <Text style={meta(c)}>
          {d.scope === "turn" && d.turn ? t("Compared with before turn {n}", { n: d.turn }) : t("Compared with where the branch forked")}
          {` · ${d.base}`}
          {d.secs > 0 ? ` · ${t("Took {s} s", { s: d.secs })}` : ""}
        </Text>
      ) : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={t("Tell the agent: ask for the new problems to be fixed")} />
          <Text style={{ flex: 1, minWidth: 140, ...meta(c) }}>{t("Asks for the new problems to be fixed and leaves the old ones alone. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── The Checks tab ─────────────────────────────────────────────────────────────────────────────

export function ProblemsSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const state = useRpc(problemsState);
  const run = useRpc(problemsRun);
  const stop = useRpc(problemsStop);
  const [picked, setPicked] = useState<"turn" | "branch" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const q = useQuery({
    queryKey: ["faro-problems", hostId, workspaceId, cwd, agentId ?? ""],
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
  const tools = d?.tools ?? [];
  const recompiles = tools.some((x) => x.recompiles);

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
  const title = result ? problemsTitle(result) : null;
  const tag = result && title ? <Tag c={c} tone={verdictTone(c, result.verdict)} label={t(title.key, title.vars)} /> : undefined;

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} small trailing={tag}>
        {t("New problems")}
      </Label>
      <Text style={note(c)}>{t("Runs the repo's own type checker and linters on the old code and on your files as they are now, each in a throwaway copy, and shows which problems the change added, which it fixed and which were already there. Nothing runs until you tap Compare, and nothing is sent anywhere.")}</Text>
      {tools.length ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("Runs:")}</Text>
          {tools.map((x) => (
            <View key={x.id} style={{ gap: 2 }}>
              <Well c={c} text={x.command} prompt />
              <Text style={meta(c)}>
                {`${x.label} · ${t("Found in {source}", { source: x.source })}`}
                {x.files ? ` · ${t("on the changed files only")}` : ""}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <>
          <Text style={note(c)}>{t(d.why ?? problemsWhy.noTools)}</Text>
          {d.why === problemsWhy.noTools ? (
            <>
              <Text style={meta(c)}>{t("Faro looks for tsconfig.json, an ESLint config, ruff, mypy, a pyright config, go.mod and Cargo.toml in the repo's own files, and never installs anything. To use your own commands, trust a config with this in it:")}</Text>
              <Well c={c} text={'{ "problems": ["npx --no-install tsc --noEmit --pretty false"] }'} />
            </>
          ) : null}
        </>
      )}
      {d.skipped.map((x) => (
        <Text key={x.label} style={meta(c)}>
          {t(skipWords[x.why], { name: x.label })}
        </Text>
      ))}
      {recompiles ? <Text style={meta(c)}>{t("cargo check builds the project again in each copy, so it takes a while.")}</Text> : null}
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
          icon="GitCompare"
          label={t("Compare")}
          busy={busy || !!job}
          disabled={!tools.length || !!job || busy}
          onPress={() => void compare()}
          accessibilityLabel={t("Compare: run the checks once on the old code and once on your files, in throwaway copies; nothing in your folder changes")}
        />
      </View>
      <Text style={meta(c)}>{scope === "turn" ? t("It compares with the code from before the last turn.") : t("It compares with the code from where the branch forked.")}</Text>
      <Text style={meta(c)}>{t("Each check runs on both copies: 3 minutes at most for each, 15 in all. Nothing is pushed or sent, and your files aren't touched.")}</Text>
      {job ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
          <Icon name="LoaderCircle" size={13} color={c.accent} />
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {job.stopping ? t("Stopping…") : stepText(t, job.step)}
          </Text>
          <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
          <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the copies are removed")} />
        </View>
      ) : null}
      {result ? <ProblemsView c={c} d={result} cwd={cwd} agentId={agentId} /> : null}
    </View>
  );
}

/**
 * The plan card with two views, a critic before Auto-Run, building in parallel and splitting into
 * PRs. `PlanCardV2` is a drop-in for the plan card in `timeline.tsx` (same data, same look, plus
 * what is below): the lead swaps `PlanCard` for it in `addTimeline`. `CriticPanel` is the critic's
 * notes and the Auto-Run gate, for any surface that knows a folder (the plan card, the panel's
 * Auto-Run section).
 *
 * "In parallel" and the critic read `.faro/plan.md`, where a step can say what it needs; a
 * provider's own todo list has no dependencies, so only a plan that has them gets the toggle.
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { CWD_META, planCard } from "../shared/contracts";
import { buildInParallel, criticAction, prSplitCard, readPlanView, splitPrs } from "../shared/contract-rpc";
import { ModelTag } from "./contract";
import { useT } from "./i18n";
import { Chevron, Collapse } from "./motion";
import { MONO, R, SANS, T, alpha, isLight, inkOn, neutral, type Colors, type Hover } from "./tokens";
import { Button, Card, CardFoot, CardHeader, IconButton, PixelLoader, Progress, PulseDot, Segmented, Tag, dataAttr, dataMark, edge, ring, useEase, useReducedMotion } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const WEB = Platform.OS === "web";

type View2 = z.output<typeof readPlanView.output>;
type Critic = View2["critic"];
type Step = View2["steps"][number];

/** The plan's numbers, as the plan card always counted them. */
export function planNumbers(items: ReadonlyArray<{ status: "pending" | "in_progress" | "completed" }>): { done: number; total: number; finished: boolean; now: number } {
  const done = items.filter((i) => i.status === "completed").length;
  return { done, total: items.length, finished: items.length > 0 && done === items.length, now: items.findIndex((i) => i.status === "in_progress") };
}

/** Reads the plan's waves, notes and build for a folder, again while a critic or a build is running. */
export function usePlanView(cwd: string | null) {
  const read = useRpc(readPlanView);
  const [view, setView] = useState<View2 | null>(null);
  /** The newest read wins: a slow read for the previous folder must not overwrite this one. */
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!cwd) return null;
    const mine = ++seq.current;
    try {
      const v = await read({ cwd });
      if (mine === seq.current) setView(v);
      return v;
    } catch {
      return null;
    }
  }, [cwd, read]);
  useEffect(() => {
    // A folder change starts from nothing: never show the previous folder's plan under this one.
    setView(null);
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const busy = view?.critic.state === "running" || view?.build.state === "running";
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [busy, load]);
  return { view, reload: load };
}

// ── The critic ────────────────────────────────────────────────────────────────────────────────

const NOTE_ICON = { risk: "TriangleAlert", gap: "Puzzle", ok: "CircleCheck" } as const;

/**
 * The critic's notes: risk, gap or ok, each with Apply (or Add step) and Ignore, "How it got
 * there", and the gate when Auto-Run waits on a risk. Asks the daemon for the notes of this folder.
 */
export function CriticPanel({ c, cwd, workspaceId, critic, onChange }: { c: Colors; cwd: string; workspaceId: string | null; critic: Critic; onChange: () => void }) {
  const t = useT();
  const toast = useToast();
  const act = useRpc(criticAction);
  const k = neutral(isLight(c.surface0));
  const [busy, setBusy] = useState<string | null>(null);
  const [why, setWhy] = useState(false);
  const run = async (key: string, input: Parameters<typeof act>[0]) => {
    if (busy) return;
    setBusy(key);
    try {
      await act(input);
      onChange();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  if (critic.state === "none") return null;
  if (critic.state === "running") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 10, borderRadius: 12, backgroundColor: k.well, ...ring(k.line2) }}>
        <Icon name="Search" size={15} color={c.accent} />
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Critic")}</Text>
        <Text ref={WEB ? dataMark("data-faro-shimmer", true) : undefined} style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
          {t("Another vendor is reading the plan before it runs…")}
        </Text>
        <PixelLoader color={c.accent} size={2} />
      </View>
    );
  }
  if (critic.state === "failed") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 10, borderRadius: 12, backgroundColor: k.well, ...ring(k.line2) }}>
        <Icon name="Search" size={15} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{t("The critic couldn't read the plan: {why}", { why: critic.message ?? "" })}</Text>
        <IconButton c={c} icon="RefreshCw" size={24} label={t("Read it again")} onPress={() => void run("again", { cwd, ...(workspaceId ? { workspaceId } : {}), action: "run" })} />
      </View>
    );
  }
  const open = critic.notes.filter((n) => n.k !== "ok" && !n.a);
  const risks = open.filter((n) => n.k === "risk").length;
  const gaps = open.filter((n) => n.k === "gap").length;
  const summary = [risks ? t("{n} risk", { n: risks }) : "", gaps ? t("{n} gap", { n: gaps }) : ""].filter(Boolean).join(" · ");
  return (
    <View style={{ borderRadius: 12, paddingTop: 8, paddingHorizontal: 10, paddingBottom: 6, backgroundColor: k.well, ...(critic.gate && risks ? ring(c.statusWarning, 1.5) : ring(k.line2)) }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, minHeight: 28 }}>
        <Icon name="Search" size={15} color={c.accent} />
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Critic")}</Text>
        {critic.who ? (
          <>
            <ModelTag c={c} label={critic.who} />
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("{who} read the plan", { who: critic.who })}</Text>
          </>
        ) : null}
        <Tag c={c} tone={c.accent} label={t("another vendor")} />
        <View style={{ flex: 1 }} />
        {open.length ? <Tag c={c} tone={c.statusWarning} label={summary} /> : <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("All set")} />}
        <IconButton c={c} icon="RefreshCw" size={24} label={t("Read it again")} busy={busy === "again"} onPress={() => void run("again", { cwd, ...(workspaceId ? { workspaceId } : {}), action: "run" })} />
      </View>
      {critic.notes.map((n, i) => {
        const tone = n.k === "risk" ? c.statusDanger : n.k === "gap" ? c.statusWarning : c.statusSuccess;
        return (
          <View key={`${i}:${n.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 7, borderTopWidth: 1, borderTopColor: k.line2, opacity: n.a ? 0.62 : 1 }}>
            <View style={{ paddingTop: 1 }}>
              <Icon name={NOTE_ICON[n.k]} size={15} color={tone} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>{n.text}</Text>
              {n.fix ? (
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5, marginTop: 3 }}>
                  <Icon name="ArrowRight" size={12} color={c.foregroundMuted} />
                  <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
                    {n.a === 1 ? <Text style={{ color: c.statusSuccess, fontWeight: "600" }}>{t("Applied")}: </Text> : n.a === 2 ? <Text style={{ fontWeight: "600" }}>{t("Ignored")}: </Text> : null}
                    {n.fix}
                  </Text>
                </View>
              ) : null}
            </View>
            {n.fix && !n.a ? (
              <View style={{ flexDirection: "row", gap: 4, flexShrink: 0 }}>
                <Button c={c} size="xs" variant="secondary" label={n.add ? t("Add step") : t("Apply")} busy={busy === `a${i}`} onPress={() => void run(`a${i}`, { cwd, action: "apply", index: i })} />
                <Button c={c} size="xs" variant="ghost" label={t("Ignore")} busy={busy === `i${i}`} onPress={() => void run(`i${i}`, { cwd, action: "ignore", index: i })} />
              </View>
            ) : n.k !== "ok" && !n.a ? (
              <Button c={c} size="xs" variant="ghost" label={t("Ignore")} onPress={() => void run(`i${i}`, { cwd, action: "ignore", index: i })} />
            ) : null}
          </View>
        );
      })}
      {critic.why.length ? (
        <View style={{ borderTopWidth: 1, borderTopColor: k.line2, paddingTop: 4 }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: why }} aria-expanded={why} onPress={() => setWhy((v) => !v)} hitSlop={6} style={{ alignSelf: "flex-start" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 24 }}>
              <Chevron open={why} color={c.foregroundMuted} size={11} from={-90} to={0} />
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("How it got there")}</Text>
            </View>
          </Pressable>
          <Collapse open={why}>
            <View style={{ paddingLeft: 12, paddingTop: 2, paddingBottom: 6, gap: 6, borderLeftWidth: 2, borderLeftColor: k.line, marginLeft: 4 }}>
              {critic.why.map((p, i) => (
                <Text key={i} selectable style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18, fontFamily: SANS }}>{p}</Text>
              ))}
            </View>
          </Collapse>
        </View>
      ) : null}
      {critic.gate && risks && workspaceId ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 4, paddingVertical: 7, paddingHorizontal: 8, borderRadius: 9, backgroundColor: alpha(c.statusWarning, 0.12) }}>
          <Icon name="Hand" size={14} color={c.statusWarning} />
          <Text style={{ flex: 1, color: c.statusWarning, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{risks === 1 ? t("Auto-Run waits: 1 risk is still open.") : t("Auto-Run waits: {n} risks are still open.", { n: risks })}</Text>
          <Button c={c} size="xs" variant="primary" label={t("Apply and run")} busy={busy === "fix"} onPress={() => void run("fix", { cwd, workspaceId, action: "gate-fix" })} />
          <Button c={c} size="xs" variant="ghost" label={t("Run as is")} busy={busy === "asis"} onPress={() => void run("asis", { cwd, workspaceId, action: "gate-as-is" })} />
        </View>
      ) : null}
    </View>
  );
}

// ── Waves ─────────────────────────────────────────────────────────────────────────────────────

function Waves({ c, view }: { c: Colors; view: View2 }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const steps = view.steps;
  const top = Math.max(1, ...steps.map((s) => s.wave));
  const running = view.build.state === "running" || view.build.state === "done";
  const sum = view.summary;
  const cur = running ? Math.min(...steps.filter((s) => (view.build.progress[s.index] ?? 0) < 1).map((s) => s.wave), top + 1) : 0;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {Array.from({ length: top }, (_, w) => {
          const inWave = steps.filter((s) => s.wave === w + 1);
          const state = running ? (w + 1 < cur ? "past" : w + 1 === cur ? "now" : "next") : "";
          return (
            <View key={w} style={{ flexGrow: 1, flexBasis: 150, minWidth: 0, gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 24 }}>
                <View style={{ width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: state === "past" ? c.statusSuccess : state === "next" ? k.well : c.foreground, ...(state === "next" ? ring(k.line) : null) }}>
                  <Text style={{ color: state === "next" ? c.foregroundMuted : c.surface0, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{w + 1}</Text>
                </View>
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>
                  {t("Wave {n}", { n: w + 1 })}
                  {w ? ` · ${t("after {n}", { n: w })}` : ` · ${t("starts now")}`}
                  {inWave.length > 1 ? ` · ${t("{n} at once", { n: inWave.length })}` : ""}
                </Text>
              </View>
              {inWave.map((s) => (
                <WaveStep key={s.index} c={c} step={s} progress={view.build.progress} live={running} />
              ))}
            </View>
          );
        })}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name="Split" size={14} color={c.accent} />
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
          {sum.saved !== null && sum.parallel !== null && sum.serial !== null
            ? t("{n} agents at most · about {par} min instead of {ser} · each in its own worktree, no two on the same file", { n: sum.widest, par: sum.parallel, ser: sum.serial })
            : t("{n} agents at most · each in its own worktree, no two on the same file", { n: sum.widest })}
        </Text>
      </View>
    </View>
  );
}

function WaveStep({ c, step, progress, live }: { c: Colors; step: Step; progress: readonly number[]; live: boolean }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const p = progress[step.index] ?? 0;
  const done = live && p >= 1;
  // A step waits while any step it needs is not finished.
  const blocked = live && !done && step.needs.some((d) => (progress[d] ?? 0) < 1);
  const run = live && !done && !blocked && p > 0;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 9, borderRadius: 11, backgroundColor: k.raised, opacity: blocked ? 0.55 : 1, ...ring(run ? alpha(c.accent, 0.4) : k.line2) }}>
      <View style={{ width: 18, height: 18, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: done ? c.statusSuccess : k.well, ...(done ? null : ring(k.line2)) }}>
        {done ? <Icon name="Check" size={10} color="#FFFFFF" /> : <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{step.index + 1}</Text>}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", lineHeight: 17, fontFamily: SANS }}>{step.text}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginTop: 3 }}>
          {step.files.length ? <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10.5, fontFamily: MONO, flexShrink: 1, minWidth: 0 }}>{step.files.join(" ")}</Text> : null}
          {step.needs.length ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <Icon name={blocked ? "Lock" : "Link"} size={10} color={c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{t("needs {n}", { n: step.needs.map((d) => d + 1).join(", ") })}</Text>
            </View>
          ) : null}
          {step.edited ? <Tag c={c} tone={c.accent} icon="Search" label={step.edited === "add" ? t("added by the critic") : t("changed by the critic")} /> : null}
        </View>
        {live ? (
          <View style={{ marginTop: 7 }}>
            <Progress c={c} value={p} color={done ? c.statusSuccess : c.accent} />
          </View>
        ) : null}
      </View>
      {step.owner ? (
        <View accessibilityLabel={step.owner} style={{ paddingTop: 1 }}>
          <ModelTag c={c} label={step.owner} />
        </View>
      ) : null}
    </View>
  );
}

// ── The plan card ─────────────────────────────────────────────────────────────────────────────

/**
 * The agent's plan: live while it works, folded when done, with In order / In parallel when the
 * plan says what each step needs, a critic, and "Build in parallel" (on only with the setting, and
 * only from your tap).
 */
export function PlanCardV2({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof planCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const reduce = useReducedMotion();
  const items = item.data.items;
  const { done, total, finished, now } = planNumbers(items);
  const agent = useAgent(agentId, (a) => ({ running: a.status === "running", cwd: ((a.metadata as Record<string, unknown>)[CWD_META] as string | undefined) ?? a.cwd ?? null, ws: a.workspaceId ?? null }), (x, y) => x === y || (!!x && !!y && x.running === y.running && x.cwd === y.cwd && x.ws === y.ws));
  const live = !!agent?.running && !finished;
  const cwd = agent?.cwd ?? null;
  const { view, reload } = usePlanView(cwd);
  const light = isLight(c.surface0);
  const k = neutral(light);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"seq" | "par">("seq");
  const [busy, setBusy] = useState<string | null>(null);
  const build = useRpc(buildInParallel);
  const critic = useRpc(criticAction);
  const ease = useEase("background-color", 120);
  const parallel = !!view && view.hasDeps;
  const showPar = parallel && mode === "par";
  // Once a build runs, the waves are what you want to watch.
  useEffect(() => {
    if (view?.build.state === "running") setMode("par");
  }, [view?.build.state]);
  const act = async (key: string, job: () => Promise<{ message?: string } | unknown>, ok?: string) => {
    setBusy(key);
    try {
      await job();
      if (ok) toast.show(ok);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const header = (hovered: boolean) => (
    <CardHeader
      c={c}
      icon={finished ? "CircleCheck" : "ListChecks"}
      iconColor={finished ? c.statusSuccess : live ? c.accent : c.foregroundMuted}
      title={t("Plan")}
      sub={t("{n} of {total}", { n: done, total })}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {parallel && !finished ? (
            <Segmented
              c={c}
              stretch={false}
              label={t("Plan view")}
              value={mode}
              options={[
                { key: "seq" as const, label: t("In order") },
                { key: "par" as const, label: t("In parallel") },
              ]}
              onChange={setMode}
            />
          ) : null}
          {finished ? <Chevron open={open} color={hovered ? c.foreground : c.foregroundMuted} size={13} /> : null}
        </View>
      }
    />
  );
  const steps = (
    <View style={{ paddingHorizontal: 14, paddingBottom: 12 }}>
      {showPar && view ? (
        <Waves c={c} view={view} />
      ) : (
        <>
          {items.map((entry, i) => {
            const isDone = entry.status === "completed";
            const active = i === now;
            return (
              <View key={`${i}:${entry.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 4 }}>
                <View style={{ width: 15, height: 15, marginTop: 2, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: isDone ? c.statusSuccess : "transparent", ...(isDone ? null : ring(active ? c.accent : alpha(c.foreground, light ? 0.2 : 0.26), 1.5)) }}>
                  {isDone ? <Icon name="Check" size={10} color={inkOn(c.statusSuccess)} /> : active ? <PulseDot color={c.accent} size={5} /> : null}
                </View>
                <Text
                  ref={WEB ? dataMark("data-faro-shimmer", live && active && !reduce) : undefined}
                  style={{ flex: 1, color: isDone ? c.foregroundMuted : active ? c.foreground : alpha(c.foreground, 0.78), fontSize: T.small, lineHeight: 19, fontFamily: SANS, textDecorationLine: isDone ? "line-through" : "none", textDecorationColor: k.line }}
                >
                  {entry.text}
                </Text>
              </View>
            );
          })}
          <View style={{ marginTop: 8 }}>
            <Progress c={c} value={total ? done / total : 0} color={finished ? c.statusSuccess : c.accent} />
          </View>
        </>
      )}
      {view && view.critic.state !== "none" && cwd ? (
        <View style={{ marginTop: 12 }}>
          <CriticPanel c={c} cwd={cwd} workspaceId={agent?.ws ?? null} critic={view.critic} onChange={() => void reload()} />
        </View>
      ) : null}
      {view?.build.message && view.build.state !== "none" ? (
        <Text style={{ color: view.build.state === "failed" ? c.statusDanger : c.foregroundMuted, fontSize: 12, lineHeight: 17, marginTop: 8, fontFamily: SANS }}>{view.build.message}</Text>
      ) : null}
    </View>
  );
  const canBuild = !!view && view.hasDeps && view.parallelCap >= 2 && view.build.state !== "running" && view.build.state !== "done" && !finished && !!agent?.ws && !!cwd;
  const canCritic = !!view && view.steps.length > 0 && view.critic.state !== "running" && !!cwd && !finished;
  const footer =
    cwd && view && (canBuild || canCritic || view.build.state === "running") ? (
      <CardFoot c={c}>
        {canCritic && view.critic.state === "none" ? <Button c={c} size="sm" variant="secondary" icon="Search" label={t("Run the critic")} accessibilityLabel={t("Have a model from another vendor read the plan")} busy={busy === "critic"} onPress={() => void act("critic", () => critic({ cwd, ...(agent?.ws ? { workspaceId: agent.ws } : {}), action: "run" }))} /> : null}
        {canBuild ? <Button c={c} size="sm" variant="secondary" icon="Split" label={t("Build in parallel")} accessibilityLabel={t("Build the plan in parallel, each step in its own worktree")} busy={busy === "build"} onPress={() => void act("build", () => build({ cwd, workspaceId: agent!.ws!, ...(agentId ? { agentId } : {}), action: "start" }), t("Building. Each step has its own worktree."))} /> : null}
        {view.build.state === "running" ? <Button c={c} size="sm" variant="ghost" label={t("Stop after this batch")} busy={busy === "stop"} onPress={() => void act("stop", () => build({ cwd, workspaceId: agent?.ws ?? "", action: "stop" }))} /> : null}
        <View style={{ flex: 1 }} />
      </CardFoot>
    ) : null;
  const beam = live && WEB && !reduce;
  const flush = live && !beam ? { borderRadius: R.card - 1, ...edge("none"), borderWidth: 0, shadowOpacity: 0, elevation: 0 } : undefined;
  const card = (
    <Card c={c} padded={false} style={flush}>
      {finished ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} accessibilityLabel={open ? t("Hide steps") : t("Plan, all {total} steps done. Show steps", { total })} onPress={() => setOpen((v) => !v)} style={(s) => [{ backgroundColor: (s as Hover).hovered ? k.hover : "transparent" }, ease]}>
          {(s) => header(!!(s as Hover).hovered)}
        </Pressable>
      ) : (
        header(false)
      )}
      <Collapse open={!finished || open}>{steps}</Collapse>
      {!finished ? footer : null}
    </Card>
  );
  if (!live) return <View style={[COLUMN, { paddingVertical: 6 }]}>{card}</View>;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View ref={beam ? dataAttr("data-faro-beam", "") : undefined} style={beam ? { borderRadius: R.card } : { borderRadius: R.card, padding: 1, overflow: "hidden", backgroundColor: alpha(c.accent, 0.5) }}>
        {card}
      </View>
    </View>
  );
}

// ── Split into PRs ────────────────────────────────────────────────────────────────────────────

/** A finished parallel build, split into stacked draft PRs or one. Nothing is pushed until you tap. */
export function PrSplitCard({ item, theme }: PluginTimelineItemProps<z.output<typeof prSplitCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const split = useRpc(splitPrs);
  const k = neutral(isLight(c.surface0));
  const cwd = item.data.cwd;
  const [mode, setMode] = useState<"stack" | "one">("stack");
  const [state, setState] = useState<{ parts: Awaited<ReturnType<typeof split>>["parts"]; opened: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    split({ cwd, mode, preview: true }).then(
      (r) => live && setState({ parts: r.parts, opened: r.opened }),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [cwd, mode, split]);
  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await split({ cwd, mode });
      setState({ parts: r.parts, opened: r.opened });
      toast.show(r.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const parts = state?.parts ?? [];
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false}>
        <CardHeader
          c={c}
          icon="GitPullRequest"
          iconColor={c.accent}
          title={t("Split into PRs")}
          sub={t("one per wave, so each one reviews on its own")}
          trailing={state?.opened ? <Tag c={c} tone={c.statusSuccess} icon="Check" label={parts.length === 1 ? t("One PR opened") : t("{n} drafts open", { n: parts.length })} /> : null}
        />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12 }}>
          {error ? <Text style={{ color: c.statusWarning, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{error}</Text> : null}
          {parts.length ? (
            <View style={{ borderRadius: 12, overflow: "hidden", ...ring(k.line2) }}>
              {parts.map((p, i) => (
                <View key={p.branch} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, paddingHorizontal: 12, paddingVertical: 6, borderTopWidth: i ? 1 : 0, borderTopColor: k.line2 }}>
                  <Icon name={i && mode === "stack" ? "CornerDownRight" : "GitBranch"} size={14} color={c.foregroundMuted} />
                  <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{p.number ? `#${p.number}` : `${i + 1}`}</Text>
                  <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>{p.title}</Text>
                  <Text style={{ color: c.statusSuccess, fontSize: 11.5, fontFamily: MONO }}>+{p.added}</Text>
                  <Text style={{ color: c.statusDanger, fontSize: 11.5, fontFamily: MONO }}>−{p.removed}</Text>
                  <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO, maxWidth: 110 }}>{t("into {base}", { base: p.base })}</Text>
                  {state?.opened ? <Tag c={c} label={t("Draft")} /> : null}
                </View>
              ))}
            </View>
          ) : !error ? (
            <PixelLoader color={c.foregroundMuted} size={2} />
          ) : null}
        </View>
        {state?.opened ? null : (
          <CardFoot c={c}>
            <Button c={c} size="sm" variant="primary" icon="GitPullRequest" label={mode === "one" ? t("Push and open 1 draft PR") : t("Push and open {n} draft PRs", { n: parts.length || 3 })} accessibilityLabel={t("Pushes the branches and opens draft pull requests")} busy={busy} disabled={!parts.length} onPress={() => void open()} />
            <Button c={c} size="sm" variant="ghost" label={mode === "stack" ? t("One PR instead") : t("Stacked PRs")} disabled={busy} onPress={() => setMode((m) => (m === "stack" ? "one" : "stack"))} />
            <View style={{ flex: 1 }} />
            {mode === "stack" && parts.length > 1 ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Each waits for the one below")}</Text> : null}
          </CardFoot>
        )}
      </Card>
    </View>
  );
}

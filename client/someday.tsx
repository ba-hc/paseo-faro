/**
 * Someday (Faro 1.13): small tasks you'd like done "when there's spare capacity" (write the missing
 * tests for X, tidy the README, look into that flaky test). They wait in a list on the host. With
 * "Use quota that would expire" on in Settings, a plan about to reset with plenty left takes the
 * oldest one in its own worktree, unattended, and the result lands in the morning digest like a
 * scheduled job; with it off, a task runs only when you tap Run now. Nothing here pushes.
 *
 * The list lives in `~/.paseo/faro-someday.json` on the host; this file only reads and asks it to
 * change. `SomedaySection` is the list for Mission Control; `SomedayButton` is a chip for Home.
 */
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { faroSettings } from "../shared/contracts";
import type { SomedayTask, Verdict } from "../shared/harvest";
import { harvestStatus, somedayAdd, somedayList, somedayRemove, somedayRun } from "../shared/harvest-contracts";
import { KIND_LABEL } from "../shared/router";
import { useCrewProjects } from "./crew";
import { sourceLine, verdictWords } from "./harvest-words";
import { useT } from "./i18n";
import { openAgent, openFaroSettings } from "./nav";
import { useArmedKey } from "./picker";
import { R, SANS, T, ago, alpha, folderName, isLight, neutral, type Colors, type Hover } from "./tokens";
import { Button, Chip, Enter, Tag, useEase } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ── What the daemon says ──────────────────────────────────────────────────────────────────────

/** The list, by host: what waits (the order it will be taken in) and what ran. Reads again sooner while a run is open. */
export function useSomeday(hostId: string) {
  const read = useRpc(somedayList);
  return useQuery({
    queryKey: ["faro-someday", hostId],
    queryFn: () => read({}),
    staleTime: 10_000,
    refetchInterval: (query) => ((query.state.data?.done ?? []).some((task) => !task.runs[task.runs.length - 1]?.verdict) ? 8_000 : 30_000),
    placeholderData: keepPreviousData,
    retry: 0,
  });
}

/** What the quota says now: each plan with a window about to reset, whether Faro would use it, and the caps. */
export function useHarvestStatus(hostId: string, enabled = true) {
  const read = useRpc(harvestStatus);
  return useQuery({ queryKey: ["faro-harvest", hostId], queryFn: () => read({}), enabled, staleTime: 20_000, refetchInterval: 60_000, retry: 0 });
}

// ── Looks ─────────────────────────────────────────────────────────────────────────────────────

function verdictLook(c: Colors, verdict: Verdict | undefined): { icon: string; tone: string } {
  if (!verdict) return { icon: "Hourglass", tone: c.foregroundMuted };
  if (verdict === "check passes") return { icon: "CircleCheck", tone: c.statusSuccess };
  if (verdict === "check fails" || verdict === "failed") return { icon: "CircleAlert", tone: c.statusDanger };
  if (verdict === "stopped") return { icon: "CirclePause", tone: c.statusWarning };
  return { icon: "CircleCheck", tone: c.foregroundMuted };
}

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────

type Task = SomedayTask;

/** A task that waits: its words, where, what kind, and Run now / Remove. */
function WaitingRow({ c, task, busy, armed, onRun, onArm, onRemove }: { c: Colors; task: Task; busy: boolean; armed: boolean; onRun: () => void; onArm: () => void; onRemove: () => void }) {
  const t = useT();
  return (
    <View style={{ gap: 6, paddingVertical: 8, paddingHorizontal: 8 }}>
      <Text numberOfLines={3} style={{ color: c.foreground, fontSize: 13, lineHeight: 18, fontFamily: SANS }}>
        {task.text}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <Tag c={c} icon="Folder" label={folderName(task.cwd)} />
        <Tag c={c} label={t(KIND_LABEL[task.kind])} />
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t(ago(task.addedAt))}</Text>
        <View style={{ flex: 1 }} />
        <Button c={c} size="xs" variant="secondary" icon="Play" label={t("Run now")} tip={t("Starts it now in its own worktree, on the best model your plan includes. It never pushes.")} busy={busy} disabled={busy} onPress={onRun} />
        <Button c={c} size="xs" variant="ghost" icon="Trash2" armed={armed} label={armed ? t("Tap again to remove") : t("Remove")} onPress={armed ? onRemove : onArm} />
      </View>
      {task.error ? (
        <Text numberOfLines={2} style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {task.error}
        </Text>
      ) : null}
    </View>
  );
}

/** A task that ran: what it came to, on which model and when, with a way into the agent. */
function DoneRow({ c, task, armed, onOpen, onArm, onRemove }: { c: Colors; task: Task; armed: boolean; onOpen: (agentId: string) => void; onArm: () => void; onRemove: () => void }) {
  const t = useT();
  const run = task.runs[task.runs.length - 1];
  const look = verdictLook(c, run?.verdict);
  const meta = [verdictWords(t, run?.verdict), run?.lane, run ? t(ago(run.at)) : null].filter(Boolean).join(" · ");
  return (
    <View accessible accessibilityLabel={`${task.text}: ${verdictWords(t, run?.verdict)}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, paddingVertical: 4, paddingHorizontal: 8 }}>
      <Icon name={look.icon} size={14} color={look.tone} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
          {task.text}
        </Text>
        <Text numberOfLines={1} style={{ color: look.tone === c.foregroundMuted ? c.foregroundMuted : look.tone, fontSize: 11.5, fontFamily: SANS }}>
          {meta}
        </Text>
      </View>
      {run ? <Button c={c} size="xs" variant="ghost" icon="ArrowUpRight" label={t("Open")} accessibilityLabel={t("Open {name}", { name: task.text.slice(0, 60) })} onPress={() => onOpen(run.agentId)} /> : null}
      <Button c={c} size="xs" variant="ghost" icon="Trash2" armed={armed} label={armed ? t("Tap again to remove") : undefined} accessibilityLabel={t("Remove")} onPress={armed ? onRemove : onArm} />
    </View>
  );
}

// ── Mission Control ───────────────────────────────────────────────────────────────────────────

const DONE_SHOWN = 5;

/**
 * The Someday list: a quiet header ("Someday 3", and whether spare quota is used) that opens into
 * the tasks that wait, a box to add one in a folder of a project Faro knows, and the ones that ran.
 * `open` and `draft` come from `/someday`: the list opens, and a task that couldn't be added is in the box.
 */
export function SomedaySection({ c, hostId, touch = false, cwd = null, open = false, draft: draftFrom = "" }: { c: Colors; hostId: string; touch?: boolean; cwd?: string | null; open?: boolean; draft?: string }) {
  const t = useT();
  const toast = useToast();
  const client = useQueryClient();
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color", 140);
  const settings = useSettings(faroSettings);
  const on = settings.status === "ready" ? settings.values.harvest : false;
  const list = useSomeday(hostId);
  const projects = useCrewProjects();
  const run = useRpc(somedayRun);
  const add = useRpc(somedayAdd);
  const remove = useRpc(somedayRemove);
  const removing = useArmedKey();
  const waiting = list.data?.waiting ?? [];
  const done = list.data?.done ?? [];

  const [pref, setPref] = useState(null as boolean | null);
  const expanded = pref ?? (waiting.length + done.length > 0);
  // The quota is read only while the list is open and spare quota is used: a closed header costs nothing.
  const status = useHarvestStatus(hostId, on && expanded);
  const [allDone, setAllDone] = useState(false);
  const [busy, setBusy] = useState(null as string | null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(draftFrom);
  const [picked, setPicked] = useState(null as string | null);
  useEffect(() => {
    if (open) setPref(true);
  }, [open]);
  useEffect(() => {
    if (draftFrom) setDraft(draftFrom);
  }, [draftFrom]);

  const folder = picked ?? cwd ?? projects[0]?.root ?? null;
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["faro-someday", hostId] });
    await client.invalidateQueries({ queryKey: ["faro-harvest", hostId] });
  };

  const onRun = (task: Task) => {
    if (busy) return;
    setBusy(task.id);
    run({ id: task.id })
      .then((r) => toast.show(t("Started on {lane}.", { lane: r.lane })))
      .catch((e) => toast.error(errText(e)))
      .finally(() => {
        setBusy(null);
        void refresh();
      });
  };
  const onRemove = (id: string) => {
    removing.arm(null);
    remove({ id })
      .catch((e) => toast.error(errText(e)))
      .finally(() => void refresh());
  };
  const onAdd = () => {
    const text = draft.trim();
    if (!text || !folder || saving) return;
    setSaving(true);
    add({ text, cwd: folder })
      .then(() => {
        setDraft("");
        toast.show(t("Added to Someday."));
      })
      .catch((e) => toast.error(errText(e)))
      .finally(() => {
        setSaving(false);
        void refresh();
      });
  };
  const onOpen = (agentId: string) => {
    if (!openAgent(agentId, hostId)) toast.error(t("Couldn't open that agent here."));
  };

  const subtitle = on ? t("Uses quota that would expire") : t("Runs only when you tap");
  const shownDone = allDone ? done : done.slice(0, DONE_SHOWN);
  const lines = on ? (status.data?.sources ?? []) : [];
  const size = touch ? "sm" : "xs";

  return (
    <View style={{ gap: 2, marginBottom: 14, padding: 6, borderRadius: 16, backgroundColor: expanded ? k.well : "transparent" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Someday")}
        accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => setPref(!expanded)}
        style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch ? 44 : 32, paddingHorizontal: 8, borderRadius: 10, backgroundColor: (st as Hover).hovered ? k.hover : "transparent" } as ViewStyle, ease]}
      >
        <Icon name="Hourglass" size={14} color={c.foregroundMuted} />
        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{t("Someday")}</Text>
        {waiting.length ? <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{waiting.length}</Text> : null}
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, textAlign: "right", color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {subtitle}
        </Text>
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} />
      </Pressable>

      {expanded ? (
        <Enter>
          <View style={{ gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingHorizontal: 8, paddingBottom: 4 }}>
              <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
                {t("Small tasks for when there's spare capacity. When a plan's quota is about to reset unused, Faro can start the oldest one in its own worktree. It never pushes.")}
              </Text>
              {!on ? <Button c={c} size="xs" variant="ghost" label={t("Settings")} onPress={openFaroSettings} /> : null}
            </View>
            {lines.map((s) => (
              <View key={s.subscription} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 8, paddingVertical: 2 }}>
                <Icon name={s.ok ? "Clock" : "CirclePause"} size={13} color={s.ok ? c.accent : c.foregroundMuted} />
                <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{sourceLine(t, s, on)}</Text>
              </View>
            ))}

            {waiting.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 8, paddingVertical: 8, fontFamily: SANS }}>{t("Nothing waits. Add something small you'd like done some day.")}</Text>
            ) : (
              waiting.map((task) => (
                <WaitingRow key={task.id} c={c} task={task} busy={busy === task.id} armed={removing.armed === task.id} onRun={() => onRun(task)} onArm={() => removing.arm(task.id)} onRemove={() => onRemove(task.id)} />
              ))
            )}

            <View style={{ gap: 6, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4 }}>
              {projects.length > 1 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {projects.slice(0, 8).map((p) => (
                    <Chip key={p.root} c={c} icon="Folder" label={p.name} active={folder === p.root} onPress={() => setPicked(p.root)} accessibilityLabel={t("Folder {name}", { name: p.name })} />
                  ))}
                </View>
              ) : null}
              {folder ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <TextInput
                    value={draft}
                    onChangeText={setDraft}
                    onSubmitEditing={onAdd}
                    maxLength={4000}
                    placeholder={t("Something to do when there's spare capacity")}
                    placeholderTextColor={c.foregroundMuted}
                    accessibilityLabel={t("Something to do when there's spare capacity")}
                    style={{ flexGrow: 1, flexBasis: 220, minWidth: 0, minHeight: touch ? 44 : 34, color: c.foreground, fontSize: T.body, fontFamily: SANS, paddingVertical: 7, paddingHorizontal: 12, borderRadius: R.control, borderWidth: 0, backgroundColor: alpha(c.foreground, 0.06) }}
                  />
                  <Button c={c} size={size} variant="secondary" icon="Plus" label={t("Add")} busy={saving} disabled={!draft.trim()} onPress={onAdd} />
                </View>
              ) : (
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Open a project in Paseo first: a task needs a folder to work in.")}</Text>
              )}
            </View>

            {done.length ? (
              <View style={{ gap: 0, paddingTop: 8 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", paddingHorizontal: 8, paddingBottom: 2, fontFamily: SANS }}>{t("Done")}</Text>
                {shownDone.map((task) => (
                  <DoneRow key={task.id} c={c} task={task} armed={removing.armed === task.id} onOpen={onOpen} onArm={() => removing.arm(task.id)} onRemove={() => onRemove(task.id)} />
                ))}
                {done.length > DONE_SHOWN ? (
                  <View style={{ flexDirection: "row", paddingHorizontal: 4, paddingTop: 2 }}>
                    <Button c={c} size="xs" variant="ghost" label={allDone ? t("Show fewer") : t("{n} more", { n: done.length - DONE_SHOWN })} onPress={() => setAllDone(!allDone)} />
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        </Enter>
      ) : null}
    </View>
  );
}

/** A chip for Home: "Someday 3". `onPress` opens wherever the list lives. Nothing until there is a task or a run. */
export function SomedayButton({ c, hostId, onPress }: { c: Colors; hostId: string; onPress: () => void }) {
  const t = useT();
  const list = useSomeday(hostId);
  const waiting = list.data?.waiting.length ?? 0;
  const working = (list.data?.done ?? []).some((task) => !task.runs[task.runs.length - 1]?.verdict);
  if (!waiting && !working) return null;
  return <Chip c={c} icon="Hourglass" label={t("Someday")} count={waiting || undefined} onPress={onPress} accessibilityLabel={waiting ? t("Someday: {n} waiting", { n: waiting }) : t("Someday")} />;
}

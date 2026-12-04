/**
 * CREW.md and "Resolved without you" (4.7, 4.6), the two sheets the Captain's brief opens.
 *
 * CREW.md is a project's plain rules, kept in `.faro/CREW.md` (in git, so the team shares them).
 * Every thread that starts or resumes in the project reads them; a file that isn't exactly what you
 * last saved here is not read at all until you look at it and save it (agents' prompts must not
 * take orders from a pull). Saving also offers to reopen the project's idle threads so they read
 * it now: that is a tap of yours, and a thread at work is never reloaded.
 *
 * "Resolved without you" lists what Faro answered for you today (a command an Always rule of yours
 * covers, files a thread made itself), each with the rule it followed and a way to stop doing it.
 */
import { useAgents, useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { CREW_MAX_RULES, clockOf, decisionOf, type TalkEvent } from "../shared/mission";
import { crewRead, crewReread, crewWrite } from "../shared/mission-rpc";
import { useEvents } from "./mission-data";
import { decisionWhy, decisionWords, resolvedToday } from "./mission-state";
import { PopHeader, Popover } from "./popover";
import { useRules } from "./rules";
import { useT } from "./i18n";
import { R, SANS, T, agentBucket, alpha, folderName, isCaptain, isLight, isListed, neutral, type Colors, type Hover } from "./tokens";
import { Button, IconButton, edge, soft, useEase } from "./ui";

// ── Projects ──────────────────────────────────────────────────────────────────────────────────

export type CrewProject = { root: string; name: string; threads: number; idle: number };

/** The projects on the board, busiest first, with how many threads each has and how many of those are idle. */
export function useCrewProjects(): CrewProject[] {
  const spaces = useWorkspaces({ where: (ws) => !ws.background, groupBy: (ws) => JSON.stringify([ws.projectRootPath, ws.projectDisplayName]) });
  const threads = useAgents({ where: (a) => isListed(a) && !isCaptain(a), groupBy: (a) => a.workspaceId });
  const idle = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) !== "running" && a.status !== "initializing", groupBy: (a) => a.workspaceId });
  return useMemo(() => {
    const n = new Map(threads.map((g) => [String(g.key), g.items.length]));
    const i = new Map(idle.map((g) => [String(g.key), g.items.length]));
    const out: CrewProject[] = [];
    for (const g of spaces) {
      let root = "";
      let name = "";
      try {
        [root, name] = JSON.parse(String(g.key)) as [string, string];
      } catch {
        continue;
      }
      if (!root) continue;
      const ids = g.items.map((r) => r.id);
      out.push({ root, name: name || folderName(root), threads: ids.reduce((s, id) => s + (n.get(id) ?? 0), 0), idle: ids.reduce((s, id) => s + (i.get(id) ?? 0), 0) });
    }
    return out.sort((a, b) => b.threads - a.threads || a.name.localeCompare(b.name));
  }, [spaces, threads, idle]);
}

/** How many rules a project's file holds, for the chip in the brief. Null until it is read. */
export function useCrewCount(hostId: string, root: string | null): number | null {
  const read = useRpc(crewRead);
  const q = useQuery({ queryKey: ["faro-crew", hostId, root], enabled: !!root, queryFn: () => read({ root: root! }), staleTime: 30_000 });
  return q.data ? q.data.rules.length : null;
}

// ── CREW.md ───────────────────────────────────────────────────────────────────────────────────

function FilterChip({ c, label, on, onPress }: { c: Colors; label: string; on: boolean; onPress: () => void }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }} aria-selected={on}
      onPress={onPress}
      style={(st) => [{ height: 24, paddingHorizontal: 9, borderRadius: 7, justifyContent: "center", backgroundColor: on ? k.raised : (st as Hover).hovered ? k.hover : "transparent", ...edge(on ? `0 0 0 0.5px ${k.line}` : "none") }, ease]}
    >
      <Text numberOfLines={1} style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function CrewSheet({
  c,
  open,
  onClose,
  anchor,
  compact,
  hostId,
  projects,
  start,
  prefill,
}: {
  c: Colors;
  open: boolean;
  onClose: () => void;
  anchor: RefObject<unknown>;
  compact: boolean;
  hostId: string;
  projects: readonly CrewProject[];
  /** The project it opens on. */
  start: string | null;
  /** A line to put in the "add a rule" box, from "Add to CREW.md?". */
  prefill: string | null;
}) {
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const read = useRpc(crewRead);
  const write = useRpc(crewWrite);
  const reread = useRpc(crewReread);
  const client = useQueryClient();
  const [root, setRoot] = useState<string | null>(start);
  const [rules, setRules] = useState<string[] | null>(null);
  const [adding, setAdding] = useState("");
  const [saving, setSaving] = useState(false);
  const [rereading, setRereading] = useState(false);
  const [saved, setSaved] = useState(false);
  const dirty = useRef(false);
  const addRef = useRef<{ focus(): void } | null>(null);
  const loaded = useRef<string[] | null>(null);

  // Open on the project asked for (the busiest by default), and put a rule that was offered in the box.
  useEffect(() => {
    if (!open) return;
    setRoot((cur) => (cur && projects.some((p) => p.root === cur) ? cur : (start ?? projects[0]?.root ?? null)));
    setSaved(false);
    if (prefill) setAdding(prefill);
  }, [open, prefill]);
  const project = projects.find((p) => p.root === root) ?? null;
  const q = useQuery({ queryKey: ["faro-crew", hostId, root], enabled: open && !!root, queryFn: () => read({ root: root! }), staleTime: 0 });
  loaded.current = q.data ? q.data.rules : null;
  // Opening it, or choosing another project, starts from what the file says (the last read, until the new one lands).
  useEffect(() => {
    if (!open) return;
    dirty.current = false;
    setSaved(false);
    setRules(loaded.current);
  }, [open, root]);
  useEffect(() => {
    if (q.data && !dirty.current) setRules(q.data.rules);
  }, [q.data]);

  const list = rules ?? [];
  const full = list.length >= CREW_MAX_RULES;
  const changed = !!q.data?.changed;
  const edit = (i: number, v: string) => {
    dirty.current = true;
    setSaved(false);
    setRules((r) => (r ?? []).map((x, j) => (j === i ? v : x)));
  };
  const remove = (i: number) => {
    dirty.current = true;
    setSaved(false);
    setRules((r) => (r ?? []).filter((_, j) => j !== i));
  };
  const add = () => {
    const v = adding.trim();
    if (!v || full) return;
    dirty.current = true;
    setSaved(false);
    setRules((r) => [...(r ?? []), v]);
    setAdding("");
  };
  const save = async () => {
    if (!root || saving) return;
    setSaving(true);
    try {
      // A rule typed but not added yet is part of what you meant to save.
      const all = adding.trim() && !full ? [...list, adding.trim()] : list;
      const r = await write({ root, rules: all });
      dirty.current = false;
      setAdding("");
      setSaved(true);
      toast.show(r.message);
      await client.invalidateQueries({ queryKey: ["faro-crew", hostId, root] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const again = async () => {
    if (!root || rereading) return;
    setRereading(true);
    try {
      const r = await reread({ root });
      toast.show(r.reloaded ? t("{n} idle threads reread it.", { n: r.reloaded }) : t("No idle thread to reread."));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setRereading(false);
    }
  };

  const idle = project?.idle ?? 0;
  const canSave = !!root && (dirty.current || changed || !!adding.trim() || (q.data ? !q.data.exists && list.length > 0 : false));
  return (
    <Popover c={c} open={open} onClose={onClose} anchor={anchor} compact={compact} width={540} maxHeight={640} align="end" label="CREW.md">
      <View style={{ paddingHorizontal: 10, paddingTop: 8, paddingBottom: 10, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: k.well }}>
            <Icon name="ScrollText" size={16} color={c.foreground} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600", letterSpacing: -0.2, fontFamily: SANS }}>CREW.md</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>{t("Rules every thread in the project reads when it starts. Plain words, one line each.")}</Text>
          </View>
        </View>

        {projects.length > 1 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 2 }} accessibilityRole="tablist">
            {projects.slice(0, 8).map((p) => (
              <FilterChip key={p.root} c={c} label={p.name} on={p.root === root} onPress={() => setRoot(p.root)} />
            ))}
          </View>
        ) : null}

        <View style={{ borderRadius: R.card, backgroundColor: k.well, padding: 8, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, minHeight: 24 }}>
            <Icon name="FileText" size={13} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12, fontFamily: "'Geist Mono', ui-monospace, Menlo, Consolas, monospace" }}>
              .faro/CREW.md
            </Text>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
              {t("in git, shared with the team")}
            </Text>
          </View>
          {changed ? (
            <View accessibilityRole="alert" style={{ flexDirection: "row", gap: 8, padding: 8, borderRadius: R.control, backgroundColor: soft(c, c.statusWarning) }}>
              <Icon name="TriangleAlert" size={14} color={c.statusWarning} />
              <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
                {t("This file changed outside Faro. Threads don't read it until you look it over and save it here.")}
              </Text>
            </View>
          ) : null}
          <ScrollView style={{ maxHeight: 300 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {rules === null && q.isLoading ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 8, fontFamily: SANS }}>{t("Reading the file…")}</Text>
            ) : list.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, padding: 8, fontFamily: SANS }}>{t("No rules yet. Add one below.")}</Text>
            ) : (
              list.map((r, i) => (
                <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34 }}>
                  <Text style={{ width: 20, textAlign: "right", color: alpha(c.foregroundMuted, 0.8), fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{i + 1}</Text>
                  <TextInput
                    value={r}
                    onChangeText={(v) => edit(i, v)}
                    accessibilityLabel={t("Rule {n}", { n: i + 1 })}
                    placeholderTextColor={c.foregroundMuted}
                    maxLength={300}
                    style={{ flex: 1, minWidth: 0, height: 32, paddingHorizontal: 8, borderRadius: 8, color: c.foreground, fontSize: 13, fontFamily: SANS, outlineWidth: 0, borderWidth: 0, backgroundColor: "transparent" }}
                  />
                  <IconButton c={c} icon="X" size={24} label={t("Remove rule {n}", { n: i + 1 })} onPress={() => remove(i)} />
                </View>
              ))
            )}
          </ScrollView>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34, paddingLeft: 4, borderTopWidth: 1, borderTopColor: k.line2, marginTop: 2 }}>
            <Icon name="Plus" size={14} color={c.foregroundMuted} />
            <TextInput
              ref={addRef as never}
              value={adding}
              onChangeText={(v) => {
                setAdding(v);
                setSaved(false);
              }}
              onSubmitEditing={add}
              editable={!full}
              returnKeyType="done"
              maxLength={300}
              placeholder={full ? t("That is the most it holds.") : t("Add a rule. For example: Use pnpm, never npm.")}
              placeholderTextColor={c.foregroundMuted}
              accessibilityLabel={t("Add a rule")}
              style={{ flex: 1, minWidth: 0, height: 32, paddingHorizontal: 6, color: c.foreground, fontSize: 13, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
            />
            {adding.trim() ? <IconButton c={c} icon="CornerDownLeft" size={24} label={t("Add the rule")} onPress={add} /> : null}
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Text style={{ flex: 1, minWidth: 140, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {saved ? t("Saved. Threads that start or resume read it now.") : t("Threads that start or resume in {project} read it.", { project: project?.name ?? t("the project") })}
          </Text>
          {saved && idle > 0 ? <Button c={c} size="sm" variant="secondary" icon="RefreshCw" label={idle === 1 ? t("Reread in 1 idle thread") : t("Reread in {n} idle threads", { n: idle })} busy={rereading} disabled={rereading} onPress={() => void again()} /> : null}
          <Button c={c} size="sm" variant="primary" label={t("Save")} busy={saving} disabled={!canSave || saving} onPress={() => void save()} />
        </View>
      </View>
    </Popover>
  );
}

// ── Resolved without you ──────────────────────────────────────────────────────────────────────

const HOW_ICON: Record<string, string> = { rule: "ShieldCheck", own: "FilePlus", default: "ListChecks", approve: "BadgeCheck", merge: "GitMerge" };

function ResolvedRow({ c, e, onStop }: { c: Colors; e: TalkEvent; onStop: (pattern: string, project: string) => void }) {
  const t = useT();
  const d = decisionOf(e);
  const how = d?.how ?? "rule";
  const why = decisionWhy(how, d?.pattern ?? null);
  const what = t(decisionWords(how), { what: e.text });
  const stoppable = how === "rule" && !!d?.pattern && !!e.proj;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 6, paddingHorizontal: 8 }}>
      <View style={{ width: 24, height: 24, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: soft(c, c.statusSuccess), marginTop: 1 }}>
        <Icon name={HOW_ICON[how] ?? "Check"} size={13} color={c.statusSuccess} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>
          {what}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {[e.tn ?? null, t(why.text, why.vars), clockOf(e.at)].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {stoppable ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("Stop doing this")} onPress={() => onStop(d!.pattern!, e.proj!)} hitSlop={6} style={(s) => ({ height: 24, paddingHorizontal: 8, borderRadius: 12, justifyContent: "center", backgroundColor: alpha(c.foreground, (s as Hover).hovered ? 0.09 : 0.05) })}>
          <Text style={{ color: c.foreground, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{t("Stop doing this")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** What Faro answered for you today. Reads the log; "Stop doing this" removes the Always rule it followed. */
export function ResolvedSheet({ c, open, onClose, anchor, compact, hostId }: { c: Colors; open: boolean; onClose: () => void; anchor: RefObject<unknown>; compact: boolean; hostId: string }) {
  const t = useT();
  const toast = useToast();
  const rules = useRules();
  const { events } = useEvents(hostId, "decision", 200, 20_000);
  const today = useMemo(() => resolvedToday(events, new Date()), [events]);
  const stop = (pattern: string, project: string) => {
    rules
      .removeAllow(project, pattern)
      .then(() => toast.show(t("Stopped. Faro asks about {rule} again.", { rule: pattern })))
      .catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
  };
  const k = neutral(isLight(c.surface0));
  return (
    <Popover c={c} open={open} onClose={onClose} anchor={anchor} compact={compact} width={420} maxHeight={520} align="end" label={t("Resolved without you")}>
      <PopHeader c={c} title={t("Resolved without you")} right={t("today · {n}", { n: today.length })} />
      <ScrollView style={{ maxHeight: 400 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {today.length ? (
          today.map((e, i) => <ResolvedRow key={`${e.at}:${i}`} c={c} e={e} onStop={stop} />)
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, paddingHorizontal: 10, paddingVertical: 12, fontFamily: SANS }}>{t("Nothing yet today. When Faro answers something for you, it shows here.")}</Text>
        )}
      </ScrollView>
      <View style={{ height: 1, marginVertical: 4, marginHorizontal: 2, backgroundColor: k.line2 }} />
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, paddingHorizontal: 10, paddingTop: 2, paddingBottom: 8, fontFamily: SANS }}>
        {t("Each one followed a rule of yours: an Always rule, or files the thread made itself. Stop one kind with its button.")}
      </Text>
    </Popover>
  );
}

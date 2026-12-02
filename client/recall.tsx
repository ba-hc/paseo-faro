/**
 * Recall (Faro 1.13 M): what earlier threads of a project asked, found and decided, found by the
 * words you type. Every finished turn leaves a line on this machine; agents of the same project read
 * the same lines with `faro_recall`. Search is by words (BM25), not meaning, and no model reads any
 * of it. Here you search this project or all of them, open the thread a result came from, keep or
 * remove notes, and see the corrections you made in more than one thread, to turn into CREW.md rules.
 */
import { useAgent, useRpc, useSettings, useWorkspace, useWorkspaces, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { z } from "zod";
import { faroSettings } from "../shared/contracts";
import { highlight } from "../shared/memory";
import { memoryDismissSuggestion, memoryForget, memoryNote, memorySearch, memoryStats, memorySuggestions, type memoryHitSchema, type suggestionSchema } from "../shared/memory-contracts";
import { EmptyState } from "./art";
import { CrewSheet, useCrewProjects } from "./crew";
import { useT } from "./i18n";
import { openAgent, openFaroSettings, shareNavigation, useCoarsePointer } from "./nav";
import { Search, useArmedKey } from "./picker";
import { R, SANS, T, alpha, hairline, type Colors, type Hover } from "./tokens";
import { Button, Card, Enter, Label, Loading, Segmented, Tag, liquid, raised } from "./ui";
import { useHere } from "./here";

type Hit = z.output<typeof memoryHitSchema>;
type Suggestion = z.output<typeof suggestionSchema>;
type Scope = "project" | "everywhere";

const KIND_ICON: Record<Hit["kind"], string> = { turn: "MessageSquare", note: "StickyNote", decision: "Scale", rule: "ScrollText" };

/** The date a record was made, as the agent's own recall prints it: 2026-11-30. */
const dayOf = (iso: string): string => (iso.length >= 10 ? iso.slice(0, 10) : iso);

/** Text with the words the search matched in bold. */
function Marked({ c, text, terms, lines, color, size = T.body }: { c: Colors; text: string; terms: readonly string[]; lines?: number; color: string; size?: number }) {
  const pieces = useMemo(() => highlight(text, terms), [text, terms]);
  return (
    <Text numberOfLines={lines} style={{ color, fontSize: size, lineHeight: Math.round(size * 1.45), fontFamily: SANS }}>
      {pieces.map((p, i) => (
        <Text key={i} style={p.hit ? { color: c.foreground, fontWeight: "700" } : undefined}>
          {p.text}
        </Text>
      ))}
    </Text>
  );
}

/** One line of a result: a small label, then the words. */
function Line({ c, label, text, terms, lines, strong }: { c: Colors; label: string; text: string; terms: readonly string[]; lines: number; strong?: boolean }) {
  if (!text) return null;
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
      <Text style={{ width: 52, color: c.foregroundMuted, fontSize: T.micro, lineHeight: 19, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Marked c={c} text={text} terms={terms} lines={lines} color={strong ? c.foreground : c.foregroundMuted} />
      </View>
    </View>
  );
}

function HitCard({
  c,
  hit,
  everywhere,
  touch,
  armed,
  onArm,
  onRemove,
  onOpen,
}: {
  c: Colors;
  hit: Hit;
  everywhere: boolean;
  touch: boolean;
  armed: boolean;
  onArm: () => void;
  onRemove: () => void;
  onOpen: (agentId: string) => void;
}) {
  const t = useT();
  // A note you wrote has no thread; one whose thread is gone can't be opened either.
  const thread = useAgent(hit.agentId === "you" ? "" : hit.agentId);
  const tone = hit.kind === "note" ? c.accent : hit.kind === "decision" ? c.statusWarning : c.foregroundMuted;
  const shown = hit.files.slice(0, 4);
  const size = touch ? "sm" : "xs";
  return (
    <Card c={c} glow={false} padded={false}>
      <View style={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10, gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={KIND_ICON[hit.kind]} size={15} color={tone} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.body, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
            {hit.title || t("Untitled")}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{dayOf(hit.at)}</Text>
        </View>
        {everywhere ? (
          <View style={{ flexDirection: "row" }}>
            <Tag c={c} icon="Folder" label={hit.root.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? hit.root} />
          </View>
        ) : null}
        {hit.kind === "note" ? (
          <Line c={c} label={t("Note")} text={hit.found} terms={hit.terms} lines={6} strong />
        ) : (
          <>
            <Line c={c} label={t("Asked")} text={hit.ask} terms={hit.terms} lines={3} />
            <Line c={c} label={hit.kind === "decision" ? t("Decision") : t("Found")} text={hit.found} terms={hit.terms} lines={4} strong />
            <Line c={c} label={t("Next")} text={hit.next} terms={hit.terms} lines={2} />
          </>
        )}
        {shown.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {shown.map((f) => (
              <Tag key={f} c={c} label={f} />
            ))}
            {hit.files.length > shown.length ? <Tag c={c} label={`+${hit.files.length - shown.length}`} /> : null}
          </View>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: hairline(c) }}>
        {thread ? (
          <Button c={c} size={size} variant="secondary" icon="ArrowUpRight" label={t("Open")} accessibilityLabel={t("Open {title}", { title: hit.title || t("Untitled") })} onPress={() => onOpen(hit.agentId)} />
        ) : hit.agentId !== "you" ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, paddingHorizontal: 6 }}>{t("Thread no longer open")}</Text>
        ) : null}
        <View style={{ flex: 1 }} />
        <Button c={c} size={size} variant="ghost" armed={armed} icon="Trash2" label={armed ? t("Tap again to remove") : t("Remove")} onPress={armed ? onRemove : onArm} />
      </View>
    </Card>
  );
}

/** "You said this in 2 threads: «…». Make it a CREW.md rule?" */
function SuggestionCard({ c, item, touch, onAdd, onDismiss }: { c: Colors; item: Suggestion; touch: boolean; onAdd: () => void; onDismiss: () => void }) {
  const t = useT();
  const size = touch ? "sm" : "xs";
  return (
    <Card c={c} glow={false} material="glass" style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
        <Icon name="ScrollText" size={16} color={c.accent} />
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.body, lineHeight: 19, fontFamily: SANS }}>{t("You said this in {n} threads: «{text}». Make it a CREW.md rule?", { n: item.threads, text: item.text })}</Text>
      </View>
      {item.titles.length ? (
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, paddingLeft: 26 }}>
          {item.titles.join(" · ")}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 26 }}>
        <Button c={c} size={size} variant="primary" icon="ScrollText" label={t("Add to CREW.md")} onPress={onAdd} />
        <Button c={c} size={size} variant="ghost" label={t("Not a rule")} onPress={onDismiss} />
      </View>
    </Card>
  );
}

export function RecallScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const t = useT();
  const c = theme.colors;
  const toast = useToast();
  const client = useQueryClient();
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  const settings = useSettings(faroSettings);
  const memoryOn = settings.status === "ready" ? settings.values.memory : true;
  const search = useRpc(memorySearch);
  const stats = useRpc(memoryStats);
  const suggest = useRpc(memorySuggestions);
  const dismiss = useRpc(memoryDismissSuggestion);
  const forget = useRpc(memoryForget);
  const note = useRpc(memoryNote);
  const removing = useArmedKey();

  // What you typed, and what the daemon is asked for a moment after you stop.
  const [q, setQ] = useState(params.q ?? "");
  const [typed, setTyped] = useState((params.q ?? "").trim());
  useEffect(() => {
    if (params.q !== undefined) setQ(params.q);
  }, [params.q, params.n]);
  useEffect(() => {
    const id = setTimeout(() => setTyped(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);

  // The project: the one a slash command was typed in, else the workspace open in the sidebar, else one you pick.
  const here = useHere();
  const spaces = useWorkspaces({ where: (ws) => !ws.background });
  const hereRef = here.workspaceKey ? spaces.find((r) => r.key === here.workspaceKey) : undefined;
  const hereDir = useWorkspace(hereRef ?? "", (ws) => ws.directory);
  const [picked, setPicked] = useState<string | null>(null);
  const cwd = picked ?? (params.cwd ? params.cwd : null) ?? hereDir ?? null;
  const [scopePick, setScopePick] = useState<Scope | null>(params.all === "1" ? "everywhere" : null);
  const scope: Scope = scopePick ?? (cwd ? "project" : "everywhere");
  const ready = scope === "everywhere" || !!cwd;
  const where = scope === "project" && cwd ? { cwd } : { everywhere: true as const };

  const overall = useQuery({ queryKey: ["faro-memory-stats", host.id], queryFn: () => stats({}), staleTime: 15_000, retry: 0 });
  const results = useQuery({
    queryKey: ["faro-memory", host.id, "search", scope, scope === "project" ? cwd : null, typed],
    // With nothing typed it lists the newest turns; the notes have their own list below.
    queryFn: () => search({ query: typed, ...where, limit: typed ? 12 : 8, ...(typed ? {} : { kinds: ["turn" as const] }) }),
    enabled: ready,
    staleTime: 5_000,
    placeholderData: (previous) => previous,
    retry: 0,
  });
  const notes = useQuery({
    queryKey: ["faro-memory", host.id, "notes", scope, scope === "project" ? cwd : null],
    queryFn: () => search({ query: "", ...where, limit: 20, kinds: ["note", "decision"] }),
    enabled: ready && !typed,
    staleTime: 5_000,
    retry: 0,
  });
  const said = useQuery({
    queryKey: ["faro-memory", host.id, "said", scope, scope === "project" ? cwd : null],
    queryFn: () => suggest(scope === "project" && cwd ? { cwd } : {}),
    staleTime: 10_000,
    retry: 0,
  });

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["faro-memory", host.id] });
    await client.invalidateQueries({ queryKey: ["faro-memory-stats", host.id] });
  };
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e));

  const onOpen = (agentId: string) => {
    if (navigation) navigation.openAgent({ agentId, serverId: host.id });
    else if (!openAgent(agentId, host.id)) toast.error(t("Couldn't open that agent here."));
  };
  const remove = async (id: string) => {
    removing.arm(null);
    try {
      await forget({ id });
      toast.show(t("Removed from memory."));
      await refresh();
    } catch (e) {
      fail(e);
    }
  };

  // The sheet that writes CREW.md is the one Mission opens; the rule is put in its box and you save it.
  const crewProjects = useCrewProjects();
  const crewRef = useRef<View>(null);
  const [crew, setCrew] = useState<{ root: string; line: string } | null>(null);
  const [crewOpen, setCrewOpen] = useState(false);
  const addToCrew = (item: Suggestion) => {
    setCrew({ root: item.root, line: item.text });
    setCrewOpen(true);
  };
  // Saved, the rule is in the file and the suggestion goes by itself; closed without saving, it stays.
  const closeCrew = () => {
    setCrewOpen(false);
    void said.refetch();
  };
  const notRule = async (item: Suggestion) => {
    try {
      await dismiss({ project: item.project, text: item.text });
      await said.refetch();
    } catch (e) {
      fail(e);
    }
  };

  // A note from you, for the next thread of this project.
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const addNote = async () => {
    const text = draft.trim();
    if (!text || !cwd || saving) return;
    setSaving(true);
    try {
      await note({ cwd, text });
      setDraft("");
      toast.show(t("Note saved."));
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setSaving(false);
    }
  };

  const total = scope === "project" ? (results.data?.total ?? null) : (overall.data ? overall.data.total - overall.data.kinds.rule : null);
  const hits = results.data?.hits ?? [];
  const projectName = scope === "project" ? (results.data?.name ?? null) : null;
  const subtitle = total === null ? "" : total === 0 ? t("Nothing remembered yet") : scope === "project" ? t("{n} remembered here", { n: total }) : t("{n} remembered", { n: total });
  const sheet = !layout.compact;
  const pad = layout.compact ? 16 : 28;
  const suggestions = said.data?.items ?? [];
  const chips = (overall.data?.projects ?? []).slice(0, 6);
  const typing = q.trim() !== typed;

  return (
    <View testID="faro-recall" style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", paddingHorizontal: sheet ? 28 : 0, paddingTop: sheet ? 52 : 0, paddingBottom: sheet ? 40 : 0 }}>
      <Enter style={{ width: "100%", maxWidth: sheet ? 680 : undefined, maxHeight: "100%", flexShrink: 1, ...(sheet ? { ...raised(c), borderRadius: 18, overflow: "hidden" } : { flex: 1 }) }}>
        {/* Header: the title and how much is remembered, then the search. */}
        <View ref={crewRef} style={{ gap: 10, paddingTop: sheet ? 16 : pad, paddingBottom: 10, paddingHorizontal: sheet ? 20 : pad }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: sheet ? 17 : 24, fontWeight: "600", letterSpacing: sheet ? -0.3 : -0.7, fontFamily: SANS }}>{t("Recall")}</Text>
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
                {[subtitle, projectName].filter(Boolean).join(" · ")}
              </Text>
            </View>
            <View style={{ width: 210 }}>
              <Segmented
                c={c}
                label={t("Where to look")}
                value={scope}
                onChange={setScopePick}
                options={[
                  { key: "project", label: t("This project") },
                  { key: "everywhere", label: t("Everywhere") },
                ]}
              />
            </View>
          </View>
          <Search c={c} value={q} onChange={setQ} placeholder="Search what earlier threads found" onSubmit={() => setTyped(q.trim())} />
        </View>

        <ScrollView style={{ flexGrow: sheet ? 0 : 1, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: sheet ? 14 : pad, paddingTop: 2, paddingBottom: sheet ? 16 : 120, gap: 16 }} keyboardShouldPersistTaps="handled">
          {!memoryOn ? (
            <View style={[liquid(c, "soft", 18), { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: R.card }]}>
              <Icon name="CirclePause" size={15} color={c.statusWarning} />
              <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{t("Project memory is off, so nothing new is remembered. Turn it on in Settings.")}</Text>
              <Button c={c} size="xs" variant="ghost" label={t("Settings")} onPress={openFaroSettings} />
            </View>
          ) : null}

          {suggestions.length ? (
            <Enter style={{ gap: 8 }}>
              <Label c={c} count={suggestions.length}>
                {t("Said more than once")}
              </Label>
              {suggestions.map((item) => (
                <SuggestionCard key={item.key} c={c} item={item} touch={touch} onAdd={() => addToCrew(item)} onDismiss={() => void notRule(item)} />
              ))}
            </Enter>
          ) : null}

          {scope === "project" && !cwd ? (
            <Enter style={{ gap: 8 }}>
              <Label c={c}>{t("Pick a project")}</Label>
              {chips.length ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {chips.map((p) => (
                    <Pressable
                      key={p.project}
                      accessibilityRole="button"
                      accessibilityLabel={p.name}
                      onPress={() => setPicked(p.root)}
                      style={(s) => ({ minHeight: touch ? 44 : 30, paddingHorizontal: 12, borderRadius: R.chip, justifyContent: "center", backgroundColor: alpha(c.foreground, (s as Hover).hovered ? 0.1 : 0.06) })}
                    >
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>
                        {p.name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : (
                <EmptyState c={c} art="compass" compact title={t("Nothing remembered yet")} hint={t("Each finished turn adds a line, and agents of the same project can search it.")} />
              )}
            </Enter>
          ) : results.isLoading && !results.data ? (
            <Loading c={c} />
          ) : (
            <Enter style={{ gap: 8 }}>
              <Label c={c} count={hits.length || undefined} trailing={typing ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>…</Text> : undefined}>
                {typed ? t("Results") : t("Recent")}
              </Label>
              {hits.length === 0 ? (
                <View style={[liquid(c, "soft", 18), { borderRadius: R.card }]}>
                  <EmptyState
                    c={c}
                    art="compass"
                    compact
                    title={typed ? (scope === "project" ? t("Nothing in this project's memory matches.") : t("Nothing in memory matches.")) : t("Nothing remembered yet")}
                    hint={typed ? t("Words are matched, not meaning. Try a file name or a word the thread would have used.") : t("Each finished turn adds a line, and agents of the same project can search it.")}
                    {...(typed && scope === "project" ? { action: { label: t("Search everywhere"), icon: "Globe", onPress: () => setScopePick("everywhere") } } : {})}
                  />
                </View>
              ) : (
                hits.map((hit) => (
                  <HitCard key={hit.id} c={c} hit={hit} everywhere={scope === "everywhere"} touch={touch} armed={removing.armed === hit.id} onArm={() => removing.arm(hit.id)} onRemove={() => void remove(hit.id)} onOpen={onOpen} />
                ))
              )}
            </Enter>
          )}

          {!typed && ready ? (
            <Enter style={{ gap: 8 }}>
              <Label c={c} count={notes.data?.hits.length || undefined}>
                {t("Notes")}
              </Label>
              <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS, paddingHorizontal: 2 }}>{t("What you and agents left for the next thread. They read it with faro_recall.")}</Text>
              {(notes.data?.hits ?? []).map((hit) => (
                <HitCard key={hit.id} c={c} hit={hit} everywhere={scope === "everywhere"} touch={touch} armed={removing.armed === hit.id} onArm={() => removing.arm(hit.id)} onRemove={() => void remove(hit.id)} onOpen={onOpen} />
              ))}
              {scope === "project" && cwd ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <TextInput
                    value={draft}
                    onChangeText={setDraft}
                    onSubmitEditing={() => void addNote()}
                    maxLength={500}
                    placeholder={t("Leave a note for the next thread")}
                    placeholderTextColor={c.foregroundMuted}
                    accessibilityLabel={t("Leave a note for the next thread")}
                    style={{ flexGrow: 1, flexBasis: 220, minWidth: 0, minHeight: touch ? 44 : 34, color: c.foreground, fontSize: T.body, fontFamily: SANS, paddingVertical: 7, paddingHorizontal: 12, borderRadius: R.control, borderWidth: 0, backgroundColor: alpha(c.foreground, 0.06) }}
                  />
                  <Button c={c} size={touch ? "sm" : "xs"} variant="secondary" icon="Plus" label={t("Add note")} busy={saving} disabled={!draft.trim()} onPress={() => void addNote()} />
                </View>
              ) : null}
            </Enter>
          ) : null}
        </ScrollView>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: sheet ? 20 : pad, paddingVertical: 11, borderTopWidth: 1, borderTopColor: hairline(c) }}>
          <Icon name="Lock" size={13} color={c.foregroundMuted} />
          <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>{t("Kept on this machine only. No model reads it; agents of the same project can search it.")}</Text>
        </View>
      </Enter>
      <CrewSheet c={c} open={crewOpen} onClose={closeCrew} anchor={crewRef} compact={layout.compact} hostId={host.id} projects={crewProjects} start={crew?.root ?? null} prefill={crew?.line ?? null} />
    </View>
  );
}

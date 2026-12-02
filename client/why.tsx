/**
 * Why (Faro 1.14 C): which thread made a line, so six months on there is more than a hash to go by.
 * Two pieces: `CommitThread`, a quiet line under a commit in the Overview (by {thread} · {model},
 * opening that thread when it still exists), and the "Why" screen behind `/why path[:line]`, which
 * shows the same answer an agent gets from `faro_why`. Both read what the daemon recorded when each
 * turn ended; nothing is sent anywhere and no model is asked.
 */
import { useAgent, useRpc, useSettings, useWorkspace, useWorkspaces, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { faroSettings } from "../shared/contracts";
import { createBatcher, parseWhyArg, type Batcher } from "../shared/provenance";
import { whyCommits, whyLine, type WhyCommitsAnswer, type WhyThread } from "../shared/why-contracts";
import { EmptyState } from "./art";
import { useHere } from "./here";
import { useT } from "./i18n";
import { openAgent, openFaroSettings, shareNavigation, useCoarsePointer } from "./nav";
import { Search } from "./picker";
import { R, SANS, T, hairline, type Colors, type Hover } from "./tokens";
import { Button, Card, Enter, Label, Loading, liquid, raised } from "./ui";

type Thread = WhyThread;

// ── The line under a commit ───────────────────────────────────────────────────────────────────

const batchers = new Map<string, Batcher<Thread>>();

/** One request for every commit row that asked within a moment, not one each. */
function threadOf(call: (input: { cwd: string; hashes: string[] }) => Promise<WhyCommitsAnswer>, hostId: string, cwd: string, hash: string): Promise<Thread | null> {
  const key = `${hostId}|${cwd}`;
  let ask = batchers.get(key);
  if (!ask) {
    ask = createBatcher<Thread>();
    batchers.set(key, ask);
    if (batchers.size > 20) batchers.delete(batchers.keys().next().value as string);
  }
  return ask(hash, async (hashes) => {
    const answer = await call({ cwd, hashes });
    return new Map(answer.items.flatMap((item) => (item.thread ? [[item.hash, item.thread] as const] : [])));
  });
}

/**
 * "by {thread} · {model}" under a commit in the Overview, when Faro recorded which thread made it
 * (nothing at all for a commit made by hand). A tap opens the thread when it is still there. When
 * several threads were working in the folder at once it says "maybe by", because it can't be sure.
 */
export function CommitThread({ c, cwd, hash, hostId, onOpen }: { c: Colors; cwd: string; hash: string; hostId: string; onOpen?: (agentId: string) => void }) {
  const t = useT();
  const call = useRpc(whyCommits);
  const found = useQuery({
    queryKey: ["faro-why", hostId, "commit", cwd, hash],
    queryFn: () => threadOf(call, hostId, cwd, hash),
    // What a commit was made by does not change; a new commit is a new key.
    staleTime: 5 * 60_000,
    retry: 0,
  });
  const thread = found.data ?? null;
  const open = useAgent(thread?.agentId ?? "");
  if (!thread) return null;
  const who = [thread.title, thread.model].filter(Boolean).join(" · ");
  const label = thread.shared ? t("maybe by {who}", { who }) : t("by {who}", { who });
  const go = () => {
    if (onOpen) onOpen(thread.agentId);
    else openAgent(thread.agentId, hostId);
  };
  const body = (muted: string, strong: string, hovered: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingBottom: 3 }}>
      <Icon name="MessageSquare" size={11} color={muted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: hovered ? strong : muted, fontSize: T.micro, fontFamily: SANS }}>
        {label}
      </Text>
    </View>
  );
  // A thread that is gone is shown, not pressed.
  if (!open) return body(c.foregroundMuted, c.foregroundMuted, false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t("Open {title}", { title: thread.title })} onPress={go} hitSlop={4}>
      {(st) => body(c.foregroundMuted, c.foreground, !!(st as Hover).hovered)}
    </Pressable>
  );
}

// ── The screen ────────────────────────────────────────────────────────────────────────────────

/** The answer's lines: a plain text block, the commit's words first. */
function Answer({ c, text }: { c: Colors; text: string }) {
  const lines = useMemo(() => text.split("\n").filter((l) => l.trim()), [text]);
  return (
    <View style={{ gap: 8 }}>
      {lines.map((line, i) => (
        <Text key={i} selectable style={{ color: i === 0 ? c.foreground : c.foregroundMuted, fontSize: T.body, lineHeight: 20, fontWeight: i === 0 ? "600" : "400", fontFamily: SANS }}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** What was typed, or null when it names no file. */
const nonEmpty = (arg: { path: string; line: number | null }) => (arg.path ? arg : null);

export function WhyScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const t = useT();
  const c = theme.colors;
  const toast = useToast();
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  const settings = useSettings(faroSettings);
  const recording = settings.status === "ready" ? settings.values.provenance : true;
  const ask = useRpc(whyLine);

  // What was typed, and what was asked: a path, with a line after a colon.
  const fromParams = (p: Record<string, string | undefined>) => (p.path ? `${p.path}${p.line ? `:${p.line}` : ""}` : "");
  const [typed, setTyped] = useState(fromParams(params));
  const [asked, setAsked] = useState<{ path: string; line: number | null } | null>(() => nonEmpty(parseWhyArg(fromParams(params))));
  useEffect(() => {
    if (params.path === undefined) return;
    setTyped(fromParams(params));
    setAsked(nonEmpty(parseWhyArg(fromParams(params))));
  }, [params.path, params.line, params.n]);
  const submit = () => {
    const next = nonEmpty(parseWhyArg(typed));
    if (next) setAsked(next);
  };

  // The project: the one the slash command was typed in, else the workspace open in the sidebar.
  const here = useHere();
  const spaces = useWorkspaces({ where: (ws) => !ws.background });
  const hereRef = here.workspaceKey ? spaces.find((r) => r.key === here.workspaceKey) : undefined;
  const hereDir = useWorkspace(hereRef ?? "", (ws) => ws.directory);
  const cwd = params.cwd ? params.cwd : (hereDir ?? null);

  const result = useQuery({
    queryKey: ["faro-why", host.id, "line", cwd, asked?.path ?? "", asked?.line ?? 0],
    queryFn: () => ask({ cwd: cwd!, path: asked!.path, ...(asked!.line ? { line: asked!.line } : {}) }),
    enabled: !!cwd && !!asked,
    staleTime: 10_000,
    retry: 0,
  });
  const answer = result.data ?? null;
  const thread = answer?.thread ?? null;
  const open = useAgent(thread?.agentId ?? "");
  const onOpen = (agentId: string) => {
    if (navigation) navigation.openAgent({ agentId, serverId: host.id });
    else if (!openAgent(agentId, host.id)) toast.error(t("Couldn't open that agent here."));
  };

  const sheet = !layout.compact;
  const pad = layout.compact ? 16 : 28;
  const size = touch ? "sm" : "xs";
  const where = asked ? `${asked.path}${asked.line ? `:${asked.line}` : ""}` : "";

  return (
    <View testID="faro-why" style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", paddingHorizontal: sheet ? 28 : 0, paddingTop: sheet ? 52 : 0, paddingBottom: sheet ? 40 : 0 }}>
      <Enter style={{ width: "100%", maxWidth: sheet ? 680 : undefined, maxHeight: "100%", flexShrink: 1, ...(sheet ? { ...raised(c), borderRadius: 18, overflow: "hidden" } : { flex: 1 }) }}>
        <View style={{ gap: 10, paddingTop: sheet ? 16 : pad, paddingBottom: 10, paddingHorizontal: sheet ? 20 : pad }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: sheet ? 17 : 24, fontWeight: "600", letterSpacing: sheet ? -0.3 : -0.7, fontFamily: SANS }}>{t("Why")}</Text>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {t("Which thread made a line, and what it was asked")}
            </Text>
          </View>
          <Search c={c} value={typed} onChange={setTyped} placeholder="A file, or a file and a line: src/app.ts:42" onSubmit={submit} />
        </View>

        <ScrollView style={{ flexGrow: sheet ? 0 : 1, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: sheet ? 14 : pad, paddingTop: 2, paddingBottom: sheet ? 16 : 120, gap: 14 }} keyboardShouldPersistTaps="handled">
          {!recording ? (
            <View style={[liquid(c, "soft", 18), { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: R.card }]}>
              <Icon name="CirclePause" size={15} color={c.statusWarning} />
              <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{t("Provenance is off, so new commits aren't recorded. Turn it on in Settings.")}</Text>
              <Button c={c} size="xs" variant="ghost" label={t("Settings")} onPress={openFaroSettings} />
            </View>
          ) : null}

          {!cwd ? (
            <View style={[liquid(c, "soft", 18), { borderRadius: R.card }]}>
              <EmptyState c={c} art="compass" compact title={t("Open Why from a project")} hint={t("Type /why in a project's workspace, so it knows which repository to read.")} />
            </View>
          ) : !asked ? (
            <View style={[liquid(c, "soft", 18), { borderRadius: R.card }]}>
              <EmptyState c={c} art="compass" compact title={t("Name a file")} hint={t("Add a line after a colon to ask about one line: src/app.ts:42. Without one you get the file's last five commits.")} />
            </View>
          ) : result.isLoading ? (
            <Loading c={c} />
          ) : result.isError || !answer ? (
            <View style={[liquid(c, "soft", 18), { borderRadius: R.card }]}>
              <EmptyState c={c} art="compass" compact title={t("Couldn't read the answer")} hint={t("The daemon didn't answer. Try again in a moment.")} action={{ label: t("Try again"), icon: "RotateCcw", onPress: () => void result.refetch() }} />
            </View>
          ) : (
            <Enter style={{ gap: 8 }}>
              <Label c={c}>{where}</Label>
              <Card c={c} glow={false} padded={false}>
                <View style={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 12 }}>
                  <Answer c={c} text={answer.text} />
                </View>
                {thread && open ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: hairline(c) }}>
                    <Button c={c} size={size} variant="secondary" icon="ArrowUpRight" label={t("Open the thread")} accessibilityLabel={t("Open {title}", { title: thread.title })} onPress={() => onOpen(thread.agentId)} />
                  </View>
                ) : thread ? (
                  <View style={{ paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: 1, borderTopColor: hairline(c) }}>
                    <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Thread no longer open")}</Text>
                  </View>
                ) : null}
              </Card>
            </Enter>
          )}
        </ScrollView>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: sheet ? 20 : pad, paddingVertical: 11, borderTopWidth: 1, borderTopColor: hairline(c) }}>
          <Icon name="Lock" size={13} color={c.foregroundMuted} />
          <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>{t("Read from git and from what Faro kept on this machine. No model is asked and nothing is sent.")}</Text>
        </View>
      </Enter>
    </View>
  );
}

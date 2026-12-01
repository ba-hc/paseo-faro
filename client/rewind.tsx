/**
 * The agent's last turns, each with "Restore files" (put the tracked files back as they were
 * before that turn, your prompt back in the composer, an Undo for a few seconds) and "Branch"
 * (a new thread on its own worktree, from before that turn). Plus the small markers it leaves in
 * the chat: "Restored" and "Branched from / to".
 *
 * The list is for the Overview panel (`<TurnsList c={c} agentId={agentId} />`). Nothing runs until
 * a tap, and a restore that would move commits, or that another agent in the folder could feel,
 * asks for a second one.
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { RING_META, turnBranch, turnRestore, turnsList, type branchCard, type restoredCard } from "../shared/turns";
import { useT, type Translate } from "./i18n";
import { openAgent } from "./nav";
import { composerHost } from "./self";
import { SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { offerUndo } from "./undo";
import { Button, Resolved, Tag, ring } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

type Row = { id: string; n: number; at: string; prompt: string; files: number; commits: number; restored: boolean; elsewhere: boolean };
type Listed = { turns: Row[]; shared: string[]; busy: boolean };

/** Puts your prompt back where you type it: in the empty box, or above what you had started. */
function promptBack(agentId: string, text: string): void {
  const composer = composerHost()?.composers({ agentId })[0];
  if (!composer || !text.trim()) return;
  const draft = composer.prompt.trimEnd();
  if (draft.includes(text.trim())) return;
  composer.setPrompt(draft ? `${text}\n\n${draft}` : text);
  void composer.focus().catch(() => undefined);
}

/** Takes your prompt out again after an undo, if you left it as it was. */
function promptAway(agentId: string, text: string): void {
  const composer = composerHost()?.composers({ agentId })[0];
  if (!composer) return;
  const draft = composer.prompt;
  if (draft.trim() === text.trim()) composer.setPrompt("");
  else if (draft.startsWith(`${text}\n\n`)) composer.setPrompt(draft.slice(text.length + 2));
}

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

function What({ c, t, row }: { c: Colors; t: Translate; row: Row }) {
  const parts = [row.files > 0 ? t(row.files === 1 ? "1 file" : "{n} files", { n: row.files }) : t("no file changes"), clock(row.at)].filter(Boolean);
  return <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{parts.join(" · ")}</Text>;
}

export function TurnsList({ c, agentId }: { c: Colors; agentId: string }) {
  const t = useT();
  const toast = useToast();
  const list = useRpc(turnsList);
  const restore = useRpc(turnRestore);
  const branch = useRpc(turnBranch);
  const k = neutral(isLight(c.surface0));
  const [data, setData] = useState<Listed | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** A restore that needs a second look: what it would move, shown on its row. */
  const [confirm, setConfirm] = useState<{ id: string; why: string; force: boolean } | null>(null);
  // The ring changes when a turn ends or is restored; the agent's status when one starts.
  const sig =
    useAgent(agentId, (a) => {
      const ring = a.metadata[RING_META] as Array<{ id?: string; r?: string }> | undefined;
      return `${a.status}|${ring?.map((e) => `${e.id}${e.r ?? ""}`).join(",") ?? ""}`;
    }) ?? "";
  // A first tap that asks is forgotten after a few seconds, so a later tap never confirms by surprise.
  useEffect(() => {
    if (!confirm || confirm.force) return;
    const timer = setTimeout(() => setConfirm(null), 6000);
    return () => clearTimeout(timer);
  }, [confirm]);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const load = useCallback(async () => {
    try {
      const r = await list({ agentId });
      if (alive.current) setData(r as Listed);
    } catch {
      if (alive.current) setData((d) => d ?? { turns: [], shared: [], busy: false });
    }
  }, [agentId, list]);
  useEffect(() => {
    void load();
  }, [load, sig]);

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const doRestore = async (row: Row, force: boolean) => {
    setBusy(row.id);
    try {
      const r = await restore({ agentId, turnId: row.id, action: "restore", ...(force ? { force: true } : {}) });
      if (r.needsForce) {
        setConfirm({ id: row.id, why: r.message, force: true });
        return;
      }
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      setConfirm(null);
      if (r.prompt) promptBack(agentId, r.prompt);
      const back = r.prompt;
      if (r.undo) {
        offerUndo({
          label: "Restored files",
          detail: t("before turn {n}", { n: row.n }),
          icon: "RotateCcw",
          ms: 7_000,
          revert: async () => {
            const u = await restore({ agentId, turnId: row.id, action: "undo" });
            if (!u.ok) throw new Error(u.message);
            if (back) promptAway(agentId, back);
            void load();
          },
          onError: (m) => toast.error(m),
        });
      } else toast.show(r.message);
      void load();
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(null);
    }
  };

  const press = (row: Row) => {
    // A restore that moves commits back says so first; the second tap does it.
    const asked = confirm?.id === row.id && !confirm.force;
    if (row.commits > 0 && !asked) {
      setConfirm({ id: row.id, why: t(row.commits === 1 ? "It also moves the branch back over 1 commit." : "It also moves the branch back over {n} commits.", { n: row.commits }), force: false });
      return;
    }
    void doRestore(row, confirm?.id === row.id && confirm.force);
  };

  const doBranch = async (row: Row) => {
    setBusy(`b:${row.id}`);
    try {
      const r = await branch({ agentId, turnId: row.id });
      if (!r.ok) toast.error(r.message);
      else {
        toast.show(r.message);
        if (r.agentId) openAgent(r.agentId);
      }
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(null);
    }
  };

  if (!data) return null;
  if (!data.turns.length) {
    return <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{t("Turns show up here as the agent works. Faro keeps the last ten, to put a turn's files back or branch from it.")}</Text>;
  }
  const rows = [...data.turns].reverse();
  return (
    <View style={{ gap: 8 }}>
      <View style={{ borderRadius: 12, overflow: "hidden", ...ring(k.line2) }}>
        {rows.map((row, i) => {
          const ask = confirm?.id === row.id ? confirm : null;
          return (
            <View key={row.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: k.line2, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: row.restored ? alpha(c.statusWarning, 0.06) : "transparent", gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <View style={{ width: 22, height: 22, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: k.well, ...ring(k.line2) }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{row.n}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
                    {row.prompt || t("(no text)")}
                  </Text>
                  <What c={c} t={t} row={row} />
                </View>
                {row.restored ? <Tag c={c} tone={c.statusWarning} label={t("Restored")} /> : null}
                <Button c={c} size="xs" variant="secondary" label={t("Restore files")} disabled={data.busy || row.elsewhere || (!!busy && busy !== row.id)} busy={busy === row.id} armed={!!ask && !ask.force} onPress={() => press(row)} />
                <Button c={c} size="xs" variant="ghost" icon="GitBranch" accessibilityLabel={t("Branch from turn {n}", { n: row.n })} disabled={data.busy || (!!busy && busy !== `b:${row.id}`)} busy={busy === `b:${row.id}`} onPress={() => void doBranch(row)} />
              </View>
              {ask ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 32 }}>
                  <Icon name="TriangleAlert" size={12} color={c.statusWarning} />
                  <Text style={{ flex: 1, color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                    {ask.why} {ask.force ? t("Restore anyway?") : t("Press again to restore.")}
                  </Text>
                  {ask.force ? <Button c={c} size="xs" variant="secondary" label={t("Restore anyway")} onPress={() => void doRestore(row, true)} /> : null}
                </View>
              ) : row.elsewhere ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingLeft: 32, fontFamily: SANS }}>{t("It began on another branch than the one checked out now.")}</Text>
              ) : null}
            </View>
          );
        })}
      </View>
      {data.shared.length ? (
        <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("{who} is working in this folder too: a restore here asks first.", { who: data.shared.map((s) => `"${s}"`).join(", ") })}</Text>
      ) : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("Restoring puts tracked files back and saves what is there as a stash. Files the turn created stay.")}</Text>
    </View>
  );
}

// ── In the chat ───────────────────────────────────────────────────────────────────────────────

/** "Restored: files are as they were before turn 2", or the undo of it. */
export function RestoredCard({ item, theme }: PluginTimelineItemProps<z.output<typeof restoredCard>>) {
  const c = theme.colors;
  const t = useT();
  const d = item.data;
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, backgroundColor: alpha(c.statusWarning, 0.08) }}>
        <Icon name="History" size={13} color={c.statusWarning} />
        <Text style={{ flex: 1, color: c.statusWarning, fontSize: 12, fontFamily: SANS }}>
          {d.undone ? t("Restore undone. The files are back as they were.") : d.turn ? t("Restored. These files are as they were before turn {n}.", { n: d.turn }) : t("Restored. These changes are no longer on disk.")}
        </Text>
      </View>
    </View>
  );
}

/** "Branched from X at turn 3", on the new thread, and "Branched to Y", on the old one. */
export function BranchCard({ item, theme, host }: PluginTimelineItemProps<z.output<typeof branchCard>>) {
  const c = theme.colors;
  const t = useT();
  const d = item.data;
  const from = d.dir === "from";
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <Resolved
        c={c}
        icon="GitBranch"
        tone={c.accent}
        label={from ? t("Branched from {title} at turn {n}", { title: d.title ?? t("another thread"), n: d.turn }) : t("Branched to {title}", { title: d.title ?? t("a new thread") })}
        detail={from ? t("Back to the original") : t("Open it")}
        onPress={() => openAgent(d.otherId, host.id)}
        accessibilityLabel={from ? t("Back to the original") : t("Open the branch")}
      />
      {from ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, marginTop: 3, paddingHorizontal: 12, fontFamily: SANS }}>
          {t("Its own worktree{branch}. It has a note of what was asked, not the whole conversation; the original is untouched.", { branch: d.branch ? ` (${d.branch})` : "" })}
        </Text>
      ) : null}
    </View>
  );
}


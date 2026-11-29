/**
 * Overview panel sections added in 1.7.0: the worktree Faro set up, the branch's pull request and
 * CI, Auto-Run of .faro/plan.md, file claims, a diff you can comment line by line (sent as one
 * review), and the handover to your editor and back.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { autorunAction, handBack, prAction, readClaims, readPr, worktreeSetup, worktreeStatus } from "../shared/contracts";
import { useT } from "./i18n";
import { diffLines, editorUrl, excerptAround, reviewMessage, type DiffLine, type ReviewNote } from "./logic";
import { MONO, R, SANS, ago, alpha, hairline, type Colors, type Hover } from "./tokens";
import { Chip, IconButton, InlineInput, Label, Loading, Sheen, listGlass, useArm, useEase } from "./ui";
import { openExternal } from "./web";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Copies text where there is a clipboard (the web and desktop apps); false where there is none. */
export async function copyText(text: string): Promise<boolean> {
  const clip = (globalThis as { navigator?: { clipboard?: { writeText?: (s: string) => Promise<void> } } }).navigator?.clipboard;
  if (!clip?.writeText) return false;
  try {
    await clip.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function Note({ c, tone, icon, title, children }: { c: Colors; tone: string; icon: string; title: string; children?: React.ReactNode }) {
  return (
    <View style={{ gap: 6, padding: 12, borderRadius: R.card, backgroundColor: alpha(tone, 0.1) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name={icon} size={14} color={tone} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

// ── Worktree ──

export function WorktreeCard({ c, cwd, hostId }: { c: Colors; cwd: string; hostId: string }) {
  const t = useT();
  const read = useRpc(worktreeStatus);
  const rerun = useRpc(worktreeSetup);
  const toast = useToast();
  const [showOutput, setShowOutput] = useState(false);
  const q = useQuery({
    queryKey: ["faro-worktree", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    refetchInterval: (query) => (query.state.data?.record?.setup?.state === "running" ? 4_000 : 60_000),
  });
  const rec = q.data?.record;
  if (!rec) return null;
  const setup = rec.setup;
  const tone = setup?.state === "failed" ? c.statusDanger : setup?.state === "running" ? c.statusWarning : c.statusSuccess;
  return (
    <View style={{ gap: 8 }}>
      <Label c={c}>{t("Worktree")}</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {rec.port ? (
          <Chip c={c} icon="Network" label={`PORT ${rec.port}`} mono accessibilityLabel={t("Ports {from} to {to} are this worktree's (FARO_PORT, PORT)", { from: rec.port, to: rec.port + 9 })} />
        ) : null}
        {rec.copied.length ? <Chip c={c} icon="Copy" label={t("{n} copied", { n: rec.copied.length })} accessibilityLabel={t("Copied from the source repo: {files}", { files: rec.copied.join(", ") })} /> : null}
        {rec.missing.length ? <Chip c={c} icon="FileX" label={t("{n} missing", { n: rec.missing.length })} accessibilityLabel={t("Not found in the source repo: {files}", { files: rec.missing.join(", ") })} /> : null}
      </View>
      {setup ? (
        <Note
          c={c}
          tone={tone}
          icon={setup.state === "failed" ? "CircleX" : setup.state === "running" ? "LoaderCircle" : "CircleCheck"}
          title={setup.state === "running" ? t("Setting up…") : setup.state === "ok" ? t("Setup done in {s} s", { s: Math.max(1, Math.round(setup.ms / 1000)) }) : t("Setup failed")}
        >
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>
            {setup.command}
          </Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            {setup.output ? <Chip c={c} icon="ScrollText" label={showOutput ? t("Hide output") : t("Output")} onPress={() => setShowOutput((v) => !v)} /> : null}
            {setup.state !== "running" ? (
              <Chip
                c={c}
                icon="RotateCcw"
                label={t("Run again")}
                onPress={() =>
                  void rerun({ cwd })
                    .then((r) => {
                      toast.show(r.message);
                      void q.refetch();
                    })
                    .catch((e) => toast.error(errText(e)))
                }
              />
            ) : null}
          </View>
          {showOutput ? (
            <ScrollView style={{ maxHeight: 200 }} nestedScrollEnabled>
              <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                {setup.output}
              </Text>
            </ScrollView>
          ) : null}
        </Note>
      ) : null}
    </View>
  );
}

// ── Pull request ──

export function PrSection({ c, cwd, hostId, leadId, ahead }: { c: Colors; cwd: string; hostId: string; leadId: string | null; ahead: number }) {
  const t = useT();
  const read = useRpc(readPr);
  const act = useRpc(prAction);
  const toast = useToast();
  const mergeArm = useArm();
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["faro-pr", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    refetchInterval: (query) => (query.state.data?.checks.pending || query.state.data?.watching ? 30_000 : 120_000),
    retry: false,
  });
  const s = q.data;
  const run = async (action: "fix" | "review" | "watch" | "unwatch" | "merge") => {
    if (busy) return;
    if (action === "merge" && !mergeArm.armed) {
      mergeArm.arm();
      return;
    }
    mergeArm.disarm();
    setBusy(action);
    try {
      const r = await act({ cwd, agentId: leadId, action });
      toast.show(r.message);
      void q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  // Without gh, or with no PR and nothing pushed, there is nothing to show.
  if (!s || (!s.pr && (!s.available || ahead === 0))) return null;
  if (!s.pr) {
    return (
      <View style={{ gap: 6 }}>
        <Label c={c}>{t("Pull request")}</Label>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{s.reason ?? t("No pull request for this branch yet.")}</Text>
      </View>
    );
  }
  const pr = s.pr;
  const { checks } = s;
  const tone = checks.failing ? c.statusDanger : checks.pending ? c.statusWarning : c.statusSuccess;
  const open = pr.state === "OPEN";
  return (
    <View style={{ gap: 8 }}>
      <Label c={c} trailing={<IconButton c={c} icon="RefreshCw" label={t("Refresh the PR")} size={22} onPress={() => void q.refetch()} />}>
        {t("Pull request")}
      </Label>
      {/* The PR and its checks as one card; the title opens it on GitHub. */}
      <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden", padding: 4, gap: 0 }]}>
        <Sheen c={c} />
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={t("Open PR #{n} on GitHub", { n: pr.number })}
          onPress={() => void openExternal(pr.url)}
          style={(st) => ({ gap: 2, padding: 8, borderRadius: R.control, backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent" })}
        >
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
            {`#${pr.number} ${pr.title}`}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
            {[pr.draft ? t("draft") : pr.state.toLowerCase(), pr.review ? pr.review.toLowerCase().replace(/_/g, " ") : null, pr.mergeable === "CONFLICTING" ? t("conflicts") : null].filter(Boolean).join("  ·  ")}
          </Text>
        </Pressable>
        <View style={{ height: 1, marginHorizontal: 8, backgroundColor: hairline(c) }} />
        <View style={{ gap: 6, padding: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <Icon name={checks.failing ? "CircleX" : checks.pending ? "LoaderCircle" : "CircleCheck"} size={13} color={tone} />
            <Text style={{ color: c.foreground, fontSize: 12, fontFamily: SANS }}>
              {[
                checks.passing ? t("{n} passing", { n: checks.passing }) : null,
                checks.failing ? t("{n} failing", { n: checks.failing }) : null,
                checks.pending ? t("{n} running", { n: checks.pending }) : null,
              ]
                .filter(Boolean)
                .join(", ") || t("No checks")}
            </Text>
          </View>
          {checks.failed.length ? (
            <Text numberOfLines={2} style={{ color: c.statusDanger, fontSize: 11.5, fontFamily: MONO }}>
              {checks.failed.slice(0, 4).join(", ")}
            </Text>
          ) : null}
          {s.threads.length ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
                {s.threads.length === 1 ? t("1 unresolved review comment") : t("{n} unresolved review comments", { n: s.threads.length })}
              </Text>
              {s.threads.slice(0, 4).map((th, i) => (
                <Text key={i} numberOfLines={2} style={{ color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>
                  <Text style={{ fontFamily: MONO, color: c.foregroundMuted }}>{`${th.path}${th.line ? `:${th.line}` : ""} `}</Text>
                  {`${th.author}: ${th.body}`}
                </Text>
              ))}
            </View>
          ) : null}
          {s.watching ? (
            <Text style={{ color: c.accent, fontSize: 11.5, fontFamily: SANS }}>{t("Watching until green · {n}/{max} fixes sent", { n: s.watching.attempts, max: s.watching.max })}</Text>
          ) : null}
        </View>
      </View>
      {open ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {checks.failing && leadId ? (
            <Chip c={c} icon="Wrench" label={t("Fix CI")} busy={busy === "fix"} disabled={!!busy} onPress={() => void run("fix")} accessibilityLabel={t("Send the failed job's log to the agent")} />
          ) : null}
          {s.threads.length && leadId ? <Chip c={c} icon="MessageSquareReply" label={t("Address review")} busy={busy === "review"} disabled={!!busy} onPress={() => void run("review")} /> : null}
          {s.watching ? (
            <Chip c={c} icon="EyeOff" label={t("Stop watching")} busy={busy === "unwatch"} disabled={!!busy} onPress={() => void run("unwatch")} />
          ) : leadId ? (
            <Chip
              c={c}
              icon="Eye"
              label={t("Watch until green")}
              busy={busy === "watch"}
              disabled={!!busy}
              onPress={() => void run("watch")}
              accessibilityLabel={t("Faro checks every two minutes and sends each new failure to the agent, up to the limit in Settings")}
            />
          ) : null}
          <Chip
            c={c}
            icon="GitMerge"
            label={mergeArm.armed ? t("Tap again to merge") : t("Merge")}
            busy={busy === "merge"}
            disabled={!!busy || checks.failing > 0 || checks.pending > 0 || pr.draft || pr.mergeable === "CONFLICTING"}
            onPress={() => void run("merge")}
            accessibilityLabel={t("Squash-merge with the GitHub CLI")}
          />
        </View>
      ) : null}
    </View>
  );
}

// ── Auto-Run ──

export function AutoRunSection({ c, cwd, hostId, workspaceId }: { c: Colors; cwd: string; hostId: string; workspaceId: string }) {
  const t = useT();
  const act = useRpc(autorunAction);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ["faro-autorun", hostId, cwd],
    queryFn: () => act({ cwd, action: "status" }),
    enabled: !!cwd,
    refetchInterval: (query) => (query.state.data?.state?.state === "running" ? 8_000 : 60_000),
  });
  const data = q.data;
  if (!data?.plan && !data?.state) return null;
  const st = data.state;
  const running = st?.state === "running";
  const plan = data.plan;
  const go = async (action: "start" | "stop") => {
    if (busy) return;
    setBusy(true);
    try {
      await act({ cwd, workspaceId, action });
      toast.show(action === "start" ? t("Auto-Run started") : t("Stopping after the current task"));
      void q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <Label c={c} count={plan?.total}>
        {t("Plan")}
      </Label>
      {plan ? (
        <View style={{ gap: 4 }}>
          <View style={{ height: 4, borderRadius: R.chip, backgroundColor: alpha(c.foreground, 0.08), overflow: "hidden" }}>
            <View style={{ width: `${Math.round((plan.done / Math.max(1, plan.total)) * 100)}%`, height: 4, backgroundColor: c.accent }} />
          </View>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("{done} of {total} done", { done: plan.done, total: plan.total })}</Text>
          {plan.next ? (
            <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12, fontFamily: SANS }}>
              {`${plan.human ? t("Waiting for you:") : t("Next:")} ${plan.next}`}
            </Text>
          ) : null}
        </View>
      ) : null}
      {st ? (
        <Text style={{ color: st.state === "failed" ? c.statusDanger : st.state === "paused" ? c.statusWarning : c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {`${st.message}${st.state !== "running" ? `  ·  ${t(ago(st.log[st.log.length - 1]?.at ?? st.startedAt))}` : ""}`}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", gap: 6 }}>
        {running ? (
          <Chip c={c} icon="Square" label={t("Stop Auto-Run")} busy={busy} disabled={busy} onPress={() => void go("stop")} />
        ) : plan?.next ? (
          <Chip
            c={c}
            icon="ListChecks"
            label={t("Auto-Run plan")}
            busy={busy}
            disabled={busy || plan.human}
            onPress={() => void go("start")}
            accessibilityLabel={t("A fresh agent per open task; Faro runs the check and commits each pass")}
          />
        ) : null}
      </View>
    </View>
  );
}

// ── Claims ──

export function ClaimsSection({ c, cwd, hostId, busy }: { c: Colors; cwd: string; hostId: string; busy: boolean }) {
  const t = useT();
  const read = useRpc(readClaims);
  const q = useQuery({ queryKey: ["faro-claims", hostId, cwd], queryFn: () => read({ cwd }), enabled: !!cwd && busy, refetchInterval: busy ? 10_000 : false });
  const list = q.data?.claims ?? [];
  if (!busy || !list.length) return null;
  return (
    <View style={{ gap: 4 }}>
      <Label c={c} count={list.length}>
        {t("Claimed files")}
      </Label>
      {list.slice(0, 12).map((cl) => (
        <View key={`${cl.agentId}:${cl.path}`} style={{ flexDirection: "row", gap: 8, paddingHorizontal: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
            {cl.path}
          </Text>
          <Text numberOfLines={1} style={{ maxWidth: 140, color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
            {cl.title}
          </Text>
        </View>
      ))}
    </View>
  );
}

// ── Review diff ──

/** A diff whose lines take a note each; notes collect in the panel and go to the agent as one message. */
export function ReviewDiff({
  c,
  path,
  diff,
  cut,
  notes,
  onAdd,
  onRemove,
  canReview,
}: {
  c: Colors;
  path: string;
  diff: string;
  cut: boolean;
  notes: readonly ReviewNote[];
  onAdd: (note: ReviewNote) => void;
  /** Removes a note shown under its line. */
  onRemove?: (note: ReviewNote) => void;
  canReview: boolean;
}) {
  const t = useT();
  const lines = useMemo(() => diffLines(diff), [diff]);
  const [editing, setEditing] = useState<number | null>(null);
  const [text, setText] = useState("");
  const sideOf = (l: DiffLine) => (l.newNo !== null ? "new" : "old");
  const mine = notes.filter((n) => n.path === path);
  const save = () => {
    if (editing === null || !text.trim()) return;
    const l = lines[editing]!;
    onAdd({ path, line: l.newNo ?? l.oldNo, side: sideOf(l), excerpt: excerptAround(lines, editing), note: text.trim() });
    setText("");
    setEditing(null);
  };
  return (
    <View style={{ gap: 6 }}>
      {canReview ? <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{t("Click a line number to leave a note. The code stays selectable.")}</Text> : null}
      <ScrollView style={{ maxHeight: 360 }} nestedScrollEnabled>
        <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ flexDirection: "column", minWidth: "100%" }}>
          {lines.map((l, i) => {
            const color = l.kind === "add" ? c.statusSuccess : l.kind === "del" ? c.statusDanger : l.kind === "hunk" ? c.accent : c.foregroundMuted;
            const commentable = canReview && (l.kind === "add" || l.kind === "del" || l.kind === "ctx");
            const here = commentable ? mine.filter((n) => n.side === sideOf(l) && n.line === (l.newNo ?? l.oldNo)) : [];
            // Whole-row tints, like a code review tool; the line under a note or the editor gets the accent.
            const bg = editing === i || here.length ? alpha(c.accent, 0.12) : l.kind === "add" ? alpha(c.statusSuccess, 0.08) : l.kind === "del" ? alpha(c.statusDanger, 0.08) : "transparent";
            return (
              <View key={i}>
                <View style={{ flexDirection: "row", backgroundColor: bg }}>
                  <GutterButton
                    c={c}
                    no={l.newNo ?? l.oldNo}
                    active={editing === i}
                    enabled={commentable}
                    label={t("Comment on line {n}", { n: l.newNo ?? l.oldNo ?? "" })}
                    onPress={() => {
                      setEditing(editing === i ? null : i);
                      setText("");
                    }}
                  />
                  {/* Plain selectable text: dragging across it to copy never opens a note. */}
                  <Text selectable style={{ color, fontSize: 11, lineHeight: 16, fontFamily: MONO, paddingRight: 10 }}>
                    {l.text || " "}
                  </Text>
                </View>
                {here.map((n, k) => (
                  <View key={k} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, marginLeft: 40, marginVertical: 3, paddingVertical: 5, paddingHorizontal: 8, maxWidth: 520, borderRadius: R.control, backgroundColor: alpha(c.accent, 0.1) }}>
                    <Icon name="MessageSquare" size={12} color={c.accent} />
                    <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
                      {n.note}
                    </Text>
                    {onRemove ? <IconButton c={c} icon="X" label={t("Remove this note")} size={20} onPress={() => onRemove(n)} /> : null}
                  </View>
                ))}
                {editing === i ? (
                  <View style={{ paddingVertical: 6, paddingLeft: 40, paddingRight: 6 }}>
                    <InlineInput
                      c={c}
                      value={text}
                      onChange={setText}
                      onSubmit={save}
                      onCancel={() => {
                        setEditing(null);
                        setText("");
                      }}
                      placeholder={t("What should change here?")}
                      submitLabel={t("Add")}
                      submitIcon="Plus"
                      maxWidth={560}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
          {cut ? <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{`… ${t("(cut)")}`}</Text> : null}
        </ScrollView>
      </ScrollView>
    </View>
  );
}

/** The line number, which becomes an accent "+" under the pointer: the one place a note starts. */
function GutterButton({ c, no, active, enabled, label, onPress }: { c: Colors; no: number | null; active: boolean; enabled: boolean; label: string; onPress: () => void }) {
  const ease = useEase("background-color, color", 120);
  const number = (
    <Text style={{ color: alpha(c.foregroundMuted, 0.7), fontSize: 10.5, lineHeight: 16, fontFamily: MONO, textAlign: "right" }}>{no ?? ""}</Text>
  );
  const box = { width: 40, alignItems: "flex-end", justifyContent: "center", paddingRight: 8 } as ViewStyle;
  if (!enabled) return <View style={box}>{number}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={box}>
      {(st) =>
        (st as Hover).hovered || active ? (
          <View style={[{ width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: active ? c.accent : alpha(c.accent, 0.85) }, ease]}>
            <Icon name={active ? "X" : "Plus"} size={11} color={c.accentForeground} />
          </View>
        ) : (
          number
        )
      }
    </Pressable>
  );
}

export function ReviewBar({ c, notes, onRemove, onClear, onSend, busy }: { c: Colors; notes: readonly ReviewNote[]; onRemove: (i: number) => void; onClear: () => void; onSend: () => void; busy: boolean }) {
  const t = useT();
  if (!notes.length) return null;
  return (
    <Note c={c} tone={c.accent} icon="MessagesSquare" title={notes.length === 1 ? t("1 review note") : t("{n} review notes", { n: notes.length })}>
      {notes.map((n, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>
            <Text style={{ fontFamily: MONO, color: c.foregroundMuted }}>{`${n.path.split("/").pop()}${n.line ? `:${n.line}` : ""} `}</Text>
            {n.note}
          </Text>
          <IconButton c={c} icon="X" label={t("Remove this note")} size={20} onPress={() => onRemove(i)} />
        </View>
      ))}
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Chip c={c} icon="Send" label={t("Send review ({n})", { n: notes.length })} busy={busy} disabled={busy} onPress={onSend} />
        <Chip c={c} icon="Trash2" label={t("Discard")} disabled={busy} onPress={onClear} />
      </View>
    </Note>
  );
}

export { reviewMessage };

// ── Handover ──

export function HandoverRow({ c, cwd, leadId, editor, file, leadRunning }: { c: Colors; cwd: string; leadId: string | null; editor: string; file: string | null; leadRunning: boolean }) {
  const t = useT();
  const back = useRpc(handBack);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const target = file ? `${cwd.replace(/[\\/]+$/, "")}/${file}` : cwd;
  const url = editorUrl(editor, target);
  if (!url && !leadId) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {url ? (
        <Chip
          c={c}
          icon="SquareArrowOutUpRight"
          label={file ? t("Open file in editor") : t("Open in editor")}
          onPress={() => void openExternal(url).catch((e) => toast.error(errText(e)))}
          accessibilityLabel={t("Open {target} in {editor}", { target: file ?? t("the folder"), editor })}
        />
      ) : null}
      {leadId ? (
        <Chip
          c={c}
          icon="Undo2"
          label={t("Hand back to agent")}
          busy={busy}
          disabled={busy || leadRunning}
          onPress={() => {
            setBusy(true);
            void back({ agentId: leadId })
              .then((r) => toast.show(r.message))
              .catch((e) => toast.error(errText(e)))
              .finally(() => setBusy(false));
          }}
          accessibilityLabel={t("Send the agent what you changed by hand since its last turn")}
        />
      ) : null}
    </View>
  );
}

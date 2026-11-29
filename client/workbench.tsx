/**
 * Overview panel sections added in 1.7.0: the worktree Faro set up, the branch's pull request and
 * CI, Auto-Run of .faro/plan.md, file claims, a diff you can comment line by line (sent as one
 * review), and the handover to your editor and back.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { autorunAction, handBack, prAction, readClaims, readPr, worktreeSetup, worktreeStatus } from "../shared/contracts";
import { diffLines, editorUrl, excerptAround, reviewMessage, type ReviewNote } from "./logic";
import { MONO, R, ago, alpha, type Colors, type Hover } from "./tokens";
import { Chip, IconButton, Label, Loading, useArm } from "./ui";
import { openExternal } from "./web";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Note({ c, tone, icon, title, children }: { c: Colors; tone: string; icon: string; title: string; children?: React.ReactNode }) {
  return (
    <View style={{ gap: 6, padding: 10, borderRadius: R.control, backgroundColor: alpha(tone, 0.1) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name={icon} size={14} color={tone} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

// ── Worktree ──

export function WorktreeCard({ c, cwd, hostId }: { c: Colors; cwd: string; hostId: string }) {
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
      <Label c={c}>Worktree</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {rec.port ? <Chip c={c} icon="Network" label={`PORT ${rec.port}`} mono accessibilityLabel={`Ports ${rec.port} to ${rec.port + 9} are this worktree's (FARO_PORT, PORT)`} /> : null}
        {rec.copied.length ? <Chip c={c} icon="Copy" label={`${rec.copied.length} copied`} accessibilityLabel={`Copied from the source repo: ${rec.copied.join(", ")}`} /> : null}
        {rec.missing.length ? <Chip c={c} icon="FileX" label={`${rec.missing.length} missing`} accessibilityLabel={`Not found in the source repo: ${rec.missing.join(", ")}`} /> : null}
      </View>
      {setup ? (
        <Note c={c} tone={tone} icon={setup.state === "failed" ? "CircleX" : setup.state === "running" ? "LoaderCircle" : "CircleCheck"} title={setup.state === "running" ? "Setting up…" : setup.state === "ok" ? `Setup done in ${Math.max(1, Math.round(setup.ms / 1000))} s` : "Setup failed"}>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>
            {setup.command}
          </Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            {setup.output ? <Chip c={c} icon="ScrollText" label={showOutput ? "Hide output" : "Output"} onPress={() => setShowOutput((v) => !v)} /> : null}
            {setup.state !== "running" ? (
              <Chip
                c={c}
                icon="RotateCcw"
                label="Run again"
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
        <Label c={c}>Pull request</Label>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{s.reason ?? "No pull request for this branch yet."}</Text>
      </View>
    );
  }
  const pr = s.pr;
  const { checks } = s;
  const tone = checks.failing ? c.statusDanger : checks.pending ? c.statusWarning : c.statusSuccess;
  const open = pr.state === "OPEN";
  return (
    <View style={{ gap: 8 }}>
      <Label c={c} trailing={<IconButton c={c} icon="RefreshCw" label="Refresh the PR" size={22} onPress={() => void q.refetch()} />}>
        Pull request
      </Label>
      <Pressable accessibilityRole="link" accessibilityLabel={`Open PR #${pr.number} on GitHub`} onPress={() => void openExternal(pr.url)} style={(st) => ({ gap: 2, padding: 8, borderRadius: R.control, backgroundColor: (st as Hover).hovered ? c.surface2 : "transparent" })}>
        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>
          {`#${pr.number} ${pr.title}`}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
          {[pr.draft ? "draft" : pr.state.toLowerCase(), pr.review ? pr.review.toLowerCase().replace(/_/g, " ") : null, pr.mergeable === "CONFLICTING" ? "conflicts" : null].filter(Boolean).join("  ·  ")}
        </Text>
      </Pressable>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <Icon name={checks.failing ? "CircleX" : checks.pending ? "LoaderCircle" : "CircleCheck"} size={13} color={tone} />
        <Text style={{ color: c.foreground, fontSize: 12 }}>
          {[checks.passing ? `${checks.passing} passing` : null, checks.failing ? `${checks.failing} failing` : null, checks.pending ? `${checks.pending} running` : null].filter(Boolean).join(", ") || "No checks"}
        </Text>
      </View>
      {checks.failed.length ? (
        <Text numberOfLines={2} style={{ color: c.statusDanger, fontSize: 11.5, fontFamily: MONO }}>
          {checks.failed.slice(0, 4).join(", ")}
        </Text>
      ) : null}
      {s.threads.length ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{`${s.threads.length} unresolved review comment${s.threads.length === 1 ? "" : "s"}`}</Text>
          {s.threads.slice(0, 4).map((t, i) => (
            <Text key={i} numberOfLines={2} style={{ color: c.foreground, fontSize: 11.5 }}>
              <Text style={{ fontFamily: MONO, color: c.foregroundMuted }}>{`${t.path}${t.line ? `:${t.line}` : ""} `}</Text>
              {`${t.author}: ${t.body}`}
            </Text>
          ))}
        </View>
      ) : null}
      {s.watching ? <Text style={{ color: c.accent, fontSize: 11.5 }}>{`Watching until green · ${s.watching.attempts}/${s.watching.max} fixes sent`}</Text> : null}
      {open ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {checks.failing && leadId ? <Chip c={c} icon="Wrench" label="Fix CI" busy={busy === "fix"} disabled={!!busy} onPress={() => void run("fix")} accessibilityLabel="Send the failed job's log to the agent" /> : null}
          {s.threads.length && leadId ? <Chip c={c} icon="MessageSquareReply" label="Address review" busy={busy === "review"} disabled={!!busy} onPress={() => void run("review")} /> : null}
          {s.watching ? (
            <Chip c={c} icon="EyeOff" label="Stop watching" busy={busy === "unwatch"} disabled={!!busy} onPress={() => void run("unwatch")} />
          ) : leadId ? (
            <Chip c={c} icon="Eye" label="Watch until green" busy={busy === "watch"} disabled={!!busy} onPress={() => void run("watch")} accessibilityLabel="Faro checks every two minutes and sends each new failure to the agent, up to the limit in Settings" />
          ) : null}
          <Chip
            c={c}
            icon="GitMerge"
            label={mergeArm.armed ? "Tap again to merge" : "Merge"}
            busy={busy === "merge"}
            disabled={!!busy || checks.failing > 0 || checks.pending > 0 || pr.draft || pr.mergeable === "CONFLICTING"}
            onPress={() => void run("merge")}
            accessibilityLabel="Squash-merge with the GitHub CLI"
          />
        </View>
      ) : null}
    </View>
  );
}

// ── Auto-Run ──

export function AutoRunSection({ c, cwd, hostId, workspaceId }: { c: Colors; cwd: string; hostId: string; workspaceId: string }) {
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
      toast.show(action === "start" ? "Auto-Run started" : "Stopping after the current task");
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
        Plan
      </Label>
      {plan ? (
        <View style={{ gap: 4 }}>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.08), overflow: "hidden" }}>
            <View style={{ width: `${Math.round((plan.done / Math.max(1, plan.total)) * 100)}%`, height: 4, backgroundColor: c.accent }} />
          </View>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{`${plan.done} of ${plan.total} done`}</Text>
          {plan.next ? (
            <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12 }}>
              {`${plan.human ? "Waiting for you: " : "Next: "}${plan.next}`}
            </Text>
          ) : null}
        </View>
      ) : null}
      {st ? (
        <Text style={{ color: st.state === "failed" ? c.statusDanger : st.state === "paused" ? c.statusWarning : c.foregroundMuted, fontSize: 11.5 }}>
          {`${st.message}${st.state !== "running" ? `  ·  ${ago(st.log[st.log.length - 1]?.at ?? st.startedAt)}` : ""}`}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", gap: 6 }}>
        {running ? (
          <Chip c={c} icon="Square" label="Stop Auto-Run" busy={busy} disabled={busy} onPress={() => void go("stop")} />
        ) : plan?.next ? (
          <Chip
            c={c}
            icon="ListChecks"
            label="Auto-Run plan"
            busy={busy}
            disabled={busy || plan.human}
            onPress={() => void go("start")}
            accessibilityLabel="A fresh agent per open task; Faro runs the check and commits each pass"
          />
        ) : null}
      </View>
    </View>
  );
}

// ── Claims ──

export function ClaimsSection({ c, cwd, hostId, busy }: { c: Colors; cwd: string; hostId: string; busy: boolean }) {
  const read = useRpc(readClaims);
  const q = useQuery({ queryKey: ["faro-claims", hostId, cwd], queryFn: () => read({ cwd }), enabled: !!cwd && busy, refetchInterval: busy ? 10_000 : false });
  const list = q.data?.claims ?? [];
  if (!busy || !list.length) return null;
  return (
    <View style={{ gap: 4 }}>
      <Label c={c} count={list.length}>
        Claimed files
      </Label>
      {list.slice(0, 12).map((cl) => (
        <View key={`${cl.agentId}:${cl.path}`} style={{ flexDirection: "row", gap: 8, paddingHorizontal: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
            {cl.path}
          </Text>
          <Text numberOfLines={1} style={{ maxWidth: 140, color: c.foregroundMuted, fontSize: 11 }}>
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
  canReview,
}: {
  c: Colors;
  path: string;
  diff: string;
  cut: boolean;
  notes: readonly ReviewNote[];
  onAdd: (note: ReviewNote) => void;
  canReview: boolean;
}) {
  const lines = useMemo(() => diffLines(diff), [diff]);
  const [editing, setEditing] = useState<number | null>(null);
  const [text, setText] = useState("");
  const noted = new Set(notes.filter((n) => n.path === path).map((n) => `${n.side}:${n.line}`));
  const save = () => {
    if (editing === null || !text.trim()) return;
    const l = lines[editing]!;
    onAdd({ path, line: l.newNo ?? l.oldNo, side: l.newNo !== null ? "new" : "old", excerpt: excerptAround(lines, editing), note: text.trim() });
    setText("");
    setEditing(null);
  };
  return (
    <ScrollView style={{ maxHeight: 360 }} nestedScrollEnabled>
      <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ flexDirection: "column", minWidth: "100%" }}>
        {lines.map((l, i) => {
          const color = l.kind === "add" ? c.statusSuccess : l.kind === "del" ? c.statusDanger : l.kind === "hunk" ? c.accent : c.foregroundMuted;
          const commentable = canReview && (l.kind === "add" || l.kind === "del" || l.kind === "ctx");
          const has = noted.has(`${l.newNo !== null ? "new" : "old"}:${l.newNo ?? l.oldNo}`);
          return (
            <View key={i}>
              <Pressable
                disabled={!commentable}
                accessibilityRole={commentable ? "button" : undefined}
                accessibilityLabel={commentable ? `Comment on line ${l.newNo ?? l.oldNo}` : undefined}
                onPress={() => {
                  setEditing(editing === i ? null : i);
                  setText("");
                }}
                style={(st) => ({ flexDirection: "row", backgroundColor: editing === i || has ? alpha(c.accent, 0.12) : (st as Hover).hovered && commentable ? alpha(c.foreground, 0.05) : "transparent" })}
              >
                <Text style={{ width: 34, color: alpha(c.foregroundMuted, 0.7), fontSize: 10.5, lineHeight: 15, fontFamily: MONO, textAlign: "right", paddingRight: 6 }}>
                  {l.newNo ?? l.oldNo ?? ""}
                </Text>
                <Text selectable style={{ color, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                  {l.text || " "}
                </Text>
              </Pressable>
              {editing === i ? (
                <View style={{ flexDirection: "row", gap: 6, alignItems: "center", padding: 6, maxWidth: 520 }}>
                  <TextInput
                    autoFocus
                    value={text}
                    onChangeText={setText}
                    onSubmitEditing={save}
                    placeholder="What should change here?"
                    placeholderTextColor={c.foregroundMuted}
                    style={{ flex: 1, minWidth: 200, color: c.foreground, fontSize: 12, paddingVertical: 6, paddingHorizontal: 8, borderRadius: R.control, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}
                  />
                  <Chip c={c} icon="Plus" label="Add" disabled={!text.trim()} onPress={save} />
                </View>
              ) : null}
            </View>
          );
        })}
        {cut ? <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>… (cut)</Text> : null}
      </ScrollView>
    </ScrollView>
  );
}

export function ReviewBar({ c, notes, onRemove, onClear, onSend, busy }: { c: Colors; notes: readonly ReviewNote[]; onRemove: (i: number) => void; onClear: () => void; onSend: () => void; busy: boolean }) {
  if (!notes.length) return null;
  return (
    <Note c={c} tone={c.accent} icon="MessagesSquare" title={`${notes.length} review note${notes.length === 1 ? "" : "s"}`}>
      {notes.map((n, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5 }}>
            <Text style={{ fontFamily: MONO, color: c.foregroundMuted }}>{`${n.path.split("/").pop()}${n.line ? `:${n.line}` : ""} `}</Text>
            {n.note}
          </Text>
          <IconButton c={c} icon="X" label="Remove this note" size={20} onPress={() => onRemove(i)} />
        </View>
      ))}
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Chip c={c} icon="Send" label={`Send review (${notes.length})`} busy={busy} disabled={busy} onPress={onSend} />
        <Chip c={c} icon="Trash2" label="Discard" disabled={busy} onPress={onClear} />
      </View>
    </Note>
  );
}

export { reviewMessage };

// ── Handover ──

export function HandoverRow({ c, cwd, leadId, editor, file, leadRunning }: { c: Colors; cwd: string; leadId: string | null; editor: string; file: string | null; leadRunning: boolean }) {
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
          label={file ? "Open file in editor" : "Open in editor"}
          onPress={() => void openExternal(url).catch((e) => toast.error(errText(e)))}
          accessibilityLabel={`Open ${file ?? "the folder"} in ${editor}`}
        />
      ) : null}
      {leadId ? (
        <Chip
          c={c}
          icon="Undo2"
          label="Hand back to agent"
          busy={busy}
          disabled={busy || leadRunning}
          onPress={() => {
            setBusy(true);
            void back({ agentId: leadId })
              .then((r) => toast.show(r.message))
              .catch((e) => toast.error(errText(e)))
              .finally(() => setBusy(false));
          }}
          accessibilityLabel="Send the agent what you changed by hand since its last turn"
        />
      ) : null}
    </View>
  );
}

/**
 * Overview panel sections added in 1.7.0: the worktree Faro set up, the branch's pull request and
 * CI, Auto-Run of .faro/plan.md, file claims, a diff you can comment line by line (sent as one
 * review), and the handover to your editor and back.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { autorunAction, handBack, prAction, readClaims, readPr, worktreeSetup, worktreeStatus } from "../shared/contracts";
import { useT } from "./i18n";
import { diffLines, editorUrl, excerptAround, reviewMessage, type DiffLine, type ReviewNote } from "./logic";
import { Chevron, Collapse, Fold, useTooltip } from "./motion";
import { openAgent } from "./nav";
import { MONO, R, SANS, ago, alpha, hairline, isLight, type Colors, type Hover } from "./tokens";
import { Chip, IconButton, InlineInput, Label, Loading, PixelLoader, Progress, Sheen, listGlass, useArm, useEase } from "./ui";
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

/**
 * A status note on the panel's own glass, with its tone washed over it: a hairline edge and the
 * same surface as the cards around it, so a result or a warning reads as part of the panel.
 */
export function TintCard({ c, tone, gap = 6, children }: { c: Colors; tone: string; gap?: number; children?: ReactNode }) {
  return (
    <View style={[listGlass(c), { gap, padding: 12, borderRadius: R.card, overflow: "hidden" }]}>
      <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: alpha(tone, 0.1) }} />
      <Sheen c={c} />
      {children}
    </View>
  );
}

function Note({ c, tone, icon, title, loading, children }: { c: Colors; tone: string; icon: string; title: string; loading?: boolean; children?: ReactNode }) {
  return (
    <TintCard c={c} tone={tone}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {loading ? (
          <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
            <PixelLoader color={tone} size={3} />
          </View>
        ) : (
          <Icon name={icon} size={14} color={tone} />
        )}
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
      </View>
      {children}
    </TintCard>
  );
}

/** "Show all (n)" under a list cut to its first few. */
function MoreLink({ c, open, n, onPress }: { c: Colors; open: boolean; n: number; onPress: () => void }) {
  const t = useT();
  const ease = useEase("opacity, transform", 120);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={(st) => [{ alignSelf: "flex-start", paddingVertical: 2, opacity: (st as Hover).hovered ? 0.7 : 1, transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }] } as ViewStyle, ease]}
    >
      <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{open ? t("Show fewer") : t("Show all ({n})", { n })}</Text>
    </Pressable>
  );
}

/** A chip armed for a second tap that can't be undone: the danger tone says so before it lands. */
function DangerChip({ c, icon, label, disabled, onPress, accessibilityLabel }: { c: Colors; icon: string; label: string; disabled?: boolean; onPress: () => void; accessibilityLabel?: string }) {
  const ease = useEase("background-color, transform", 140);
  const light = isLight(c.surface0);
  const tone = c.statusDanger;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        paddingHorizontal: 12,
        borderRadius: R.chip,
        backgroundColor: alpha(tone, !disabled && (st as Hover).hovered ? (light ? 0.18 : 0.3) : light ? 0.12 : 0.22),
        opacity: disabled ? 0.45 : 1,
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name={icon} size={13} color={tone} />
      <Text numberOfLines={1} style={{ color: tone, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
        {label}
      </Text>
    </Pressable>
  );
}

// ── Worktree ──

export function WorktreeCard({ c, cwd, hostId }: { c: Colors; cwd: string; hostId: string }) {
  const t = useT();
  const read = useRpc(worktreeStatus);
  const rerun = useRpc(worktreeSetup);
  const toast = useToast();
  const [showOutput, setShowOutput] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  /** The file list open under the chips; the kind stays while it folds shut, so it never empties first. */
  const [files, setFiles] = useState<{ kind: "copied" | "missing"; open: boolean }>({ kind: "copied", open: false });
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
  const port = rec.port;
  const toggleFiles = (kind: "copied" | "missing") => setFiles((cur) => ({ kind, open: !(cur.open && cur.kind === kind) }));
  const listed = rec[files.kind];
  return (
    <View style={{ gap: 8 }}>
      <Label c={c}>{t("Worktree")}</Label>
      <View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {port ? (
            <Chip
              c={c}
              icon="Network"
              label={`PORT ${port}`}
              mono
              onPress={() => void openExternal(`http://localhost:${port}`).catch((e) => toast.error(errText(e)))}
              accessibilityLabel={t("Open localhost:{port} on this device (a remote host's server isn't there). Ports {from} to {to} are this worktree's (FARO_PORT, PORT)", { port, from: port, to: port + 9 })}
            />
          ) : null}
          {rec.copied.length ? (
            <Chip
              c={c}
              icon="Copy"
              label={t("{n} copied", { n: rec.copied.length })}
              active={files.open && files.kind === "copied"}
              onPress={() => toggleFiles("copied")}
              accessibilityLabel={t("Copied from the source repo: {files}", { files: rec.copied.join(", ") })}
            />
          ) : null}
          {rec.missing.length ? (
            <Chip
              c={c}
              icon="FileX"
              label={t("{n} missing", { n: rec.missing.length })}
              active={files.open && files.kind === "missing"}
              onPress={() => toggleFiles("missing")}
              accessibilityLabel={t("Not found in the source repo: {files}", { files: rec.missing.join(", ") })}
            />
          ) : null}
        </View>
        <Collapse open={files.open && listed.length > 0}>
          <View style={{ paddingTop: 8 }}>
            <View style={{ gap: 3, paddingVertical: 8, paddingHorizontal: 10, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.04) }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{files.kind === "copied" ? t("Copied from the source repo") : t("Not found in the source repo")}</Text>
              <ScrollView style={{ maxHeight: 160 }} nestedScrollEnabled>
                {listed.map((f) => (
                  <Text key={f} selectable numberOfLines={1} style={{ color: files.kind === "missing" ? c.foregroundMuted : c.foreground, fontSize: 11.5, lineHeight: 17, fontFamily: MONO }}>
                    {f}
                  </Text>
                ))}
              </ScrollView>
            </View>
          </View>
        </Collapse>
      </View>
      {setup ? (
        <Note
          c={c}
          tone={tone}
          icon={setup.state === "failed" ? "CircleX" : "CircleCheck"}
          loading={setup.state === "running"}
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
                busy={rerunning}
                disabled={rerunning}
                onPress={() => {
                  setRerunning(true);
                  // Busy until the record says "running", so the chip never flickers back first.
                  void rerun({ cwd })
                    .then(async (r) => {
                      toast.show(r.message);
                      await q.refetch();
                    })
                    .catch((e) => toast.error(errText(e)))
                    .finally(() => setRerunning(false));
                }}
              />
            ) : null}
          </View>
          <Fold open={showOutput && !!setup.output} gap={6}>
            <ScrollView style={{ maxHeight: 200 }} nestedScrollEnabled>
              <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                {setup.output}
              </Text>
            </ScrollView>
          </Fold>
        </Note>
      ) : null}
    </View>
  );
}

// ── Pull request ──

/** How many failed checks or review comments show before "Show all". */
const PR_SHOWN = 4;

type Thread = { path: string; line: number | null; author: string; body: string };

export function PrSection({ c, cwd, hostId, leadId, ahead, editor }: { c: Colors; cwd: string; hostId: string; leadId: string | null; ahead: number; editor: string }) {
  const t = useT();
  const read = useRpc(readPr);
  const act = useRpc(prAction);
  const toast = useToast();
  const mergeArm = useArm();
  const [busy, setBusy] = useState<string | null>(null);
  const [allChecks, setAllChecks] = useState(false);
  const [allThreads, setAllThreads] = useState(false);
  const press = useEase("transform, background-color", 140);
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
  const root = cwd.replace(/[\\/]+$/, "");
  /** A review comment; with a path and an editor set, a tap opens the file at its line. */
  const thread = (th: Thread, i: number) => {
    const where = `${th.path}${th.line ? `:${th.line}` : ""}`;
    const body = (
      <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>
        <Text style={{ fontFamily: MONO, color: c.foregroundMuted }}>{`${where} `}</Text>
        {`${th.author}: ${th.body}`}
      </Text>
    );
    const url = th.path ? editorUrl(editor, `${root}/${th.path}`, th.line) : null;
    if (!url) return <View key={i}>{body}</View>;
    return (
      <Pressable
        key={i}
        accessibilityRole="link"
        accessibilityLabel={t("Open {target} in {editor}", { target: where, editor })}
        onPress={() => void openExternal(url).catch((e) => toast.error(errText(e)))}
        style={(st) => [{
          marginHorizontal: -4,
          paddingHorizontal: 4,
          paddingVertical: 1,
          borderRadius: R.badge,
          backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
          transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
        } as ViewStyle, press]}
      >
        {body}
      </Pressable>
    );
  };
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
            {checks.pending && !checks.failing ? (
              <View style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center" }}>
                <PixelLoader color={tone} size={2.5} />
              </View>
            ) : (
              <Icon name={checks.failing ? "CircleX" : "CircleCheck"} size={13} color={tone} />
            )}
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
            <View style={{ gap: 2 }}>
              <Text numberOfLines={allChecks ? undefined : 2} style={{ color: c.statusDanger, fontSize: 11.5, fontFamily: MONO }}>
                {(allChecks ? checks.failed : checks.failed.slice(0, PR_SHOWN)).join(", ")}
              </Text>
              {checks.failed.length > PR_SHOWN ? <MoreLink c={c} open={allChecks} n={checks.failed.length} onPress={() => setAllChecks((v) => !v)} /> : null}
            </View>
          ) : null}
          {s.threads.length ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
                {s.threads.length === 1 ? t("1 unresolved review comment") : t("{n} unresolved review comments", { n: s.threads.length })}
              </Text>
              {s.threads.slice(0, PR_SHOWN).map(thread)}
              {s.threads.length > PR_SHOWN ? (
                <>
                  <Fold open={allThreads} gap={4}>
                    {s.threads.slice(PR_SHOWN).map((th, i) => thread(th, PR_SHOWN + i))}
                  </Fold>
                  <MoreLink c={c} open={allThreads} n={s.threads.length} onPress={() => setAllThreads((v) => !v)} />
                </>
              ) : null}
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
          {mergeArm.armed ? (
            <>
              <DangerChip
                c={c}
                icon="GitMerge"
                label={t("Tap again to merge")}
                disabled={!!busy || checks.failing > 0 || checks.pending > 0 || pr.draft || pr.mergeable === "CONFLICTING"}
                onPress={() => void run("merge")}
                accessibilityLabel={t("Squash-merge with the GitHub CLI")}
              />
              <Chip c={c} label={t("Cancel")} onPress={mergeArm.disarm} />
            </>
          ) : (
            <Chip
              c={c}
              icon="GitMerge"
              label={t("Merge")}
              busy={busy === "merge"}
              disabled={!!busy || checks.failing > 0 || checks.pending > 0 || pr.draft || pr.mergeable === "CONFLICTING"}
              onPress={() => void run("merge")}
              accessibilityLabel={t("Squash-merge with the GitHub CLI")}
            />
          )}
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
  const [showLog, setShowLog] = useState(false);
  const press = useEase("opacity, transform", 120);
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
  // The task's agent while it works, or while a paused run waits on it (a permission, a failing check).
  const agentId = st && (running || st.state === "paused") ? st.agentId : null;
  const log = st?.log ?? [];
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
          <Progress c={c} value={plan.done / Math.max(1, plan.total)} />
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
      {log.length ? (
        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Run log")}
            accessibilityState={{ expanded: showLog }}
            onPress={() => setShowLog((v) => !v)}
            style={(s) => [{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              alignSelf: "flex-start",
              paddingVertical: 2,
              opacity: (s as Hover).hovered ? 0.7 : 1,
              transform: [{ scale: (s as Hover).pressed ? 0.985 : 1 }],
            } as ViewStyle, press]}
          >
            <Chevron open={showLog} color={c.foregroundMuted} size={13} from={-90} to={0} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Run log")}</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, opacity: 0.6, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{log.length}</Text>
          </Pressable>
          <Collapse open={showLog}>
            <View style={{ gap: 4, paddingTop: 6, paddingLeft: 2 }}>
              {log.map((e, i) => {
                // The daemon's own lines: a pass or a failed check gets its mark, the rest a dot.
                const passed = /check passed/.test(e.text);
                const failed = /check failed/.test(e.text);
                return (
                  <View key={`${e.at}:${i}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                    <View style={{ width: 12, height: 16, alignItems: "center", justifyContent: "center" }}>
                      {passed ? (
                        <Icon name="CircleCheck" size={12} color={c.statusSuccess} />
                      ) : failed ? (
                        <Icon name="CircleX" size={12} color={c.statusDanger} />
                      ) : (
                        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: alpha(c.foregroundMuted, 0.6) }} />
                      )}
                    </View>
                    <Text style={{ flex: 1, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{e.text}</Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t(ago(e.at))}</Text>
                  </View>
                );
              })}
            </View>
          </Collapse>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {agentId ? (
          <Chip
            c={c}
            icon="ArrowUpRight"
            label={running ? t("Open running agent") : t("Open agent")}
            onPress={() => {
              if (!openAgent(agentId, hostId)) toast.error(t("Couldn't open that agent here."));
            }}
          />
        ) : null}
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
  onEdit,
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
  /** Rewrites a note shown under its line; it keeps its place in the review. */
  onEdit?: (note: ReviewNote, next: ReviewNote) => void;
  canReview: boolean;
}) {
  const t = useT();
  const lines = useMemo(() => diffLines(diff), [diff]);
  const [editing, setEditing] = useState<number | null>(null);
  /** The note being rewritten in the field (hidden from its line meanwhile); null for a new one. */
  const [rewriting, setRewriting] = useState<ReviewNote | null>(null);
  const [text, setText] = useState("");
  // Old | new numbers when the hunk headers number both sides; a new or deleted file keeps one column.
  const twin = useMemo(() => lines.some((l) => l.oldNo !== null) && lines.some((l) => l.newNo !== null), [lines]);
  const gutter = twin ? 2 * GUTTER_TWIN : GUTTER_ONE;
  const sideOf = (l: DiffLine) => (l.newNo !== null ? "new" : "old");
  const mine = notes.filter((n) => n.path === path);
  const close = () => {
    setEditing(null);
    setRewriting(null);
    setText("");
  };
  const save = () => {
    if (editing === null || !text.trim()) return;
    if (rewriting && onEdit) onEdit(rewriting, { ...rewriting, note: text.trim() });
    else {
      const l = lines[editing]!;
      onAdd({ path, line: l.newNo ?? l.oldNo, side: sideOf(l), excerpt: excerptAround(lines, editing), note: text.trim() });
    }
    close();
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
                    oldNo={l.oldNo}
                    newNo={l.newNo}
                    twin={twin}
                    active={editing === i}
                    enabled={commentable}
                    label={t("Comment on line {n}", { n: l.newNo ?? l.oldNo ?? "" })}
                    onPress={() => {
                      if (editing === i) close();
                      else {
                        setEditing(i);
                        setRewriting(null);
                        setText("");
                      }
                    }}
                  />
                  {/* Plain selectable text: dragging across it to copy never opens a note. */}
                  <Text selectable style={{ color, fontSize: 11, lineHeight: 16, fontFamily: MONO, paddingRight: 10 }}>
                    {l.text || " "}
                  </Text>
                </View>
                {here.map((n, k) =>
                  n === rewriting ? null : (
                    <View key={k} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, marginLeft: gutter, marginVertical: 3, paddingVertical: 5, paddingHorizontal: 8, maxWidth: 520, borderRadius: R.control, backgroundColor: alpha(c.accent, 0.1) }}>
                      <Icon name="MessageSquare" size={12} color={c.accent} />
                      <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
                        {n.note}
                      </Text>
                      {onEdit ? (
                        <IconButton
                          c={c}
                          icon="Pencil"
                          label={t("Edit this note")}
                          size={20}
                          onPress={() => {
                            setEditing(i);
                            setRewriting(n);
                            setText(n.note);
                          }}
                        />
                      ) : null}
                      {onRemove ? <IconButton c={c} icon="X" label={t("Remove this note")} size={20} onPress={() => onRemove(n)} /> : null}
                    </View>
                  ),
                )}
                {editing === i ? (
                  <View style={{ paddingVertical: 6, paddingLeft: gutter, paddingRight: 6 }}>
                    <InlineInput
                      c={c}
                      value={text}
                      onChange={setText}
                      onSubmit={save}
                      onCancel={close}
                      placeholder={t("What should change here?")}
                      submitLabel={rewriting ? t("Save") : t("Add")}
                      submitIcon={rewriting ? "Check" : "Plus"}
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

/** Gutter widths: one column of line numbers, or each of the old | new pair. */
const GUTTER_ONE = 40;
const GUTTER_TWIN = 36;

/**
 * The line numbers (old | new when the diff numbers both sides). Under the pointer, the number the
 * note attaches to (the new side when the line has one) becomes an accent "+": the one place a
 * note starts. Every cell keeps its size, so nothing moves.
 */
function GutterButton({
  c,
  oldNo,
  newNo,
  twin,
  active,
  enabled,
  label,
  onPress,
}: {
  c: Colors;
  oldNo: number | null;
  newNo: number | null;
  twin: boolean;
  active: boolean;
  enabled: boolean;
  label: string;
  onPress: () => void;
}) {
  const ease = useEase("background-color, color", 120);
  const tip = useTooltip(c, enabled ? label : null);
  const cell = { width: twin ? GUTTER_TWIN : GUTTER_ONE, alignItems: "flex-end", justifyContent: "center", paddingRight: twin ? 6 : 8 } as ViewStyle;
  const number = (no: number | null) => (
    <Text style={{ color: alpha(c.foregroundMuted, 0.7), fontSize: 10.5, lineHeight: 16, fontFamily: MONO, textAlign: "right" }}>{no ?? ""}</Text>
  );
  const plus = (
    <View style={[{ width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: active ? c.accent : alpha(c.accent, 0.85) }, ease]}>
      <Icon name={active ? "X" : "Plus"} size={11} color={c.accentForeground} />
    </View>
  );
  const cells = (lit: boolean) => {
    if (!twin) return <View style={cell}>{lit ? plus : number(newNo ?? oldNo)}</View>;
    const onOld = newNo === null;
    return (
      <>
        <View style={cell}>{lit && onOld ? plus : number(oldNo)}</View>
        <View style={cell}>{lit && !onOld ? plus : number(newNo)}</View>
      </>
    );
  };
  const row = { flexDirection: "row" } as ViewStyle;
  if (!enabled) return <View style={row}>{cells(false)}</View>;
  return (
    <Pressable {...tip} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={row}>
      {(st) => cells(!!(st as Hover).hovered || active)}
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
  /** An optional note that goes with the hand-back: why you changed it, what to do next. */
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const target = file ? `${cwd.replace(/[\\/]+$/, "")}/${file}` : cwd;
  const url = editorUrl(editor, target);
  if (!url && !leadId) return null;
  const send = () => {
    if (!leadId || busy || leadRunning) return;
    setBusy(true);
    const extra = noting ? note.trim().slice(0, 2000) : "";
    void back({ agentId: leadId, ...(extra ? { note: extra } : {}) })
      .then((r) => {
        toast.show(r.message);
        // Nothing changed means nothing was sent: the note stays for the next try.
        if (r.files > 0) {
          setNoting(false);
          setNote("");
        }
      })
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <View>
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
          <>
            <Chip
              c={c}
              icon="Undo2"
              label={t("Hand back to agent")}
              busy={busy}
              disabled={busy || leadRunning}
              onPress={send}
              accessibilityLabel={t("Send the agent what you changed by hand since its last turn")}
            />
            <Chip c={c} icon="MessageSquarePlus" label={t("Add note")} active={noting} disabled={busy || leadRunning} onPress={() => setNoting((v) => !v)} />
          </>
        ) : null}
      </View>
      {leadId ? (
        <Collapse open={noting && !leadRunning}>
          <View style={{ paddingTop: 8 }}>
            <InlineInput
              c={c}
              value={note}
              onChange={setNote}
              onSubmit={send}
              onCancel={() => {
                setNoting(false);
                setNote("");
              }}
              placeholder={t("A note for the agent (optional)")}
              submitLabel={t("Hand back")}
              submitIcon="Undo2"
              busy={busy}
              optional
              maxWidth={560}
            />
          </View>
        </Collapse>
      ) : null}
    </View>
  );
}

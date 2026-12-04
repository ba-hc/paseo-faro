/**
 * Overview panel sections added in 1.7.0: the worktree Faro set up, the branch's pull request and
 * CI, Auto-Run of .faro/plan.md, file claims, a diff you can comment line by line (sent as one
 * review), and the handover to your editor and back.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { autorunAction, handBack, readClaims, worktreeSetup, worktreeStatus } from "../shared/contracts";
import { syntaxTokens } from "../shared/syntax-contracts";
import { useT } from "./i18n";
import { allDecided, changeHunks, hunkStateOf, undoNote, type ChangeHunk, type HunkDecision, type HunkState } from "../shared/hunks";
import { diffLines, editorUrl, excerptAround, reviewMessage, type DiffLine, type ReviewNote } from "./logic";
import { Chevron, Collapse, Fold, useTooltip } from "./motion";
import { openAgent } from "./nav";
import { MONO, R, SANS, ago, alpha, isLight, type Colors, type Hover } from "./tokens";
import { diffPieces, diffSegments } from "./syntax";
import { Button, Chip, IconButton, InlineInput, Label, Loading, PixelLoader, Progress, Sheen, Tag, listGlass, useEase } from "./ui";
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
            accessibilityState={{ expanded: showLog }} aria-expanded={showLog}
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
  hunks,
  focusLine,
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
  /** A line (by its new-side number) the guided review points at: it is tinted. */
  focusLine?: number | null;
  /**
   * Keep or Undo per change. An Undo travels as a note with the review; Keep marks the change
   * decided. When every change is decided the file counts as viewed.
   */
  hunks?: {
    decisions: Readonly<Record<string, HunkDecision | undefined>>;
    onKeep: (hunk: ChangeHunk) => void;
    onUnkeep: (hunk: ChangeHunk) => void;
    onUndo: (note: ReviewNote, hunk: ChangeHunk) => void;
    onAllDecided?: () => void;
  };
}) {
  const t = useT();
  const lines = useMemo(() => diffLines(diff), [diff]);
  const light = isLight(c.surface0);
  // Changed words are marked at once. The syntax colours come from the daemon (server/syntax.ts),
  // asked for at once and laid in once the diff has folded open, so the fold never redraws midway;
  // colours kept from before show from the start.
  const pieces = useMemo(() => diffPieces(lines, path), [lines, path]);
  const colourRpc = useRpc(syntaxTokens);
  const coloured = useQuery({
    queryKey: ["faro-syntax", pieces?.key ?? "", light],
    queryFn: () => colourRpc({ lang: pieces!.lang, light, pieces: pieces!.texts }),
    enabled: !!pieces,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: 0,
  });
  const keptAtOpen = useRef<boolean | null>(null);
  if (keptAtOpen.current === null) keptAtOpen.current = coloured.data !== undefined;
  const [unfolded, setUnfolded] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setUnfolded(true), 200);
    return () => clearTimeout(id);
  }, []);
  const colours = keptAtOpen.current || unfolded ? (coloured.data ?? null) : null;
  const segs = useMemo(() => diffSegments(lines, pieces, colours), [lines, pieces, colours]);
  const changes = useMemo(() => (hunks && canReview ? changeHunks(path, lines) : []), [hunks !== undefined, canReview, path, lines]);
  const states: HunkState[] = changes.map((h) => hunkStateOf(h, path, notes, hunks?.decisions ?? {}));
  const decided = allDecided(states);
  const announced = useRef(false);
  useEffect(() => {
    if (decided && !announced.current) hunks?.onAllDecided?.();
    announced.current = decided;
  }, [decided]);
  const barAt = new Map(changes.map((h, i) => [h.from, i] as const));
  const undone = new Set<number>();
  changes.forEach((h, i) => {
    if (states[i] === "queued" || states[i] === "sent") for (let j = h.from; j <= h.to; j++) undone.add(j);
  });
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
      const l = lines[editing];
      // A diff can be replaced under an open editor: the old line index may no longer exist.
      if (!l) {
        close();
        return;
      }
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
            const bg = editing === i || here.length || (focusLine != null && l.newNo === focusLine) ? alpha(c.accent, focusLine != null && l.newNo === focusLine ? 0.2 : 0.12) : l.kind === "add" ? alpha(c.statusSuccess, 0.08) : l.kind === "del" ? alpha(c.statusDanger, 0.08) : "transparent";
            return (
              <View key={i}>
                {barAt.has(i) && hunks ? (
                  <HunkBar
                    c={c}
                    h={changes[barAt.get(i)!]!}
                    state={states[barAt.get(i)!]!}
                    onKeep={() => hunks.onKeep(changes[barAt.get(i)!]!)}
                    onUnkeep={() => hunks.onUnkeep(changes[barAt.get(i)!]!)}
                    onUndo={() => hunks.onUndo(undoNote(path, changes[barAt.get(i)!]!), changes[barAt.get(i)!]!)}
                  />
                ) : null}
                <View style={{ flexDirection: "row", backgroundColor: bg, opacity: undone.has(i) ? 0.5 : 1 }}>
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
                    {segs[i] ? (
                      <>
                        {l.text.slice(0, 1) || " "}
                        {segs[i]!.map((s, j) => (
                          <Text
                            key={j}
                            // A nested Text on the web takes the system font unless told: each run says mono.
                            style={{
                              fontFamily: MONO,
                              color: s.color,
                              fontStyle: s.italic ? "italic" : undefined,
                              fontWeight: s.bold ? "600" : undefined,
                              // The words that changed against the line this one replaced.
                              backgroundColor: s.changed ? alpha(l.kind === "add" ? c.statusSuccess : c.statusDanger, light ? 0.22 : 0.3) : undefined,
                            }}
                          >
                            {s.text}
                          </Text>
                        ))}
                      </>
                    ) : (
                      l.text || " "
                    )}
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

/** The bar above a change: its size, and Keep or Undo, or where the decision stands. */
function HunkBar({ c, h, state, onKeep, onUnkeep, onUndo }: { c: Colors; h: ChangeHunk; state: HunkState; onKeep: () => void; onUnkeep: () => void; onUndo: () => void }) {
  const t = useT();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28, marginVertical: 3, paddingHorizontal: 8, borderRadius: R.badge + 2, backgroundColor: alpha(c.foreground, 0.05) }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{t("Change {n}", { n: h.n })}</Text>
      <Text style={{ fontSize: 10.5, fontVariant: ["tabular-nums"], fontFamily: MONO }}>
        <Text style={{ color: c.statusSuccess, fontFamily: MONO }}>{`+${h.plus}`}</Text>
        <Text style={{ color: c.foregroundMuted, fontFamily: MONO }}> </Text>
        <Text style={{ color: c.statusDanger, fontFamily: MONO }}>{`−${h.minus}`}</Text>
      </Text>
      <View style={{ flex: 1 }} />
      {state === "pending" ? (
        <>
          <Button c={c} size="xs" variant="secondary" icon="Check" label={t("Keep")} onPress={onKeep} accessibilityLabel={t("Keep change {n}", { n: h.n })} />
          <Button c={c} size="xs" variant="ghost" icon="Undo2" label={t("Undo")} onPress={onUndo} accessibilityLabel={t("Undo change {n}: it goes with your next message", { n: h.n })} />
        </>
      ) : state === "keep" ? (
        <>
          <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("Kept")} />
          <Button c={c} size="xs" variant="ghost" icon="Undo2" label={t("Undo")} onPress={onUndo} />
        </>
      ) : state === "queued" ? (
        <>
          <Tag c={c} tone={c.statusWarning} icon="Undo2" label={t("Undo queued")} />
          <Button c={c} size="xs" variant="ghost" icon="Check" label={t("Keep")} onPress={onUnkeep} accessibilityLabel={t("Keep change {n} instead", { n: h.n })} />
        </>
      ) : (
        <Tag c={c} icon="Send" label={t("Undo sent")} />
      )}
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

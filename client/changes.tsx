/**
 * The Changes list in reading order: what to read first, then the rest, then tests and generated
 * files folded away. A risk dot per file, Ask about this file, a viewed checkbox and an "n of N
 * viewed" bar. Changes that arrive while you read wait behind a dot ("2 new changes · Show") instead
 * of reordering the list under you.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import type { GitFile } from "../shared/contracts";
import { arrivals, groupFiles, notLookedAt, sigOf, viewedProgress, type FileGroup, type Mark, type Placed } from "../shared/reviewfiles";
import { useT } from "./i18n";
import { Chevron, Collapse, Fold } from "./motion";
import { useCoarsePointer } from "./nav";
import { MONO, SANS, alpha, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { DiffStat, IconButton, Progress, Tag, useEase } from "./ui";

const STATUS_TONE: Record<string, "success" | "danger" | "warning" | "muted"> = { A: "success", D: "danger", M: "warning", R: "warning", C: "warning" };

/** How many rows of Start here and Then show before "Show all". */
const ROWS_SHOWN = 40;

export type Review = { order?: ReadonlyArray<{ path: string; group: FileGroup }>; risk?: ReadonlyMap<string, 0 | 1 | 2> } | null;

/** Keeps showing the last thing a Collapse held while it folds shut, so a closing diff never empties first. */
function HeldNode({ open, render }: { open: boolean; render: () => ReactNode }) {
  const last = useRef<ReactNode>(null);
  if (open) last.current = render();
  return <>{last.current}</>;
}

function RiskDot({ c, risk }: { c: Colors; risk: 1 | 2 }) {
  const t = useT();
  return <View accessibilityLabel={risk === 2 ? t("Risky") : t("Look closely")} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: risk === 2 ? c.statusDanger : c.statusWarning }} />;
}

function GroupHeader({ c, label, count, hint, open, onToggle }: { c: Colors; label: string; count: number; hint?: string; open?: boolean; onToggle?: () => void }) {
  const k = neutral(isLight(c.surface0));
  const body = (hovered: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28, paddingHorizontal: 8, marginTop: 4, borderRadius: 8, backgroundColor: hovered ? k.hover : "transparent" }}>
      {onToggle ? <Chevron open={!!open} color={c.foregroundMuted} size={12} from={-90} to={0} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 11, opacity: 0.6, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text>
      <View style={{ flex: 1 }} />
      {hint && !open ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, opacity: 0.7, fontFamily: SANS }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
  if (!onToggle) return body(false);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: !!open }} aria-expanded={!!open} onPress={onToggle}>
      {(st) => body(!!(st as Hover).hovered)}
    </Pressable>
  );
}

export function FileList({
  c,
  files,
  scope,
  review,
  marks,
  onView,
  isOpen,
  onToggle,
  renderDiff,
  canAsk,
  onAsk,
  highlight,
  onFreeze,
}: {
  c: Colors;
  files: readonly GitFile[];
  /** A key that changes with the scope (branch, last turn, since I looked): the list unfreezes. */
  scope: string;
  review: Review;
  marks: Readonly<Record<string, Mark | undefined>>;
  onView: (path: string, viewed: boolean) => void;
  isOpen: (path: string) => boolean;
  onToggle: (path: string) => void;
  renderDiff: (path: string) => ReactNode;
  canAsk: boolean;
  onAsk: (path: string) => void;
  /** The file the guided review is on: its row gets the accent. */
  highlight?: string | null;
  onFreeze?: () => void;
}) {
  const t = useT();
  const touch = useCoarsePointer();
  const k = neutral(isLight(c.surface0));
  const press = useEase("transform, background-color", 140);
  const fade = useEase("opacity", 120);
  const [foldedOpen, setFoldedOpen] = useState(false);
  const [allRows, setAllRows] = useState(false);
  /** Once you start reading (a mark, a diff opened), the order is kept: arrivals wait behind a dot. */
  const [frozen, setFrozen] = useState<{ index: Record<string, number>; group: Record<string, FileGroup>; sigs: Record<string, string> } | null>(null);
  useEffect(() => {
    setFrozen(null);
    setAllRows(false);
  }, [scope]);

  const live = useMemo(() => groupFiles(files, review), [files, review]);
  const riskOf = useMemo(() => new Map([...live.start, ...live.then, ...live.folded].map((f) => [f.path, f.risk] as const)), [live]);
  const freeze = () => {
    if (frozen) return;
    const order = [...live.start, ...live.then, ...live.folded];
    setFrozen({
      index: Object.fromEntries(order.map((f, i) => [f.path, i])),
      group: Object.fromEntries(order.map((f) => [f.path, f.group])),
      sigs: Object.fromEntries(files.map((f) => [f.path, sigOf(f)])),
    });
    onFreeze?.();
  };
  const groups = useMemo(() => {
    if (!frozen) return live;
    const out = { start: [] as Placed<GitFile>[], then: [] as Placed<GitFile>[], folded: [] as Placed<GitFile>[] };
    const byPath = new Map(files.map((f) => [f.path, f]));
    for (const p of Object.keys(frozen.index).sort((a, b) => frozen.index[a]! - frozen.index[b]!)) {
      const f = byPath.get(p);
      if (f) out[frozen.group[p]!].push({ ...f, group: frozen.group[p]!, risk: riskOf.get(p) ?? 0 });
    }
    return out;
  }, [frozen, live, files, riskOf]);
  const waiting = frozen ? arrivals(frozen.sigs, files).filter((p) => !(p in frozen.index)) : [];

  const progress = viewedProgress(groups, marks);
  const closely = notLookedAt(groups, marks);
  const main = [...groups.start, ...groups.then];
  const shownMain = allRows ? main : main.slice(0, ROWS_SHOWN);

  const row = (f: Placed<GitFile>) => {
    const tone = STATUS_TONE[f.status] ?? "muted";
    const color = tone === "success" ? c.statusSuccess : tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : c.foregroundMuted;
    const slash = f.path.lastIndexOf("/");
    const open = isOpen(f.path);
    const m = marks[f.path];
    const seen = !!m?.viewed;
    const here = highlight === f.path;
    return (
      <View key={f.path}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }} aria-expanded={open}
          accessibilityLabel={open ? t("Hide the diff of {path}", { path: f.path }) : t("Show the diff of {path}", { path: f.path })}
          onPress={() => {
            freeze();
            onToggle(f.path);
          }}
          style={(st) => [{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingVertical: 4,
            paddingLeft: 8,
            paddingRight: 2,
            borderRadius: 9,
            backgroundColor: open ? k.sel : here ? alpha(c.accent, 0.1) : (st as Hover).hovered ? k.hover : "transparent",
            transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
          } as ViewStyle, press]}
        >
          {(st) => {
            const ask = touch || open || !!(st as Hover).hovered;
            return (
              <>
                <Text style={{ color, fontSize: 11, fontWeight: "700", width: 12, opacity: seen ? 0.55 : 1, fontFamily: MONO }}>{f.status}</Text>
                {f.risk > 0 ? <RiskDot c={c} risk={f.risk as 1 | 2} /> : null}
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, fontFamily: MONO }}>
                  <Text style={{ color: c.foregroundMuted, fontFamily: MONO }}>{slash >= 0 ? f.path.slice(0, slash + 1) : ""}</Text>
                  <Text style={{ color: seen ? c.foregroundMuted : c.foreground, fontFamily: MONO }}>{slash >= 0 ? f.path.slice(slash + 1) : f.path}</Text>
                </Text>
                {m?.changed ? <Tag c={c} tone={c.accent} label={t("changed")} /> : null}
                {/* Asking costs a turn, so it is its own small button. It always keeps its place (the negative
                    margin keeps the row's height) and fades in on hover. */}
                {canAsk ? (
                  <View pointerEvents={ask ? "auto" : "none"} style={[{ marginVertical: -4, opacity: ask ? 1 : 0 }, fade]}>
                    <IconButton c={c} icon="MessageCircleQuestion" label={t("Ask the agent about {path}", { path: f.path })} size={22} onPress={() => onAsk(f.path)} />
                  </View>
                ) : null}
                <DiffStat c={c} add={f.additions} del={f.deletions} size={11} />
                <View style={{ marginVertical: -4 }}>
                  <IconButton
                    c={c}
                    icon={seen ? "SquareCheck" : "Square"}
                    label={seen ? t("Viewed: tap to read it again") : t("Mark as viewed")}
                    size={24}
                    tone={seen ? c.statusSuccess : undefined}
                    onPress={() => {
                      freeze();
                      onView(f.path, !seen);
                    }}
                  />
                </View>
              </>
            );
          }}
        </Pressable>
        <Collapse open={open}>
          <HeldNode open={open} render={() => renderDiff(f.path)} />
        </Collapse>
      </View>
    );
  };

  return (
    <View style={{ gap: 2 }}>
      {progress.total > 0 ? (
        <View style={{ gap: 4, paddingHorizontal: 8, paddingBottom: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
              {progress.seen === progress.total ? t("Reviewed · 0 left") : t("{n} of {total} viewed", { n: progress.seen, total: progress.total })}
            </Text>
          </View>
          <Progress c={c} value={progress.seen / progress.total} color={c.statusSuccess} />
        </View>
      ) : null}

      {groups.start.length ? <GroupHeader c={c} label={t("Start here")} count={groups.start.length} /> : null}
      {shownMain.filter((f) => f.group === "start").map(row)}
      {groups.then.length ? <GroupHeader c={c} label={t("Then")} count={groups.then.length} /> : null}
      {shownMain.filter((f) => f.group === "then").map(row)}
      {main.length > ROWS_SHOWN ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: allRows }} aria-expanded={allRows} onPress={() => setAllRows((v) => !v)} style={{ paddingLeft: 8, paddingVertical: 4 }}>
          <Text style={{ color: accentInk(c), fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{allRows ? t("Show fewer") : t("Show all ({n})", { n: main.length })}</Text>
        </Pressable>
      ) : null}

      {waiting.length ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setFrozen(null)}
          style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 9, minHeight: 36, marginTop: 4, paddingHorizontal: 10, borderRadius: 9, backgroundColor: (st as Hover).hovered ? alpha(c.accent, 0.1) : alpha(c.accent, 0.06) } as ViewStyle, press]}
        >
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.accent }} />
          <Text style={{ flex: 1, color: accentInk(c), fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
            {waiting.length === 1 ? t("1 new change from the agent") : t("{n} new changes from the agent", { n: waiting.length })}
          </Text>
          <Text style={{ color: accentInk(c), fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Show")}</Text>
        </Pressable>
      ) : null}

      {groups.folded.length ? (
        <>
          <GroupHeader c={c} label={t("Tests and generated")} count={groups.folded.length} hint={t("folded, rarely need a look")} open={foldedOpen} onToggle={() => setFoldedOpen((v) => !v)} />
          <Fold open={foldedOpen} gap={0}>
            <View style={{ opacity: 0.75 }}>{groups.folded.map(row)}</View>
          </Fold>
        </>
      ) : null}

      {/* Not looked at closely: what was folded and never opened, and what was marked viewed without opening its diff. */}
      {progress.total > 0 || groups.folded.length ? (
        <View style={{ gap: 2, marginTop: 8 }}>
          <GroupHeader c={c} label={t("Not looked at closely")} count={closely.length} />
          {closely.length === 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Icon name="Check" size={12} color={c.statusSuccess} />
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("Nothing left unopened.")}</Text>
            </View>
          ) : (
            closely.slice(0, 6).map((x) => (
              <Pressable
                key={`${x.why}:${x.path}`}
                accessibilityRole="button"
                accessibilityLabel={t("Open {path}", { path: x.path })}
                onPress={() => {
                  freeze();
                  if (x.why === "folded") setFoldedOpen(true);
                  if (!isOpen(x.path)) onToggle(x.path);
                }}
                style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28, paddingHorizontal: 8, borderRadius: 8, backgroundColor: (st as Hover).hovered ? k.hover : "transparent" } as ViewStyle, press]}
              >
                <Icon name="FileDashed" size={13} color={c.foregroundMuted} />
                <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
                  {x.path}
                </Text>
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
                  {x.why === "folded" ? t("Folded, never opened") : t("Marked viewed without opening the diff")}
                </Text>
              </Pressable>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}



import { usePaseo, useWorkspace, type WorkspaceRef } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Braille } from "../braille";
import { useT } from "../i18n";
import { quickStart, type ProjectTarget, type QuickWhere } from "../launch";
import { TIME_SECTIONS, cutRows } from "../logic";
import { Chevron, Collapse } from "../motion";
import { openHomeOnProject } from "../nav";
import { R, SANS, alpha, hairline, type Colors, type Hover } from "../tokens";
import { Enter, PixelLoader, edge, morphMark, useEase, useFlip } from "../ui";
import { stickyHead } from "../web";
import { BootIn, Monogram, RowButton } from "./boot";
import { PROJECT_LIMIT, RosterContext, TIME_LIMIT, corner, errText, faint, outer, usePublishKeys, useStop, type Fills } from "./roster";
import { MoreRow, WorkspaceRow } from "./rows";
import { WINDOW_SIZE, nextWindowLimit, shownSignature, windowSlice } from "./window";

export type ListGroup = { key: string; title?: string | null; items: readonly WorkspaceRef[] };

const keyOfRef = (r: WorkspaceRef): string => r.key;

/**
 * Keeps sections with >50 rows chunked into 50-row windows so initial mounts stay bounded while
 * keeping the currently active thread mounted and lets the user expand progressive chunks.
 */
export function WindowedRows({
  items,
  activeKey,
  c,
  fills,
  inProject = false,
  renderRow,
  onShownChange,
}: {
  items: readonly WorkspaceRef[];
  activeKey: string | null;
  c: Colors;
  fills: Fills;
  inProject?: boolean;
  renderRow: (ref: WorkspaceRef) => ReactNode;
  onShownChange?: (shown: readonly WorkspaceRef[]) => void;
}) {
  const t = useT();
  const [limit, setLimit] = useState(WINDOW_SIZE);
  useEffect(() => {
    if (items.length <= WINDOW_SIZE && limit !== WINDOW_SIZE) setLimit(WINDOW_SIZE);
  }, [items.length, limit]);
  const { slice, remaining } = useMemo(() => windowSlice(items, limit, keyOfRef, activeKey), [items, limit, activeKey]);
  // Only publish when the shown keys really change: parents pass a fresh `items` array per render,
  // and echoing every new identity back through `setVisibleRows` looped forever.
  const published = useRef<string | null>(null);
  const signature = shownSignature(slice, keyOfRef);
  useEffect(() => {
    if (published.current === signature) return;
    published.current = signature;
    onShownChange?.(slice);
  }, [signature, slice, onShownChange]);
  return (
    <>
      {slice.map(renderRow)}
      {remaining > 0 ? (
        <MoreRow
          c={c}
          fills={fills}
          inProject={inProject}
          label={t("Show {n} more", { n: Math.min(WINDOW_SIZE, remaining) })}
          onPress={() => setLimit((n) => nextWindowLimit(n, items.length))}
        />
      ) : null}
    </>
  );
}

/**
 * A section: Needs you, Snoozed, Pinned, Today… A 34px header, caret then name, the count in
 * amber for what needs you (or quietly while folded), and buttons at the right. A project's
 * group has its own header: its mark, its name in ink, its count, and "+" on hover.
 */
export function Group({
  id,
  title,
  count,
  c,
  fills,
  collapsed,
  toggle,
  tone,
  busy = false,
  trailing,
  project = false,
  onAdd,
  addLabel,
  adding = false,
  above,
  children,
}: {
  id: string;
  title: string;
  count: number;
  c: Colors;
  fills: Fills;
  collapsed: boolean;
  toggle: (id: string) => void;
  /** The count's colour, always shown: amber for "Needs you". */
  tone?: string;
  /** Something inside is working: a spinner shows while the group is folded. */
  busy?: boolean;
  /** Buttons at the right of a section header. */
  trailing?: ReactNode;
  /** A project's group: its mark and "+" instead of a caret. */
  project?: boolean;
  onAdd?: () => void;
  addLabel?: string;
  /** The "+" composer is open: the button shows it. */
  adding?: boolean;
  /** Between the header and the rows, shown even while folded (the "+" composer). */
  above?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const fade = useEase("opacity", 120);
  const ease = useEase("background-color", 140);
  // A thread that moves up the group glides there instead of jumping.
  const flip = useFlip();
  const { touch, lite: liteEffectsOn, look, hold } = useContext(RosterContext);
  // The header is one thing across a regrouping (morph), and it sticks to the top of the list while
  // its rows pass under it, frosted once stuck; Lite keeps that glass solid.
  const headRef = useCallback(
    (node: View | null) => {
      morphMark(`g-${id}`)(node);
      stickyHead(node, alpha(c.surface0, liteEffectsOn ? 0.97 : 0.92), hairline(c), !liteEffectsOn);
    },
    [id, c, liteEffectsOn],
  );
  // Light effects and Calm both hold the spinner still.
  const lite = liteEffectsOn || !look.loops;
  const stop = useStop(`s:${id}`);
  const ink = faint(c);
  const label = `${title}, ${count}. ${collapsed ? t("Expand") : t("Collapse")}`;
  const spinner = busy && collapsed ? <Braille color={c.accent} size={11} still={lite} /> : null;
  const header = project ? (
    <Pressable
      {...stop}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: !collapsed }} aria-expanded={!collapsed}
      onPress={outer(() => toggle(id))}
      onHoverIn={hold.enter}
      onHoverOut={hold.leave}
      style={(s) => [
        {
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 9,
          height: 32,
          marginTop: 4,
          marginHorizontal: 8,
          paddingLeft: 9,
          paddingRight: 6,
          borderRadius: corner(8),
          backgroundColor: (s as Hover).hovered ? fills.hover : "transparent",
        },
        ease,
      ]}
    >
      {(s) => {
        const hovered = !!(s as Hover).hovered;
        return (
          <>
            {/* A folded project dims its mark, the way the prototype says "closed". */}
            <View style={[{ marginLeft: -1, opacity: collapsed ? 0.6 : 1 }, fade]}>
              <Monogram name={title} size={16} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
              {title}
            </Text>
            <Text style={{ color: ink, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text>
            <View style={{ flex: 1 }} />
            {spinner}
            {onAdd ? (
              <View style={[{ opacity: adding || hovered || touch ? 1 : 0 }, fade]}>
                <RowButton c={c} size={24} ink={ink} icon={adding ? "X" : "Plus"} label={adding ? t("Close") : (addLabel ?? t("New chat"))} onPress={onAdd} tone={adding ? c.accent : undefined} />
              </View>
            ) : null}
          </>
        );
      }}
    </Pressable>
  ) : (
    <Pressable
      {...stop}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: !collapsed }} aria-expanded={!collapsed}
      onPress={outer(() => toggle(id))}
      onHoverIn={hold.enter}
      onHoverOut={hold.leave}
      style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, height: 34, marginHorizontal: 8, paddingLeft: 8, paddingRight: 4, paddingBottom: 7 }}
    >
      <View style={{ height: 16, justifyContent: "center" }}>
        <Chevron open={!collapsed} from={-90} to={0} size={10} color={ink} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "500", fontFamily: SANS }}>
        {title}
      </Text>
      {tone || collapsed ? (
        <Text style={{ color: tone ?? ink, fontSize: 12, lineHeight: 16, fontWeight: tone ? "500" : "400", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {spinner ? <View style={{ height: 16, justifyContent: "center", marginRight: 4 }}>{spinner}</View> : null}
      {trailing ? <View style={{ flexDirection: "row", alignItems: "center", marginBottom: -5 }}>{trailing}</View> : null}
    </Pressable>
  );
  return (
    <View>
      <View ref={headRef}>
        <BootIn id={`s:${id}`}>{header}</BootIn>
      </View>
      {above}
      <Collapse open={!collapsed} duration={260}>
        <View ref={flip}>{children}</View>
      </Collapse>
    </View>
  );
}

const sameTarget = (a: ProjectTarget | null, b: ProjectTarget | null) =>
  a === b || (!!a && !!b && a.projectId === b.projectId && a.root === b.root && a.git === b.git && a.project?.key === b.project?.key);

/**
 * The "+" on a project: one line, right under its header. Enter starts it in the project's folder,
 * routed by Faro; empty, it opens a blank chat there. A worktree, or Home's Arena, from the icons.
 */
function QuickComposer({ c, target, title, onClose }: { c: Colors; target: ProjectTarget; title: string; onClose: () => void }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const { openWhenReady, route } = useContext(RosterContext);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<QuickWhere | null>(null);
  const start = (where: QuickWhere) => {
    if (busy) return;
    setBusy(where);
    quickStart(paseo, route, target, where, text)
      .then((id) => {
        openWhenReady(id);
        setText("");
        onClose();
      })
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(null));
  };
  const arena = () => {
    openHomeOnProject(target.projectId, { mode: "swarm", prompt: text.trim() || undefined });
    onClose();
  };
  const typed = !!text.trim();
  return (
    <Enter>
      <View
        style={{
          marginHorizontal: 10,
          marginTop: 4,
          marginBottom: 4,
          paddingLeft: 10,
          paddingRight: 4,
          paddingTop: 5,
          paddingBottom: 4,
          gap: 3,
          borderRadius: R.control,
          backgroundColor: alpha(c.foreground, 0.05),
          ...edge(`inset 0 0 0 1px ${alpha(c.accent, 0.4)}`),
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            autoFocus
            value={text}
            editable={!busy}
            onChangeText={setText}
            placeholder={t("New thread in {project}…", { project: title })}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={t("New thread in {project}…", { project: title })}
            onSubmitEditing={() => start("chat")}
            onKeyPress={(e) => {
              if ((e.nativeEvent as { key: string }).key === "Escape") onClose();
            }}
            style={{ flex: 1, color: c.foreground, fontSize: 12.5, paddingVertical: 3, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
          />
          {busy ? <PixelLoader color={c.accent} size={2} /> : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
            {typed ? t("Enter starts it, routed by Faro") : t("Enter opens an empty chat")}
          </Text>
          <RowButton c={c} icon="MessageSquarePlus" label={t("Chat in the repo")} busy={busy === "chat"} onPress={() => start("chat")} />
          {target.git ? <RowButton c={c} icon="GitBranch" label={t("On a new worktree")} busy={busy === "worktree"} onPress={() => start("worktree")} /> : null}
          {target.git && target.projectId ? <RowButton c={c} icon="Swords" label={t("Arena, in Home")} onPress={arena} /> : null}
        </View>
      </View>
    </Enter>
  );
}

export function ProjectGroup({
  group,
  c,
  fills,
  active,
  open,
  collapsed,
  toggle,
}: {
  group: ListGroup;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  collapsed: boolean;
  toggle: (id: string) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const [composing, setComposing] = useState(false);
  const roster = useContext(RosterContext);
  const { filter, busy: busyGroups } = roster;
  const id = `p:${group.key}`;
  // Two checkouts of one repo share a group; "+" starts in the most recent one's project. A plain
  // folder with no project record still has a root to start in.
  const target = useWorkspace(
    group.items[0] ?? "",
    (ws): ProjectTarget => ({ project: ws.project ?? null, projectId: ws.projectId ?? "", root: ws.projectRootPath || ws.directory, git: ws.projectKind === "git" }),
    sameTarget,
  );
  // The open workspace always shows, even past the fold; a filter searches the whole project.
  const { shown, hidden } = cutRows(group.items, PROJECT_LIMIT, { all: all || !!filter, keyOf: (r) => r.key, active: active?.key ?? null });
  const [visibleRows, setVisibleRows] = useState<readonly WorkspaceRef[]>(shown);
  const title = group.title ?? t("No project");
  usePublishKeys(id, collapsed && !filter ? [] : visibleRows.flatMap((ref) => [ref.key, ...(roster.children.get(ref.key) ?? []).map((k) => k.key)]));
  return (
    <Group
      id={id}
      title={title}
      project
      count={group.items.length}
      c={c}
      fills={fills}
      collapsed={collapsed}
      toggle={toggle}
      busy={busyGroups.has(id)}
      onAdd={target?.root ? () => setComposing((v) => !v) : undefined}
      adding={composing}
      addLabel={t("New thread in {project}", { project: title })}
      above={
        <Collapse open={composing && !!target}>
          {composing && target ? <QuickComposer c={c} target={target} title={title} onClose={() => setComposing(false)} /> : null}
        </Collapse>
      }
    >
      <WindowedRows
        items={shown}
        activeKey={active?.key ?? null}
        c={c}
        fills={fills}
        inProject
        onShownChange={setVisibleRows}
        renderRow={(ref) => <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active} open={open} inProject />}
      />
      {hidden > 0 || (all && group.items.length > PROJECT_LIMIT) ? (
        <MoreRow c={c} fills={fills} inProject label={all ? t("Show less") : t("{n} older", { n: hidden })} onPress={() => setAll((v) => !v)} />
      ) : null}
    </Group>
  );
}

/** Today, Yesterday, This week, Earlier. The last two show their first few, then "n older". */
export function TimeGroup({
  group,
  c,
  fills,
  active,
  open,
  collapsed,
  toggle,
}: {
  group: ListGroup;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  collapsed: boolean;
  toggle: (id: string) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const roster = useContext(RosterContext);
  const { filter, busy: busyGroups } = roster;
  const id = `t:${group.key}`;
  const limit = group.key === "week" || group.key === "earlier" ? TIME_LIMIT : Infinity;
  const { shown, hidden } = cutRows(group.items, limit, { all: all || !!filter, keyOf: (r) => r.key, active: active?.key ?? null });
  const [visibleRows, setVisibleRows] = useState<readonly WorkspaceRef[]>(shown);
  const title = TIME_SECTIONS.find((s) => s.key === group.key)?.title ?? "Earlier";
  usePublishKeys(id, collapsed && !filter ? [] : visibleRows.flatMap((ref) => [ref.key, ...(roster.children.get(ref.key) ?? []).map((k) => k.key)]));
  return (
    <Group id={id} title={t(title)} count={group.items.length} c={c} fills={fills} collapsed={collapsed} toggle={toggle} busy={busyGroups.has(id)}>
      <WindowedRows
        items={shown}
        activeKey={active?.key ?? null}
        c={c}
        fills={fills}
        onShownChange={setVisibleRows}
        renderRow={(ref) => <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active} open={open} />}
      />
      {hidden > 0 || (all && group.items.length > limit) ? (
        <MoreRow c={c} fills={fills} label={all ? t("Show less") : t("{n} older", { n: hidden })} onPress={() => setAll((v) => !v)} />
      ) : null}
    </Group>
  );
}

/**
 * The Review panel's third section: the changed files, a minimal unified diff for each file you open,
 * and line comments. Tap a line, type, Enter: the comment joins the batch the panel sends in one
 * message. Lists are read on mount and when the panel refreshes; a diff is read only when its file is
 * opened. Rows are memoised, so typing a comment redraws nothing but its own box.
 */
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginRpcContract } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { Pressable, View } from "react-native";
import { fileDiff, gitSummary, turnChanges, turnFileDiff } from "../shared/contracts";
import { t } from "./i18n";
import { Btn, Ico, Label, Row, T, alpha, canHover, hairline, ring, type C } from "./kit";
import {
  clip,
  errorText,
  parseDiff,
  pickSource,
  statusLetter,
  targetKey,
  targetOf,
  type ChangedFile,
  type DiffRow,
  type ReviewComment,
  type Source,
  type Target,
} from "./review-model";

type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };
type RpcFn<I, O> = (input: I) => Promise<O>;
type Draft = MutableRefObject<string>;
export type NewComment = Omit<ReviewComment, "id">;

const NONE: readonly ReviewComment[] = [];
const DIFF_PAGE = 400;
const FILES_PAGE = 50;
const GUTTER = 34;

/** An RPC whose caller never changes, so effects and memoised rows can depend on it. */
export function useCall<I, O>(contract: PluginRpcContract): RpcFn<I, O> {
  const rpc = useRpc(contract) as unknown as RpcFn<I, O>;
  const ref = useRef(rpc);
  ref.current = rpc;
  return useCallback((input: I) => ref.current(input), []);
}

/** A diff as it stands, and the refresh it was read at: an older one stays on screen until the new one lands. */
type DiffState = { status: "loading"; stamp: string } | { status: "error"; error: string; stamp: string } | { status: "ready"; rows: DiffRow[]; cut: boolean; stamp: string };
type Lists = { work: ChangedFile[]; turn: ChangedFile[] };

export function Changes({
  c,
  cwd,
  agentId,
  version,
  comments,
  add,
  remove,
  report,
}: {
  c: C;
  cwd: string;
  agentId: string | null;
  version: number;
  comments: readonly ReviewComment[];
  /** False when the batch is full: the comment was not added. */
  add: (comment: NewComment) => boolean;
  remove: (id: string) => void;
  report: (key: "changes", shown: boolean | undefined) => void;
}) {
  const summary = useCall<{ cwd: string }, { isRepo: boolean; files: ChangedFile[] }>(gitSummary);
  const turn = useCall<{ cwd: string; agentId: string }, { files: ChangedFile[] }>(turnChanges);
  const workDiff = useCall<{ cwd: string; path: string }, { diff: string; cut: boolean }>(fileDiff);
  const turnDiff = useCall<{ cwd: string; agentId: string; path: string }, { diff: string; cut: boolean }>(turnFileDiff);

  const [lists, setLists] = useState<Lists | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<Source | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({});
  const [limits, setLimits] = useState<Record<string, number>>({});
  // The line being commented, by what it is (side and number), so a refresh that moves rows keeps it.
  const [editing, setEditing] = useState<{ path: string; key: string } | null>(null);
  const [fileLimit, setFileLimit] = useState(FILES_PAGE);
  const draft = useRef("");

  // What the lists and diffs on screen were read for; an answer for anything else is dropped.
  const stamp = `${cwd}\n${agentId ?? ""}\n${version}`;
  const stampRef = useRef(stamp);
  stampRef.current = stamp;
  const inflight = useRef(new Set<string>());

  // Another folder starts over; a refresh keeps what is on screen until the new answer comes.
  useEffect(() => {
    setLists(null);
    setProblem(null);
    setOpen({});
    setDiffs({});
    setLimits({});
    setPicked(null);
    setEditing(null);
    setFileLimit(FILES_PAGE);
    draft.current = "";
  }, [cwd]);

  useEffect(() => {
    void Promise.allSettled([summary({ cwd }), agentId ? turn({ cwd, agentId }) : Promise.resolve(null)]).then(([w, tr]) => {
      if (stampRef.current !== stamp) return;
      const work = w.status === "fulfilled" && w.value.isRepo ? w.value.files : [];
      const last = tr.status === "fulfilled" && tr.value ? tr.value.files : [];
      setLists({ work, turn: last });
      setProblem(w.status === "rejected" && !last.length ? errorText(w.reason) : null);
    });
  }, [stamp, summary, turn, cwd, agentId]);

  const { source, toggle } = lists ? pickSource(lists.work, lists.turn, picked) : { source: "work" as Source, toggle: false };
  const files = lists ? (source === "work" ? lists.work : lists.turn) : [];

  // A file that is open gets its diff read once per refresh; a closed one costs nothing.
  useEffect(() => {
    for (const path of Object.keys(open)) {
      const key = `${source}|${path}`;
      const have = diffs[key];
      const flight = `${stamp}|${key}`;
      if (!open[path] || have?.stamp === stamp || inflight.current.has(flight) || !files.some((f) => f.path === path)) continue;
      inflight.current.add(flight);
      if (!have) setDiffs((d) => (d[key] ? d : { ...d, [key]: { status: "loading", stamp } }));
      const finish = (state: DiffState) => void (stampRef.current === stamp && setDiffs((d) => ({ ...d, [key]: state })));
      const call = source === "turn" && agentId ? turnDiff({ cwd, agentId, path }) : workDiff({ cwd, path });
      call
        .then(
          (r) => finish({ status: "ready", rows: parseDiff(r.diff), cut: r.cut, stamp }),
          (e: unknown) => finish({ status: "error", error: errorText(e), stamp }),
        )
        .finally(() => void inflight.current.delete(flight));
    }
  }, [open, diffs, source, files, stamp, cwd, agentId, turnDiff, workDiff]);

  const shown = lists === null ? undefined : files.length > 0 || problem !== null;
  useEffect(() => report("changes", shown), [shown, report]);

  const byPath = useMemo(() => {
    const m = new Map<string, ReviewComment[]>();
    for (const x of comments) {
      const list = m.get(x.path);
      if (list) list.push(x);
      else m.set(x.path, [x]);
    }
    return m;
  }, [comments]);

  const toggleOpen = useCallback((path: string) => setOpen((o) => ({ ...o, [path]: !o[path] })), []);
  const onPick = useCallback((path: string, key: string) => {
    draft.current = "";
    setEditing((e) => (e && e.path === path && e.key === key ? null : { path, key }));
  }, []);
  const onCancel = useCallback(() => {
    draft.current = "";
    setEditing(null);
  }, []);
  const onAdd = useCallback(
    (comment: NewComment) => {
      // A full batch keeps the box and its text open.
      if (!add(comment)) return;
      draft.current = "";
      setEditing(null);
    },
    [add],
  );
  const retry = useCallback((key: string) => setDiffs((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== key))), []);
  const more = useCallback((key: string) => setLimits((l) => ({ ...l, [key]: (l[key] ?? DIFF_PAGE) + DIFF_PAGE })), []);

  if (!lists || !shown) return null;

  return (
    <View>
      <Label
        c={c}
        count={files.length}
        trailing={
          toggle ? (
            <>
              <Btn c={c} compact kind={source === "work" ? "soft" : "ghost"} label={`${t("Uncommitted")} ${lists.work.length}`} onPress={() => setPicked("work")} />
              <Btn c={c} compact kind={source === "turn" ? "soft" : "ghost"} label={`${t("Last turn")} ${lists.turn.length}`} onPress={() => setPicked("turn")} />
            </>
          ) : undefined
        }
      >
        {t("Changes")}
      </Label>
      {problem ? (
        <T c={c} size="small" color={c.statusDanger} selectable style={{ paddingHorizontal: 8 }}>
          {t("Couldn't read the changes: {error}", { error: problem })}
        </T>
      ) : (
        <T c={c} size="small" muted style={{ paddingHorizontal: 8, paddingBottom: 4 }}>
          {canHover ? t("Click a line to comment.") : t("Tap a line to comment.")}
        </T>
      )}
      {files.slice(0, fileLimit).map((f) => {
        const isOpen = !!open[f.path];
        const key = `${source}|${f.path}`;
        const mine = byPath.get(f.path) ?? NONE;
        return (
          <View key={f.path}>
            <FileRow c={c} file={f} open={isOpen} count={mine.length} onToggle={toggleOpen} />
            {isOpen ? (
              <DiffBlock
                c={c}
                path={f.path}
                dkey={key}
                state={diffs[key] ?? null}
                limit={limits[key] ?? DIFF_PAGE}
                comments={mine}
                editingKey={editing && editing.path === f.path ? editing.key : null}
                draft={draft}
                onPick={onPick}
                onAdd={onAdd}
                onCancel={onCancel}
                onRemove={remove}
                onRetry={retry}
                onMore={more}
              />
            ) : null}
          </View>
        );
      })}
      {files.length > fileLimit ? (
        <Btn c={c} compact label={t("Show {count} more files", { count: Math.min(FILES_PAGE, files.length - fileLimit) })} onPress={() => setFileLimit((n) => n + FILES_PAGE)} style={{ alignSelf: "flex-start", marginLeft: 4 }} />
      ) : null}
    </View>
  );
}

const FileRow = memo(function FileRow({ c, file, open, count, onToggle }: { c: C; file: ChangedFile; open: boolean; count: number; onToggle: (path: string) => void }) {
  const at = file.path.lastIndexOf("/");
  const name = at < 0 ? file.path : file.path.slice(at + 1);
  const dir = at < 0 ? "" : file.path.slice(0, at);
  return (
    <Row c={c} onPress={() => onToggle(file.path)} title={open ? t("Hide the diff of {path}", { path: file.path }) : t("Show the diff of {path}", { path: file.path })}>
      <Ico name={open ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
      <T c={c} size="tiny" mono muted style={{ width: 10 }}>
        {statusLetter(file.status)}
      </T>
      <T c={c} size="small" lines={1} style={{ flex: 1, minWidth: 0 }}>
        {name}
        <T c={c} size="small" muted>
          {dir ? `  ${dir}` : ""}
        </T>
      </T>
      {count ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Ico name="MessageCircle" size={12} color={c.accent} />
          <T c={c} size="tiny" nums color={c.accent}>
            {String(count)}
          </T>
        </View>
      ) : null}
      {file.additions ? (
        <T c={c} size="tiny" mono color={c.statusSuccess}>
          {`+${file.additions}`}
        </T>
      ) : null}
      {file.deletions ? (
        <T c={c} size="tiny" mono color={c.statusDanger}>
          {`−${file.deletions}`}
        </T>
      ) : null}
    </Row>
  );
});

export function DiffBlock({
  c,
  path,
  dkey,
  state,
  limit,
  comments,
  editingKey,
  draft,
  onPick,
  onAdd,
  onCancel,
  onRemove,
  onRetry,
  onMore,
}: {
  c: C;
  path: string;
  dkey: string;
  state: DiffState | null;
  limit: number;
  comments: readonly ReviewComment[];
  editingKey: string | null;
  draft: Draft;
  onPick: (path: string, key: string) => void;
  onAdd: (comment: NewComment) => void;
  onCancel: () => void;
  onRemove: (id: string) => void;
  onRetry: (key: string) => void;
  onMore: (key: string) => void;
}) {
  const byLine = useMemo(() => {
    const m = new Map<string, ReviewComment[]>();
    for (const x of comments) {
      const k = targetKey(x);
      const list = m.get(k);
      if (list) list.push(x);
      else m.set(k, [x]);
    }
    return m;
  }, [comments]);

  const pick = useCallback((key: string) => onPick(path, key), [onPick, path]);
  const addAt = useCallback((target: Target, code: string, text: string) => onAdd({ path, side: target.side, line: target.line, text, code: clip(code.trim(), 200) }), [onAdd, path]);

  const frame = { borderWidth: 1, borderColor: hairline(c), borderRadius: 8, overflow: "hidden", marginHorizontal: 8, marginTop: 2, marginBottom: 8 } as const;
  if (!state || state.status === "loading") {
    return (
      <View style={[frame, { padding: 10 }]}>
        <T c={c} size="small" muted>
          {t("Loading the diff…")}
        </T>
      </View>
    );
  }
  if (state.status === "error") {
    return (
      <View style={[frame, { padding: 10, gap: 6 }]}>
        <T c={c} size="small" color={c.statusDanger} selectable>
          {t("Couldn't read the diff: {error}", { error: state.error })}
        </T>
        <Btn c={c} compact kind="outline" label={t("Try again")} onPress={() => onRetry(dkey)} style={{ alignSelf: "flex-start" }} />
      </View>
    );
  }
  const all = state.rows;
  if (!all.length) {
    return (
      <View style={[frame, { padding: 10 }]}>
        <T c={c} size="small" muted>
          {t("No textual changes.")}
        </T>
      </View>
    );
  }
  return (
    <View style={frame}>
      {all.slice(0, limit).map((row, idx) => {
        const target = targetOf(row);
        const k = target ? targetKey(target) : null;
        return <DiffLine key={idx} c={c} row={row} picked={k !== null && k === editingKey} here={(k && byLine.get(k)) || NONE} draft={draft} onPick={pick} onAdd={addAt} onCancel={onCancel} onRemove={onRemove} />;
      })}
      {all.length > limit ? (
        <View style={{ padding: 8, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Btn c={c} compact kind="outline" label={t("Show {count} more lines", { count: Math.min(DIFF_PAGE, all.length - limit) })} onPress={() => onMore(dkey)} />
          <T c={c} size="tiny" muted nums>
            {`${limit} / ${all.length}`}
          </T>
        </View>
      ) : null}
      {state.cut && all.length <= limit ? (
        <T c={c} size="small" muted style={{ padding: 8 }}>
          {t("The diff is cut here. Open the file in Paseo's Changes tab for the rest.")}
        </T>
      ) : null}
    </View>
  );
}

/** One row of a diff: its line numbers, the code, tinted by what changed. Tapping it opens the comment box under it. */
const DiffLine = memo(function DiffLine({
  c,
  row,
  picked,
  here,
  draft,
  onPick,
  onAdd,
  onCancel,
  onRemove,
}: {
  c: C;
  row: DiffRow;
  picked: boolean;
  here: readonly ReviewComment[];
  draft: Draft;
  onPick: (key: string) => void;
  onAdd: (target: Target, code: string, text: string) => void;
  onCancel: () => void;
  onRemove: (id: string) => void;
}) {
  if (row.kind === "hunk" || row.kind === "note") {
    return (
      <View style={{ paddingHorizontal: 8, paddingVertical: row.kind === "hunk" ? 3 : 6, backgroundColor: row.kind === "hunk" ? alpha(c.foreground, 0.05) : "transparent" }}>
        <T c={c} size={row.kind === "hunk" ? "tiny" : "small"} mono={row.kind === "hunk"} muted lines={row.kind === "hunk" ? 1 : undefined}>
          {row.text}
        </T>
      </View>
    );
  }
  const accent = row.kind === "add" ? c.statusSuccess : row.kind === "del" ? c.statusDanger : null;
  const target = targetOf(row);
  // Empty cells hold a no-break space: an empty text has no width on the web, and the columns would slide left.
  const numbers = { width: GUTTER, flexShrink: 0, textAlign: "right", userSelect: "none" } as never;
  return (
    <View>
      <Pressable
        disabled={!target}
        accessibilityRole="button"
        accessibilityLabel={t("Comment on line {line}", { line: target?.line ?? 0 })}
        onPress={() => target && onPick(targetKey(target))}
        style={(state) => {
          const { pressed, hovered, focused } = state as PressState;
          const bg = picked ? alpha(c.accent, 0.16) : accent ? alpha(accent, pressed ? 0.26 : hovered ? 0.2 : 0.12) : pressed ? alpha(c.foreground, 0.1) : hovered ? alpha(c.foreground, 0.06) : "transparent";
          return [{ flexDirection: "row", alignItems: "flex-start", paddingHorizontal: 6, paddingVertical: 1, backgroundColor: bg }, ring(c, focused)];
        }}
      >
        <T c={c} size="tiny" mono muted style={numbers}>
          {row.oldNo === null ? " " : String(row.oldNo)}
        </T>
        <T c={c} size="tiny" mono muted style={[numbers, { marginRight: 6 }] as never}>
          {row.newNo === null ? " " : String(row.newNo)}
        </T>
        <T c={c} size="small" mono muted={!accent} color={accent ?? undefined} style={{ width: 12, flexShrink: 0 }}>
          {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
        </T>
        <T c={c} size="small" mono style={{ flex: 1, minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as never}>
          {row.text || " "}
        </T>
      </Pressable>
      {here.map((x) => (
        <CommentChip key={x.id} c={c} comment={x} onRemove={onRemove} />
      ))}
      {picked && target ? <CommentEditor c={c} draft={draft} onAdd={(text) => onAdd(target, row.text, text)} onCancel={onCancel} /> : null}
    </View>
  );
});

function CommentChip({ c, comment, onRemove }: { c: C; comment: ReviewComment; onRemove: (id: string) => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, marginHorizontal: 8, marginVertical: 3, paddingLeft: 8, paddingRight: 2, borderRadius: 6, borderWidth: 1, borderColor: hairline(c), backgroundColor: c.surface1 }}>
      <View style={{ paddingTop: 7 }}>
        <Ico name="MessageCircle" size={12} color={c.accent} />
      </View>
      <T c={c} size="small" selectable style={{ flex: 1, minWidth: 0, paddingVertical: 4 }}>
        {comment.text}
      </T>
      <Btn c={c} compact icon="X" title={t("Remove comment")} onPress={() => onRemove(comment.id)} />
    </View>
  );
}

/** The box under a line. What is typed is kept in `draft` too, so a refresh that remounts the box does not lose it. */
function CommentEditor({ c, draft, onAdd, onCancel }: { c: C; draft: Draft; onAdd: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(draft.current);
  const change = (value: string) => {
    draft.current = value;
    setText(value);
  };
  const submit = () => {
    const value = text.trim();
    if (value) onAdd(value);
  };
  const onKey = (e: { nativeEvent: { key: string; shiftKey?: boolean; isComposing?: boolean }; preventDefault?: () => void }) => {
    // Enter that picks a candidate in an input method is not a send.
    if (e.nativeEvent.key === "Enter" && !e.nativeEvent.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault?.();
      submit();
    } else if (e.nativeEvent.key === "Escape") onCancel();
  };
  return (
    <View style={{ margin: 8, padding: 6, gap: 6, borderRadius: 8, borderWidth: 1, borderColor: hairline(c), backgroundColor: c.surface1 }}>
      <TextInput
        autoFocus
        multiline
        value={text}
        onChangeText={change}
        onKeyPress={onKey as never}
        placeholder={t("Comment on this line…")}
        placeholderTextColor={c.foregroundMuted}
        style={{ minHeight: 22, maxHeight: 140, color: c.foreground, fontSize: 13, lineHeight: 19, paddingHorizontal: 6, paddingVertical: 4, outlineStyle: "none", textAlignVertical: "top" } as never}
      />
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        <Btn c={c} compact label={t("Cancel")} onPress={onCancel} />
        <Btn c={c} compact kind="primary" label={t("Add")} disabled={!text.trim()} onPress={submit} />
      </View>
    </View>
  );
}

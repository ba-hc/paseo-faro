/**
 * Collision radar on screen (1.13): which branches will conflict when merged, read by the daemon with
 * git alone. Mission Control gets a chip ("Conflicts 2") and a strip above the lanes, in the look of
 * "Same files"; a workspace's Overview gets one card for its own collisions. Both say what the two
 * did, since when, and who should merge first, and offer "Tell both": one note to each agent, sent
 * only from your tap (or by the `radarTell` setting, which is off by default).
 *
 * 1.15: each conflicting file can be opened (See the conflict): the regions where the two sides
 * clash, one under the other, read by the daemon from the merged tree only when you open the file.
 * A collision with main also gets Update from main (a tap): one message to the branch's agent with
 * those regions and what to do. For two branches there is no Update: the one that merges second waits.
 * Each collision says how big it is ("2 regions, 14 lines").
 *
 * 1.14: a merge can be clean and still fail. A pair that git merges without a conflict can be checked
 * together (a tap: the daemon builds the merge in a throwaway copy and runs the project's check on
 * it). "Breaks together" shows beside the conflicts, in the warning tone but in its own words: the
 * merge is clean, the check fails, and each side passes alone. Tell both works for it too.
 *
 * The measuring is `server/radar.ts` and `server/together.ts`; this file only reads it (every 20 s)
 * and asks it to run or to send.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { KIND_WORDS, ageWords, minutesSince } from "../shared/radar";
import { radarCheckTogether, radarHunks, radarRead, radarTell, radarUpdate, type HunkRegion, type RadarCollision, type RadarHunks, type RadarSide, type RadarTogether, type RadarView, type TogetherResultView } from "../shared/radar-contracts";
import { NOT_CHECKED, lastLines, needsCheck, pickFor, type NotChecked } from "../shared/together";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { useTooltip } from "./motion";
import { openAgent } from "./nav";
import { MONO, SANS, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { Button, Card, Enter, ring, useEase, useNow } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ── What the daemon says ──────────────────────────────────────────────────────────────────────

const NONE: RadarView = { enabled: false, needsGit: null, checked: 0, collisions: [], at: null, computing: false, skipped: 0, together: [] };

/**
 * The radar's state, by host. Every screen that asks shares one read; the daemon answers from its
 * own cache (it looks again after a turn ends and every few minutes while a thread works), so asking
 * costs no git. `cwd`: the workspace whose panel is open, read again if its state is a minute old.
 */
export function useRadar(hostId: string, cwd?: string): RadarView {
  const read = useRpc(radarRead);
  const q = useQuery({
    queryKey: ["faro-radar", hostId, cwd ?? ""],
    queryFn: () => read(cwd ? { cwd } : {}),
    // A first look takes a few seconds on a big repo: ask again soon, then settle.
    // A check running in a copy is polled as fast as a first look: the answer is what the screen is waiting for.
    refetchInterval: (query) => {
      const view = query.state.data as RadarView | undefined;
      return view?.computing || view?.together.some((p) => p.state !== "idle") ? 3_000 : 20_000;
    },
    staleTime: 8_000,
    placeholderData: keepPreviousData,
  });
  return q.data ?? NONE;
}

/** What can be told: a collision, or a clean merge whose check fails. Both carry the two sides and an id the daemon knows. */
type Tellable = { id: string; a: RadarSide; b: RadarSide };

/** Tell both sides of a collision or of a break, one at a time, with the toast. */
function useTell(hostId: string): { busy: string | null; tell: (col: Tellable) => void } {
  const t = useT();
  const toast = useToast();
  const tellRpc = useRpc(radarTell);
  const client = useQueryClient();
  const [busy, setBusy] = useState(null as string | null);
  const busyRef = useRef(false);
  const tell = useCallback(
    (col: Tellable) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(col.id);
      const askedFor = [col.a, col.b].filter((s) => !s.main).length;
      tellRpc({ id: col.id })
        .then((r) => {
          // Everyone asked was told: the words here are translated; anything else (a thread with nothing to tell, a full queue) comes from the daemon as written.
          if (r.told === askedFor) {
            toast.show(r.told > 1 ? (r.queued ? t("Told both. {n} will read it when its turn ends.", { n: r.queued }) : t("Told both.")) : r.queued ? t("Told it. It will read it when its turn ends.") : t("Told it."));
          } else toast.show(r.message);
          void client.invalidateQueries({ queryKey: ["faro-radar", hostId] });
        })
        .catch((e) => {
          toast.error(t(errText(e)));
          void client.invalidateQueries({ queryKey: ["faro-radar", hostId] });
        })
        .finally(() => {
          busyRef.current = false;
          setBusy(null);
        });
    },
    [client, hostId, t, toast, tellRpc],
  );
  return { busy, tell };
}

/** "Update from main": one message to the branch's lead agent, one collision at a time, with the toast. */
function useUpdate(hostId: string): { busy: string | null; update: (col: RadarCollision) => void } {
  const t = useT();
  const toast = useToast();
  const rpc = useRpc(radarUpdate);
  const client = useQueryClient();
  const [busy, setBusy] = useState(null as string | null);
  const busyRef = useRef(false);
  const update = useCallback(
    (col: RadarCollision) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(col.id);
      rpc({ id: col.id, ...(col.rev ? { rev: col.rev } : {}) })
        .then((r) => {
          toast.show(t(r.message));
          void client.invalidateQueries({ queryKey: ["faro-radar", hostId] });
        })
        .catch((e) => {
          toast.error(t(errText(e)));
          void client.invalidateQueries({ queryKey: ["faro-radar", hostId] });
        })
        .finally(() => {
          busyRef.current = false;
          setBusy(null);
        });
    },
    [client, hostId, t, toast, rpc],
  );
  return { busy, update };
}

/** "Check together": the daemon builds the merge and runs the check in the background; the screen polls the answer. */
function useCheck(hostId: string): { busy: string | null; check: (key: string, input: { id?: string; workspaceId?: string }) => void } {
  const t = useT();
  const toast = useToast();
  const rpc = useRpc(radarCheckTogether);
  const client = useQueryClient();
  const [busy, setBusy] = useState(null as string | null);
  const busyRef = useRef(false);
  const check = useCallback(
    (key: string, input: { id?: string; workspaceId?: string }) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(key);
      rpc(input)
        .then((r) => {
          // The daemon's sentences are in the dictionary; one that isn't shows as written.
          if (r.ok) toast.show(t(r.message));
          else toast.error(t(r.message));
          void client.invalidateQueries({ queryKey: ["faro-radar", hostId] });
        })
        .catch((e) => toast.error(t(errText(e))))
        .finally(() => {
          busyRef.current = false;
          setBusy(null);
        });
    },
    [client, hostId, t, toast, rpc],
  );
  return { busy, check };
}

// ── Open or closed: one choice for the chip and the strip ─────────────────────────────────────

let openPref: boolean | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/**
 * The strip is open while there is a collision to show, until you close it (and then it stays as you
 * left it, for this window). The chip and the strip read the same answer.
 */
function useRadarOpen(hasCollisions: boolean): [boolean, () => void] {
  const pref = useSyncExternalStore(subscribe, () => openPref, () => openPref);
  const open = pref ?? hasCollisions;
  const toggle = useCallback(() => {
    openPref = !open;
    for (const fn of listeners) fn();
  }, [open]);
  return [open, toggle];
}

// ── Words ─────────────────────────────────────────────────────────────────────────────────────

/** "since 12 min": how long the two have been colliding. Null for the first minute. */
function sinceWords(iso: string, now: number, t: Translate): string {
  const age = ageWords(minutesSince(iso, now));
  if (!age) return t("just now");
  return t("since {time}", { time: t(age.unit === "min" ? "{n} min" : age.unit === "h" ? "{n} h" : "{n} d", { n: age.n }) });
}

/** The other side, from one workspace's point of view. */
const otherOf = (col: { a: RadarSide; b: RadarSide }, workspaceId: string): RadarSide => (col.a.workspaceId === workspaceId ? col.b : col.a);

/** Who merges first, as a hint: the branch moves when main is the other side. */
function mergeHint(col: RadarCollision, t: Translate): { text: string; why: string } {
  const first = col[col.first];
  const second = col.first === "a" ? col.b : col.a;
  if (col.why === "main") return { text: t("Rebase “{name}” onto main", { name: second.title }), why: t("Main is never asked to move: the branch adapts.") };
  const why = col.why === "finished" ? t("It is finished; the other is still working.") : col.why === "smaller" ? t("It changes fewer lines, so it is the easier one to land first.") : t("Neither is ahead: either order works.");
  return { text: t("Merge “{name}” first", { name: first.title }), why };
}

/** "Will conflict with “Add cache” in src/api/session.ts", or "Conflicts with main in …", with "and 2 more" when there are more files. */
function sentence(col: RadarCollision, other: RadarSide, t: Translate): string {
  const file = col.files[0]?.path ?? "";
  const more = Math.max(0, col.total - 1);
  if (other.main) return more ? t("Conflicts with main in {file} and {n} more", { file, n: more }) : t("Conflicts with main in {file}", { file });
  return more ? t("Will conflict with “{name}” in {file} and {n} more", { name: other.title, file, n: more }) : t("Will conflict with “{name}” in {file}", { name: other.title, file });
}

const canTell = (col: Tellable) => [col.a, col.b].some((s) => !s.main && !!s.agentId);

// ── See the conflict, and Update from main (1.15) ─────────────────────────────────────────────

/** How big the clash is, read from the markers: "2 regions, 14 lines". Null when the daemon couldn't say or there is nothing to count. */
function sizeWords(size: RadarCollision["size"], t: Translate): string | null {
  if (!size) return null;
  const parts: string[] = [];
  if (size.regions > 0) {
    parts.push(size.regions === 1 ? t("1 region") : t("{n} regions", { n: size.regions }));
    parts.push(size.lines === 1 ? t("1 line") : t("{n} lines", { n: size.lines }));
  }
  if (size.other > 0) parts.push(size.other === 1 ? t("1 file without lines") : t("{n} files without lines", { n: size.other }));
  return parts.length ? parts.join(", ") : null;
}

/** A side above its lines: its branch ("main" for the default branch), else its title. */
const sideLabel = (s: RadarSide, t: Translate): string => (s.main ? "main" : s.branch || s.title || t("Untitled"));

/** Why a file shows no lines, in words. */
function noLinesWords(h: RadarHunks, col: RadarCollision, t: Translate): string {
  switch (h.status) {
    case "binary":
      return t("Binary file: can't show.");
    case "deleted": {
      const gone = h.deletedBy === "a" ? col.a : col.b;
      const kept = h.deletedBy === "a" ? col.b : col.a;
      return t("{name} deleted this file and {other} changed it.", { name: named(gone, t), other: named(kept, t) });
    }
    case "secret":
      return t("This file looks like it holds secrets: its lines aren't shown.");
    case "large":
      return t("This file is too big to show here.");
    case "unclear":
      return t("The conflict markers in this file are too tangled to show here.");
    default:
      return t("This clash is about names or folders, not lines.");
  }
}

type HunkLine = HunkRegion["a"][number];

/** Lines of a file, numbered as the merged file; the ones the other side lacks wear their side's colour. */
function CodeLines({ c, lines, ink, quiet = false }: { c: Colors; lines: readonly HunkLine[]; ink?: string; quiet?: boolean }) {
  return (
    <View>
      {lines.map((l, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", borderRadius: 3, backgroundColor: ink && l.diff ? alpha(ink, 0.15) : "transparent" }}>
          <Text style={{ width: 32, paddingRight: 8, textAlign: "right", color: c.foregroundMuted, opacity: 0.7, fontSize: 10.5, lineHeight: 16, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{l.n}</Text>
          <Text selectable style={{ flex: 1, minWidth: 0, color: quiet ? c.foregroundMuted : c.foreground, fontSize: 11, lineHeight: 16, fontFamily: MONO }}>
            {l.text === "" ? " " : l.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** One side of a region: its label, its lines, and how many more were left out. */
function SideBlock({ c, label, ink, lines, more, quiet = false }: { c: Colors; label: string; ink: string; lines: readonly HunkLine[]; more: number; quiet?: boolean }) {
  const t = useT();
  return (
    <View style={{ gap: 2, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: alpha(ink, quiet ? 0.4 : 0.9) }}>
      <Text numberOfLines={1} style={{ color: ink, fontSize: 11, fontWeight: "600", fontFamily: MONO }}>
        {label}
      </Text>
      {lines.length ? <CodeLines c={c} lines={lines} ink={quiet ? undefined : ink} quiet={quiet} /> : <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("No lines on this side")}</Text>}
      {more > 0 ? <Text style={{ color: c.foregroundMuted, fontSize: 11, paddingLeft: 32, fontFamily: SANS }}>{t("and {n} more", { n: more })}</Text> : null}
    </View>
  );
}

/** One conflict: a little context, this side, the common ancestor when there is one, the other side, a little context. */
function RegionView({ c, region, index, total, names }: { c: Colors; region: HunkRegion; index: number; total: number; names: { a: string; b: string } }) {
  const t = useT();
  const head = total > 1 ? t("Region {n} of {total}, lines {from}–{to}", { n: index + 1, total, from: region.start, to: region.end }) : t("Lines {from}–{to}", { from: region.start, to: region.end });
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{head}</Text>
      {region.before.length ? <CodeLines c={c} lines={region.before} quiet /> : null}
      <SideBlock c={c} label={names.a} ink={c.accent} lines={region.a} more={region.aMore} />
      {region.base ? <SideBlock c={c} label={t("Before either changed it")} ink={c.foregroundMuted} lines={region.base} more={region.baseMore} quiet /> : null}
      <SideBlock c={c} label={names.b} ink={c.statusWarning} lines={region.b} more={region.bMore} />
      {region.after.length ? <CodeLines c={c} lines={region.after} quiet /> : null}
    </View>
  );
}

/** Regions shown before the rest fold away. */
const FOLD_AT = 3;

/** A file's answer, asked for only now that it is open: the regions one under the other, folded past three. */
function HunkBody({ c, hostId, col, path }: { c: Colors; hostId: string; col: RadarCollision; path: string }) {
  const t = useT();
  const rpc = useRpc(radarHunks);
  const q = useQuery({
    // The state of the two is part of the key: files that moved since are asked for again.
    queryKey: ["faro-radar-hunks", hostId, col.id, col.rev ?? "", path],
    queryFn: () => rpc({ id: col.id, path, ...(col.rev ? { rev: col.rev } : {}) }),
    staleTime: 60_000,
    retry: false,
  });
  const [all, setAll] = useState(false);
  if (q.isLoading) return <Skeleton c={c} kind="lines" rows={3} label={t("Reading the conflict…")} />;
  if (q.error || !q.data) {
    return (
      <View style={{ gap: 4, alignItems: "flex-start" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{t(errText(q.error))}</Text>
        <Button c={c} size="xs" variant="ghost" icon="RefreshCw" label={t("Try again")} onPress={() => void q.refetch()} />
      </View>
    );
  }
  const h = q.data;
  if (h.status !== "regions") return <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{noLinesWords(h, col, t)}</Text>;
  const names = { a: sideLabel(col.a, t), b: sideLabel(col.b, t) };
  const shown = all ? h.regions : h.regions.slice(0, FOLD_AT);
  const hidden = h.regions.length - shown.length;
  return (
    <View style={{ gap: 12 }}>
      {shown.map((r, i) => (
        <RegionView key={r.start} c={c} region={r} index={i} total={h.total} names={names} />
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {hidden > 0 ? <Button c={c} size="xs" variant="ghost" icon="ChevronDown" label={hidden === 1 ? t("Show 1 more region") : t("Show {n} more regions", { n: hidden })} onPress={() => setAll(true)} /> : null}
        {all && h.regions.length > FOLD_AT ? <Button c={c} size="xs" variant="ghost" icon="ChevronUp" label={t("Show fewer")} onPress={() => setAll(false)} /> : null}
        {h.more > 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{h.more === 1 ? t("1 more region in this file isn't shown.") : t("{n} more regions in this file aren't shown.", { n: h.more })}</Text>
        ) : null}
      </View>
    </View>
  );
}

/** One clashing file: its name and what the two did, and under it, once opened, where they clash. */
function FileRow({ c, hostId, col, path, kind, startOpen }: { c: Colors; hostId: string; col: RadarCollision; path: string; kind: RadarCollision["files"][number]["kind"]; startOpen: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(startOpen);
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={path}
        accessibilityState={{ expanded: open }} aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={(st) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28, opacity: (st as Hover).hovered ? 0.75 : 1 }) as ViewStyle}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12, fontFamily: MONO }}>
          {path}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {t(KIND_WORDS[kind])}
        </Text>
      </Pressable>
      {open ? (
        <View style={{ paddingLeft: 19, paddingBottom: 4 }}>
          <HunkBody c={c} hostId={hostId} col={col} path={path} />
        </View>
      ) : null}
    </View>
  );
}

const PANEL_FILES = 20;

/** What "See the conflict" opens: the clashing files, each one a tap away from its regions. A lone file opens at once. */
function ConflictPanel({ c, hostId, col }: { c: Colors; hostId: string; col: RadarCollision }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const files = col.files.slice(0, PANEL_FILES);
  return (
    <View style={{ gap: 2, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 12, backgroundColor: k.code, ...ring(k.line2) }}>
      {files.map((f) => (
        <FileRow key={f.path} c={c} hostId={hostId} col={col} path={f.path} kind={f.kind} startOpen={col.files.length === 1} />
      ))}
      {col.total > files.length ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingBottom: 4, fontFamily: SANS }}>{t("and {n} more", { n: col.total - files.length })}</Text> : null}
    </View>
  );
}

/** "See the conflict": opens and closes the panel under a collision. */
function SeeButton({ c, open, onPress }: { c: Colors; open: boolean; onPress: () => void }) {
  const t = useT();
  return (
    <Button
      c={c}
      size="xs"
      variant={open ? "secondary" : "ghost"}
      icon="FileDiff"
      label={open ? t("Hide the conflict") : t("See the conflict")}
      tip={t("Opens each clashing file with the lines of both sides, read from git when you open it. Nothing is changed or sent.")}
      onPress={onPress}
    />
  );
}

/**
 * "Update from main" on a collision with main: the branch's agent is asked, once per tap, to bring
 * main in and resolve the clashing regions. Nothing for two branches: the one that merges second waits.
 */
function UpdateButton({ c, col, busy, onUpdate }: { c: Colors; col: RadarCollision; busy: boolean; onUpdate: () => void }) {
  const t = useT();
  if (!col.a.main && !col.b.main) return null;
  const mine = col.a.main ? col.b : col.a;
  if (col.updated) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Asked to update")}</Text>
      </View>
    );
  }
  return (
    <Button
      c={c}
      size="xs"
      variant="secondary"
      icon="RefreshCw"
      label={t("Update from main")}
      tip={
        mine.agentId
          ? t("Sends this branch's agent one message: its branch will conflict with main in these files, the clashing lines, and to bring main in, resolve them keeping both intents, run the check and never push. It waits for the end of the turn if the agent is working. Nothing is sent until you tap.")
          : t("There is no thread here to ask.")
      }
      busy={busy}
      disabled={busy || !mine.agentId}
      onPress={onUpdate}
    />
  );
}

/** Two branches: who resolves after whom. The one that merges second waits for the first. Null against main (that one has Update from main). */
function waitsWords(col: RadarCollision, workspaceId: string, t: Translate): string | null {
  if (col.a.main || col.b.main) return null;
  const first = col[col.first];
  const second = col.first === "a" ? col.b : col.a;
  return second.workspaceId === workspaceId ? t("Resolve after “{name}” merges", { name: first.title || t("Untitled") }) : t("“{name}” resolves after this one merges", { name: second.title || t("Untitled") });
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────────

/** A file, as a small chip: its name, with the whole path in the tooltip. */
function FileChip({ c, path }: { c: Colors; path: string }) {
  const tip = useTooltip(c, path);
  return (
    <Pressable {...tip} accessible accessibilityRole="text" accessibilityLabel={path} focusable={false} style={{ paddingHorizontal: 6, height: 20, justifyContent: "center", borderRadius: 5, backgroundColor: alpha(c.foreground, 0.07) }}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11, fontFamily: MONO }}>
        {path.split("/").pop()}
      </Text>
    </Pressable>
  );
}

/** A thread's title (a tap opens it) or "main" for the default branch. */
function SideTitle({ c, side, hostId }: { c: Colors; side: RadarSide; hostId: string }) {
  const t = useT();
  if (side.main) {
    return (
      <View style={{ paddingHorizontal: 6, height: 20, justifyContent: "center", borderRadius: 5, backgroundColor: alpha(c.foreground, 0.07) }}>
        <Text style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>{side.title}</Text>
      </View>
    );
  }
  const name = side.title || t("Untitled");
  const id = side.agentId;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("Open {name}", { name })}
      disabled={!id}
      onPress={() => id && openAgent(id, hostId)}
      style={(st) => ({ flexShrink: 1, minWidth: 0, borderRadius: 4, opacity: (st as Hover).hovered && id ? 0.75 : 1 }) as ViewStyle}
    >
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
        {name}
      </Text>
    </Pressable>
  );
}

/** "Tell both" (or "Tell it" against main), and "Told" once both have been. `breaks`: the note is about a clean merge whose check fails. */
function TellButton({ c, col, busy, onTell, breaks = false }: { c: Colors; col: Tellable & { told: boolean }; busy: boolean; onTell: () => void; breaks?: boolean }) {
  const t = useT();
  if (col.told) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Told")}</Text>
      </View>
    );
  }
  const branches = [col.a, col.b].filter((s) => !s.main).length;
  return (
    <Button
      c={c}
      size="xs"
      variant="secondary"
      icon="MessagesSquare"
      label={branches > 1 ? t("Tell both") : t("Tell it")}
      tip={
        !canTell(col)
          ? t("There is no thread here to tell.")
          : breaks
            ? t("Each agent gets a note naming the other branch, saying the merge is clean but the check fails together, with the end of the failing output. Nothing is sent until you tap.")
            : t("Each agent gets a note naming the other branch, the files, and what the other changed in them. Nothing is sent until you tap.")
      }
      busy={busy}
      disabled={busy || !canTell(col)}
      onPress={onTell}
    />
  );
}

/**
 * One collision in the strip: the two threads, what they did, the files, since when, how big, who
 * merges first; the taps to tell, to update from main (against main) and to see the conflict.
 */
function StripRow({ c, col, hostId, busy, onTell, busyUpdate, onUpdate }: { c: Colors; col: RadarCollision; hostId: string; busy: boolean; onTell: () => void; busyUpdate: boolean; onUpdate: () => void }) {
  const t = useT();
  const now = useNow(30_000);
  const hint = mergeHint(col, t);
  const hintTip = useTooltip(c, hint.why);
  const words = t(KIND_WORDS[col.kind]);
  const size = sizeWords(col.size, t);
  const [seeing, setSeeing] = useState(false);
  return (
    <View
      accessible
      accessibilityLabel={`${col.a.title} ${col.b.main ? t("conflicts with main") : t("will conflict with")} ${col.b.title}: ${words}`}
      style={{ gap: 6, paddingVertical: 8, paddingHorizontal: 8 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 22 }}>
        <Icon name="GitMerge" size={14} color={c.statusWarning} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
          <SideTitle c={c} side={col.a} hostId={hostId} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>↔</Text>
          <SideTitle c={c} side={col.b} hostId={hostId} />
        </View>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
          {words}
        </Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingLeft: 22 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, flexShrink: 1, minWidth: 0 }}>
          {col.files.slice(0, 3).map((f) => (
            <FileChip key={f.path} c={c} path={f.path} />
          ))}
          {col.total > 3 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, alignSelf: "center", fontFamily: SANS }}>{`+${col.total - 3}`}</Text> : null}
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{sinceWords(col.since, now, t)}</Text>
        {size ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{size}</Text> : null}
        <Pressable {...hintTip} accessible accessibilityRole="text" accessibilityLabel={`${hint.text}. ${hint.why}`} focusable={false}>
          <Text style={{ color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>{hint.text}</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <TellButton c={c} col={col} busy={busy} onTell={onTell} />
        <UpdateButton c={c} col={col} busy={busyUpdate} onUpdate={onUpdate} />
        <SeeButton c={c} open={seeing} onPress={() => setSeeing(!seeing)} />
      </View>
      {seeing ? (
        <View style={{ paddingLeft: 22, paddingTop: 2 }}>
          <ConflictPanel c={c} hostId={hostId} col={col} />
        </View>
      ) : null}
    </View>
  );
}

// ── Breaks together (1.14) ────────────────────────────────────────────────────────────────────

const isBreak = (p: RadarTogether) => p.result?.verdict === "breaks";

/** How a side is named in a sentence: "main", or its title in quotes. */
const named = (s: RadarSide, t: Translate) => (s.main ? "main" : `“${s.title || t("Untitled")}”`);

/** Why a pair was not checked. The daemon sends a code; the words, and their translation, are here. */
function whyNot(r: TogetherResultView, item: RadarTogether, t: Translate): string {
  const code = r.code as NotChecked | null;
  const side = r.side === "a" ? item.a : r.side === "b" ? item.b : null;
  const base = code && code in NOT_CHECKED ? t(NOT_CHECKED[code], { name: side ? side.title || t("Untitled") : "" }) : t("The check couldn't be run.");
  return r.detail && (code === "copy" || code === "merge") ? `${base} ${r.detail}` : base;
}

/** One pair's answer in a line: an icon, a tone and the words. `name`: the other side, when the line sits in a workspace's own card. */
function status(c: Colors, item: RadarTogether, t: Translate, name?: string): { icon: string; tone: string; text: string } {
  const r = item.result;
  if (item.state !== "idle") return { icon: "RefreshCw", tone: c.foregroundMuted, text: name ? t("Checking the merge with {name}…", { name }) : t("Checking the merge…") };
  if (!r) return { icon: "GitMerge", tone: c.foregroundMuted, text: name ? t("Merges cleanly with {name}", { name }) : t("Merges cleanly") };
  if (r.verdict === "passes") return { icon: "CircleCheck", tone: c.statusSuccess, text: name ? t("Passes together with {name}", { name }) : t("Passes together") };
  if (r.verdict === "fails-alone") {
    const who = r.side === "both" ? null : r.side === "a" ? item.a : item.b;
    return { icon: "CircleX", tone: c.statusWarning, text: who ? t("{name} fails the check on its own", { name: named(who, t) }) : t("Both fail the check on their own") };
  }
  const why = whyNot(r, item, t);
  return { icon: "CircleAlert", tone: c.foregroundMuted, text: name ? t("Not checked with {name}: {why}", { name, why }) : t("Not checked: {why}", { why }) };
}

/** The failing output, folded until asked for: the last lines, in a quiet well. */
function Output({ c, text }: { c: Colors; text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  const label = open ? t("Hide the failing output") : t("Show the failing output");
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }} aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={(st) => ({ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", opacity: (st as Hover).hovered ? 0.75 : 1 }) as ViewStyle}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{label}</Text>
      </Pressable>
      {open ? (
        <View style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
          <Text selectable style={{ color: c.foreground, fontSize: 11.5, lineHeight: 17, fontFamily: MONO }}>
            {lastLines(text)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** What a break says under its title: the merge is clean, the check fails; and, when it is, that the files have changed since. */
function BreakBody({ c, item, busyTell, busyCheck, onTell, onCheck, extra }: { c: Colors; item: RadarTogether; busyTell: boolean; busyCheck: boolean; onTell: () => void; onCheck: () => void; extra?: ReactNode }) {
  const t = useT();
  const running = item.state !== "idle" || busyCheck;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{t("The merge is clean, but the check fails on the merged files.")}</Text>
      {item.stale ? <Text style={{ color: c.statusWarning, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{t("Checked before the last changes")}</Text> : null}
      <Output c={c} text={item.result?.tail ?? ""} />
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
        {item.stale ? (
          // A note about files that have changed since would say something the files no longer say: check again first.
          <Button c={c} size="xs" variant="secondary" icon="RefreshCw" label={running ? t("Checking…") : t("Check again")} busy={running} disabled={!item.command} onPress={onCheck} />
        ) : (
          <TellButton c={c} col={item} busy={busyTell} onTell={onTell} breaks />
        )}
        {extra}
      </View>
    </View>
  );
}

/** A break in Mission's strip: the two threads, and what is wrong with their merge. */
function BreakStripRow({ c, item, hostId, busyTell, busyCheck, onTell, onCheck }: { c: Colors; item: RadarTogether; hostId: string; busyTell: boolean; busyCheck: boolean; onTell: () => void; onCheck: () => void }) {
  const t = useT();
  return (
    <View style={{ gap: 6, paddingVertical: 8, paddingHorizontal: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 22 }}>
        <Icon name="TriangleAlert" size={14} color={c.statusWarning} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
          <SideTitle c={c} side={item.a} hostId={hostId} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>↔</Text>
          <SideTitle c={c} side={item.b} hostId={hostId} />
        </View>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.statusWarning, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>
          {t("Breaks together")}
        </Text>
      </View>
      <View style={{ paddingLeft: 22 }}>
        <BreakBody c={c} item={item} busyTell={busyTell} busyCheck={busyCheck} onTell={onTell} onCheck={onCheck} />
      </View>
    </View>
  );
}

/** One clean pair in the strip's folded list: the two threads, its answer, and the tap that asks. */
function CleanRow({ c, item, hostId, busy, onCheck }: { c: Colors; item: RadarTogether; hostId: string; busy: boolean; onCheck: () => void }) {
  const t = useT();
  const s = status(c, item, t);
  const running = item.state !== "idle" || busy;
  return (
    <View style={{ gap: 4, paddingVertical: 6, paddingHorizontal: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 22 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
          <SideTitle c={c} side={item.a} hostId={hostId} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>↔</Text>
          <SideTitle c={c} side={item.b} hostId={hostId} />
        </View>
        <View style={{ flex: 1 }} />
        {needsCheck(item) || running ? <Button c={c} size="xs" variant="secondary" icon="ShieldCheck" label={running ? t("Checking…") : item.stale ? t("Check again") : t("Check together")} busy={running} disabled={!item.command} onPress={onCheck} /> : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, paddingLeft: 2 }}>
        <View style={{ paddingTop: 2 }}>
          <Icon name={s.icon} size={12} color={s.tone} />
        </View>
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{item.stale && item.result ? `${s.text} · ${t("Checked before the last changes")}` : s.text}</Text>
      </View>
    </View>
  );
}

const CLEAN_ROWS = 8;

/**
 * The pairs that merge without a conflict, folded under the conflicts: each with a tap that builds
 * the merge in a throwaway copy and runs the project's check on it. Folded because most of the time
 * there is nothing to say about them.
 */
function CleanGroup({ c, items, hostId, busy, onCheck }: { c: Colors; items: readonly RadarTogether[]; hostId: string; busy: string | null; onCheck: (item: RadarTogether) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const running = items.some((i) => i.state !== "idle");
  const label = t("Clean merges");
  return (
    <View style={{ gap: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }} aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={(st) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 30, paddingHorizontal: 8, opacity: (st as Hover).hovered ? 0.75 : 1 }) as ViewStyle}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{label}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{items.length}</Text>
        {running ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{`· ${t("Checking…")}`}</Text> : null}
      </Pressable>
      {open ? (
        <>
          {items.slice(0, CLEAN_ROWS).map((item) => (
            <CleanRow key={item.id} c={c} item={item} hostId={hostId} busy={busy === item.id} onCheck={() => onCheck(item)} />
          ))}
          {items.length > CLEAN_ROWS ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 8, paddingBottom: 4, fontFamily: SANS }}>{t("and {n} more", { n: items.length - CLEAN_ROWS })}</Text> : null}
        </>
      ) : null}
    </View>
  );
}

/** The command a card says it will run, cut so a long one can't take the card over. */
const clip = (command: string) => (command.length > 70 ? `${command.slice(0, 69)}…` : command);

/**
 * In a workspace's Overview: how its merges with main and with the other active workspaces stand,
 * one line each, and the tap that checks them. It says what it will run before it does.
 */
function TogetherCard({ c, items, workspaceId, busy, onCheck }: { c: Colors; items: readonly RadarTogether[]; workspaceId: string; busy: boolean; onCheck: () => void }) {
  const t = useT();
  const command = items.find((i) => i.command)?.command ?? null;
  const running = items.some((i) => i.state !== "idle") || busy;
  const ask = items.some(needsCheck);
  return (
    <Card c={c} padded={false} glow={false}>
      <View style={{ gap: 6, paddingVertical: 11, paddingHorizontal: 14 }}>
        {items.map((item) => {
          const s = status(c, item, t, named(otherOf(item, workspaceId), t));
          return (
            <View key={item.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <View style={{ paddingTop: 2 }}>
                <Icon name={s.icon} size={14} color={s.tone} />
              </View>
              <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
                {item.stale && item.result ? `${s.text} · ${t("Checked before the last changes")}` : s.text}
              </Text>
            </View>
          );
        })}
        {ask || running ? (
          <View style={{ gap: 6, paddingLeft: 22, paddingTop: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Button c={c} size="xs" variant="secondary" icon="ShieldCheck" label={running ? t("Checking…") : t("Check together")} busy={running} disabled={!command} onPress={onCheck} />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
              {command ? t("Runs {command} on the merge in a throwaway copy. Your files and branches aren't touched.", { command: clip(command) }) : t("There is no check to run here.")}
            </Text>
          </View>
        ) : null}
      </View>
    </Card>
  );
}

/** A break in a workspace's Overview: "Breaks together with “Add cache”", the failing output on expand, Tell both. */
function BreakCard({ c, item, workspaceId, hostId, busyTell, busyCheck, onTell, onCheck }: { c: Colors; item: RadarTogether; workspaceId: string; hostId: string; busyTell: boolean; busyCheck: boolean; onTell: () => void; onCheck: () => void }) {
  const t = useT();
  const other = otherOf(item, workspaceId);
  const open = other.agentId ? () => openAgent(other.agentId!, hostId) : null;
  return (
    <Card c={c} tone={c.statusWarning} padded={false} glow={false}>
      <View style={{ gap: 6, paddingVertical: 11, paddingHorizontal: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View style={{ paddingTop: 1 }}>
            <Icon name="TriangleAlert" size={15} color={c.statusWarning} />
          </View>
          <Text accessibilityRole="header" style={{ flex: 1, color: c.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18, fontFamily: SANS }}>
            {t("Breaks together with {name}", { name: named(other, t) })}
          </Text>
        </View>
        <View style={{ paddingLeft: 23 }}>
          <BreakBody
            c={c}
            item={item}
            busyTell={busyTell}
            busyCheck={busyCheck}
            onTell={onTell}
            onCheck={onCheck}
            extra={open ? <Button c={c} size="xs" variant="ghost" icon="ArrowUpRight" label={other.main ? undefined : t("Open")} accessibilityLabel={t("Open {name}", { name: other.title })} onPress={open} /> : null}
          />
        </View>
      </View>
    </Card>
  );
}

// ── Mission Control ───────────────────────────────────────────────────────────────────────────

/**
 * The chip for the lanes' header: "Conflicts 2" in the warning colour while two branches will
 * conflict, "Breaks together 1" for a merge that is clean and fails its check (both, when both: the
 * second with its own word), a quiet "No conflicts" once at least two were compared and merge
 * cleanly. Nothing while the radar is off or has nothing to compare.
 */
export function RadarChip({ c, hostId }: { c: Colors; hostId: string }) {
  const t = useT();
  const radar = useRadar(hostId);
  const n = radar.collisions.length;
  const nb = radar.together.filter(isBreak).length;
  const [open, toggle] = useRadarOpen(n + nb > 0);
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color", 140);
  if (!radar.enabled || (!n && !nb && !radar.needsGit && radar.checked < 2)) return null;
  const tone = n || nb ? c.statusWarning : c.foregroundMuted;
  const label = n ? t("Conflicts") : nb ? t("Breaks together") : radar.needsGit ? t("Radar") : t("No conflicts");
  const said = [n ? t("Collision radar: {n} pairs of branches will conflict", { n }) : "", nb ? t("{n} clean merges fail the check together", { n: nb }) : ""].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={said.length ? said.join(". ") : t("Collision radar: no conflicts")}
      accessibilityState={{ selected: open }} aria-selected={open}
      onPress={toggle}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 5, height: 24, paddingHorizontal: 9, borderRadius: 12, backgroundColor: open ? alpha(tone, 0.14) : (st as Hover).hovered ? k.hover : alpha(c.foreground, 0.05) } as ViewStyle, ease]}
    >
      <Icon name={n ? "GitMerge" : nb ? "TriangleAlert" : "ShieldCheck"} size={12} color={tone} />
      <Text numberOfLines={1} style={{ color: n || nb || open ? tone : c.foreground, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
      {n || nb ? <Text style={{ color: tone, fontSize: 11.5, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{n || nb}</Text> : null}
      {n && nb ? <Text style={{ color: tone, fontSize: 11.5, fontFamily: SANS }}>{`· ${t("Breaks")} ${nb}`}</Text> : null}
    </Pressable>
  );
}

/**
 * The strip above the lanes: one row per collision, one per clean merge that breaks together, or one
 * calm line when the branches that were compared merge cleanly; under them, folded, the pairs that
 * merge without a conflict, each with a tap that checks the merge. Shown while there is something to
 * say, until the chip closes it.
 */
export function RadarStrip({ c, hostId }: { c: Colors; hostId: string }) {
  const t = useT();
  const radar = useRadar(hostId);
  const { busy, tell } = useTell(hostId);
  const { busy: updating, update } = useUpdate(hostId);
  const { busy: checking, check } = useCheck(hostId);
  const n = radar.collisions.length;
  const breaks = radar.together.filter(isBreak);
  const clean = radar.together.filter((p) => !isBreak(p));
  const [open] = useRadarOpen(n + breaks.length > 0);
  const k = neutral(isLight(c.surface0));
  if (!radar.enabled || !open) return null;
  if (!n && !breaks.length && !radar.needsGit && radar.checked < 2) return null;
  return (
    <Enter>
      <View style={{ gap: 2, marginBottom: 14, padding: 6, borderRadius: 16, backgroundColor: k.well }}>
        {radar.needsGit ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 8 }}>
            <Icon name="CircleAlert" size={14} color={c.statusWarning} />
            <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("Collision radar needs git 2.38 or newer.")}</Text>
          </View>
        ) : n || breaks.length ? (
          <>
            {radar.collisions.map((col) => (
              <StripRow key={col.id} c={c} col={col} hostId={hostId} busy={busy === col.id} onTell={() => tell(col)} busyUpdate={updating === col.id} onUpdate={() => update(col)} />
            ))}
            {breaks.map((item) => (
              <BreakStripRow key={item.id} c={c} item={item} hostId={hostId} busyTell={busy === item.id} busyCheck={checking === item.id} onTell={() => tell(item)} onCheck={() => check(item.id, { id: item.id })} />
            ))}
          </>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 8 }}>
            <Icon name="CircleCheck" size={14} color={c.statusSuccess} />
            <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("No conflicts between {n} branches", { n: radar.checked })}</Text>
          </View>
        )}
        {radar.needsGit ? null : <CleanGroup c={c} items={clean} hostId={hostId} busy={checking} onCheck={(item) => check(item.id, { id: item.id })} />}
        {radar.skipped > 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 8, paddingBottom: 4, fontFamily: SANS }}>
            {radar.skipped === 1 ? t("1 workspace has too many changes to read quickly and was left out.") : t("{n} workspaces have too many changes to read quickly and were left out.", { n: radar.skipped })}
          </Text>
        ) : null}
      </View>
    </Enter>
  );
}

// ── A workspace's Overview ────────────────────────────────────────────────────────────────────

function CardRow({ c, col, workspaceId, hostId, busy, onTell, busyUpdate, onUpdate }: { c: Colors; col: RadarCollision; workspaceId: string; hostId: string; busy: boolean; onTell: () => void; busyUpdate: boolean; onUpdate: () => void }) {
  const t = useT();
  const now = useNow(30_000);
  const other = otherOf(col, workspaceId);
  const hint = mergeHint(col, t);
  const open = other.agentId ? () => openAgent(other.agentId!, hostId) : null;
  const [seeing, setSeeing] = useState(false);
  const waits = waitsWords(col, workspaceId, t);
  return (
    <Card c={c} tone={c.statusWarning} padded={false} glow={false}>
      <View style={{ gap: 6, paddingVertical: 11, paddingHorizontal: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View style={{ paddingTop: 1 }}>
            <Icon name="GitMerge" size={15} color={c.statusWarning} />
          </View>
          <Text accessibilityRole="header" style={{ flex: 1, color: c.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18, fontFamily: SANS }}>
            {sentence(col, other, t)}
          </Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, paddingLeft: 23, fontFamily: SANS }}>{[t(KIND_WORDS[col.kind]), sinceWords(col.since, now, t), sizeWords(col.size, t), hint.text].filter(Boolean).join(" · ")}</Text>
        {waits ? <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, paddingLeft: 23, fontFamily: SANS }}>{waits}</Text> : null}
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingLeft: 23, paddingTop: 2 }}>
          <TellButton c={c} col={col} busy={busy} onTell={onTell} />
          <UpdateButton c={c} col={col} busy={busyUpdate} onUpdate={onUpdate} />
          <SeeButton c={c} open={seeing} onPress={() => setSeeing(!seeing)} />
          {open ? <Button c={c} size="xs" variant="ghost" icon="ArrowUpRight" label={other.main ? undefined : t("Open")} accessibilityLabel={t("Open {name}", { name: other.title })} onPress={open} /> : null}
        </View>
        {seeing ? (
          <View style={{ paddingLeft: 23, paddingTop: 2 }}>
            <ConflictPanel c={c} hostId={hostId} col={col} />
          </View>
        ) : null}
      </View>
    </Card>
  );
}

/**
 * For a workspace's Overview: "Will conflict with “Add cache” in src/api/session.ts", with Tell
 * both; "Breaks together with “Add cache”" when the merge is clean and the check fails on it; and
 * the merges that are clean, with "Check together" (main, and up to three other workspaces). Nothing
 * when the radar is off or this workspace merges with nobody.
 */
export function RadarCard({ c, cwd, workspaceId, hostId }: { c: Colors; cwd: string; workspaceId: string; hostId: string }) {
  const radar = useRadar(hostId, cwd);
  const { busy, tell } = useTell(hostId);
  const { busy: updating, update } = useUpdate(hostId);
  const { busy: checking, check } = useCheck(hostId);
  const mine = radar.collisions.filter((col) => col.a.workspaceId === workspaceId || col.b.workspaceId === workspaceId);
  const picked = radar.enabled ? pickFor(radar.together, workspaceId) : [];
  const breaks = radar.together.filter((p) => isBreak(p) && (p.a.workspaceId === workspaceId || p.b.workspaceId === workspaceId));
  const rest = picked.filter((p) => !isBreak(p));
  if (!radar.enabled || (!mine.length && !breaks.length && !rest.length)) return null;
  return (
    <View style={{ gap: 8 }}>
      {mine.map((col) => (
        <CardRow key={col.id} c={c} col={col} workspaceId={workspaceId} hostId={hostId} busy={busy === col.id} onTell={() => tell(col)} busyUpdate={updating === col.id} onUpdate={() => update(col)} />
      ))}
      {breaks.map((item) => (
        <BreakCard key={item.id} c={c} item={item} workspaceId={workspaceId} hostId={hostId} busyTell={busy === item.id} busyCheck={checking === item.id} onTell={() => tell(item)} onCheck={() => check(item.id, { id: item.id })} />
      ))}
      {rest.length ? <TogetherCard c={c} items={rest} workspaceId={workspaceId} busy={checking === workspaceId} onCheck={() => check(workspaceId, { workspaceId })} /> : null}
    </View>
  );
}

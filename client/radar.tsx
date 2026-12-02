/**
 * Collision radar on screen (1.13): which branches will conflict when merged, read by the daemon with
 * git alone. Mission Control gets a chip ("Conflicts 2") and a strip above the lanes, in the look of
 * "Same files"; a workspace's Overview gets one card for its own collisions. Both say what the two
 * did, since when, and who should merge first, and offer "Tell both": one note to each agent, sent
 * only from your tap (or by the `radarTell` setting, which is off by default).
 *
 * The measuring is `server/radar.ts`; this file only reads it (every 20 s) and asks it to send.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { KIND_WORDS, ageWords, minutesSince } from "../shared/radar";
import { radarRead, radarTell, type RadarCollision, type RadarSide, type RadarView } from "../shared/radar-contracts";
import { useT, type Translate } from "./i18n";
import { useTooltip } from "./motion";
import { openAgent } from "./nav";
import { MONO, SANS, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { Button, Card, Enter, useEase, useNow } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ── What the daemon says ──────────────────────────────────────────────────────────────────────

const NONE: RadarView = { enabled: false, needsGit: null, checked: 0, collisions: [], at: null, computing: false, skipped: 0 };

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
    refetchInterval: (query) => ((query.state.data as RadarView | undefined)?.computing ? 3_000 : 20_000),
    staleTime: 8_000,
    placeholderData: keepPreviousData,
  });
  return q.data ?? NONE;
}

/** Tell both sides of a collision, one at a time, with the toast. */
function useTell(hostId: string): { busy: string | null; tell: (col: RadarCollision) => void } {
  const t = useT();
  const toast = useToast();
  const tellRpc = useRpc(radarTell);
  const client = useQueryClient();
  const [busy, setBusy] = useState(null as string | null);
  const tell = useCallback(
    (col: RadarCollision) => {
      if (busy) return;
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
          toast.error(errText(e));
          void client.invalidateQueries({ queryKey: ["faro-radar", hostId] });
        })
        .finally(() => setBusy(null));
    },
    [busy, client, hostId, t, toast, tellRpc],
  );
  return { busy, tell };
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
const otherOf = (col: RadarCollision, workspaceId: string): RadarSide => (col.a.workspaceId === workspaceId ? col.b : col.a);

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

const canTell = (col: RadarCollision) => [col.a, col.b].some((s) => !s.main && !!s.agentId);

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

/** "Tell both" (or "Tell it" against main), and "Told" once both have been. */
function TellButton({ c, col, busy, onTell }: { c: Colors; col: RadarCollision; busy: boolean; onTell: () => void }) {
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
      tip={canTell(col) ? t("Each agent gets a note naming the other branch, the files, and what the other changed in them. Nothing is sent until you tap.") : t("There is no thread here to tell.")}
      busy={busy}
      disabled={busy || !canTell(col)}
      onPress={onTell}
    />
  );
}

/** One collision in the strip: the two threads, what they did, the files, since when, who merges first. */
function StripRow({ c, col, hostId, busy, onTell }: { c: Colors; col: RadarCollision; hostId: string; busy: boolean; onTell: () => void }) {
  const t = useT();
  const now = useNow(30_000);
  const hint = mergeHint(col, t);
  const hintTip = useTooltip(c, hint.why);
  const words = t(KIND_WORDS[col.kind]);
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
        <Pressable {...hintTip} accessible accessibilityRole="text" accessibilityLabel={`${hint.text}. ${hint.why}`} focusable={false}>
          <Text style={{ color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>{hint.text}</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <TellButton c={c} col={col} busy={busy} onTell={onTell} />
      </View>
    </View>
  );
}

// ── Mission Control ───────────────────────────────────────────────────────────────────────────

/**
 * The chip for the lanes' header: "Conflicts 2" in the warning colour while two branches will
 * conflict, a quiet "No conflicts" once at least two were compared and merge cleanly. Nothing while
 * the radar is off or has nothing to compare.
 */
export function RadarChip({ c, hostId }: { c: Colors; hostId: string }) {
  const t = useT();
  const radar = useRadar(hostId);
  const n = radar.collisions.length;
  const [open, toggle] = useRadarOpen(n > 0);
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color", 140);
  if (!radar.enabled || (!n && !radar.needsGit && radar.checked < 2)) return null;
  const tone = n ? c.statusWarning : c.foregroundMuted;
  const label = n ? t("Conflicts") : radar.needsGit ? t("Radar") : t("No conflicts");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={n ? t("Collision radar: {n} pairs of branches will conflict", { n }) : t("Collision radar: no conflicts")}
      accessibilityState={{ selected: open }}
      onPress={toggle}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 5, height: 24, paddingHorizontal: 9, borderRadius: 12, backgroundColor: open ? alpha(tone, 0.14) : (st as Hover).hovered ? k.hover : alpha(c.foreground, 0.05) } as ViewStyle, ease]}
    >
      <Icon name={n ? "GitMerge" : "ShieldCheck"} size={12} color={tone} />
      <Text numberOfLines={1} style={{ color: n || open ? tone : c.foreground, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
      {n ? <Text style={{ color: tone, fontSize: 11.5, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{n}</Text> : null}
    </Pressable>
  );
}

/**
 * The strip above the lanes: one row per collision, or one calm line when the branches that were
 * compared merge cleanly. Shown while there is something to say, until the chip closes it.
 */
export function RadarStrip({ c, hostId }: { c: Colors; hostId: string }) {
  const t = useT();
  const radar = useRadar(hostId);
  const { busy, tell } = useTell(hostId);
  const n = radar.collisions.length;
  const [open] = useRadarOpen(n > 0);
  const k = neutral(isLight(c.surface0));
  if (!radar.enabled || !open) return null;
  if (!n && !radar.needsGit && radar.checked < 2) return null;
  return (
    <Enter>
      <View style={{ gap: 2, marginBottom: 14, padding: 6, borderRadius: 16, backgroundColor: k.well }}>
        {radar.needsGit ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 8 }}>
            <Icon name="CircleAlert" size={14} color={c.statusWarning} />
            <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("Collision radar needs git 2.38 or newer.")}</Text>
          </View>
        ) : n ? (
          radar.collisions.map((col) => <StripRow key={col.id} c={c} col={col} hostId={hostId} busy={busy === col.id} onTell={() => tell(col)} />)
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 8 }}>
            <Icon name="CircleCheck" size={14} color={c.statusSuccess} />
            <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("No conflicts between {n} branches", { n: radar.checked })}</Text>
          </View>
        )}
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

function CardRow({ c, col, workspaceId, hostId, busy, onTell }: { c: Colors; col: RadarCollision; workspaceId: string; hostId: string; busy: boolean; onTell: () => void }) {
  const t = useT();
  const now = useNow(30_000);
  const other = otherOf(col, workspaceId);
  const hint = mergeHint(col, t);
  const open = other.agentId ? () => openAgent(other.agentId!, hostId) : null;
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
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, paddingLeft: 23, fontFamily: SANS }}>{[t(KIND_WORDS[col.kind]), sinceWords(col.since, now, t), hint.text].join(" · ")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingLeft: 23, paddingTop: 2 }}>
          <TellButton c={c} col={col} busy={busy} onTell={onTell} />
          {open ? <Button c={c} size="xs" variant="ghost" icon="ArrowUpRight" label={other.main ? undefined : t("Open")} accessibilityLabel={t("Open {name}", { name: other.title })} onPress={open} /> : null}
        </View>
      </View>
    </Card>
  );
}

/**
 * For a workspace's Overview: "Will conflict with “Add cache” in src/api/session.ts", with Tell
 * both. Nothing when the radar is off or this workspace conflicts with nobody.
 */
export function RadarCard({ c, cwd, workspaceId, hostId }: { c: Colors; cwd: string; workspaceId: string; hostId: string }) {
  const radar = useRadar(hostId, cwd);
  const { busy, tell } = useTell(hostId);
  const mine = radar.collisions.filter((col) => col.a.workspaceId === workspaceId || col.b.workspaceId === workspaceId);
  if (!radar.enabled || !mine.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {mine.map((col) => (
        <CardRow key={col.id} c={c} col={col} workspaceId={workspaceId} hostId={hostId} busy={busy === col.id} onTell={() => tell(col)} />
      ))}
    </View>
  );
}

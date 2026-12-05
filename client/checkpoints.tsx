/**
 * Checkpoints: the turns Faro kept for one thread (the last ten), newest first. Restore puts the tracked
 * files back as they were before that turn (two taps; what is there now is saved as a stash, and Undo
 * takes it back) and hands your prompt back to the composer. Files the turn created stay unless you tick the box
 * on the armed row: then they go to .git/faro/trash, and Undo brings them back. Branch from here starts a new thread on its
 * own worktree from before that turn. Nothing runs until you tap; the server does the work.
 */
import { useAgent, useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import type { z } from "zod";
import { RING_META, turnBranch, turnRestore, turnsList } from "../shared/turns";
import { forceAfter, listSignature, newestFirst, newestRead, restoreOff, tapRestore, undoAfter } from "./checkpoint-flow";
import { fmtDate, getClient } from "./data";
import { currentLang, t } from "./i18n";
import { Btn, Card, Ico, Page, T, hairline, useEscape, type C } from "./kit";

type Listed = z.output<(typeof turnsList)["output"]>;
type Turn = Listed["turns"][number];

/** What the last tap said: the server's own words, whether it worked, and what can follow. */
type Note = { ok: boolean; text: string; undo: { turnId: string; prompt: string | null } | null; open: boolean };

/** A first tap on Restore asks; it is forgotten after this long, so a later tap never confirms by surprise. */
const ARMED_MS = 4_000;
/** A refused restore may be forced for this long: time to read why and tap twice, not for the rest of the session. */
const FORCE_MS = 15_000;

const fail = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function when(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? fmtDate(currentLang() === "es" ? "es" : "en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }, ms) : "";
}

/** Your prompt back where you type it, when the box is empty: never over something you started. */
function promptBack(agentId: string, text: string): boolean {
  try {
    const composer = getClient()?.composers({ agentId })[0];
    if (!composer || !text.trim() || composer.prompt.trim()) return false;
    composer.setPrompt(text);
    return true;
  } catch {
    return false;
  }
}

/** Takes it out again after an undo, if you left it as it was. */
function promptAway(agentId: string, text: string): void {
  try {
    const composer = getClient()?.composers({ agentId })[0];
    if (composer && composer.prompt.trim() === text.trim()) composer.setPrompt("");
  } catch {
    // The box stays as it is.
  }
}

export function CheckpointsScreen({ theme, params, host, layout, navigation }: PluginScreenProps) {
  const c = theme.colors;
  const agentId = params.agentId ?? "";
  const hostId = params.host || host.id;
  const list = useRpc(turnsList);
  const restore = useRpc(turnRestore);
  const branch = useRpc(turnBranch);
  const [data, setData] = useState<Listed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  /** The row whose Restore waits for a second tap, and the row a refused restore may now force. */
  const [armed, setArmed] = useState<string | null>(null);
  const [force, setForce] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  /** The armed row's "also move the new files to the trash": off on every new arming. */
  const [alsoNew, setAlsoNew] = useState(false);
  /** What the last restore asked about new files, for the force that may follow its refusal. */
  const lastNew = useRef<{ id: string; on: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const [reads] = useState(newestRead);
  const listRef = useRef(list);
  listRef.current = list;

  const title = useAgent(agentId, (a) => a.title || null);
  const status = useAgent(agentId, (a) => a.status);
  const agentBusy = status === "running" || status === "initializing";
  // The ring changes when a turn ends or is restored; the agent's status when one starts.
  const sig =
    useAgent(agentId, (a) => {
      const ring = a.metadata[RING_META] as Array<{ id?: string; r?: string }> | undefined;
      return `${a.status}|${ring?.map((e) => `${e.id}${e.r ?? ""}`).join(",") ?? ""}`;
    }) ?? "";

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      if (forceTimer.current) clearTimeout(forceTimer.current);
    };
  }, []);

  /** Sets the row a restore may force, and forgets it after FORCE_MS. */
  const allowForce = useCallback((id: string | null) => {
    if (forceTimer.current) clearTimeout(forceTimer.current);
    forceTimer.current = null;
    setForce(id);
    if (!id) return;
    forceTimer.current = setTimeout(() => {
      forceTimer.current = null;
      setForce(null);
    }, FORCE_MS);
  }, []);

  const load = useCallback(async () => {
    // Every read, even for no thread, outdates the one in flight: its answer is for a thread that is gone.
    const mine = reads.start();
    if (!agentId) return;
    try {
      const r = await listRef.current({ agentId });
      if (!alive.current || !reads.isNewest(mine)) return;
      setData(r);
      setError(null);
    } catch (e) {
      if (alive.current && reads.isNewest(mine)) setError(fail(e));
    }
  }, [agentId, reads]);

  // Opened again from the Command Center (a new `n`), or the ring moved: read the list again.
  useEffect(() => {
    void load();
  }, [load, sig, params.n]);

  // The turns the list held when a note or a force was last judged, to tell when a turn began or aged out.
  const listed = useRef<string | null>(null);
  useEffect(() => {
    setData(null);
    setNote(null);
    setArmed(null);
    allowForce(null);
    listed.current = null;
  }, [agentId, allowForce]);

  // The list changed: a note or a pending force was about the list as it was.
  const signature = data ? listSignature(data.turns) : null;
  useEffect(() => {
    if (signature === null) return;
    if (listed.current !== null && listed.current !== signature) {
      setNote(null);
      allowForce(null);
    }
    listed.current = signature;
  }, [signature, allowForce]);

  const disarm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setArmed(null);
    setAlsoNew(false);
  }, []);
  /** Arms a row's Restore; `withNew` is its box, ticked again when a refused restore comes back to be forced. */
  const arm = (id: string, withNew = false) => {
    if (timer.current) clearTimeout(timer.current);
    setAlsoNew(withNew);
    setArmed(id);
    timer.current = setTimeout(() => {
      timer.current = null;
      setArmed(null);
    }, ARMED_MS);
  };
  useEscape(armed ? disarm : null);

  async function runRestore(turn: Turn, forced: boolean, removeCreated: boolean) {
    setWorking(true);
    setNote(null);
    try {
      const r = await restore({ agentId, turnId: turn.id, action: "restore", ...(forced ? { force: true } : {}), ...(removeCreated ? { removeCreated: true } : {}) });
      if (!alive.current) return;
      allowForce(forceAfter(r, turn.id));
      const back = r.ok && r.prompt ? r.prompt : null;
      const put = back ? promptBack(agentId, back) : false;
      setNote({ ok: r.ok, text: put ? `${r.message} ${t("Your prompt is back in the composer.")}` : r.message, undo: undoAfter(r, turn.id, put ? back : null), open: r.ok });
    } catch (e) {
      if (alive.current) setNote({ ok: false, text: fail(e), undo: null, open: false });
    } finally {
      if (alive.current) setWorking(false);
      void load();
    }
  }

  async function runUndo(undo: NonNullable<Note["undo"]>) {
    setWorking(true);
    try {
      const r = await restore({ agentId, turnId: undo.turnId, action: "undo" });
      if (!alive.current) return;
      if (r.ok && undo.prompt) promptAway(agentId, undo.prompt);
      setNote({ ok: r.ok, text: r.message, undo: null, open: r.ok });
    } catch (e) {
      if (alive.current) setNote({ ok: false, text: fail(e), undo: null, open: false });
    } finally {
      if (alive.current) setWorking(false);
      void load();
    }
  }

  async function runBranch(turn: Turn) {
    setWorking(true);
    setNote(null);
    try {
      const r = await branch({ agentId, turnId: turn.id });
      if (!alive.current) return;
      setNote({ ok: r.ok, text: r.message, undo: null, open: false });
      if (r.ok && r.agentId) navigation?.openAgent({ agentId: r.agentId, serverId: hostId });
    } catch (e) {
      if (alive.current) setNote({ ok: false, text: fail(e), undo: null, open: false });
    } finally {
      if (alive.current) setWorking(false);
    }
  }

  const pressRestore = (turn: Turn) => {
    if (working) return;
    const tap = tapRestore(armed, force, turn.id);
    // Arming a row the server just refused (to force it) keeps what you ticked on the refused tap.
    if (tap === "arm") return arm(turn.id, force === turn.id && lastNew.current?.id === turn.id && lastNew.current.on);
    const removeCreated = alsoNew && !!turn.created?.count;
    lastNew.current = { id: turn.id, on: removeCreated };
    disarm();
    void runRestore(turn, tap === "force", removeCreated);
  };
  // Ticking the box keeps the row armed for another ARMED_MS, so a slow read never disarms it under you.
  const toggleNew = (turn: Turn) => arm(turn.id, !alsoNew);
  const pressBranch = (turn: Turn) => {
    if (working) return;
    disarm();
    void runBranch(turn);
  };

  const turns = data ? newestFirst(data.turns) : [];
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }}>
      <Page c={c}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T c={c} size="title" weight="600">
              {t("Checkpoints")}
            </T>
            <T c={c} size="small" muted lines={1}>
              {title ?? agentId.slice(0, 8)}
            </T>
          </View>
          <Btn c={c} icon="RefreshCw" title={t("Refresh")} onPress={() => void load()} />
        </View>

        {note ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 16 }}>
            <T c={c} size="small" muted={note.ok} color={note.ok ? undefined : c.statusDanger} selectable style={{ flex: 1 }}>
              {note.text}
            </T>
            {note.undo ? <Btn c={c} compact label={t("Undo")} disabled={working} onPress={() => void runUndo(note.undo!)} /> : null}
            {note.open && navigation ? <Btn c={c} compact label={t("Open")} icon="ArrowUpRight" onPress={() => navigation.openAgent({ agentId, serverId: hostId })} /> : null}
          </View>
        ) : null}

        {error ? (
          <T c={c} size="small" color={c.statusDanger} selectable style={{ marginTop: 16 }}>
            {error}
          </T>
        ) : null}

        {!data && !error && agentId ? (
          <T c={c} size="small" muted style={{ marginTop: 24 }}>
            {t("Loading…")}
          </T>
        ) : null}

        {(data && !turns.length) || !agentId ? (
          <T c={c} size="small" muted style={{ marginTop: 24 }}>
            {t("Turns show up here as the agent works. Faro keeps the last ten, to put a turn's files back or branch from it.")}
          </T>
        ) : null}

        {turns.length ? (
          <>
            <Card c={c} pad={4} style={{ marginTop: 20 }}>
              {turns.map((turn, i) => (
                <TurnRow
                  key={turn.id}
                  c={c}
                  turn={turn}
                  first={i === 0}
                  compact={!!layout?.compact}
                  armed={armed === turn.id}
                  alsoNew={armed === turn.id && alsoNew}
                  onAlsoNew={() => toggleNew(turn)}
                  forced={force === turn.id}
                  locked={working}
                  stopped={agentBusy}
                  onRestore={() => pressRestore(turn)}
                  onBranch={() => pressBranch(turn)}
                />
              ))}
            </Card>
            <T c={c} size="small" muted style={{ marginTop: 12 }}>
              {agentBusy ? t("It's working. Restore waits for the turn to end.") : t("Restoring puts tracked files back and saves what is there as a stash. Files the turn created stay, unless you tick the box to move them to the trash; Undo brings them back.")}
            </T>
          </>
        ) : null}
      </Page>
    </ScrollView>
  );
}

function TurnRow({
  c,
  turn,
  first,
  compact,
  armed,
  alsoNew,
  onAlsoNew,
  forced,
  locked,
  stopped,
  onRestore,
  onBranch,
}: {
  c: C;
  turn: Turn;
  first: boolean;
  compact: boolean;
  armed: boolean;
  /** Restore also moves the files the turn created to the trash (asked on the armed row only). */
  alsoNew: boolean;
  onAlsoNew: () => void;
  forced: boolean;
  /** A restore or a branch is running: nothing else starts. */
  locked: boolean;
  /** The agent is mid-turn: a restore would pull files out from under it. */
  stopped: boolean;
  onRestore: () => void;
  onBranch: () => void;
}) {
  const files = turn.files > 0 ? (turn.files === 1 ? t("1 file") : t("{n} files", { n: turn.files })) : t("no file changes");
  const meta = [when(turn.at), files, turn.restored ? t("Restored") : null].filter(Boolean).join("  ·  ");
  const aside = armed && turn.commits > 0 ? (turn.commits === 1 ? t("It also moves the branch back over 1 commit.") : t("It also moves the branch back over {n} commits.", { n: turn.commits })) : turn.elsewhere ? t("It began on another branch than the one checked out now.") : null;
  const actions = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Btn c={c} compact kind={armed ? "danger" : "outline"} label={armed ? (forced ? t("Restore anyway?") : t("Restore files?")) : t("Restore")} disabled={restoreOff(turn, stopped, locked)} onPress={onRestore} />
      <Btn c={c} compact icon="GitBranch" label={t("Branch from here")} disabled={locked} onPress={onBranch} />
    </View>
  );
  return (
    <View style={{ paddingVertical: 10, paddingHorizontal: 8, gap: 4, borderTopWidth: first ? 0 : 1, borderTopColor: hairline(c) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <T c={c} size="small" muted nums style={{ width: 28 }}>
          {`#${turn.n}`}
        </T>
        <T c={c} weight="500" lines={1} style={{ flex: 1, minWidth: 0 }}>
          {turn.prompt || t("(no text)")}
        </T>
        {compact ? null : actions}
      </View>
      <T c={c} size="small" muted lines={1} nums style={{ paddingLeft: 36 }}>
        {meta}
      </T>
      {aside ? (
        <T c={c} size="small" muted style={{ paddingLeft: 36 }}>
          {aside}
        </T>
      ) : null}
      {armed && turn.created && turn.created.count > 0 ? <NewFiles c={c} created={turn.created} on={alsoNew} onToggle={onAlsoNew} /> : null}
      {compact ? <View style={{ paddingLeft: 36, paddingTop: 4, alignItems: "flex-start" }}>{actions}</View> : null}
    </View>
  );
}

/**
 * The armed row's choice about the files the turn created: off by default (a restore never touches untracked
 * files unless asked). On, they are moved into .git/faro/trash, never deleted, and Undo brings them back.
 */
function NewFiles({ c, created, on, onToggle }: { c: C; created: { count: number; paths: string[] }; on: boolean; onToggle: () => void }) {
  const label = created.count === 1 ? t("Also move the 1 new file to the trash") : t("Also move the {n} new files to the trash", { n: created.count });
  const more = created.count - Math.min(created.paths.length, 3);
  const names = [...created.paths.slice(0, 3), ...(more > 0 ? [t("{n} more", { n: more })] : [])].join(", ");
  return (
    <View style={{ paddingLeft: 36, gap: 2 }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={label}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28, alignSelf: "flex-start" }}
      >
        <Ico name={on ? "SquareCheck" : "Square"} size={14} color={on ? c.accent : c.foregroundMuted} />
        <T c={c} size="small" weight={on ? "500" : "400"}>
          {label}
        </T>
      </Pressable>
      <T c={c} size="small" muted lines={1} selectable style={{ paddingLeft: 20 }}>
        {names}
      </T>
    </View>
  );
}

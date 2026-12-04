/**
 * One answer card, used everywhere something waits on you: the inbox, Process mode and Mission
 * Control. It says what the agent asks and, for a command, what it really runs; it answers in
 * place (Allow once, Always…, Deny; press and hold for what can't be undone), and every answer
 * waits a few seconds under a named Undo. Its footer says how loud this kind of notice is, and a
 * tap there turns your correction into a rule.
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, usePaseo, useRpc, useSettings, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import { copyText, Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { answerWait, faroSettings, readPr, snoozeAgent, steerSend } from "../shared/contracts";
import { ALERT_TYPE_LABEL, LEVEL_LABEL, levelFor, type AlertType, type Label, type Level, type RiskNote, type Wake } from "../shared/interrupt";
import { readRecap, type Choice } from "../shared/recap";
import { nextAfter } from "../shared/nextwait";
import { readAuto, readFailed, readWaiting } from "../shared/waiting";
import { itemSince, itemType } from "./attention";
import { ChoiceChips, YourCall, useAnswer } from "./choices";
import { DriftActions, DriftFacts } from "./contract";
import { readDrift } from "../shared/contract";
import { unsureNote } from "../shared/approve";
import { HoldButton } from "./hold";
import { useT, type Translate } from "./i18n";
import { TaintBanner } from "./taint";
import { useRules } from "./rules";
import { AlwaysSheet, LEVEL_ICON, LevelSheet, SnoozeSheet, levelTone, say } from "./sheets";
import { openAgent, openAgentRef } from "./nav";
import { MONO, R, SANS, T, agentBucket, ago, alpha, folderName, hairline, isLight, isListed, type Colors, type Hover, accentInk } from "./tokens";
import { offerUndo, useAnswered } from "./undo";
import { accentFill, haloGlass, Sheen } from "./ui";
import { installKeys } from "./web";

const WEB = Platform.OS === "web";

export const TYPE_ICON: Record<AlertType, string> = {
  destructive: "Trash2",
  permission: "ShieldQuestion",
  plan: "ListChecks",
  question: "MessageCircleQuestion",
  failure: "CircleX",
  limit: "Gauge",
  finished: "CircleCheck",
};

/** What the card's headline chip says for each kind. */
const TYPE_CHIP: Record<AlertType, string> = {
  destructive: "Can't be undone",
  permission: "Permission",
  plan: "Plan approval",
  question: "Question",
  failure: "Failed",
  limit: "Out of quota",
  finished: "Finished",
};

const RETRY = "Try that again. If it fails the same way, stop and tell me what you need from me.";

function Btn({
  c,
  label,
  onPress,
  kind = "secondary",
  icon,
  kbd,
  touch,
  busy,
  anchor,
  iconOnly,
}: {
  c: Colors;
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "danger" | "quiet";
  icon?: string;
  kbd?: string | null;
  touch: boolean;
  busy?: boolean;
  anchor?: { current: View | null };
  iconOnly?: boolean;
}) {
  const height = touch ? 44 : 32;
  const ink = kind === "primary" ? c.accentForeground : kind === "danger" ? c.statusDanger : c.foreground;
  const fill = (hovered: boolean) =>
    kind === "primary"
      ? accentFill(c, !!busy)
      : {
          backgroundColor:
            kind === "danger" ? alpha(c.statusDanger, hovered ? 0.18 : 0.11) : alpha(c.foreground, kind === "quiet" ? (hovered ? 0.07 : 0) : hovered ? 0.1 : isLight(c.surface0) ? 0.055 : 0.075),
        };
  return (
    <View ref={anchor as never} collapsable={false}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={busy}
        onPress={onPress}
        hitSlop={touch ? 2 : 4}
        style={(s) => [
          {
            height,
            minWidth: iconOnly ? height : undefined,
            paddingHorizontal: iconOnly ? 0 : touch ? 16 : 12,
            borderRadius: R.control,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            opacity: busy ? 0.6 : 1,
            transform: [{ scale: (s as Hover).pressed ? 0.97 : 1 }],
          },
          fill(!!(s as Hover).hovered),
        ]}
      >
        {icon ? <Icon name={icon} size={touch ? 16 : 14} color={kind === "quiet" ? c.foregroundMuted : ink} /> : null}
        {iconOnly ? null : (
          <Text
            numberOfLines={1}
            style={{
              color: ink,
              fontSize: touch ? 15 : 13,
              fontWeight: kind === "primary" ? "600" : "500",
              letterSpacing: -0.1,
              fontFamily: SANS,
            }}
          >
            {label}
          </Text>
        )}
        {kbd && WEB && !touch ? (
          <Text
            style={{
              color: kind === "primary" ? alpha(c.accentForeground, 0.7) : c.foregroundMuted,
              fontSize: 11,
              fontFamily: MONO,
            }}
          >
            {kbd}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

function noteTone(c: Colors, tone: RiskNote["tone"]): string {
  return tone === "bad" ? c.statusDanger : tone === "warn" ? c.statusWarning : tone === "ok" ? c.statusSuccess : c.foregroundMuted;
}

/** "What it runs": the command as Faro will see it, and plain notes on what it does. */
function Runs({ c, t, command, file, notes, touch }: { c: Colors; t: Translate; command?: string; file?: string; notes?: readonly RiskNote[]; touch: boolean }) {
  const [open, setOpen] = useState(false);
  const long = (command?.length ?? 0) > 160;
  if (!command && !file) return null;
  return (
    <View
      style={{
        borderRadius: R.control,
        backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.04 : 0.06),
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      <Text
        style={{
          color: c.foregroundMuted,
          fontSize: T.micro,
          fontWeight: "600",
          letterSpacing: 0.4,
          textTransform: "uppercase",
          fontFamily: SANS,
        }}
      >
        {command ? t("What it runs") : t("What it changes")}
      </Text>
      <Text
        selectable
        numberOfLines={open || !long ? undefined : 3}
        style={{
          color: c.foreground,
          fontSize: touch ? 13.5 : 12.5,
          lineHeight: touch ? 19 : 17,
          fontFamily: MONO,
        }}
      >
        {command ? `$ ${command}` : file}
      </Text>
      {long ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen((v) => !v)} hitSlop={6}>
          <Text style={{ color: accentInk(c), fontSize: T.small, fontFamily: SANS }}>{open ? t("Show less") : t("Show all")}</Text>
        </Pressable>
      ) : null}
      {notes?.length ? (
        <View style={{ gap: 4 }}>
          {notes.map((n) => (
            <View key={n.text + (n.vars?.paths ?? "")} style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  marginTop: 6,
                  backgroundColor: noteTone(c, n.tone),
                }}
              />
              <Text
                style={{
                  flex: 1,
                  color: n.tone === "bad" ? c.statusDanger : c.foreground,
                  fontSize: T.small,
                  lineHeight: 18,
                  fontFamily: SANS,
                }}
              >
                {t(n.text, n.vars)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export type AnswerCardProps = {
  agentRef: AgentRef;
  c: Colors;
  touch: boolean;
  compact: boolean;
  onOpen: (agent: PluginAgentSnapshot) => void;
  /** This card takes the keyboard: ⏎ D A R S O, and the option letters. */
  keys?: boolean;
  /** Called once an answer is on its way (Process mode moves on). */
  onAnswered?: () => void;
  /** A bigger, roomier card (Process mode). */
  focus?: boolean;
};

export function AnswerCard({ agentRef, c, touch, compact, onOpen, keys, onAnswered, focus }: AnswerCardProps) {
  const t = useT();
  const toast = useToast();
  const paseo = usePaseo();
  const agent = useAgent(agentRef);
  const project = useWorkspace(
    agent?.workspace ?? "",
    (ws) => ({ id: ws.projectId, name: ws.projectDisplayName }),
    (a, b) => a?.id === b?.id && a?.name === b?.name,
  );
  const rules = useRules();
  const answerRpc = useRpc(answerWait);
  const snoozeRpc = useRpc(snoozeAgent);
  const steerRpc = useRpc(steerSend);
  const prRpc = useRpc(readPr);
  const answer = useAnswer(agentRef.id, readRecap(agent?.metadata)?.at);
  // After you answer, the next agent that waits on you can open on its own (off by default), with a
  // few seconds to stay. Process mode moves on in place, so it opens nothing.
  const settings = useSettings(faroSettings);
  const opensNext = settings.status === "ready" && settings.values.openNext && !onAnswered;
  const queue = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "needs", orderBy: ["lastActivityAt", "asc"] });
  const answeredNow = useAnswered();
  const nextRef = opensNext ? nextAfter(queue, agentRef.id, answeredNow) : null;
  const nextTitle = useAgent(nextRef?.id ?? "", (a) => a.title);
  const [picked, setPicked] = useState<string | null>(null);
  // A taste call hides the agent's lean until you ask for it (choices.tsx YourCall).
  const [revealed, setRevealed] = useState(false);
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [sheet, setSheet] = useState<"snooze" | "level" | "always" | null>(null);
  const [pr, setPr] = useState<number | null>(null);
  const alwaysRef = useRef<View | null>(null);
  const snoozeRef = useRef<View | null>(null);
  const levelRef = useRef<View | null>(null);
  const replyRef = useRef<{ focus(): void } | null>(null);
  // Two letters in one tick land before `answer.sending` paints: claim the question here.
  const picking = useRef(false);
  // Snooze offers "after the checks" and "when it merges" when the branch has a pull request.
  useEffect(() => {
    if (sheet !== "snooze" || !agent?.cwd) return;
    let live = true;
    void prRpc({ cwd: agent.cwd })
      .then((r) => live && setPr(r.pr && r.pr.state === "OPEN" ? r.pr.number : null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, agent?.cwd]);

  const waiting = agent ? readWaiting(agent.metadata) : null;
  const type: AlertType = agent ? itemType(agent, waiting) : "question";
  const pick = levelFor(type, project?.id, rules.levelRules, rules.levelDefaults, project?.name);
  // Rule of Two: this would be the third leg. It comes critical like a command that can't be undone, and holds the same way.
  const leak = waiting?.taint ?? null;
  const recap = agent ? readRecap(agent.metadata) : null;
  const taste = !!recap?.taste;
  // Off the plan (contract.tsx): what the contract says, what it did, and the three answers.
  const drift = agent ? readDrift(agent.metadata) : null;
  const off = drift?.state === "open" ? drift : null;
  // Approve for me sent this one to you: the judge's reason (approve.ts).
  const unsure = agent && waiting?.id ? unsureNote(agent.metadata, waiting.id) : null;
  const auto = agent ? readAuto(agent.metadata) : null;
  const failed = agent ? readFailed(agent.metadata) : null;
  const answerable = !!waiting?.id && (type === "permission" || type === "destructive");
  const choices = !waiting && agent?.status !== "running" && type === "question" ? (recap?.choices ?? null) : null;
  const title = agent?.title?.trim() || t("Untitled");
  const short = title.length > 48 ? `${title.slice(0, 47)}…` : title;

  const err = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e));

  /** "Opening the next one", for the length of an undo window; "Stay here" cancels it. */
  const goNext = () => {
    if (!nextRef) return;
    const ref = nextRef;
    offerUndo({
      label: "Opening the next one",
      detail: nextTitle?.trim() || null,
      icon: "ArrowRight",
      run: async () => {
        if (!openAgentRef(ref)) openAgent(ref.id, ref.hostId);
      },
      onError: (m) => toast.error(m),
    });
  };

  const send = (action: "allow" | "deny" | "instead", opts: { held?: boolean; always?: string } = {}) => {
    if (!agent || !waiting?.id) return;
    const requestId = waiting.id;
    const label = action === "allow" ? (opts.always ? "Allowed, rule added" : "Allowed once") : action === "deny" ? "Denied" : "Told it to archive instead";
    offerUndo({
      label,
      detail: short,
      icon: action === "allow" ? "Check" : action === "deny" ? "X" : "Archive",
      hide: [agent.id],
      run: async () => {
        const r = await answerRpc({
          agentId: agent.id,
          requestId,
          action,
          ...(opts.held ? { held: true } : {}),
          ...(opts.always ? { always: opts.always } : {}),
        });
        if (r.rule) await rules.addAllow(r.rule);
        goNext();
      },
      onError: (m) => toast.error(m),
    });
    onAnswered?.();
  };

  const snooze = (wake: Wake, label: Label) => {
    if (!agent) return;
    const id = agent.id;
    void snoozeRpc({ agentId: id, wake })
      .then(() => {
        offerUndo({
          label: "Snoozed",
          detail: say(t, label),
          icon: "Clock",
          revert: () => snoozeRpc({ agentId: id, wake: null }).then(() => undefined),
          onError: (m) => toast.error(m),
        });
        onAnswered?.();
        goNext();
      })
      .catch(err);
  };

  const setLevel = (level: Level) => {
    if (!project) return;
    const before = rules.levelRules.find((r) => r.type === type && r.project === project.id) ?? null;
    void rules
      .setLevel(type, project.id, project.name, level)
      .then(() =>
        offerUndo({
          label: "Rule added",
          detail: `${t(ALERT_TYPE_LABEL[type])} · ${project.name} · ${t(LEVEL_LABEL[level])}`,
          icon: LEVEL_ICON[level],
          revert: () => rules.restoreLevel(type, project.id, before),
          onError: (m) => toast.error(m),
        }),
      )
      .catch(err);
  };

  const sendReply = () => {
    const text = reply.trim();
    if (!agent || !text) return;
    const ref = agent.ref;
    setReply("");
    setReplying(false);
    offerUndo({
      label: "Replied",
      detail: text.length > 40 ? `${text.slice(0, 39)}…` : text,
      icon: "CornerDownLeft",
      hide: [agent.id],
      // Through the daemon, so a reply to a working agent leaves its "Steered" line in the chat.
      run: () => steerRpc({ agentId: ref.id, text, mode: "steer", hold: false }).then(goNext),
      onError: (m) => toast.error(m),
    });
    onAnswered?.();
  };

  const retry = () => {
    if (!agent) return;
    const ref = agent.ref;
    offerUndo({
      label: "Retried",
      detail: short,
      icon: "RotateCw",
      hide: [agent.id],
      run: () => paseo.agents.ref(ref).send(RETRY).then(goNext),
      onError: (m) => toast.error(m),
    });
    onAnswered?.();
  };

  const pickChoice = (x: Choice) => {
    // A second letter while the first is in flight must not "answer" with the stale send.
    if (picking.current || answer.sending || answer.done) return;
    picking.current = true;
    setPicked(x.letter);
    void answer.pick(x, taste ? !revealed : undefined).then(() => {
      picking.current = false;
      onAnswered?.();
      goNext();
    });
  };

  // Keys: only while this card has them and nothing else is being typed or shown over it.
  // The key listener is installed once; every handler it calls comes through this ref, so a new
  // question on the same card never answers with the previous render's closure.
  const latest = useRef({
    send,
    retry,
    pickChoice,
    onOpen,
    choices,
    answerable,
    type,
    agent,
    sheet,
    replying,
    waiting,
  });
  latest.current = {
    send,
    retry,
    pickChoice,
    onOpen,
    choices,
    answerable,
    type,
    agent,
    sheet,
    replying,
    waiting,
  };
  useEffect(() => {
    if (!keys) return;
    return installKeys((k) => {
      const s = latest.current;
      if (!s.agent || k.typing || k.dialog || k.mod || k.alt || k.repeat || s.sheet) return false;
      const key = k.key.length === 1 ? k.key.toUpperCase() : k.key;
      if (s.choices?.length) {
        const hit = s.choices.find((x) => x.letter === key);
        if (hit && !k.shift) {
          s.pickChoice(hit);
          return true;
        }
      }
      if (key === "Enter" && !k.shift) {
        if (s.answerable && s.type === "permission") s.send("allow");
        else if (s.type === "failure") s.retry();
        else s.onOpen(s.agent);
        return true;
      }
      if (key === "D" && s.answerable) {
        s.send("deny");
        return true;
      }
      if (key === "A" && s.answerable && s.type === "permission" && s.waiting?.exact && !s.choices?.length) {
        setSheet("always");
        return true;
      }
      if (key === "R") {
        setReplying(true);
        setTimeout(() => replyRef.current?.focus(), 30);
        return true;
      }
      if (key === "S") {
        setSheet("snooze");
        return true;
      }
      if (key === "O") {
        s.onOpen(s.agent);
        return true;
      }
      return false;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  if (!agent) return null;
  const since = itemSince(agent, waiting);
  const tone = type === "destructive" || type === "failure" ? c.statusDanger : pick.level === "urgent" ? c.statusWarning : c.accent;
  const said =
    type === "failure"
      ? (failed?.message ?? t("It stopped with an error."))
      : type === "limit"
        ? t("Out of quota. It can wait for the reset.")
        : (waiting?.title ?? recap?.question ?? (recap?.next ? `${t("Next:")} ${recap.next}` : (recap?.gist ?? null)));
  const pad = focus ? (touch ? 18 : 20) : 14;
  const keyHint = keys && WEB && !touch;

  // The verbs this kind of decision takes; Reply, Snooze and Open follow on every card.
  let verbs: ReactNode = null;
  if (answerable && type === "destructive" && compact) {
    // A phone: the hold gets the full width, the safe ways out share the row under it.
    verbs = (
      <View style={{ width: "100%", gap: 8 }}>
        <HoldButton c={c} label={leak ? t("Hold to allow") : t("Hold to run")} icon={leak ? "ShieldAlert" : undefined} onConfirm={() => send("allow", { held: true })} height={44} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          {leak ? null : (
            <View style={{ flex: 1 }}>
              <Btn c={c} touch={touch} label={t("Archive")} icon="Archive" onPress={() => send("instead")} />
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Btn c={c} touch={touch} label={t("Deny")} onPress={() => send("deny")} />
          </View>
        </View>
      </View>
    );
  } else if (answerable && type === "destructive") {
    verbs = (
      <>
        <HoldButton c={c} label={leak ? t("Hold to allow") : t("Hold to run")} icon={leak ? "ShieldAlert" : undefined} onConfirm={() => send("allow", { held: true })} height={touch ? 44 : 32} />
        {leak ? null : <Btn c={c} touch={touch} label={t("Archive instead")} icon="Archive" onPress={() => send("instead")} />}
        <Btn c={c} touch={touch} label={t("Deny")} kbd={keyHint ? "D" : null} onPress={() => send("deny")} />
      </>
    );
  } else if (answerable) {
    verbs = (
      <>
        <Btn c={c} touch={touch} kind="primary" label={t("Allow once")} kbd={keyHint ? "⏎" : null} onPress={() => send("allow")} />
        {waiting?.exact ? <Btn c={c} touch={touch} label={t("Always…")} kbd={keyHint ? "A" : null} anchor={alwaysRef} onPress={() => setSheet("always")} /> : null}
        <Btn c={c} touch={touch} label={t("Deny")} kbd={keyHint ? "D" : null} onPress={() => send("deny")} />
      </>
    );
  } else if (waiting) {
    verbs = (
      <Btn
        c={c}
        touch={touch}
        kind="primary"
        icon="ArrowUpRight"
        label={waiting.kind === "question" ? t("Open to answer") : t("Open to approve")}
        kbd={keyHint ? "⏎" : null}
        onPress={() => onOpen(agent)}
      />
    );
  } else if (type === "failure") {
    verbs = (
      <>
        <Btn c={c} touch={touch} kind="primary" icon="RotateCw" label={t("Retry")} kbd={keyHint ? "⏎" : null} onPress={retry} />
        {failed ? <Btn c={c} touch={touch} icon="Copy" label={t("Copy error")} onPress={() => void copyText(failed.message).then(() => toast.show(t("Copied")), err)} /> : null}
      </>
    );
  } else if (type === "limit") {
    verbs = <Btn c={c} touch={touch} kind="primary" icon="ArrowUpRight" label={t("Open to continue")} kbd={keyHint ? "⏎" : null} onPress={() => onOpen(agent)} />;
  }
  const tail = (
    <>
      <Btn
        c={c}
        touch={touch}
        kind="quiet"
        icon="CornerDownLeft"
        label={t("Reply")}
        iconOnly={compact}
        kbd={keyHint ? "R" : null}
        onPress={() => {
          setReplying((v) => !v);
          setTimeout(() => replyRef.current?.focus(), 30);
        }}
      />
      <Btn c={c} touch={touch} kind="quiet" icon="Clock" label={t("Snooze")} iconOnly={compact} kbd={keyHint ? "S" : null} anchor={snoozeRef} onPress={() => setSheet("snooze")} />
      <Btn c={c} touch={touch} kind="quiet" icon="ArrowUpRight" label={t("Open")} iconOnly={compact} kbd={keyHint ? "O" : null} onPress={() => onOpen(agent)} />
    </>
  );

  return (
    <View style={[haloGlass(c, tone), { borderRadius: R.card, padding: pad, gap: focus ? 14 : 11 }]}>
      <Sheen c={c} inset={R.card} />
      {/* Who and where, and since when */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View
          style={{
            width: 28,
            height: 28,
            borderRadius: 14,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: alpha(tone, 0.13),
          }}
        >
          <Icon name={leak ? "ShieldAlert" : TYPE_ICON[type]} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{
              color: c.foreground,
              fontSize: T.body,
              fontWeight: "600",
              letterSpacing: -0.15,
              fontFamily: SANS,
            }}
          >
            {title}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
            {[project?.name ?? folderName(agent.cwd), leak ? t("Third leg") : t(TYPE_CHIP[type]), t("waiting {time}", { time: t(ago(since)) })].join(" · ")}
          </Text>
        </View>
      </View>

      {said ? (
        <Text
          numberOfLines={focus ? 6 : 3}
          style={{
            color: c.foreground,
            fontSize: focus ? 16 : 14,
            lineHeight: focus ? 22 : 20,
            letterSpacing: -0.15,
            fontFamily: SANS,
          }}
        >
          {said}
        </Text>
      ) : null}

      {off ? <DriftFacts c={c} drift={off} /> : null}

      {unsure ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
          <View style={{ marginTop: 2 }}>
            <Icon name="Scale" size={13} color={c.foregroundMuted} />
          </View>
          <Text numberOfLines={3} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
            {t("The judge wasn't sure.")}
            {unsure.why ? ` ${unsure.why}` : ""}
          </Text>
        </View>
      ) : null}

      {leak ? <TaintBanner c={c} taint={leak} agentId={agent.id} touch={touch} /> : null}

      {answerable || waiting?.command ? <Runs c={c} t={t} command={waiting?.command} file={waiting?.file} notes={waiting?.notes} touch={touch} /> : null}

      {auto && answerable ? (
        <Text
          numberOfLines={2}
          style={{
            color: c.foregroundMuted,
            fontSize: T.small,
            fontFamily: SANS,
          }}
        >
          {auto.why === "own"
            ? t("Didn't ask about {what}: this thread created it.", {
                what: auto.what,
              })
            : t("Didn't ask about {what}: your rule {rule}.", {
                what: auto.what,
                rule: auto.rule ?? "",
              })}
        </Text>
      ) : null}

      {choices?.length && taste ? <YourCall c={c} recap={recap} revealed={revealed} onReveal={() => setRevealed(true)} /> : null}
      {choices?.length ? (
        <ChoiceChips
          c={c}
          choices={choices}
          taste={taste}
          compact={!focus}
          keys={keyHint}
          onPick={pickChoice}
          onNote={answer.note}
          disabled={answer.sending || answer.done}
          pending={answer.sending ? picked : null}
          answered={answer.done ? picked : null}
        />
      ) : null}

      {off && agent ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <DriftActions c={c} agentId={agent.id} drift={off} compact={!focus} />
        </View>
      ) : null}

      {/* The verbs get a row of their own; Reply, Snooze and Open sit on the level line below,
          so a long verb or a longer language never pushes them onto a line by themselves. */}
      {verbs ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
          }}
        >
          {verbs}
        </View>
      ) : null}

      {replying ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            ref={replyRef as never}
            value={reply}
            onChangeText={setReply}
            placeholder={answerable || waiting ? t("Reply without answering…") : t("Reply…")}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={t("Reply")}
            onSubmitEditing={sendReply}
            returnKeyType="send"
            style={{
              flex: 1,
              height: touch ? 44 : 34,
              paddingHorizontal: 12,
              borderRadius: R.control,
              backgroundColor: alpha(c.foreground, 0.05),
              color: c.foreground,
              fontSize: touch ? 16 : 13.5,
              fontFamily: SANS,
              outlineWidth: 0,
              borderWidth: 0,
            }}
          />
          <Btn c={c} touch={touch} kind="primary" icon="ArrowUp" label={t("Send")} iconOnly onPress={sendReply} />
        </View>
      ) : null}

      {/* How loud this is, and why. A tap corrects it for this kind of notice in this project. */}
      <View
        ref={levelRef}
        collapsable={false}
        style={{
          borderTopWidth: 1,
          borderTopColor: hairline(c),
          paddingTop: compact ? 4 : 6,
          marginTop: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("{level}: {reason}. Change how loud this is", {
            level: t(LEVEL_LABEL[pick.level]),
            reason: leak ? t("Third leg: all three risks at once") : t(pick.reason, pick.vars),
          })}
          disabled={type === "destructive" || !project}
          onPress={() => setSheet("level")}
          hitSlop={6}
          style={(s) => ({
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            minHeight: touch ? 32 : 20,
            opacity: (s as Hover).hovered ? 0.75 : 1,
          })}
        >
          <Icon name={LEVEL_ICON[pick.level]} size={13} color={levelTone(c, pick.level)} />
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: c.foregroundMuted,
              fontSize: T.small,
              fontFamily: SANS,
            }}
          >
            <Text style={{ color: levelTone(c, pick.level), fontWeight: "600" }}>{t(LEVEL_LABEL[pick.level])}</Text>
            {` · ${leak ? t("Third leg: all three risks at once") : t(pick.reason, pick.vars)}`}
          </Text>
          {type === "destructive" || !project || compact ? null : <Icon name="ChevronDown" size={13} color={c.foregroundMuted} />}
        </Pressable>
        {tail}
      </View>

      <SnoozeSheet c={c} open={sheet === "snooze"} onClose={() => setSheet(null)} anchor={snoozeRef} compact={compact} pr={pr} onPick={snooze} />
      <LevelSheet c={c} open={sheet === "level"} onClose={() => setSheet(null)} anchor={levelRef} compact={compact} type={type} level={pick.level} project={project?.name ?? null} onPick={setLevel} />
      {waiting?.exact && project ? (
        <AlwaysSheet
          c={c}
          open={sheet === "always"}
          onClose={() => setSheet(null)}
          anchor={alwaysRef}
          compact={compact}
          project={project.name}
          exact={waiting.exact}
          exactN={waiting.exactN ?? 0}
          broad={waiting.broad ?? null}
          broadN={waiting.broadN ?? 0}
          onConfirm={(pattern) => send("allow", { always: pattern })}
        />
      ) : null}
    </View>
  );
}

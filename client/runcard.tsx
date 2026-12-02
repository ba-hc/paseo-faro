/**
 * Two small things Faro adds to the chat itself: the line that says a message was a steer or an
 * interrupt, and the card under an answer that offers its shell commands with a Run button each.
 *
 * Run never starts on its own. Each command is shown in full with what it does; a tap runs it in a
 * terminal in the agent's folder (where Paseo shows it, and the capsule lists it), and a command
 * that can't be undone needs a press and hold. The output and the exit code come back here.
 */
import { usePaseo, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import type { z } from "zod";
import { commandsCard, runCommand, runRead } from "../shared/contracts";
import { MARK_TEXT, markData } from "../shared/steer";
import { HoldButton } from "./hold";
import { useT } from "./i18n";
import { MONO, R, SANS, T, alpha, hairline, isLight, neutral, type Colors } from "./tokens";
import { Button, Card, CardHeader, PixelLoader, Tag, ring } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

/** "Steered · Joins at the next step", a hairline either side, where the message landed. */
export function MarkLine({ item, theme }: PluginTimelineItemProps<z.output<typeof markData>>) {
  const c = theme.colors;
  const t = useT();
  const m = MARK_TEXT[item.data.mode];
  return (
    <View accessibilityLabel={`${t(m.title)}. ${t(m.detail)}`} style={[COLUMN, { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 }]}>
      <View style={{ flex: 1, height: 1, backgroundColor: hairline(c) }} />
      <Icon name={item.data.mode === "interrupt" ? "Zap" : "CornerDownRight"} size={12} color={item.data.mode === "interrupt" ? c.statusWarning : c.accent} />
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        <Text style={{ fontWeight: "600", color: c.foreground }}>{t(m.title)}</Text>
        {` · ${t(m.detail)}`}
      </Text>
      <View style={{ flex: 1, height: 1, backgroundColor: hairline(c) }} />
    </View>
  );
}

type Run = { terminalId: string; lines: string[]; exit: number | null; alive: boolean };
/** Runs by agent and command, so a card scrolled out of view and back keeps its output. */
const runs = new Map<string, Run>();
const runKey = (agentId: string, command: string) => `${agentId}\n${command}`;
/** The same output and state: a read that brought nothing new doesn't redraw the card. */
const sameRun = (a: Run, b: Run) =>
  a.terminalId === b.terminalId && a.exit === b.exit && a.alive === b.alive && a.lines.length === b.lines.length && a.lines.every((l, i) => l === b.lines[i]);
const WEB = Platform.OS === "web";

type Command = z.output<typeof commandsCard>["commands"][number];

function Output({ c, lines }: { c: Colors; lines: readonly string[] }) {
  if (!lines.length) return null;
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ gap: 1, paddingVertical: 8, paddingHorizontal: 10, borderRadius: R.control, backgroundColor: k.well, ...ring(k.line2) }}>
      {lines.map((l, i) => (
        <Text key={`${i}-${l.slice(0, 24)}`} selectable style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
          {l}
        </Text>
      ))}
    </View>
  );
}

function CommandRow({ c, agentId, cmd }: { c: Colors; agentId: string; cmd: Command }) {
  const t = useT();
  const toast = useToast();
  const paseo = usePaseo();
  const start = useRpc(runCommand);
  const read = useRpc(runRead);
  const key = runKey(agentId, cmd.command);
  const [run, setRun] = useState<Run | null>(() => runs.get(key) ?? null);
  const [starting, setStarting] = useState(false);
  const k = neutral(isLight(c.surface0));
  const live = !!run && run.alive && run.exit === null;

  // While it runs, read the terminal once a second; it stops when the command ends or the terminal closes.
  useEffect(() => {
    if (!run || !live) return;
    let off = false;
    const timer = setInterval(() => {
      read({ terminalId: run.terminalId, command: cmd.command })
        .then((r) => {
          if (off) return;
          const next = { terminalId: run.terminalId, ...r };
          setRun((was) => {
            if (was && sameRun(was, next)) return was;
            runs.set(key, next);
            return next;
          });
        })
        .catch(() => undefined);
    }, 1_000);
    return () => {
      off = true;
      clearInterval(timer);
    };
    // One timer per run; `run` changes every second, the terminal does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.terminalId, live]);

  const go = (held: boolean) => {
    if (starting || live) return;
    setStarting(true);
    start({ agentId, command: cmd.command, held })
      .then((r) => {
        const next: Run = { terminalId: r.terminalId, lines: [], exit: null, alive: true };
        runs.set(key, next);
        setRun(next);
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
      .finally(() => setStarting(false));
  };
  const close = () => {
    if (!run) return;
    void paseo.terminals
      .ref(run.terminalId)
      .kill()
      .catch(() => undefined);
    runs.delete(key);
    setRun(null);
  };

  const status =
    !run ? null : live ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <PixelLoader color={c.foregroundMuted} size={2} />
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Running…")}</Text>
      </View>
    ) : run.exit === 0 ? (
      <Tag c={c} label={t("Done · exit 0")} icon="Check" tone={c.statusSuccess} />
    ) : run.exit !== null ? (
      <Tag c={c} label={t("Failed · exit {n}", { n: run.exit })} icon="X" tone={c.statusDanger} />
    ) : (
      <Tag c={c} label={t("Terminal closed")} />
    );

  return (
    <View style={{ gap: 8, paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: 1, borderTopColor: hairline(c) }}>
      <View style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: R.control, backgroundColor: k.well, ...ring(k.line2) }}>
        <Text selectable style={{ color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: MONO }}>
          {cmd.command}
        </Text>
      </View>
      {cmd.notes.length ? (
        <View style={{ gap: 3 }}>
          {cmd.notes.map((n) => (
            <View key={n.text + (n.vars?.paths ?? n.vars?.target ?? "")} style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 6, backgroundColor: n.tone === "bad" ? c.statusDanger : n.tone === "warn" ? c.statusWarning : n.tone === "ok" ? c.statusSuccess : c.foregroundMuted }} />
              <Text style={{ flex: 1, color: n.tone === "bad" ? c.statusDanger : c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>{t(n.text, n.vars)}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {run ? <Output c={c} lines={run.lines} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        {live ? null : cmd.risk === "destructive" ? (
          <HoldButton c={c} label={run ? t("Hold to run again") : t("Hold to run")} icon="Play" onConfirm={() => go(true)} height={26} busy={starting} />
        ) : (
          <Button c={c} size="xs" variant={run ? "secondary" : "primary"} icon="Play" label={run ? t("Run again") : t("Run")} busy={starting} onPress={() => go(false)} />
        )}
        {run && run.lines.length ? (
          <Button c={c} size="xs" variant="ghost" icon="Copy" label={t("Copy output")} onPress={() => void copyText(run.lines.join("\n")).then(() => toast.show(t("Copied")), () => undefined)} />
        ) : null}
        {run ? <Button c={c} size="xs" variant="ghost" icon={live ? "Square" : "X"} label={live ? t("Stop") : t("Close terminal")} onPress={close} /> : null}
        <View style={{ flex: 1 }} />
        {status}
      </View>
    </View>
  );
}

/** "Commands in this answer": one row per command, each with its own Run. */
export function CommandsCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof commandsCard>>) {
  const c = theme.colors;
  const t = useT();
  const n = item.data.commands.length;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false} glow={false}>
        <CardHeader c={c} icon="SquareTerminal" title={t("Commands in this answer")} sub={String(n)} trailing={WEB ? <Text style={{ color: alpha(c.foregroundMuted, 0.9), fontSize: T.micro, fontFamily: SANS }}>{t("Runs only when you press Run")}</Text> : null} />
        {item.data.commands.map((cmd) => (
          <CommandRow key={cmd.command} c={c} agentId={agentId} cmd={cmd} />
        ))}
      </Card>
    </View>
  );
}

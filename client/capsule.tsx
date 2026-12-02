/**
 * The activity capsule above the composer: what runs beside the agent's own turn. A pill says how
 * many ("2 helpers · 1 terminal"); its popover lists them: helpers (agents it started, with their
 * model), terminals (what they run, a port when they print one, the last three lines, Stop) and the
 * shells and monitors it left running (Stop). It reads terminals only while the popover is open.
 */
import { useAgent, useAgents, usePaseo, useTerminal, useTerminals, type AgentRef, type TerminalRef } from "@getpaseo/plugin/client";
import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { LABEL_ROLE, ROLE_BTW } from "../shared/contracts";
import { EXIT_MARK, exitCodeOf } from "../shared/blocks";
import { capsuleParts, lastLines, portOf, terminalName, type Counts } from "../shared/capsule";
import { useT, type Translate } from "./i18n";
import { openAgentRef } from "./nav";
import { PopHeader, rowFill } from "./popover";
import { MONO, R, SANS, T, alpha, hairline, modelLabel, type Colors, type Hover } from "./tokens";
import { Elapsed, IconButton, PulseDot } from "./ui";

/** Terminals Faro started for a Run button are named like this; the capsule lists them with workspace scripts. */
export const RUN_PREFIX = "Faro · ";

/** Whether a terminal is a thing the agent (or a script) keeps running, not an idle shell you opened. */
export const isRunning = (t: { isScript: boolean; title: string }): boolean => t.isScript || t.title.startsWith(RUN_PREFIX);

const running = (status: string) => status === "running" || status === "initializing";

/** Helpers (agents this one started that are still working) and terminals, counted for the pill. */
export function useCapsuleCounts(agentId: string | null, workspaceId: string | null): Counts {
  const helpers = useAgents({ where: (a) => !!agentId && a.parentAgentId === agentId && running(a.status) && a.labels[LABEL_ROLE] !== ROLE_BTW });
  const terminals = useTerminals({ where: (t) => !!workspaceId && t.workspace.id === workspaceId && isRunning(t) });
  const background = useAgent(agentId ?? "", (a) => a.backgroundWork.count) ?? 0;
  return { helpers: agentId ? helpers.length : 0, terminals: workspaceId ? terminals.length : 0, background };
}

/** The pill's title, in the interface language: "2 helpers · 1 terminal". */
export function capsuleTitle(t: Translate, counts: Counts): string {
  return capsuleParts(counts)
    .map((p) => t(p.n === 1 ? p.one : p.many, { n: p.n }))
    .join(" · ");
}

function Row({ c, onPress, label, children }: { c: Colors; onPress?: () => void; label: string; children: React.ReactNode }) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={label}
      disabled={!onPress}
      onPress={onPress}
      style={(st) => ({ borderRadius: R.control, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: onPress ? rowFill(c, st as Hover, false) : "transparent" } as ViewStyle)}
    >
      {children}
    </Pressable>
  );
}

function Title({ c, children, trailing }: { c: Colors; children: string; trailing?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 26 }}>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>
        {children}
      </Text>
      {trailing}
    </View>
  );
}

const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums" as const], fontFamily: SANS });

function Lines({ c, lines }: { c: Colors; lines: readonly string[] }) {
  if (!lines.length) return null;
  return (
    <View style={{ marginTop: 2, paddingVertical: 5, paddingHorizontal: 8, borderRadius: 8, backgroundColor: alpha(c.foreground, 0.05), gap: 1 }}>
      {lines.map((l, i) => (
        <Text key={`${i}-${l.slice(0, 20)}`} numberOfLines={1} selectable style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: MONO }}>
          {l}
        </Text>
      ))}
    </View>
  );
}

function HelperRow({ c, refId, onOpen }: { c: Colors; refId: AgentRef; onOpen: () => void }) {
  const t = useT();
  const a = useAgent(refId);
  if (!a) return null;
  const title = a.title?.trim() || t("Helper");
  return (
    <Row c={c} onPress={onOpen} label={t("Open helper {title}", { title })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <PulseDot color={c.accent} />
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, fontFamily: SANS }}>
          {title}
        </Text>
        <Text numberOfLines={1} style={meta(c)}>
          {modelLabel(a.provider, a.model)}
        </Text>
        <Elapsed since={a.createdAt} style={meta(c)} />
      </View>
    </Row>
  );
}

function TerminalRow({ c, terminal }: { c: Colors; terminal: TerminalRef }) {
  const t = useT();
  const title = useTerminal(terminal, (x) => x.title) ?? "";
  const paseo = usePaseo();
  const toast = useToast();
  const [screen, setScreen] = useState<string[]>([]);
  const [gone, setGone] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const read = () =>
      paseo.terminals
        .ref(terminal)
        .capture({ start: -40, stripAnsi: true })
        // The same screen again doesn't redraw the row.
        .then((r) => alive.current && setScreen((was) => (was.length === r.lines.length && was.every((l, i) => l === r.lines[i]) ? was : r.lines)))
        .catch(() => alive.current && setGone(true));
    void read();
    const timer = setInterval(() => void read(), 2_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
    // The terminal ref is stable for a terminal's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminal.key]);
  const body = screen.filter((l) => !l.includes(EXIT_MARK) && !/__faro=\$\?/.test(l));
  const last = lastLines(body, 3, 140);
  const port = portOf(screen.join("\n"));
  const exit = exitCodeOf(screen.join("\n"));
  if (gone) return null;
  return (
    <Row c={c} label={terminalName(title)}>
      <Title
        c={c}
        trailing={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {port ? <Text style={meta(c)}>{`:${port}`}</Text> : null}
            {exit !== null ? <Text style={{ ...meta(c), color: exit === 0 ? c.statusSuccess : c.statusDanger }}>{t("exit {n}", { n: exit })}</Text> : null}
            <IconButton
              c={c}
              icon={exit === null ? "Square" : "X"}
              size={24}
              label={exit === null ? t("Stop {name}", { name: terminalName(title) }) : t("Close {name}", { name: terminalName(title) })}
              onPress={() =>
                void paseo.terminals
                  .ref(terminal)
                  .kill()
                  .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
              }
            />
          </View>
        }
      >
        {terminalName(title.startsWith(RUN_PREFIX) ? title.slice(RUN_PREFIX.length) : title)}
      </Title>
      <Lines c={c} lines={last} />
    </Row>
  );
}

type Work = { id: string; kind: string; description: string | null; command?: string; startedAt: string; canStop?: boolean };

function WorkRows({ c, agentId }: { c: Colors; agentId: string }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const [items, setItems] = useState<Work[]>([]);
  useEffect(() => {
    const stop = paseo.agents.ref(agentId).backgroundWork.subscribe((list) => setItems(list as Work[]), { onError: () => setItems([]) });
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);
  if (!items.length) return null;
  return (
    <>
      <PopHeader c={c} title={t("Left running")} right={String(items.length)} />
      {items.map((w) => {
        const name = w.description?.trim() || w.command || w.kind;
        return (
          <Row key={w.id} c={c} label={name}>
            <Title
              c={c}
              trailing={
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Elapsed since={w.startedAt} style={meta(c)} />
                  {w.canStop ? (
                    <IconButton
                      c={c}
                      icon="Square"
                      size={24}
                      label={t("Stop {name}", { name })}
                      onPress={() =>
                        void paseo.agents
                          .ref(agentId)
                          .backgroundWork.stop(w as never)
                          .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
                      }
                    />
                  ) : null}
                </View>
              }
            >
              {name}
            </Title>
            {w.command && w.description ? (
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>
                {w.command}
              </Text>
            ) : null}
          </Row>
        );
      })}
    </>
  );
}

/** The popover: helpers, terminals and what the agent left running. */
export function CapsuleContent(props: PluginButtonContentProps) {
  const { theme, workspaceId, close, layout } = props;
  const agentId = props.context === "agent" ? props.agentId : "";
  const c = theme.colors;
  const t = useT();
  const helpers = useAgents({ where: (a) => a.parentAgentId === agentId && running(a.status) && a.labels[LABEL_ROLE] !== ROLE_BTW });
  const terminals = useTerminals({ where: (x) => x.workspace.id === workspaceId && isRunning(x) });
  return (
    <View style={{ width: layout.compact ? undefined : 360, maxHeight: 460, padding: 6 }}>
      <ScrollView showsVerticalScrollIndicator={false}>
        {helpers.length ? <PopHeader c={c} title={t("Helpers")} right={String(helpers.length)} /> : null}
        {helpers.map((ref) => (
          <HelperRow
            key={ref.key}
            c={c}
            refId={ref}
            onOpen={() => {
              close();
              openAgentRef(ref);
            }}
          />
        ))}
        {terminals.length ? <PopHeader c={c} title={t("Terminals")} right={String(terminals.length)} /> : null}
        {terminals.map((ref) => (
          <TerminalRow key={ref.key} c={c} terminal={ref} />
        ))}
        <WorkRows c={c} agentId={agentId} />
        {!helpers.length && !terminals.length ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, padding: 10, borderTopWidth: 0, borderColor: hairline(c), fontFamily: SANS }}>{t("Nothing is running beside the agent.")}</Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

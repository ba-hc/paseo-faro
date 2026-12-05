/**
 * Home: the main agent you talk to, then your numbers (today, the week, activity, the models that did
 * the work, what your plans covered), what is happening (needs you, working, done), each plan's quota,
 * the modes you ran and the agent graph. Agents and threads are live client state; the numbers are one
 * cached RPC, so the screen draws at once and fills in.
 */
import { useAgent, useAgents, usePaseo, useProject, useProjects, useRpc, type AgentRef, type PluginScreenProps, type ProjectRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { prepareFolder, routeTask } from "../shared/contracts";
import { homeStats, prettyModel, type HomeStats } from "../shared/home";
import { AUTO, agentView, fmtDate, mainModelFor, openScreen, setMainModelFor, setPrefs, statusColor, useEvery, useFleet, useNow, usePrefs, type Fleet } from "./data";
import { AgentGraphCard } from "./graph";
import { ago, currentLang, t } from "./i18n";
import { Bars, Btn, Card, CardHead, Dot, FONT, Ico, Label, Meter, Popover, ShareBar, Stat, T, alpha, enterSends, hairline, vendorColor, type C } from "./kit";
import { FindingsDecisionRow, PrDecisionRow, findingsKey, prKey, useDecisions, type Decisions } from "./decisions";
import { DoneRow, NeedsRow, WorkingRow, byLast, isDone, isNeeds, isRunning, useQueue } from "./live";
import { ProjectMenu, useFallbackProject } from "./project-menu";
import { MAIN_META, agentStart, chatFolder, startThread, titleOf } from "./start";
import { ModelPicker, choiceLabel, useLanes, usableChoice } from "./picker";

// ── Formatting ────────────────────────────────────────────────────────────────────────────────

const num = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1)}k` : String(Math.round(n)));
const usd = (n: number) => (n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`);
const dur = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);
const locale = () => (currentLang() === "es" ? "es" : "en");

function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return t("Good morning");
  if (hour >= 12 && hour < 20) return t("Good afternoon");
  return t("Good evening");
}

/** "3 h", "25 min": how long until an ISO time. */
function until(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}

// ── The numbers, cached per host (memory, then disk) ──────────────────────────────────────────

const STATS_KEY = "faro.home.v1";
const stats = new Map<string, HomeStats>();
const statsListeners = new Set<() => void>();
let statsLoaded = false;

function loadStats(): void {
  if (statsLoaded) return;
  statsLoaded = true;
  try {
    const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(STATS_KEY);
    if (raw) for (const [host, s] of Object.entries(JSON.parse(raw) as Record<string, HomeStats>)) if (s?.today) stats.set(host, s);
  } catch {
    // Unreadable: the first answer fills it.
  }
}

function useStats(hostId: string): { stats: HomeStats | null; reload: () => void } {
  loadStats();
  const read = useRpc(homeStats);
  const readRef = useRef(read);
  readRef.current = read;
  const value = useSyncExternalStore(
    (l) => {
      statsListeners.add(l);
      return () => statsListeners.delete(l);
    },
    () => stats.get(hostId) ?? null,
    () => null,
  );
  const reload = () => {
    void readRef
      .current({ tz: -new Date().getTimezoneOffset() })
      .then((s) => {
        stats.set(hostId, s);
        try {
          (globalThis as { localStorage?: Storage }).localStorage?.setItem(STATS_KEY, JSON.stringify(Object.fromEntries(stats)));
        } catch {
          // Memory only.
        }
        for (const l of statsListeners) l();
      })
      .catch(() => undefined);
  };
  useEvery(reload, 30_000, [hostId]);
  return { stats: value, reload };
}

// ── The screen ────────────────────────────────────────────────────────────────────────────────

export function HomeScreen({ theme, host, navigation, layout }: PluginScreenProps) {
  const c = theme.colors;
  // A phone starts narrow, so its first frame is not a desktop layout that then reflows.
  const [width, setWidth] = useState(layout?.compact ? 390 : 1000);
  const wide = !layout?.compact && width >= 860;
  const needs = useAgents({ hosts: [host.id], where: isNeeds, orderBy: byLast });
  const running = useAgents({ hosts: [host.id], where: isRunning, orderBy: byLast });
  const done = useAgents({ hosts: [host.id], where: isDone, orderBy: byLast });
  const { fleet, refresh } = useFleet(host.id);
  const { stats: s, reload } = useStats(host.id);
  // PRs that wait on you and today's reproduced findings, for the threads Now lists.
  const decisions = useDecisions(host.id, done);
  const now = useNow();

  useEvery(() => refresh(false), 60_000, [host.id]);

  const openAgent = (ref: AgentRef) => navigation?.openAgent({ agentId: ref.id, serverId: ref.hostId });
  const open = {
    agent: openAgent,
    workspace: (ref: { id: string; hostId: string }) => navigation?.openWorkspace({ workspaceId: ref.id, serverId: ref.hostId }),
  };
  const date = fmtDate(locale(), { weekday: "long", day: "numeric", month: "long" }, now);
  const waiting = needs.length + decisions.count;
  const summary = [date, waiting ? t("{count} need you", { count: waiting }) : null, running.length ? t("{count} working", { count: running.length }) : null].filter(Boolean).join("  ·  ");

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ flexGrow: 1 }}>
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{ width: "100%", maxWidth: 1120, alignSelf: "center", paddingHorizontal: wide ? 32 : 18, paddingTop: wide ? 36 : 22, paddingBottom: 64, gap: 16 }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 12, marginBottom: 4 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <T c={c} size="title" weight="600">
              {greeting(new Date(now).getHours())}
            </T>
            <T c={c} size="small" muted lines={1} style={{ textTransform: "capitalize" as never }}>
              {summary}
            </T>
          </View>
          <Btn c={c} icon="RefreshCw" title={t("Refresh")} onPress={() => (refresh(true), reload())} />
          <Btn c={c} kind="soft" icon="SquarePen" label={t("New thread")} onPress={() => openScreen("new")} />
        </View>

        <MainAgent c={c} hostId={host.id} openAgent={openAgent} compact={!wide} />

        {/* What needs you comes before the numbers. */}
        <Columns wide={wide}>
          <Card c={c}>
            <CardHead c={c} title={t("Now")} note={!waiting && !running.length && !done.length ? t("All quiet.") : null} />
            <Live c={c} needs={needs} decisions={decisions} running={running} done={done} open={openAgent} />
          </Card>
          <Plans c={c} fleet={fleet} now={now} />
        </Columns>

        <Figures c={c} s={s} wide={wide} />

        <Columns wide={wide} stretch>
          <Activity c={c} s={s} now={now} />
          <Models c={c} s={s} />
        </Columns>

        <AgentGraphCard c={c} hostId={host.id} open={open} />
      </View>
    </ScrollView>
  );
}

function Columns({ wide, stretch, children }: { wide: boolean; stretch?: boolean; children: [ReactNode, ReactNode] }) {
  return (
    <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: wide && !stretch ? "flex-start" : "stretch" }}>
      <View style={{ flex: wide ? 1.65 : undefined, minWidth: 0, gap: 16 }}>{children[0]}</View>
      <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 16 }}>{children[1]}</View>
    </View>
  );
}

// ── The main agent ────────────────────────────────────────────────────────────────────────────

const NO_AGENT: AgentRef = { kind: "agent", key: "", hostId: "", id: "" } as AgentRef;
const NO_PROJECT: ProjectRef = { kind: "project", key: "", hostId: "", id: "" };
const isMain = (a: PluginAgentSnapshot) => !!a.metadata[MAIN_META] && a.status !== "closed" && !a.background;

const pickMain = (a: PluginAgentSnapshot) => ({ id: a.id, status: a.status, requiresAttention: a.requiresAttention, attentionReason: a.attentionReason, metadata: a.metadata, model: a.model, provider: a.provider, at: a.lastActivityAt || a.updatedAt });
type MainPick = ReturnType<typeof pickMain>;
const sameMain = (x: MainPick | null, y: MainPick | null) => !!x && !!y && x.status === y.status && x.at === y.at && x.metadata === y.metadata && x.requiresAttention === y.requiresAttention && x.model === y.model;

function MainAgent({ c, hostId, openAgent, compact }: { c: C; hostId: string; openAgent: (ref: AgentRef) => void; compact: boolean }) {
  const paseo = usePaseo();
  const toast = useToast();
  const prefs = usePrefs();
  const route = useRpc(routeTask);
  const prepare = useRpc(prepareFolder);
  const mains = useAgents({ hosts: [hostId], where: isMain, orderBy: byLast });
  const [fresh, setFresh] = useState(false);
  const ref = fresh ? null : (mains[0] ?? null);
  const a = useAgent(ref ?? NO_AGENT, pickMain, sameMain);
  const projects = useProjects({ hosts: [hostId], orderBy: "displayName" });
  // Where a new main agent runs: the project you picked (here or in New thread), else the one you worked in last.
  // Its workers start in the same folder, so a project is where it can hand real work out; Chats only when you say so.
  const fallback = useFallbackProject(hostId, projects);
  const [inChats, setInChats] = useState(false);
  const [menu, setMenu] = useState(false);
  const [modelMenu, setModelMenu] = useState(false);
  const { lanes, ready } = useLanes(hostId);
  const model = usableChoice(mainModelFor(prefs, hostId), lanes, ready);
  const projectRef = inChats ? null : (projects.find((p) => p.id === prefs.project[hostId]) ?? fallback);
  const project = useProject(projectRef ?? NO_PROJECT, (p) => ({ name: p.displayName, rootPath: p.rootPath, id: p.ref.id }), (x, y) => x?.rootPath === y?.rootPath && x?.name === y?.name);
  const place = projectRef ? project : null;
  const pickPlace = (id: string | null) => {
    setMenu(false);
    setInChats(id === null);
    if (id) setPrefs({ project: { ...prefs.project, [hostId]: id } });
  };
  const now = useNow();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const view = a ? agentView(a) : null;
  const status = view?.status ?? null;
  const lane = a ? (typeof a.metadata["faro.route.lane"] === "string" ? (a.metadata["faro.route.lane"] as string) : (a.model ?? a.provider)) : null;
  const statusText =
    status === "running" ? t("Working") : status === "needs" ? t("Needs you") : status === "failed" ? t("Failed") : status === "unread" ? t("Done") : status === "idle" ? t("Idle") : null;

  async function send() {
    const prompt = text.trim();
    if (!prompt || busy) return;
    setBusy(true);
    try {
      if (ref && a) {
        await paseo.agents.ref(ref).send(prompt);
        setText("");
        return;
      }
      const routeNow = async () => {
        // A lead: picked as for a plan, in its project's folder so that project's route pins apply.
        const r = await route({ text: prompt.slice(0, 8000), mode: "orchestrator", ...(place ? { cwd: place.rootPath } : {}) });
        const pick = r.picks[0];
        if (!pick) throw new Error(r.blocked[0] ?? t("No provider available."));
        return { kind: r.kind, pick };
      };
      // The main agent has its own choice (Auto unless picked here): New thread's model is for that screen.
      const [agent, path] = await Promise.all([agentStart(model, "orchestrator", routeNow), place ? Promise.resolve(place.rootPath) : chatFolder(hostId, prepare)]);
      agent.metadata[MAIN_META] = "1";
      await startThread(paseo, { path, projectId: place?.id ?? null, worktree: false, title: `${t("Main agent")} · ${titleOf(prompt)}`.slice(0, 70), agent, prompt, opened: () => undefined });
      setText("");
      setFresh(false);
      toast.show(t("Main agent started."));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const onKey = (e: { nativeEvent: { key: string; shiftKey?: boolean; isComposing?: boolean }; preventDefault?: () => void }) => {
    // Enter that picks a candidate in an input method is not a send; on a touch screen it is a new line.
    if (enterSends && e.nativeEvent.key === "Enter" && !e.nativeEvent.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault?.();
      void send();
    }
  };

  const gist = view?.waiting ? `${t("Waiting for you")}: ${view.waiting.title ?? view.waiting.command ?? ""}` : (view?.recap?.gist ?? null);

  return (
    // Every view on the web stacks its own children: the project menu opens over the box below it and over the
    // cards after this one only because the header and this card sit above them.
    <Card c={c} pad={18} style={{ gap: 14, zIndex: menu || modelMenu ? 5 : 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, zIndex: 2 }}>
        <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: alpha(c.accent, 0.12), alignItems: "center", justifyContent: "center" }}>
          <Ico name="Sparkles" size={16} color={c.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <T c={c} size="h" weight="600">
              {t("Main agent")}
            </T>
            {status ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Dot color={statusColor(c, status)} hollow={status === "idle"} size={7} />
                <T c={c} size="small" muted>
                  {statusText}
                </T>
              </View>
            ) : null}
          </View>
          {a ? (
            <T c={c} size="small" muted lines={1}>
              {[lane, ago(a.at, now)].filter(Boolean).join("  ·  ")}
            </T>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Runs in {name}", { name: place?.name ?? t("Chats") })}
                onPress={() => setMenu((v) => !v)}
                style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
              >
                <T c={c} size="small" muted lines={1}>
                  {t("Runs in {name}", { name: place?.name ?? t("Chats") })}
                </T>
                <Ico name="ChevronDown" size={12} color={c.foregroundMuted} />
              </Pressable>
              <Popover c={c} open={menu} onClose={() => setMenu(false)} side="bottom" width={280} sheet={compact}>
                <ProjectMenu c={c} refs={projects} selected={place?.id ?? null} onPick={pickPlace} allowNone compact={compact} onAdd={() => setMenu(false)} />
              </Popover>
              <View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t("Model for a new main agent")}: ${choiceLabel(model, null)}`}
                  onPress={() => setModelMenu((v) => !v)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                >
                  <Ico name={model.kind === "auto" ? "Sparkles" : "Cpu"} size={12} color={c.foregroundMuted} />
                  <T c={c} size="small" muted lines={1}>
                    {choiceLabel(model, null)}
                  </T>
                  <Ico name="ChevronDown" size={12} color={c.foregroundMuted} />
                </Pressable>
                <ModelPicker c={c} hostId={hostId} open={modelMenu} onClose={() => setModelMenu(false)} value={model} onChange={(m) => setMainModelFor(hostId, m)} autoHint={null} side="bottom" compact={compact} />
              </View>
            </View>
          )}
        </View>
        {a && ref ? (
          <>
            <Btn c={c} compact icon="Plus" title={t("New main agent")} onPress={() => setFresh(true)} />
            <Btn c={c} compact kind="soft" icon="ArrowUpRight" label={t("Open")} onPress={() => openAgent(ref)} />
          </>
        ) : fresh && mains[0] ? (
          <Btn c={c} compact label={t("Cancel")} onPress={() => setFresh(false)} />
        ) : null}
      </View>

      {gist || !a ? (
        <T c={c} size="small" muted={!gist} lines={3} selectable style={{ paddingLeft: 46 }}>
          {gist ?? (place ? t("Plans, hands the work to routed workers in {name} and reports back here.", { name: place.name }) : t("Plans and hands work to routed workers. Pick a project to let them change code."))}
        </T>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, borderWidth: 1, borderColor: hairline(c), borderRadius: 12, backgroundColor: c.surface0, paddingLeft: 14, paddingRight: 6, paddingVertical: 6 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          onKeyPress={onKey as never}
          multiline
          placeholder={a ? t("Message your main agent…") : t("Ask your main agent…")}
          placeholderTextColor={c.foregroundMuted}
          style={{ flex: 1, minHeight: 22, maxHeight: 160, color: c.foreground, fontSize: FONT.base + 1, lineHeight: 20, paddingVertical: 5, outlineStyle: "none", textAlignVertical: "top" } as never}
        />
        <Btn c={c} kind="primary" icon={busy ? undefined : "ArrowUp"} label={busy ? "…" : undefined} title={t("Send")} disabled={!text.trim() || busy} onPress={() => void send()} style={{ width: 30, height: 30, borderRadius: 15, paddingHorizontal: 0 }} />
      </View>
    </Card>
  );
}

// ── Numbers ───────────────────────────────────────────────────────────────────────────────────

/** Today and the week in numbers. What is working is in Now, above; what your plans covered shows once there is some. */
function Figures({ c, s, wide }: { c: C; s: HomeStats | null; wide: boolean }) {
  const today = s?.today;
  const week = s?.week;
  const cells = [
    <Stat key="turns" c={c} label={t("Turns today")} value={today ? num(today.turns) : "–"} note={week ? t("{count} this week", { count: num(week.turns) }) : null} />,
    <Stat key="tokens" c={c} label={t("Tokens today")} value={today ? num(today.tokens) : "–"} note={week ? t("{count} this week", { count: num(week.tokens) }) : null} />,
    today && today.failed > 0 ? <Stat key="failed" c={c} label={t("Failed today")} value={num(today.failed)} tone={c.statusDanger} note={t("of {count} turns", { count: num(today.turns) })} /> : null,
    week && (week.covered > 0 || week.usd > 0) ? (
      <Stat
        key="covered"
        c={c}
        label={t("Covered by your plans")}
        value={week.covered > 0 ? `≈ ${usd(week.covered)}` : usd(0)}
        note={week.usd > 0 ? t("{usd} paid per token", { usd: usd(week.usd) }) : t("API value, 7 days")}
      />
    ) : null,
  ].filter((x) => x !== null);
  return (
    <Card c={c} pad={18}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 16 }}>
        {cells.map((cell, i) => (
          <View key={i} style={{ flexDirection: "row", flexBasis: wide ? (`${Math.floor(100 / cells.length)}%` as never) : "50%", flexGrow: 1 }}>
            {wide && i > 0 ? <View style={{ width: 1, backgroundColor: hairline(c), marginRight: 18 }} /> : null}
            {cell}
          </View>
        ))}
      </View>
    </Card>
  );
}

function Segmented<V extends string>({ c, value, options, onChange }: { c: C; value: V; options: ReadonlyArray<{ id: V; label: string }>; onChange: (v: V) => void }) {
  return (
    <View style={{ flexDirection: "row", padding: 2, borderRadius: 8, backgroundColor: alpha(c.foreground, 0.06) }}>
      {options.map((o) => (
        <Pressable
          key={o.id}
          onPress={() => onChange(o.id)}
          style={{ paddingHorizontal: 9, height: 22, borderRadius: 6, justifyContent: "center", backgroundColor: o.id === value ? c.surface1 : "transparent", borderWidth: o.id === value ? 1 : 0, borderColor: hairline(c) }}
        >
          <T c={c} size="tiny" weight={o.id === value ? "600" : "400"} muted={o.id !== value}>
            {o.label}
          </T>
        </Pressable>
      ))}
    </View>
  );
}

function Activity({ c, s, now }: { c: C; s: HomeStats | null; now: number }) {
  const [range, setRange] = useState<"day" | "fortnight">("day");
  const lang = locale();
  // Each bar is an hour; its label is the hour it started, on the hour.
  const hourLabel = (i: number) => {
    const d = new Date(now - (23 - i) * 3600_000);
    d.setMinutes(0, 0, 0);
    return fmtDate(lang, { hour: "2-digit", minute: "2-digit" }, d);
  };
  const series = range === "day" ? (s?.hours ?? Array.from({ length: 24 }, () => ({ turns: 0, tokens: 0 }))) : (s?.days ?? []);
  const labels =
    range === "day"
      ? series.map((b, i) => `${hourLabel(i)}  ·  ${num(b.tokens)} tok`)
      : (s?.days ?? []).map((d) => `${fmtDate(lang, { weekday: "short", day: "numeric", month: "short" }, new Date(`${d.day}T12:00:00`))}  ·  ${num(d.tokens)} tok`);
  const ticks =
    range === "day"
      ? [hourLabel(0), hourLabel(6), hourLabel(12), hourLabel(18), t("now")]
      : s?.days.length
        ? [fmtDate(lang, { day: "numeric", month: "short" }, new Date(`${s.days[0]!.day}T12:00:00`)), fmtDate(lang, { day: "numeric", month: "short" }, new Date(`${s.days[7]!.day}T12:00:00`)), t("today")]
        : [];
  return (
    <Card c={c} style={{ flex: 1 }}>
      <CardHead
        c={c}
        title={t("Activity")}
        note={range === "day" ? t("last 24 hours") : t("last 14 days")}
        trailing={<Segmented c={c} value={range} onChange={setRange} options={[{ id: "day", label: "24 h" }, { id: "fortnight", label: "14 d" }]} />}
      />
      <Bars c={c} values={series.map((b) => b.turns)} labels={labels} ticks={ticks} height={96} format={(v) => `${v} ${t("turns")}`} />
      {s ? (
        <T c={c} size="tiny" muted style={{ marginTop: 8 }}>
          {s.since
            ? (s.today.turns === 1 ? t("1 turn and {time} of agent time today", { time: dur(s.today.secs) }) : t("{turns} turns and {time} of agent time today", { turns: s.today.turns, time: dur(s.today.secs) })) +
              (s.today.failed ? `  ·  ${t("{count} failed", { count: s.today.failed })}` : "")
            : t("Numbers start now: every finished turn adds to them.")}
        </T>
      ) : null}
    </Card>
  );
}

function Models({ c, s }: { c: C; s: HomeStats | null }) {
  const lanes = s?.lanes ?? [];
  return (
    <Card c={c} style={{ flex: 1 }}>
      <CardHead c={c} title={t("Models")} note={t("7 days")} />
      {lanes.length ? (
        lanes.slice(0, 6).map((l) => <ShareBar key={`${l.vendor}|${l.lane}`} c={c} label={prettyModel(l.lane)} value={`${l.share}%  ·  ${num(l.turns)}`} pct={l.share} color={vendorColor(l.vendor, c)} />)
      ) : (
        <T c={c} size="small" muted>
          {t("No turns yet. The models that do the work show up here, with their share.")}
        </T>
      )}
    </Card>
  );
}

// ── What is happening ─────────────────────────────────────────────────────────────────────────

function Live({ c, needs, decisions, running, done, open }: { c: C; needs: readonly AgentRef[]; decisions: Decisions; running: readonly AgentRef[]; done: readonly AgentRef[]; open: (ref: AgentRef) => void }) {
  const [all, setAll] = useState(false);
  const shownDone = all ? done : done.slice(0, 6);
  // The keyboard cursor walks the rows in the order they are drawn below: needs you (requests, then the PRs and
  // findings that wait on you), working, done.
  const decide = [...decisions.prs.map((p) => ({ key: prKey(p) })), ...decisions.findings.map((f) => ({ key: findingsKey(f) }))];
  const queue = useQueue([...needs, ...decide, ...running, ...shownDone], open);
  const waiting = needs.length + decide.length;
  if (!waiting && !running.length && !done.length) {
    return (
      <T c={c} size="small" muted>
        {t("Nothing running. Ask your main agent, or start a thread.")}
      </T>
    );
  }
  const row = (ref: AgentRef) => ({ c, agentRef: ref, open: queue.open, active: queue.active === ref.key, reg: queue.reg });
  return (
    <View ref={queue.root as never} style={{ marginHorizontal: -8, marginTop: -8 }}>
      {waiting ? (
        <>
          <Label c={c} count={waiting}>
            {t("Needs you")}
          </Label>
          {needs.map((ref) => (
            <NeedsRow key={ref.key} {...row(ref)} />
          ))}
          {decisions.prs.map((p) => (
            <PrDecisionRow key={prKey(p)} c={c} pr={p} open={queue.open} active={queue.active === prKey(p)} reg={queue.reg} />
          ))}
          {decisions.findings.map((f) => (
            <FindingsDecisionRow key={findingsKey(f)} c={c} f={f} open={queue.open} active={queue.active === findingsKey(f)} reg={queue.reg} />
          ))}
        </>
      ) : null}
      {running.length ? (
        <>
          <Label c={c} count={running.length}>
            {t("Working")}
          </Label>
          {running.map((ref) => (
            <WorkingRow key={ref.key} {...row(ref)} />
          ))}
        </>
      ) : null}
      {done.length ? (
        <>
          <Label c={c} count={done.length} trailing={done.length > 6 ? <Btn c={c} compact label={all ? t("Show less") : t("Show all")} onPress={() => setAll((v) => !v)} /> : undefined}>
            {t("Done")}
          </Label>
          {shownDone.map((ref) => (
            <DoneRow key={ref.key} {...row(ref)} />
          ))}
        </>
      ) : null}
      {queue.hint ? (
        <T c={c} size="tiny" muted style={{ paddingHorizontal: 8, paddingTop: 10 }}>
          {decide.length ? t("j k move · a allow or merge · f fix · d deny · 1–9 answer · ↵ open") : needs.length ? t("j k move · a allow · d deny · 1–9 answer · ↵ open") : t("j k move · ↵ open")}
        </T>
      ) : null}
    </View>
  );
}

/**
 * Each plan's quota as used, the way Paseo's own footer counts it ("39% 5h"): every window the plan reports, the
 * fullest first, with the meter and the colour for that one and when each resets.
 */
function Plans({ c, fleet, now }: { c: C; fleet: Fleet | null; now: number }) {
  const rows = (fleet?.quotas ?? [])
    .filter((q) => q.status === "available" && q.windows.some((w) => w.remainingPct != null))
    .map((q) => {
      const windows = q.windows
        .filter((w) => w.remainingPct != null)
        .map((w) => ({ label: w.label, used: Math.max(0, Math.min(100, Math.round(100 - (w.remainingPct ?? 100)))), resets: until(w.resetsAt, now) }))
        .sort((a, b) => b.used - a.used);
      // An account's email becomes its name before the @: two Codex plans stay apart, the row stays short.
      const label = (q.plan ? `${q.label} · ${q.plan}` : q.label).replace(/([^\s@·()]+)@[^\s·()]+/g, "$1");
      return { id: q.sourceId, label, windows, top: windows[0]! };
    });
  return (
    <Card c={c}>
      <CardHead c={c} title={t("Plans")} note={t("quota used")} />
      {rows.length ? (
        <View style={{ gap: 12 }}>
          {rows.map((r) => {
            const tone = r.top.used >= 85 ? c.statusDanger : r.top.used >= 60 ? c.statusWarning : undefined;
            return (
              <View key={r.id} style={{ gap: 5 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <T c={c} size="small" lines={1} style={{ flex: 1 }}>
                    {r.label}
                  </T>
                  <T c={c} size="small" weight="500" nums color={tone}>
                    {`${r.top.used}%`}
                  </T>
                </View>
                <Meter c={c} pct={r.top.used} width="100%" height={4} color={tone ?? c.accent} />
                <T c={c} size="tiny" muted lines={2} nums>
                  {/* A page collapses runs of spaces: windows are told apart by the dot, a window's reset by its comma. */}
                  {r.windows.map((w) => (w.resets ? `${w.label} ${w.used}%, ${t("resets in {time}", { time: w.resets })}` : `${w.label} ${w.used}%`)).join("  ·  ")}
                </T>
              </View>
            );
          })}
        </View>
      ) : (
        <T c={c} size="small" muted>
          {t("No plan reports its quota yet.")}
        </T>
      )}
    </Card>
  );
}

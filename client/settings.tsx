import { useAgent, useAgents, useRpc, useSettings, type AgentRef, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { ROUTE_META, archiveWorktrees, faroSettings, type FaroValues, listWorktrees, readInsights, readLogs, runDoctor, sweepWorkspaces } from "../shared/contracts";
import { insightLine } from "../shared/insights";
import { ago } from "./tokens";
import { KIND_LABEL, TASK_KINDS, currentLanes, isWorkhorse, splitHorse, usableLanes, type OpencodeScope, type TaskKind } from "../shared/router";
import { useFleet } from "./fleet";
import { FARO_THEMES } from "./themes";
import { currentThemeKey, switchTheme } from "./web";
import { DomBridgeSettings, ScheduleSettings, SpendRows, WorkbenchSettings } from "./settings-extra";

const DIGEST_OPTIONS = [
  { label: "Off", value: "0" },
  { label: "Every hour", value: "1" },
  { label: "Every 3 hours", value: "3" },
  { label: "Every 6 hours", value: "6" },
  { label: "Twice a day", value: "12" },
];
const THREAD_OPTIONS = [
  { label: "Never", value: "0" },
  { label: "6 hours", value: "6" },
  { label: "12 hours", value: "12" },
  { label: "1 day", value: "24" },
  { label: "3 days", value: "72" },
];
const COMPACT_OPTIONS = [
  { label: "Claude Code default", value: "0" },
  { label: "150K tokens", value: "150" },
  { label: "250K tokens", value: "250" },
  { label: "400K tokens (default)", value: "400" },
  { label: "600K tokens", value: "600" },
];
const READ_OPTIONS = [
  { label: "Claude Code default (25K)", value: "0" },
  { label: "8K tokens", value: "8" },
  { label: "10K tokens (default)", value: "10" },
  { label: "15K tokens", value: "15" },
];

const RESERVE_OPTIONS = ["0", "10", "20", "30"].map((v) => ({ label: v === "0" ? "None" : `${v}%`, value: v }));

const DEFAULT_HORSES = ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"];
const HORSE_PRESETS = [
  { label: "Latest Sonnet (Claude)", value: "claude/claude-sonnet-*" },
  { label: "Latest DeepSeek Flash (OpenCode Go)", value: "opencode/opencode-go/deepseek-*-flash" },
  { label: "None", value: "" },
];

/** Two slots for the models that take build, explore and quick jobs, each with an optional fixed effort. */
function Workhorses({ globs, scope, hostId, onChange }: { globs: string[]; scope: OpencodeScope; hostId: string; onChange: (next: string[]) => void }) {
  const fleet = useFleet(hostId);
  const lanes = fleet.data ? currentLanes(usableLanes(fleet.data.providers, { opencode: scope })) : [];
  const options = [...HORSE_PRESETS, ...lanes.map((l) => ({ label: [l.providerLabel, l.modelLabel ?? l.model].filter(Boolean).join(" · "), value: l.key }))];
  const slots = [globs[0] ?? "", globs[1] ?? ""].map(splitHorse);
  const now = lanes.filter((l) => isWorkhorse(l, globs)).map((l) => l.modelLabel ?? l.model ?? l.key);
  const save = (i: number, glob: string, effort: string | null) => {
    const next = slots.map((s) => (s.glob ? `${s.glob}${s.effort ? `@${s.effort}` : ""}` : ""));
    next[i] = glob ? `${glob}${effort ? `@${effort}` : ""}` : "";
    onChange(next.filter(Boolean));
  };
  return (
    <>
      {slots.map((slot, i) => {
        const efforts = [...new Set(lanes.filter((l) => isWorkhorse(l, [slot.glob])).flatMap((l) => l.thinkingOptions))];
        return (
          <Fragment key={i}>
            <SettingsSelect
              label={`Workhorse ${i + 1}`}
              hint={i === 0 ? "Gets build, explore and quick jobs first." : now.length ? `Now: ${now.join(", ")}.` : "Neither is available on this host."}
              value={options.some((o) => o.value === slot.glob) ? slot.glob : ""}
              options={options}
              onValueChange={(v) => save(i, v, slot.effort)}
            />
            {slot.glob && efforts.length > 0 ? (
              <SettingsSelect
                label={`Workhorse ${i + 1} effort`}
                hint="Auto follows the task kind."
                value={slot.effort && efforts.includes(slot.effort) ? slot.effort : ""}
                options={[{ label: "Auto", value: "" }, ...efforts.map((e) => ({ label: e, value: e }))]}
                onValueChange={(v) => save(i, slot.glob, v || null)}
              />
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
}

function RouteOverrides({
  overrides,
  scope,
  hostId,
  onChange,
}: {
  overrides: Record<string, string>;
  scope: OpencodeScope;
  hostId: string;
  onChange: (kind: TaskKind, key: string) => void;
}) {
  const fleet = useFleet(hostId);
  // Newest of each family only, nothing free or alpha: 155 lanes is not a menu.
  const lanes = fleet.data ? currentLanes(usableLanes(fleet.data.providers, { opencode: scope })) : [];
  if (fleet.isLoading) return <SettingsAction label="Pinned models" hint="Loading providers…" actionLabel="…" onPress={() => undefined} />;
  if (lanes.length === 0)
    return <SettingsAction label="Pinned models" hint="No agent CLIs found on this host." actionLabel="Retry" onPress={() => void fleet.refetch()} />;
  const options = [{ label: "Auto", value: "" }, ...lanes.map((l) => ({ label: [l.providerLabel, l.modelLabel ?? l.model].filter(Boolean).join(" · "), value: l.key }))];
  return (
    <>
      {TASK_KINDS.map((kind) => (
        <SettingsSelect
          key={kind}
          label={KIND_LABEL[kind]}
          value={options.some((o) => o.value === overrides[kind]) ? (overrides[kind] ?? "") : ""}
          options={options}
          onValueChange={(v) => onChange(kind, v)}
        />
      ))}
    </>
  );
}

const DAY_OPTIONS = ["1", "2", "3", "5", "7", "14", "30"].map((d) => ({ label: d === "1" ? "1 day" : `${d} days`, value: d }));

function useAppQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

/**
 * The routing audit: the last agents Faro routed, with the lane it picked, the task kind and why.
 * Read from each agent's own metadata, so it needs no log file and survives restarts.
 */
function RoutingRow({ agentRef }: { agentRef: AgentRef }) {
  const a = useAgent(agentRef);
  if (!a) return null;
  const lane = String(a.metadata[ROUTE_META.lane]);
  const kind = typeof a.metadata[ROUTE_META.kind] === "string" ? String(a.metadata[ROUTE_META.kind]) : null;
  const why = typeof a.metadata[ROUTE_META.why] === "string" ? String(a.metadata[ROUTE_META.why]) : null;
  const label = KIND_LABEL[kind as TaskKind] ?? kind;
  return <SettingsRow label={`${a.title?.trim() || "Untitled"} → ${lane}`} hint={[label, why, ago(a.createdAt)].filter(Boolean).join(" · ")} />;
}

function RoutingLog() {
  const routed = useAgents({
    where: (a) => typeof a.metadata[ROUTE_META.lane] === "string",
    orderBy: ["createdAt", "desc"],
  }).slice(0, 12);
  const [all, setAll] = useState(false);
  if (routed.length === 0) return <SettingsRow label="No routed agents yet" hint="Agents started on Auto show here with the model Faro chose and why." />;
  const shown = all ? routed : routed.slice(0, 5);
  return (
    <>
      {shown.map((ref) => (
        <RoutingRow key={ref.id} agentRef={ref} />
      ))}
      {routed.length > 5 ? <SettingsAction label="" actionLabel={all ? "Show fewer" : `Show ${routed.length - 5} more`} onPress={() => setAll((v) => !v)} /> : null}
    </>
  );
}

/** What Faro saved this week, counted on the daemon. Nothing leaves the machine. */
function Insights() {
  const read = useRpc(readInsights);
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    read({ days: 7 }).then(
      (r) => live && setLine(insightLine(r.counts) || "Nothing counted yet. Delegations, local checks and handoffs show here."),
      () => live && setLine("Couldn't read the counters."),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <SettingsRow label="Last 7 days" hint={line ?? "Reading…"} />;
}

/** /doctor: setup checks with no model call. */
function Doctor() {
  const check = useRpc(runDoctor);
  const toast = useToast();
  const [items, setItems] = useState<Array<{ area: string; ok: boolean; warn?: boolean; detail: string }> | null>(null);
  const [running, setRunning] = useState(false);
  const go = async () => {
    if (running) return;
    setRunning(true);
    try {
      setItems((await check({})).items);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  };
  const bad = items?.filter((i) => !i.ok).length ?? 0;
  return (
    <>
      <SettingsAction
        label="Doctor"
        hint={items ? (bad ? `${bad} to look at` : "All good.") : "CLIs, quotas, decider key, paintings. No model call."}
        actionLabel={running ? "Checking…" : items ? "Again" : "Run"}
        onPress={() => void go()}
      />
      {items?.map((i) => <SettingsRow key={i.area} label={`${i.ok ? (i.warn ? "◐" : "✓") : "✕"} ${i.area}`} hint={i.detail} />)}
    </>
  );
}

/** The daemon's recent Faro log lines, read on demand. */
function RecentLogs() {
  const read = useRpc(readLogs);
  const toast = useToast();
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof read>>["entries"] | null>(null);
  const [all, setAll] = useState(false);
  const load = async () => {
    try {
      setEntries((await read({ limit: 100 })).entries);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
  const errors = entries?.filter((e) => e.level === "error").length ?? 0;
  const shown = entries ? (all ? entries : entries.slice(0, 12)) : [];
  return (
    <>
      <SettingsAction
        label="Recent logs"
        hint={entries ? (entries.length ? `${entries.length} lines, ${errors} errors. Newest first.` : "Nothing logged since the daemon started.") : "Faro's last lines on the daemon, tagged by area."}
        actionLabel={entries ? "Refresh" : "Show"}
        onPress={() => void load()}
      />
      {shown.map((e, i) => (
        <SettingsRow key={`${e.at}-${i}`} label={`${e.level === "error" ? "✕" : e.level === "warn" ? "◐" : "·"} [${e.area}] ${e.text.slice(0, 140)}`} hint={ago(e.at)} />
      ))}
      {entries && entries.length > 12 ? <SettingsAction label="" actionLabel={all ? "Show fewer" : `Show all ${entries.length}`} onPress={() => setAll((v) => !v)} /> : null}
    </>
  );
}

/** Worktrees left by arenas and the Worktree toggle; only the ones that lose nothing get archived. */
function WorktreeGC() {
  const list = useRpc(listWorktrees);
  const archive = useRpc(archiveWorktrees);
  const toast = useToast();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof list>>["worktrees"] | null>(null);
  const [busy, setBusy] = useState(false);
  const scan = async () => {
    setBusy(true);
    try {
      setRows((await list({})).worktrees);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const safe = rows?.filter((w) => w.safe) ?? [];
  const sweep = async () => {
    if (!safe.length || busy) return;
    setBusy(true);
    try {
      const result = await archive({ ids: safe.map((w) => w.id) });
      toast.show(`Archived ${result.archived.length}${result.skipped.length ? `, skipped ${result.skipped.length}` : ""}.`);
      setRows((await list({})).worktrees);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsAction
        label="Worktrees"
        hint={rows ? `${rows.length} open, ${safe.length} safe to archive (merged, nothing uncommitted).` : "Lists worktrees with their git state."}
        actionLabel={busy ? "Reading…" : rows ? "Refresh" : "Scan"}
        onPress={() => void scan()}
      />
      {rows?.slice(0, 12).map((w) => (
        <SettingsRow
          key={w.id}
          label={`${w.safe ? "✓" : "•"} ${w.name}`}
          hint={[w.branch, w.changed ? `${w.changed} uncommitted` : null, w.ahead ? `${w.ahead} commits not merged` : null, `${w.idleDays}d idle`].filter(Boolean).join(" · ")}
        />
      ))}
      {safe.length ? <SettingsAction label={`Archive ${safe.length} safe`} hint="Deletes their folders. Each is checked again first." actionLabel="Archive" onPress={() => void sweep()} /> : null}
    </>
  );
}

/**
 * Saves settings one write at a time. Each save carries the revision it read, so two quick
 * toggles used to race: the second went out with the first's stale revision and was dropped.
 * Changes made while a save is in flight are merged and sent once the new revision arrives.
 */
function useQueuedSave(settings: ReturnType<typeof useSettings<typeof faroSettings.schema>>, onError: (message: string) => void) {
  const latest = useRef<{ values: FaroValues; revision: string } | null>(null);
  if (settings.status === "ready") latest.current = { values: settings.values, revision: settings.revision };
  const queued = useRef<Partial<FaroValues>>({});
  const inflight = useRef(false);
  const flush = useRef<() => void>(() => undefined);
  flush.current = () => {
    const base = latest.current;
    if (inflight.current || !base || settings.status !== "ready" || !Object.keys(queued.current).length) return;
    const next = queued.current;
    queued.current = {};
    inflight.current = true;
    settings
      .save({ ...base.values, ...next }, base.revision)
      .then((ok) => {
        // Refused (changed elsewhere): keep the change for the next revision, under anything newer.
        if (!ok) queued.current = { ...next, ...queued.current };
      })
      .catch((e) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        inflight.current = false;
        // The revision may already have moved on while this save was out.
        if (latest.current && latest.current.revision !== base.revision) flush.current();
      });
  };
  const revision = settings.status === "ready" ? settings.revision : null;
  useEffect(() => flush.current(), [revision]);
  return (next: Partial<FaroValues>) => {
    queued.current = { ...queued.current, ...next };
    flush.current();
  };
}

export function SettingsScreen({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(faroSettings);
  const sweep = useRpc(sweepWorkspaces);
  const toast = useToast();
  const queryClient = useAppQueryClient();
  const [preview, setPreview] = useState<string | null>(null);
  const chatsRef = useRef<SettingsInputHandle>(null);
  const projectsRef = useRef<SettingsInputHandle>(null);
  const wallpaperRef = useRef<SettingsInputHandle>(null);
  const [themeKey, setThemeKey] = useState(() => currentThemeKey() ?? "");
  const patch = useQueuedSave(settings, (message) => toast.error(message));

  if (settings.status !== "ready") return <Text style={{ color: theme.colors.foregroundMuted }}>Loading…</Text>;
  const { values } = settings;

  async function run(dryRun: boolean) {
    try {
      const result = await sweep({ dryRun });
      const names = result.archived.slice(0, 6).map((w) => `${w.name} (${w.idleDays}d)`);
      const more = result.archived.length > 6 ? ` and ${result.archived.length - 6} more` : "";
      if (dryRun) setPreview(result.archived.length === 0 ? "Nothing to archive." : `Would archive ${result.archived.length}: ${names.join(", ")}${more}.`);
      else {
        setPreview(null);
        toast.show(`Archived ${result.archived.length} workspaces.`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <>
      <SettingsSection title="Appearance">
        <SettingsCard>
          <SettingsSelect
            label="Theme"
            value={themeKey}
            options={FARO_THEMES.map((t) => ({ label: `${t.name} · ${t.tagline}`, value: t.key }))}
            onValueChange={(v) => {
              setThemeKey(v);
              switchTheme(v as (typeof FARO_THEMES)[number]["key"], queryClient);
            }}
          />
          <SettingsSelect
            label="Background"
            value={values.backdrop}
            options={[
              { label: "Painting", value: "painting" },
              { label: "Color fields", value: "fields" },
              { label: "Plain", value: "plain" },
            ]}
            onValueChange={(v) => patch({ backdrop: v as typeof values.backdrop })}
          />
          <SettingsSelect
            label="Transparency"
            value={values.glass}
            options={[
              { label: "High", value: "high" },
              { label: "Medium", value: "medium" },
              { label: "Low", value: "low" },
            ]}
            onValueChange={(v) => patch({ glass: v as typeof values.glass })}
          />
          <SettingsSwitch label="Film grain" value={values.grain} onValueChange={(grain) => patch({ grain })} />
          <SettingsSwitch
            label="Faro chat style"
            hint="Floating composer, tinted bubbles, quiet tool rows."
            value={values.chromePolish}
            onValueChange={(chromePolish) => patch({ chromePolish })}
          />
          <SettingsSwitch
            label="Chat cards"
            hint="Threads, plans and compaction as cards."
            value={values.chatCards}
            onValueChange={(chatCards) => patch({ chatCards })}
          />
          <SettingsInput
            label="Custom image"
            hint="PNG, JPEG or WebP, up to 8 MB. Empty uses the theme's painting."
            initialValue={values.wallpaperPath}
            placeholder="Theme painting"
            ref={wallpaperRef}
            onChangeText={() => undefined}
          />
          <SettingsAction
            label=""
            actionLabel="Apply image"
            onPress={() => {
              const path = wallpaperRef.current?.getText().trim() ?? "";
              if (path === values.wallpaperPath) return;
              patch({ wallpaperPath: path });
              toast.show(path ? "Image applied." : "Back to the theme's painting.");
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agents">
        <SettingsCard>
          <SettingsSwitch
            label="Faro discipline"
            hint="Agents verify before claiming and fix root causes."
            value={values.discipline}
            onValueChange={(discipline) => patch({ discipline })}
          />
          <SettingsSwitch
            label="Arena judge"
            hint="Another vendor scores the arena when it ends."
            value={values.autoJudge}
            onValueChange={(autoJudge) => patch({ autoJudge })}
          />
          <SettingsSwitch
            label="Full access by default"
            hint="New agents skip permission prompts."
            value={values.bypassByDefault}
            onValueChange={(bypassByDefault) => patch({ bypassByDefault })}
          />
          <SettingsSwitch label="Notify when needed" value={values.notifyNeedsYou} onValueChange={(notifyNeedsYou) => patch({ notifyNeedsYou })} />
          <SettingsSwitch
            label="Notify when an agent finishes"
            hint="With its summary. Not while you're looking at it."
            value={values.notifyDone}
            onValueChange={(notifyDone) => patch({ notifyDone })}
          />
          <SettingsSwitch
            label="Calm pushes"
            hint="Finishes wait ~12 s and arrive as one push; none while Paseo has focus. Questions don't wait."
            value={values.calmPush}
            onValueChange={(calmPush) => patch({ calmPush })}
          />
          <SettingsSwitch
            label="Turn guard"
            hint="A silent git checkpoint before each turn (Rewind in the panel), and a quiet card when an agent loops, a thread is stuck, or two agents edit the same files."
            value={values.guardTurns}
            onValueChange={(guardTurns) => patch({ guardTurns })}
          />
          <SettingsSelect
            label="Digest"
            hint="What waits on you, only when it changed. /digest sends one now."
            value={String(values.digestHours)}
            options={DIGEST_OPTIONS}
            onValueChange={(v) => patch({ digestHours: Number(v) })}
          />
          <SettingsSwitch
            label="Quiet at night"
            hint="22:00 to 08:00: no digest, no finish pushes. Questions, permissions and failures still come."
            value={values.digestQuiet}
            onValueChange={(digestQuiet) => patch({ digestQuiet })}
          />
          <SettingsSwitch
            label="Notify when threads finish"
            value={values.notifySwarmDone}
            onValueChange={(notifySwarmDone) => patch({ notifySwarmDone })}
          />
          <SettingsSwitch
            label="Warn before a quota runs dry"
            hint="Once per window, when it will empty before it resets."
            value={values.notifyPace}
            onValueChange={(notifyPace) => patch({ notifyPace })}
          />
        </SettingsCard>
      </SettingsSection>

      <WorkbenchSettings values={values} patch={patch} />
      <ScheduleSettings values={values} patch={patch} />

      <SettingsSection title="Routing">
        <SettingsCard>
          <SettingsSwitch
            label="Auto by default"
            hint="Picks provider, model and effort per task."
            value={values.autoRoute}
            onValueChange={(autoRoute) => patch({ autoRoute })}
          />
          <SettingsSelect
            label="Strategy"
            value={values.routeStrategy}
            options={[
              { label: "Balanced", value: "balanced" },
              { label: "Quality", value: "quality" },
              { label: "Saver", value: "saver" },
            ]}
            onValueChange={(v) => patch({ routeStrategy: v as typeof values.routeStrategy })}
          />
          <SettingsSelect
            label="Decision model"
            hint="Used only when keywords can't tell the task kind. Sends the task text."
            value={values.routeDecider}
            options={[
              { label: "Rules only", value: "off" },
              { label: "Gemini Decision 1 (OpenCode Go)", value: "go" },
              { label: "Gemini Decision 1 (Gemini API)", value: "gemini" },
            ]}
            onValueChange={(v) => patch({ routeDecider: v as typeof values.routeDecider })}
          />
          <SettingsSelect
            label="Minimum reserve"
            hint="Below this, a subscription is left alone."
            value={String(values.routeReserve)}
            options={RESERVE_OPTIONS}
            onValueChange={(v) => patch({ routeReserve: Number(v) })}
          />
          <SettingsSelect
            label="OpenCode models"
            hint="Zen bills per use."
            value={values.routeOpencode}
            options={[
              { label: "DeepSeek on Go", value: "deepseek-go" },
              { label: "All of Go", value: "go" },
              { label: "Go and Zen", value: "all" },
            ]}
            onValueChange={(v) => patch({ routeOpencode: v as OpencodeScope })}
          />
          <Workhorses globs={values.routeWorkhorses ?? DEFAULT_HORSES} scope={values.routeOpencode} hostId={host.id} onChange={(routeWorkhorses) => patch({ routeWorkhorses })} />
          <SettingsSwitch
            label="Delegation tools"
            hint="The main agent can hand work to workhorses."
            value={values.routeTools}
            onValueChange={(routeTools) => patch({ routeTools })}
          />
          <SettingsSwitch
            label="Resume after quota reset"
            value={values.autoResume}
            onValueChange={(autoResume) => patch({ autoResume })}
          />
          <SettingsSelect
            label="Hand off on quota"
            hint="Continue on another vendor at once instead of waiting for the reset. Council seats never move."
            value={values.autoHandoff}
            options={[
              { label: "Ask me", value: "off" },
              { label: "Subagents only", value: "subagents" },
              { label: "Every agent", value: "all" },
            ]}
            onValueChange={(v) => patch({ autoHandoff: v as typeof values.autoHandoff })}
          />
          <SettingsSelect
            label="Commit with"
            hint="Overview's Commit. A fast model sees only the diff and recent messages."
            value={values.commitWith}
            options={[
              { label: "Fast model", value: "fast" },
              { label: "Main agent", value: "lead" },
            ]}
            onValueChange={(v) => patch({ commitWith: v as typeof values.commitWith })}
          />
          <SettingsSelect
            label="Restart fresh writes"
            hint="Who writes .faro/progress.md before the new session."
            value={values.restartDistill}
            options={[
              { label: "The agent itself", value: "agent" },
              { label: "A fast model", value: "fast" },
            ]}
            onValueChange={(v) => patch({ restartDistill: v as typeof values.restartDistill })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Insights">
        <SettingsCard>
          <Insights />
          <SpendRows />
          <Doctor />
          <RecentLogs />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Routing log">
        <SettingsCard>
          <RoutingLog />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Pinned models">
        <SettingsCard>
          <RouteOverrides
            overrides={values.routeOverrides}
            scope={values.routeOpencode}
            hostId={host.id}
            onChange={(kind, key) => {
              const next = { ...values.routeOverrides };
              if (key) next[kind] = key;
              else delete next[kind];
              patch({ routeOverrides: next });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Claude Code context">
        <SettingsCard>
          <SettingsSelect
            label="Compact at"
            hint="Applies when a session opens."
            value={String(values.claudeCompactAt)}
            options={COMPACT_OPTIONS}
            onValueChange={(v) => patch({ claudeCompactAt: Number(v) })}
          />
          <SettingsSelect
            label="Max file read"
            hint="Bigger files are read in parts."
            value={String(values.claudeReadCap)}
            options={READ_OPTIONS}
            onValueChange={(v) => patch({ claudeReadCap: Number(v) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Cleanup">
        <SettingsCard>
          <SettingsSwitch
            label="Archive idle workspaces"
            hint="Plain folders only. Never worktrees or pinned."
            value={values.autoArchive}
            onValueChange={(autoArchive) => patch({ autoArchive })}
          />
          <SettingsSelect label="After" value={String(values.archiveAfterDays)} options={DAY_OPTIONS} onValueChange={(v) => patch({ archiveAfterDays: Number(v) })} />
          <SettingsSelect
            label="Archive idle threads"
            value={String(values.archiveThreadsAfterHours)}
            options={THREAD_OPTIONS}
            onValueChange={(v) => patch({ archiveThreadsAfterHours: Number(v) })}
          />
          <SettingsAction label="Preview" hint={preview ?? undefined} actionLabel="Check" onPress={() => void run(true)} />
          <SettingsAction label="Archive now" actionLabel="Archive" onPress={() => void run(false)} />
          <WorktreeGC />
        </SettingsCard>
      </SettingsSection>

      <DomBridgeSettings />

      <SettingsSection title="Folders">
        <SettingsCard>
          <SettingsInput label="Chats" initialValue={values.chatsDir} placeholder="~/Paseo/Chats" ref={chatsRef} onChangeText={() => undefined} />
          <SettingsInput label="New projects" initialValue={values.projectsDir} placeholder="~/Work" ref={projectsRef} onChangeText={() => undefined} />
          <SettingsAction
            label="Paths"
            hint="Saves both folders."
            actionLabel="Save"
            onPress={() => {
              patch({
                chatsDir: chatsRef.current?.getText().trim() ?? values.chatsDir,
                projectsDir: projectsRef.current?.getText().trim() ?? values.projectsDir,
              });
              toast.show("Saved.");
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

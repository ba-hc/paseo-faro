import { useAgent, useAgents, useRpc, useSettings, type AgentRef, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  copyText,
  useToast,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { DEFAULT_WORKHORSES, ROUTE_META, archiveWorktrees, faroDevice, faroSettings, type FaroValues, listWorktrees, readInsights, readLogs, runDoctor, sweepWorkspaces } from "../shared/contracts";
import { insightLine } from "../shared/insights";
import { SANS, ago, type Colors } from "./tokens";
import { KIND_LABEL, TASK_KINDS, currentLanes, isBlocked, isWorkhorse, splitHorse, usableLanes, type OpencodeScope, type TaskKind } from "../shared/router";
import { useFleet } from "./fleet";
import { useT, type Translate } from "./i18n";
import { openAgentRef } from "./nav";
import { FARO_FAMILIES, themeByKey } from "./themes";
import { Segmented } from "./ui";
import { applyFaroLayout, currentThemeKey, hasLayoutBackup, probeEffects, restoreLayout, switchTheme, type EffectsReason, type EffectsSetting } from "./web";
import { BackupSettings, DomBridgeSettings, ScheduleSettings, SpendRows, WorkbenchSettings } from "./settings-extra";
import { ComposerSettings } from "./settings-composer";
import { InterruptSettings } from "./settings-interrupt";
import { ReviewSettings } from "./settings-review";
import { AccountsSettings } from "./settings-accounts";
import { ContractSettings } from "./settings-contract";
import { AttentionSettings } from "./settings-attention";
import { MissionSettings } from "./settings-mission";
import { OutageSettings, TranscriptSettings } from "./settings-turns";
import { TrackSettings } from "./settings-track";
import { RadarSettings } from "./settings-radar";
import { SafetySettings } from "./settings-safety";
import { DataSettings } from "./settings-data";
import { LabSettings } from "./settings-lab";
import { MemorySettings } from "./settings-memory";
import { WhySettings } from "./settings-why";
import { ShipSettings } from "./settings-ship";
import { ProjectProfile } from "./profile";
import { RippleSettings } from "./settings-ripple";
import { FragileSettings } from "./settings-fragile";
import { AffectedSettings } from "./settings-affected";
import { HouseSettings } from "./settings-house";
import { TwiceSettings } from "./settings-twice";
import { EnvsSettings } from "./settings-envs";
import { StackSettings } from "./settings-stack";
import { BreakingSettings } from "./settings-breaking";
import { HarvestSettings } from "./settings-harvest";
import { TaintSettings } from "./settings-taint";
import { RoutingSimulator } from "./route-sim";
import { openOnboarding } from "./onboarding";

type Option = { label: string; value: string };
/** Option labels are English in the tables below and translated where they render. */
const tr = (t: Translate, options: readonly Option[]): Option[] => options.map((o) => ({ ...o, label: t(o.label) }));

/** Dim in five steps; the stored value is a number, so a value set elsewhere snaps to the nearest. */
const DIM_STEPS: readonly Option[] = [
  { label: "Off", value: "0" },
  { label: "Soft", value: "0.08" },
  { label: "Medium", value: "0.2" },
  { label: "Deep", value: "0.4" },
  { label: "Night", value: "0.6" },
];
function dimStep(dim: number): string {
  let best = DIM_STEPS[1]!.value;
  for (const step of DIM_STEPS) if (Math.abs(Number(step.value) - dim) < Math.abs(Number(best) - dim)) best = step.value;
  return best;
}

/** What Light effects drop, and on Auto what this machine got and why. */
function effectsHint(t: Translate, setting: EffectsSetting): string {
  const what = t("Lite: solid glass, no film grain and no looping motion.");
  if (setting !== "auto") return what;
  const probe = probeEffects();
  if (!probe.lite) return `${what} ${t("Auto chose Full here.")}`;
  const why = probe.why.map((reason) => t(EFFECT_REASONS[reason])).join(", ");
  return `${what} ${t("Auto chose Lite here: {why}.").replace("{why}", why)}`;
}
const EFFECT_REASONS: Record<EffectsReason, string> = {
  cores: "few processor cores",
  memory: "little memory",
  transparency: "Reduce transparency is on",
  saver: "Data Saver is on",
  busy: "the processor is busy",
  battery: "the battery is low",
};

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

const DEFAULT_HORSES = [...DEFAULT_WORKHORSES];
const HORSE_PRESETS = [
  { label: "Latest Sonnet (Claude)", value: "claude/claude-sonnet-*" },
  { label: "Latest DeepSeek Flash (OpenCode Go)", value: "opencode/opencode-go/deepseek-*-flash" },
  { label: "DeepSeek Flash, free (OpenCode Zen)", value: "opencode/opencode/deepseek-*-flash-free" },
  { label: "Gemini Hydrogen (Antigravity)", value: "antigravity*/*hydrogen*" },
  { label: "None", value: "" },
];

type Tab = FaroDeviceValues["settingsTab"];
type FaroDeviceValues = z.output<typeof faroDevice.schema>;
const TABS: ReadonlyArray<{ key: Tab; label: string }> = [
  { key: "appearance", label: "Appearance" },
  { key: "agents", label: "Agents & Alerts" },
  { key: "routing", label: "Routing" },
  { key: "insights", label: "Insights & Cleanup" },
];

/** "claude*, *fable*" → ["claude*", "*fable*"]: commas or new lines, at most 16. */
export function splitGlobs(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((g) => g.trim()).filter(Boolean))].slice(0, 16);
}

/**
 * The block list, with the one thing a list of globs can't show by itself: when it hides every
 * lane or every workhorse. Applying trims and dedupes, rewrites the input to what was saved, and
 * says so; a list that leaves Faro nowhere to route to says that too, in the row and the toast.
 */
function BlockListField({
  blocked,
  scope,
  workhorses,
  hostId,
  onChange,
}: {
  blocked: string[];
  scope: OpencodeScope;
  workhorses: string[];
  hostId: string;
  onChange: (next: string[]) => void;
}) {
  const t = useT();
  const toast = useToast();
  const fleet = useFleet(hostId);
  const input = useRef<SettingsInputHandle>(null);

  // What these globs hide, against the host's lanes as they are now.
  const warning = (globs: string[]): string | null => {
    if (!fleet.data || globs.length === 0) return null;
    const open = usableLanes(fleet.data.providers, { opencode: scope });
    const left = usableLanes(fleet.data.providers, { opencode: scope, blocked: globs });
    if (open.length > 0 && left.length === 0)
      return t("Every usable model on this host is blocked. Faro has no model to route to until you remove a rule.");
    // One baseline for both sides: blocking a newer lane must not make an older one look current.
    const shown = currentLanes(open).filter((lane) => isWorkhorse(lane, workhorses));
    const shownLeft = shown.filter((lane) => !isBlocked(lane, globs));
    if (shown.length > 0 && shownLeft.length === 0)
      return t("Every workhorse is blocked. Build, explore and quick jobs will use other models.");
    return null;
  };
  const current = warning(blocked);

  return (
    <>
      <SettingsInput
        label={t("Never route to")}
        hint={t("Model globs, comma-separated. claude* keeps delegated threads off Claude, *fable* off Fable, even when an agent asks for one.")}
        initialValue={blocked.join(", ")}
        placeholder="claude*, *fable*"
        ref={input}
        onChangeText={() => undefined}
      />
      <SettingsAction
        label=""
        actionLabel={t("Apply")}
        onPress={() => {
          const next = splitGlobs(input.current?.getText() ?? "");
          // Show exactly what was saved: trimmed, without duplicates, and in one notation.
          input.current?.replaceText(next.join(", "));
          onChange(next);
          const problem = warning(next);
          if (problem) toast.show(problem, { variant: "warning" });
          else toast.show(next.length ? t("Block list saved.") : t("Block list cleared."));
        }}
      />
      {current ? <SettingsRow label={t("Blocked models")} error={current} /> : null}
    </>
  );
}

/** Two slots for the models that take build, explore and quick jobs, each with an optional fixed effort. */
function Workhorses({
  globs,
  scope,
  blocked,
  hostId,
  onChange,
}: {
  globs: string[];
  scope: OpencodeScope;
  blocked?: string[];
  hostId: string;
  onChange: (next: string[]) => void;
}) {
  const t = useT();
  const fleet = useFleet(hostId);
  const lanes = fleet.data ? currentLanes(usableLanes(fleet.data.providers, { opencode: scope, blocked })) : [];
  const options = [...tr(t, HORSE_PRESETS), ...lanes.map((l) => ({ label: [l.providerLabel, l.modelLabel ?? l.model].filter(Boolean).join(" · "), value: l.key }))];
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
              label={t("Workhorse {n}", { n: i + 1 })}
              hint={i === 0 ? t("Gets build, explore and quick jobs first.") : now.length ? t("Now: {models}.", { models: now.join(", ") }) : t("Neither is available on this host.")}
              value={options.some((o) => o.value === slot.glob) ? slot.glob : ""}
              options={options}
              onValueChange={(v) => save(i, v, slot.effort)}
            />
            {slot.glob && efforts.length > 0 ? (
              <SettingsSelect
                label={t("Workhorse {n} effort", { n: i + 1 })}
                hint={t("Auto follows the task kind.")}
                value={slot.effort && efforts.includes(slot.effort) ? slot.effort : ""}
                options={[{ label: t("Auto"), value: "" }, ...efforts.map((e) => ({ label: e, value: e }))]}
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
  blocked,
  hostId,
  onChange,
}: {
  overrides: Record<string, string>;
  scope: OpencodeScope;
  blocked?: string[];
  hostId: string;
  onChange: (kind: TaskKind, key: string) => void;
}) {
  const t = useT();
  const fleet = useFleet(hostId);
  // Newest of each family only, nothing free or alpha: 155 lanes is not a menu.
  const lanes = fleet.data ? currentLanes(usableLanes(fleet.data.providers, { opencode: scope, blocked })) : [];
  if (fleet.isLoading) return <SettingsAction label={t("Pinned models")} hint={t("Loading providers…")} actionLabel="…" onPress={() => undefined} />;
  if (lanes.length === 0)
    return <SettingsAction label={t("Pinned models")} hint={t("No agent CLIs found on this host.")} actionLabel={t("Retry")} onPress={() => void fleet.refetch()} />;
  const options = [{ label: t("Auto"), value: "" }, ...lanes.map((l) => ({ label: [l.providerLabel, l.modelLabel ?? l.model].filter(Boolean).join(" · "), value: l.key }))];
  return (
    <>
      {TASK_KINDS.map((kind) => (
        <SettingsSelect
          key={kind}
          label={t(KIND_LABEL[kind])}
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

type Open = (ref: AgentRef) => void;

/**
 * The routing audit: the last agents Faro routed, with the lane it picked, the task kind and why.
 * Read from each agent's own metadata, so it needs no log file and survives restarts.
 */
function RoutingRow({ agentRef, open }: { agentRef: AgentRef; open: Open }) {
  const t = useT();
  const a = useAgent(agentRef);
  if (!a) return null;
  const lane = String(a.metadata[ROUTE_META.lane]);
  const kind = typeof a.metadata[ROUTE_META.kind] === "string" ? String(a.metadata[ROUTE_META.kind]) : null;
  const why = typeof a.metadata[ROUTE_META.why] === "string" ? String(a.metadata[ROUTE_META.why]) : null;
  const label = kind && kind in KIND_LABEL ? t(KIND_LABEL[kind as TaskKind]) : kind;
  return (
    <SettingsAction
      label={`${a.title?.trim() || t("Untitled")} → ${lane}`}
      hint={[label, why, ago(a.createdAt)].filter(Boolean).join(" · ")}
      actionLabel={t("Open")}
      onPress={() => open(agentRef)}
    />
  );
}

function RoutingLog({ open }: { open: Open }) {
  const t = useT();
  const routed = useAgents({
    where: (a) => typeof a.metadata[ROUTE_META.lane] === "string",
    orderBy: ["createdAt", "desc"],
  }).slice(0, 12);
  const [all, setAll] = useState(false);
  if (routed.length === 0) return <SettingsRow label={t("No routed agents yet")} hint={t("Agents started on Auto show here with the model Faro chose and why.")} />;
  const shown = all ? routed : routed.slice(0, 5);
  return (
    <>
      {shown.map((ref) => (
        <RoutingRow key={ref.id} agentRef={ref} open={open} />
      ))}
      {routed.length > 5 ? <SettingsAction label="" actionLabel={all ? t("Show fewer") : t("Show {n} more", { n: routed.length - 5 })} onPress={() => setAll((v) => !v)} /> : null}
    </>
  );
}

/** What Faro saved this week, counted on the daemon. Nothing leaves the machine. */
function Insights() {
  const t = useT();
  const read = useRpc(readInsights);
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    read({ days: 7 }).then(
      (r) => live && setLine(insightLine(r.counts) || t("Nothing counted yet. Delegations, local checks and handoffs show here.")),
      () => live && setLine(t("Couldn't read the counters.")),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <SettingsRow label={t("Last 7 days")} hint={line ?? t("Reading…")} />;
}

/** /doctor: setup checks with no model call. */
function Doctor() {
  const t = useT();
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
        label={t("Doctor")}
        hint={items ? (bad ? t("{n} to look at", { n: bad }) : t("All good.")) : t("CLIs, quotas, decider key, paintings. No model call.")}
        actionLabel={running ? t("Checking…") : items ? t("Again") : t("Run")}
        onPress={() => void go()}
      />
      {items?.map((i) => <SettingsRow key={i.area} label={`${i.ok ? (i.warn ? "◐" : "✓") : "✕"} ${i.area}`} hint={i.detail} />)}
    </>
  );
}

/** The daemon's recent Faro log lines, read on demand, filterable to errors and copyable whole. */
function RecentLogs({ c }: { c: Colors }) {
  const t = useT();
  const read = useRpc(readLogs);
  const toast = useToast();
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof read>>["entries"] | null>(null);
  const [all, setAll] = useState(false);
  const [only, setOnly] = useState<"all" | "error">("all");
  const load = async () => {
    try {
      setEntries((await read({ limit: 100 })).entries);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
  const errors = entries?.filter((e) => e.level === "error").length ?? 0;
  const filtered = entries ? (only === "error" ? entries.filter((e) => e.level === "error") : entries) : [];
  const shown = all ? filtered : filtered.slice(0, 12);
  const copy = () => {
    // Copies what the filter shows, oldest last like the list, with full lines (rows cut at 140).
    const text = filtered.map((e) => `${e.at} ${e.level.toUpperCase()} [${e.area}] ${e.text}`).join("\n");
    void copyText(text).then(
      () => toast.show(t("Copied {n} lines.", { n: filtered.length })),
      () => toast.error(t("Copy failed")),
    );
  };
  return (
    <>
      <SettingsAction
        label={t("Recent logs")}
        hint={
          entries
            ? entries.length
              ? t("{n} lines, {errors} errors. Newest first.", { n: entries.length, errors })
              : t("Nothing logged since the daemon started.")
            : t("Faro's last lines on the daemon, tagged by area.")
        }
        actionLabel={entries ? t("Refresh") : t("Show")}
        onPress={() => void load()}
      />
      {entries && entries.length ? (
        <SettingsRow label={t("Filter")}>
          <Segmented
            c={c}
            stretch={false}
            label={t("Filter")}
            options={[
              { key: "all", label: t("All") },
              { key: "error", label: errors ? t("Errors ({n})", { n: errors }) : t("Errors") },
            ]}
            value={only}
            onChange={setOnly}
          />
        </SettingsRow>
      ) : null}
      {shown.map((e, i) => (
        <SettingsRow key={`${e.at}-${i}`} label={`${e.level === "error" ? "✕" : e.level === "warn" ? "◐" : "·"} [${e.area}] ${e.text.slice(0, 140)}`} hint={ago(e.at)} />
      ))}
      {entries && only === "error" && !errors ? <SettingsRow label={t("No errors.")} /> : null}
      {filtered.length > 12 ? <SettingsAction label="" actionLabel={all ? t("Show fewer") : t("Show all {n}", { n: filtered.length })} onPress={() => setAll((v) => !v)} /> : null}
      {filtered.length ? <SettingsAction label="" actionLabel={t("Copy logs")} onPress={copy} /> : null}
    </>
  );
}

const WORKTREES_SHOWN = 12;

/** Worktrees left by arenas and the Worktree toggle; only the ones that lose nothing get archived. */
function WorktreeGC() {
  const t = useT();
  const list = useRpc(listWorktrees);
  const archive = useRpc(archiveWorktrees);
  const toast = useToast();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof list>>["worktrees"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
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
  // One or all: the daemon checks each again and skips any that gained changes since the scan.
  const remove = async (ids: string[]) => {
    if (!ids.length || busy) return;
    setBusy(true);
    try {
      const result = await archive({ ids });
      const why = result.skipped[0]?.why;
      toast.show(
        result.skipped.length
          ? t("Archived {n}, skipped {skipped}{why}.", { n: result.archived.length, skipped: result.skipped.length, why: why ? ` (${why})` : "" })
          : t("Archived {n}.", { n: result.archived.length }),
      );
      setRows((await list({})).worktrees);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const shown = rows ? (all ? rows : rows.slice(0, WORKTREES_SHOWN)) : [];
  return (
    <>
      <SettingsAction
        label={t("Worktrees")}
        hint={rows ? t("{n} open, {safe} safe to archive (merged, nothing uncommitted).", { n: rows.length, safe: safe.length }) : t("Lists worktrees with their git state.")}
        actionLabel={busy ? t("Reading…") : rows ? t("Refresh") : t("Scan")}
        onPress={() => void scan()}
      />
      {shown.map((w) => {
        const label = `${w.safe ? "✓" : "•"} ${w.name}`;
        const hint = [
          w.branch,
          w.changed ? t("{n} uncommitted", { n: w.changed }) : null,
          w.ahead ? t("{n} commits not merged", { n: w.ahead }) : null,
          t("{n}d idle", { n: w.idleDays }),
        ]
          .filter(Boolean)
          .join(" · ");
        return w.safe ? (
          <SettingsAction key={w.id} label={label} hint={hint} actionLabel={t("Archive")} disabled={busy} onPress={() => void remove([w.id])} />
        ) : (
          <SettingsRow key={w.id} label={label} hint={hint} />
        );
      })}
      {rows && rows.length > WORKTREES_SHOWN ? (
        <SettingsAction label="" actionLabel={all ? t("Show fewer") : t("Show all {n}", { n: rows.length })} onPress={() => setAll((v) => !v)} />
      ) : null}
      {safe.length > 1 ? (
        <SettingsAction
          label={t("Archive {n} safe", { n: safe.length })}
          hint={t("Deletes their folders. Each is checked again first.")}
          actionLabel={t("Archive all")}
          disabled={busy}
          onPress={() => void remove(safe.map((w) => w.id))}
        />
      ) : null}
    </>
  );
}

/**
 * Saves settings one write at a time. Each save carries the revision it read, so two quick
 * toggles used to race: the second went out with the first's stale revision and was dropped.
 * Changes made while a save is in flight are merged and sent once the new revision arrives.
 */
function useQueuedSave<S extends z.ZodType>(settings: ReturnType<typeof useSettings<S>>, onError: (message: string) => void) {
  type V = z.output<S>;
  const latest = useRef<{ values: V; revision: string } | null>(null);
  if (settings.status === "ready") latest.current = { values: settings.values, revision: settings.revision };
  const queued = useRef<Partial<V>>({});
  const inflight = useRef(false);
  const flush = useRef<() => void>(() => undefined);
  flush.current = () => {
    const base = latest.current;
    if (inflight.current || !base || settings.status !== "ready" || !Object.keys(queued.current).length) return;
    const next = queued.current;
    queued.current = {};
    inflight.current = true;
    settings
      .save({ ...(base.values as object), ...next } as V, base.revision)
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
  return (next: Partial<V>) => {
    queued.current = { ...queued.current, ...next };
    flush.current();
  };
}

export function SettingsScreen({ theme, host, navigation }: PluginSurfaceProps) {
  const t = useT();
  const settings = useSettings(faroSettings);
  const device = useSettings(faroDevice);
  const sweep = useRpc(sweepWorkspaces);
  const toast = useToast();
  const queryClient = useAppQueryClient();
  const [preview, setPreview] = useState<string | null>(null);
  const chatsRef = useRef<SettingsInputHandle>(null);
  const projectsRef = useRef<SettingsInputHandle>(null);
  const wallpaperRef = useRef<SettingsInputHandle>(null);
  const [themeKey, setThemeKey] = useState(() => currentThemeKey() ?? "");
  // Local first so a tap switches at once; the device setting catches up and survives reloads.
  const [tabPick, setTabPick] = useState<Tab | null>(null);
  const patch = useQueuedSave(settings, (message) => toast.error(message));
  // A tab switch then a quick toggle would race on the device revision; queued, the second waits.
  const patchDevice = useQueuedSave(device, (message) => toast.error(message));

  if (settings.status !== "ready") return <Text style={{ color: theme.colors.foregroundMuted, fontFamily: SANS }}>{t("Loading…")}</Text>;
  const { values } = settings;
  const tab: Tab = tabPick ?? (device.status === "ready" ? device.values.settingsTab : "appearance");
  const saveDevice = (next: Partial<FaroDeviceValues>) => patchDevice(next);
  const open: Open = (ref) => {
    if (navigation) navigation.openAgent({ agentId: ref.id, serverId: ref.hostId });
    else if (!openAgentRef(ref)) toast.error(t("Couldn't open that agent here."));
  };

  async function run(dryRun: boolean) {
    try {
      const result = await sweep({ dryRun });
      const names = result.archived.slice(0, 6).map((w) => `${w.name} (${w.idleDays}d)`);
      const more = result.archived.length > 6 ? t(" and {n} more", { n: result.archived.length - 6 }) : "";
      if (dryRun) setPreview(result.archived.length === 0 ? t("Nothing to archive.") : t("Would archive {n}: {names}{more}.", { n: result.archived.length, names: names.join(", "), more }));
      else {
        setPreview(null);
        toast.show(t("Archived {n} workspaces.", { n: result.archived.length }));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  const applyImage = (path: string) => {
    if (path === values.wallpaperPath) return;
    patch({ wallpaperPath: path });
    toast.show(path ? t("Image applied.") : t("Back to the theme's painting."));
  };

  const appearance = (
    <SettingsSection title={t("Appearance")}>
      <SettingsCard>
        <SettingsSelect
          label={t("Language")}
          hint={t("Faro's own screens and pushes. What agents write stays as they wrote it.")}
          value={device.status === "ready" ? device.values.language : "en"}
          options={[
            { label: "English", value: "en" },
            { label: "Español", value: "es" },
          ]}
          onValueChange={(v) => {
            const language = v as FaroDeviceValues["language"];
            saveDevice({ language });
            // Pushes come from the host, which can't read this device's choice: the last one picked wins.
            patch({ pushLanguage: language });
          }}
          disabled={device.status !== "ready"}
        />
        <SettingsSelect
          label={t("Theme")}
          value={themeByKey(themeKey)?.family ?? ""}
          options={FARO_FAMILIES.map((f) => ({ label: `${t(f.name)} · ${t(f.tagline)}`, value: f.key }))}
          onValueChange={(v) => {
            // Another painting, in the appearance you're on now.
            const family = FARO_FAMILIES.find((f) => f.key === v);
            if (!family) return;
            const next = (themeByKey(themeKey)?.appearance ?? "light") === "dark" ? family.dark : family.light;
            setThemeKey(next);
            switchTheme(next, queryClient);
          }}
        />
        <SettingsSwitch
          label={t("Dark")}
          hint={t("The same painting, light or dark.")}
          value={themeByKey(themeKey)?.appearance === "dark"}
          disabled={!themeByKey(themeKey)}
          onValueChange={(dark) => {
            const family = FARO_FAMILIES.find((f) => f.key === themeByKey(themeKey)?.family);
            if (!family) return;
            const next = dark ? family.dark : family.light;
            setThemeKey(next);
            switchTheme(next, queryClient);
          }}
        />
        <SettingsSelect
          label={t("Background")}
          hint={t("The painting as dots, the painting itself, soft colour fields from it, or nothing.")}
          value={values.backdrop}
          options={tr(t, [
            { label: "Dots", value: "dots" },
            { label: "Painting", value: "painting" },
            { label: "Color fields", value: "fields" },
            { label: "Plain", value: "plain" },
          ])}
          onValueChange={(v) => patch({ backdrop: v as typeof values.backdrop })}
        />
        <SettingsSelect
          label={t("Dim")}
          hint={t("Darkens the painting so text stays calm.")}
          value={dimStep(values.dim)}
          options={tr(t, DIM_STEPS)}
          disabled={values.backdrop === "plain"}
          onValueChange={(v) => patch({ dim: Number(v) })}
        />
        <SettingsSwitch
          label={t("Fine screen")}
          hint={t("A fine screen of dots over the painting.")}
          value={values.fineScreen}
          disabled={values.backdrop === "plain" || values.backdrop === "dots"}
          onValueChange={(fineScreen) => patch({ fineScreen })}
        />
        <SettingsSwitch label={t("Film grain")} value={values.grain} disabled={values.backdrop === "plain"} onValueChange={(grain) => patch({ grain })} />
        <SettingsSwitch label={t("Lighthouse at launch")} hint={t("The lighthouse plays once when the app opens.")} value={values.intro} onValueChange={(intro) => patch({ intro })} />
        <SettingsSelect
          label={t("Glass")}
          hint={t("How much of the painting shows through the sidebar.")}
          value={values.glass}
          options={tr(t, [
            { label: "Clear glass", value: "high" },
            { label: "Frosted glass", value: "medium" },
            { label: "Solid glass", value: "low" },
          ])}
          disabled={values.backdrop === "plain"}
          onValueChange={(v) => patch({ glass: v as typeof values.glass })}
        />
        <SettingsSelect
          label={t("Effects")}
          hint={effectsHint(t, values.effects)}
          value={values.effects}
          options={tr(t, [
            { label: "Auto", value: "auto" },
            { label: "Full", value: "full" },
            { label: "Lite", value: "light" },
          ])}
          onValueChange={(v) => patch({ effects: v as typeof values.effects })}
        />
        <SettingsSwitch
          label={t("Faro chat style")}
          hint={t("Floating composer, tinted bubbles, quiet tool rows.")}
          value={values.chromePolish}
          onValueChange={(chromePolish) => patch({ chromePolish })}
        />
        <SettingsSwitch label={t("Chat cards")} hint={t("Threads, plans and compaction as cards.")} value={values.chatCards} onValueChange={(chatCards) => patch({ chatCards })} />
        <SettingsSwitch
          label={t("Inline Generative UI")}
          hint={t("Answers can carry small interactive cards: charts, tables, choices.")}
          value={values.genUi}
          onValueChange={(genUi) => patch({ genUi })}
        />
        <SettingsSwitch
          label={t("Compact ChatGPT-Web Chat")}
          hint={t("A narrower reading column and tighter turns.")}
          value={values.chatCompact}
          onValueChange={(chatCompact) => patch({ chatCompact })}
        />
        <SettingsAction
          label={t("Run Onboarding Wizard")}
          hint={t("Theme, models, price and how agents work, in four short steps.")}
          actionLabel={t("Open")}
          onPress={() => openOnboarding({ n: String(Date.now()) })}
        />
        <SettingsAction
          label={t("Faro layout")}
          hint={t("Changes Paseo's own settings: Faro theme and fonts, a 700 px reading column, collapsed tool turns, Home and Mission Control first in the sidebar. Your layout is saved first, and the page reloads.")}
          actionLabel={t("Apply")}
          onPress={() => {
            if (!applyFaroLayout()) toast.show(t("Already using the Faro layout."));
          }}
        />
        {hasLayoutBackup() ? (
          <SettingsAction label={t("Your layout from before")} hint={t("Puts back the Paseo settings the Faro layout changed, and reloads.")} actionLabel={t("Restore")} onPress={() => restoreLayout()} />
        ) : null}
        <SettingsInput
          label={t("Custom image")}
          hint={t("PNG, JPEG or WebP, up to 8 MB. Empty uses the theme's painting.")}
          initialValue={values.wallpaperPath}
          placeholder={t("Theme painting")}
          ref={wallpaperRef}
          onChangeText={() => undefined}
        />
        <SettingsAction label="" actionLabel={t("Apply image")} onPress={() => applyImage(wallpaperRef.current?.getText().trim() ?? "")} />
        {values.wallpaperPath ? (
          <SettingsAction
            label=""
            actionLabel={t("Clear image")}
            onPress={() => {
              wallpaperRef.current?.replaceText("");
              applyImage("");
            }}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );

  const agents = (
    <>
      <SettingsSection title={t("Agents")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("Faro discipline")}
            hint={t("Agents verify before claiming and fix root causes.")}
            value={values.discipline}
            onValueChange={(discipline) => patch({ discipline })}
          />
          <SettingsSwitch label={t("Arena judge")} hint={t("Another vendor scores the arena when it ends.")} value={values.autoJudge} onValueChange={(autoJudge) => patch({ autoJudge })} />
          <SettingsSwitch
            label={t("Full access by default")}
            hint={t("New agents skip permission prompts unless you picked a mode. Claude's Always Ask counts as no mode, since it's what Paseo sends by default. Judges, councils and critics always ask.")}
            value={values.bypassByDefault}
            onValueChange={(bypassByDefault) => patch({ bypassByDefault })}
          />
          <SettingsSwitch
            label={t("Turn guard")}
            hint={t("A silent git checkpoint before each turn (Rewind in the panel), and a quiet card when an agent loops, a thread is stuck, or two agents edit the same files.")}
            value={values.guardTurns}
            onValueChange={(guardTurns) => patch({ guardTurns })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Alerts")}>
        <SettingsCard>
          <SettingsSwitch label={t("Notify when needed")} value={values.notifyNeedsYou} onValueChange={(notifyNeedsYou) => patch({ notifyNeedsYou })} />
          <SettingsSwitch
            label={t("Notify when an agent finishes")}
            hint={t("With its summary. Not while you're looking at it.")}
            value={values.notifyDone}
            onValueChange={(notifyDone) => patch({ notifyDone })}
          />
          <SettingsSwitch
            label={t("Calm pushes")}
            hint={t("Finishes wait ~12 s and arrive as one push; none while Paseo has focus. Questions don't wait.")}
            value={values.calmPush}
            onValueChange={(calmPush) => patch({ calmPush })}
          />
          <SettingsSwitch
            label={t("Chime")}
            hint={t("A soft tone when something that isn't passive arrives while Paseo isn't focused. Quiet keeps it to urgent and critical. This device only.")}
            value={device.status === "ready" ? device.values.chime : false}
            onValueChange={(chime) => saveDevice({ chime })}
            disabled={device.status !== "ready"}
          />
          <SettingsSelect
            label={t("Digest")}
            hint={t("What waits on you, only when it changed. /digest sends one now.")}
            value={String(values.digestHours)}
            options={tr(t, DIGEST_OPTIONS)}
            onValueChange={(v) => patch({ digestHours: Number(v) })}
          />
          <SettingsSwitch
            label={t("Quiet at night")}
            hint={t("22:00 to 08:00: no digest, no finish pushes, no chime. Questions, permissions and failures still come.")}
            value={values.digestQuiet}
            onValueChange={(digestQuiet) => patch({ digestQuiet })}
          />
          <SettingsSwitch label={t("Notify when threads finish")} value={values.notifySwarmDone} onValueChange={(notifySwarmDone) => patch({ notifySwarmDone })} />
          <SettingsSwitch
            label={t("Warn before a quota runs dry")}
            hint={t("Once per window, when it will empty before it resets.")}
            value={values.notifyPace}
            onValueChange={(notifyPace) => patch({ notifyPace })}
          />
        </SettingsCard>
      </SettingsSection>

      <InterruptSettings values={values} patch={patch} />
      <ContractSettings values={values} patch={patch} />
      <AttentionSettings c={theme.colors} />
      <MissionSettings />
      <ComposerSettings values={values} patch={patch} />
      <TranscriptSettings values={values} patch={patch} />
      <WorkbenchSettings values={values} patch={patch} />
      <ReviewSettings values={values} patch={patch} />
      <SafetySettings values={values} patch={patch} />
      <DataSettings values={values} patch={patch} />
      <TaintSettings values={values} patch={patch} />
      <LabSettings values={values} patch={patch} />
      <RadarSettings values={values} patch={patch} />
      <ShipSettings values={values} patch={patch} />
      <MemorySettings values={values} patch={patch} hostId={host.id} />
      <WhySettings values={values} patch={patch} />
      <RippleSettings values={values} patch={patch} />
      <FragileSettings values={values} patch={patch} />
      <BreakingSettings values={values} patch={patch} />
      <AffectedSettings values={values} patch={patch} />
      <HouseSettings values={values} patch={patch} />
      <TwiceSettings values={values} patch={patch} />
      <EnvsSettings values={values} patch={patch} />
      <StackSettings values={values} patch={patch} />
      <ScheduleSettings values={values} patch={patch} />
      <DomBridgeSettings />

      <SettingsSection title={t("Folders")}>
        <SettingsCard>
          <SettingsInput label={t("Chats")} initialValue={values.chatsDir} placeholder="~/Paseo/Chats" ref={chatsRef} onChangeText={() => undefined} />
          <SettingsInput label={t("New projects")} initialValue={values.projectsDir} placeholder="~/Work" ref={projectsRef} onChangeText={() => undefined} />
          <SettingsAction
            label={t("Paths")}
            hint={t("Saves both folders.")}
            actionLabel={t("Save")}
            onPress={() => {
              patch({
                chatsDir: chatsRef.current?.getText().trim() ?? values.chatsDir,
                projectsDir: projectsRef.current?.getText().trim() ?? values.projectsDir,
              });
              toast.show(t("Saved."));
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );

  const routing = (
    <>
      <SettingsSection title={t("Routing")}>
        <SettingsCard>
          <SettingsSwitch label={t("Auto by default")} hint={t("Picks provider, model and effort per task.")} value={values.autoRoute} onValueChange={(autoRoute) => patch({ autoRoute })} />
          <SettingsSelect
            label={t("Strategy")}
            value={values.routeStrategy}
            options={tr(t, [
              { label: "Balanced", value: "balanced" },
              { label: "Quality", value: "quality" },
              { label: "Saver", value: "saver" },
            ])}
            onValueChange={(v) => patch({ routeStrategy: v as typeof values.routeStrategy })}
          />
          <SettingsSelect
            label={t("Decision model")}
            hint={t("Used only when keywords can't tell the task kind. Sends the task text.")}
            value={values.routeDecider}
            options={tr(t, [
              { label: "Rules only", value: "off" },
              { label: "Gemini Decision 1 (OpenCode Go)", value: "go" },
              { label: "Gemini Decision 1 (Gemini API)", value: "gemini" },
            ])}
            onValueChange={(v) => patch({ routeDecider: v as typeof values.routeDecider })}
          />
          <SettingsSelect
            label={t("Minimum reserve")}
            hint={t("Below this, a subscription is left alone.")}
            value={String(values.routeReserve)}
            options={tr(t, RESERVE_OPTIONS)}
            onValueChange={(v) => patch({ routeReserve: Number(v) })}
          />
          <SettingsSelect
            label={t("OpenCode models")}
            hint={t("Zen bills per use.")}
            value={values.routeOpencode}
            options={tr(t, [
              { label: "DeepSeek on Go", value: "deepseek-go" },
              { label: "All of Go", value: "go" },
              { label: "Go and Zen", value: "all" },
            ])}
            onValueChange={(v) => patch({ routeOpencode: v as OpencodeScope })}
          />
          <SettingsSelect
            label={t("What OpenCode may cost")}
            hint={t("A hard rule: no pin or request gets past it. Cheap is at most $0.20 in and $0.70 out per million tokens.")}
            value={values.routeSpend ?? "cheap"}
            options={tr(t, [
              { label: "Free models only", value: "free" },
              { label: "Free and cheap (default)", value: "cheap" },
              { label: "Any price", value: "any" },
            ])}
            onValueChange={(v) => patch({ routeSpend: v as typeof values.routeSpend })}
          />
          <BlockListField
            blocked={values.routeBlocked ?? []}
            scope={values.routeOpencode}
            workhorses={values.routeWorkhorses ?? DEFAULT_HORSES}
            hostId={host.id}
            onChange={(routeBlocked) => patch({ routeBlocked })}
          />
          <Workhorses
            globs={values.routeWorkhorses ?? DEFAULT_HORSES}
            scope={values.routeOpencode}
            blocked={values.routeBlocked}
            hostId={host.id}
            onChange={(routeWorkhorses) => patch({ routeWorkhorses })}
          />
          <SettingsSwitch label={t("Delegation tools")} hint={t("The main agent can hand work to workhorses.")} value={values.routeTools} onValueChange={(routeTools) => patch({ routeTools })} />
          <SettingsSwitch
            label={t("Checks from the start")}
            hint={
              values.routeTools
                ? t("When a main agent starts building, another model writes the checks from the spec at the same time.")
                : t("Turn on Delegation tools first.")
            }
            value={values.autoChecks}
            disabled={!values.routeTools}
            onValueChange={(autoChecks) => patch({ autoChecks })}
          />
          <SettingsSwitch label={t("Resume after quota reset")} value={values.autoResume} onValueChange={(autoResume) => patch({ autoResume })} />
          <SettingsSelect
            label={t("Hand off on quota")}
            hint={t("Continue on another vendor at once instead of waiting for the reset. Council seats never move.")}
            value={values.autoHandoff}
            options={tr(t, [
              { label: "Ask me", value: "off" },
              { label: "Subagents only", value: "subagents" },
              { label: "Every agent", value: "all" },
            ])}
            onValueChange={(v) => patch({ autoHandoff: v as typeof values.autoHandoff })}
          />
          <SettingsSelect
            label={t("Commit with")}
            hint={t("Overview's Commit. A fast model sees only the diff and recent messages.")}
            value={values.commitWith}
            options={tr(t, [
              { label: "Fast model", value: "fast" },
              { label: "Main agent", value: "lead" },
            ])}
            onValueChange={(v) => patch({ commitWith: v as typeof values.commitWith })}
          />
          <SettingsSelect
            label={t("Restart fresh writes")}
            hint={t("Who writes .faro/progress.md before the new session.")}
            value={values.restartDistill}
            options={tr(t, [
              { label: "The agent itself", value: "agent" },
              { label: "A fast model", value: "fast" },
            ])}
            onValueChange={(v) => patch({ restartDistill: v as typeof values.restartDistill })}
          />
        </SettingsCard>
      </SettingsSection>

      <AccountsSettings values={values} patch={patch} hostId={host.id} />
      <OutageSettings values={values} patch={patch} />
      <TrackSettings values={values} patch={patch} hostId={host.id} />
      <HarvestSettings values={values} patch={patch} hostId={host.id} />

      <SettingsSection title={t("Routing simulator")}>
        <SettingsCard>
          <RoutingSimulator
            values={values}
            hostId={host.id}
            c={theme.colors}
            onApply={(p) => {
              patch(p);
              toast.show(t("Routing preset applied."));
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Pinned models")}>
        <SettingsCard>
          <RouteOverrides
            overrides={values.routeOverrides}
            scope={values.routeOpencode}
            blocked={values.routeBlocked}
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

      <SettingsSection title={t("Claude Code context")}>
        <SettingsCard>
          <SettingsSelect
            label={t("Compact at")}
            hint={t("Applies when a session opens.")}
            value={String(values.claudeCompactAt)}
            options={tr(t, COMPACT_OPTIONS)}
            onValueChange={(v) => patch({ claudeCompactAt: Number(v) })}
          />
          <SettingsSelect
            label={t("Max file read")}
            hint={t("Bigger files are read in parts.")}
            value={String(values.claudeReadCap)}
            options={tr(t, READ_OPTIONS)}
            onValueChange={(v) => patch({ claudeReadCap: Number(v) })}
          />
          <SettingsSwitch
            label={t("Short cache for helpers")}
            hint={t("Threads that run on their own keep the prompt cache 5 minutes, not an hour. Writing it costs less.")}
            value={values.claudeShortCache}
            onValueChange={(claudeShortCache) => patch({ claudeShortCache })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Routing log")}>
        <SettingsCard>
          <RoutingLog open={open} />
        </SettingsCard>
      </SettingsSection>
    </>
  );

  const insights = (
    <>
      <SettingsSection title={t("Insights")}>
        <SettingsCard>
          <Insights />
          <SpendRows />
          <Doctor />
          <RecentLogs c={theme.colors} />
        </SettingsCard>
      </SettingsSection>

      <ProjectProfile c={theme.colors} values={values} patch={patch} hostId={host.id} />

      <SettingsSection title={t("Cleanup")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("Archive idle workspaces")}
            hint={t("Plain folders only. Never worktrees or pinned.")}
            value={values.autoArchive}
            onValueChange={(autoArchive) => patch({ autoArchive })}
          />
          <SettingsSelect
            label={t("After")}
            value={String(values.archiveAfterDays)}
            options={DAY_OPTIONS.map((o) => ({ ...o, label: o.value === "1" ? t("1 day") : t("{n} days", { n: o.value }) }))}
            onValueChange={(v) => patch({ archiveAfterDays: Number(v) })}
          />
          <SettingsSelect
            label={t("Archive idle threads")}
            value={String(values.archiveThreadsAfterHours)}
            options={tr(t, THREAD_OPTIONS)}
            onValueChange={(v) => patch({ archiveThreadsAfterHours: Number(v) })}
          />
          <SettingsAction label={t("Preview")} hint={preview ?? undefined} actionLabel={t("Check")} onPress={() => void run(true)} />
          <SettingsAction label={t("Archive now")} actionLabel={t("Archive")} onPress={() => void run(false)} />
          <WorktreeGC />
        </SettingsCard>
      </SettingsSection>

      <BackupSettings values={values} patch={patch} />
    </>
  );

  return (
    <>
      <View style={{ marginBottom: 8 }}>
        <Segmented
          c={theme.colors}
          label={t("Settings")}
          options={TABS.map((x) => ({ key: x.key, label: t(x.label) }))}
          value={tab}
          onChange={(next) => {
            setTabPick(next);
            saveDevice({ settingsTab: next });
          }}
        />
      </View>
      {tab === "appearance" ? appearance : tab === "agents" ? agents : tab === "routing" ? routing : insights}
    </>
  );
}

/** Settings added in 1.7.0 and later: workbench options, scheduled agents, the DOM bridge, spend and backup. */
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, copyText, useToast, type SettingsInputHandle } from "@getpaseo/plugin/client/ui";
import { Fragment, useEffect, useRef, useState } from "react";
import { faroSettings, readSpend, runSchedule, type FaroValues } from "../shared/contracts";
import { bookmarklet } from "./bridge";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

const n = (v: number) => ({ label: String(v), value: String(v) });
const BUDGET_TURNS = [15, 25, 40, 60, 100];
const DAY_SETS = [
  { label: "Weekdays", value: "1,2,3,4,5" },
  { label: "Every day", value: "0,1,2,3,4,5,6" },
  { label: "Weekends", value: "0,6" },
  { label: "Mondays", value: "1" },
  { label: "Fridays", value: "5" },
];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const KINDS = ["build", "debug", "review", "explore", "quick"] as const;
const KIND_NAMES: Record<(typeof KINDS)[number], string> = { build: "Build", debug: "Debug", review: "Review", explore: "Explore", quick: "Quick" };

export function WorkbenchSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  const hookRef = useRef<SettingsInputHandle>(null);
  const toast = useToast();
  const budget = [{ label: t("Off"), value: "0" }, ...BUDGET_TURNS.map((v) => ({ label: t("{n} turns", { n: v }), value: String(v) }))];
  return (
    <SettingsSection title={t("Workbench")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Verify subagent results")}
          hint={t("Checks what a subagent says it did (its result block) against git and the project check before the lead reads it.")}
          value={values.verifyResults}
          onValueChange={(verifyResults) => patch({ verifyResults })}
        />
        <SettingsSelect
          label={t("Auto-Run retries")}
          hint={t("New agents per plan task after the first one fails the check.")}
          value={String(values.autorunRetries)}
          options={[0, 1, 2, 3, 5].map(n)}
          onValueChange={(v) => patch({ autorunRetries: Number(v) })}
        />
        <SettingsSelect
          label={t("Watch until green")}
          hint={t("CI fixes Faro sends before it gives up and pushes.")}
          value={String(values.prWatchMax)}
          options={[1, 2, 3, 5].map(n)}
          onValueChange={(v) => patch({ prWatchMax: Number(v) })}
        />
        <SettingsSelect
          label={t("Editor")}
          hint={t("Open in editor, in the Overview panel.")}
          value={values.editor}
          options={[
            { label: "VS Code", value: "vscode" },
            { label: "Cursor", value: "cursor" },
            { label: "Windsurf", value: "windsurf" },
            { label: "Zed", value: "zed" },
            { label: t("None"), value: "none" },
          ]}
          onValueChange={(v) => patch({ editor: v as FaroValues["editor"] })}
        />
        <SettingsSwitch
          label={t("Before/after screenshots")}
          hint={t("UI turns, when the repo's .faro/config.json has a preview url and capture command.")}
          value={values.visualChecks}
          onValueChange={(visualChecks) => patch({ visualChecks })}
        />
        <SettingsSelect
          label={t("Turn budget")}
          hint={t("One push when an agent passes this many turns.")}
          value={String(values.turnBudget)}
          options={budget.some((o) => o.value === String(values.turnBudget)) ? budget : [...budget, n(values.turnBudget)]}
          onValueChange={(v) => patch({ turnBudget: Number(v) })}
        />
        <SettingsInput
          label={t("Webhook URL")}
          hint={t("Gets a small JSON note on finishes, failed checks, council and arena results and quota limits. Discord webhooks work as they are.")}
          initialValue={values.webhookUrl}
          placeholder="https://…"
          ref={hookRef}
          onChangeText={() => undefined}
        />
        <SettingsAction
          label=""
          actionLabel={t("Save webhook")}
          onPress={() => {
            const url = hookRef.current?.getText().trim() ?? "";
            if (url && !/^https?:\/\//.test(url)) {
              toast.error(t("The webhook must start with http:// or https://"));
              return;
            }
            patch({ webhookUrl: url });
            toast.show(url ? t("Webhook saved.") : t("Webhook off."));
          }}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function ScheduleSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  const run = useRpc(runSchedule);
  const toast = useToast();
  const nameRef = useRef<SettingsInputHandle>(null);
  const cwdRef = useRef<SettingsInputHandle>(null);
  const promptRef = useRef<SettingsInputHandle>(null);
  const timeRef = useRef<SettingsInputHandle>(null);
  const [days, setDays] = useState("1,2,3,4,5");
  const [kind, setKind] = useState<(typeof KINDS)[number]>("build");
  const list = values.schedules;
  const save = (next: FaroValues["schedules"]) => patch({ schedules: next });
  const add = () => {
    const name = nameRef.current?.getText().trim() ?? "";
    const cwd = cwdRef.current?.getText().trim() ?? "";
    const prompt = promptRef.current?.getText().trim() ?? "";
    const time = timeRef.current?.getText().trim() || "08:00";
    if (!cwd || !prompt) {
      toast.error(t("A schedule needs a project folder and a prompt."));
      return;
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      toast.error(t("Time as HH:MM, 24-hour."));
      return;
    }
    if (list.length >= 20) {
      toast.error(t("Up to 20 schedules."));
      return;
    }
    save([...list, { id: `s${Date.now().toString(36)}`, name: name.slice(0, 60) || prompt.slice(0, 40), cwd, prompt: prompt.slice(0, 4000), days: days.split(",").map(Number), time, kind, enabled: true }]);
    toast.show(t("Schedule added."));
  };
  return (
    <SettingsSection title={t("Schedules")}>
      <SettingsCard>
        <SettingsRow
          label={t("Recurring agents")}
          hint={t("Each run gets its own worktree and a workhorse. No change: archived quietly. Changes: checked, committed on its branch, listed in the digest. Never pushed. Times in {zone}.", {
            zone: values.timeZone || t("this host's zone"),
          })}
        />
        {list.map((s, i) => (
          <Fragment key={s.id}>
            <SettingsSwitch
              label={s.name || t("Untitled")}
              hint={`${s.days.length === 7 ? t("Every day") : s.days.map((d) => t(DAY_NAMES[d] ?? "")).join(" ")} ${s.time} · ${t(KIND_NAMES[s.kind]).toLowerCase()} · ${s.cwd.split(/[\\/]/).pop()}`}
              value={s.enabled}
              onValueChange={(enabled) => save(list.map((x, j) => (j === i ? { ...x, enabled } : x)))}
            />
            <SettingsAction
              label=""
              actionLabel={t("Run now")}
              onPress={() =>
                void run({ id: s.id })
                  .then((r) => toast.show(r.message))
                  .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
              }
            />
            <SettingsAction label="" actionLabel={t("Delete")} onPress={() => save(list.filter((_, j) => j !== i))} />
          </Fragment>
        ))}
        <SettingsInput label={t("Name")} initialValue="" placeholder={t("Nightly dependency check")} ref={nameRef} onChangeText={() => undefined} />
        <SettingsInput label={t("Project folder")} initialValue="" placeholder="/path/to/repo" ref={cwdRef} onChangeText={() => undefined} />
        <SettingsInput label={t("Prompt")} initialValue="" placeholder={t("Update outdated dev dependencies if the check still passes.")} ref={promptRef} onChangeText={() => undefined} />
        <SettingsInput label={t("Time")} initialValue="08:00" placeholder="HH:MM" ref={timeRef} onChangeText={() => undefined} />
        <SettingsSelect label={t("Days")} value={days} options={DAY_SETS.map((d) => ({ ...d, label: t(d.label) }))} onValueChange={setDays} />
        <SettingsSelect label={t("Kind")} value={kind} options={KINDS.map((k) => ({ label: t(KIND_NAMES[k]), value: k }))} onValueChange={(v) => setKind(v as (typeof KINDS)[number])} />
        <SettingsAction label="" actionLabel={t("Add schedule")} onPress={add} />
      </SettingsCard>
    </SettingsSection>
  );
}

export function DomBridgeSettings() {
  const t = useT();
  const toast = useToast();
  return (
    <SettingsSection title={t("DOM bridge")}>
      <SettingsCard>
        <SettingsAction
          label={t("Bookmarklet")}
          hint={t("Copy it, add it as a bookmark's URL. On your running app: click it, click an element, write a note. Then Tools → Paste element in a chat, or paste in Home.")}
          actionLabel={t("Copy")}
          onPress={() =>
            void copyText(bookmarklet())
              .then(() => toast.show(t("Bookmarklet copied. Make it a bookmark's URL.")))
              .catch(() => toast.error(t("Copy failed")))
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function SpendRows() {
  const t = useT();
  const read = useRpc(readSpend);
  const [rows, setRows] = useState<Array<{ project: string; flow: string; turns: number; minutes: number }> | null>(null);
  useEffect(() => {
    let live = true;
    read({ days: 7 }).then(
      (r) => live && setRows(r.rows),
      () => live && setRows([]),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!rows) return <SettingsRow label={t("Where turns went")} hint={t("Reading…")} />;
  if (!rows.length) return <SettingsRow label={t("Where turns went")} hint={t("Nothing yet. Agent turns per project and flow show here.")} />;
  const byProject = new Map<string, { turns: number; minutes: number; flows: string[] }>();
  for (const r of rows) {
    const cur = byProject.get(r.project) ?? { turns: 0, minutes: 0, flows: [] };
    cur.turns += r.turns;
    cur.minutes += r.minutes;
    cur.flows.push(`${r.flow} ${r.turns}`);
    byProject.set(r.project, cur);
  }
  return (
    <>
      {[...byProject.entries()]
        .sort((a, b) => b[1].turns - a[1].turns)
        .slice(0, 8)
        .map(([project, v]) => (
          <SettingsRow key={project} label={project} hint={t("{turns} turns · {minutes} min · {flows}", { turns: v.turns, minutes: v.minutes, flows: v.flows.slice(0, 5).join(", ") })} />
        ))}
    </>
  );
}

/** Filled in on each host by the first device that opens Faro; another host's zone would be wrong here. */
const HOST_ONLY = new Set<string>(["timeZone"]);
const KNOWN = new Set(Object.keys(faroSettings.schema.shape));

/**
 * Settings as JSON through the clipboard: routing, workhorses, pins, presets, schedules and snippets
 * travel to another host. An import changes only the keys it carries, after a zod check and a confirm.
 */
export function BackupSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  const toast = useToast();
  const pasteRef = useRef<SettingsInputHandle>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ next: Partial<FaroValues>; changed: string[] } | null>(null);

  const exportAll = () => {
    const out = Object.fromEntries(Object.entries(values).filter(([k]) => !HOST_ONLY.has(k)));
    void copyText(JSON.stringify(out, null, 2)).then(
      () => toast.show(t("Settings copied as JSON.")),
      () => toast.error(t("Copy failed")),
    );
  };

  const check = () => {
    setPending(null);
    const text = pasteRef.current?.getText().trim() ?? "";
    if (!text) {
      setError(t("Paste the JSON from Export first."));
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      setError(t("That isn't valid JSON."));
      return;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      setError(t("Expected a JSON object from Export."));
      return;
    }
    const carried = Object.fromEntries(Object.entries(raw).filter(([k]) => KNOWN.has(k) && !HOST_ONLY.has(k)));
    if (!Object.keys(carried).length) {
      setError(t("No Faro settings in that JSON."));
      return;
    }
    // Checked merged over the current values, so a partial export only touches what it carries.
    const parsed = faroSettings.schema.safeParse({ ...values, ...carried });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(t("Not imported: {where} {why}", { where: issue?.path.join(".") || "", why: issue?.message ?? "" }).trim());
      return;
    }
    const next = Object.fromEntries(Object.keys(carried).map((k) => [k, parsed.data[k as keyof FaroValues]])) as Partial<FaroValues>;
    const changed = Object.keys(next).filter((k) => JSON.stringify(next[k as keyof FaroValues]) !== JSON.stringify(values[k as keyof FaroValues]));
    if (!changed.length) {
      setError(null);
      toast.show(t("Nothing to change: these match."));
      return;
    }
    setError(null);
    setPending({ next, changed });
  };

  return (
    <SettingsSection title={t("Backup")}>
      <SettingsCard>
        <SettingsAction
          label={t("Export settings")}
          hint={t("Copies this host's Faro settings as JSON: routing, workhorses, pins, presets, schedules and snippets.")}
          actionLabel={t("Copy")}
          onPress={exportAll}
        />
        <SettingsInput
          label={t("Import settings")}
          hint={t("Paste an export. Only the settings it carries change.")}
          placeholder={t("Paste JSON")}
          initialValue=""
          error={error}
          ref={pasteRef}
          onChangeText={() => {
            if (error) setError(null);
            if (pending) setPending(null);
          }}
        />
        {pending ? (
          <>
            <SettingsAction
              label={t("Overwrite {n} settings?", { n: pending.changed.length })}
              hint={pending.changed.slice(0, 8).join(", ") + (pending.changed.length > 8 ? t(" and {n} more", { n: pending.changed.length - 8 }) : "")}
              actionLabel={t("Overwrite")}
              onPress={() => {
                patch(pending.next);
                setPending(null);
                pasteRef.current?.replaceText("");
                toast.show(t("Imported {n} settings.", { n: pending.changed.length }));
              }}
            />
            <SettingsAction label="" actionLabel={t("Cancel")} onPress={() => setPending(null)} />
          </>
        ) : (
          <SettingsAction label="" actionLabel={t("Check import")} onPress={check} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

/** Settings added in 1.7.0: workbench options, scheduled agents, the DOM bridge and spend. */
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, copyText, useToast, type SettingsInputHandle } from "@getpaseo/plugin/client/ui";
import { Fragment, useEffect, useRef, useState } from "react";
import { readSpend, runSchedule, type FaroValues } from "../shared/contracts";
import { bookmarklet } from "./bridge";

type Patch = (next: Partial<FaroValues>) => void;

const n = (v: number) => ({ label: String(v), value: String(v) });
const BUDGET_OPTIONS = [{ label: "Off", value: "0" }, ...[15, 25, 40, 60, 100].map((v) => ({ label: `${v} turns`, value: String(v) }))];
const DAY_SETS = [
  { label: "Weekdays", value: "1,2,3,4,5" },
  { label: "Every day", value: "0,1,2,3,4,5,6" },
  { label: "Weekends", value: "0,6" },
  { label: "Mondays", value: "1" },
  { label: "Fridays", value: "5" },
];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const KINDS = ["build", "debug", "review", "explore", "quick"] as const;

export function WorkbenchSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const hookRef = useRef<SettingsInputHandle>(null);
  const toast = useToast();
  return (
    <SettingsSection title="Workbench">
      <SettingsCard>
        <SettingsSwitch
          label="Verify subagent results"
          hint="Checks what a subagent says it did (its result block) against git and the project check before the lead reads it."
          value={values.verifyResults}
          onValueChange={(verifyResults) => patch({ verifyResults })}
        />
        <SettingsSelect
          label="Auto-Run retries"
          hint="New agents per plan task after the first one fails the check."
          value={String(values.autorunRetries)}
          options={[0, 1, 2, 3, 5].map(n)}
          onValueChange={(v) => patch({ autorunRetries: Number(v) })}
        />
        <SettingsSelect
          label="Watch until green"
          hint="CI fixes Faro sends before it gives up and pushes."
          value={String(values.prWatchMax)}
          options={[1, 2, 3, 5].map(n)}
          onValueChange={(v) => patch({ prWatchMax: Number(v) })}
        />
        <SettingsSelect
          label="Editor"
          hint="Open in editor, in the Overview panel."
          value={values.editor}
          options={[
            { label: "VS Code", value: "vscode" },
            { label: "Cursor", value: "cursor" },
            { label: "Windsurf", value: "windsurf" },
            { label: "Zed", value: "zed" },
            { label: "None", value: "none" },
          ]}
          onValueChange={(v) => patch({ editor: v as FaroValues["editor"] })}
        />
        <SettingsSwitch
          label="Before/after screenshots"
          hint="UI turns, when the repo's .faro/config.json has a preview url and capture command."
          value={values.visualChecks}
          onValueChange={(visualChecks) => patch({ visualChecks })}
        />
        <SettingsSelect
          label="Turn budget"
          hint="One push when an agent passes this many turns."
          value={String(values.turnBudget)}
          options={BUDGET_OPTIONS.some((o) => o.value === String(values.turnBudget)) ? BUDGET_OPTIONS : [...BUDGET_OPTIONS, n(values.turnBudget)]}
          onValueChange={(v) => patch({ turnBudget: Number(v) })}
        />
        <SettingsInput
          label="Webhook URL"
          hint="Gets a small JSON note on finishes, failed checks, council and arena results and quota limits. Discord webhooks work as they are."
          initialValue={values.webhookUrl}
          placeholder="https://…"
          ref={hookRef}
          onChangeText={() => undefined}
        />
        <SettingsAction
          label=""
          actionLabel="Save webhook"
          onPress={() => {
            const url = hookRef.current?.getText().trim() ?? "";
            if (url && !/^https?:\/\//.test(url)) {
              toast.error("The webhook must start with http:// or https://");
              return;
            }
            patch({ webhookUrl: url });
            toast.show(url ? "Webhook saved." : "Webhook off.");
          }}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function ScheduleSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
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
      toast.error("A schedule needs a project folder and a prompt.");
      return;
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      toast.error("Time as HH:MM, 24-hour.");
      return;
    }
    if (list.length >= 20) {
      toast.error("Up to 20 schedules.");
      return;
    }
    save([...list, { id: `s${Date.now().toString(36)}`, name: name.slice(0, 60) || prompt.slice(0, 40), cwd, prompt: prompt.slice(0, 4000), days: days.split(",").map(Number), time, kind, enabled: true }]);
    toast.show("Schedule added.");
  };
  return (
    <SettingsSection title="Schedules">
      <SettingsCard>
        <SettingsRow
          label="Recurring agents"
          hint={`Each run gets its own worktree and a workhorse. No change: archived quietly. Changes: checked, committed on its branch, listed in the digest. Never pushed. Times in ${values.timeZone || "this host's zone"}.`}
        />
        {list.map((s, i) => (
          <Fragment key={s.id}>
            <SettingsSwitch
              label={s.name || "Untitled"}
              hint={`${s.days.length === 7 ? "Every day" : s.days.map((d) => DAY_NAMES[d]).join(" ")} ${s.time} · ${s.kind} · ${s.cwd.split(/[\\/]/).pop()}`}
              value={s.enabled}
              onValueChange={(enabled) => save(list.map((x, j) => (j === i ? { ...x, enabled } : x)))}
            />
            <SettingsAction
              label=""
              actionLabel="Run now"
              onPress={() =>
                void run({ id: s.id })
                  .then((r) => toast.show(r.message))
                  .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
              }
            />
            <SettingsAction label="" actionLabel="Delete" onPress={() => save(list.filter((_, j) => j !== i))} />
          </Fragment>
        ))}
        <SettingsInput label="Name" initialValue="" placeholder="Nightly dependency check" ref={nameRef} onChangeText={() => undefined} />
        <SettingsInput label="Project folder" initialValue="" placeholder="/path/to/repo" ref={cwdRef} onChangeText={() => undefined} />
        <SettingsInput label="Prompt" initialValue="" placeholder="Update outdated dev dependencies if the check still passes." ref={promptRef} onChangeText={() => undefined} />
        <SettingsInput label="Time" initialValue="08:00" placeholder="HH:MM" ref={timeRef} onChangeText={() => undefined} />
        <SettingsSelect label="Days" value={days} options={DAY_SETS} onValueChange={setDays} />
        <SettingsSelect label="Kind" value={kind} options={KINDS.map((k) => ({ label: k, value: k }))} onValueChange={(v) => setKind(v as (typeof KINDS)[number])} />
        <SettingsAction label="" actionLabel="Add schedule" onPress={add} />
      </SettingsCard>
    </SettingsSection>
  );
}

export function DomBridgeSettings() {
  const toast = useToast();
  return (
    <SettingsSection title="DOM bridge">
      <SettingsCard>
        <SettingsAction
          label="Bookmarklet"
          hint="Copy it, add it as a bookmark's URL. On your running app: click it, click an element, write a note. Then Tools → Paste element in a chat, or paste in Home."
          actionLabel="Copy"
          onPress={() =>
            void copyText(bookmarklet())
              .then(() => toast.show("Bookmarklet copied. Make it a bookmark's URL."))
              .catch(() => toast.error("Copy failed"))
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function SpendRows() {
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
  if (!rows) return <SettingsRow label="Where turns went" hint="Reading…" />;
  if (!rows.length) return <SettingsRow label="Where turns went" hint="Nothing yet. Agent turns per project and flow show here." />;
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
          <SettingsRow key={project} label={project} hint={`${v.turns} turns · ${v.minutes} min · ${v.flows.slice(0, 5).join(", ")}`} />
        ))}
    </>
  );
}

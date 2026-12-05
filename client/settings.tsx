/**
 * Faro's settings, drawn with Paseo's own settings rows: the routing preset, a few switches, two
 * folders and the language, and a read-only list of the accounts Faro can route to. Everything else
 * keeps its default.
 */
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ScrollView, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { readAccounts, type AccountOut } from "../shared/account-contracts";
import type { Candidate } from "../shared/accounts";
import { faroSettings, type FaroValues } from "../shared/contracts";
import { ROUTE_PRESETS, type RoutePresetId } from "../shared/route-presets";
import { currentLang, setLang, t } from "./i18n";
import { T, type C } from "./kit";
import { tnum } from "./thread-ui";

const PRESET_LABEL: Record<RoutePresetId, { en: string; es: string }> = {
  "all-subs": { en: "Every subscription (recommended)", es: "Todas mis suscripciones (recomendado)" },
  balanced: { en: "Balanced multi-vendor", es: "Equilibrado multi-proveedor" },
  "neon-opus": { en: "Gemini Neon + Opus", es: "Gemini Neon + Opus" },
  "save-claude": { en: "Save Claude quota", es: "Ahorrar cuota de Claude" },
  "no-claude-delegates": { en: "Claude lead only", es: "Claude solo como líder" },
  "quality-first": { en: "Max quality", es: "Máxima calidad" },
  "go-fast": { en: "OpenCode Go & fast", es: "OpenCode Go y rápido" },
};

/**
 * The presets the menu offers (2.0): the rest overlap these. A preset you already run stays listed under its
 * own name, and every preset still works when set in the file.
 */
const SHOWN_PRESETS: ReadonlySet<RoutePresetId> = new Set<RoutePresetId>(["all-subs", "neon-opus", "save-claude", "quality-first"]);

/**
 * The preset whose routing these values match exactly, or "custom". Hand-off and automatic checks count
 * too: two presets can route alike and differ only there. (The spend policy has its own control and the
 * OpenCode scope no control, so neither decides.)
 */
function presetOf(v: FaroValues): RoutePresetId | "custom" {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const p of ROUTE_PRESETS) {
    const patch = p.patch;
    if (
      same(v.routeStrategy, patch.routeStrategy) &&
      same(v.routeWorkhorses, patch.routeWorkhorses) &&
      same(v.routeOverrides, patch.routeOverrides) &&
      same(v.routeBlocked, patch.routeBlocked) &&
      same(v.routeReserve, patch.routeReserve) &&
      same(v.autoHandoff, patch.autoHandoff) &&
      same(v.autoChecks, patch.autoChecks)
    )
      return p.id;
  }
  return "custom";
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const c = theme.colors;
  const settings = useSettings(faroSettings);
  const [lang, setLangState] = useState<"auto" | "en" | "es">(() => {
    try {
      const v = (globalThis as { localStorage?: Storage }).localStorage?.getItem("faro.lang");
      return v === "en" || v === "es" ? v : "auto";
    } catch {
      return "auto";
    }
  });
  // Typed fields save after a pause, not on every key: one write, one revision.
  const typing = useRef<{ timer: ReturnType<typeof setTimeout> | null; patch: Partial<FaroValues> | null }>({ timer: null, patch: null });
  // What a flush reads: the values and revision of the latest render, not of the one where a key was typed
  // (a switch flipped in the pause has moved both on, and a write with the old ones would undo it or be refused).
  const latest = useRef(settings);
  latest.current = settings;
  const flush = useRef((last: boolean) => {
    const p = typing.current;
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
    const s = latest.current;
    if (!p.patch || s.status !== "ready") return;
    // A write still in flight would leave this one on a revision that is about to be old: wait for it.
    if (s.saving && !last) {
      p.timer = setTimeout(() => flush(false), 250);
      return;
    }
    const patch = p.patch;
    p.patch = null;
    void s.save({ ...s.values, ...patch }, s.revision);
  }).current;
  useEffect(() => () => flush(true), []);
  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 24 }}>
        <T c={c} muted>
          {settings.status === "loading" ? "…" : settings.error}
        </T>
      </View>
    );
  }
  const v = settings.values;
  const save = (patch: Partial<FaroValues>) => void settings.save({ ...v, ...patch }, settings.revision);
  const saveSoon = (patch: Partial<FaroValues>) => {
    const p = typing.current;
    if (p.timer) clearTimeout(p.timer);
    p.patch = { ...p.patch, ...patch };
    p.timer = setTimeout(() => flush(false), 500);
  };
  const es = currentLang() === "es";
  const preset = presetOf(v);
  const presetOptions = [
    ...ROUTE_PRESETS.filter((p) => SHOWN_PRESETS.has(p.id) || p.id === preset).map((p) => ({ value: p.id as string, label: es ? PRESET_LABEL[p.id].es : PRESET_LABEL[p.id].en })),
    ...(preset === "custom" ? [{ value: "custom", label: es ? "Personalizado" : "Custom" }] : []),
  ];
  const presetHint = ROUTE_PRESETS.find((p) => p.id === preset)?.hint;
  const saveError = settings.saveError;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      {saveError ? (
        <T c={c} size="small" color={c.statusDanger} selectable style={{ paddingHorizontal: 16, paddingTop: 12 }}>
          {t("Couldn't save: {error}", { error: saveError })}
        </T>
      ) : null}
      <SettingsSection title={t("Routing")} info={t("Faro routes across every subscription you have, free models first for small work.")}>
        <SettingsSelect
          label={t("Routing preset")}
          hint={presetHint ? t(presetHint) : undefined}
          value={preset}
          options={presetOptions}
          onValueChange={(id) => {
            const p = ROUTE_PRESETS.find((x) => x.id === id);
            // A preset is about who builds and reviews; how much to spend on OpenCode stays what you set.
            if (p) save({ ...(p.patch as Partial<FaroValues>), routeSpend: v.routeSpend });
          }}
        />
        <SettingsSelect
          label={t("Spend on OpenCode")}
          value={v.routeSpend}
          options={[
            { value: "free", label: t("Free models only") },
            { value: "cheap", label: t("Free and cheap") },
            // Shown even when nobody picks it: a value set in the file has to read back as itself, not as "cheap".
            { value: "any", label: t("Any model (billed per use)") },
          ]}
          onValueChange={(x) => save({ routeSpend: x as FaroValues["routeSpend"] })}
        />
      </SettingsSection>

      {/* What happens when a plan or a vendor stops answering: three rules that used to live only in the file. */}
      <SettingsSection title={t("When a plan runs out")}>
        <SettingsSelect
          label={t("Hand off to another vendor")}
          hint={t("Without waiting for a click or the reset.")}
          value={v.autoHandoff}
          options={[
            { value: "off", label: t("Never on its own") },
            { value: "subagents", label: t("Only threads Faro delegated") },
            { value: "all", label: t("Every thread") },
          ]}
          onValueChange={(x) => save({ autoHandoff: x as FaroValues["autoHandoff"] })}
        />
        <SettingsSelect
          label={t("When a vendor is down")}
          hint={t("A retry sends \"continue\" to the agent.")}
          value={v.outage}
          options={[
            { value: "off", label: t("Show a card") },
            { value: "retry", label: t("Wait and retry") },
            { value: "handoff", label: t("Hand off at once") },
          ]}
          onValueChange={(x) => save({ outage: x as FaroValues["outage"] })}
        />
        <SettingsSelect
          label={t("Paid credits")}
          value={v.paidCredits}
          options={[
            { value: "ask", label: t("Ask on the card first") },
            { value: "never", label: t("Never offer them") },
            { value: "allowed", label: t("Allowed as a last resort") },
          ]}
          onValueChange={(x) => save({ paidCredits: x as FaroValues["paidCredits"] })}
        />
      </SettingsSection>

      <SettingsSection title={t("Behaviour")}>
        <SettingsSwitch label={t("Run without asking (bypass permissions)")} value={v.bypassByDefault} onValueChange={(x) => save({ bypassByDefault: x })} />
        <SettingsSwitch label={t("Archive finished threads automatically")} value={v.autoArchive} onValueChange={(x) => save({ autoArchive: x })} />
        <SettingsSwitch label={t("Resume after a quota limit resets")} value={v.autoResume} onValueChange={(x) => save({ autoResume: x })} />
        <SettingsSwitch label={t("Checkpoint every turn (rewind)")} value={v.guardTurns} onValueChange={(x) => save({ guardTurns: x })} />
        <SettingsSwitch label={t("Safety holds on risky commands")} value={v.safetyHolds} onValueChange={(x) => save({ safetyHolds: x })} />
      </SettingsSection>

      <SettingsSection title={t("Notifications")}>
        <SettingsSwitch label={t("Push when an agent needs you")} value={v.notifyNeedsYou} onValueChange={(x) => save({ notifyNeedsYou: x })} />
        <SettingsSwitch label={t("Push when an agent finishes")} value={v.notifyDone} onValueChange={(x) => save({ notifyDone: x })} />
      </SettingsSection>

      <AccountsSection c={c} />

      <SettingsSection title={t("Advanced")}>
        <SettingsInput label={t("Projects folder")} hint={t("Where new and cloned projects go. Empty: ~/Work.")} initialValue={v.projectsDir} placeholder="~/Work" onChangeText={(x) => saveSoon({ projectsDir: x })} />
        <SettingsSelect
          label={t("Language")}
          value={lang}
          options={[
            { value: "auto", label: t("Follow the app") },
            { value: "es", label: "Español" },
            { value: "en", label: "English" },
          ]}
          onValueChange={(x) => {
            setLangState(x as "auto" | "en" | "es");
            setLang(x === "auto" ? null : (x as "en" | "es"));
          }}
        />
      </SettingsSection>
    </ScrollView>
  );
}

// ── Accounts (read-only) ──────────────────────────────────────────────────────────────────────

type Accounts = { accounts: AccountOut[]; candidates: Candidate[] };

/** The share left as "62% left", else why there is none. */
function leftOf(a: Pick<AccountOut, "left" | "problem" | "present" | "out">): string {
  if (!a.present) return t("Not on this host");
  if (a.problem) return a.problem;
  return a.left == null ? "" : t("{pct}% left", { pct: Math.round(a.left * 100) });
}

/**
 * The logins Faro can hand a thread to when a plan runs out: the accounts you named and, below them,
 * providers that look like a second login of one plan. Read from Faro's own accounts call; nothing here
 * changes it, and a daemon that cannot answer simply leaves the section out.
 */
function AccountsSection({ c }: { c: C }) {
  const read = useRpc(readAccounts);
  const readRef = useRef(read);
  readRef.current = read;
  const [data, setData] = useState<Accounts | "loading" | "error">("loading");
  useEffect(() => {
    let alive = true;
    readRef.current({})
      .then((r) => alive && setData({ accounts: r.accounts, candidates: r.candidates }))
      .catch(() => alive && setData("error"));
    return () => {
      alive = false;
    };
  }, []);
  if (data === "error") return null;
  const accounts = data === "loading" ? [] : data.accounts;
  const candidates = data === "loading" ? [] : data.candidates;
  return (
    <SettingsSection title={t("Accounts")} info={t("The logins Faro can hand a thread to when a plan runs out.")}>
      {data === "loading" ? <SettingsRow label="…" /> : null}
      {accounts.map((a) => (
        <SettingsRow
          key={a.provider}
          label={a.title}
          hint={[a.plan, a.label !== a.title ? a.label : null, a.window, a.inUse ? t("{count} working", { count: a.inUse }) : null].filter(Boolean).join("  ·  ")}
        >
          <T c={c} size="small" muted style={tnum}>
            {leftOf(a)}
          </T>
        </SettingsRow>
      ))}
      {candidates.map((p) => (
        <SettingsRow key={p.provider} label={p.label} hint={[p.plan, t("Not named yet")].filter(Boolean).join("  ·  ")}>
          <T c={c} size="small" muted style={tnum}>
            {p.left == null ? "" : t("{pct}% left", { pct: Math.round(p.left * 100) })}
          </T>
        </SettingsRow>
      ))}
      {data !== "loading" && !accounts.length && !candidates.length ? <SettingsRow label={t("No other accounts named")} hint={t("Faro routes to each provider on this host.")} /> : null}
    </SettingsSection>
  );
}

/**
 * Settings → Routing → Accounts and credits: what happens when a thread runs out and you have another
 * login of the same vendor, how paid credits are treated, and which providers on this host are your
 * accounts. Names and provider ids only: Faro never reads or stores a key, token or login.
 */
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { Fragment } from "react";
import type { FaroValues } from "../shared/contracts";
import { cleanAccounts, type AccountKind } from "../shared/accounts";
import { accountText, useAccounts } from "./accounts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

/** Names offered for an account, kept as they are in every language (the proto's "Work" and "Personal"). An empty one means "the provider's own name". */
const NAMES = ["Personal", "Work", "Team", "Backup", "API credits"] as const;

export function AccountsSettings({ values, patch, hostId }: { values: FaroValues; patch: Patch; hostId: string }) {
  const t = useT();
  const live = useAccounts(hostId);
  const defs = cleanAccounts(values.accounts);
  const rows = live.data?.accounts ?? [];
  const candidates = live.data?.candidates ?? [];
  const now = Date.now();
  const setAt = (provider: string, change: { name?: string; kind?: AccountKind }) => patch({ accounts: defs.map((d) => (d.provider === provider ? { ...d, ...change } : d)) });
  const nameOptions = (current: string) => [{ label: t("The provider's name"), value: "" }, ...[...NAMES, ...(current && !(NAMES as readonly string[]).includes(current) ? [current] : [])].map((n) => ({ label: n, value: n }))];
  return (
    <>
      <SettingsSection title={t("Accounts and credits")}>
        <SettingsCard>
          <SettingsSelect
            label={t("Other accounts first")}
            hint={t("When a thread runs out and another login of the same vendor has quota: offer it on the card, move on its own, or never. Same model; council seats and pinned threads never move on their own.")}
            value={values.otherAccounts}
            options={[
              { label: t("Ask me"), value: "ask" },
              { label: t("On their own"), value: "own" },
              { label: t("Never"), value: "never" },
            ]}
            onValueChange={(v) => patch({ otherAccounts: v as FaroValues["otherAccounts"] })}
          />
          <SettingsSelect
            label={t("Paid credits")}
            hint={t("Faro never spends money without asking first. Allowed lets a thread continue on credits on its own only as a last resort, and only with the unattended hand-off on.")}
            value={values.paidCredits}
            options={[
              { label: t("Ask first"), value: "ask" },
              { label: t("Never"), value: "never" },
              { label: t("Allowed"), value: "allowed" },
            ]}
            onValueChange={(v) => patch({ paidCredits: v as FaroValues["paidCredits"] })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Your accounts")}>
        <SettingsCard>
          {defs.map((d) => {
            const row = rows.find((r) => r.provider === d.provider);
            return (
              <Fragment key={d.provider}>
                <SettingsSelect
                  label={row ? `${row.label} · ${accountText(t, row, now)}` : d.provider}
                  hint={row && !row.present ? t("This provider is not on this host right now.") : undefined}
                  value={d.name}
                  options={nameOptions(d.name)}
                  onValueChange={(name) => setAt(d.provider, { name })}
                />
                <SettingsSelect
                  label={t("Draws on")}
                  value={d.kind}
                  options={[
                    { label: t("A plan"), value: "plan" },
                    { label: t("Paid credits"), value: "credits" },
                  ]}
                  onValueChange={(kind) => setAt(d.provider, { kind: kind as AccountKind })}
                />
                <SettingsAction label={t("Stop using this as an account")} actionLabel={t("Remove")} onPress={() => patch({ accounts: defs.filter((x) => x.provider !== d.provider) })} />
              </Fragment>
            );
          })}
          {candidates.map((cand) => (
            <SettingsAction
              key={cand.provider}
              label={`${cand.label}${cand.left != null ? ` · ${t("{pct}% left", { pct: Math.round(cand.left * 100) })}` : ""}`}
              hint={t("Shares the {plan} plan with another provider on this host.", { plan: cand.family })}
              actionLabel={t("Use as an account")}
              onPress={() => patch({ accounts: [...defs, { provider: cand.provider, name: "", kind: "plan" as const }] })}
            />
          ))}
          {!defs.length && !candidates.length ? (
            <SettingsRow label={t("No other logins found")} hint={t("Faro sees one login per vendor on this host. Add another as a Paseo provider (say claude-work, with its own config folder) and it shows here. Faro only reads the names and usage Paseo reports, never a key.")} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

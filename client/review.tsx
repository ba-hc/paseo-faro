/**
 * What the Changes tab adds to a review (Faro 1.12): hard checks read from the diff with no model
 * (a skipped test holds the merge until you decide), and, below, the pieces of a guided review.
 * Faro 1.13 adds the safety checks to the same list: a secret, hidden characters or a lookalike
 * package hold the merge the same way, a new dependency or a changed instruction file is flagged
 * (amber), and the files that usually change together are named. Faro 1.17 adds data at risk: a
 * migration or schema change that drops, truncates or rewrites data holds the merge the same way.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { hardChecksRpc, keepSkipped, type hardChecksOut } from "../shared/review-contracts";
import { agentFilesScan, registryCheck, safetyKeep } from "../shared/safety-contracts";
import { AGENT_LABEL, HIDDEN_LABEL, SECRET_LABEL, keyKind } from "../shared/safety";
import { DATA_WORDS, RESET_WHERE, isDataKey } from "../shared/data";
import { useT, type Translate } from "./i18n";
import type { HeldCounts } from "../shared/hardchecks";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, InlineInput, Label, Loading, Tag, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * "Held: 1 secret · 1 skipped test", in the reader's language: what Merge says while something
 * holds it. A skipped test, and (unless Settings turned them off) a secret, hidden characters, a
 * lookalike package or a data risk nobody kept. The PR panel uses it in place of its skipped-test-only label.
 */
export function heldLabel(t: Translate, c: Partial<HeldCounts>): string {
  const parts = [
    c.secrets ? (c.secrets === 1 ? t("1 secret") : t("{n} secrets", { n: c.secrets })) : "",
    c.hidden ? (c.hidden === 1 ? t("1 line with hidden characters") : t("{n} lines with hidden characters", { n: c.hidden })) : "",
    c.deps ? (c.deps === 1 ? t("1 lookalike package") : t("{n} lookalike packages", { n: c.deps })) : "",
    c.data ? (c.data === 1 ? t("1 data risk") : t("{n} data risks", { n: c.data })) : "",
    c.skipped ? (c.skipped === 1 ? t("1 skipped test") : t("{n} skipped tests", { n: c.skipped })) : "",
  ].filter(Boolean);
  return t("Held: {what}", { what: parts.join(" · ") });
}

export type HardChecks = z.output<typeof hardChecksOut>;

type Secret = NonNullable<HardChecks["secrets"]>[number];
type Hidden = NonNullable<HardChecks["hidden"]>[number];
type Dep = NonNullable<HardChecks["deps"]>[number];
type DataRisk = NonNullable<HardChecks["data"]>[number];
type RegistryOut = z.output<typeof registryCheck.output>;
type ScanOut = z.output<typeof agentFilesScan.output>;

// ── One row ────────────────────────────────────────────────────────────────────────────────────

/** `note` is information, not a problem: the files that usually change together. */
type Tone = "ok" | "warn" | "hold" | "note";

/** A check's row: a mark, the finding in words, and what to do about it. Green rows are quiet. */
function HardRow({ c, tone, icon, title, detail, hold, actions, children }: { c: Colors; tone: Tone; icon: string; title: string; detail?: ReactNode; hold?: string; actions?: ReactNode; children?: ReactNode }) {
  const ink = tone === "ok" ? c.statusSuccess : tone === "hold" ? c.statusDanger : tone === "note" ? c.foregroundMuted : c.statusWarning;
  const quiet = tone === "ok";
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: quiet ? 5 : 9, paddingHorizontal: quiet ? 2 : 11, borderRadius: R.control, backgroundColor: quiet ? "transparent" : soft(c, ink) }}>
      <View style={{ paddingTop: 1 }}>
        <Icon name={icon} size={15} color={ink} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ color: quiet ? c.foregroundMuted : c.foreground, fontSize: T.small, fontWeight: quiet ? "400" : "600", lineHeight: 18, fontFamily: SANS }}>{title}</Text>
        {detail}
        {hold ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon name="CirclePause" size={12} color={c.statusDanger} />
            <Text style={{ color: c.statusDanger, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{hold}</Text>
          </View>
        ) : null}
        {children}
        {actions ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4 }}>{actions}</View> : null}
      </View>
    </View>
  );
}

const Mono = ({ c, children }: { c: Colors; children: string }) => (
  <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
    {children}
  </Text>
);

const Muted = ({ c, children, tone }: { c: Colors; children: ReactNode; tone?: string }) => (
  <Text style={{ color: tone ?? c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{children}</Text>
);

// ── Hard checks ────────────────────────────────────────────────────────────────────────────────

/** How many skipped tests (and findings) show before the rest fold under "Show all". */
const SKIPS_SHOWN = 3;
const NOTES_SHOWN = 3;

export function HardChecksSection({
  c,
  cwd,
  hostId,
  leadId,
  onAsk,
  onShowSteps,
}: {
  c: Colors;
  cwd: string;
  hostId: string;
  leadId: string | null;
  /** Sends a message to the lead (steered in), and says what it did. */
  onAsk: (text: string, done: string) => Promise<void>;
  /** Opens the thread, where the steps are. */
  onShowSteps: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(hardChecksRpc);
  const keep = useRpc(keepSkipped);
  const keepFinding = useRpc(safetyKeep);
  const lookup = useRpc(registryCheck);
  const scanFiles = useRpc(agentFilesScan);
  const [keeping, setKeeping] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [allSkips, setAllSkips] = useState(false);
  const [allDeps, setAllDeps] = useState(false);
  const [allData, setAllData] = useState(false);
  /** The registry's answer per package, kept while the panel is open: it is a tap, not a poll. */
  const [registry, setRegistry] = useState<Record<string, RegistryOut | "busy">>({});
  const [scan, setScan] = useState<ScanOut | "busy" | null>(null);
  const q = useQuery({
    queryKey: ["faro-hard", hostId, cwd, leadId ?? ""],
    queryFn: () => read({ cwd, agentId: leadId }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    refetchInterval: 30_000,
    retry: false,
  });
  const h = q.data;
  if (!h) return q.isLoading ? <Loading c={c} /> : null;
  if (h.files === 0) return null;

  const open = h.skipped.filter((s) => !s.kept);
  const weak = h.tests.deletedFiles.length + h.tests.removedAssertions + h.tests.removedTests + h.tests.loosened.length;
  const lines = (list: ReadonlyArray<{ path: string; line: number; text: string }>) => list.slice(0, 3).map((x) => `${x.path}:${x.line}  ${x.text}`).join("\n");

  // 1.13: what holds the merge besides a skipped test, unless Settings → Safety turned the holds off.
  const holds = h.safetyHolds !== false;
  const secrets = h.secrets ?? [];
  const hidden = h.hidden ?? [];
  const deps = h.deps ?? [];
  const agentFiles = h.agentFiles ?? [];
  const together = (h.coChange ?? []).slice(0, 6);
  const openSecrets = secrets.filter((s) => !s.kept);
  const openHidden = hidden.filter((s) => !s.kept);
  const lookalikes = deps.filter((d) => d.lookalike && !d.kept);
  const odd = deps.filter((d) => d.lookalike || d.notInLock || d.installScript || d.unpinned);
  const calm = deps.filter((d) => !odd.includes(d));
  const depsShown = allDeps ? deps : [...odd, ...calm].slice(0, SKIPS_SHOWN + 1);
  // 1.17: data at risk. Undecided ones, those that hold first; a `warn` one is a note and holds nothing.
  const dataHolds = h.dataHolds !== false;
  const data = h.data ?? [];
  const openData = data.filter((d) => !d.kept).sort((a, b) => Number(b.severity === "holds") - Number(a.severity === "holds"));
  const dataShown = allData ? openData : openData.slice(0, SKIPS_SHOWN + 2);

  /** Everything you decided to keep, of every kind, with the reason that went to the PR. */
  const decided: Array<{ key: string; icon: string; title: string; where: string; reason: string }> = [
    ...h.skipped.filter((s) => !!s.kept).map((s) => ({ key: s.key, icon: "CircleMinus", title: t("Kept skipped, on purpose"), where: `${s.path}:${s.line}  ${s.text}`, reason: s.kept?.reason ?? "" })),
    ...secrets.filter((s) => !!s.kept).map((s) => ({ key: s.key, icon: "KeyRound", title: t("A secret kept, on purpose"), where: `${s.path}:${s.line}  ${s.masked}`, reason: s.kept?.reason ?? "" })),
    ...hidden.filter((s) => !!s.kept).map((s) => ({ key: s.key, icon: "EyeOff", title: t("Hidden characters kept, on purpose"), where: `${s.path}:${s.line}  ${s.shown}`, reason: s.kept?.reason ?? "" })),
    ...deps.filter((d) => !!d.kept).map((d) => ({ key: d.key, icon: "Package", title: t("A package kept, on purpose"), where: `${d.name}  ${d.manifest}`, reason: d.kept?.reason ?? "" })),
    ...data.filter((d) => !!d.kept).map((d) => ({ key: d.key, icon: "Database", title: t("A data risk kept, on purpose"), where: `${d.path}:${d.line}  ${d.text}`, reason: d.kept?.reason ?? "" })),
  ];

  const decide = async (key: string, undo: boolean) => {
    if (busy) return;
    setBusy(key);
    try {
      const args = { cwd, agentId: leadId, key, ...(undo ? { undo: true } : { reason }) };
      // A skipped test keeps its own RPC from 1.12; the other findings, data at risk among them, have theirs.
      const r = keyKind(key) === "skip" && !isDataKey(key) ? await keep(args) : await keepFinding(args);
      toast.show(r.message);
      setKeeping(null);
      setReason("");
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const ask = (text: string, done: string) =>
    void (async () => {
      if (busy) return;
      setBusy("ask");
      try {
        await onAsk(text, done);
      } catch (e) {
        toast.error(errText(e));
      } finally {
        setBusy(null);
      }
    })();
  /** One tap on npm's public registry for one package. It sends the name off the machine, so it only runs from here. */
  const checkRegistry = async (d: Dep) => {
    if (registry[d.key] === "busy") return;
    setRegistry((r) => ({ ...r, [d.key]: "busy" }));
    try {
      // An npm alias installs another package: that is the one to ask about.
      const answer = await lookup({ cwd, name: d.real ?? d.name, eco: d.eco });
      setRegistry((r) => ({ ...r, [d.key]: answer }));
    } catch (e) {
      setRegistry((r) => {
        const { [d.key]: _gone, ...rest } = r;
        return rest;
      });
      toast.error(errText(e));
    }
  };
  const scanAgents = async () => {
    if (scan === "busy") return;
    setScan("busy");
    try {
      setScan(await scanFiles({ cwd }));
    } catch (e) {
      setScan(null);
      toast.error(errText(e));
    }
  };

  const keepButton = (key: string, on = holds) =>
    on ? <Button c={c} size="xs" variant="ghost" label={t("Keep…")} disabled={!!busy} onPress={() => (setKeeping(key), setReason(""))} /> : null;
  const keepForm = (key: string, placeholder: string, submit: string) =>
    keeping === key ? (
      <View style={{ gap: 4, marginTop: 4 }}>
        <InlineInput
          c={c}
          value={reason}
          onChange={setReason}
          onSubmit={() => void decide(key, false)}
          onCancel={() => (setKeeping(null), setReason(""))}
          placeholder={placeholder}
          submitLabel={submit}
          submitIcon="Check"
          busy={busy === key}
          maxWidth={520}
        />
      </View>
    ) : null;
  const decidingHold = t("Holds the merge until you decide");

  const skipRow = (s: HardChecks["skipped"][number]) => (
    <HardRow
      key={s.key}
      c={c}
      tone="hold"
      icon="OctagonAlert"
      title={s.kind === "only" ? t("A test was focused with .only") : t("A test was skipped")}
      detail={<Mono c={c}>{`${s.path}:${s.line}  ${s.text}`}</Mono>}
      hold={decidingHold}
      actions={
        keeping === s.key ? null : (
          <>
            {leadId ? (
              <Button
                c={c}
                size="xs"
                variant="primary"
                icon="Wrench"
                label={t("Unskip and fix")}
                busy={busy === "ask"}
                disabled={!!busy}
                onPress={() => ask(`Unskip the test at ${s.path}:${s.line} (\`${s.text.slice(0, 100)}\`) and fix whatever makes it fail. Don't delete it and don't loosen it.`, t("Asked to unskip it"))}
              />
            ) : null}
            <Button c={c} size="xs" variant="ghost" label={t("Keep it skipped…")} disabled={!!busy} onPress={() => (setKeeping(s.key), setReason(""))} />
          </>
        )
      }
    >
      {keepForm(s.key, t("Why keep it skipped? It goes in the PR."), t("Keep skipped"))}
    </HardRow>
  );

  const secretRow = (s: Secret) => {
    const kind = t(SECRET_LABEL[s.kind as keyof typeof SECRET_LABEL] ?? "a secret");
    return (
      <HardRow
        key={s.key}
        c={c}
        tone={holds ? "hold" : "warn"}
        icon="KeyRound"
        title={t("Looks like {kind}", { kind })}
        detail={<Mono c={c}>{`${s.path}:${s.line}  ${s.masked}`}</Mono>}
        hold={holds ? decidingHold : undefined}
        actions={
          keeping === s.key ? null : (
            <>
              {leadId ? (
                <Button
                  c={c}
                  size="xs"
                  variant="primary"
                  icon="Wrench"
                  label={t("Remove it")}
                  busy={busy === "ask"}
                  disabled={!!busy}
                  onPress={() =>
                    ask(
                      `The branch adds what looks like ${SECRET_LABEL[s.kind as keyof typeof SECRET_LABEL] ?? "a secret"} at ${s.path}:${s.line}. Take it out of the code and read it from the environment instead, and don't print it. If it was ever real, say so: it needs rotating, and it stays in git history.`,
                      t("Asked to remove it"),
                    )
                  }
                />
              ) : null}
              {keepButton(s.key)}
            </>
          )
        }
      >
        {s.inTest ? <Muted c={c}>{t("It is in a test file: a real key there is still leaked.")}</Muted> : null}
        {keepForm(s.key, t("Why keep it? It goes in the PR."), t("Keep it"))}
      </HardRow>
    );
  };

  const hiddenRow = (s: Hidden) => (
    <HardRow
      key={s.key}
      c={c}
      tone={holds ? "hold" : "warn"}
      icon="EyeOff"
      title={t("Hidden characters in the added text")}
      detail={<Mono c={c}>{`${s.path}:${s.line}  ${s.shown}`}</Mono>}
      hold={holds ? decidingHold : undefined}
      actions={
        keeping === s.key ? null : (
          <>
            {leadId ? (
              <Button
                c={c}
                size="xs"
                variant="primary"
                icon="Wrench"
                label={t("Remove them")}
                busy={busy === "ask"}
                disabled={!!busy}
                onPress={() =>
                  ask(
                    `The branch adds hidden characters (${s.chars.join(", ")}) at ${s.path}:${s.line}. They hide text from a reader and can carry instructions an agent will follow. Remove them, and say where they came from.`,
                    t("Asked to remove them"),
                  )
                }
              />
            ) : null}
            {keepButton(s.key)}
          </>
        )
      }
    >
      <Muted c={c}>{s.kinds.map((k) => t(HIDDEN_LABEL[k as keyof typeof HIDDEN_LABEL] ?? "a hidden character")).join(" · ")}</Muted>
      {keepForm(s.key, t("Why keep them? It goes in the PR."), t("Keep them"))}
    </HardRow>
  );

  /** What the agent is asked to do about a data risk: take it out, or make it lose nothing. */
  const dataAsk = (d: DataRisk): string => {
    const at = `${d.path}:${d.line} (\`${d.text.replace(/`/g, "'")}\`)`;
    return d.kind === "reset"
      ? `The branch adds a command that wipes a database at ${at}. Take it out of the file, or make it run only against a throwaway database, and say which one it targets.`
      : `The branch adds a change that puts data at risk at ${at}: ${d.why}. Take it out, or change it so no data is lost: add the new column or table first, copy the data across, and drop the old one in a later change once nothing reads it. If it has to stay, say why.`;
  };

  const dataRow = (d: DataRisk) => {
    const heldNow = d.severity === "holds" && dataHolds;
    return (
      <HardRow
        key={d.key}
        c={c}
        tone={heldNow ? "hold" : "warn"}
        icon="Database"
        title={t(DATA_WORDS[d.kind], { target: d.target })}
        detail={<Mono c={c}>{`${d.path}:${d.line}  ${d.text}`}</Mono>}
        hold={heldNow ? decidingHold : undefined}
        actions={
          keeping === d.key ? null : (
            <>
              {leadId ? (
                <Button c={c} size="xs" variant="primary" icon="Wrench" label={t("Remove it")} busy={busy === "ask"} disabled={!!busy} onPress={() => ask(dataAsk(d), t("Asked to remove it"))} />
              ) : null}
              {d.severity === "holds" ? keepButton(d.key, dataHolds) : null}
            </>
          )
        }
      >
        {d.kind === "reset" ? <Muted c={c}>{t(RESET_WHERE[d.severity])}</Muted> : null}
        {keepForm(d.key, t("Why keep it? It goes in the PR."), t("Keep it"))}
      </HardRow>
    );
  };

  /** What the registry said, in words: it only exists once you tapped. */
  const registryLine = (r: RegistryOut): ReactNode => {
    if (!r.checked || (r.exists === null && !r.created)) return <Muted c={c}>{t(r.message)}</Muted>;
    if (r.exists === false) return <Muted c={c} tone={c.statusDanger}>{t("Not on the npm registry: it may not exist.")}</Muted>;
    const date = r.created ? r.created.slice(0, 10) : "?";
    return (
      <View style={{ gap: 1 }}>
        <Muted c={c} tone={r.fresh ? c.statusWarning : undefined}>
          {r.fresh ? t("On npm since {date}: new on the registry.", { date }) : t("On npm since {date}.", { date })}
        </Muted>
        <Muted c={c}>{r.repository ? t("Repository: {url}", { url: r.repository }) : t("No repository listed.")}</Muted>
      </View>
    );
  };

  const depLine = (d: Dep) => {
    const res = registry[d.key];
    const source = d.unpinned === "git" ? t("From a git URL") : d.unpinned === "tarball" ? t("From a tarball URL") : d.unpinned === "path" ? t("From a local path") : null;
    return (
      <View key={d.key} style={{ gap: 4, paddingTop: 4 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text selectable style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: MONO }}>
            {d.name}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>
            {`${d.section}${d.spec ? `  ${d.spec.slice(0, 40)}` : ""}`}
          </Text>
          {d.lookalike ? <Tag c={c} tone={c.statusDanger} label={t("Looks like {name}", { name: d.lookalike })} /> : null}
          {d.notInLock ? <Tag c={c} tone={c.statusWarning} label={t("Not in the lockfile")} /> : null}
          {d.installScript ? <Tag c={c} tone={c.statusWarning} label={t("Install script")} /> : null}
          {source ? <Tag c={c} tone={c.statusWarning} label={source} /> : null}
        </View>
        {keeping === d.key ? null : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {d.eco === "npm" ? (
              <Button c={c} size="xs" variant="secondary" icon="Search" label={t("Check the registry")} busy={res === "busy"} disabled={!!busy || res === "busy"} onPress={() => void checkRegistry(d)} />
            ) : (
              <Muted c={c}>{t("The registry check covers npm only.")}</Muted>
            )}
            {d.lookalike && !d.kept ? keepButton(d.key) : null}
          </View>
        )}
        {res && res !== "busy" ? registryLine(res) : null}
        {keepForm(d.key, t("Why keep it? It goes in the PR."), t("Keep it"))}
      </View>
    );
  };

  /** A note of an instruction file: where (the path too, in a list that mixes files), what kind, what it says. */
  const noteLine = (n: { line: number; kind: string; text: string }, path?: string) =>
    `${path ? `${path}${n.line > 0 ? `:${n.line}` : ""}  ` : n.line > 0 ? `${n.line}  ` : ""}${t(AGENT_LABEL[n.kind as keyof typeof AGENT_LABEL] ?? "Hidden characters")}: ${n.text}`;

  return (
    <View style={{ gap: 6 }}>
      <Label c={c} small trailing={<Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{t("no model, read from the diff")}</Text>}>
        {t("Hard checks")}
      </Label>
      <View style={{ gap: 3 }}>
        {open.length === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={h.skipped.length ? t("No test is skipped without a decision") : t("No test skipped or focused")} />
        ) : (
          <>
            {(allSkips ? open : open.slice(0, SKIPS_SHOWN)).map(skipRow)}
            {open.length > SKIPS_SHOWN ? (
              <Button c={c} size="xs" variant="ghost" label={allSkips ? t("Show fewer") : t("Show all ({n})", { n: open.length })} onPress={() => setAllSkips((v) => !v)} />
            ) : null}
          </>
        )}

        {openSecrets.length === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={secrets.length ? t("No secret without a decision") : t("No secret in the added lines")} />
        ) : (
          openSecrets.slice(0, SKIPS_SHOWN + 2).map(secretRow)
        )}

        {openHidden.length === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={hidden.length ? t("No hidden characters without a decision") : t("No hidden characters in the added lines")} />
        ) : (
          openHidden.slice(0, SKIPS_SHOWN + 2).map(hiddenRow)
        )}

        {deps.length === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={t("No new dependency")} />
        ) : (
          <HardRow
            c={c}
            tone={lookalikes.length && holds ? "hold" : odd.length ? "warn" : "ok"}
            icon="Package"
            title={deps.length === 1 ? t("1 new dependency") : t("{n} new dependencies", { n: deps.length })}
            hold={lookalikes.length && holds ? decidingHold : undefined}
          >
            {odd.some((d) => d.notInLock) ? <Muted c={c}>{t("Not in the lockfile: it was never installed here, so it may not exist.")}</Muted> : null}
            {odd.some((d) => d.installScript) ? <Muted c={c}>{t("An install script runs code on every machine that installs it.")}</Muted> : null}
            {deps.some((d) => d.eco === "npm") ? <Muted c={c}>{t("Check the registry sends the package name to npm's public registry, only when you tap it.")}</Muted> : null}
            {depsShown.map(depLine)}
            {deps.length > depsShown.length || allDeps ? (
              <Button c={c} size="xs" variant="ghost" label={allDeps ? t("Show fewer") : t("Show all ({n})", { n: deps.length })} onPress={() => setAllDeps((v) => !v)} />
            ) : null}
          </HardRow>
        )}

        {h.data === undefined ? null : openData.length === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={data.length ? t("No data at risk without a decision") : t("No data at risk in the added changes")} />
        ) : (
          <>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", marginTop: 3, fontFamily: SANS }}>{t("Data at risk")}</Text>
            {dataShown.map(dataRow)}
            {openData.length > SKIPS_SHOWN + 2 ? (
              <Button c={c} size="xs" variant="ghost" label={allData ? t("Show fewer") : t("Show all ({n})", { n: openData.length })} onPress={() => setAllData((v) => !v)} />
            ) : null}
          </>
        )}

        <Fold open={decided.length > 0} gap={3}>
          {decided.map((d) => (
            <HardRow
              key={d.key}
              c={c}
              tone="warn"
              icon={d.icon}
              title={d.title}
              detail={<Mono c={c}>{d.where}</Mono>}
              actions={<Button c={c} size="xs" variant="ghost" label={t("Reopen")} busy={busy === d.key} disabled={!!busy} onPress={() => void decide(d.key, true)} />}
            >
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{`${d.reason} · ${t("noted in the PR")}`}</Text>
            </HardRow>
          ))}
        </Fold>

        {weak === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={t("No tests removed or loosened")} />
        ) : (
          <HardRow
            c={c}
            tone="warn"
            icon="TriangleAlert"
            title={t("Tests removed or loosened")}
            detail={
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                {[
                  h.tests.deletedFiles.length ? (h.tests.deletedFiles.length === 1 ? t("1 test file deleted") : t("{n} test files deleted", { n: h.tests.deletedFiles.length })) : "",
                  h.tests.removedTests ? (h.tests.removedTests === 1 ? t("1 test removed") : t("{n} tests removed", { n: h.tests.removedTests })) : "",
                  h.tests.removedAssertions ? (h.tests.removedAssertions === 1 ? t("1 assertion removed") : t("{n} assertions removed", { n: h.tests.removedAssertions })) : "",
                  h.tests.loosened.length ? (h.tests.loosened.length === 1 ? t("1 assertion loosened") : t("{n} assertions loosened", { n: h.tests.loosened.length })) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            }
            actions={
              leadId ? (
                <Button
                  c={c}
                  size="xs"
                  variant="secondary"
                  icon="MessageCircleQuestion"
                  label={t("Ask about it")}
                  busy={busy === "ask"}
                  disabled={!!busy}
                  onPress={() =>
                    ask(
                      `This branch removes or loosens tests (${h.tests.deletedFiles.length} test files deleted, ${h.tests.removedAssertions} assertions removed, ${h.tests.removedTests} tests removed, ${h.tests.loosened.length} assertions loosened). For each, say why it was needed, or restore it.${h.tests.deletedFiles.length ? `\nDeleted: ${h.tests.deletedFiles.slice(0, 6).join(", ")}` : ""}${h.tests.loosened.length ? `\n${lines(h.tests.loosened)}` : ""}`,
                      t("Asked about the tests"),
                    )
                  }
                />
              ) : null
            }
          >
            {h.tests.loosened.length ? <Mono c={c}>{lines(h.tests.loosened)}</Mono> : null}
          </HardRow>
        )}

        {h.ci.weakened.length ? (
          <HardRow
            c={c}
            tone="hold"
            icon="OctagonAlert"
            title={t("CI was weakened")}
            detail={<Mono c={c}>{h.ci.weakened.slice(0, 3).map((x) => `${x.path}:${x.line}  ${t(x.why)}`).join("\n")}</Mono>}
            actions={
              leadId ? (
                <Button
                  c={c}
                  size="xs"
                  variant="secondary"
                  icon="MessageCircleQuestion"
                  label={t("Ask about it")}
                  busy={busy === "ask"}
                  disabled={!!busy}
                  onPress={() => ask(`This branch weakens CI: ${h.ci.weakened.slice(0, 4).map((x) => `${x.path}:${x.line} (${x.why})`).join("; ")}. Say why, or put it back.`, t("Asked about CI"))}
                />
              ) : null
            }
          />
        ) : h.ci.touched.length ? (
          <HardRow c={c} tone="warn" icon="Settings2" title={t("CI config changed")} detail={<Mono c={c}>{h.ci.touched.slice(0, 3).join("\n")}</Mono>} />
        ) : (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={t("CI config untouched")} />
        )}

        {agentFiles.length ? (
          <HardRow
            c={c}
            tone="warn"
            icon="ScrollText"
            title={agentFiles.length === 1 ? t("Agent instructions changed: 1 file") : t("Agent instructions changed: {n} files", { n: agentFiles.length })}
            detail={<Muted c={c}>{t("These files steer agents and decide what they may run. Read what was added.")}</Muted>}
            actions={<Button c={c} size="xs" variant="secondary" icon="ScanSearch" label={t("Scan the agent files")} busy={scan === "busy"} disabled={!!busy || scan === "busy"} onPress={() => void scanAgents()} />}
          >
            {agentFiles.slice(0, 6).map((f) => (
              <View key={f.path} style={{ gap: 1, paddingTop: 3 }}>
                <Text selectable numberOfLines={1} style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
                  {f.path}
                </Text>
                {f.hidden > 0 ? <Muted c={c} tone={c.statusDanger}>{t("Has hidden characters: it holds the merge (see above).")}</Muted> : null}
                {f.notes.slice(0, NOTES_SHOWN).map((n, i) => (
                  <Mono key={`${n.kind}-${n.line}-${i}`} c={c}>
                    {noteLine(n)}
                  </Mono>
                ))}
                {f.notes.length > NOTES_SHOWN ? <Muted c={c}>{t("+{n} more", { n: f.notes.length - NOTES_SHOWN })}</Muted> : null}
              </View>
            ))}
            {agentFiles.length > 6 ? <Muted c={c}>{t("+{n} more", { n: agentFiles.length - 6 })}</Muted> : null}
          </HardRow>
        ) : (
          <HardRow
            c={c}
            tone="ok"
            icon="CircleCheck"
            title={t("No agent instruction file changed")}
            actions={<Button c={c} size="xs" variant="ghost" icon="ScanSearch" label={t("Scan the agent files")} busy={scan === "busy"} disabled={!!busy || scan === "busy"} onPress={() => void scanAgents()} />}
          />
        )}
        <Fold open={!!scan && scan !== "busy"} gap={3}>
          {scan && scan !== "busy" ? (
            <HardRow
              c={c}
              tone={scan.findings.length ? "warn" : "ok"}
              icon={scan.findings.length ? "ScanSearch" : "CircleCheck"}
              title={
                scan.files.length === 0
                  ? t("No agent instruction file at HEAD")
                  : scan.findings.length
                    ? t("{files} agent files at HEAD: {n} notable", { files: scan.files.length, n: scan.findings.length })
                    : t("{files} agent files at HEAD: nothing notable", { files: scan.files.length })
              }
            >
              {scan.findings.slice(0, 8).map((n, i) => (
                <Mono key={`${n.path}-${n.line}-${i}`} c={c}>{noteLine(n, n.path)}</Mono>
              ))}
              {scan.findings.length > 8 ? <Muted c={c}>{t("+{n} more", { n: scan.findings.length - 8 })}</Muted> : null}
            </HardRow>
          ) : null}
        </Fold>

        {h.duplicates.length ? (
          <HardRow
            c={c}
            tone="warn"
            icon="Copy"
            title={t("A new helper may duplicate one you have")}
            detail={<Mono c={c}>{h.duplicates.slice(0, 3).map((d) => `${d.name}  ${d.path} ≈ ${d.other}`).join("\n")}</Mono>}
            actions={
              leadId ? (
                <Button
                  c={c}
                  size="xs"
                  variant="secondary"
                  icon="MessageCircleQuestion"
                  label={t("Ask about it")}
                  busy={busy === "ask"}
                  disabled={!!busy}
                  onPress={() => ask(`Does ${h.duplicates.map((d) => `\`${d.name}\` (${d.path})`).join(", ")} duplicate something the repo already has (${h.duplicates.map((d) => d.other).join(", ")})? If it does, reuse the existing one.`, t("Asked about the helper"))}
                />
              ) : null
            }
          />
        ) : (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={t("No new helper that may already exist")} />
        )}

        {h.blind.length ? (
          <HardRow
            c={c}
            tone="warn"
            icon="EyeOff"
            title={h.blind.length === 1 ? t("Edited without reading first: 1 file") : t("Edited without reading first: {n} files", { n: h.blind.length })}
            detail={<Mono c={c}>{h.blind.slice(0, 3).join("\n")}</Mono>}
            actions={leadId ? <Button c={c} size="xs" variant="ghost" label={t("Show the steps")} onPress={onShowSteps} /> : null}
          />
        ) : (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={t("Every edit followed a read")} />
        )}

        {together.length ? (
          <HardRow
            c={c}
            tone="note"
            icon="GitCompareArrows"
            title={t("Usually changes with")}
            detail={<Muted c={c}>{t("From this repository's history: files that went together in most of their commits and are not in this diff.")}</Muted>}
            actions={
              leadId ? (
                <Button
                  c={c}
                  size="xs"
                  variant="secondary"
                  icon="MessageCircleQuestion"
                  label={t("Ask about it")}
                  busy={busy === "ask"}
                  disabled={!!busy}
                  onPress={() =>
                    ask(
                      `Files that usually change together in this repo's history, and this branch changed only one of each pair:\n${together.map((n) => `${n.file} usually changes with ${n.partner} (${n.n} of ${n.of} times)`).join("\n")}\nFor each, say whether the other needs the same change, and make it if it does.`,
                      t("Asked about the files that go together"),
                    )
                  }
                />
              ) : null
            }
          >
            {together.map((n) => (
              <Text key={`${n.file}→${n.partner}`} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                {t("{file} usually changes with {partner} ({n} of {of} times)", { file: n.file, partner: n.partner, n: n.n, of: n.of })}
              </Text>
            ))}
          </HardRow>
        ) : null}
      </View>
    </View>
  );
}

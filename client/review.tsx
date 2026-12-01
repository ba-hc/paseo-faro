/**
 * What the Changes tab adds to a review (Faro 1.12): hard checks read from the diff with no model
 * (a skipped test holds the merge until you decide), and, below, the pieces of a guided review.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { hardChecksRpc, keepSkipped, type hardChecksOut } from "../shared/review-contracts";
import { useT } from "./i18n";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, InlineInput, Label, Loading, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type HardChecks = z.output<typeof hardChecksOut>;

// ── One row ────────────────────────────────────────────────────────────────────────────────────

type Tone = "ok" | "warn" | "hold";

/** A check's row: a mark, the finding in words, and what to do about it. Green rows are quiet. */
function HardRow({ c, tone, icon, title, detail, hold, actions, children }: { c: Colors; tone: Tone; icon: string; title: string; detail?: ReactNode; hold?: string; actions?: ReactNode; children?: ReactNode }) {
  const ink = tone === "ok" ? c.statusSuccess : tone === "hold" ? c.statusDanger : c.statusWarning;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: tone === "ok" ? 5 : 9, paddingHorizontal: tone === "ok" ? 2 : 11, borderRadius: R.control, backgroundColor: tone === "ok" ? "transparent" : soft(c, ink) }}>
      <View style={{ paddingTop: 1 }}>
        <Icon name={icon} size={15} color={ink} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ color: tone === "ok" ? c.foregroundMuted : c.foreground, fontSize: T.small, fontWeight: tone === "ok" ? "400" : "600", lineHeight: 18, fontFamily: SANS }}>{title}</Text>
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

// ── Hard checks ────────────────────────────────────────────────────────────────────────────────

/** How many skipped tests show before the rest fold under "Show all". */
const SKIPS_SHOWN = 3;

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
  const [keeping, setKeeping] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [allSkips, setAllSkips] = useState(false);
  const q = useQuery({
    queryKey: ["faro-hard", hostId, cwd, leadId ?? ""],
    queryFn: () => read({ cwd, agentId: leadId }),
    enabled: !!cwd,
    refetchInterval: 30_000,
    retry: false,
  });
  const h = q.data;
  if (!h) return q.isLoading ? <Loading c={c} /> : null;
  if (h.files === 0) return null;

  const open = h.skipped.filter((s) => !s.kept);
  const kept = h.skipped.filter((s) => !!s.kept);
  const weak = h.tests.deletedFiles.length + h.tests.removedAssertions + h.tests.removedTests + h.tests.loosened.length;
  const lines = (list: ReadonlyArray<{ path: string; line: number; text: string }>) => list.slice(0, 3).map((x) => `${x.path}:${x.line}  ${x.text}`).join("\n");

  const decide = async (key: string, undo: boolean) => {
    if (busy) return;
    setBusy(key);
    try {
      const r = await keep({ cwd, agentId: leadId, key, ...(undo ? { undo: true } : { reason }) });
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
      } finally {
        setBusy(null);
      }
    })();

  const skipRow = (s: HardChecks["skipped"][number]) => (
    <HardRow
      key={s.key}
      c={c}
      tone="hold"
      icon="OctagonAlert"
      title={s.kind === "only" ? t("A test was focused with .only") : t("A test was skipped")}
      detail={<Mono c={c}>{`${s.path}:${s.line}  ${s.text}`}</Mono>}
      hold={t("Holds the merge until you decide")}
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
      {keeping === s.key ? (
        <View style={{ gap: 4, marginTop: 4 }}>
          <InlineInput
            c={c}
            value={reason}
            onChange={setReason}
            onSubmit={() => void decide(s.key, false)}
            onCancel={() => (setKeeping(null), setReason(""))}
            placeholder={t("Why keep it skipped? It goes in the PR.")}
            submitLabel={t("Keep skipped")}
            submitIcon="Check"
            busy={busy === s.key}
            maxWidth={520}
          />
        </View>
      ) : null}
    </HardRow>
  );

  return (
    <View style={{ gap: 6 }}>
      <Label c={c} small trailing={<Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{t("no model, read from the diff")}</Text>}>
        {t("Hard checks")}
      </Label>
      <View style={{ gap: 3 }}>
        {open.length === 0 ? (
          <HardRow c={c} tone="ok" icon="CircleCheck" title={kept.length ? t("No test is skipped without a decision") : t("No test skipped or focused")} />
        ) : (
          <>
            {(allSkips ? open : open.slice(0, SKIPS_SHOWN)).map(skipRow)}
            {open.length > SKIPS_SHOWN ? (
              <Button c={c} size="xs" variant="ghost" label={allSkips ? t("Show fewer") : t("Show all ({n})", { n: open.length })} onPress={() => setAllSkips((v) => !v)} />
            ) : null}
          </>
        )}
        <Fold open={kept.length > 0} gap={3}>
          {kept.map((s) => (
            <HardRow
              key={s.key}
              c={c}
              tone="warn"
              icon="CircleMinus"
              title={t("Kept skipped, on purpose")}
              detail={<Mono c={c}>{`${s.path}:${s.line}  ${s.text}`}</Mono>}
              actions={
                <Button c={c} size="xs" variant="ghost" label={t("Reopen")} busy={busy === s.key} disabled={!!busy} onPress={() => void decide(s.key, true)} />
              }
            >
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{`${s.kept?.reason ?? ""} · ${t("noted in the PR")}`}</Text>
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
      </View>
    </View>
  );
}

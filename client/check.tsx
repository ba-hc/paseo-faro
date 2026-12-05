/**
 * pstack's three checks on a folder, each run from a slash command and read here: Interrogate (two
 * vendors try to break the diff; only findings that re-run are kept), Blast radius (which boundaries
 * the change crosses, with the project's own check as proof) and Verify setup (how to prove this repo
 * works, saved to .faro/verify.md).
 */
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { z } from "zod";
import { blastRun, interrogateRun, verifySetup } from "../shared/pstack";
import { t } from "./i18n";
import { Btn, Dot, Label, Page, T, type C } from "./kit";

export type CheckKind = "interrogate" | "blast" | "verify";
export const isCheckKind = (v: unknown): v is CheckKind => v === "interrogate" || v === "blast" || v === "verify";

const TITLE: Record<CheckKind, string> = { interrogate: "Interrogate", blast: "Blast radius", verify: "Verify setup" };

type Interrogated = z.output<(typeof interrogateRun)["output"]>;
type Blasted = z.output<(typeof blastRun)["output"]>;
type Verified = z.output<(typeof verifySetup)["output"]>;
type Result = { kind: "interrogate"; out: Interrogated } | { kind: "blast"; out: Blasted } | { kind: "verify"; out: Verified };

export function CheckScreen({ theme, params }: PluginScreenProps) {
  const c = theme.colors;
  const interrogate = useRpc(interrogateRun);
  const blast = useRpc(blastRun);
  const verify = useRpc(verifySetup);
  const kind: CheckKind = isCheckKind(params.kind) ? params.kind : "blast";
  const cwd = params.cwd ?? "";
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const ran = useRef<string | null>(null);

  async function run() {
    if (!cwd) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      if (kind === "interrogate") {
        const intent = params.intent?.trim();
        setResult({ kind, out: await interrogate({ cwd, adversaries: true, ...(intent ? { intent: intent.slice(0, 2000) } : {}) }) });
      } else if (kind === "blast") setResult({ kind, out: await blast({ cwd, prove: true }) });
      else setResult({ kind, out: await verify({ cwd, write: true }) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    const key = `${kind}:${cwd}:${params.n ?? ""}`;
    if (ran.current === key) return;
    ran.current = key;
    void run();
  }, [kind, cwd, params.n]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }}>
      <Page c={c}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T c={c} size="title" weight="600">
              {t(TITLE[kind])}
            </T>
            <T c={c} size="small" muted lines={1}>
              {cwd || t("No folder")}
            </T>
          </View>
          <Btn c={c} kind="outline" icon="RotateCcw" label={running ? t("Running…") : t("Run again")} disabled={running || !cwd} onPress={() => void run()} />
        </View>
        {running ? (
          <T c={c} muted style={{ marginTop: 24 }}>
            {kind === "interrogate" ? t("Two vendors are reading the diff; findings are re-run before they count.") : t("Running…")}
          </T>
        ) : null}
        {error ? (
          <T c={c} color={c.statusDanger} selectable style={{ marginTop: 24 }}>
            {error}
          </T>
        ) : null}
        {result ? <Report c={c} result={result} /> : null}
      </Page>
    </ScrollView>
  );
}

function Report({ c, result }: { c: C; result: Result }) {
  if (result.kind === "verify") {
    const { plan, writtenPath, message } = result.out;
    return (
      <View style={{ marginTop: 20, gap: 12 }}>
        <T c={c} muted>
          {writtenPath ? `${message} · ${writtenPath}` : message}
        </T>
        {plan ? <Markdown>{plan.markdown}</Markdown> : null}
      </View>
    );
  }
  if (result.kind === "blast") {
    const { report, message, ok } = result.out;
    return (
      <View style={{ marginTop: 20, gap: 14 }}>
        <T c={c} color={ok ? undefined : c.statusDanger}>
          {message}
        </T>
        {report ? (
          <>
            <T c={c}>{report.safeBecause}</T>
            <T c={c} size="small" muted>
              {`${t("Proof level")} ${report.proofLevel}/5${report.proofCommand ? ` · ${report.proofCommand}` : ""}`}
            </T>
            {report.risks.length ? (
              <View>
                <Label c={c} count={report.risks.length}>
                  {t("Risks")}
                </Label>
                {report.risks.map((r, i) => (
                  <View key={i} style={{ flexDirection: "row", gap: 10, paddingVertical: 6, paddingHorizontal: 8 }}>
                    <View style={{ paddingTop: 5 }}>
                      <Dot color={r.impact === "high" ? c.statusDanger : r.impact === "medium" ? c.statusWarning : c.foregroundMuted} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T c={c} weight="500">
                        {r.title}
                      </T>
                      <T c={c} size="small" muted selectable>
                        {[r.boundary, r.location, r.checkCommand].filter(Boolean).join(" · ")}
                      </T>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
            {report.cleared.length ? (
              <T c={c} size="small" muted>
                {`${t("Cleared")}: ${report.cleared.join(" · ")}`}
              </T>
            ) : null}
          </>
        ) : null}
      </View>
    );
  }
  const { report, message, ok } = result.out;
  return (
    <View style={{ marginTop: 20, gap: 14 }}>
      <T c={c} color={ok ? undefined : c.statusDanger}>
        {message}
      </T>
      {report?.findings.map((f) => (
        <View key={f.id} style={{ borderLeftWidth: 2, borderLeftColor: f.verified ? c.statusDanger : c.border, paddingLeft: 12, gap: 2 }}>
          <T c={c} weight="500">
            {f.title}
          </T>
          <T c={c} size="small" muted>
            {f.vendor}
          </T>
          <T c={c} size="small" selectable style={{ fontFamily: "monospace" }}>
            {f.command}
          </T>
          <T c={c} size="small" muted lines={6} selectable>
            {f.observed}
          </T>
        </View>
      ))}
      {report && report.droppedReasons.length ? (
        <T c={c} size="small" muted>
          {`${t("Dropped")}: ${report.droppedReasons.join(" · ")}`}
        </T>
      ) : null}
    </View>
  );
}

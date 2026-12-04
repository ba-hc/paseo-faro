/**
 * "Breaking for clients" (Faro 1.17 C), for the Changes tab under "Handle with care": when this branch changed an API
 * contract file (OpenAPI or Swagger, a GraphQL schema, protobuf), which of the changes break a client built for the old
 * contract, read with git on the daemon (no model, nothing leaves the machine). Clients outside the repository can't be
 * searched for, so this compares the files themselves. It is quiet: nothing shows when no contract file changed, and a
 * change that is safe is folded. It never holds a merge. "Tell the agent" queues the breaking changes to the lead,
 * behind a working turn the way the other Tell buttons do, and only from your tap.
 *
 * `<BreakingCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} />` goes right after `<FragileCard … />`.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { noteWords, wordsOf } from "../shared/breaking-words";
import { breakingRead, breakingTell, type BreakingFindingOut } from "../shared/breaking-contracts";
import { useT, type Translate } from "./i18n";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, Tag, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How many breaking changes show before the rest fold under "Show all". */
const SHOWN = 8;

type Row = { file: string; f: BreakingFindingOut };

/** The sentence with the thing it is about set in code, when the sentence names it as written. */
function Sentence({ c, t, f }: { c: Colors; t: Translate; f: BreakingFindingOut }) {
  const words = wordsOf(f, t);
  const at = f.pointer ? words.indexOf(f.pointer) : -1;
  return (
    <Text selectable style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
      {at < 0 ? (
        words
      ) : (
        <>
          {words.slice(0, at)}
          <Text style={{ fontFamily: MONO, fontWeight: "600" }}>{f.pointer}</Text>
          {words.slice(at + f.pointer.length)}
        </>
      )}
    </Text>
  );
}

function FindingRow({ c, t, f, tone }: { c: Colors; t: Translate; f: BreakingFindingOut; tone?: "muted" }) {
  const where = f.line ? `${f.file}:${f.line}${f.lineIn === "old" ? ` ${t("(old file)")}` : ""}` : null;
  return (
    <View style={{ gap: 1, opacity: tone === "muted" ? 0.85 : 1 }}>
      <Sentence c={c} t={t} f={f} />
      {where ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
          {where}
        </Text>
      ) : null}
    </View>
  );
}

/** The rows, under their file's name when the change touches more than one file. */
function Groups({ c, t, rows, named, tone }: { c: Colors; t: Translate; rows: Row[]; named: boolean; tone?: "muted" }) {
  const order: string[] = [];
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    if (!by.has(r.file)) order.push(r.file);
    by.set(r.file, [...(by.get(r.file) ?? []), r]);
  }
  return (
    <View style={{ gap: 8 }}>
      {order.map((file) => (
        <View key={file} style={{ gap: 5 }}>
          {named ? (
            <Text selectable numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
              {file}
            </Text>
          ) : null}
          {by.get(file)!.map((r, i) => (
            <FindingRow key={`${r.f.kind}:${r.f.pointer}:${i}`} c={c} t={t} f={r.f} tone={tone} />
          ))}
        </View>
      ))}
    </View>
  );
}

export function BreakingCard({ c, cwd, hostId, agentId }: { c: Colors; cwd: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(breakingRead);
  const tell = useRpc(breakingTell);
  const [busy, setBusy] = useState(false);
  /** The list the agent was last told about: a new list can be sent again. */
  const [told, setTold] = useState("");
  const [all, setAll] = useState(false);
  const [safeOpen, setSafeOpen] = useState(false);
  const q = useQuery({
    queryKey: ["faro-breaking", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    refetchInterval: 30_000,
    retry: false,
  });
  // Quiet: no loading state, no error, and nothing when this branch changed no contract file.
  const data = q.data;
  if (!data || data.changed === 0 || data.files.length === 0) return null;

  const hard = data.files.filter((f) => f.findings.some((x) => x.breaking));
  const broken = data.files.filter((f) => f.status === "unreadable");
  const breaking = data.breaking;
  const rows: Row[] = data.files.flatMap((f) => f.findings.filter((x) => x.breaking).map((x) => ({ file: f.path, f: x })));
  const safeRows: Row[] = data.files.flatMap((f) => f.findings.filter((x) => !x.breaking).map((x) => ({ file: f.path, f: x })));
  const safeMore = data.files.reduce((n, f) => n + f.more, 0);
  const safeTotal = safeRows.length + safeMore;
  const signature = rows.map((r) => `${r.file}:${r.f.kind}:${r.f.pointer}`).join("|");
  const sent = told === signature;
  const first = rows.slice(0, SHOWN);
  const rest = rows.slice(SHOWN);
  const named = data.files.length > 1;

  // Things to say about the files as a whole: why one couldn't be compared, what wasn't followed, what was left out.
  const said: string[] = [];
  for (const f of data.files) {
    if (f.why && (f.status === "unreadable" || (f.status === "added" && !f.findings.length) || (f.status === "removed" && !f.findings.length))) said.push(`${f.path}: ${noteWords(f.why, t)}`);
    for (const n of f.notes) said.push(`${f.path}: ${noteWords(n, t)}`);
  }
  for (const s of data.skipped) said.push(noteWords(s.why, t));

  const send = async () => {
    if (!agentId || busy) return;
    setBusy(true);
    try {
      const r = await tell({ cwd, agentId });
      if (r.ok) setTold(signature);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const ink = breaking ? c.statusWarning : broken.length ? c.statusWarning : c.statusSuccess;
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  const title = breaking
    ? hard.length === 1
      ? breaking === 1
        ? t("Breaking for clients: 1 change in {file}", { file: hard[0]!.path })
        : t("Breaking for clients: {n} changes in {file}", { n: breaking, file: hard[0]!.path })
      : t("Breaking for clients: {n} changes in {files} files", { n: breaking, files: hard.length })
    : broken.length
      ? t("Couldn't compare every contract file")
      : t("API contract changed: nothing breaks clients");

  return (
    <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, ink) }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={breaking || broken.length ? "TriangleAlert" : "CircleCheck"} size={15} color={ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{title}</Text>
          <Text style={muted}>{t("Clients outside this repository (an app, partners, other services) were built for the old contract and can't be found by searching the code.")}</Text>
        </View>
      </View>

      {rows.length ? (
        <View style={{ gap: 8 }}>
          <Groups c={c} t={t} rows={first} named={named} />
          {rest.length ? (
            <>
              <Fold open={all} gap={8}>
                <Groups c={c} t={t} rows={rest} named={named} />
              </Fold>
              <View style={{ flexDirection: "row" }}>
                <Button c={c} size="xs" variant="ghost" label={all ? t("Show fewer") : t("Show all {n}", { n: rows.length })} onPress={() => setAll((v) => !v)} />
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {said.length ? (
        <View style={{ gap: 2 }}>
          {said.slice(0, 6).map((line, i) => (
            <Text key={`${i}:${line}`} selectable style={muted}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}

      {safeTotal > 0 ? (
        <>
          <Fold open={safeOpen} gap={6}>
            <Text style={{ ...muted, fontWeight: "600" }}>{t("Not breaking")}</Text>
            <Groups c={c} t={t} rows={safeRows} named={named} tone="muted" />
            {safeMore > 0 ? <Text style={muted}>{t("and {n} more not listed", { n: safeMore })}</Text> : null}
          </Fold>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Tag c={c} label={t("Safe for clients")} tone={c.statusSuccess} />
            <Button
              c={c}
              size="xs"
              variant="ghost"
              label={safeOpen ? t("Hide the safe changes") : safeTotal === 1 ? t("Show 1 safe change") : t("Show {n} safe changes", { n: safeTotal })}
              onPress={() => setSafeOpen((v) => !v)}
            />
          </View>
        </>
      ) : null}

      {breaking && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button
            c={c}
            size="xs"
            variant="secondary"
            icon="Send"
            label={sent ? t("Told") : t("Tell the agent")}
            busy={busy}
            disabled={busy || sent}
            onPress={() => void send()}
            accessibilityLabel={t("Tell the agent: ask it to keep the old shape working or say who has to update")}
          />
          <Text style={{ ...muted, flex: 1, minWidth: 140 }}>{t("Asks it to keep the old shape working (a new version, a deprecation first, an optional field) or to say who has to update. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
      <Text style={muted}>{t("Each contract file compared with where this branch forked, read from git; nothing leaves your machine. This never holds a merge.")}</Text>
    </View>
  );
}

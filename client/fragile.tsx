/**
 * "Handle with care" (Faro 1.16 D), for the Changes tab under "Callers not updated": the files this change touches
 * that the repository's own history says broke often (fixes, reverts, fixes within a week of a change), read with git
 * on the daemon. No model reads it and nothing leaves the machine. It is quiet: nothing at all shows when no changed
 * file is fragile or on watch, and it never holds a merge. "Tell the agent" queues a request for a test that covers
 * what changed in those files to the lead, behind a working turn the way the other Tell buttons do, and only from
 * your tap.
 *
 * `<FragileCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} />` goes right after `<RippleCard … />`.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { explain, lineOf } from "../shared/fragile-words";
import { fragileRead, fragileTell, type FragileFileOut } from "../shared/fragile-contracts";
import { useT, type Translate } from "./i18n";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, Tag, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How many files show before the rest fold under "Show all". */
const SHOWN = 5;

/** A day as 2026-11-02: the same in every language. */
const day = (unixSeconds: number): string => new Date(unixSeconds * 1000).toISOString().slice(0, 10);

/** The line for a file in the reader's language: "Fixed 9 times this year, 4 of them within a week of a change". */
export const lineText = (t: Translate, f: Pick<FragileFileOut, "fixes" | "soon">): string => lineOf(f, t);

function FileBlock({ c, t, f, open, onToggle }: { c: Colors; t: Translate; f: FragileFileOut; open: boolean; onToggle: () => void }) {
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 7, rowGap: 3 }}>
        <Tag c={c} label={f.level === "fragile" ? t("Fragile") : t("Watch")} tone={f.level === "fragile" ? c.statusWarning : undefined} />
        <Text selectable numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: MONO }}>
          {f.path}
        </Text>
      </View>
      <Text style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{lineText(t, f)}</Text>
      <Fold open={open} gap={2}>
        <Text style={muted}>{explain(f, t)}</Text>
        {f.last.map((x, i) => (
          <Text key={`${x.at}:${i}`} numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
            {`${day(x.at)}  ${x.subject}`}
          </Text>
        ))}
      </Fold>
      <View style={{ flexDirection: "row" }}>
        <Button c={c} size="xs" variant="ghost" label={open ? t("Hide") : t("Why, and the last fixes")} onPress={onToggle} />
      </View>
    </View>
  );
}

export function FragileCard({ c, cwd, hostId, agentId }: { c: Colors; cwd: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(fragileRead);
  const tell = useRpc(fragileTell);
  const [busy, setBusy] = useState(false);
  /** The list the agent was last told about: a new list can be sent again. */
  const [told, setTold] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState(false);
  const q = useQuery({
    queryKey: ["faro-fragile", hostId, cwd],
    queryFn: () => read({ cwd, scope: "branch" }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    // A repository's first reading can take a while: ask again soon, then settle.
    refetchInterval: (query) => (query.state.data?.ready === false ? 8_000 : 60_000),
    retry: false,
  });
  // Quiet: no loading state, no error, and nothing when no changed file broke often.
  const files = q.data?.files ?? [];
  if (!files.length) return null;
  const more = q.data?.more ?? 0;
  const signature = files.map((f) => `${f.level}:${f.path}`).join("|");
  const sent = told === signature;
  const first = files.slice(0, SHOWN);
  const rest = files.slice(SHOWN);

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

  const block = (f: FragileFileOut) => <FileBlock key={f.path} c={c} t={t} f={f} open={!!opened[f.path]} onToggle={() => setOpened((cur) => ({ ...cur, [f.path]: !cur[f.path] }))} />;
  const ink = c.statusWarning;
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  return (
    <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, ink) }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="TriangleAlert" size={15} color={ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>
            {files.length + more === 1 ? t("Handle with care: 1 file that broke often") : t("Handle with care: {n} files that broke often", { n: files.length + more })}
          </Text>
          <Text style={muted}>{t("This change touches files that were fixed again and again, or soon after a change.")}</Text>
        </View>
      </View>
      {first.map(block)}
      {rest.length ? (
        <>
          <Fold open={all} gap={9}>
            {rest.map(block)}
          </Fold>
          <View style={{ flexDirection: "row" }}>
            <Button c={c} size="xs" variant="ghost" label={all ? t("Show fewer") : t("Show all {n}", { n: files.length })} onPress={() => setAll((v) => !v)} />
          </View>
        </>
      ) : null}
      {more > 0 ? <Text style={muted}>{t("{n} more files not shown.", { n: more })}</Text> : null}
      {agentId ? (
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
            accessibilityLabel={t("Tell the agent: ask for a test that covers what changed in these files")}
          />
          <Text style={{ ...muted, flex: 1, minWidth: 140 }}>{t("Asks it to add or point to a test that covers what it changed in these files, and to re-read their last fixes. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
      <Text style={muted}>{t("From this repo's history; nothing leaves your machine.")}</Text>
    </View>
  );
}

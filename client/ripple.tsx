/**
 * "Callers not updated" (Faro 1.15 C), for the Changes tab next to the hard checks: the public functions
 * this branch renamed, removed or gave other parameters, and where the old shape is still used, found by
 * name with git on the daemon (no model, nothing sent). It is quiet: nothing at all shows when no function
 * changed shape or every use was updated. It never holds a merge. "Tell the agent" queues the list to the
 * lead, behind a working turn the way the other Tell buttons do, and only from your tap.
 *
 * `<RippleCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} />` goes under the hard checks.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { rippleRead, rippleTell, type RippleSymbolOut } from "../shared/ripple-contracts";
import { useT, type Translate } from "./i18n";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A Go method is named with its type: `Server.Handle`. */
const symbolLabel = (s: Pick<RippleSymbolOut, "name" | "owner">): string => (s.owner ? `${s.owner}.${s.name}` : s.name);

/** How many uses show before the rest fold under "Show all". */
const SHOWN = 5;

/** What happened to the function, in the reader's language. */
export function howText(t: Translate, how: RippleSymbolOut["how"]): string {
  switch (how.kind) {
    case "removed":
      return t("removed");
    case "renamed":
      return t("renamed to {name}", { name: how.to ?? "" });
    case "more":
      return how.n === 1 ? t("one more required parameter") : t("{n} more required parameters", { n: how.n ?? 0 });
    case "fewer":
      return how.n === 1 ? t("one parameter fewer") : t("{n} parameters fewer", { n: how.n ?? 0 });
    default:
      return t("its parameters changed");
  }
}

/** "7 uses in 4 files". */
export function usesText(t: Translate, uses: { total: number; files: number }): string {
  if (uses.total === 1) return t("1 use in 1 file");
  return uses.files === 1 ? t("{n} uses in 1 file", { n: uses.total }) : t("{n} uses in {files} files", { n: uses.total, files: uses.files });
}

function SymbolBlock({ c, t, s, open, onToggle }: { c: Colors; t: Translate; s: RippleSymbolOut; open: boolean; onToggle: () => void }) {
  const uses = s.uses!;
  const first = uses.list.slice(0, SHOWN);
  const rest = uses.list.slice(SHOWN);
  const unlisted = uses.total - uses.list.length;
  const line = (u: (typeof uses.list)[number]) => (
    <Text key={`${u.path}:${u.line}`} numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
      {`${u.path}:${u.line}  ${u.text}`}
    </Text>
  );
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 }}>
        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: MONO }}>{symbolLabel(s)}</Text>
        <Text style={{ color: c.foreground, fontSize: T.small, fontFamily: SANS }}>{howText(t, s.how)}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{`· ${usesText(t, uses)}`}</Text>
      </View>
      {first.map(line)}
      {rest.length || unlisted > 0 ? (
        <Fold open={open} gap={2}>
          {rest.map(line)}
          {unlisted > 0 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("and {n} more not listed", { n: unlisted })}</Text> : null}
        </Fold>
      ) : null}
      {rest.length || unlisted > 0 ? (
        <View style={{ flexDirection: "row" }}>
          <Button c={c} size="xs" variant="ghost" label={open ? t("Show fewer") : t("Show all {n}", { n: uses.total })} onPress={onToggle} />
        </View>
      ) : null}
    </View>
  );
}

export function RippleCard({ c, cwd, hostId, agentId }: { c: Colors; cwd: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(rippleRead);
  const tell = useRpc(rippleTell);
  const [busy, setBusy] = useState(false);
  /** The list the agent was last told about: a new list can be sent again. */
  const [told, setTold] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const q = useQuery({
    queryKey: ["faro-ripple", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    refetchInterval: 30_000,
    retry: false,
  });
  // Quiet: no loading state, no error, and nothing when nothing changed shape.
  const symbols = (q.data?.symbols ?? []).filter((s) => (s.uses?.total ?? 0) > 0);
  if (!symbols.length) return null;
  const more = q.data?.more ?? 0;
  const signature = symbols.map((s) => `${symbolLabel(s)}:${s.uses!.total}`).join("|");
  const sent = told === signature;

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

  const ink = c.statusWarning;
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  return (
    <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, ink) }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="ArrowRightLeft" size={15} color={ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{t("Callers not updated")}</Text>
          <Text style={muted}>{t("Public functions this change renamed, removed or gave other parameters, still used the old way elsewhere.")}</Text>
        </View>
      </View>
      {symbols.map((s) => {
        const key = `${s.path}:${symbolLabel(s)}`;
        return <SymbolBlock key={key} c={c} t={t} s={s} open={!!opened[key]} onToggle={() => setOpened((cur) => ({ ...cur, [key]: !cur[key] }))} />;
      })}
      {more > 0 ? <Text style={muted}>{t("{n} more functions changed and were not searched.", { n: more })}</Text> : null}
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
            accessibilityLabel={t("Tell the agent: ask it to update these uses or say why they are fine")}
          />
          <Text style={{ ...muted, flex: 1, minWidth: 140 }}>{t("Asks it to update those uses or say why they are fine. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
      <Text style={muted}>{t("Found by name with git, so a different function with the same name can show up. This never holds a merge.")}</Text>
    </View>
  );
}

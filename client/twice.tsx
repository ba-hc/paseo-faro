/**
 * "Written twice" (Faro 1.18 B), for the Changes tab after "House checks": new code in this branch that repeats code the
 * repository already had, or that the branch writes twice. Two places then need the same fix later. The daemon compares the
 * lines the branch adds with the code where it forked, with git on this computer; no model reads it and nothing leaves the
 * machine. It is quiet: nothing shows when no new block repeats anything, a repeat between two tests is folded away, and it
 * never holds a merge. Each row is the new place and the place it repeats, and a tap shows the first lines of both.
 * "Tell the agent" queues one note to the lead (reuse the old code, or say why both are needed), behind a working turn the
 * way the other Tell buttons do, and only from your tap.
 *
 * `<TwiceCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} />` goes right after `<HouseCard … />`.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { twiceRead, twiceTell, type TwiceMatchOut } from "../shared/twice-contracts";
import { useT, type Translate } from "./i18n";
import { Chevron, Fold } from "./motion";
import { MONO, R, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { Button, Tag, ring, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `src/a.ts:10-31`. */
const placeText = (p: { path: string; start: number; end: number }): string => (p.end > p.start ? `${p.path}:${p.start}-${p.end}` : `${p.path}:${p.start}`);

/** How many repeats show before the rest fold under "Show all". */
const SHOWN = 5;

/** A few lines of code in a quiet well, under the place they are from. */
function Snippet({ c, label, place, lines }: { c: Colors; label: string; place: string; lines: readonly string[] }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ gap: 4 }}>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>
        {`${label} · ${place}`}
      </Text>
      <View style={{ paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {lines.length ? (
          lines.map((l, i) => (
            <Text key={`${i}:${l}`} selectable numberOfLines={1} style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
              {l || " "}
            </Text>
          ))
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>…</Text>
        )}
      </View>
    </View>
  );
}

/** One repeat: the new place, the place it repeats, how alike, and on a tap the first lines of both. */
function Row({ c, t, m, open, onToggle }: { c: Colors; t: Translate; m: TwiceMatchOut; open: boolean; onToggle: () => void }) {
  const mine = placeText(m.at);
  const like = placeText(m.like);
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        accessibilityLabel={t("{path}: show both places", { path: mine })}
        onPress={onToggle}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minHeight: 22 }}
      >
        <View style={{ paddingTop: 2 }}>
          <Chevron open={open} color={c.foregroundMuted} size={12} from={-90} to={0} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text selectable numberOfLines={1} style={{ color: c.foreground, fontSize: 11.5, lineHeight: 16, fontWeight: "600", fontFamily: MONO }}>
            {mine}
          </Text>
          <Text selectable numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: MONO }}>
            {`→ ${like}`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 7, rowGap: 3 }}>
            <Tag c={c} label={m.kind === "copy" ? t("Same code") : t("Same shape")} />
            <Text style={muted}>{t("{p}% alike", { p: m.similarity })}</Text>
            {m.others > 0 ? <Text style={muted}>{m.others === 1 ? t("also in 1 other place") : t("also in {n} other places", { n: m.others })}</Text> : null}
          </View>
        </View>
      </Pressable>
      <Fold open={open} gap={6}>
        <Snippet c={c} label={t("New code")} place={mine} lines={m.atText} />
        <Snippet c={c} label={m.where === "repo" ? t("Already here") : t("Also new in this branch")} place={like} lines={m.likeText} />
      </Fold>
    </View>
  );
}

export function TwiceCard({ c, cwd, hostId, agentId }: { c: Colors; cwd: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(twiceRead);
  const tell = useRpc(twiceTell);
  const [busy, setBusy] = useState(false);
  /** The list the agent was last told about: a new list can be sent again. */
  const [told, setTold] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState(false);
  const [testsOpen, setTestsOpen] = useState(false);
  const q = useQuery({
    queryKey: ["faro-twice", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    // The first look at a commit reads all of its code: ask again soon, then settle.
    refetchInterval: (query) => (query.state.data?.ready === false ? 5_000 : 45_000),
    retry: false,
  });
  // Quiet: no loading state, no error, and nothing when no new block repeats anything.
  const data = q.data;
  if (!data || !data.matches.length) return null;

  const main = data.matches.filter((m) => !m.tests);
  const tests = data.matches.filter((m) => m.tests);
  const repo = main.filter((m) => m.where === "repo").length;
  const branch = main.length - repo;
  const signature = main.slice(0, 5).map((m) => m.id).join("|");
  const sent = told === signature;
  const first = main.slice(0, SHOWN);
  const rest = main.slice(SHOWN);
  const toggle = (id: string) => setOpened((o) => ({ ...o, [id]: !o[id] }));
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  const ink = c.foregroundMuted;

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

  const lines: string[] = [];
  if (repo) lines.push(repo === 1 ? t("1 new block repeats code already here") : t("{n} new blocks repeat code already here", { n: repo }));
  if (branch) lines.push(branch === 1 ? t("1 new block is written twice in this branch") : t("{n} new blocks are written twice in this branch", { n: branch }));
  if (!main.length) lines.push(t("Only tests repeat each other"));

  return (
    <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, ink) }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="Copy" size={15} color={ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{t("Written twice")}</Text>
          {lines.map((line) => (
            <Text key={line} style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
              {line}
            </Text>
          ))}
        </View>
      </View>

      {first.length ? (
        <View style={{ gap: 8 }}>
          {first.map((m) => (
            <Row key={m.id} c={c} t={t} m={m} open={!!opened[m.id]} onToggle={() => toggle(m.id)} />
          ))}
          {rest.length ? (
            <>
              <Fold open={all} gap={8}>
                {rest.map((m) => (
                  <Row key={m.id} c={c} t={t} m={m} open={!!opened[m.id]} onToggle={() => toggle(m.id)} />
                ))}
              </Fold>
              <View style={{ flexDirection: "row" }}>
                <Button c={c} size="xs" variant="ghost" label={all ? t("Show fewer") : t("Show all {n}", { n: main.length })} onPress={() => setAll((v) => !v)} />
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {tests.length ? (
        <>
          <Fold open={testsOpen} gap={8}>
            {tests.map((m) => (
              <Row key={m.id} c={c} t={t} m={m} open={!!opened[m.id]} onToggle={() => toggle(m.id)} />
            ))}
          </Fold>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Tag c={c} label={t("Between tests")} />
            <Button c={c} size="xs" variant="ghost" label={testsOpen ? t("Hide the tests") : t("Show {n} between tests", { n: tests.length })} onPress={() => setTestsOpen((v) => !v)} />
          </View>
        </>
      ) : null}

      {main.length && agentId ? (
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
            accessibilityLabel={t("Tell the agent: ask it to reuse the code that is already here or say why both are needed")}
          />
          <Text style={{ ...muted, flex: 1, minWidth: 140 }}>{t("Asks it to reuse the code that is already here, or to say why both are needed. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}

      {data.capped ? <Text style={muted}>{t("Partial: repo too large, so only part of its code was compared.")}</Text> : data.partial ? <Text style={muted}>{t("Partial: the branch is large or reading took too long, so some repeats may not be shown.")}</Text> : null}
      <Text style={muted}>{t("The lines this branch adds, compared with the code where it forked, read from git on this computer; nothing leaves your machine. This never holds a merge.")}</Text>
    </View>
  );
}

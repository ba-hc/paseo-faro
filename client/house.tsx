/**
 * "House checks" (Faro 1.17 D), for the Changes tab under "Breaking for clients": your team's own pattern checks
 * (`checks` in the trusted .faro/config.json) run on the lines this branch adds, read with git on the daemon. No model
 * reads them and nothing leaves the machine. It is quiet: "3 rules, nothing found" when all is well, nothing at all when
 * no check is set, and it never holds a merge. "Tell the agent" queues the lines to the lead, behind a working turn the way
 * the other Tell buttons do, and only from your tap.
 *
 * It also learns: when you've left the same kind of review note several times (on different days or in different threads)
 * it offers to turn it into a rule for agents here, and a check when the notes name the code to avoid. Adding writes
 * `.faro/config.json` and trusts it again, only from your tap.
 *
 *   `<HouseCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} />` goes right after `<BreakingCard … />`.
 *   `const noteHouse = useHouseNoteSender();` and, where a review is sent, `noteHouse(cwd, lead?.id ?? null, notes)`.
 */
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { faroSettings } from "../shared/contracts";
import { houseAccept, houseDismiss, houseNote, houseRead, houseTell, type HouseGroupView, type HouseSuggestionView } from "../shared/house-contracts";
import { useT, type Translate } from "./i18n";
import type { ReviewNote } from "./logic";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How many lines of a check show before the rest fold under "Show all". */
const SHOWN = 4;

/**
 * Hands the notes of a review you are sending the lead to the daemon, to learn from. Fire and forget: it never waits,
 * never shows an error and never delays the review, and sends nothing while House checks is off in Settings.
 */
export function useHouseNoteSender(): (cwd: string | null | undefined, agentId: string | null | undefined, notes: readonly ReviewNote[]) => void {
  const send = useRpc(houseNote);
  const settings = useSettings(faroSettings);
  const off = settings.status === "ready" && settings.values.houseChecks === false;
  return useCallback(
    (cwd, agentId, notes) => {
      if (off || !cwd) return;
      const list = notes
        .filter((n) => n.note.trim())
        .slice(0, 30)
        .map((n) => ({
          path: n.path.slice(0, 400),
          line: typeof n.line === "number" && Number.isInteger(n.line) && n.line >= 0 ? n.line : null,
          note: n.note.trim().slice(0, 600),
          excerpt: (n.excerpt ?? "").slice(0, 400),
        }));
      if (!list.length) return;
      try {
        void send({ cwd, ...(agentId ? { agentId } : {}), notes: list }).catch(() => undefined);
      } catch {
        // Learning from notes is never worth a failed review.
      }
    },
    [send, off],
  );
}

function GroupBlock({ c, t, g, open, onToggle }: { c: Colors; t: Translate; g: HouseGroupView; open: boolean; onToggle: () => void }) {
  const first = g.findings.slice(0, SHOWN);
  const rest = g.findings.slice(SHOWN);
  const unlisted = g.total - g.findings.length;
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  const line = (f: HouseGroupView["findings"][number]) => (
    <Text key={`${f.path}:${f.line}`} numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
      {`${f.path}:${f.line}  ${f.text}`}
    </Text>
  );
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 }}>
        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{g.check}</Text>
        <Text style={muted}>{g.total === 1 ? t("1 line") : t("{n} lines", { n: g.total })}</Text>
      </View>
      {g.message ? <Text style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{g.message}</Text> : null}
      {first.map(line)}
      {rest.length || unlisted > 0 ? (
        <Fold open={open} gap={2}>
          {rest.map(line)}
          {unlisted > 0 ? <Text style={muted}>{t("and {n} more not listed", { n: unlisted })}</Text> : null}
        </Fold>
      ) : null}
      {rest.length || unlisted > 0 ? (
        <View style={{ flexDirection: "row" }}>
          <Button c={c} size="xs" variant="ghost" label={open ? t("Show fewer") : t("Show all {n}", { n: g.total })} onPress={onToggle} />
        </View>
      ) : null}
    </View>
  );
}

function SuggestionCard({
  c,
  t,
  s,
  canAdd,
  busy,
  onAdd,
  onNotNow,
}: {
  c: Colors;
  t: Translate;
  s: HouseSuggestionView;
  canAdd: { ok: boolean; why: string | null };
  busy: "rule" | "check" | "dismiss" | null;
  onAdd: (withCheck: boolean) => void;
  onNotNow: () => void;
}) {
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  const mono = { color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: MONO } as const;
  const where = s.examples.map((e) => (e.line ? `${e.path}:${e.line}` : e.path)).join(", ");
  const off = !canAdd.ok || busy !== null;
  return (
    <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, c.accent) }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="Lightbulb" size={15} color={c.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>
            {t("You've written this {n} times: '{rule}'. Make it a rule for agents here?", { n: s.count, rule: s.rule })}
          </Text>
          {where ? <Text style={muted}>{t("For example {where}", { where })}</Text> : null}
        </View>
      </View>
      {s.check ? (
        <View style={{ gap: 2 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 }}>
            <Text style={muted}>{t("The check would look for")}</Text>
            <Text selectable style={mono}>
              {s.check.pattern}
            </Text>
          </View>
          {s.check.paths.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 }}>
              <Text style={muted}>{t("In these files")}</Text>
              <Text selectable style={mono}>
                {s.check.paths.join(", ")}
              </Text>
            </View>
          ) : (
            <Text style={muted}>{t("In every file")}</Text>
          )}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button c={c} size="xs" variant="primary" icon="Plus" label={t("Add as a rule")} busy={busy === "rule"} disabled={off} onPress={() => onAdd(false)} accessibilityLabel={t("Add as a rule: write it into .faro/config.json for agents here")} />
        {s.check ? (
          <Button c={c} size="xs" variant="secondary" icon="ShieldCheck" label={t("Add rule and check")} busy={busy === "check"} disabled={off} onPress={() => onAdd(true)} accessibilityLabel={t("Add rule and check: also check added lines for the pattern")} />
        ) : null}
        <Button c={c} size="xs" variant="ghost" label={t("Not now")} busy={busy === "dismiss"} disabled={busy !== null} onPress={onNotNow} />
      </View>
      {!canAdd.ok && canAdd.why ? <Text style={muted}>{t(canAdd.why)}</Text> : null}
      <Text style={muted}>{t("Adding writes .faro/config.json and trusts it again. Nothing is pushed or sent. Not now never asks about this one again.")}</Text>
    </View>
  );
}

export function HouseCard({ c, cwd, hostId, agentId }: { c: Colors; cwd: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(houseRead);
  const tell = useRpc(houseTell);
  const accept = useRpc(houseAccept);
  const dismiss = useRpc(houseDismiss);
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState<"rule" | "check" | "dismiss" | null>(null);
  /** The list the agent was last told about: a new list can be sent again. */
  const [told, setTold] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  /** Suggestions answered here, hidden at once while the answer is read again. */
  const [gone, setGone] = useState<string[]>([]);
  const q = useQuery({
    queryKey: ["faro-house", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    refetchInterval: 30_000,
    retry: false,
  });
  // Quiet: no loading state and no error. With the setting off there is nothing to show.
  const data = q.data;
  if (!data || !data.enabled) return null;
  const groups = data.groups;
  const total = groups.reduce((n, g) => n + g.total, 0);
  const suggestion = data.suggestion && !gone.includes(data.suggestion.key) ? data.suggestion : null;
  if (!data.checks.length && !data.refused.length && !suggestion) return null;
  const signature = groups.map((g) => `${g.check}:${g.total}:${g.findings[0]?.path ?? ""}`).join("|");
  const sent = told === signature;
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;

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

  const add = async (withCheck: boolean) => {
    if (!suggestion || acting) return;
    setActing(withCheck ? "check" : "rule");
    try {
      const r = await accept({ cwd, key: suggestion.key, withCheck });
      if (r.ok) setGone((cur) => [...cur, suggestion.key]);
      toast[r.ok ? "show" : "error"](t(r.message));
      void q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setActing(null);
    }
  };

  const notNow = async () => {
    if (!suggestion || acting) return;
    setActing("dismiss");
    try {
      await dismiss({ cwd, key: suggestion.key });
      setGone((cur) => [...cur, suggestion.key]);
      void q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setActing(null);
    }
  };

  const ink = c.statusWarning;
  return (
    <View style={{ gap: 8 }}>
      {groups.length ? (
        <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, ink) }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
            <View style={{ paddingTop: 1 }}>
              <Icon name="TriangleAlert" size={15} color={ink} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>
                {total === 1 ? t("House checks: 1 added line breaks a rule") : t("House checks: {n} added lines break a rule", { n: total })}
              </Text>
              <Text style={muted}>{t("Your team's own rules, checked on the lines this branch adds.")}</Text>
            </View>
          </View>
          {groups.map((g) => (
            <GroupBlock key={g.check} c={c} t={t} g={g} open={!!opened[g.check]} onToggle={() => setOpened((cur) => ({ ...cur, [g.check]: !cur[g.check] }))} />
          ))}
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
                accessibilityLabel={t("Tell the agent: ask it to change the lines that break a house rule")}
              />
              <Text style={{ ...muted, flex: 1, minWidth: 140 }}>{t("Asks it to change these lines, or to mark one that has to stay and say why. It goes in at the end of the turn if the agent is working.")}</Text>
            </View>
          ) : null}
          <Text style={muted}>{t("To keep a line that is fine, write faro-allow: and the check's name in a comment on it or on the line above. From your diff, with git; nothing leaves your machine.")}</Text>
        </View>
      ) : data.checks.length ? (
        <Text style={muted}>{data.checks.length === 1 ? t("House checks: 1 rule, nothing found") : t("House checks: {n} rules, nothing found", { n: data.checks.length })}</Text>
      ) : null}
      {data.refused.length ? (
        <Text style={muted}>{t("Not used from .faro/config.json: {list}. A check needs a name, a pattern that can't run away on a long line, and plain globs.", { list: data.refused.join(", ") })}</Text>
      ) : null}
      {suggestion ? <SuggestionCard c={c} t={t} s={suggestion} canAdd={data.canAdd} busy={acting} onAdd={(withCheck) => void add(withCheck)} onNotNow={() => void notNow()} /> : null}
    </View>
  );
}

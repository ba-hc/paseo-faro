/**
 * The pull request in the Overview panel: its checks and review comments one by one, each with its
 * own Fix (queued for the end of the turn while the thread works), "Look after this PR" with what
 * each event does, and Merge, held while a skipped test is undecided. Merging and archiving on
 * their own are two switches that start off and are turned on per PR.
 */
import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { prAction } from "../shared/contracts";
import { careAction, fixPr, mergePrHeld, readPrFull } from "../shared/review-contracts";
import { heldLabel as heldText } from "./review";
import { TIMER_CHOICES, readWait, type CareModes, type Mode, type WaitWhat } from "../shared/prcare";
import { queuedFixKeys } from "../shared/prfix";
import { readQueue } from "../shared/queue";
import { useT, type Translate } from "./i18n";
import { editorUrl } from "./logic";
import { Fold } from "./motion";
import { MONO, R, SANS, T, alpha, hairline, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Chip, IconButton, Label, PixelLoader, Segmented, Sheen, Switch, Tag, listGlass, ring, soft, useArm, useEase, useNow } from "./ui";
import { openExternal } from "./web";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A URL from GitHub's API is opened only when it is a web link: PR data must not reach file: or a custom scheme. */
const webUrl = (url: string | null | undefined): string | null => (url && /^https?:\/\//i.test(url) ? url : null);

/** How many failing checks or review comments show before "Show all". */
const SHOWN = 4;

/** "a, b or c" in the interface language. */
function orList(items: readonly string[], t: Translate): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}${t(" or ")}${items[items.length - 1]}`;
}

/** The mark of a fix waiting for the end of the turn. */
function QueuedTag({ c, long }: { c: Colors; long?: boolean }) {
  const t = useT();
  return <Tag c={c} icon="Clock" label={long ? t("Fix queued for when this turn ends") : t("after this turn")} />;
}

function FixButton({ c, queued, busy, disabled, onPress, label }: { c: Colors; queued: boolean; busy: boolean; disabled: boolean; onPress: () => void; label: string }) {
  const t = useT();
  if (queued) return <QueuedTag c={c} />;
  return <Button c={c} size="xs" variant="secondary" icon="Wrench" label={t("Fix")} busy={busy} disabled={disabled} onPress={onPress} accessibilityLabel={label} />;
}

/** One option row of the care card: a title, its words and a switch. */
function OptionRow({ c, title, sub, note, value, busy, onChange }: { c: Colors; title: string; sub: string; note?: ReactNode; value: boolean; busy: boolean; onChange: (next: boolean) => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{title}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{sub}</Text>
        {note}
      </View>
      <Switch c={c} value={value} onChange={onChange} label={title} disabled={busy} />
    </View>
  );
}

/** What each kind of event does: React wakes the thread, As context keeps it, Ignore leaves it to this tab. */
function EventRow({ c, icon, label, hint, value, busy, onChange, onLabel }: { c: Colors; icon: string; label: string; hint?: string; value: Mode; busy: boolean; onChange: (next: Mode) => void; onLabel?: () => void }) {
  const t = useT();
  const text = (
    <Text style={{ color: c.foreground, fontSize: T.small, fontFamily: SANS }} numberOfLines={1}>
      {label}
    </Text>
  );
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, rowGap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexGrow: 1, minWidth: 130 }}>
        <Icon name={icon} size={14} color={c.foregroundMuted} />
        {onLabel ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`${label}. ${hint ?? ""}`} onPress={onLabel} disabled={busy} hitSlop={4}>
            {text}
          </Pressable>
        ) : (
          text
        )}
      </View>
      <Segmented
        c={c}
        stretch={false}
        label={label}
        value={value}
        onChange={onChange}
        options={[
          { key: "react", label: t("React") },
          { key: "context", label: t("As context") },
          { key: "ignore", label: t("Ignore") },
        ]}
      />
    </View>
  );
}

/** "Waiting for checks on #13": what the thread waits on, in words. */
export function waitTitle(what: WaitWhat, n: number, t: Translate): string {
  return what === "checks" ? t("Waiting for checks on #{n}", { n }) : what === "review" ? t("Waiting for a review on #{n}", { n }) : what === "you" ? t("Waiting for you on #{n}", { n }) : t("Ready to merge #{n}", { n });
}

/** The wake phrases the daemon wrote ("when CI finishes", "at 15:30") in the interface language. */
export function wakesText(wakes: readonly string[], t: Translate): string {
  if (!wakes.length) return t("Nothing wakes it. Events only update this tab.");
  const words = wakes.map((w) => (w === "when CI finishes" ? t("when CI finishes") : w === "when a review arrives" ? t("when a review arrives") : t("at {time}", { time: w.replace(/^at /, "") })));
  return t("Wakes {when}", { when: orList(words, t) });
}

export function PrPanel({ c, cwd, hostId, leadId, ahead, editor, onOpenChanges }: { c: Colors; cwd: string; hostId: string; leadId: string | null; ahead: number; editor: string; onOpenChanges?: () => void }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(readPrFull);
  const fix = useRpc(fixPr);
  const merge = useRpc(mergePrHeld);
  const care = useRpc(careAction);
  const legacy = useRpc(prAction);
  const mergeArm = useArm();
  const press = useEase("transform, background-color", 140);
  const [busy, setBusy] = useState<string | null>(null);
  const [allChecks, setAllChecks] = useState(false);
  const [allThreads, setAllThreads] = useState(false);
  /** A mode changed on screen, shown at once while the daemon saves it. */
  const [draft, setDraft] = useState<Partial<CareModes>>({});
  const k = neutral(isLight(c.surface0));
  const q = useQuery({
    queryKey: ["faro-pr", hostId, cwd, leadId ?? ""],
    queryFn: () => read({ cwd, agentId: leadId }),
    enabled: !!cwd,
    refetchInterval: (query) => (query.state.data?.checks.pending || query.state.data?.watching || query.state.data?.care ? 30_000 : 120_000),
    retry: false,
  });
  // The clock ticks only for the archive countdown: a panel with nothing counting down doesn't redraw every second.
  const now = useNow(1000, !!q.data?.care?.archiveAt);
  // What the thread says about itself: the fixes queued behind its turn, what it waits on, whether it works.
  const queuedKey = useAgent(leadId ?? "", (a) => [...queuedFixKeys(a.metadata as Record<string, unknown> | null | undefined, readQueue(a.metadata as Record<string, unknown> | null | undefined).items)].sort().join("\n")) ?? "";
  const queued = new Set(queuedKey ? queuedKey.split("\n") : []);
  const waitJson = useAgent(leadId ?? "", (a) => JSON.stringify(readWait(a.metadata as Record<string, unknown> | null | undefined)));
  const wait = waitJson && waitJson !== "null" ? (JSON.parse(waitJson) as NonNullable<ReturnType<typeof readWait>>) : null;
  const s = q.data;

  const guard = async (key: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await job();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const doFix = (items: Array<{ kind: "check"; name: string } | { kind: "thread"; key: string }>, key: string) =>
    guard(key, async () => {
      if (!leadId) throw new Error(t("No main agent here"));
      const r = await fix({ cwd, agentId: leadId, items });
      toast.show(r.message);
      void q.refetch();
    });
  const doCare = (key: string, input: Omit<Parameters<typeof care>[0], "cwd" | "agentId">) =>
    guard(key, async () => {
      const r = await care({ cwd, agentId: leadId, ...input });
      toast.show(r.message);
      await q.refetch();
    });
  const doMerge = async (anyway: boolean) => {
    if (busy) return;
    mergeArm.disarm();
    setBusy("merge");
    try {
      const r = await merge({ cwd, agentId: leadId, anyway });
      toast.show(r.message);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
      void q.refetch();
    }
  };

  // Without gh, or with no PR and nothing pushed, there is nothing to show.
  if (!s || (!s.pr && (!s.available || ahead === 0))) return null;
  if (!s.pr) {
    return (
      <View style={{ gap: 6 }}>
        <Label c={c}>{t("Pull request")}</Label>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{s.reason ?? t("No pull request for this branch yet.")}</Text>
      </View>
    );
  }
  const pr = s.pr;
  const open = pr.state === "OPEN";
  const prUrl = webUrl(pr.url);
  const root = cwd.replace(/[\\/]+$/, "");
  const checks = s.checks;
  const failing = s.failedChecks;
  const problems = failing.length + s.threads.length;
  const tone = checks.failing ? c.statusDanger : checks.pending ? c.statusWarning : c.statusSuccess;
  const hold = s.hold;
  const blocked = !!busy || checks.failing > 0 || checks.pending > 0 || pr.draft || pr.mergeable === "CONFLICTING";
  const on = !!s.care;
  const settings = s.care?.settings;
  const modes: CareModes = { ci: draft.ci ?? settings?.modes.ci ?? "react", review: draft.review ?? settings?.modes.review ?? "react", timer: draft.timer ?? settings?.modes.timer ?? "context" };
  const setMode = (key: keyof CareModes, value: Mode) => {
    setDraft((cur) => ({ ...cur, [key]: value }));
    void care({ cwd, agentId: leadId, action: "set", modes: { [key]: value } })
      .then(() => q.refetch())
      .catch((e) => toast.error(errText(e)))
      .finally(() => setDraft((cur) => ({ ...cur, [key]: undefined })));
  };
  const nextTimer = () => {
    const at = TIMER_CHOICES.indexOf(settings?.timerMin ?? 30);
    void doCare("timer", { action: "set", timerMin: TIMER_CHOICES[(at + 1) % TIMER_CHOICES.length]! });
  };
  const archiveIn = s.care?.archiveAt ? Math.max(0, Math.ceil((Date.parse(s.care.archiveAt) - now) / 1000)) : null;

  const thread = (th: (typeof s.threads)[number], i: number) => {
    const where = `${th.path}${th.line ? `:${th.line}` : ""}`;
    const key = th.id ?? `${th.path}:${th.line ?? 0}`;
    const url = th.path ? editorUrl(editor, `${root}/${th.path}`, th.line) : null;
    const head = (
      <Text numberOfLines={1} style={{ fontFamily: MONO, color: c.foregroundMuted, fontSize: 11 }}>
        {where}
      </Text>
    );
    return (
      <View key={`${key}:${i}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 2 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          {url ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={t("Open {target} in {editor}", { target: where, editor })}
              onPress={() => void openExternal(url).catch((e) => toast.error(errText(e)))}
              style={(st) => [{ alignSelf: "flex-start", opacity: (st as Hover).hovered ? 0.7 : 1 } as ViewStyle, press]}
            >
              {head}
            </Pressable>
          ) : (
            head
          )}
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {`${th.author}: ${th.body}`}
          </Text>
        </View>
        {open && leadId ? (
          <FixButton c={c} queued={queued.has(`thread:${key}`)} busy={busy === `thread:${key}`} disabled={!!busy} onPress={() => void doFix([{ kind: "thread", key }], `thread:${key}`)} label={t("Fix this review comment: {where}", { where })} />
        ) : null}
      </View>
    );
  };

  const checkRow = (ch: (typeof failing)[number]) => {
    const url = webUrl(ch.url);
    return (
      <View key={ch.name} style={{ gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="CircleX" size={14} color={c.statusDanger} />
          <Pressable
            accessibilityRole={url ? "link" : "text"}
            disabled={!url}
            onPress={() => url && void openExternal(url).catch((e) => toast.error(errText(e)))}
            style={{ flex: 1, minWidth: 0 }}
          >
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12, fontFamily: MONO }}>
              {ch.name}
            </Text>
          </Pressable>
          {open && leadId ? (
            <FixButton c={c} queued={queued.has(`check:${ch.name}`)} busy={busy === `check:${ch.name}`} disabled={!!busy} onPress={() => void doFix([{ kind: "check", name: ch.name }], `check:${ch.name}`)} label={t("Fix the failing check {name}", { name: ch.name })} />
          ) : null}
        </View>
        {ch.excerpt ? (
          <View style={{ marginLeft: 22, paddingVertical: 6, paddingHorizontal: 9, borderRadius: R.control - 2, backgroundColor: k.code, ...ring(k.line2) }}>
            <Text numberOfLines={3} selectable style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
              {ch.excerpt.split("\n").filter((l) => l.trim()).slice(-3).join("\n")}
            </Text>
          </View>
        ) : null}
      </View>
    );
  };

  // Merge: held by a skipped test, and a second tap to go past the hold.
  const heldLabel = hold.counts ? heldText(t, hold.counts) : hold.n === 1 ? t("Held: 1 skipped test") : t("Held: {n} skipped tests", { n: hold.n });
  // Only skipped tests: the 1.12 words. Anything else (a secret, hidden characters, a lookalike package, a data risk) says so plainly.
  const onlySkips = !hold.counts || (hold.counts.skipped ?? 0) >= hold.n;
  const mergeControl = (() => {
    if (!open) return null;
    if (hold.n > 0 && !blocked) {
      return mergeArm.armed ? (
        <>
          <Chip c={c} icon="GitMerge" label={t("Tap again: merge anyway")} active disabled={!!busy} onPress={() => void doMerge(true)} accessibilityLabel={t("Merge anyway: a line goes in the thread and on the PR")} />
          <Chip c={c} label={t("Cancel")} onPress={mergeArm.disarm} />
        </>
      ) : (
        <Chip c={c} icon="CirclePause" label={heldLabel} onPress={mergeArm.arm} accessibilityLabel={onlySkips ? t("A skipped test holds the merge. Tap to merge anyway.") : t("Something in this change holds the merge. Tap to merge anyway.")} />
      );
    }
    return mergeArm.armed ? (
      <>
        <Chip c={c} icon="GitMerge" label={t("Tap again to merge")} active disabled={blocked} onPress={() => void doMerge(false)} accessibilityLabel={t("Squash-merge with the GitHub CLI")} />
        <Chip c={c} label={t("Cancel")} onPress={mergeArm.disarm} />
      </>
    ) : (
      <Chip c={c} icon="GitMerge" label={t("Merge")} busy={busy === "merge"} disabled={blocked} onPress={mergeArm.arm} accessibilityLabel={t("Squash-merge with the GitHub CLI")} />
    );
  })();

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} trailing={<IconButton c={c} icon="RefreshCw" label={t("Refresh the PR")} size={22} onPress={() => void q.refetch()} />}>
        {t("Pull request")}
      </Label>
      <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden", padding: 4, gap: 0 }]}>
        <Sheen c={c} />
        <Pressable
          accessibilityRole={prUrl ? "link" : "text"}
          accessibilityLabel={t("Open PR #{n} on GitHub", { n: pr.number })}
          disabled={!prUrl}
          onPress={() => prUrl && void openExternal(prUrl).catch((e) => toast.error(errText(e)))}
          style={(st) => ({ gap: 2, padding: 8, borderRadius: R.control, backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent" })}
        >
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
            {`#${pr.number} ${pr.title}`}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
            {[pr.draft ? t("draft") : pr.state.toLowerCase(), pr.review ? pr.review.toLowerCase().replace(/_/g, " ") : null, pr.mergeable === "CONFLICTING" ? t("conflicts") : null].filter(Boolean).join("  ·  ")}
          </Text>
        </Pressable>
        <View style={{ height: 1, marginHorizontal: 8, backgroundColor: hairline(c) }} />
        <View style={{ gap: 8, padding: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            {checks.pending && !checks.failing ? (
              <View style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center" }}>
                <PixelLoader color={tone} size={2.5} />
              </View>
            ) : (
              <Icon name={checks.failing ? "CircleX" : "CircleCheck"} size={13} color={tone} />
            )}
            <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, fontFamily: SANS }}>
              {[
                checks.passing ? t("{n} passing", { n: checks.passing }) : null,
                checks.failing ? t("{n} failing", { n: checks.failing }) : null,
                checks.pending ? t("{n} running", { n: checks.pending }) : null,
              ]
                .filter(Boolean)
                .join(", ") || t("No checks")}
            </Text>
            {open && leadId && problems > 1 ? (
              <Button
                c={c}
                size="xs"
                variant="primary"
                icon="Wrench"
                label={t("Fix all ({n})", { n: problems })}
                busy={busy === "all"}
                disabled={!!busy || (failing.every((ch) => queued.has(`check:${ch.name}`)) && s.threads.every((th) => queued.has(`thread:${th.id ?? `${th.path}:${th.line ?? 0}`}`)))}
                onPress={() => void doFix([], "all")}
                accessibilityLabel={t("Send every failing check and review comment as one message")}
              />
            ) : null}
          </View>
          {failing.length ? (
            <View style={{ gap: 8 }}>
              {(allChecks ? failing : failing.slice(0, SHOWN)).map(checkRow)}
              {failing.length > SHOWN ? <MoreLink c={c} open={allChecks} n={failing.length} onPress={() => setAllChecks((v) => !v)} /> : null}
            </View>
          ) : null}
          {s.threads.length ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{s.threads.length === 1 ? t("1 unresolved review comment") : t("{n} unresolved review comments", { n: s.threads.length })}</Text>
              {s.threads.slice(0, SHOWN).map(thread)}
              {s.threads.length > SHOWN ? (
                <>
                  <Fold open={allThreads} gap={4}>
                    {s.threads.slice(SHOWN).map((th, i) => thread(th, SHOWN + i))}
                  </Fold>
                  <MoreLink c={c} open={allThreads} n={s.threads.length} onPress={() => setAllThreads((v) => !v)} />
                </>
              ) : null}
            </View>
          ) : null}
          {queued.size ? <QueuedTag c={c} long /> : null}
          {s.watching ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={{ flex: 1, minWidth: 120, color: accentInk(c), fontSize: 11.5, fontFamily: SANS }}>{t("Watching until green · {n}/{max} fixes sent", { n: s.watching.attempts, max: s.watching.max })}</Text>
              <Chip
                c={c}
                icon="EyeOff"
                label={t("Stop watching")}
                busy={busy === "unwatch"}
                disabled={!!busy}
                onPress={() =>
                  void guard("unwatch", async () => {
                    const r = await legacy({ cwd, agentId: leadId, action: "unwatch" });
                    toast.show(r.message);
                    await q.refetch();
                  })
                }
              />
            </View>
          ) : null}
        </View>
      </View>

      {open ? (
        <View style={[{ gap: 10, padding: 12, borderRadius: R.card }, on ? { backgroundColor: soft(c, c.statusSuccess) } : { ...ring(k.line) }]}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: on ? alpha(c.statusSuccess, 0.16) : k.well, ...(on ? null : ring(k.line2)) }}>
              <Icon name="Binoculars" size={15} color={on ? c.statusSuccess : c.foregroundMuted} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Look after this PR")}</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                {s.care?.merged ? t("Merged. Nothing left to look after.") : !on ? t("Faro waits on CI and reviews for you, and wakes the thread when something lands.") : wait ? waitTitle(wait.what, pr.number, t) : t("Looking at #{n} every couple of minutes.", { n: pr.number })}
              </Text>
            </View>
            <Switch
              c={c}
              value={on}
              disabled={!!busy || !leadId}
              label={t("Look after this PR")}
              onChange={(next) => void doCare("care", { action: next ? "on" : "off" })}
            />
          </View>
          {on && wait && !s.care?.merged ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Icon name={wait.what === "you" ? "CircleAlert" : wait.what === "ready" ? "CircleCheck" : "Hourglass"} size={14} color={wait.what === "you" ? c.statusWarning : wait.what === "ready" ? c.statusSuccess : c.foregroundMuted} />
              <Text style={{ flex: 1, minWidth: 120, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{wakesText(wait.wakes, t)}</Text>
              <Button c={c} size="xs" variant="ghost" icon="RefreshCw" label={t("Check now")} busy={busy === "check"} disabled={!!busy} onPress={() => void doCare("check", { action: "check" })} />
            </View>
          ) : null}
          <Fold open={on && !s.care?.merged} gap={10}>
            <View style={{ gap: 8 }}>
              <EventRow c={c} icon="CircleCheck" label={t("CI finishes")} value={modes.ci} busy={!!busy} onChange={(v) => setMode("ci", v)} />
              <EventRow c={c} icon="MessageCircle" label={t("A review arrives")} value={modes.review} busy={!!busy} onChange={(v) => setMode("review", v)} />
              <EventRow
                c={c}
                icon="Timer"
                label={t("Every {n} min", { n: settings?.timerMin ?? 30 })}
                hint={t("Tap to change how often")}
                value={modes.timer}
                busy={!!busy}
                onChange={(v) => setMode("timer", v)}
                onLabel={nextTimer}
              />
              <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: SANS }}>{t("React wakes the thread to handle it. As context keeps it for the next turn. Ignore only updates this tab.")}</Text>
            </View>
            <View style={{ height: 1, backgroundColor: hairline(c) }} />
            <OptionRow
              c={c}
              title={t("Merge when ready")}
              sub={t("Squash into the base once checks pass and the review is approved. Off until you turn it on.")}
              note={
                s.care?.held ? (
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 2 }}>
                    <Icon name="CirclePause" size={13} color={c.statusWarning} />
                    <Text style={{ flex: 1, color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{s.care.held}</Text>
                  </View>
                ) : null
              }
              value={!!settings?.autoMerge}
              busy={!!busy}
              onChange={(v) => void doCare("auto", { action: "set", autoMerge: v })}
            />
            <OptionRow
              c={c}
              title={t("Archive the thread on merge")}
              sub={t("A minute after it merges, with an Undo: Paseo can't unarchive. Off until you turn it on.")}
              value={!!settings?.archiveOnMerge}
              busy={!!busy}
              onChange={(v) => void doCare("arch", { action: "set", archiveOnMerge: v })}
            />
          </Fold>
          {s.care?.merged && archiveIn !== null ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name="Archive" size={14} color={c.foregroundMuted} />
              <Text style={{ flex: 1, color: c.foreground, fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t("Archiving this thread in {s} s", { s: archiveIn })}</Text>
              <Button c={c} size="xs" variant="secondary" icon="Undo2" label={t("Undo")} busy={busy === "undo"} disabled={!!busy} onPress={() => void doCare("undo", { action: "cancel-archive" })} />
            </View>
          ) : null}
        </View>
      ) : null}

      {open ? (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{mergeControl}</View>
          {hold.n > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={{ flex: 1, minWidth: 140, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{onlySkips ? t("A skipped test holds the merge until you decide: unskip and fix it, or keep it skipped with a reason.") : t("{what} holds the merge until you decide: fix it, or keep it with a reason.", { what: heldLabel.replace(/^[^:]*:\s*/, "") })}</Text>
              {onOpenChanges ? <Button c={c} size="xs" variant="ghost" label={t("Decide")} onPress={onOpenChanges} /> : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** "Show all (n)" under a list cut to its first few. */
function MoreLink({ c, open, n, onPress }: { c: Colors; open: boolean; n: number; onPress: () => void }) {
  const t = useT();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} onPress={onPress} style={(st) => ({ alignSelf: "flex-start", paddingVertical: 2, opacity: (st as Hover).hovered ? 0.7 : 1 })}>
      <Text style={{ color: accentInk(c), fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{open ? t("Show fewer") : t("Show all ({n})", { n })}</Text>
    </Pressable>
  );
}


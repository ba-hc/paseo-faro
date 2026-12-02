/**
 * "Tests for this change" (Faro 1.16), for the Overview panel's Checks tab: the test files that import the
 * code the last turn (or the branch) changed, read from the repo's own imports on the daemon with no model.
 * Each file shows on its own line and, on a tap, the chain that leads from it to the change. Under the list,
 * the command that runs just those, with Run these (once, in a throwaway copy, with a Stop) and Tell the
 * agent (queued behind its turn). When a file every test depends on changed it says "Run everything" and
 * why, and when the folder is too big it says so. Nothing runs until you tap.
 *
 * `<AffectedSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} />`
 * goes right after the project check card on the Checks tab.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { affectedTitle, chainText } from "../shared/affected";
import { affectedRead, affectedRun, affectedStop, affectedTell, type AffectedView } from "../shared/affected-contracts";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { Chevron, Fold } from "./motion";
import { MONO, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, Elapsed, Label, LinkButton, Segmented, Tag, ring, soft } from "./ui";

/** Test files that show before "Show all". */
const SHOWN = 8;
type Scope = "turn" | "branch";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** A sentence of explanation under a label. */
const note = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS });
const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS });

/** A command or a few lines of output, in a quiet well. */
function Well({ c, label, text, prompt }: { c: Colors; label?: string; text: string; prompt?: boolean }) {
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  return (
    <View style={{ gap: 4 }}>
      {label ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{label}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {prompt ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text> : null}
        <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string }): string {
  return step.code === "run" ? t("Running the tests that reach your change") : t("Making a copy of the repo");
}

/** One test file, and on a tap the chain from it to the change. */
function TestRow({ c, t, test, open, onToggle }: { c: Colors; t: Translate; test: AffectedView["tests"][number]; open: boolean; onToggle: () => void }) {
  const own = test.chain.length <= 1;
  return (
    <View style={{ gap: 3 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={t("{path}: show how it reaches the change", { path: test.path })}
        onPress={onToggle}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minHeight: 22 }}
      >
        <View style={{ paddingTop: 2 }}>
          <Chevron open={open} color={c.foregroundMuted} size={12} from={-90} to={0} />
        </View>
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 17, fontWeight: "600", fontFamily: MONO }}>{test.path}</Text>
      </Pressable>
      <Fold open={open} gap={2}>
        <Text selectable style={{ paddingLeft: 18, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 17, fontFamily: own ? SANS : MONO }}>
          {own ? t("This test file changed itself.") : chainText(test.chain)}
        </Text>
      </Fold>
    </View>
  );
}

/** The last run: passed or failed, how long, how many files, and what the command printed when it failed. */
function RunResult({ c, t, r }: { c: Colors; t: Translate; r: NonNullable<AffectedView["result"]> }) {
  const tone = r.ok ? c.statusSuccess : c.statusDanger;
  const title = r.ok ? t("Passed in {s} s", { s: r.secs }) : r.timedOut ? t("Timed out after 5 min") : t("Failed in {s} s", { s: r.secs });
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={r.ok ? "CircleCheck" : "CircleX"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
          <Text style={meta(c)}>{r.files === 1 ? t("1 test file ran, in a copy of your files") : t("{n} test files ran, in a copy of your files", { n: r.files })}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(r.at)}</Text>
      </View>
      {!r.ok ? <Well c={c} label={t("What the command printed")} text={r.tail} /> : null}
      {!r.ok ? <Text style={meta(c)}>{t("A copy has no ignored files such as .env, so a failure can come from that.")}</Text> : null}
    </View>
  );
}

export function AffectedSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(affectedRead);
  const run = useRpc(affectedRun);
  const stop = useRpc(affectedStop);
  const tell = useRpc(affectedTell);
  const [picked, setPicked] = useState<Scope | null>(null);
  /** Last turn when the agent has kept one, else the branch: known only once the daemon has answered. */
  const [auto, setAuto] = useState<Scope>(agentId ? "turn" : "branch");
  const [busy, setBusy] = useState(false);
  const [telling, setTelling] = useState(false);
  const [told, setTold] = useState("");
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const scope = picked ?? auto;
  const q = useQuery({
    queryKey: ["faro-affected", hostId, workspaceId, cwd, agentId ?? "", scope],
    queryFn: () => read({ cwd, scope, agentId }),
    enabled: !!cwd,
    // While a run is under way, look every couple of seconds; otherwise a slow look is enough.
    refetchInterval: (query) => (query.state.data?.job ? 2000 : 20_000),
    // Choosing the other scope keeps the card where it is until the new answer comes.
    placeholderData: (previous) => previous,
    retry: false,
  });
  const d = q.data;
  const turns = d?.turns ?? 0;
  useEffect(() => {
    if (d && !picked && d.turns === 0 && auto === "turn") setAuto("branch");
  }, [d, picked, auto]);

  if (!d) return q.isLoading ? <Skeleton c={c} kind="lines" rows={3} label={t("Loading")} /> : null;

  const job = d.job;
  const result = d.result;
  const title = affectedTitle(d);
  const tone = d.everything ? c.statusWarning : undefined;
  const tag = title ? <Tag c={c} tone={tone} label={t(title.key, title.vars)} /> : undefined;
  const signature = d.everything ? `everything:${d.everything.file}` : d.tests.map((x) => x.path).join("|");
  const sent = told === signature;
  const shown = all ? d.tests : d.tests.slice(0, SHOWN);
  const unlisted = d.total - d.tests.length;

  const runThese = async () => {
    if (busy || job) return;
    setBusy(true);
    try {
      const r = await run({ cwd, scope, agentId });
      toast[r.ok ? "show" : "error"](t(r.message));
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const stopIt = async () => {
    try {
      const r = await stop({ cwd });
      toast[r.ok ? "show" : "error"](t(r.message));
      await q.refetch();
    } catch (e) {
      toast.error(errText(e));
    }
  };

  const tellIt = async () => {
    if (!agentId || telling) return;
    setTelling(true);
    try {
      const r = await tell({ cwd, agentId, scope });
      if (r.ok) setTold(signature);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (alive.current) setTelling(false);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} small trailing={tag}>
        {t("Tests for this change")}
      </Label>
      <Text style={note(c)}>{t("Which test files import the code that changed, read from the repo's imports on this computer. No model, and nothing runs until you tap.")}</Text>
      {turns > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Segmented
            c={c}
            stretch={false}
            label={t("Compare with")}
            value={scope}
            onChange={(next) => {
              setPicked(next);
              setAll(false);
            }}
            options={[
              { key: "turn", label: t("Last turn") },
              { key: "branch", label: t("Branch") },
            ]}
          />
        </View>
      ) : null}

      {d.tooBig ? (
        <Text style={note(c)}>{t(d.tooBig.key, { n: d.tooBig.n.toLocaleString() })}</Text>
      ) : d.everything ? (
        <View style={{ gap: 4, padding: 10, borderRadius: 9, backgroundColor: soft(c, c.statusWarning) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Icon name="Layers" size={14} color={c.statusWarning} />
            <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t("Run everything")}</Text>
          </View>
          <Text style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{t(d.everything.key, { file: d.everything.file, n: d.everything.n })}</Text>
          <Text style={meta(c)}>{t("Run the project check above rather than a subset.")}</Text>
        </View>
      ) : d.tests.length ? (
        <View style={{ gap: 8 }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{d.total === 1 ? t("1 test file reaches this change") : t("{n} test files reach this change", { n: d.total })}</Text>
            <Text style={meta(c)}>{d.changed === 1 ? t("1 file changed") : t("{n} files changed", { n: d.changed })}</Text>
          </View>
          <View style={{ gap: 6 }}>
            {shown.map((x) => (
              <TestRow key={x.path} c={c} t={t} test={x} open={!!opened[x.path]} onToggle={() => setOpened((cur) => ({ ...cur, [x.path]: !cur[x.path] }))} />
            ))}
            {all && unlisted > 0 ? <Text style={meta(c)}>{t("and {n} more", { n: unlisted })}</Text> : null}
          </View>
          {d.tests.length > SHOWN ? (
            <View style={{ alignSelf: "flex-start" }}>
              <LinkButton c={c} label={all ? t("Show fewer") : t("Show all ({n})", { n: d.total })} onPress={() => setAll((v) => !v)} />
            </View>
          ) : null}
        </View>
      ) : (
        <Text style={note(c)}>{t(d.why ?? "No test file imports the code that changed. A test that runs it as a program, or reads a file when it runs, isn't found this way.")}</Text>
      )}

      {d.note ? <Text style={meta(c)}>{t(d.note)}</Text> : null}

      {d.commands.length && !d.everything && !d.tooBig ? (
        <View style={{ gap: 6 }}>
          {d.commands.map((cmd) => (
            <Well key={`${cmd.runner}:${cmd.dir}`} c={c} label={d.commands.length > 1 ? cmd.runner : t("Runs:")} text={cmd.dir ? `cd ${cmd.dir} && ${cmd.text}` : cmd.text} prompt />
          ))}
        </View>
      ) : null}
      {d.noCommand && !d.everything && !d.tooBig ? <Text style={meta(c)}>{t(d.noCommand)}</Text> : null}
      {d.blocked && d.commands.length ? <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t(d.blocked)}</Text> : null}

      {(d.commands.length && !d.everything && !d.tooBig) || (agentId && d.canTell) ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {d.commands.length && !d.everything && !d.tooBig ? (
            <Button
              c={c}
              size="sm"
              variant="secondary"
              icon="Play"
              label={t("Run these")}
              busy={busy || !!job}
              disabled={!d.runnable || !!job || busy}
              onPress={() => void runThese()}
              accessibilityLabel={t("Run these: run the command once in a throwaway copy; nothing in your folder changes")}
            />
          ) : null}
          {agentId && d.canTell ? (
            <Button
              c={c}
              size="sm"
              variant="secondary"
              icon="Send"
              label={sent ? t("Told") : t("Tell the agent")}
              busy={telling}
              disabled={telling || sent}
              onPress={() => void tellIt()}
              accessibilityLabel={d.everything ? t("Tell the agent: run the project check rather than a subset") : t("Tell the agent: run these test files while it works and the project check at the end")}
            />
          ) : null}
        </View>
      ) : null}
      {d.commands.length && !d.everything && !d.tooBig ? <Text style={meta(c)}>{t("One run, in a throwaway copy: 5 minutes at most. Nothing is pushed or sent, and your files aren't touched. Tell the agent goes in at the end of the turn if it is working.")}</Text> : null}

      {job ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
          <Icon name="LoaderCircle" size={13} color={c.accent} />
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {job.stopping ? t("Stopping…") : stepText(t, job.step)}
          </Text>
          <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
          <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the copy is removed")} />
        </View>
      ) : null}
      {result ? <RunResult c={c} t={t} r={result} /> : null}
      <Text style={{ ...meta(c), color: alpha(c.foregroundMuted, 0.9) }}>{t("Found through imports. A test that runs your code as a program, or reads a file when it runs, isn't linked to it this way.")}</Text>
    </View>
  );
}

/**
 * "Does it start?" (Faro 1.16), for the Overview panel's Checks tab: tests can pass while the app no
 * longer starts. On your tap Faro starts your app from a throwaway copy on a free port, waits until it
 * is up, asks it for a page on this computer and says whether it started. When it didn't, it tries the
 * same on the change's base, so you know whether the change broke it. Nothing runs until you tap
 * Start it; the command is shown first, and a run is polled every couple of seconds with the time it
 * has taken and a Stop that ends it at once.
 *
 * `<BootSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} />` goes
 * right after `<CoverageSection … />` on the Checks tab.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { baseTitle, bootTitle, bootWhy, type BootVerdict } from "../shared/boot";
import { bootRun, bootState, bootStop, bootTell, type BootResult } from "../shared/boot-contracts";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { MONO, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { Button, Elapsed, Label, Tag, ring, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Green when it started; amber for a page that fails or a check that can't tell; red when it doesn't start. */
function verdictTone(c: Colors, v: BootVerdict): string {
  if (v === "starts") return c.statusSuccess;
  if (v === "no-start") return c.statusDanger;
  if (v === "page-fails") return c.statusWarning;
  return c.foregroundMuted;
}

const verdictIcon = (v: BootVerdict): string => (v === "starts" ? "CircleCheck" : v === "no-start" ? "ShieldX" : v === "page-fails" ? "TriangleAlert" : "ShieldQuestion");

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string; detail: string; base: boolean }): string {
  const text =
    step.code === "start"
      ? t("Starting your app")
      : step.code === "wait"
        ? step.detail
          ? t("Waiting for {url}", { url: step.detail })
          : t("Waiting for it to come up")
        : step.code === "ask"
          ? t("Asking for {path}", { path: step.detail || "/" })
          : t("Making a copy of the repo");
  return step.base ? t("{step}, at the base", { step: text }) : text;
}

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

type Page = BootResult["pages"][number];

const pageError = (t: Translate, e: Page["error"]): string => (e === "timeout" ? t("No answer in 5 seconds") : e === "refused" ? t("Nothing was listening") : e === "reset" ? t("Closed the connection") : t("Couldn't ask"));

/** One page it was asked for: the path, what answered (or how it ended) and how long it took. */
function PageRow({ c, t, p }: { c: Colors; t: Translate; p: Page }) {
  const tone = p.status === null ? (p.error === "timeout" ? c.statusWarning : c.statusDanger) : p.status >= 500 ? c.statusDanger : p.status < 300 ? c.statusSuccess : undefined;
  const took = p.ms >= 1000 ? t("{n} s", { n: (p.ms / 1000).toFixed(1) }) : t("{n} ms", { n: p.ms });
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text selectable numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
        {p.path}
      </Text>
      <Tag c={c} tone={tone} label={p.status !== null ? String(p.status) : pageError(t, p.error)} />
      <Text style={{ ...meta(c), fontVariant: ["tabular-nums"] }}>{took}</Text>
    </View>
  );
}

/** How it came to be ready, in a sentence. */
function readyText(t: Translate, d: BootResult): string {
  if (d.readyBy === "url") return t("Ready in {n} s, from the address it printed", { n: d.secs });
  if (d.readyBy === "pattern") return t("Ready in {n} s, from your ready pattern", { n: d.secs });
  if (d.readyBy === "port") return t("Ready in {n} s, when its port answered", { n: d.secs });
  return t("Waited {n} s", { n: d.secs });
}

/** The result of a run: the verdict in words, each page, what it printed, the base, and what to tell the agent. */
export function BootView({ c, d, cwd, agentId }: { c: Colors; d: BootResult; cwd: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(bootTell);
  const k = neutral(isLight(c.surface0));
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const tone = verdictTone(c, d.verdict);
  const send = async () => {
    if (!agentId || busy) return;
    setBusy(true);
    try {
      const r = await tell({ cwd, agentId });
      if (r.ok) setTold(true);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const base = d.base;
  const baseTone = base && (base.verdict === "starts" || base.verdict === "page-fails") ? c.statusWarning : c.foregroundMuted;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={verdictIcon(d.verdict)} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t(bootTitle(d.verdict))}</Text>
          <Text style={meta(c)}>{t(d.why, d.vars)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {d.pages.length ? (
        <View style={{ gap: 6, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
          {d.pages.map((p) => (
            <PageRow key={p.path} c={c} t={t} p={p} />
          ))}
        </View>
      ) : null}
      <Text style={meta(c)}>
        {readyText(t, d)}
        {d.url ? ` · ${d.url}` : ""}
      </Text>
      {d.lines.length ? <Well c={c} label={t("What it printed")} text={d.lines.join("\n")} /> : null}
      {d.left ? <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("Something still answers on its port after Faro stopped it. A process may be left running.")}</Text> : null}
      {base ? (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name={base.verdict === "no-start" ? "ShieldX" : base.verdict === "inconclusive" ? "ShieldQuestion" : "CircleCheck"} size={13} color={baseTone} />
            <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t(baseTitle(base.verdict))}</Text>
            <Text style={{ ...meta(c), fontFamily: MONO }}>{base.commit}</Text>
          </View>
          {base.verdict !== "starts" && base.lines.length ? <Well c={c} label={t("What it printed on the base")} text={base.lines.join("\n")} /> : null}
        </View>
      ) : d.baseWhy ? (
        <Text style={meta(c)}>{t(d.baseWhy)}</Text>
      ) : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={t("Tell the agent: it didn't start, with the lines it printed and whether it started before this change")} />
          <Text style={{ flex: 1, minWidth: 140, ...meta(c) }}>{t("Sends what it printed and whether it started before this change. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── The Checks tab ─────────────────────────────────────────────────────────────────────────────

export function BootSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const state = useRpc(bootState);
  const run = useRpc(bootRun);
  const stop = useRpc(bootStop);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const q = useQuery({
    queryKey: ["faro-boot", hostId, workspaceId, cwd],
    queryFn: () => state({ cwd }),
    enabled: !!cwd,
    // While a run is under way, look every couple of seconds; otherwise a slow look is enough.
    refetchInterval: (query) => (query.state.data?.job ? 2000 : 20_000),
    retry: false,
  });
  const d = q.data;
  const job = d?.job ?? null;
  const command = d?.setup?.command ?? null;

  const begin = async () => {
    if (busy || job) return;
    setBusy(true);
    try {
      const r = await run({ cwd });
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

  if (!d) return q.isLoading ? <Skeleton c={c} kind="lines" rows={3} label={t("Loading")} /> : null;

  const result = d.result;
  const tag = result ? <Tag c={c} tone={verdictTone(c, result.verdict)} label={t(bootTitle(result.verdict))} /> : undefined;

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} small trailing={tag}>
        {t("Does it start?")}
      </Label>
      <Text style={note(c)}>{t("Tests can pass while the app no longer starts. This starts it from a throwaway copy on a free port, asks it for a page on this computer and says whether it came up.")}</Text>
      {d.setup ? (
        <>
          <Well c={c} label={t("Runs:")} text={d.setup.command} prompt />
          <Text style={meta(c)}>{t("Found in {source}", { source: d.setup.source })}</Text>
        </>
      ) : (
        <>
          <Text style={note(c)}>{t(d.why ?? bootWhy.noCommand)}</Text>
          {d.why === bootWhy.noCommand ? (
            <>
              <Text style={meta(c)}>{t("Faro starts a package.json dev or start script, or Django's runserver, and never installs anything. For anything else, trust a config with this in it:")}</Text>
              <Well c={c} text={'{ "boot": { "command": "…", "url": "http://localhost:$PORT/" } }'} />
            </>
          ) : null}
        </>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          c={c}
          size="sm"
          variant="secondary"
          icon="Play"
          label={t("Start it")}
          busy={busy || !!job}
          disabled={!d.setup || !!job || busy}
          onPress={() => void begin()}
          accessibilityLabel={command ? t("Start it: run {command} once in a throwaway copy; nothing in your folder changes", { command }) : t("Start it")}
        />
      </View>
      {d.setup ? (
        <>
          <Text style={meta(c)}>{t("It runs your app's own start command in a copy for at most {n} seconds. Your app may reach the network the way it does when you run it. Nothing is sent by Faro, which only asks the app for pages on this computer.", { n: d.setup.seconds })}</Text>
          <Text style={meta(c)}>{t("The copy has no .env file. To give it one, list it in worktree.copyFiles in .faro/config.json.")}</Text>
        </>
      ) : null}
      {job ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
          <Icon name="LoaderCircle" size={13} color={c.accent} />
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {job.stopping ? t("Stopping…") : stepText(t, job.step)}
          </Text>
          <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
          <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the app is stopped and the copy is removed")} />
        </View>
      ) : null}
      {result ? <BootView c={c} d={result} cwd={cwd} agentId={agentId} /> : null}
    </View>
  );
}

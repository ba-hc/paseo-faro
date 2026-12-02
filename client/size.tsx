/**
 * "Build size" (Faro 1.17), for the Overview panel's Checks tab: agents add dependencies and code that
 * quietly make a web app heavier. On your tap Faro builds the old code and your files, each in a
 * throwaway copy, and compares what the builds wrote, file by file, gzipped as a browser downloads it:
 * the change in words, a bar for each kind of file, the files that changed most, the new and removed
 * ones, and how long each build took. Nothing runs until you tap Compare builds; the command is shown
 * first, and a run is polled every couple of seconds with the time it has taken and a Stop that ends it
 * at once.
 *
 * `<SizeSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} />` goes
 * right after `<BootSection … />` on the Checks tab.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { ROUGH_NOTE, SKIPPED_NOTE, bytesWords, deltaWords, percentWords, shownName, sizeTitles, sizeWhy, type SizeKind, type SizeVerdict } from "../shared/size";
import { sizeRun, sizeState, sizeStop, sizeTell, type SizeResult } from "../shared/size-contracts";
import { Skeleton } from "./flair";
import { useT, type Translate } from "./i18n";
import { MONO, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, Elapsed, Label, LinkButton, Tag, ring, soft } from "./ui";

/** Changed files that show before "Show all". */
const FILES_SHOWN = 8;
/** New and removed files that show under their own heading. */
const OTHERS_SHOWN = 5;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Amber when the download grew, green when it shrank; the rest is quiet. */
function verdictTone(c: Colors, v: SizeVerdict): string | undefined {
  if (v === "bigger") return c.statusWarning;
  if (v === "smaller") return c.statusSuccess;
  return undefined;
}

const verdictIcon = (v: SizeVerdict): string => (v === "bigger" ? "ArrowUp" : v === "smaller" ? "ArrowDown" : v === "same" ? "CircleCheck" : "ShieldQuestion");

/** What a running job says it is doing, in the reader's words. */
function stepText(t: Translate, step: { code: string }): string {
  switch (step.code) {
    case "build-old":
      return t("Building the old code");
    case "read-old":
      return t("Measuring what the old build wrote");
    case "copy-new":
      return t("Making a copy of your files");
    case "build-new":
      return t("Building your files");
    case "read-new":
      return t("Measuring what your build wrote");
    default:
      return t("Making a copy of the old code");
  }
}

function kindLabel(t: Translate, kind: SizeKind): string {
  switch (kind) {
    case "js":
      return t("JavaScript");
    case "css":
      return t("CSS");
    case "html":
      return t("HTML");
    case "wasm":
      return t("WebAssembly");
    case "fonts":
      return t("Fonts");
    case "images":
      return t("Images");
    default:
      return t("Other");
  }
}

/** A sentence of explanation under a label. */
const note = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS });
const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS });
const small = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500" as const, fontFamily: SANS });

/** A command or a few lines of output, in a quiet well. */
function Well({ c, label, text, prompt }: { c: Colors; label?: string; text: string; prompt?: boolean }) {
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  return (
    <View style={{ gap: 4 }}>
      {label ? <Text style={small(c)}>{label}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {prompt ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text> : null}
        <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

/** What changed, in the tone it deserves. */
const toneOf = (c: Colors, delta: number): string => (delta > 0 ? c.statusWarning : delta < 0 ? c.statusSuccess : c.foregroundMuted);

/** A bar for each kind of file: the old size above (quiet), the new size below, the same scale for all. */
function Kinds({ c, t, kinds }: { c: Colors; t: Translate; kinds: SizeResult["kinds"] }) {
  const rows = kinds.filter((k) => k.old.gzip > 0 || k.now.gzip > 0);
  const most = Math.max(1, ...rows.map((k) => Math.max(k.old.gzip, k.now.gzip)));
  if (!rows.length) return null;
  const fill = (n: number): `${number}%` => `${Math.max(n > 0 ? 2 : 0, Math.round((n / most) * 100))}%`;
  return (
    <View style={{ gap: 7 }}>
      <Text style={small(c)}>{t("By kind of file")}</Text>
      {rows.map((k) => {
        const delta = k.now.gzip - k.old.gzip;
        const label = kindLabel(t, k.kind);
        return (
          <View
            key={k.kind}
            accessible
            accessibilityLabel={t("{kind}: {old} before, {now} now", { kind: label, old: bytesWords(k.old.gzip), now: bytesWords(k.now.gzip) })}
            style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
          >
            <Text numberOfLines={1} style={{ width: 84, color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>
              {label}
            </Text>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.22), width: fill(k.old.gzip) }} />
              <View style={{ height: 4, borderRadius: 2, backgroundColor: delta === 0 ? alpha(c.foreground, 0.5) : toneOf(c, delta), width: fill(k.now.gzip) }} />
            </View>
            <Text style={{ width: 58, textAlign: "right", color: c.foreground, fontSize: 11.5, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{bytesWords(k.now.gzip)}</Text>
            <Text style={{ width: 62, textAlign: "right", color: toneOf(c, delta), fontSize: 11.5, fontWeight: "600", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{delta === 0 ? "" : deltaWords(delta)}</Text>
          </View>
        );
      })}
      <View style={{ flexDirection: "row", gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.22) }} />
          <Text style={meta(c)}>{t("Before")}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.5) }} />
          <Text style={meta(c)}>{t("Now")}</Text>
        </View>
      </View>
    </View>
  );
}

type Changed = SizeResult["changes"][number];

/** One file: its name with the hash out, and how its download changed. */
function FileRow({ c, t, f }: { c: Colors; t: Translate; f: Changed }) {
  const detail =
    f.status === "added" ? t("New, {size}", { size: bytesWords(f.now?.gzip ?? 0) }) : f.status === "removed" ? t("Removed, was {size}", { size: bytesWords(f.old?.gzip ?? 0) }) : `${bytesWords(f.old?.gzip ?? 0)} → ${bytesWords(f.now?.gzip ?? 0)}`;
  return (
    <View style={{ gap: 1 }}>
      <Text selectable numberOfLines={2} style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: MONO }}>
        {shownName(f.name)}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ ...meta(c), fontVariant: ["tabular-nums"] }}>{detail}</Text>
        <Text style={{ color: toneOf(c, f.delta), fontSize: 11.5, fontWeight: "600", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{deltaWords(f.delta)}</Text>
      </View>
    </View>
  );
}

/** A group of files in the quiet well, with what was cut. */
function Files({ c, t, label, files, more }: { c: Colors; t: Translate; label: string; files: readonly Changed[]; more: number }) {
  const k = neutral(isLight(c.surface0));
  if (!files.length) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={small(c)}>{label}</Text>
      <View style={{ gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {files.map((f, i) => (
          <FileRow key={`${f.name}:${i}`} c={c} t={t} f={f} />
        ))}
        {more > 0 ? <Text style={meta(c)}>{t("and {n} more", { n: more })}</Text> : null}
      </View>
    </View>
  );
}

/** The result of a run: the change in words, a bar for each kind, the files that changed, the build times, and what to tell the agent. */
export function SizeView({ c, d, cwd, agentId }: { c: Colors; d: SizeResult; cwd: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const tell = useRpc(sizeTell);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [all, setAll] = useState(false);
  const delta = d.now.gzip - d.old.gzip;
  const built = d.old.files > 0 && d.now.files > 0;
  const tone = verdictTone(c, d.verdict);
  const edited = d.changes.filter((f) => f.status === "grown" || f.status === "shrunk");
  const added = d.changes.filter((f) => f.status === "added");
  const removed = d.changes.filter((f) => f.status === "removed");
  const shown = all ? edited : edited.slice(0, FILES_SHOWN);
  // The result keeps the 40 that changed most: when the totals count more, say so.
  const cut = Math.max(0, d.changesTotal - d.changes.length);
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
  const took = d.secs.now !== null ? (d.secs.old !== null ? t("Build took {n} s (was {m} s)", { n: d.secs.now, m: d.secs.old }) : t("Build took {n} s", { n: d.secs.now })) : d.secs.old !== null ? t("The old build took {n} s", { n: d.secs.old }) : null;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={verdictIcon(d.verdict)} size={15} color={tone ?? c.foregroundMuted} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t(sizeTitles[d.verdict])}</Text>
          {built ? (
            <Text style={{ color: tone ?? c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
              {d.old.gzip > 0 ? t("{delta} gzipped ({pct})", { delta: deltaWords(delta), pct: percentWords(delta, d.old.gzip) }) : t("{delta} gzipped", { delta: deltaWords(delta) })}
            </Text>
          ) : null}
          <Text style={meta(c)}>{t(d.why)}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{clock(d.at)}</Text>
      </View>
      {built ? <Text style={{ ...meta(c), fontVariant: ["tabular-nums"] }}>{t("{old} → {now} gzipped, in {files} files", { old: bytesWords(d.old.gzip), now: bytesWords(d.now.gzip), files: d.now.files })}</Text> : null}
      {built ? <Kinds c={c} t={t} kinds={d.kinds} /> : null}
      {built && edited.length ? (
        <View style={{ gap: 4 }}>
          <Files c={c} t={t} label={t("Changed files")} files={shown} more={0} />
          {edited.length > FILES_SHOWN ? (
            <View style={{ alignSelf: "flex-start" }}>
              <LinkButton c={c} label={all ? t("Show fewer") : t("Show all ({n})", { n: edited.length })} onPress={() => setAll((v) => !v)} />
            </View>
          ) : null}
        </View>
      ) : null}
      {built ? <Files c={c} t={t} label={t("New files")} files={added.slice(0, OTHERS_SHOWN)} more={Math.max(0, d.counts.added - Math.min(added.length, OTHERS_SHOWN))} /> : null}
      {built ? <Files c={c} t={t} label={t("Removed files")} files={removed.slice(0, OTHERS_SHOWN)} more={Math.max(0, d.counts.removed - Math.min(removed.length, OTHERS_SHOWN))} /> : null}
      {built && cut > 0 ? <Text style={meta(c)}>{t("and {n} more files changed a little", { n: cut })}</Text> : null}
      {d.failedOn && d.tail ? <Well c={c} label={d.failedOn === "old" ? t("What the build printed on the old code") : t("What the build printed on your files")} text={d.tail} /> : null}
      {d.skipped > 0 ? <Text style={meta(c)}>{t(SKIPPED_NOTE)}</Text> : null}
      {took ? (
        <View style={{ gap: 2 }}>
          <Text style={meta(c)}>{took}</Text>
          <Text style={meta(c)}>{t(ROUGH_NOTE)}</Text>
        </View>
      ) : null}
      {d.base ? <Text style={meta(c)}>{`${t("Compared with where the branch forked")} · ${d.base}`}</Text> : null}
      {d.canTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button c={c} size="xs" variant="secondary" icon="Send" label={told ? t("Told") : t("Tell the agent")} busy={busy} disabled={busy || told} onPress={() => void send()} accessibilityLabel={t("Tell the agent: name the files that grew and ask whether the growth is needed")} />
          <Text style={{ flex: 1, minWidth: 140, ...meta(c) }}>{t("Names the files that grew and asks whether the growth is needed. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── The Checks tab ─────────────────────────────────────────────────────────────────────────────

export function SizeSection({ c, cwd, workspaceId, hostId, agentId }: { c: Colors; cwd: string; workspaceId: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const state = useRpc(sizeState);
  const run = useRpc(sizeRun);
  const stop = useRpc(sizeStop);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const q = useQuery({
    queryKey: ["faro-size", hostId, workspaceId, cwd],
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
  const tag = result ? <Tag c={c} tone={verdictTone(c, result.verdict)} label={t(sizeTitles[result.verdict])} /> : undefined;

  return (
    <View style={{ gap: 8 }}>
      <Label c={c} small trailing={tag}>
        {t("Build size")}
      </Label>
      <Text style={note(c)}>{t("Agents add dependencies and code that quietly make a web app heavier. This builds your project twice, in throwaway copies, and compares what the builds write, gzipped as a browser downloads it.")}</Text>
      {d.setup ? (
        <>
          <Well c={c} label={t("Runs:")} text={d.setup.command} prompt />
          <Text style={meta(c)}>{t("Found in {source}", { source: d.setup.source })}</Text>
          <Text style={meta(c)}>{d.setup.dirs.length ? t("Reads: {dirs}", { dirs: d.setup.dirs.join(", ") }) : t("Reads whichever of dist, build or out the build writes into")}</Text>
        </>
      ) : (
        <>
          <Text style={note(c)}>{t(d.why ?? sizeWhy.noBuild)}</Text>
          {d.why === sizeWhy.noBuild ? (
            <>
              <Text style={meta(c)}>{t("Faro builds a package.json build script through your package manager, and never installs anything. For anything else, trust a config with this in it:")}</Text>
              <Well c={c} text={'{ "size": { "command": "…", "dirs": ["dist"] } }'} />
            </>
          ) : null}
        </>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          c={c}
          size="sm"
          variant="secondary"
          icon="Scale"
          label={t("Compare builds")}
          busy={busy || !!job}
          disabled={!d.setup || !!job || busy}
          onPress={() => void begin()}
          accessibilityLabel={command ? t("Compare builds: run {command} twice, in throwaway copies; nothing in your folder changes", { command }) : t("Compare builds")}
        />
      </View>
      <Text style={meta(c)}>{t("It builds twice, in copies of the repo, only when you tap: once on the old code where the branch forked and once on your files. Each build may take up to 5 minutes. Nothing is pushed or sent, and your files aren't touched.")}</Text>
      {job ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: soft(c, c.accent) }}>
          <Icon name="LoaderCircle" size={13} color={c.accent} />
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {job.stopping ? t("Stopping…") : stepText(t, job.step)}
          </Text>
          <Elapsed since={job.startedAt} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }} />
          <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop")} disabled={job.stopping} onPress={() => void stopIt()} accessibilityLabel={t("Stop now; the build is stopped and the copies are removed")} />
        </View>
      ) : null}
      {result ? <SizeView c={c} d={result} cwd={cwd} agentId={agentId} /> : null}
    </View>
  );
}

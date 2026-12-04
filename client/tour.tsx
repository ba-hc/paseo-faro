/**
 * The guided review in Changes: a reviewer from another vendor reads the diff and walks you through
 * the places that matter (a tour of stops), lists what it found with how bad and how sure
 * (findings you can fix, queue or call not valid), and puts the files in the order to read them.
 * Only you start it; it costs a turn on another vendor's subscription.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { dotsOf, tourMinutes } from "../shared/reviewdoc";
import { reviewFindingAction, reviewRead, reviewStart, type reviewFinding } from "../shared/review-contracts";
import { useT } from "./i18n";
import { MONO, R, SANS, alpha, isLight, neutral, type Colors, accentInk } from "./tokens";
import { Button, IconButton, Label, PixelLoader, Tag, ring, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type ReviewData = {
  status: "none" | "running" | "ready" | "failed";
  by: string | null;
  at: string | null;
  stale: boolean;
  error: string | null;
  plain: string | null;
  stops: Array<{ file: string; line: number; risk: number; title: string; detail: string; deeper: string | null; helper: boolean; excerpt: string[] }>;
  findings: Array<z.output<typeof reviewFinding>>;
  order: Array<{ path: string; group: "start" | "then" | "folded" }>;
};

/** The review of a folder, polled quickly while the reviewer reads and slowly after. */
export function useReview(hostId: string, cwd: string, enabled: boolean) {
  const read = useRpc(reviewRead);
  return useQuery({
    queryKey: ["faro-review", hostId, cwd],
    queryFn: () => read({ cwd }) as Promise<ReviewData>,
    enabled: enabled && !!cwd,
    refetchInterval: (q) => (q.state.data?.status === "running" ? 3_000 : 30_000),
    retry: false,
  });
}

/** A risk as a word and a colour, never colour alone. */
function RiskWord({ c, risk }: { c: Colors; risk: number }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const tone = risk === 2 ? c.statusDanger : risk === 1 ? c.statusWarning : null;
  return (
    <View style={{ height: 19, paddingHorizontal: 7, borderRadius: R.badge, justifyContent: "center", backgroundColor: tone ? soft(c, tone) : k.well, ...(tone ? null : ring(k.line2)) }}>
      <Text style={{ color: tone ?? c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{risk === 2 ? t("Risky") : risk === 1 ? t("Look closely") : t("Routine")}</Text>
    </View>
  );
}

// ── The tour ───────────────────────────────────────────────────────────────────────────────────

export type TourState = { stop: number; deep: boolean; done: boolean } | null;

export function TourCard({
  c,
  review,
  cwd,
  workspaceId,
  leadId,
  tour,
  onTour,
  onOpenFile,
  onAsk,
  onStarted,
}: {
  c: Colors;
  review: ReviewData | undefined;
  cwd: string;
  workspaceId: string;
  leadId: string | null;
  tour: TourState;
  onTour: (next: TourState) => void;
  onOpenFile: (file: string, line: number) => void;
  onAsk: (text: string) => void;
  onStarted: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const start = useRpc(reviewStart);
  const [busy, setBusy] = useState(false);
  const begin = async (again: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await start({ cwd, workspaceId, agentId: leadId, again });
      toast.show(t("{name} is reading the diff.", { name: r.by }));
      onStarted();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const frame = { borderRadius: R.card, padding: 12, backgroundColor: soft(c, c.accent), ...ring(alpha(c.accent, 0.22)) } as const;
  const tile = (icon: string) => (
    <View style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: alpha(c.accent, 0.14) }}>
      <Icon name={icon} size={15} color={c.accent} />
    </View>
  );
  if (!review || review.status === "none") {
    return (
      <View style={[frame, { flexDirection: "row", alignItems: "center", gap: 10 }]}>
        {tile("Map")}
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Guided review")}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("A reviewer from another vendor reads the diff and walks you through the places that matter. It uses a turn on that vendor's subscription, and only you start it.")}</Text>
        </View>
        <Button c={c} size="xs" variant="primary" label={t("Start")} busy={busy} disabled={busy} onPress={() => void begin(false)} />
      </View>
    );
  }
  if (review.status === "running") {
    return (
      <View style={[frame, { flexDirection: "row", alignItems: "center", gap: 10 }]}>
        <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
          <PixelLoader color={c.accent} size={3} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Reading the diff with {name}…", { name: review.by ?? "" })}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("This takes a minute. You can keep working.")}</Text>
        </View>
      </View>
    );
  }
  if (review.status === "failed" && !review.stops.length) {
    return (
      <View style={[frame, { gap: 8, backgroundColor: soft(c, c.statusWarning), ...ring(alpha(c.statusWarning, 0.25)) }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Icon name="TriangleAlert" size={16} color={c.statusWarning} />
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("The review couldn't be read")}</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{review.error ?? ""}</Text>
          </View>
          <Button c={c} size="xs" variant="secondary" icon="RefreshCw" label={t("Try again")} busy={busy} disabled={busy} onPress={() => void begin(false)} />
        </View>
        {review.plain ? (
          <Text numberOfLines={6} selectable style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {review.plain}
          </Text>
        ) : null}
      </View>
    );
  }
  const n = review.stops.length;
  const risky = review.stops.filter((s) => s.risk === 2).length;
  if (!tour || tour.stop < 0) {
    const stopsLabel = n === 1 ? t("1 stop") : t("{n} stops", { n });
    const riskyLabel = risky === 0 ? t("none risky") : t("{r} risky", { r: risky });
    return (
      <View style={{ gap: 8 }}>
        {review.stale ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
            <Icon name="History" size={13} color={c.statusWarning} />
            <Text style={{ flex: 1, color: c.statusWarning, fontSize: 11.5, fontFamily: SANS }}>{t("The branch changed since this review.")}</Text>
            <Button c={c} size="xs" variant="ghost" icon="RefreshCw" label={t("Review again")} busy={busy} disabled={busy} onPress={() => void begin(true)} />
          </View>
        ) : null}
        <View style={[frame, { flexDirection: "row", alignItems: "center", gap: 10 }]}>
          {tile("Map")}
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{tour?.done ? t("Tour done") : t("Guided review")}</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
              {n === 0 ? t("No stops: nothing stood out. The files below are in reading order.") : tour?.done ? t("You saw the places that matter. The files below are in reading order.") : t("{stops}, {risky} · about {m} min", { stops: stopsLabel, risky: riskyLabel, m: tourMinutes(n) })}
            </Text>
          </View>
          {n > 0 ? <Button c={c} size="xs" variant={tour?.done ? "secondary" : "primary"} label={tour?.done ? t("Again") : t("Start")} onPress={() => onTour({ stop: 0, deep: false, done: false })} /> : null}
        </View>
      </View>
    );
  }
  const s = review.stops[Math.min(tour.stop, n - 1)]!;
  const last = tour.stop >= n - 1;
  const where = `${s.file}:${s.line}`;
  return (
    <View accessibilityRole="summary" style={[frame, { gap: 8 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {tile("Map")}
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Stop {n} of {total}", { n: tour.stop + 1, total: n })}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {review.stops.map((x, i) => (
            <View key={i} style={{ width: i === tour.stop ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: i === tour.stop ? (x.risk === 2 ? c.statusDanger : x.risk === 1 ? c.statusWarning : c.accent) : i < tour.stop ? c.foregroundMuted : k.line }} />
          ))}
        </View>
        <View style={{ flex: 1 }} />
        <IconButton c={c} icon="X" size={24} label={t("End the tour")} onPress={() => onTour(null)} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Text style={{ color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>{where}</Text>
        <RiskWord c={c} risk={s.risk} />
        {s.helper ? <Tag c={c} label={t("A helper wrote it")} /> : null}
      </View>
      <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", lineHeight: 19, letterSpacing: -0.1, fontFamily: SANS }}>{s.title}</Text>
      {s.detail ? <Text style={{ color: c.foregroundMuted, fontSize: 12.5, lineHeight: 19, fontFamily: SANS }}>{s.detail}</Text> : null}
      {s.excerpt.length ? (
        <View style={{ borderRadius: R.control - 2, paddingVertical: 4, backgroundColor: k.code, ...ring(k.line2) }}>
          {s.excerpt.map((row) => {
            const tab = row.indexOf("\t");
            const num = Number(row.slice(0, tab));
            const here = num === s.line;
            return (
              <View key={num} style={{ flexDirection: "row", paddingRight: 10, backgroundColor: here ? alpha(c.accent, 0.14) : "transparent" }}>
                <Text style={{ width: 38, textAlign: "right", paddingRight: 8, color: c.foregroundMuted, opacity: 0.7, fontSize: 11, lineHeight: 19, fontFamily: MONO }}>{num}</Text>
                <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, lineHeight: 19, fontFamily: MONO }}>
                  {row.slice(tab + 1) || " "}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {tour.deep && s.deeper ? (
        <View style={{ flexDirection: "row", gap: 8, padding: 10, borderRadius: R.control - 2, backgroundColor: k.well, ...ring(k.line2) }}>
          <Icon name="ZoomIn" size={14} color={c.accent} />
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, lineHeight: 19, fontFamily: SANS }}>{s.deeper}</Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Button c={c} size="xs" variant="ghost" icon="FileCode" label={t("Open the file")} onPress={() => onOpenFile(s.file, s.line)} />
        {leadId ? <Button c={c} size="xs" variant="secondary" icon="MessageCircleQuestion" label={t("Ask")} onPress={() => onAsk(`About ${where}: `)} accessibilityLabel={t("Ask about {where}", { where })} /> : null}
        {s.deeper ? <Button c={c} size="xs" variant={tour.deep ? "accent" : "ghost"} icon="ZoomIn" label={t("Go deeper")} onPress={() => onTour({ ...tour, deep: !tour.deep })} /> : null}
        <View style={{ flex: 1 }} />
        <IconButton c={c} icon="ChevronLeft" size={26} label={t("Previous stop")} disabled={tour.stop === 0} onPress={() => onTour({ stop: tour.stop - 1, deep: false, done: false })} />
        <Button
          c={c}
          size="xs"
          variant="primary"
          label={last ? t("Finish") : t("Next")}
          trailingIcon={last ? "Check" : "ChevronRight"}
          onPress={() => onTour(last ? { stop: -1, deep: false, done: true } : { stop: tour.stop + 1, deep: false, done: false })}
        />
      </View>
    </View>
  );
}

// ── Findings ───────────────────────────────────────────────────────────────────────────────────

function Confidence({ c, value }: { c: Colors; value: number }) {
  const t = useT();
  const dots = dotsOf(value);
  const k = neutral(isLight(c.surface0));
  return (
    <View accessibilityLabel={t("Confidence: {n} of 3", { n: dots })} style={{ flexDirection: "row", alignItems: "flex-end", gap: 2, height: 12, paddingHorizontal: 2 }}>
      {[5, 8, 11].map((h, i) => (
        <View key={h} style={{ width: 3, height: h, borderRadius: 1, backgroundColor: i < dots ? c.foregroundMuted : k.line }} />
      ))}
    </View>
  );
}

export function FindingsSection({ c, review, cwd, workspaceId, leadId, onChanged }: { c: Colors; review: ReviewData; cwd: string; workspaceId: string; leadId: string | null; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const act = useRpc(reviewFindingAction);
  const start = useRpc(reviewStart);
  const [busy, setBusy] = useState<string | null>(null);
  const live = review.findings.filter((f) => f.state !== "invalid");
  const open = live.filter((f) => f.state === "open");
  const invalid = review.findings.filter((f) => f.state === "invalid");
  if (review.status !== "ready" && review.status !== "failed") return null;
  if (!review.findings.length && review.status !== "ready") return null;
  const run = async (key: string, job: () => Promise<{ message: string }>) => {
    if (busy) return;
    setBusy(key);
    try {
      const r = await job();
      toast.show(r.message);
      onChanged();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const fix = (ids: string[], key: string) =>
    run(key, async () => {
      const r = await act({ cwd, agentId: leadId, ids, action: "fix" });
      return { message: r.queued ? t("Fix queued for when this turn ends") : t("Sent to the agent") };
    });
  const row = (f: ReviewData["findings"][number]) => {
    const tone = f.severity === 2 ? c.statusDanger : f.severity === 1 ? c.statusWarning : null;
    const word = f.severity === 2 ? t("High") : f.severity === 1 ? t("Medium") : t("Low");
    return (
      <View key={f.id} style={{ gap: 4, padding: 11, borderRadius: R.control, opacity: f.state === "fixed" ? 0.75 : 1, ...ring(f.state === "fixing" ? alpha(c.accent, 0.35) : k.line) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ height: 19, paddingHorizontal: 7, borderRadius: R.badge, justifyContent: "center", backgroundColor: tone ? soft(c, tone) : k.well, ...(tone ? null : ring(k.line2)) }}>
            <Text style={{ color: tone ?? c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{word}</Text>
          </View>
          <Confidence c={c} value={f.confidence} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{`${f.file}${f.line ? `:${f.line}` : ""}`}</Text>
          {f.state === "fixing" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <PixelLoader color={c.accent} size={2} />
              <Text style={{ color: accentInk(c), fontSize: 11, fontWeight: "500", fontFamily: SANS }}>{t("Fixing")}</Text>
            </View>
          ) : f.state === "fixed" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name="CircleCheck" size={12} color={c.statusSuccess} />
              <Text style={{ color: c.statusSuccess, fontSize: 11, fontWeight: "500", fontFamily: SANS }}>{t("Fixed")}</Text>
            </View>
          ) : (
            <Text style={{ color: accentInk(c), fontSize: 11, fontWeight: "500", fontFamily: SANS }}>{t("To address")}</Text>
          )}
        </View>
        <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", lineHeight: 18, textDecorationLine: f.state === "fixed" ? "line-through" : "none", fontFamily: SANS }}>{f.title}</Text>
        {f.why ? <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{f.why}</Text> : null}
        {f.state === "open" ? (
          <View style={{ flexDirection: "row", gap: 6, marginTop: 4 }}>
            {leadId ? <Button c={c} size="xs" variant="secondary" icon="Wrench" label={t("Fix")} busy={busy === `fix:${f.id}`} disabled={!!busy} onPress={() => void fix([f.id], `fix:${f.id}`)} /> : null}
            <Button c={c} size="xs" variant="ghost" label={t("Not valid")} busy={busy === `no:${f.id}`} disabled={!!busy} onPress={() => void run(`no:${f.id}`, () => act({ cwd, agentId: leadId, ids: [f.id], action: "invalid" }))} />
          </View>
        ) : null}
        {f.state === "fixed" && f.sha ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon name="GitCommitHorizontal" size={12} color={c.statusSuccess} />
            <Text style={{ color: c.statusSuccess, fontSize: 11.5, fontFamily: MONO }}>{t("Fixed in {sha}", { sha: f.sha })}</Text>
          </View>
        ) : null}
      </View>
    );
  };
  return (
    <View style={{ gap: 8 }}>
      <Label
        c={c}
        small
        trailing={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{open.length ? t("{n} to address", { n: open.length }) : t("All settled")}</Text>
            {open.length > 1 && leadId ? <Button c={c} size="xs" variant="ghost" icon="Wrench" label={t("Fix all {n}", { n: open.length })} busy={busy === "fix:all"} disabled={!!busy} onPress={() => void fix(open.map((f) => f.id), "fix:all")} /> : null}
          </View>
        }
      >
        {t("Findings")}
      </Label>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, paddingHorizontal: 2 }}>
        <Icon name="ScanSearch" size={13} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("{name}, from another vendor, read the diff fresh. Sorted by severity × confidence.", { name: review.by ?? "" })}</Text>
      </View>
      {live.length === 0 ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
          <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("No findings.")}</Text>
        </View>
      ) : (
        <View style={{ gap: 8 }}>{live.map(row)}</View>
      )}
      {invalid.length ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 2 }}>
          <Icon name="EyeOff" size={13} color={c.foregroundMuted} />
          <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {invalid.length === 1 ? t("1 marked not valid. It won't come back on this branch.") : t("{n} marked not valid. They won't come back on this branch.", { n: invalid.length })}
          </Text>
          <Button c={c} size="xs" variant="ghost" label={t("Undo")} busy={busy === "undo"} disabled={!!busy} onPress={() => void run("undo", () => act({ cwd, agentId: leadId, ids: invalid.map((f) => f.id), action: "open" }))} />
        </View>
      ) : null}
      <View style={{ flexDirection: "row", paddingHorizontal: 2 }}>
        <Button
          c={c}
          size="xs"
          variant="ghost"
          icon="RefreshCw"
          label={t("Review again")}
          busy={busy === "again"}
          disabled={!!busy}
          onPress={() =>
            void run("again", async () => {
              const r = await start({ cwd, workspaceId, agentId: leadId, again: true });
              return { message: t("{name} is reading the diff.", { name: r.by }) };
            })
          }
          accessibilityLabel={t("Review again: what you called not valid stays out")}
        />
      </View>
    </View>
  );
}

/**
 * "Where the time went", on screen (Faro 1.15 B). A turn that took twelve minutes says nothing about
 * why; the daemon splits each finished turn's time by kind of work and names what cost the most
 * (`faro.profile` on the agent, and a record per project). Three pieces:
 *
 * - `TimeBar`: one thin bar of the kinds of work, side by side. Press it, or hover it on a desktop, for the
 *   legend. The colours come from the theme, and the label says it in words, so the colours are never the only way to read it.
 * - `TurnProfileCard`: the lead's last turn for the Overview: the bar, the time per kind, and the few things that cost
 *   the most. Nothing when the turn had no profile (under 30 s, or too little to say) or the setting is off.
 * - `ProjectProfile`: Settings → Insights & Cleanup. The setting, and per project the share of time per kind over its
 *   recent turns, with the one suggestion its numbers support. A project's record can be forgotten (a second tap confirms).
 *
 * Nothing here moves except the legend's fade-in, which `Enter` holds still with reduced motion.
 */
import { useAgent, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { faroSettings, type FaroValues } from "../shared/contracts";
import { CATEGORIES, adviceText, durText, percentText, readProfile, sinkText, type Category, type Millis, type Summary } from "../shared/profile";
import { profileForget, profileProjects } from "../shared/profile-contracts";
import { useT, type Translate } from "./i18n";
import { useArmedKey } from "./picker";
import { R, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Card, CardHeader, Enter, blend, soft } from "./ui";

/** A kind of work in words, in the interface language. */
export function labelOf(t: Translate, cat: Category): string {
  switch (cat) {
    case "check":
      return t("Running checks");
    case "command":
      return t("Other commands");
    case "read":
      return t("Reading");
    case "edit":
      return t("Editing");
    case "web":
      return t("Web");
    case "agents":
      return t("Subagents");
    case "waiting":
      return t("Waiting for you");
    default:
      return t("Thinking and writing");
  }
}

/**
 * The colour of each kind, made from the theme's own: the accent and its deeper sibling for the
 * work that runs, the success green for what touches files, amber for the time you were waited on,
 * and a quiet neutral for thinking, which is most turns' biggest share and shouldn't shout.
 */
export function tintOf(c: Colors, cat: Category): string {
  switch (cat) {
    case "check":
      return c.accent;
    case "command":
      return blend(c.accent, c.foreground, 0.5);
    case "read":
      return c.statusSuccess;
    case "edit":
      return blend(c.statusSuccess, c.foreground, 0.55);
    case "web":
      return blend(c.accent, c.statusSuccess, 0.5);
    case "agents":
      return blend(c.accent, c.statusDanger, 0.5);
    case "waiting":
      return c.statusWarning;
    default:
      return alpha(c.foregroundMuted, 0.45);
  }
}

type Parts = Partial<Record<Category, number>>;

const present = (ms: Parts): Category[] => CATEGORIES.filter((cat) => (ms[cat] ?? 0) > 0);

function LegendItem({ c, cat, ms, label }: { c: Colors; cat: Category; ms: number; label: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: tintOf(c, cat) }} />
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{`${label} ${durText(ms)}`}</Text>
    </View>
  );
}

/**
 * A thin stacked bar of the kinds of work. With `legend` (the default) pressing it, or hovering it with a
 * pointer, shows what each colour is and how long; a phone has no hover, so the press is the way there.
 */
export function TimeBar({ c, ms, height = 8, legend = true }: { c: Colors; ms: Parts; height?: number; legend?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const parts = present(ms);
  const total = parts.reduce((n, cat) => n + (ms[cat] ?? 0), 0);
  if (total <= 0) return null;
  const k = neutral(isLight(c.surface0));
  const words = `${t("Where the time went")}: ${parts.map((cat) => `${labelOf(t, cat)} ${durText(ms[cat] ?? 0)}`).join(", ")}`;
  const bar = (
    <View style={{ flexDirection: "row", height, borderRadius: Math.min(R.badge, height / 2), overflow: "hidden", backgroundColor: k.well, gap: 1 }}>
      {parts.map((cat) => (
        <View key={cat} style={{ flexGrow: ms[cat] ?? 0, flexBasis: 0, minWidth: 2, backgroundColor: tintOf(c, cat) }} />
      ))}
    </View>
  );
  if (!legend) {
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={words}>
        {bar}
      </View>
    );
  }
  const shown = open || hover;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={words}
      accessibilityHint={t("Shows what each colour is")}
      accessibilityState={{ expanded: shown }} aria-expanded={shown}
      onPress={() => setOpen((v) => !v)}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{ gap: 8 }}
    >
      {bar}
      {shown ? (
        <Enter style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4 }}>
          {parts.map((cat) => (
            <LegendItem key={cat} c={c} cat={cat} ms={ms[cat] ?? 0} label={labelOf(t, cat)} />
          ))}
        </Enter>
      ) : null}
    </Pressable>
  );
}

/** The kinds of work as rows, the biggest first: a colour, its name, how long and what share. */
function Rows({ c, ms, total }: { c: Colors; ms: Millis; total: number }) {
  const t = useT();
  const rows = present(ms).sort((a, b) => ms[b] - ms[a]);
  return (
    <View style={{ gap: 4 }}>
      {rows.map((cat) => (
        <View key={cat} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: tintOf(c, cat) }} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, fontFamily: SANS }}>
            {labelOf(t, cat)}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{durText(ms[cat])}</Text>
          <Text style={{ width: 36, textAlign: "right", color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{percentText(ms[cat], total)}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The lead's last turn, for the Overview: `<TurnProfileCard c={c} agent={lead} />`. It reads the summary the
 * daemon wrote on the agent and the `profile` setting itself, and renders nothing without one.
 */
export function TurnProfileCard({ c, agent }: { c: Colors; agent: string | { id: string } | null | undefined }) {
  const t = useT();
  const id = typeof agent === "string" ? agent : (agent?.id ?? "");
  const settings = useSettings(faroSettings);
  const profile = useAgent(
    id,
    (a) => readProfile(a.metadata as Record<string, unknown> | null | undefined),
    (x, y) => x === y || (!!x && !!y && x.at === y.at && x.turnId === y.turnId),
  );
  if (!profile || (settings.status === "ready" && settings.values.profile === false)) return null;
  const k = neutral(isLight(c.surface0));
  return (
    <Card c={c} padded={false}>
      <CardHeader c={c} icon="Clock" title={t("Where the time went")} sub={durText(profile.totalMs)} />
      <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 10 }}>
        <TimeBar c={c} ms={profile.ms} legend={false} />
        <Rows c={c} ms={profile.ms} total={profile.totalMs} />
        {profile.sinks.length ? (
          <View style={{ gap: 4, paddingTop: 8, borderTopWidth: 1, borderTopColor: k.line2 }}>
            {profile.sinks.map((s) => (
              <Text key={`${s.kind}:${s.what ?? ""}`} selectable style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>
                {sinkText(s, profile.totalMs, t)}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </Card>
  );
}

/** One project: its time by kind over the recorded turns, and the suggestion its numbers support. */
function ProjectRow({ c, project, armed, onForget }: { c: Colors; project: Summary; armed: boolean; onForget: () => void }) {
  const t = useT();
  const shares = present(project.ms)
    .sort((a, b) => project.ms[b] - project.ms[a])
    .slice(0, 4)
    .map((cat) => `${labelOf(t, cat)} ${percentText(project.ms[cat], project.totalMs)}`)
    .join(" · ");
  return (
    <SettingsAction
      label={project.name}
      hint={`${t("{n} turns recorded", { n: project.turns })} · ${durText(project.totalMs)}`}
      actionLabel={armed ? t("Tap again to forget the times") : t("Forget this project's times")}
      onPress={onForget}
    >
      <View style={{ gap: 8, paddingTop: 6 }}>
        <TimeBar c={c} ms={project.ms} />
        {shares ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>{shares}</Text> : null}
        {project.advice ? (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: R.control, backgroundColor: soft(c, c.accent), paddingHorizontal: 10, paddingVertical: 8 }}>
            <View style={{ marginTop: 1 }}>
              <Icon name="Lightbulb" size={14} color={c.accent} />
            </View>
            <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>
              {adviceText(project.advice, t)}
            </Text>
          </View>
        ) : null}
      </View>
    </SettingsAction>
  );
}

/**
 * Settings → Insights & Cleanup: `<ProjectProfile c={theme.colors} values={values} patch={patch} hostId={host.id} />`.
 * The switch, and per project where its turns' time went. Read from the daemon's file on this computer.
 */
export function ProjectProfile({ c, values, patch, hostId }: { c: Colors; values: FaroValues; patch: (next: Partial<FaroValues>) => void; hostId: string }) {
  const t = useT();
  const toast = useToast();
  const client = useQueryClient();
  const read = useRpc(profileProjects);
  const forget = useRpc(profileForget);
  const sure = useArmedKey();
  const list = useQuery({ queryKey: ["faro-profile", hostId], queryFn: () => read({}), staleTime: 30_000, refetchInterval: 120_000, retry: 0 });
  const projects = list.data?.projects ?? [];

  const wipe = async (key: string, name: string) => {
    // The first tap only arms it: forgetting is permanent.
    if (sure.armed !== key) return sure.arm(key);
    sure.arm(null);
    try {
      await forget({ project: key });
      toast.show(t("Forgot the times of {project}.", { project: name }));
      await client.invalidateQueries({ queryKey: ["faro-profile", hostId] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <SettingsSection title={t("Where the time went")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Show where a turn's time went")}
          hint={t("After each turn over 30 seconds, Faro splits its time into running checks, other commands, reading, editing, the web, subagents, waiting for you, and thinking, and says what cost the most. It reads the turn's timeline on this computer and keeps the last 200 turns per project; no model is called and nothing is sent. Off records nothing more and hides the card; what is stored stays until you forget it.")}
          value={values.profile}
          onValueChange={(profile) => patch({ profile })}
        />
        {projects.length === 0 ? (
          <SettingsRow label={t("Nothing recorded yet")} hint={list.isLoading ? t("Loading…") : t("Each turn over 30 seconds adds a line. Kept on this computer only.")} />
        ) : (
          projects.map((p) => <ProjectRow key={p.project} c={c} project={p} armed={sure.armed === p.project} onForget={() => void wipe(p.project, p.name)} />)
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

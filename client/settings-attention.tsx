/**
 * Settings for the attention surfaces (1.12 B): the two sounds with Play, silence for the thread
 * you are in and a timed mute; the status companion (Always, When needed, Off); Motion (Full, Calm,
 * Reduced) with the state glyphs on one clock; holding the list while you read; and how much review
 * you can owe before Home offers to hold a new task. All of it is per device.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import { DONE_SOUNDS, MOTION_MODES, MUTE_CHOICES, NEEDS_SOUNDS, faroAttention, type AttentionValues } from "../shared/attention";
import { faroDevice } from "../shared/contracts";
import { canSound, playSound } from "./chime";
import { GlyphLegendItem, useMotionLook } from "./glyphs";
import { useT } from "./i18n";
import { SOUND_LABEL, clockTime, muteEnd, muteNow, type SoundName } from "./sound";
import type { Colors } from "./tokens";

/** One write at a time, merging changes made while one is in flight (each save carries the revision it read). */
function useAttentionPatch(onError: (message: string) => void) {
  const settings = useSettings(faroAttention);
  const latest = useRef<{ values: AttentionValues; revision: string } | null>(null);
  if (settings.status === "ready") latest.current = { values: settings.values, revision: settings.revision };
  const queued = useRef<Partial<AttentionValues>>({});
  const inflight = useRef(false);
  const flush = useRef<() => void>(() => undefined);
  flush.current = () => {
    const base = latest.current;
    if (inflight.current || !base || settings.status !== "ready" || !Object.keys(queued.current).length) return;
    const next = queued.current;
    queued.current = {};
    inflight.current = true;
    settings
      .save({ ...base.values, ...next }, base.revision)
      .then((ok) => {
        if (!ok) queued.current = { ...next, ...queued.current };
      })
      .catch((e) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        inflight.current = false;
        if (latest.current && latest.current.revision !== base.revision) flush.current();
      });
  };
  const revision = settings.status === "ready" ? settings.revision : null;
  useEffect(() => flush.current(), [revision]);
  return {
    settings,
    patch: (next: Partial<AttentionValues>) => {
      queued.current = { ...queued.current, ...next };
      flush.current();
    },
  };
}

const BRAKE_STEPS = [0, 300, 600, 1000, 1500] as const;

export function AttentionSettings({ c }: { c: Colors }) {
  const t = useT();
  const toast = useToast();
  const device = useSettings(faroDevice);
  const { settings, patch } = useAttentionPatch((m) => toast.error(m));
  const look = useMotionLook();
  if (settings.status !== "ready") return null;
  const v = settings.values;
  const soundsOn = device.status === "ready" && device.values.chime;
  const playable = canSound();
  const mute = muteNow(v.muteChoice, v.muteUntil, Date.now());
  const play = (sound: SoundName | "off") => {
    if (sound === "off") return;
    if (!playable) {
      toast.show(t("This device can't play sounds."));
      return;
    }
    // On a phone this is the test of the app's own audio: if it can't play, it says why.
    playSound(sound).catch((e) => toast.error(t("Couldn't play it: {why}", { why: e instanceof Error ? e.message : String(e) })));
  };
  const soundLabel = (s: SoundName | "off") => (s === "off" ? t("Off") : t(SOUND_LABEL[s]));
  const muteLabel: Record<(typeof MUTE_CHOICES)[number], string> = { off: t("Off"), "1h": t("1 hour"), "2h": t("2 hours"), morning: t("Until 8:00") };

  return (
    <>
      <SettingsSection title={t("Sounds")}>
        <SettingsCard>
          <SettingsSelect
            label={t("When it needs you")}
            hint={soundsOn ? t("Questions, permissions, plans and failures.") : t("Questions, permissions, plans and failures. Turn on Chime under Alerts to hear it.")}
            value={v.soundNeeds}
            options={NEEDS_SOUNDS.map((s) => ({ label: soundLabel(s), value: s }))}
            onValueChange={(soundNeeds) => {
              patch({ soundNeeds });
              play(soundNeeds);
            }}
          />
          <SettingsAction label={t("Play")} hint={t("Hear the sound for \"needs you\".")} actionLabel={t("Play")} onPress={() => play(v.soundNeeds)} />
          <SettingsSelect
            label={t("When it finishes")}
            hint={t("A different sound, so you know without looking.")}
            value={v.soundDone}
            options={DONE_SOUNDS.map((s) => ({ label: soundLabel(s), value: s }))}
            onValueChange={(soundDone) => {
              patch({ soundDone });
              play(soundDone);
            }}
          />
          <SettingsAction label={t("Play")} hint={t("Hear the sound for \"finished\".")} actionLabel={t("Play")} onPress={() => play(v.soundDone)} />
          <SettingsSwitch
            label={t("Also while Paseo has focus")}
            hint={t("Sounds are for when you're away. Turn this on to hear them from other threads while you work.")}
            value={v.soundFocused}
            onValueChange={(soundFocused) => patch({ soundFocused })}
          />
          <SettingsSwitch
            label={t("Quiet for the thread you're in")}
            hint={t("You're already looking at it. Applies while Paseo has focus.")}
            value={v.soundHere}
            disabled={!v.soundFocused}
            onValueChange={(soundHere) => patch({ soundHere })}
          />
          <SettingsSelect
            label={t("Mute sounds")}
            hint={mute === "off" ? t("Cards and pushes still come. Only the sound waits.") : t("Muted until {time}. Cards and pushes still come.", { time: clockTime(v.muteUntil) })}
            value={mute}
            options={MUTE_CHOICES.map((m) => ({ label: muteLabel[m], value: m }))}
            onValueChange={(muteChoice) => patch({ muteChoice, muteUntil: muteEnd(muteChoice, Date.now()) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Status companion")}>
        <SettingsCard>
          <SettingsSelect
            label={t("Status companion")}
            hint={t("A button in the workspace header with what needs you. Finishes and questions arrive there instead of as toasts.")}
            value={v.island}
            options={[
              { label: t("Always"), value: "always" },
              { label: t("When needed"), value: "needed" },
              { label: t("Off"), value: "off" },
            ]}
            onValueChange={(island) => patch({ island })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Motion")}>
        <SettingsCard>
          <SettingsSelect
            label={t("Motion")}
            hint={t("Full: every effect. Calm: no loops. Reduced: fades only.")}
            value={v.motion}
            options={MOTION_MODES.map((m) => ({ label: m === "full" ? t("Full") : m === "calm" ? t("Calm") : t("Reduced"), value: m }))}
            onValueChange={(motion) => patch({ motion })}
          />
          <SettingsRow label={t("State language")} hint={t("One look per state, on one shared clock. No two rows pulse in step.")}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 8 }}>
              {(
                [
                  ["think", t("Thinking")],
                  ["run", t("Running")],
                  ["wait", t("Needs you")],
                  ["compact", t("Compacting")],
                  ["done", t("To review")],
                  ["snoozed", t("Snoozed")],
                  ["bad", t("Failed")],
                ] as const
              ).map(([kind, label], i) => (
                <GlyphLegendItem key={kind} kind={kind} label={label} c={c} seed={`legend-${i * 7}`} look={look} />
              ))}
            </View>
          </SettingsRow>
          <SettingsSwitch
            label={t("Hold the list while you read")}
            hint={t("Rows don't move under your pointer. The new order waits until you look away.")}
            value={v.holdList}
            onValueChange={(holdList) => patch({ holdList })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Review")}>
        <SettingsCard>
          <SettingsSelect
            label={t("Offer to hold new tasks")}
            hint={t("When you owe this many lines of review and write a new task on Home, Faro asks whether to start it now or queue it until you've caught up.")}
            value={String(v.brake)}
            options={BRAKE_STEPS.map((n) => ({ label: n === 0 ? t("Off") : t("{n} lines", { n }), value: String(n) }))}
            onValueChange={(n) => patch({ brake: Number(n) })}
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

/**
 * The wordmark intro. As the app opens, "faro" in a quiet italic rises letter by letter out of a
 * blur while a lamp turns behind it, one sweep of light crosses the word, the tagline follows word
 * by word, and the veil lifts onto the app: under two seconds, then three quarters of one to go.
 *
 * It never stands in the way. Any key, click or tap skips it at once; it plays once a session and
 * only in the app's first moments (lighthouse.ts); the app renders behind it the whole time; and
 * with reduced motion it is one still frame that fades. It sits in a Modal, so it covers the
 * whole window from wherever it is mounted, on web and on phones.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Modal, Platform, Pressable, Text, View, useWindowDimensions, type TextStyle, type ViewStyle } from "react-native";
import { useT } from "./i18n";
import { INTRO, LAUNCH_WINDOW_MS, WORD, claimIntro, easedRange, introLedger, introLitMs, introRunMs, introSwallows, letterSpan, mayPlayIntro, sweepGradient, wordSpan, type Span } from "./lighthouse";
import { SANS, type Colors } from "./tokens";
import { useReducedMotion } from "./ui";
import { holdStage } from "./stage";
import { hostOverlayOpen, installKeys, watchHostOverlay } from "./web";

const WEB = Platform.OS === "web";
const NATIVE_DRIVER = !WEB;
/** The fluid curve the veil leaves on; the sweep's quick-out, soft-landing one. */
const FLUID = Easing.bezier(0.32, 0.72, 0, 1);
const SWEEP = Easing.bezier(0.2, 0.8, 0.2, 1);
/** Instrument Serif comes with the Faro look on web; phones have Georgia or the system serif. */
const SERIF = Platform.select({ ios: "Georgia", android: "serif", default: "'Instrument Serif', 'Iowan Old Style', Georgia, serif" });
/** The intro is night in every theme: a dark veil, a pale word. */
const INK = "#F4F1F8";
/** 14px text: 0.66 keeps 4.5:1 even over the veil's lightest point above a white app (AA). */
const TAGLINE_INK = "rgba(236, 233, 244, 0.66)";
const ORIENTATIONS = ["portrait", "portrait-upside-down", "landscape", "landscape-left", "landscape-right"] as const;

/** A dark veil, lighter where the word is, over the app blurred (web); a plain dark one on phones. */
const VEIL: ViewStyle = WEB
  ? ({
      backgroundImage: "radial-gradient(80% 70% at 50% 45%, rgba(14, 14, 20, 0.84), rgba(5, 5, 9, 0.96))",
      backdropFilter: "blur(20px)",
      WebkitBackdropFilter: "blur(20px)",
    } as unknown as ViewStyle)
  : { backgroundColor: "rgba(8, 8, 12, 0.95)" };

/** The lamp: a narrow warm wedge of a conic gradient, faded at the centre and towards the edges. */
const BEAM_MASK = "radial-gradient(closest-side, transparent 4%, #000 14%, rgba(0, 0, 0, 0.55) 42%, transparent 78%)";
const BEAM: ViewStyle = {
  backgroundImage: "conic-gradient(from 0deg, transparent 0deg 316deg, rgba(255, 236, 214, 0.045) 334deg, rgba(255, 242, 228, 0.12) 351deg, transparent 360deg)",
  maskImage: BEAM_MASK,
  WebkitMaskImage: BEAM_MASK,
} as unknown as ViewStyle;

const FILL: ViewStyle = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };

/** Waiting for `enabled`, playing, leaving, or done for the session. */
type Phase = "wait" | "play" | "leave" | "gone";

/**
 * Mount it always, as Faro first shows (the sidebar's Home item), with `enabled` true once the
 * settings have loaded with "Play intro" on. Its first render marks the app's first moment; it
 * plays only if enabled within a moment of that (lighthouse.ts LAUNCH_WINDOW_MS) and only once a
 * session, and otherwise renders nothing. `enabled` turning false while it plays lets it go.
 *
 * `onLeave` fires as it starts to go (the cue for the app's own entrance), `onDone` once it is
 * gone; neither fires when it doesn't play. It removes itself: don't unmount it from either.
 */
export function FaroIntro({ c, enabled, onLeave, onDone }: { c: Colors; enabled: boolean; onLeave?: () => void; onDone?: () => void }) {
  const t = useT();
  const reduce = useReducedMotion();
  const win = useWindowDimensions();
  // This intro's claim on the session's one intro. A ref survives a remount of the same element.
  const token = useRef<object>({}).current;
  const [phase, setPhase] = useState<Phase>(() => {
    const now = Date.now();
    const ledger = introLedger(now);
    if (!enabled) return "wait";
    // A host overlay (Paseo 0.19.1's #overlay-root) is up: its focus trap and the Modal's would fight.
    if (hostOverlayOpen()) return "gone";
    // Taken by another copy: wait, it may be one Paseo is about to unmount (claim below decides).
    return mayPlayIntro(ledger, token, now) ? "play" : now - ledger.bornAt <= LAUNCH_WINDOW_MS ? "wait" : "gone";
  });
  const [lit, setLit] = useState(false);
  const clock = useRef(new Animated.Value(0)).current; // in beats (lighthouse.ts INTRO)
  const spin = useRef(new Animated.Value(0)).current;
  const sweep = useRef(new Animated.Value(0)).current;
  const out = useRef(new Animated.Value(0)).current;
  const left = useRef(false);
  const ended = useRef(false);
  const live = useRef(true);
  const latest = useRef({ onLeave, onDone });
  useLayoutEffect(() => {
    latest.current = { onLeave, onDone };
  });

  // Claim before the first paint, so a second copy of Faro (one per host) never shows a frame.
  useLayoutEffect(() => {
    if (!enabled || (phase !== "wait" && phase !== "play")) return;
    if (hostOverlayOpen()) {
      setPhase("gone");
      return;
    }
    const mine = claimIntro(introLedger(), token, Date.now());
    if (!mine) setPhase("gone");
    else if (phase === "wait") setPhase("play");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // Paseo can mount the sidebar's Home row, and this with it, then replace it at once. A copy that
  // goes before it played gives the session's intro back, so the copy that stays plays it.
  useLayoutEffect(
    () => () => {
      const ledger = introLedger();
      if (ledger.owner === token && !left.current) ledger.owner = null;
    },
    [token],
  );

  // While it plays, the app's first entrance waits (stage.ts); it starts as the veil lifts.
  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (phase === "play" && !release.current) release.current = holdStage();
    if ((phase === "leave" || phase === "gone") && release.current) {
      release.current();
      release.current = null;
    }
  }, [phase]);
  useEffect(
    () => () => {
      release.current?.();
      release.current = null;
    },
    [],
  );

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      sweep.stopAnimation();
      out.stopAnimation();
    };
  }, [sweep, out]);

  const leave = useCallback(
    (skipped: boolean) => {
      if (left.current) return;
      left.current = true;
      clock.stopAnimation();
      setPhase("leave");
      latest.current.onLeave?.();
      const ms = reduce ? INTRO.stillExitMs : skipped ? INTRO.skipExitMs : INTRO.exitMs;
      let done = false;
      const finish = () => {
        if (done || ended.current) return;
        done = true;
        if (!live.current) return;
        ended.current = true;
        setPhase("gone");
        latest.current.onDone?.();
      };
      Animated.timing(out, { toValue: 1, duration: ms, easing: FLUID, useNativeDriver: NATIVE_DRIVER }).start(finish);
      // A window with no frames (hidden at launch) still loses the veil.
      setTimeout(finish, ms + 500);
    },
    [clock, out, reduce],
  );

  // A host overlay opened over it: go at once, with no exit, so the Modal never shares the screen
  // with the host's focus trap (they would bounce focus every microtask and freeze the renderer).
  const abort = useCallback(() => {
    const first = !left.current;
    left.current = true;
    clock.stopAnimation();
    sweep.stopAnimation();
    out.stopAnimation();
    release.current?.();
    release.current = null;
    setPhase("gone");
    if (first) latest.current.onLeave?.();
    if (ended.current) return;
    ended.current = true;
    latest.current.onDone?.();
  }, [clock, sweep, out]);

  // The run: the clock drives every letter and word; the word lights up at its beat; the intro
  // leaves when the clock ends. With reduced motion, one still frame instead, then a fade.
  useEffect(() => {
    if (phase !== "play") return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (reduce) {
      clock.stopAnimation();
      clock.setValue(INTRO.end);
      timers.push(setTimeout(() => leave(false), INTRO.stillMs));
      return () => timers.forEach(clearTimeout);
    }
    const run = Animated.timing(clock, { toValue: INTRO.end, duration: introRunMs(), easing: Easing.linear, useNativeDriver: NATIVE_DRIVER });
    run.start(({ finished }) => {
      if (finished) leave(false);
    });
    timers.push(
      setTimeout(() => {
        setLit(true);
        if (WEB) Animated.timing(sweep, { toValue: 1, duration: INTRO.sweepMs, easing: SWEEP, useNativeDriver: false }).start();
      }, introLitMs()),
    );
    // The app never waits on frames: if the clock stalls, the intro still ends.
    timers.push(setTimeout(() => leave(false), introRunMs() + 1500));
    return () => {
      run.stop();
      timers.forEach(clearTimeout);
    };
  }, [phase, reduce, clock, sweep, leave]);

  // "Play intro" turned off while it plays: it goes as if skipped.
  useEffect(() => {
    if (!enabled && phase === "play") leave(true);
  }, [enabled, phase, leave]);

  // The lamp turns through the whole intro, its exit included (web only: phones draw no gradients).
  const showing = phase === "play" || phase === "leave";
  useEffect(() => {
    if (!WEB || reduce || !showing) return;
    const turn = Animated.loop(Animated.timing(spin, { toValue: 1, duration: INTRO.beamTurnMs, easing: Easing.linear, useNativeDriver: false }));
    turn.start();
    return () => turn.stop();
  }, [reduce, showing, spin]);

  useLayoutEffect(() => {
    if (!showing) return;
    return watchHostOverlay(abort);
  }, [showing, abort]);

  // Any key skips (web; phones have no keyboard). See introSwallows for which keys it keeps.
  useEffect(() => {
    if (phase !== "play") return;
    return installKeys((k) => {
      leave(true);
      return introSwallows(k);
    });
  }, [phase, leave]);

  const words = t("Your agents, in sight.").split(" ");
  const letters = useMemo(() => [...WORD].map((_, i) => rise(clock, letterSpan(i), INTRO.letters.blur, INTRO.letters.lift, INTRO.letters.tilt)), [clock]);
  const lines = useMemo(() => words.map((_, i) => rise(clock, wordSpan(i), INTRO.words.blur, INTRO.words.lift, 0)), [clock, words.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const leaving = useMemo(
    () => ({
      veil: { opacity: out.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) },
      beam: { opacity: out.interpolate({ inputRange: [0, 0.6], outputRange: [1, 0], extrapolate: "clamp" }) },
      content: {
        transform: [{ scale: out.interpolate({ inputRange: [0, 1], outputRange: [1, reduce ? 1 : INTRO.exitScale] }) }],
        ...(WEB && !reduce ? { filter: out.interpolate({ inputRange: [0, 1], outputRange: ["blur(0px)", `blur(${INTRO.exitBlur}px)`] }) } : null),
      },
    }),
    [out, reduce],
  );

  if (!showing || hostOverlayOpen()) return null;

  // 136px on a desktop window, smaller on a phone; the italic's overhang gets room on both sides.
  const size = Math.round(Math.min(136, Math.max(64, win.width * 0.28)));
  const pad = Math.round(size * 0.14);
  const track = -0.02 * size;
  const big = Math.ceil(Math.max(win.width, win.height) * 1.7);
  const glyph: TextStyle = { fontFamily: SERIF, fontStyle: "italic", fontWeight: "400", fontSize: size, lineHeight: size, color: INK };
  const shine = WEB && lit;

  return (
    <Modal
      transparent
      visible
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={[...ORIENTATIONS]}
      onRequestClose={() => leave(true)}
    >
      <Animated.View style={[FILL, VEIL, leaving.veil]}>
        {WEB ? (
          <Animated.View
            pointerEvents="none"
            style={[
              { position: "absolute", width: big, height: big, left: (win.width - big) / 2, top: (win.height - big) / 2 },
              BEAM,
              leaving.beam,
              { transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: [`${INTRO.beamFromDeg}deg`, `${INTRO.beamFromDeg + 360}deg`] }) }] },
            ]}
          />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Skip the intro")}
          focusable={false}
          onPressIn={() => leave(true)}
          style={[FILL, { alignItems: "center", justifyContent: "center", paddingHorizontal: 24 }]}
        >
          <Animated.View pointerEvents="none" style={[{ alignItems: "center", gap: 12 }, leaving.content as ViewStyle]}>
            <View accessible accessibilityRole="header" accessibilityLabel="Faro" style={{ flexDirection: "row" }}>
              <View style={{ flexDirection: "row", opacity: shine ? 0 : 1 }}>
                {[...WORD].map((ch, i) => (
                  <Animated.View key={i} style={[letters[i], i < WORD.length - 1 ? { marginRight: track } : null]}>
                    <Text style={[glyph, { paddingHorizontal: pad, marginHorizontal: -pad, paddingBottom: Math.round(size * 0.08) }]}>{ch}</Text>
                  </Animated.View>
                ))}
              </View>
              {shine ? (
                // Lit: the word as one run of text, so a single sweep of light can cross it. It sits
                // exactly over the letters it replaces.
                <Animated.Text
                  style={[
                    glyph,
                    {
                      position: "absolute",
                      top: 0,
                      left: -pad,
                      paddingHorizontal: pad,
                      paddingBottom: Math.round(size * 0.08),
                      letterSpacing: track,
                      color: "transparent",
                      backgroundImage: sweepGradient(c.accent),
                      backgroundSize: "300% 100%",
                      backgroundClip: "text",
                      WebkitBackgroundClip: "text",
                    } as unknown as TextStyle,
                    { backgroundPosition: sweep.interpolate({ inputRange: [0, 1], outputRange: ["100% 0%", "0% 0%"] }) } as unknown as TextStyle,
                  ]}
                >
                  {WORD}
                </Animated.Text>
              ) : null}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: 4, maxWidth: 520 }}>
              {words.map((w, i) => (
                <Animated.View key={i} style={lines[i]}>
                  <Text style={{ fontFamily: SANS, fontSize: 14, lineHeight: 17, letterSpacing: 0.07, color: TAGLINE_INK }}>{w}</Text>
                </Animated.View>
              ))}
            </View>
          </Animated.View>
        </Pressable>
      </Animated.View>
    </Modal>
  );
}

/**
 * One piece rising out of the blur over `span` of the clock: it fades in, climbs `lift` px, turns
 * upright from `tilt` degrees and sharpens from `blur` px (blur on web only).
 */
function rise(clock: Animated.Value, span: Span, blur: number, lift: number, tilt: number): ViewStyle {
  const e = clock.interpolate({ ...easedRange(span), extrapolate: "clamp" });
  const lifted = { translateY: e.interpolate({ inputRange: [0, 1], outputRange: [lift, 0] }) };
  const upright = { rotate: e.interpolate({ inputRange: [0, 1], outputRange: [`${tilt}deg`, "0deg"] }) };
  // Animated styles: the interpolations are values Animated.View reads, typed here as their result.
  return {
    opacity: e,
    transform: tilt ? [lifted, upright] : [lifted],
    ...(WEB ? { filter: e.interpolate({ inputRange: [0, 1], outputRange: [`blur(${blur}px)`, "blur(0px)"] }) } : null),
  } as unknown as ViewStyle;
}

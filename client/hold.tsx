/**
 * Press and hold to confirm: for a command that can't be undone, one tap is too easy. The button
 * fills while held and acts when full; let go early and it says "Keep holding"; a quick tap says
 * "Press and hold". A screen reader can't hold, so its activate arms first and confirms second.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useT } from "./i18n";
import { R, SANS, alpha, type Colors } from "./tokens";
import { useReducedMotion } from "./ui";

export const HOLD_MS = 1_100;
/** A press shorter than this is a tap, not an attempt to hold. */
const TAP_MS = 180;
const WEB = Platform.OS === "web";

export function HoldButton({
  c,
  label,
  icon = "Trash2",
  onConfirm,
  height = 36,
  disabled,
  busy,
}: {
  c: Colors;
  label: string;
  icon?: string;
  onConfirm: () => void;
  height?: number;
  disabled?: boolean;
  busy?: boolean;
}) {
  const t = useT();
  const reduced = useReducedMotion();
  const fill = useRef(new Animated.Value(0)).current;
  const anim = useRef<Animated.CompositeAnimation | null>(null);
  const started = useRef(0);
  const done = useRef(false);
  const [hint, setHint] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const danger = c.statusDanger;

  const say = (text: string | null) => {
    if (hintTimer.current) clearTimeout(hintTimer.current);
    setHint(text);
    if (text) hintTimer.current = setTimeout(() => setHint(null), 1_600);
  };
  useEffect(
    () => () => {
      if (hintTimer.current) clearTimeout(hintTimer.current);
      anim.current?.stop();
    },
    [],
  );

  const start = () => {
    if (disabled || busy) return;
    done.current = false;
    started.current = Date.now();
    say(null);
    anim.current?.stop();
    anim.current = Animated.timing(fill, { toValue: 1, duration: HOLD_MS, easing: Easing.linear, useNativeDriver: !WEB });
    anim.current.start(({ finished }) => {
      if (!finished) return;
      done.current = true;
      onConfirm();
      fill.setValue(0);
    });
  };

  const end = () => {
    if (done.current || disabled || busy) return;
    anim.current?.stop();
    const held = Date.now() - started.current;
    Animated.timing(fill, { toValue: 0, duration: reduced ? 0 : 180, easing: Easing.out(Easing.quad), useNativeDriver: !WEB }).start();
    say(held < TAP_MS ? t("Press and hold") : t("Keep holding"));
  };

  const text = armed ? t("Activate again to confirm") : (hint ?? label);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t("Press and hold to confirm")}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }} aria-disabled={!!disabled} aria-busy={!!busy}
      accessibilityActions={[{ name: "activate" }]}
      onAccessibilityAction={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
      onPressIn={start}
      onPressOut={end}
      disabled={disabled}
      style={{ height, borderRadius: R.control, overflow: "hidden", justifyContent: "center", paddingHorizontal: 14, backgroundColor: alpha(danger, 0.14), opacity: disabled ? 0.45 : 1 }}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          { position: "absolute", left: 0, top: 0, bottom: 0, right: 0, backgroundColor: alpha(danger, 0.36), transformOrigin: "left" } as ViewStyle,
          { transform: [{ scaleX: fill }] },
        ]}
      />
      <View pointerEvents="none" style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 }}>
        <Icon name={icon} size={14} color={danger} />
        <Text numberOfLines={1} style={{ color: danger, fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
          {text}
        </Text>
      </View>
    </Pressable>
  );
}

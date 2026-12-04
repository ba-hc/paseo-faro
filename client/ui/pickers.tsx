import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { SPRING } from "../motion";
import { MONO, R, SANS, T, alpha, springCss, type Colors, type Hover } from "../tokens";
import { edge } from "./glass";
import { PixelLoader } from "./glyphs";
import { blend, chipLook, hv, separators, switchThumb } from "./looks";
import { MotionIcon, WEB, useEase, useReducedMotion } from "./motion-store";

let pillMove: ViewStyle | null = null;
const PILL_MOVE = (): ViewStyle => {
  if (pillMove) return pillMove;
  const css = springCss(SPRING.pill.stiffness, SPRING.pill.damping, SPRING.pill.mass);
  return (pillMove = { transitionProperty: "transform, width", transitionDuration: `${css.ms}ms`, transitionTimingFunction: css.easing } as unknown as ViewStyle);
};

/** An on/off switch: a 40 × 20 track and a capsule thumb that springs across. */
export function Switch({ c, value, onChange, label, disabled }: { c: Colors; value: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  const reduce = useReducedMotion();
  const h = hv(c);
  const ease = useEase("background-color", 250);
  const [held, setHeld] = useState(false);
  const target = switchThumb(value, held);
  const x = useRef(new Animated.Value(target.x)).current;
  const w = useRef(new Animated.Value(target.width)).current;
  useEffect(() => {
    if (WEB) return;
    if (reduce) {
      x.setValue(target.x);
      w.setValue(target.width);
      return;
    }
    const anim = Animated.parallel([
      Animated.spring(x, { toValue: target.x, ...SPRING.pill, useNativeDriver: false }),
      Animated.spring(w, { toValue: target.width, ...SPRING.pill, useNativeDriver: false }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [reduce, x, w, target.x, target.width]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: !!disabled }} aria-checked={value} aria-disabled={!!disabled}
      disabled={disabled}
      hitSlop={10}
      onPressIn={() => setHeld(true)}
      onPressOut={() => setHeld(false)}
      onPress={() => onChange(!value)}
    >
      {(st) => {
        const hovered = !disabled && !!(st as Hover).hovered;
        const track = value ? (hovered ? blend(c.accent, "#000000", 0.88) : c.accent) : hovered ? h.trackHover : h.track;
        return (
          <View style={[{ width: 40, height: 20, borderRadius: 10, backgroundColor: track, opacity: disabled ? 0.5 : 1 } as ViewStyle, ease]}>
            {WEB ? (
              <View
                style={[
                  {
                    position: "absolute",
                    top: 2,
                    left: 0,
                    width: target.width,
                    height: 16,
                    borderRadius: 8,
                    backgroundColor: "#FFFFFF",
                    transform: [{ translateX: target.x }],
                    ...edge("0 2px 4px 0 rgba(0, 0, 0, 0.04), 0 1px 2px 0 rgba(0, 0, 0, 0.12), 0 0 1px 0 rgba(0, 0, 0, 0.06)"),
                  },
                  reduce ? null : PILL_MOVE(),
                ]}
              />
            ) : (
              <Animated.View
                style={{
                  position: "absolute",
                  top: 2,
                  left: x,
                  width: w,
                  height: 16,
                  borderRadius: 8,
                  backgroundColor: "#FFFFFF",
                  ...edge("0 2px 4px 0 rgba(0, 0, 0, 0.04), 0 1px 2px 0 rgba(0, 0, 0, 0.12), 0 0 1px 0 rgba(0, 0, 0, 0.06)"),
                }}
              />
            )}
          </View>
        );
      }}
    </Pressable>
  );
}

/** A pill chip. `active` tints it with the accent; `onPress` makes it a button. */
export function Chip({
  c,
  label,
  icon,
  active,
  onPress,
  dot,
  count,
  mono,
  flat,
  accessibilityLabel,
  busy,
  disabled,
  onLongPress,
}: {
  c: Colors;
  label: string;
  icon?: string;
  active?: boolean;
  onPress?: () => void;
  dot?: string;
  count?: number;
  mono?: boolean;
  flat?: boolean;
  accessibilityLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  onLongPress?: () => void;
}) {
  const off = !!busy || !!disabled;
  const ease = useEase("background-color, color, transform, opacity", 150);
  const body = (hovered: boolean, pressed = false) => {
    const look = chipLook(c, { active, flat, hovered });
    const quiet = active ? c.accent : flat && !hovered ? look.ink : c.foregroundMuted;
    return (
      <View
        style={[{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 30,
          paddingHorizontal: flat ? 10 : 12,
          borderRadius: R.chip,
          backgroundColor: look.fill,
          opacity: disabled && !busy ? 0.5 : 1,
          transform: [{ scale: pressed ? 0.97 : 1 }],
        } as ViewStyle, ease]}
      >
        {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot }} /> : null}
        {busy ? <PixelLoader color={quiet} size={2} /> : icon ? <MotionIcon name={icon} size={14} color={quiet} active={hovered && !off} /> : null}
        <Text
          numberOfLines={1}
          style={{
            color: look.ink,
            fontSize: T.small,
            fontWeight: "500",
            letterSpacing: -0.1,
            fontFamily: mono ? MONO : SANS,
          }}
        >
          {label}
        </Text>
        {count !== undefined ? <Text style={{ color: quiet, fontSize: 12, fontVariant: ["tabular-nums"] }}>{count}</Text> : null}
      </View>
    );
  };
  if (!onPress) return body(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!active, disabled: off, busy: !!busy }} aria-selected={!!active} aria-disabled={off} aria-busy={!!busy}
      disabled={off}
      hitSlop={7}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      {(state) => body(!off && !!(state as Hover).hovered, !off && !!(state as Hover).pressed)}
    </Pressable>
  );
}

/** A segmented control: a pill track, and one raised pill that springs to the chosen segment. */
export function Segmented<K extends string>({
  c,
  options,
  value,
  onChange,
  label,
  stretch = true,
}: {
  c: Colors;
  options: ReadonlyArray<{ key: K; label: string }>;
  value: K | null;
  onChange: (key: K) => void;
  label: string;
  stretch?: boolean;
}) {
  const h = hv(c);
  const ease = useEase("color, opacity", 150);
  const reduce = useReducedMotion();
  const [boxes, setBoxes] = useState<Record<string, { x: number; w: number }>>({});
  const box = value !== null ? boxes[value] : undefined;
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  useEffect(() => {
    if (!box) return;
    if (!placed.current || reduce) {
      placed.current = true;
      x.setValue(box.x);
      w.setValue(box.w);
      return;
    }
    if (WEB) return;
    const anim = Animated.parallel([
      Animated.spring(x, { toValue: box.x, ...SPRING.pill, useNativeDriver: false }),
      Animated.spring(w, { toValue: box.w, ...SPRING.pill, useNativeDriver: false }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [box?.x, box?.w, reduce, x, w]);
  const selected = options.findIndex((o) => o.key === value);
  const lines = separators(options.length, selected);
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignSelf: stretch ? "stretch" : "flex-start",
        padding: 3,
        borderRadius: R.chip,
        backgroundColor: h.rest,
      }}
    >
      {box ? (
        WEB ? (
          <View
            pointerEvents="none"
            style={[
              { position: "absolute", top: 3, bottom: 3, left: 0, width: box.w, transform: [{ translateX: box.x }], borderRadius: R.chip, backgroundColor: h.thumb, ...edge(h.thumbShadow) },
              placed.current && !reduce ? PILL_MOVE() : null,
            ]}
          />
        ) : (
          <Animated.View
            pointerEvents="none"
            style={{ position: "absolute", top: 3, bottom: 3, left: x, width: w, borderRadius: R.chip, backgroundColor: h.thumb, ...edge(h.thumbShadow) }}
          />
        )
      ) : null}
      {options.map((o, i) => {
        const on = o.key === value;
        const own = on && !box;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on }} aria-checked={on}
            hitSlop={6}
            onPress={() => onChange(o.key)}
            onLayout={(e) => {
              const { x: left, width } = e.nativeEvent.layout;
              setBoxes((b) => (b[o.key]?.x === left && b[o.key]?.w === width ? b : { ...b, [o.key]: { x: left, w: width } }));
            }}
            style={{
              flexGrow: stretch ? 1 : 0,
              flexBasis: stretch ? 0 : "auto",
              height: 24,
              paddingHorizontal: stretch ? 8 : 11,
              borderRadius: R.chip,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: own ? h.thumb : "transparent",
              ...edge(own ? h.thumbShadow : "none"),
            }}
          >
            {(st) => (
              <>
                <View
                  pointerEvents="none"
                  style={[{ position: "absolute", left: 0, top: "28%", height: "44%", width: 1, borderRadius: 1, backgroundColor: alpha(c.foregroundMuted, 0.28), opacity: lines[i] ? 1 : 0 } as ViewStyle, ease]}
                />
                <Text
                  numberOfLines={1}
                  style={[{ color: on || (st as Hover).hovered ? c.foreground : c.foregroundMuted, opacity: on ? 1 : (st as Hover).hovered ? 0.82 : 1, fontSize: T.micro, fontWeight: "500", fontFamily: SANS } as TextStyle, ease as TextStyle]}
                >
                  {o.label}
                </Text>
              </>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

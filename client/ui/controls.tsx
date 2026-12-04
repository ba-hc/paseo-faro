import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, TextInput, View, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { useTooltip } from "../motion";
import { R, SANS, alpha, isLight, type Colors, type Hover, accentInk } from "../tokens";
import { accentFill } from "./glass";
import { PixelLoader } from "./glyphs";
import { BUTTON_SIZE, buttonLook, type ButtonSize, type ButtonVariant } from "./looks";
import { MotionIcon, useEase } from "./motion-store";
import { Chip } from "./pickers";

/** The one button: a pill in five variants and three sizes (30, 26, 22 px). */
export function Button({
  c,
  label,
  icon,
  onPress,
  onLongPress,
  variant = "secondary",
  size = "md",
  busy,
  disabled,
  armed,
  accessibilityLabel,
  tip,
  shortcut,
  trailingIcon,
}: {
  c: Colors;
  label?: string;
  icon?: string;
  onPress: () => void;
  onLongPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  busy?: boolean;
  disabled?: boolean;
  armed?: boolean;
  accessibilityLabel?: string;
  tip?: string | null;
  shortcut?: string;
  trailingIcon?: string;
}) {
  const s = BUTTON_SIZE[size];
  const off = !!busy || !!disabled;
  const ease = useEase("background-color, color, opacity, transform", 150);
  const tipProps = useTooltip(c, tip ?? null, shortcut);
  const padTap = s.height < 44 ? Math.ceil((44 - s.height) / 2) : 0;
  return (
    <Pressable
      {...tipProps}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: off, busy: !!busy }} aria-disabled={off} aria-busy={!!busy}
      disabled={off}
      hitSlop={padTap}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      {(st) => {
        const look = buttonLook(c, variant, !off && !!(st as Hover).hovered, armed);
        return (
          <View
            style={[{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: s.gap,
              height: s.height,
              minWidth: s.height,
              paddingHorizontal: label ? s.padding : 0,
              borderRadius: R.chip,
              backgroundColor: look.fill,
              opacity: disabled && !busy ? 0.5 : 1,
              transform: [{ scale: !off && (st as Hover).pressed ? s.press : 1 }],
            } as ViewStyle, ease]}
          >
            {busy ? <PixelLoader color={look.ink} size={2} /> : icon ? <MotionIcon name={icon} size={s.icon} color={look.ink} active={!off && !!(st as Hover).hovered} /> : null}
            {label ? (
              <Text numberOfLines={1} style={{ color: look.ink, fontSize: s.font, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
                {label}
              </Text>
            ) : null}
            {trailingIcon ? <Icon name={trailingIcon} size={s.icon - 2} color={look.ink} /> : null}
          </View>
        );
      }}
    </Pressable>
  );
}

/** A plain accent text button with a chevron, like "See all" on iOS. */
export function LinkButton({ c, label, onPress, accessibilityLabel }: { c: Colors; label: string; onPress: () => void; accessibilityLabel?: string }) {
  const ease = useEase("opacity", 120);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      hitSlop={8}
      onPress={onPress}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 1, paddingVertical: 4, opacity: (st as Hover).pressed ? 0.45 : (st as Hover).hovered ? 0.7 : 1 } as ViewStyle, ease]}
    >
      <Text style={{ color: accentInk(c), fontSize: 13, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>{label}</Text>
      <Icon name="ChevronRight" size={14} color={c.accent} />
    </Pressable>
  );
}

/** Icon-only button with a soft hover fill. */
export function IconButton({
  c,
  icon,
  label,
  onPress,
  size = 30,
  tone,
  filled,
  disabled,
  dimmed,
  busy,
  tip,
  shortcut,
}: {
  c: Colors;
  icon: string;
  label: string;
  onPress: () => void;
  size?: number;
  tone?: string;
  filled?: boolean;
  disabled?: boolean;
  dimmed?: boolean;
  busy?: boolean;
  tip?: string | null;
  shortcut?: string;
}) {
  const ease = useEase("background-color, transform, opacity, box-shadow", 150);
  const off = disabled || dimmed;
  const tipProps = useTooltip(c, tip === undefined ? label : tip, shortcut);
  const padTap = size < 44 ? Math.ceil((44 - size) / 2) : 0;
  return (
    <Pressable
      {...tipProps}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      aria-disabled={off ? true : undefined}
      aria-busy={busy ? true : undefined}
      disabled={disabled}
      hitSlop={padTap}
      onPress={onPress}
      style={(state) => [{
        width: size,
        height: size,
        borderRadius: filled ? size / 2 : R.control,
        alignItems: "center",
        justifyContent: "center",
        ...(filled ? accentFill(c, off) : { backgroundColor: (state as Hover).hovered ? alpha(c.foreground, isLight(c.surface0) ? 0.06 : 0.09) : "transparent" }),
        opacity: off && !filled ? 0.4 : 1,
        transform: [{ scale: (state as { pressed?: boolean }).pressed && !disabled ? 0.92 : 1 }],
      }, ease]}
    >
      {(state) =>
        busy ? (
          <PixelLoader color={filled ? (off ? c.foregroundMuted : c.accentForeground) : (tone ?? c.foregroundMuted)} size={Math.max(2, Math.round(size / 12))} />
        ) : (
          <MotionIcon
            name={icon}
            size={Math.round(size * 0.5)}
            color={filled ? (off ? c.foregroundMuted : c.accentForeground) : (tone ?? c.foregroundMuted)}
            active={!off && !!(state as Hover).hovered}
          />
        )
      }
    </Pressable>
  );
}

/** A one-line field that sends or backs out: Enter sends, Escape cancels (web). */
export function InlineInput({
  c,
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
  submitLabel,
  submitIcon = "Send",
  busy = false,
  optional = false,
  maxWidth,
}: {
  c: Colors;
  value: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  placeholder: string;
  submitLabel: string;
  submitIcon?: string;
  busy?: boolean;
  optional?: boolean;
  maxWidth?: number;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const empty = !optional && !value.trim();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center", maxWidth }}>
      <TextInput
        autoFocus
        accessibilityLabel={placeholder}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={() => {
          if (!empty && !busy) onSubmit();
        }}
        onKeyPress={(e) => {
          if (e.nativeEvent.key !== "Escape") return;
          (e as unknown as { stopPropagation?: () => void }).stopPropagation?.();
          onCancel();
        }}
        editable={!busy}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        style={{
          flexGrow: 1,
          flexBasis: 200,
          minWidth: 0,
          minHeight: 36,
          color: c.foreground,
          fontSize: 12.5,
          fontFamily: SANS,
          paddingVertical: 7,
          paddingHorizontal: 10,
          borderRadius: R.control,
          borderWidth: 0,
          outlineWidth: 0,
          backgroundColor: alpha(c.foreground, light ? 0.05 : 0.08),
        }}
      />
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Chip c={c} icon={submitIcon} label={submitLabel} busy={busy} disabled={empty || busy} onPress={onSubmit} />
        <Chip c={c} label={t("Cancel")} disabled={busy} onPress={onCancel} />
      </View>
    </View>
  );
}

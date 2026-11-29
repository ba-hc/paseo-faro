import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { samePreset, type PresetShape } from "../logic";
import { useArmedKey } from "../picker";
import { useTooltip } from "../motion";
import { R, SANS, alpha, isLight, type Colors, type Hover } from "../tokens";
import { Chip, Enter, useEase } from "../ui";

/** The most presets a host keeps; the Save chip goes away at the cap. */
export const MAX_PRESETS = 12;

/** A small icon button inside a preset pill; its press doesn't apply the preset. */
function PillAction({
  c,
  icon,
  label,
  onPress,
  tone,
  onFocusChange,
}: {
  c: Colors;
  icon: string;
  label: string;
  onPress: () => void;
  tone?: string;
  /** Keyboard focus shows the actions, as hover does. */
  onFocusChange: (focused: boolean) => void;
}) {
  const tip = useTooltip(c, label);
  const ease = useEase("background-color, transform", 120);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onFocus={() => onFocusChange(true)}
      onBlur={() => onFocusChange(false)}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      style={(st) => [{
        width: 20,
        height: 20,
        borderRadius: R.chip,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: (st as Hover).hovered ? alpha(tone ?? c.foreground, 0.12) : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.92 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name={icon} size={12} color={tone ?? c.foregroundMuted} />
    </Pressable>
  );
}

function PresetChip({
  c,
  name,
  active,
  touch,
  armed,
  onApply,
  onArm,
  onDisarm,
  onRemove,
  onRename,
}: {
  c: Colors;
  name: string;
  active: boolean;
  touch: boolean;
  /** The first tap on × armed it: the next one removes. */
  armed: boolean;
  onApply: () => void;
  onArm: () => void;
  onDisarm: () => void;
  onRemove: () => void;
  onRename: (name: string) => void;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const ease = useEase("background-color, transform", 140);
  const fade = useEase("opacity", 140);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  // Renaming swaps the pill for a field: the action that had focus is gone, so it doesn't hold the tools open.
  const rename = () => {
    setFocused(false);
    setDraft(name);
  };
  const pill = (hovered: boolean): ViewStyle => ({
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: R.chip,
    backgroundColor: armed
      ? alpha(c.statusDanger, light ? 0.1 : 0.18)
      : active
        ? alpha(c.accent, light ? 0.12 : 0.22)
        : alpha(c.foreground, hovered ? (light ? 0.08 : 0.12) : light ? 0.045 : 0.07),
  });

  if (draft !== null) {
    const commit = () => {
      const next = draft.trim().slice(0, 60);
      setDraft(null);
      if (next && next !== name) onRename(next);
    };
    return (
      <View style={pill(true)}>
        <Icon name="Pencil" size={12} color={c.foregroundMuted} />
        <TextInput
          value={draft}
          onChangeText={setDraft}
          autoFocus
          selectTextOnFocus
          maxLength={60}
          accessibilityLabel={t("Preset name")}
          onSubmitEditing={commit}
          onBlur={commit}
          onKeyPress={(e) => {
            if (e.nativeEvent.key === "Escape") {
              (e as unknown as { stopPropagation?: () => void }).stopPropagation?.();
              setDraft(null);
            }
          }}
          style={{ minWidth: 90, color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS, outlineWidth: 0, borderWidth: 0, paddingVertical: 0 }}
        />
      </View>
    );
  }

  // The actions keep their room and fade in on hover, so the pill never changes width under the
  // pointer. Touch screens, with no hover, always show them; so does keyboard focus.
  const tools = touch || hover || focused || armed;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Preset {name}", { name })}
        accessibilityState={{ selected: active }}
        onPress={onApply}
        onLongPress={rename}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        style={(st) => [pill(!!(st as Hover).hovered), { paddingRight: 5, transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }] }, ease]}
      >
        <Icon name="Bookmark" size={13} color={active ? c.accent : c.foregroundMuted} />
        <Text numberOfLines={1} style={{ color: armed ? c.statusDanger : active ? c.accent : c.foreground, fontSize: 13, fontWeight: active ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS }}>
          {armed ? t("Remove {name}?", { name }) : name}
        </Text>
        <View style={[{ flexDirection: "row", alignItems: "center", opacity: tools ? 1 : 0 }, fade]}>
          {armed ? null : <PillAction c={c} icon="Pencil" label={t("Rename {name}", { name })} onPress={rename} onFocusChange={setFocused} />}
          <PillAction
            c={c}
            icon={armed ? "Check" : "X"}
            tone={armed ? c.statusDanger : undefined}
            label={armed ? t("Confirm: remove {name}", { name }) : t("Remove {name}", { name })}
            onPress={armed ? onRemove : onArm}
            onFocusChange={setFocused}
          />
        </View>
      </Pressable>
      {/* An armed remove says how to back out, not only that it waits. */}
      {armed ? <Chip c={c} flat label={t("Cancel")} accessibilityLabel={t("Keep {name}", { name })} onPress={onDisarm} /> : null}
    </>
  );
}

/**
 * Saved launch setups: one tap restores one. Hover (or a touch screen) shows rename and remove;
 * remove asks for a second tap, and a long press renames too. With nothing saved and nothing worth
 * saving, the bar still keeps its one row, empty: a mode that offers "Save as preset" then fills
 * it in place instead of pushing the composer down.
 */
export function PresetBar<P extends PresetShape & { id: string; name: string }>({
  c,
  touch,
  presets,
  current,
  canSave,
  onApply,
  onRemove,
  onRename,
  onSave,
}: {
  c: Colors;
  /** No hover here: the rename and remove buttons always show. */
  touch: boolean;
  presets: readonly P[];
  current: PresetShape;
  canSave: boolean;
  onApply: (p: P) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onSave: () => void;
}) {
  const t = useT();
  const removing = useArmedKey();
  return (
    <Enter delay={60} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6, minHeight: presets.length || canSave ? 30 : 0 }}>
      {presets.map((p) => (
        <PresetChip
          key={p.id}
          c={c}
          name={p.name}
          active={samePreset(p, current)}
          touch={touch}
          armed={removing.armed === p.id}
          onApply={() => {
            removing.arm(null);
            onApply(p);
          }}
          onArm={() => removing.arm(p.id)}
          onDisarm={() => removing.arm(null)}
          onRemove={() => {
            removing.arm(null);
            onRemove(p.id);
          }}
          onRename={(name) => onRename(p.id, name)}
        />
      ))}
      {canSave ? (
        <Chip c={c} flat icon="BookmarkPlus" label={presets.length ? t("Save") : t("Save as preset")} accessibilityLabel={t("Save this setup as a preset")} onPress={onSave} />
      ) : null}
    </Enter>
  );
}

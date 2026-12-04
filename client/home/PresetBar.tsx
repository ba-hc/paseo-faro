import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { samePreset, type PresetShape } from "../logic";
import { useArmedKey } from "../picker";
import { useTooltip } from "../motion";
import { Popover } from "../popover";
import { R, SANS, alpha, isLight, type Colors, type Hover } from "../tokens";
import { micro, useEase } from "../ui";
import { ComposerIcon, MenuHeader, MenuRow, MenuRule } from "./Chips";

/** The most presets a host keeps; Save goes quiet at the cap. */
export const MAX_PRESETS = 12;

/** 1.25: a preset row gives under a press on web (ui/depth.ts `[data-faro-press]`). */
const PRESS = micro({ press: true });

/** A small icon button inside a preset row; its press doesn't apply the preset. */
function RowAction({ c, icon, label, onPress, tone }: { c: Colors; icon: string; label: string; onPress: () => void; tone?: string }) {
  const tip = useTooltip(c, label);
  const ease = useEase("background-color, transform", 120);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      style={(st) => [
        {
          width: 24,
          height: 24,
          borderRadius: R.badge + 2,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: (st as Hover).hovered ? alpha(tone ?? c.foreground, 0.12) : "transparent",
          transform: [{ scale: (st as Hover).pressed ? 0.92 : 1 }],
        } as ViewStyle,
        ease,
      ]}
    >
      <Icon name={icon} size={13} color={tone ?? c.foregroundMuted} />
    </Pressable>
  );
}

function PresetRow({
  c,
  name,
  active,
  touch,
  armed,
  onApply,
  onArm,
  onRemove,
  onRename,
}: {
  c: Colors;
  name: string;
  active: boolean;
  touch: boolean;
  /** The first tap on remove armed it: the next one removes. */
  armed: boolean;
  onApply: () => void;
  onArm: (on: boolean) => void;
  onRemove: () => void;
  onRename: (name: string) => void;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const ease = useEase("background-color", 120);
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    const commit = () => {
      const next = draft.trim().slice(0, 60);
      setDraft(null);
      if (next && next !== name) onRename(next);
    };
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9, height: 34, paddingHorizontal: 8, borderRadius: R.control, backgroundColor: alpha(c.foreground, light ? 0.06 : 0.08) }}>
        <Icon name="Pencil" size={13} color={c.foregroundMuted} />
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
          style={{ flex: 1, color: c.foreground, fontSize: 13, fontWeight: "500", fontFamily: SANS, outlineWidth: 0, borderWidth: 0, paddingVertical: 0 }}
        />
      </View>
    );
  }
  return (
    <Pressable
      ref={PRESS as never}
      accessibilityRole="button"
      accessibilityLabel={t("Preset {name}", { name })}
      accessibilityState={{ selected: active }} aria-selected={active}
      onPress={onApply}
      onLongPress={() => setDraft(name)}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
          height: 34,
          paddingLeft: 8,
          paddingRight: 4,
          borderRadius: R.control,
          backgroundColor: armed ? alpha(c.statusDanger, light ? 0.08 : 0.14) : (st as Hover).hovered ? alpha(c.foreground, light ? 0.06 : 0.08) : "transparent",
        } as ViewStyle,
        ease,
      ]}
    >
      {(st) => {
        // The actions keep their room and show on hover, so the row never changes under the pointer.
        const tools = touch || armed || !!(st as Hover).hovered;
        return (
          <>
            <View style={{ width: 18, alignItems: "center" }}>
              <Icon name="Bookmark" size={14} color={active ? c.accent : c.foregroundMuted} />
            </View>
            <Text numberOfLines={1} style={{ flex: 1, color: armed ? c.statusDanger : c.foreground, fontSize: 13, fontWeight: active ? "500" : "400", fontFamily: SANS }}>
              {armed ? t("Remove {name}?", { name }) : name}
            </Text>
            {active && !tools ? <Icon name="Check" size={14} color={c.accent} /> : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 1, opacity: tools ? 1 : 0 }} pointerEvents={tools ? "auto" : "none"}>
              {armed ? (
                <>
                  <RowAction c={c} icon="X" label={t("Keep {name}", { name })} onPress={() => onArm(false)} />
                  <RowAction c={c} icon="Check" tone={c.statusDanger} label={t("Confirm: remove {name}", { name })} onPress={onRemove} />
                </>
              ) : (
                <>
                  <RowAction c={c} icon="Pencil" label={t("Rename {name}", { name })} onPress={() => setDraft(name)} />
                  <RowAction c={c} icon="Trash2" label={t("Remove {name}", { name })} onPress={() => onArm(true)} />
                </>
              )}
            </View>
          </>
        );
      }}
    </Pressable>
  );
}

/**
 * Saved launch setups (mode, models, council), behind a bookmark in the composer's row: one tap
 * restores one. Rename and remove show on hover (always on a touch screen); remove asks twice.
 * "Save current setup" keeps what is on screen, when it's worth keeping and not saved already.
 */
export function PresetMenu<P extends PresetShape & { id: string; name: string }>({
  c,
  compact,
  touch,
  open,
  onToggle,
  onClose,
  presets,
  current,
  currentLabel,
  canSave,
  onApply,
  onRemove,
  onRename,
  onSave,
}: {
  c: Colors;
  compact: boolean;
  /** No hover here: the rename and remove buttons always show. */
  touch: boolean;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  presets: readonly P[];
  current: PresetShape;
  /** The mode on screen, named in the Save row. */
  currentLabel: string;
  canSave: boolean;
  onApply: (p: P) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onSave: () => void;
}) {
  const t = useT();
  const anchor = useRef<unknown>(null);
  const removing = useArmedKey();
  const any = presets.some((p) => samePreset(p, current));
  return (
    <>
      <ComposerIcon
        c={c}
        icon="Bookmark"
        label={t("Presets")}
        tip={t("Presets: mode, models and council")}
        on={open || any}
        anchor={anchor}
        onPress={onToggle}
      />
      <Popover c={c} open={open} onClose={onClose} anchor={anchor} width={320} maxHeight={440} compact={compact} label={t("Presets")}>
        <View style={{ padding: 6, flexShrink: 1, minHeight: 0 }}>
          <MenuHeader c={c} title={t("Presets")} note={t("mode, models, council")} />
          <ScrollView style={{ flexShrink: 1, maxHeight: 300 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {presets.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 8, paddingVertical: 10, fontFamily: SANS }}>{t("No presets yet.")}</Text>
            ) : (
              presets.map((p) => (
                <PresetRow
                  key={p.id}
                  c={c}
                  name={p.name}
                  active={samePreset(p, current)}
                  touch={touch}
                  armed={removing.armed === p.id}
                  onApply={() => {
                    removing.arm(null);
                    onApply(p);
                    onClose();
                  }}
                  onArm={(on) => removing.arm(on ? p.id : null)}
                  onRemove={() => {
                    removing.arm(null);
                    onRemove(p.id);
                  }}
                  onRename={(name) => onRename(p.id, name)}
                />
              ))
            )}
          </ScrollView>
          <MenuRule c={c} />
          <MenuRow
            c={c}
            lead={<Icon name="Plus" size={14} color={c.foregroundMuted} />}
            label={t("Save current setup")}
            hint={currentLabel}
            disabled={!canSave}
            accessibilityLabel={t("Save this setup as a preset")}
            onPress={onSave}
          />
        </View>
      </Popover>
    </>
  );
}

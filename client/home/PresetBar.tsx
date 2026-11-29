import { View } from "react-native";
import { samePreset, type PresetShape } from "../logic";
import type { Colors } from "../tokens";
import { Chip, Enter } from "../ui";

/** The most presets a host keeps; the Save chip goes away at the cap. */
export const MAX_PRESETS = 12;

/**
 * Saved launch setups, one tap to restore and a long press to remove. The row and the Save chip
 * keep their space while hidden, so toggling a mode doesn't shift the composer under it.
 */
export function PresetBar<P extends PresetShape & { id: string; name: string }>({
  c,
  presets,
  current,
  canSave,
  onApply,
  onRemove,
  onSave,
}: {
  c: Colors;
  presets: readonly P[];
  current: PresetShape;
  canSave: boolean;
  onApply: (p: P) => void;
  onRemove: (id: string) => void;
  onSave: () => void;
}) {
  return (
    <Enter delay={60} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 }}>
      {presets.map((p) => (
        <Chip
          key={p.id}
          c={c}
          flat
          icon="Bookmark"
          label={p.name}
          active={samePreset(p, current)}
          accessibilityLabel={`Preset ${p.name}. Long press to remove`}
          onPress={() => onApply(p)}
          onLongPress={() => onRemove(p.id)}
        />
      ))}
      {canSave || presets.length < MAX_PRESETS ? (
        <View
          pointerEvents={canSave ? "auto" : "none"}
          aria-hidden={!canSave}
          importantForAccessibility={canSave ? "auto" : "no-hide-descendants"}
          accessibilityElementsHidden={!canSave}
          style={{ opacity: canSave ? 1 : 0 }}
        >
          <Chip c={c} flat icon="BookmarkPlus" label={presets.length ? "Save" : "Save as preset"} accessibilityLabel="Save this setup as a preset" disabled={!canSave} onPress={onSave} />
        </View>
      ) : null}
    </Enter>
  );
}

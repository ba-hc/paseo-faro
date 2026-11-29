import { GlyphTile, Row, Section, panelStyle } from "../picker";
import { useT } from "../i18n";
import type { Colors } from "../tokens";
import { Enter } from "../ui";
import type { Shape } from "../composer";

type Starter = { label: string; icon: string; text: string };

/**
 * Home's wand: refine the prompt before the workspace exists (the same Structure and Sharpen as
 * the composer's Tools sheet), undo that, and the starters, which stay here once typing hides them.
 */
export function WandPanel({
  c,
  empty,
  canRevert,
  starters,
  onShape,
  onRevert,
  onStarter,
}: {
  c: Colors;
  /** No prompt yet: shaping has nothing to work on. */
  empty: boolean;
  canRevert: boolean;
  starters: ReadonlyArray<Starter>;
  onShape: (id: Shape) => void;
  onRevert: () => void;
  onStarter: (s: Starter) => void;
}) {
  const t = useT();
  const shapes = [
    { id: "structure" as const, label: "Structure", description: "Goal, context, done when, check", icon: "ListChecks" },
    { id: "sharpen" as const, label: "Sharpen", description: "A deeper version of the task", icon: "Sparkles" },
  ];
  return (
    <Enter style={panelStyle(c)}>
      <Section c={c} title="Shape the prompt">
        {canRevert ? (
          <Row c={c} check={false} tile={<GlyphTile c={c} icon="Undo2" />} title={t("Revert prompt")} detail={t("Back to what you wrote")} selected={false} label={t("Revert prompt")} onPress={onRevert} />
        ) : null}
        {shapes.map((s) => (
          <Row
            key={s.id}
            c={c}
            check={false}
            dim={empty}
            tile={<GlyphTile c={c} icon={s.icon} />}
            title={t(s.label)}
            detail={empty ? t("Write the task first") : t(s.description)}
            selected={false}
            label={t(s.label)}
            onPress={() => onShape(s.id)}
          />
        ))}
      </Section>
      <Section c={c} title="Starters">
        {starters.map((s) => (
          <Row
            key={s.label}
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon={s.icon} />}
            title={t(s.label)}
            detail={empty ? s.text.split("\n")[0] : t("Replaces the draft; Revert brings it back")}
            selected={false}
            label={t("Starter: {label}", { label: t(s.label) })}
            onPress={() => onStarter(s)}
          />
        ))}
      </Section>
    </Enter>
  );
}

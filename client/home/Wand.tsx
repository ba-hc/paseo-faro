import { useEffect, useRef } from "react";
import { Platform, ScrollView, View } from "react-native";
import { GlyphTile, Row, Section, panelStyle, useHighlight } from "../picker";
import { useT } from "../i18n";
import type { Colors } from "../tokens";
import type { Shape } from "../composer";

type Starter = { label: string; icon: string; text: string };
/** One of the user's own prompts, saved from the composer's Tools sheet. */
type Snippet = { id: string; label: string; text: string };

/** The keys the wand reads; the app's TS config has no DOM lib. */
type Key = {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  target?: { id?: string; tagName?: string } | null;
  preventDefault(): void;
  stopPropagation(): void;
};

/** The Home prompt's DOM id: the wand only takes keys typed there (or with nothing focused). */
export const HOME_PROMPT_ID = "faro-home-prompt";
declare const window: {
  addEventListener(type: "keydown", fn: (e: Key) => void, capture?: boolean): void;
  removeEventListener(type: "keydown", fn: (e: Key) => void, capture?: boolean): void;
};

/**
 * Home's wand: refine the prompt before the workspace exists (the same Structure and Sharpen as
 * the composer's Tools sheet), undo that, your own saved prompts, and the starters, which stay here
 * once typing hides them. While it's open, ArrowUp/ArrowDown move a highlight and Enter picks it.
 */
export function WandPanel({
  c,
  active,
  empty,
  canRevert,
  starters,
  yours,
  onShape,
  onRevert,
  onStarter,
  onSnippet,
}: {
  c: Colors;
  /** Open (not folding away): only then do the arrow keys belong to the wand. */
  active: boolean;
  /** No prompt yet: shaping has nothing to work on. */
  empty: boolean;
  canRevert: boolean;
  starters: ReadonlyArray<Starter>;
  /** Your templates (not steers: Home has no running chat to steer). */
  yours: ReadonlyArray<Snippet>;
  onShape: (id: Shape) => void;
  onRevert: () => void;
  onStarter: (s: Starter) => void;
  onSnippet: (s: Snippet) => void;
}) {
  const t = useT();
  const shapes = [
    { id: "structure" as const, label: "Structure", description: "Goal, context, done when, check", icon: "ListChecks" },
    { id: "sharpen" as const, label: "Sharpen", description: "A deeper version of the task", icon: "Sparkles" },
  ];
  // The keyboard's rows, in the order they show.
  const nav: Array<{ key: string; run: () => void }> = [
    ...(canRevert ? [{ key: "revert", run: onRevert }] : []),
    ...shapes.map((s) => ({ key: `shape:${s.id}`, run: () => onShape(s.id) })),
    ...yours.map((s) => ({ key: `own:${s.id}`, run: () => onSnippet(s) })),
    ...starters.map((s) => ({ key: `starter:${s.label}`, run: () => onStarter(s) })),
  ];
  const { hi, move } = useHighlight(nav.length, "");
  const lit = hi === null ? null : (nav[hi]?.key ?? null);
  const live = useRef({ hi, nav, move });
  live.current = { hi, nav, move };

  // Read on the window before the prompt field sees the key, so an arrow doesn't move its caret
  // and Enter on a highlighted row picks it instead of starting the task.
  useEffect(() => {
    if (!active || Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: Key) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      // A preset rename, a dialog or another pane keeps its own arrows and Enter.
      const el = e.target;
      if (el && el.id !== HOME_PROMPT_ID && el.tagName !== "BODY") return;
      const { hi: at, nav: rows, move: step } = live.current;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        step(e.key === "ArrowDown" ? 1 : -1);
      } else if (e.key === "Enter" && at !== null && rows[at]) {
        e.preventDefault();
        e.stopPropagation();
        rows[at].run();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);

  return (
    <View style={panelStyle(c)}>
      {/* Up to 40 saved prompts: a long list scrolls in place, so Send stays on screen. */}
      <ScrollView style={{ maxHeight: 380 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
      <Section c={c} title="Shape the prompt">
        {canRevert ? (
          <Row
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon="Undo2" />}
            title={t("Revert prompt")}
            detail={t("Back to what you wrote")}
            selected={false}
            highlighted={lit === "revert"}
            label={t("Revert prompt")}
            onPress={onRevert}
          />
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
            highlighted={lit === `shape:${s.id}`}
            label={t(s.label)}
            onPress={() => onShape(s.id)}
          />
        ))}
      </Section>
      {yours.length > 0 ? (
        <Section c={c} title="Yours">
          {yours.map((s) => (
            <Row
              key={s.id}
              c={c}
              check={false}
              tile={<GlyphTile c={c} icon="Bookmark" />}
              title={s.label}
              detail={empty ? t("Your template") : t("Added after a draft")}
              selected={false}
              highlighted={lit === `own:${s.id}`}
              label={t("Template: {label}", { label: s.label })}
              onPress={() => onSnippet(s)}
            />
          ))}
        </Section>
      ) : null}
      <Section c={c} title="Starters">
        {starters.map((s) => (
          <Row
            key={s.label}
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon={s.icon} />}
            title={t(s.label)}
            detail={empty ? t(s.text).split("\n")[0] : t("Replaces the draft; Revert brings it back")}
            selected={false}
            highlighted={lit === `starter:${s.label}`}
            label={t("Starter: {label}", { label: t(s.label) })}
            onPress={() => onStarter(s)}
          />
        ))}
      </Section>
      </ScrollView>
    </View>
  );
}

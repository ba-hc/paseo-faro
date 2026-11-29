import { copyText } from "@getpaseo/plugin/client/ui";
import { Component, createElement, useState, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { currentLang, translate, type Translate } from "./i18n";
import { SANS, type Colors, type Hover } from "./tokens";
import { syncLook } from "./web";

/**
 * An error in one card or screen stays in it. Old agents carry metadata from earlier versions, and
 * one unexpected shape used to take the whole chat or sidebar down with it; now that surface shows
 * a one-line note, a Retry that redraws it, and the rest keeps working.
 */
type Props = { name: string; color?: string; children: ReactNode };
type State = { error: Error | null };

/** No hooks here: the fallback must draw even when settings are what broke. */
const fallbackT: Translate = (en, vars) => translate(currentLang(), en, vars);

function Fallback({ name, color, error, onRetry }: { name: string; color: string; error: Error; onRetry: () => void }) {
  const t = fallbackT;
  const [copied, setCopied] = useState(false);
  const link = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={onPress}>
      {(s) => <Text style={{ color, fontSize: 12, fontWeight: "600", fontFamily: SANS, textDecorationLine: (s as Hover).hovered ? "underline" : "none" }}>{label}</Text>}
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, paddingVertical: 6, paddingHorizontal: 10 }} accessibilityRole="alert">
      <Text style={{ color, fontSize: 12, fontFamily: SANS, flexShrink: 1 }}>{t("Faro couldn't draw this {name}. The rest still works.", { name: t(name) })}</Text>
      {link(t("Retry"), onRetry)}
      {link(copied ? t("Copied") : t("Copy error"), () => {
        void copyText(`Faro: ${name}: ${error.message}\n${error.stack ?? ""}`.trim())
          .then(() => setCopied(true))
          .catch(() => undefined);
      })}
    </View>
  );
}

class Boundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Faro: ui ${this.props.name}:`, error, info.componentStack?.split("\n").slice(0, 4).join("\n"));
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return createElement(Fallback, {
      name: this.props.name,
      color: this.props.color ?? "#8a8f98",
      error: this.state.error,
      // A newer snapshot often fixes it (metadata caught up), so redraw before giving up on the card.
      onRetry: () => this.setState({ error: null }),
    });
  }
}

type Themed = { theme?: { colors?: Colors } };

/**
 * `Comp` inside its own error boundary, under the same props. Every screen and card passes
 * through here with its theme, so here the look (Pixel's corners, dark avatars) follows a theme
 * switch before the surface draws, whichever surface the host renders first.
 */
export function guarded<P extends object>(name: string, Comp: ComponentType<P>): ComponentType<P> {
  function Guarded(props: P) {
    const colors = (props as Themed).theme?.colors;
    if (colors?.surface0) syncLook(colors);
    const color = colors?.foregroundMuted;
    return createElement(Boundary, { name, ...(color ? { color } : {}), children: createElement(Comp, props) });
  }
  Guarded.displayName = `Guarded(${Comp.displayName ?? Comp.name ?? name})`;
  return Guarded;
}

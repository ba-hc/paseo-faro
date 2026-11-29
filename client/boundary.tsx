import { Component, createElement, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Text, View } from "react-native";

/**
 * An error in one card or screen stays in it. Old agents carry metadata from earlier versions, and
 * one unexpected shape used to take the whole chat or sidebar down with it; now that surface shows
 * a one-line note and the rest keeps working.
 */
type Props = { name: string; color?: string; children: ReactNode };
type State = { error: Error | null };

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
    return (
      <View style={{ paddingVertical: 6, paddingHorizontal: 10 }} accessibilityRole="alert">
        <Text style={{ color: this.props.color ?? "#8a8f98", fontSize: 12 }}>{`Faro couldn't draw this ${this.props.name}. The rest still works.`}</Text>
      </View>
    );
  }
}

type Themed = { theme?: { colors?: { foregroundMuted?: string } } };

/** `Comp` inside its own error boundary, under the same props. */
export function guarded<P extends object>(name: string, Comp: ComponentType<P>): ComponentType<P> {
  function Guarded(props: P) {
    const color = (props as Themed).theme?.colors?.foregroundMuted;
    return createElement(Boundary, { name, ...(color ? { color } : {}), children: createElement(Comp, props) });
  }
  Guarded.displayName = `Guarded(${Comp.displayName ?? Comp.name ?? name})`;
  return Guarded;
}

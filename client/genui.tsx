/**
 * Generative UI (1.26): a finished assistant answer that carries a table, a checklist or a
 * ```faro-ui block is redrawn as its prose with interactive widgets in place (shared/genui.ts cuts
 * it up, client/genui-widgets.tsx draws the widgets).
 *
 * Only a finished answer is touched: while it streams the transformer answers `undefined` and Paseo
 * draws the raw text as always, so tokens arrive with no parser in the way and nothing flickers.
 * When the answer completes, one parse (cached by text) decides whether it becomes a GenUI card.
 *
 * Like the transcript density (client/density.tsx), the transformer exists only while the setting
 * (`genUi`, on by default) is on; a change removes or adds it, which makes Paseo project the
 * transcript again. The renderer stays registered so a card already drawn keeps drawing.
 */
import { useSettings, type PluginClientContext, type PluginComposerItemProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, copyText } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { faroSettings } from "../shared/contracts";
import { GENUI_KIND, genuiCard, parseGenUi, type GenUiCard } from "../shared/genui";
import { guarded } from "./boundary";
import { GenUiWidgetView } from "./genui-widgets";
import { useT } from "./i18n";
import { MONO, R, SANS, T, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { dataAttr } from "./ui/motion-store";
import { ROOMY_ATTR } from "./web/chrome-css";

const WEB = Platform.OS === "web";

/** Answers longer than this are left to Paseo: a parse would cost more than the widgets give. */
const MAX_TEXT = 120_000;

let enabled = true;
let host: PluginClientContext | null = null;
let regs: Array<() => void> = [];

// One parse per distinct answer: Paseo projects the transcript again on many changes.
const cache = new Map<string, GenUiCard | null>();
function parseCached(text: string): GenUiCard | null {
  if (cache.has(text)) return cache.get(text) ?? null;
  const card = parseGenUi(text);
  if (cache.size >= 96) cache.delete(cache.keys().next().value as string);
  cache.set(text, card);
  return card;
}

/**
 * The transformer's answer for an assistant message: a GenUI card when the answer is complete,
 * GenUI is on and the text holds a widget; otherwise `undefined` (Paseo draws the text as it is).
 */
export function genUiTransform({ item, phase }: { item: { text: string }; phase: "streaming" | "complete" }) {
  if (phase !== "complete" || !enabled) return undefined;
  const text = item.text;
  if (!text || text.length > MAX_TEXT) return undefined;
  const card = parseCached(text);
  if (!card) return undefined;
  return { items: [{ type: "plugin" as const, kind: GENUI_KIND, version: 1, data: card }] };
}

function unmount(): void {
  for (const remove of regs) remove();
  regs = [];
}

function mount(): void {
  unmount();
  if (!host || !enabled) return;
  try {
    regs = [host.addTimelineTransformer({ id: "faro-genui", query: { itemType: "assistant_message" }, transform: genUiTransform })];
  } catch (error) {
    // An older Paseo that refuses the transformer: answers stay as Paseo draws them.
    console.error("Faro: generative UI:", error);
    unmount();
  }
}

/** Turns GenUI on or off; a change adds or removes the transformer. */
export function setGenUiEnabled(next: boolean): void {
  if (next === enabled) return;
  enabled = next;
  mount();
}

/** Whether GenUI is on right now. */
export function genUiEnabled(): boolean {
  return enabled;
}


function markRoomy(roomy: boolean): void {
  if (!WEB) return;
  const root = (globalThis as { document?: { documentElement?: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void } } }).document?.documentElement;
  if (!root) return;
  if (roomy) root.setAttribute(ROOMY_ATTR, "");
  else root.removeAttribute(ROOMY_ATTR);
}

/** Keeps GenUI and the compact chat in step with the settings (`genUi`, `chatCompact`, both on by default). */
export function useGenUiFeed(): boolean {
  const settings = useSettings(faroSettings);
  const values = settings.status === "ready" ? (settings.values as { genUi?: boolean; chatCompact?: boolean }) : null;
  const on = values ? (values.genUi ?? true) : null;
  const compact = values ? (values.chatCompact ?? true) : null;
  useEffect(() => {
    if (on !== null) setGenUiEnabled(on);
  }, [on]);
  useEffect(() => {
    if (compact !== null) markRoomy(!compact);
  }, [compact]);
  return on ?? enabled;
}

/** A composer item that draws nothing: it keeps the feed mounted wherever a thread is open. */
function GenUiFeed(_props: PluginComposerItemProps) {
  useGenUiFeed();
  return null;
}

/** Registered with the plugin: the renderer, the feed, the transformer while GenUI is on, and their clean-up. */
export function addGenUi(client: PluginClientContext): Array<() => void> {
  host = client;
  const out: Array<() => void> = [client.addTimelineRenderer({ kind: GENUI_KIND, version: 1, schema: genuiCard, Component: guarded("genui", GenUiMessage) }) as () => void];
  try {
    out.push(client.addComposerItem({ id: "faro-genui-feed", Component: guarded("genui", GenUiFeed) }) as () => void);
  } catch {
    // No composer items on this Paseo: GenUI stays on its default (on).
  }
  mount();
  out.push(() => {
    unmount();
    host = null;
    enabled = true;
    cache.clear();
  });
  return out;
}

// ── Prose ─────────────────────────────────────────────────────────────────────────────────────

export type ProsePart = { kind: "md"; text: string } | { kind: "code"; lang: string; code: string };

/** Prose cut at its fenced code blocks, so each block gets its own chrome and Copy button. */
export function splitProse(text: string): ProsePart[] {
  if (text.indexOf("```") < 0 && text.indexOf("~~~") < 0) return [{ kind: "md", text }];
  const lines = text.split("\n");
  const out: ProsePart[] = [];
  let md: string[] = [];
  const flush = () => {
    const s = md.join("\n");
    if (s.trim()) out.push({ kind: "md", text: s });
    md = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(lines[i]!);
    if (!open) {
      md.push(lines[i]!);
      continue;
    }
    const mark = open[1]!;
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j]!.trim();
      if (t.startsWith(mark) && t.replace(/[`~]/g, "") === "") {
        close = j;
        break;
      }
    }
    if (close < 0) {
      md.push(...lines.slice(i));
      break;
    }
    flush();
    out.push({ kind: "code", lang: open[2] ?? "", code: lines.slice(i + 1, close).join("\n") });
    i = close;
  }
  flush();
  return out;
}

function CodeBlock({ c, lang, code }: { c: Colors; lang: string; code: string }) {
  const t = useT();
  const light = isLight(c.surface0);
  const k = neutral(light);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = () =>
    void copyText(code).then(
      () => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1400);
      },
      () => undefined,
    );
  return (
    <View ref={dataAttr("data-faro-genui-code", "") as never} style={{ borderRadius: R.control + 2, backgroundColor: k.code, borderWidth: 1, borderColor: k.line2, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 12, paddingRight: 4, height: 28, borderBottomWidth: 1, borderBottomColor: k.line2 }}>
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: T.micro, fontFamily: MONO }}>{lang || "text"}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Copy code")}
          onPress={copy}
          style={(st) => ({ flexDirection: "row", alignItems: "center", gap: 5, height: 22, paddingHorizontal: 8, borderRadius: R.chip, backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.07) : "transparent" })}
        >
          <Icon name={copied ? "Check" : "Copy"} size={12} color={c.foregroundMuted} />
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{copied ? t("Copied") : t("Copy")}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Text selectable style={{ color: c.foreground, fontSize: 12.5, lineHeight: 19, fontFamily: MONO, paddingHorizontal: 12, paddingVertical: 10 }}>
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

function Prose({ c, text }: { c: Colors; text: string }) {
  return (
    <>
      {splitProse(text).map((part, i) =>
        part.kind === "code" ? (
          <CodeBlock key={`p${i}`} c={c} lang={part.lang} code={part.code} />
        ) : (
          <View key={`p${i}`} ref={dataAttr("data-faro-genui-prose", "") as never}>
            <Markdown>{part.text}</Markdown>
          </View>
        ),
      )}
    </>
  );
}

const COLUMN: ViewStyle = { width: "100%", maxWidth: 760, alignSelf: "center", paddingHorizontal: 8 };
/** ChatGPT-web measure: prose at 14.5px never runs past ~72 characters. */
const MEASURE: ViewStyle = WEB ? ({ maxWidth: "72ch" } as unknown as ViewStyle) : { maxWidth: 640 };

/** The GenUI answer: its prose and widgets, interleaved in the order the agent wrote them. */
export function GenUiMessage({ item, theme }: PluginTimelineItemProps<GenUiCard>) {
  const c = theme.colors;
  const t = useT();
  return (
    <View style={COLUMN}>
      <View ref={dataAttr("data-faro-genui", "") as never} testID="faro-genui" style={{ gap: 10, paddingVertical: 4 }}>
        {item.data.segments.map((seg, i) =>
          seg.kind === "prose" ? (
            <View key={`s${i}`} style={[MEASURE, { gap: 10 }]}>
              <Prose c={c} text={seg.text} />
            </View>
          ) : (
            <View key={`s${i}`} ref={dataAttr("data-faro-genui-widget", seg.widget.kind) as never}>
              <GenUiWidgetView widget={seg.widget} c={c} t={t} />
            </View>
          ),
        )}
      </View>
    </View>
  );
}

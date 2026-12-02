// The quiet text styles and the command well that the Checks tab's sections share (does it start, tests for this
// change, new problems, affected tests, build size, faster or slower, the lab).
import { Text, View } from "react-native";
import { MONO, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { ring } from "./ui";

/** A sentence of explanation under a label. */
export const note = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS });
/** A line of detail: when it ran, how long it took, what it ran. */
export const meta = (c: Colors) => ({ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS });
/** A small label, such as the one over a well. */
export const small = (c: Colors) => ({ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500" as const, fontFamily: SANS });

/** A command or a few lines of output, in a quiet well. */
export function Well({ c, label, text, prompt }: { c: Colors; label?: string; text: string; prompt?: boolean }) {
  const k = neutral(isLight(c.surface0));
  if (!text) return null;
  return (
    <View style={{ gap: 4 }}>
      {label ? <Text style={small(c)}>{label}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
        {prompt ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text> : null}
        <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

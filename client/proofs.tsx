/**
 * What an answer says about itself, set against what the turn did: how sure it is in words, claims
 * worth a second look with Ask for proof (queued for the end of the turn while the thread works),
 * how closely it followed its plan, and a plan's assumptions you can mark not true.
 */
import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { queueAction } from "../shared/contracts";
import { assumptionNo } from "../shared/review-contracts";
import { useT } from "./i18n";
import { MONO, R, SANS, alpha, isLight, neutral, type Colors, accentInk } from "./tokens";
import { Button, IconButton, Tag, ring, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Sure = { level: "sure" | "unsure" | "guess"; text: string; need: string | null };
type Claim = { text: string; why: string | null; bad: boolean; ask: string };
type Plan = { followed: number; total: number; outside: string[] };

/** Sends (or queues, while the thread works) a message of yours to the agent; says which. */
function useAsk(agentId: string) {
  const t = useT();
  const toast = useToast();
  const queue = useRpc(queueAction);
  const working = useAgent(agentId, (a) => a.status === "running") ?? false;
  return async (text: string): Promise<boolean> => {
    try {
      await queue({ agentId, action: "add", text });
      toast.show(working ? t("Queued for when this turn ends.") : t("Asked."));
      return true;
    } catch (e) {
      toast.error(errText(e));
      return false;
    }
  };
}

const LEVEL = { sure: { icon: "ShieldCheck", word: "Sure" }, unsure: { icon: "CircleHelp", word: "Unsure" }, guess: { icon: "Dices", word: "Guessing" } } as const;

/** One line in the evidence card: how sure the answer is, in words, and what it would take to be sure. */
export function SureLine({ c, agentId, sure }: { c: Colors; agentId: string; sure: Sure }) {
  const t = useT();
  const ask = useAsk(agentId);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const tone = sure.level === "sure" ? c.statusSuccess : sure.level === "unsure" ? c.statusWarning : c.statusDanger;
  const l = LEVEL[sure.level];
  const word = sure.level === "sure" ? t("Sure") : sure.level === "unsure" ? t("Unsure") : t("Guessing");
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 20, paddingHorizontal: 7, borderRadius: R.badge, backgroundColor: soft(c, tone) }}>
        <Icon name={l.icon} size={11} color={tone} />
        <Text style={{ color: tone, fontSize: 11, fontWeight: "600", fontFamily: SANS }}>{word}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{sure.text}</Text>
        {sure.need ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("To be sure I'd need: {need}", { need: sure.need })}</Text> : null}
      </View>
      {sure.need && !asked ? (
        <Button
          c={c}
          size="xs"
          variant="secondary"
          icon="Play"
          label={t("Do it")}
          busy={busy}
          disabled={busy}
          onPress={() => {
            setBusy(true);
            void ask(`To be sure about "${sure.text}", ${sure.need}. Do that and tell me what you find.`)
              .then((ok) => ok && setAsked(true))
              .finally(() => setBusy(false));
          }}
          accessibilityLabel={t("Ask the agent to do what it would need to be sure")}
        />
      ) : null}
    </View>
  );
}

/** A claim worth a second look: "claimed", or "doesn't match the diff" for a count the paths contradict. */
export function ClaimRow({ c, agentId, claim }: { c: Colors; agentId: string; claim: Claim }) {
  const t = useT();
  const ask = useAsk(agentId);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  // "The diff touches 1 schema file, not 6." as the daemon wrote it, in the interface language.
  const m = claim.why ? /^The diff touches (\d+) (?:(\w+) )?files?, not (\d+)\.$/.exec(claim.why) : null;
  const why = m
    ? t("The diff touches {real} {kind}, not {n}.", { real: m[1]!, kind: `${m[2] ? `${m[2]} ` : ""}${t(m[1] === "1" ? "file" : "files")}`, n: m[3]! })
    : (claim.why ?? t("Nothing ran that shows it."));
  return (
    <View style={{ gap: 3, paddingVertical: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
        {claim.bad ? <Tag c={c} tone={c.statusDanger} label={t("doesn't match the diff")} /> : <Tag c={c} label={t("claimed")} />}
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{`“${claim.text}”`}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 2 }}>
        <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {asked ? t("Asked. The answer lands below.") : why}
        </Text>
        {!asked ? (
          <Button
            c={c}
            size="xs"
            variant="ghost"
            icon="Search"
            label={t("Ask for proof")}
            busy={busy}
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void ask(claim.ask)
                .then((ok) => ok && setAsked(true))
                .finally(() => setBusy(false));
            }}
          />
        ) : (
          <View style={{ height: 20, paddingHorizontal: 7, borderRadius: R.badge, justifyContent: "center", backgroundColor: alpha(c.accent, 0.12) }}>
            <Text style={{ color: accentInk(c), fontSize: 11, fontWeight: "500", fontFamily: SANS }}>{t("proof asked")}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** "Followed 4 of 4 steps · 1 file outside the plan", with Ask why and That's fine. */
export function PlanLine({ c, agentId, plan }: { c: Colors; agentId: string; plan: Plan }) {
  const t = useT();
  const ask = useAsk(agentId);
  const [state, setState] = useState<"open" | "asked" | "fine">("open");
  const out = plan.outside;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <Icon name="Route" size={14} color={c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
          <Text style={{ fontWeight: "600", fontFamily: SANS }}>{t("Followed {n} of {m} steps", { n: plan.followed, m: plan.total })}</Text>
          {out.length ? ` · ${out.length === 1 ? t("1 file outside the plan") : t("{n} files outside the plan", { n: out.length })}: ` : ""}
          {out.length ? <Text style={{ fontFamily: MONO, color: c.foregroundMuted, fontSize: 11 }}>{out.slice(0, 3).join(", ")}</Text> : null}
        </Text>
      </View>
      {out.length && state === "open" ? (
        <>
          <Button c={c} size="xs" variant="ghost" label={t("Ask why")} onPress={() => void ask(`${out.length === 1 ? "This file is" : "These files are"} not in the plan: ${out.join(", ")}. Why did you change ${out.length === 1 ? "it" : "them"}?`).then((ok) => ok && setState("asked"))} />
          <Button c={c} size="xs" variant="ghost" label={t("That's fine")} onPress={() => setState("fine")} />
        </>
      ) : state === "asked" ? (
        <Tag c={c} label={t("asked")} />
      ) : state === "fine" ? (
        <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("fine")} />
      ) : null}
    </View>
  );
}

/**
 * A plan's assumptions with a tick and a cross each. A cross denies the plan with "Not true: …
 * Replan around it." Meant for the plan's permission card; the card passes the request's id.
 */
export function AssumptionsBlock({ c, agentId, requestId, items }: { c: Colors; agentId: string; requestId: string; items: readonly string[] }) {
  const t = useT();
  const toast = useToast();
  const no = useRpc(assumptionNo);
  const k = neutral(isLight(c.surface0));
  const [marks, setMarks] = useState<Record<number, "y" | "n" | "busy">>({});
  if (!items.length) return null;
  return (
    <View style={{ gap: 4, padding: 10, borderRadius: R.control, backgroundColor: k.well, ...ring(k.line2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="Lightbulb" size={13} color={c.foregroundMuted} />
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Assumes")}</Text>
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("Tell it which ones are wrong before it builds.")}</Text>
      </View>
      {items.map((text, i) => {
        const m = marks[i];
        return (
          <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 }}>
            <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{text}</Text>
            {m === "y" ? <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("true")} /> : m === "n" ? <Tag c={c} tone={c.statusDanger} icon="X" label={t("not true · it will replan")} /> : (
              <>
                <IconButton c={c} icon="Check" size={26} label={t("True")} disabled={m === "busy"} onPress={() => setMarks((cur) => ({ ...cur, [i]: "y" }))} />
                <IconButton
                  c={c}
                  icon="X"
                  size={26}
                  label={t("Not true")}
                  disabled={m === "busy"}
                  onPress={() => {
                    setMarks((cur) => ({ ...cur, [i]: "busy" }));
                    void no({ agentId, requestId, text })
                      .then(() => setMarks((cur) => ({ ...cur, [i]: "n" })))
                      .catch((e) => {
                        toast.error(errText(e));
                        setMarks((cur) => {
                          const next = { ...cur };
                          delete next[i];
                          return next;
                        });
                      });
                  }}
                />
              </>
            )}
          </View>
        );
      })}
    </View>
  );
}

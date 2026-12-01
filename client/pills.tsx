/**
 * The pills Faro puts above the composer, one chat at a time: a steer that waits (Send now, Edit,
 * Cancel), the activity capsule (helpers and terminals) and the agent's Next line as a suggestion.
 *
 * Paseo draws a pill for an agent a plugin names, so something has to name it. The composer's
 * Tools control is always mounted with its chat, so it hosts this hook: it works out what the chat
 * has to show, adds and updates the pills for that agent, and takes them away when the chat's
 * composer goes. Two composers of one agent share one pill.
 */
import { useAgent, useComposer, useRpc, useSettings, type PluginButton } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { faroSettings, steerAct } from "../shared/contracts";
import { capsuleTotal } from "../shared/capsule";
import { nextChip, nextOffer, nextPrompt } from "../shared/nextprompt";
import { RECAP_META } from "../shared/recap";
import { STEER_META, holdLabel, holdWaits, holdWindow, readSteer } from "../shared/steer";
import { CapsuleContent, capsuleTitle, useCapsuleCounts } from "./capsule";
import { useT } from "./i18n";
import { createPillRegistry, type PillSpec } from "./pillreg";
import { composerHost, type Self } from "./self";
import { useNow } from "./ui";

type Button = PluginButton<string>;
type Spec = PillSpec<Button>;

const pills = createPillRegistry<Button>();

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useFaroPills(self: Self | null): void {
  const composer = useComposer();
  const t = useT();
  const toast = useToast();
  const act = useRpc(steerAct);
  const settings = useSettings(faroSettings);
  const agentId = self?.agentId ?? "";
  // Strings, so the composer re-renders only when one of these changed, not on every update of the agent.
  const steerJson = useAgent(agentId, (a) => JSON.stringify(a.metadata[STEER_META] ?? null)) ?? "null";
  const recapJson = useAgent(agentId, (a) => JSON.stringify(a.metadata[RECAP_META] ?? null)) ?? "null";
  const metadata = useMemo(() => ({ [STEER_META]: JSON.parse(steerJson) as unknown, [RECAP_META]: JSON.parse(recapJson) as unknown }), [steerJson, recapJson]);
  const status = useAgent(agentId, (a) => a.status);
  const counts = useCapsuleCounts(self?.agentId ?? null, self?.workspaceId ?? null);
  const hold = readSteer(metadata);
  const counting = !!hold && !holdWaits(hold);
  const now = useNow(500, counting);
  // The countdown runs on this device's clock from when the hold was first seen, so a daemon whose
  // clock is a little off doesn't show a wrong number; the daemon sends when its own time is up.
  const first = useRef<{ id: string; at: number } | null>(null);
  if (hold && first.current?.id !== hold.id) first.current = { id: hold.id, at: Date.now() };
  const leftMs = hold && first.current ? Math.max(0, holdWindow(hold) - (now - first.current.at)) : 0;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const typing = composer.prompt.trim().length > 0;
  const suggest = settings.status !== "ready" || (settings.values as { suggestNext?: boolean }).suggestNext !== false;

  // What a press does, kept fresh without changing the pills' identity.
  const latest = useRef({ composer, act, toast, agentId, hold });
  latest.current = { composer, act, toast, agentId, hold };
  const actions = useMemo(
    () => ({
      now: () => void latest.current.act({ agentId: latest.current.agentId, action: "now" }).catch((e) => latest.current.toast.error(message(e))),
      cancel: () => void latest.current.act({ agentId: latest.current.agentId, action: "cancel" }).catch((e) => latest.current.toast.error(message(e))),
      edit: () =>
        void latest.current
          .act({ agentId: latest.current.agentId, action: "cancel" })
          .then((r) => {
            if (!r.text) return;
            const c = latest.current.composer;
            const draft = c.prompt.trimEnd();
            c.setPrompt(draft ? `${r.text}\n\n${draft}` : r.text);
            void c.focus().catch(() => undefined);
          })
          .catch((e) => latest.current.toast.error(message(e))),
    }),
    [],
  );

  const specs: Spec[] = [];
  if (self) {
    if (hold) {
      const label = holdLabel(hold, leftMs);
      const title = t(label.title, label.vars);
      specs.push({
        id: "faro-steer",
        key: `${hold.id}|${title}`,
        button: {
          title,
          icon: hold.error ? "CircleAlert" : hold.mode === "interrupt" ? "Zap" : "CornerDownRight",
          behavior: {
            kind: "menu",
            items: [
              { kind: "item", id: "now", title: hold.error ? t("Try again") : t("Send now"), icon: "Send", behavior: { kind: "action", onPress: actions.now } },
              { kind: "item", id: "edit", title: t("Edit"), icon: "Pencil", behavior: { kind: "action", onPress: actions.edit } },
              { kind: "item", id: "cancel", title: t("Cancel"), icon: "X", behavior: { kind: "action", onPress: actions.cancel } },
            ],
          },
        },
      });
    }
    if (capsuleTotal(counts) > 0) {
      const title = capsuleTitle(t, counts);
      specs.push({ id: "faro-capsule", key: title, button: { title, icon: "Activity", behavior: { kind: "popover", Content: CapsuleContent } } });
    }
    const offer = suggest ? nextOffer({ metadata, status, typing, dismissed, held: !!hold }) : null;
    if (offer) {
      const title = t("Next: {text}", { text: nextChip(offer.next) });
      specs.push({
        id: "faro-next",
        key: `${offer.at}|${title}`,
        button: {
          title,
          icon: "ArrowRight",
          behavior: {
            kind: "action",
            onPress: () => {
              const c = latest.current.composer;
              c.setPrompt(nextPrompt(offer.next));
              setDismissed(offer.at);
              void c.focus().catch(() => undefined);
            },
          },
        },
      });
    }
  }

  const sig = `${agentId}@${specs.map((s) => `${s.id}:${s.key}`).join("|")}`;
  const held = useRef(new Map<string, { agentId: string; key: string }>());
  useEffect(() => {
    const client = composerHost();
    if (!client) return;
    const mine = held.current;
    const want = new Map(specs.map((s) => [s.id, s]));
    for (const [id, h] of [...mine]) {
      if (want.has(id) && h.agentId === agentId) continue;
      pills.release(h.agentId, id);
      mine.delete(id);
    }
    for (const s of specs) {
      const had = mine.get(s.id);
      if (!had && self) {
        pills.acquire(client as never, self, s);
        mine.set(s.id, { agentId: self.agentId, key: s.key });
      } else if (had && had.key !== s.key) {
        pills.revise(had.agentId, s);
        had.key = s.key;
      }
    }
    // The specs are a function of what `sig` names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  useEffect(
    () => () => {
      for (const [id, h] of held.current) pills.release(h.agentId, id);
      held.current.clear();
    },
    [],
  );
}

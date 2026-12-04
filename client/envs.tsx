/**
 * "Settings the change needs" (Faro 1.18 C), for the Changes tab after "House checks": the environment variables this branch starts
 * to read (and the ones it stops reading), and whether each is declared where this repository declares its settings: an example .env
 * file, compose, a Dockerfile, CI, deploy files, the README. Agents add `process.env.STRIPE_KEY` and forget the example file, the CI
 * secret and the docs, and the app then fails only after it is deployed. Read with git and files on the daemon (no model, nothing leaves
 * the machine). It is quiet: nothing shows when no setting is new or left over, and it never holds a merge. A name with no default is
 * also checked against the names in your own .env files when Settings allows it (names only, never a value). "Tell the agent" queues one
 * note, behind a working turn the way the other Tell buttons do, and only from your tap.
 *
 * `<EnvsCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} />` goes right after `<HouseCard … />`.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { envsSignature, missingKinds, verdictFacts, type Kind } from "../shared/envs";
import { envsRead, envsTell, type EnvAddedOut, type EnvGoneOut } from "../shared/envs-contracts";
import { useT, type Translate } from "./i18n";
import { Fold } from "./motion";
import { MONO, R, SANS, T, type Colors } from "./tokens";
import { Button, Tag, soft } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How many settings show before the rest fold under "Show all". */
const SHOWN = 5;

/** What a kind of file is called on the card. */
function kindText(t: Translate, kind: Kind, example: string | null): string {
  switch (kind) {
    case "example":
      return example ?? ".env.example";
    case "compose":
      return t("compose");
    case "docker":
      return t("Dockerfile");
    case "ci":
      return t("CI");
    case "k8s":
      return t("Kubernetes");
    case "deploy":
      return t("deploy config");
    case "docs":
      return t("README");
  }
}

function AddedRow({ c, t, a, example }: { c: Colors; t: Translate; a: EnvAddedOut; example: string | null }) {
  const muted = { color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO } as const;
  const need = a.need === "required" ? t("No default") : a.need === "optional" ? t("Optional") : t("Has a default");
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 3 }}>
        <Text selectable style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: MONO }}>
          {a.name}
        </Text>
        <Tag c={c} label={need} />
      </View>
      <Text selectable numberOfLines={1} style={muted}>
        {`${a.first.path}:${a.first.line}  ·  `}
        <Text style={{ fontFamily: SANS }}>{a.places === 1 ? t("read in 1 place") : t("read in {n} places", { n: a.places })}</Text>
      </Text>
      {a.where.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {a.where.map((w) => (
            <Tag
              key={w.kind}
              c={c}
              label={w.has ? kindText(t, w.kind, example) : t("not in {where}", { where: kindText(t, w.kind, example) })}
              tone={w.has ? c.statusSuccess : c.statusWarning}
              icon={w.has ? "Check" : "X"}
            />
          ))}
        </View>
      ) : null}
      {a.local === "set" ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("set in your .env")}</Text> : null}
      {a.local === "unset" ? <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("not set here: the app may fail when it reads it")}</Text> : null}
    </View>
  );
}

function GoneRow({ c, t, g, example }: { c: Colors; t: Translate; g: EnvGoneOut; example: string | null }) {
  return (
    <View style={{ gap: 4 }}>
      <Text selectable style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: MONO }}>
        {g.name}
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("Nothing reads it any more, but it is still in")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
        {g.still.map((k) => (
          <Tag key={k} c={c} label={kindText(t, k, example)} tone={c.statusWarning} />
        ))}
      </View>
    </View>
  );
}

export function EnvsCard({ c, cwd, hostId, agentId }: { c: Colors; cwd: string; hostId: string; agentId: string | null }) {
  const t = useT();
  const toast = useToast();
  const read = useRpc(envsRead);
  const tell = useRpc(envsTell);
  const [busy, setBusy] = useState(false);
  /** The list the agent was last told about: a new list can be sent again. */
  const [told, setTold] = useState("");
  const [all, setAll] = useState(false);
  const q = useQuery({
    queryKey: ["faro-envs", hostId, cwd],
    queryFn: () => read({ cwd }),
    enabled: !!cwd,
    // Fresh for 15 s: a card mounting again (a tab switch) reuses it; polling stops while the window is hidden.
    staleTime: 15_000,
    refetchIntervalInBackground: false,
    refetchInterval: 30_000,
    retry: false,
  });
  // Quiet: no loading state, no error, and nothing when no setting is new or left over.
  const data = q.data;
  if (!data || (data.added.length === 0 && data.gone.length === 0)) return null;

  const facts = verdictFacts(data);
  const trouble = facts.missing > 0 || facts.gone > 0;
  const ink = trouble ? c.statusWarning : c.statusSuccess;
  const muted = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS } as const;
  const signature = envsSignature(data);
  const sent = told === signature;

  const parts: string[] = [];
  if (facts.added) parts.push(facts.added === 1 ? t("1 new setting") : t("{n} new settings", { n: facts.added }));
  if (facts.where) parts.push(t("{n} missing from {where}", { n: facts.missing, where: kindText(t, facts.where, data.example) }));
  else if (facts.added && data.kinds.length) parts.push(t("all declared"));
  if (facts.gone) parts.push(facts.gone === 1 ? t("1 no longer read") : t("{n} no longer read", { n: facts.gone }));
  const title = parts.join(", ");

  const why = !data.kinds.length
    ? t("Nothing in this repository declares its settings (no example .env file, compose file or deploy config), so there is nothing to compare these with.")
    : trouble
      ? t("The code now reads settings that aren't declared everywhere this repository declares its settings, so the app can fail only after it is deployed.")
      : t("Each new setting is declared where this repository declares its settings.");

  const rows = [
    ...data.added.map((a) => ({ key: `+${a.name}`, node: <AddedRow key={`+${a.name}`} c={c} t={t} a={a} example={data.example} /> })),
    ...data.gone.map((g) => ({ key: `-${g.name}`, node: <GoneRow key={`-${g.name}`} c={c} t={t} g={g} example={data.example} /> })),
  ];
  const first = rows.slice(0, SHOWN);
  const rest = rows.slice(SHOWN);
  const needsTell = data.added.some((a) => missingKinds(a).length > 0) || data.gone.length > 0;
  const usesLocal = data.added.some((a) => a.local !== null);

  const send = async () => {
    if (!agentId || busy) return;
    setBusy(true);
    try {
      const r = await tell({ cwd, agentId });
      if (r.ok) setTold(signature);
      toast[r.ok ? "show" : "error"](t(r.message));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 9, padding: 11, borderRadius: R.control, backgroundColor: soft(c, ink) }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={trouble ? "TriangleAlert" : "CircleCheck"} size={15} color={ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", lineHeight: 18, fontFamily: SANS }}>{title}</Text>
          <Text style={muted}>{why}</Text>
        </View>
      </View>

      <View style={{ gap: 10 }}>
        {first.map((r) => r.node)}
        {rest.length ? (
          <>
            <Fold open={all} gap={10}>
              {rest.map((r) => r.node)}
            </Fold>
            <View style={{ flexDirection: "row" }}>
              <Button c={c} size="xs" variant="ghost" label={all ? t("Show fewer") : t("Show all {n}", { n: rows.length })} onPress={() => setAll((v) => !v)} />
            </View>
          </>
        ) : null}
      </View>

      {data.more > 0 ? <Text style={muted}>{t("{n} more names weren't checked.", { n: data.more })}</Text> : null}
      {data.partial ? <Text style={muted}>{t("Some files weren't read (too many or too large), so this may be incomplete.")}</Text> : null}

      {needsTell && agentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button
            c={c}
            size="xs"
            variant="secondary"
            icon="Send"
            label={sent ? t("Told") : t("Tell the agent")}
            busy={busy}
            disabled={busy || sent}
            onPress={() => void send()}
            accessibilityLabel={t("Tell the agent: ask it to declare the new settings where this repository declares them")}
          />
          <Text style={{ ...muted, flex: 1, minWidth: 140 }}>{t("Asks it to add each new setting where this repository declares its settings, say in the README what it is for, and remove what nothing reads. It goes in at the end of the turn if the agent is working.")}</Text>
        </View>
      ) : null}
      <Text style={muted}>{t("Read from your code and config with git; nothing leaves your machine. This never holds a merge.")}</Text>
      {usesLocal ? <Text style={muted}>{t("Only the names in your local .env files are read, never the values.")}</Text> : null}
    </View>
  );
}

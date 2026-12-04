/**
 * Other accounts and paid credits on the surfaces that show quota (1.12 G): the options on a limit card
 * (your other account first, then another vendor, the wait, and paid credits only after a tap), the
 * accounts line in its Details, and one line per account in the quota dock. Everything shown is what
 * Paseo's usage reports say: provider and login names, windows left, a balance when the source has one.
 * Nothing here prices anything or switches accounts without a tap.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { limitContinue, limitOptions, readAccounts, type AccountOut, type LaneOut } from "../shared/account-contracts";
import { accountNote, clockAt, formatBalance } from "../shared/accounts";
import { VENDOR_LABEL, vendorOf } from "../shared/router";
import { hasVendorMark, VendorMark } from "./art";
import { useT, type Translate } from "./i18n";
import { Collapse } from "./motion";
import { openFaroSettings } from "./nav";
import { R, SANS, T, alpha, hairline, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Enter, PixelLoader, edge, useEase } from "./ui";

// ── Reading ───────────────────────────────────────────────────────────────────────────────────

/** The accounts you named, per host. Refreshes with the quota dock. */
export function useAccounts(hostId: string, on = true) {
  const read = useRpc(readAccounts);
  return useQuery({ queryKey: ["faro-accounts", hostId], queryFn: () => read({}), enabled: on, staleTime: 30_000, refetchInterval: 90_000, retry: 0 });
}

/** What a stopped thread may continue on, per thread. Empty for anyone who named no accounts. */
export function useLimitOptions(agentId: string, hostId: string, on = true) {
  const read = useRpc(limitOptions);
  return useQuery({ queryKey: ["faro-limit-options", hostId, agentId], queryFn: () => read({ agentId }), enabled: on, staleTime: 20_000, refetchInterval: 60_000, retry: 0 });
}

/** Faro's own problem words, translated; any other text came from the usage source and passes through. */
const OWN_PROBLEMS = new Set(["sign-in expired: open the CLI to sign in", "account rejects requests"]);

/** What an account's line says after its name: "62% left", "empty until 16:20", "$1.40 of $5.00". */
export function accountText(t: Translate, a: AccountOut, now = Date.now()): string {
  const n = accountNote(a);
  switch (n.kind) {
    case "left":
      return t("{pct}% left", { pct: n.pct });
    case "empty": {
      const at = clockAt(n.resetsAt, now);
      return at ? t("empty until {time}", { time: at }) : t("empty");
    }
    case "balance": {
      const left = formatBalance(n.unit, n.remaining);
      const limit = formatBalance(n.unit, n.limit);
      return left && limit ? t("{left} of {limit}", { left, limit }) : left ? t("{left} left", { left }) : (limit ?? t("no usage report"));
    }
    case "problem":
      return OWN_PROBLEMS.has(n.text) ? t(n.text) : n.text;
    default:
      return t("no usage report");
  }
}

// ── The quota dock: one line per account under its vendor ────────────────────────────────────

/** A colour for the dot before an account: calm while it has room, amber as it runs low or for credits, red when it is out. */
function dotColor(c: Colors, a: AccountOut): string {
  if (a.problem || a.out) return c.statusDanger;
  if (a.kind === "credits") return c.statusWarning;
  return a.left != null && a.left < 0.35 ? c.statusWarning : c.statusSuccess;
}

/** The accounts of one plan family, a quiet line each. Shown under that vendor's row in the quota dock. */
export function AccountLines({ c, accounts, now }: { c: Colors; accounts: readonly AccountOut[]; now: number }) {
  const t = useT();
  if (!accounts.length) return null;
  return (
    <View style={{ gap: 3, paddingLeft: 14, paddingBottom: 2 }}>
      {accounts.map((a) => (
        <View key={a.provider} accessible accessibilityLabel={`${a.title}: ${accountText(t, a, now)}${a.inUse ? `, ${t("in use")}` : ""}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dotColor(c, a) }} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>
            {a.title}
          </Text>
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
            {`${accountText(t, a, now)}${a.inUse ? ` · ${t("in use")}` : ""}`}
          </Text>
        </View>
      ))}
    </View>
  );
}

// ── The limit card ────────────────────────────────────────────────────────────────────────────

/** One way out, on one row: its mark, what it is, and a quiet word on the right. */
function Way({
  c,
  lead,
  title,
  detail,
  primary,
  warn,
  busy,
  disabled,
  expanded,
  onPress,
  label,
}: {
  c: Colors;
  lead: ReactNode;
  title: string;
  detail?: string | null;
  primary?: boolean;
  /** Costs money: the mark is amber. */
  warn?: boolean;
  busy?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  onPress: () => void;
  label: string;
}) {
  const ease = useEase("background-color, transform, opacity", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy, ...(expanded != null ? { expanded } : {}) }} aria-expanded={expanded ?? undefined} aria-disabled={!!disabled} aria-busy={!!busy}
      disabled={disabled || busy}
      onPress={onPress}
      style={(s) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
          minHeight: 40,
          paddingHorizontal: 12,
          borderRadius: R.control,
          backgroundColor: primary ? alpha(c.accent, (s as Hover).hovered ? 0.2 : 0.14) : alpha(c.foreground, (s as Hover).hovered ? 0.09 : 0.06),
          opacity: disabled && !busy ? 0.5 : 1,
          transform: [{ scale: (s as Hover).pressed ? 0.99 : 1 }],
        },
        ease,
      ]}
    >
      <View style={{ width: 18, alignItems: "center" }}>{busy ? <PixelLoader color={c.foregroundMuted} size={2} /> : lead}</View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: primary ? c.accent : c.foreground, fontSize: T.small, fontWeight: primary ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS }}>
        {title}
      </Text>
      <View style={{ flex: 1 }} />
      {detail ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, color: warn ? c.statusWarning : c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
          {detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

const money = (lane: LaneOut) => formatBalance(lane.balance?.unit ?? "usd", lane.balance?.remaining ?? null);

/** The order, in one sentence: which ways out there are, and that paid credits wait for your word. */
function orderLine(t: Translate, vendor: string, hasAccount: boolean, hasVendor: boolean, paid: boolean): string | null {
  const name = VENDOR_LABEL[vendor] ?? vendor;
  if (hasAccount && hasVendor) return paid ? t("In this order: your other {vendor} account, then another vendor. Paid credits only if you say so.", { vendor: name }) : t("In this order: your other {vendor} account, then another vendor.", { vendor: name });
  if (hasAccount) return paid ? t("Your other {vendor} account first. Paid credits only if you say so.", { vendor: name }) : t("Your other {vendor} account first.", { vendor: name });
  return paid ? t("Another vendor first. Paid credits only if you say so.") : null;
}

/**
 * The ways out of a quota limit. For anyone who named no accounts it is the card's old row of buttons,
 * unchanged. With accounts it is a short list in order: your other account of the same vendor, another
 * vendor, the wait, and paid credits last, which ask first and say what they cost without naming a price
 * (Paseo sends none). `onAction` is the card's own runner for the vendor hand-off, Resume and Don't auto-resume.
 */
export function LimitLanes({
  c,
  agentId,
  hostId,
  provider,
  alternative,
  auto,
  busy,
  onAction,
  onMoved,
}: {
  c: Colors;
  agentId: string;
  hostId: string;
  provider: string;
  alternative: string | null;
  auto: boolean;
  busy: string | null;
  /** `confirmed`: you answered "This spends money" for a vendor lane that bills extra. */
  onAction: (action: "handoff" | "resume" | "cancel", confirmed?: boolean) => void;
  onMoved: (agentId: string) => void;
}) {
  const t = useT();
  const toast = useToast();
  const options = useLimitOptions(agentId, hostId);
  const go = useRpc(limitContinue);
  const [mine, setMine] = useState<"account" | "paid" | null>(null);
  // Which paid lane the "This spends money" question is open on: the credits account, or a vendor lane that bills extra.
  const [asking, setAsking] = useState<"paid" | "vendor" | null>(null);
  // The question keeps its words while it folds away.
  const lastAsk = useRef<"paid" | "vendor">("paid");
  if (asking) lastAsk.current = asking;
  const o = options.data;
  const account = o?.account ?? null;
  const paid = o?.paid ?? null;
  const policy = o?.policy.paid ?? "ask";
  // The vendor hand-off bills money on top of a plan (Fable, Astra, per-token lanes): it follows the paid-credits rule too.
  const vendorPaid = !!alternative && !!o?.vendor?.paid;
  const showVendor = !!alternative && !(vendorPaid && policy === "never");
  const working = busy ?? mine;
  const cancel = auto ? <Button c={c} size="sm" variant="ghost" icon="BellOff" label={t("Don't auto-resume")} busy={busy === "cancel"} disabled={!!working && working !== "cancel"} onPress={() => onAction("cancel")} /> : null;

  const move = async (lane: "account" | "paid", confirmed: boolean) => {
    setMine(lane);
    try {
      const r = await go({ agentId, lane, ...(confirmed ? { confirmed: true } : {}) });
      toast.show(r.message);
      setAsking(null);
      if (r.agentId) onMoved(r.agentId);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setMine(null);
    }
  };

  // Nothing named and nothing that costs money: the card is what it always was.
  if (!account && !paid && !vendorPaid) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {alternative ? <Button c={c} size="sm" variant="primary" icon="ArrowRightLeft" label={t("Continue on {model}", { model: alternative })} busy={busy === "handoff"} disabled={!!busy && busy !== "handoff"} onPress={() => onAction("handoff")} /> : null}
        <Button c={c} size="sm" variant="secondary" icon="Play" label={t("Resume now")} busy={busy === "resume"} disabled={!!busy && busy !== "resume"} onPress={() => onAction("resume")} />
        {cancel}
      </View>
    );
  }

  const vendor = vendorOf(provider, null);
  const mark = (v: string, size = 15) => (hasVendorMark(v) ? <VendorMark vendor={v} size={size} color={c.foreground} /> : <Icon name="ArrowRightLeft" size={size} color={c.foregroundMuted} />);
  const line = orderLine(t, vendor, !!account, showVendor, !!paid || vendorPaid);
  const costs = paid ? money(paid) : null;
  const shown = asking ?? lastAsk.current;
  const name = shown === "vendor" ? (alternative ?? "") : (paid?.name ?? "");
  const confirming = shown === "vendor" ? busy === "handoff" : mine === "paid";
  const confirm = () => (shown === "vendor" ? onAction("handoff", true) : void move("paid", true));
  const open = asking != null && policy === "ask";
  return (
    <View style={{ gap: 8 }}>
      {line ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Icon name="ListOrdered" size={13} color={c.foregroundMuted} />
          <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{line}</Text>
        </View>
      ) : null}
      <View style={{ gap: 6 }}>
        {account ? (
          <Way
            c={c}
            primary
            lead={mark(vendor)}
            title={t("Continue on {name}", { name: account.name })}
            detail={[account.same ? t("Same model") : (account.modelLabel ?? t("Another model")), account.left != null ? t("{pct}% left", { pct: Math.round(account.left * 100) }) : null].filter(Boolean).join(" · ")}
            busy={mine === "account"}
            disabled={!!working && working !== "account"}
            onPress={() => void move("account", false)}
            label={t("Continue on {name}", { name: account.name })}
          />
        ) : null}
        {showVendor ? (
          <Way
            c={c}
            primary={!account}
            warn={vendorPaid}
            lead={<Icon name="ArrowRightLeft" size={15} color={vendorPaid ? c.statusWarning : c.foregroundMuted} />}
            title={t("Continue on {model}", { model: alternative! })}
            detail={vendorPaid ? (policy === "allowed" ? t("Allowed in Settings") : t("Bills extra · asks first")) : null}
            busy={busy === "handoff"}
            disabled={!!working && working !== "handoff"}
            expanded={vendorPaid && policy === "ask" ? asking === "vendor" : undefined}
            // A paid lane's tap is the go-ahead only when Settings already allow credits; otherwise it opens the question.
            onPress={() => (!vendorPaid || policy === "allowed" ? onAction("handoff") : setAsking((v) => (v === "vendor" ? null : "vendor")))}
            label={t("Continue on {model}", { model: alternative! })}
          />
        ) : null}
        <Way c={c} lead={<Icon name="Play" size={15} color={c.foregroundMuted} />} title={t("Resume now")} busy={busy === "resume"} disabled={!!working && working !== "resume"} onPress={() => onAction("resume")} label={t("Resume now")} />
        {paid ? (
          <Way
            c={c}
            warn
            lead={<Icon name="CreditCard" size={15} color={c.statusWarning} />}
            title={t("Use paid credits")}
            detail={policy === "allowed" ? t("Allowed in Settings") : costs ? t("{amount} left · asks first", { amount: costs }) : t("Billed per token · asks first")}
            busy={mine === "paid"}
            disabled={!!working && working !== "paid"}
            expanded={policy === "ask" ? asking === "paid" : undefined}
            onPress={() => (policy === "allowed" ? void move("paid", true) : setAsking((v) => (v === "paid" ? null : "paid")))}
            label={t("Use paid credits")}
          />
        ) : null}
      </View>
      {paid || vendorPaid ? (
        // The list above is spaced by 8: folded away, the panel takes back its own share.
        <Collapse open={open} style={{ marginTop: -8 }}>
          <View style={[{ marginTop: 8, padding: 12, gap: 8, borderRadius: 12, backgroundColor: alpha(c.statusWarning, 0.12) }, edge(`inset 0 0 0 1px ${alpha(c.statusWarning, 0.28)}`)]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="CircleAlert" size={14} color={c.statusWarning} />
              <Text style={{ color: c.statusWarning, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("This spends money")}</Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
              {shown === "vendor"
                ? t("Continuing on {name} bills extra credits on top of your plan, for every token this thread uses, starting with the whole conversation read again. Faro can't price it ahead of time, so it asks first.", { name })
                : t("Continuing on {name} bills every token this thread uses to your paid credits, starting with the whole conversation read again. Faro can't price it ahead of time, so it asks first.", { name })}
              {shown !== "vendor" && costs ? ` ${t("The account reports {amount} left.", { amount: costs })}` : ""}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button c={c} size="sm" variant="primary" icon="Check" label={shown === "vendor" ? t("Use extra credits for this thread") : t("Use credits for this thread")} busy={confirming} onPress={confirm} />
              <Button c={c} size="sm" variant="ghost" label={t("Not now")} disabled={confirming} onPress={() => setAsking(null)} />
            </View>
          </View>
        </Collapse>
      ) : null}
      {cancel}
    </View>
  );
}

/** The accounts of this vendor, one line, for the card's Details: "Personal: empty until 16:20 · Work: 62% left". */
export function LimitAccountsRow({ c, agentId, hostId }: { c: Colors; agentId: string; hostId: string }) {
  const t = useT();
  const options = useLimitOptions(agentId, hostId);
  const o = options.data;
  if (!o || !o.accounts.length) return null;
  const now = Date.now();
  const policy = { accounts: o.policy.accounts, paid: o.policy.paid };
  const names = { ask: t("Ask me"), own: t("On their own"), never: t("Never") } as const;
  const paidNames = { ask: t("Ask first"), never: t("Never"), allowed: t("Allowed") } as const;
  return (
    <Enter>
      <View style={{ gap: 3, paddingTop: 6, borderTopWidth: 1, borderTopColor: hairline(c) }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          <Text style={{ fontWeight: "600" }}>{`${t("Accounts")}: `}</Text>
          {o.accounts.map((a) => `${a.title}: ${accountText(t, a, now)}`).join(" · ")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{`${t("Other accounts")}: ${names[policy.accounts]} · ${t("Paid credits")}: ${paidNames[policy.paid]}`}</Text>
          <Pressable accessibilityRole="link" accessibilityLabel={t("Change in Settings")} hitSlop={6} onPress={openFaroSettings}>
            {(s) => <Text style={{ color: accentInk(c), fontSize: 11.5, fontWeight: "600", fontFamily: SANS, textDecorationLine: (s as Hover).hovered ? "underline" : "none" }}>{t("Change")}</Text>}
          </Pressable>
        </View>
      </View>
    </Enter>
  );
}

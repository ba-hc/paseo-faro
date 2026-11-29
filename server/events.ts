/**
 * Event hooks: a repo's trusted `.faro/config.json` can run a command when something happens
 * (`hooks.onTurnAfter`, `onVerifyFail`, `onCouncilDone`, `onArenaDone`, `onLimit`), and post a
 * small JSON note to a webhook (the repo's `hooks.webhook`, else Settings → Webhook URL) for
 * Discord, Telegram bridges or n8n. Commands get FARO_EVENT and FARO_* variables; nothing waits
 * on them.
 */
import type { HookEvent } from "./project";
import { redactSecrets } from "../shared/redact";
import { configFor } from "./visual";
import { runShell } from "./shell";

export type FaroEvent = {
  event: HookEvent;
  cwd: string;
  title: string;
  detail?: string;
  agentId?: string | null;
  ok?: boolean;
};

const HOOK_TIMEOUT_MS = 2 * 60_000;
const WEBHOOK_TIMEOUT_MS = 5_000;

/**
 * Discord wants `content`; everything else reads the plain fields. The title and detail leave the
 * machine, and a failing check's output can print a token, so both are redacted first. Exported
 * for tests.
 */
export function webhookBody(url: string, e: FaroEvent): Record<string, unknown> {
  const title = redactSecrets(e.title);
  const detail = e.detail ? redactSecrets(e.detail) : null;
  const text = `${title}${detail ? ` · ${detail}` : ""}`.slice(0, 1800);
  const base = { event: e.event, title, detail, cwd: e.cwd, agentId: e.agentId ?? null, ok: e.ok ?? null, at: new Date().toISOString() };
  return /discord(app)?\.com\/api\/webhooks\//.test(url) ? { content: `**Faro** ${text}`, ...base } : { text, ...base };
}

export async function postWebhook(url: string, e: FaroEvent): Promise<void> {
  if (!/^https?:\/\//.test(url)) return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(webhookBody(url, e)), signal: ctrl.signal });
  } catch (error) {
    console.error("Faro: webhook:", error instanceof Error ? error.message : error);
  } finally {
    clearTimeout(timer);
  }
}

/** Fire and forget. `fallbackWebhook`: the one from Settings. */
export function emit(e: FaroEvent, fallbackWebhook: string | null | undefined): void {
  void (async () => {
    const config = e.cwd ? await configFor(e.cwd).catch(() => null) : null;
    const command = config?.hooks[e.event];
    if (command) {
      const run = await runShell(e.cwd, command, {
        timeoutMs: HOOK_TIMEOUT_MS,
        env: { FARO_EVENT: e.event, FARO_TITLE: e.title.slice(0, 300), FARO_DETAIL: (e.detail ?? "").slice(0, 1000), FARO_AGENT: e.agentId ?? "", FARO_OK: e.ok === undefined ? "" : String(e.ok) },
      });
      if (!run.ok) console.error(`Faro: hook ${e.event} failed: ${run.output.slice(-300)}`);
    }
    const url = config?.hooks.webhook || fallbackWebhook;
    if (url) await postWebhook(url, e);
  })().catch((error) => console.error("Faro: event:", error));
}

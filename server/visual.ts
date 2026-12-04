/**
 * Visual before/after for UI turns. With `preview` in the repo's trusted `.faro/config.json`
 * (`url`, and a `capture` command that writes a PNG, e.g. `npx playwright screenshot {url} {out}`),
 * Faro screenshots the page when a `ui` turn starts and again when it ends, and puts both in the
 * chat as one card with Approve and Reject. `{port}` in the url is the worktree's own port.
 */
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { ROUTE_META, VISUAL_KIND, VISUAL_META } from "../shared/contracts";
import { PINS_KIND, VISUAL_LIVE_META, VISUAL_PINS_META, visualFresh, visualPinsSend, visualPinsSet } from "../shared/pin-contracts";
import { MAX_PINS, cardPins, framesOf, numbered, pinsText, pngSize, readPins, type Frame, type Pin } from "../shared/pins";
import { markPins } from "./pins";
import { portEnv, recordFor } from "./bootstrap";
import { projectConfig, type PreviewConfig } from "./project";
import { runShell } from "./shell";

const SHOTS = join(".faro", "shots");
const CAPTURE_TIMEOUT_MS = 90_000;

/** The trusted config of the folder, or of the repo a worktree came from. */
export async function configFor(cwd: string) {
  return (await projectConfig(cwd).catch(() => null)) ?? (recordFor(cwd)?.source ? await projectConfig(recordFor(cwd)!.source).catch(() => null) : null);
}

/** The capture command with its placeholders filled. Exported for tests. */
export function captureLine(preview: PreviewConfig, out: string, port: string | null): { url: string; command: string } {
  const url = preview.url.replace(/\{port\}/g, port ?? "3000");
  // Inside double quotes, cmd.exe treats $ and ` as plain text; a POSIX shell does not, and a
  // preview URL from a repo's config would otherwise run `$(…)` before the capture command did.
  const q = (s: string) => (process.platform === "win32" ? `"${s.replace(/"/g, "")}"` : `"${s.replace(/["\\$`]/g, "\\$&")}"`);
  return { url, command: preview.capture.replace(/\{url\}/g, q(url)).replace(/\{out\}/g, q(out)) };
}

const PROBE_MS = 1500;
const KEEP_SHOTS = 40;
const SHOT_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

/**
 * Whether a server listens at `url`: a TCP connection to its host and port within 1.5 s. A dev
 * server that is up but slow (compiling a route, rebuilding after the agent's edits) or serves a
 * self-signed certificate still accepts the connection, so it counts; only a refused connection,
 * an unknown host or no answer at all says no. Non-http URLs are left to the capture.
 */
export async function answers(url: string, timeoutMs = PROBE_MS): Promise<boolean> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return true;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return true;
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const port = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Keeps the newest 40 screenshots and none older than two weeks. Exported for tests. */
export async function pruneShots(dir: string, now = Date.now()): Promise<number> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => /^[\w.-]+\.png$/.test(n));
  const files = await Promise.all(names.map(async (n) => ({ n, at: (await stat(join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
  files.sort((a, b) => b.at - a.at);
  const gone = files.filter((f, i) => i >= KEEP_SHOTS || now - f.at > SHOT_MAX_AGE_MS);
  await Promise.all(gone.map((f) => rm(join(dir, f.n), { force: true }).catch(() => undefined)));
  return gone.length;
}

type Pending = {
  id: string;
  /** The preview command the before shot used, so the after shot is its pair. */
  preview: PreviewConfig | null;
  before: string | null;
  error: string | null;
  /** The before shot, which may still be running when the turn ends. Never rejects. */
  shot: Promise<void>;
  /** The turn ended or the agent went while the shot was in flight: no card is left for it. */
  dropped: boolean;
  /** Stops the capture when the agent is forgotten mid-shot. */
  abort?: AbortController;
};

/** One read-modify-write of an agent's visual metadata at a time, so concurrent cards never clobber each other. */
const metaLocks = new Map<string, Promise<unknown>>();
function withMetaLock<T>(agentId: string, job: () => Promise<T>): Promise<T> {
  const prev = metaLocks.get(agentId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(job);
  const settled = next.catch(() => undefined);
  metaLocks.set(agentId, settled);
  void settled.then(() => {
    if (metaLocks.get(agentId) === settled) metaLocks.delete(agentId);
  });
  return next;
}

export class Visual {
  private pending = new Map<string, Pending>();

  private async shoot(cwd: string, preview: PreviewConfig, file: string, signal?: AbortSignal): Promise<{ file: string | null; error: string | null }> {
    await mkdir(join(cwd, SHOTS), { recursive: true });
    void pruneShots(join(cwd, SHOTS)).catch((error) => console.error("Faro: visual prune:", error));
    const out = join(cwd, SHOTS, file);
    const env = portEnv(cwd);
    const { url, command } = captureLine(preview, out, env.FARO_PORT ?? null);
    // A dev server that isn't up would hold the capture to its 90 s timeout; ask it first.
    if (!(await answers(url))) return { file: null, error: `Nothing answers at ${url}. Start the dev server for before/after screenshots.` };
    const run = await runShell(cwd, command, { timeoutMs: CAPTURE_TIMEOUT_MS, env: { ...env, FARO_PREVIEW_URL: url, FARO_SHOT: out }, ...(signal ? { signal } : {}) });
    const made = await stat(out).then((s) => s.isFile() && s.size > 0, () => false);
    return made ? { file, error: null } : { file: null, error: run.ok ? "The capture command wrote no image." : run.output.slice(-400) || "The capture command failed." };
  }

  private static isUi(agent: { metadata?: Readonly<Record<string, unknown>> | null }): boolean {
    return agent.metadata?.[ROUTE_META.kind] === "ui";
  }

  /** `agent.turn.before`: the "before" shot. */
  async before(agent: { id: string; cwd?: string | null; background?: boolean; metadata?: Readonly<Record<string, unknown>> | null }, enabled: boolean): Promise<void> {
    if (!enabled || agent.background || !agent.cwd || !Visual.isUi(agent)) return;
    const cwd = agent.cwd;
    const id = `${agent.id.slice(0, 8)}-${Date.now().toString(36)}`;
    // Registered before the first await: the turn can end (and `after` run) while the shot is
    // still being taken, and `after` must wait for it rather than miss the whole card.
    const abort = new AbortController();
    const entry: Pending = { id, preview: null, before: null, error: null, shot: Promise.resolve(), dropped: false, abort };
    this.pending.set(agent.id, entry);
    entry.shot = (async () => {
      try {
        const config = await configFor(cwd);
        if (!config?.preview || entry.dropped) return;
        entry.preview = config.preview;
        const shot = await this.shoot(cwd, config.preview, `${id}-before.png`, abort.signal);
        entry.before = shot.file;
        entry.error = shot.error;
      } catch (error) {
        // A folder Faro can't write to has no shot; the card still shows why.
        entry.error = error instanceof Error ? error.message : null;
      }
    })();
    await entry.shot;
  }

  /** `agent.turn.after` (completed): the "after" shot and the card. */
  async after(paseo: PaseoApi, agent: { id: string; cwd?: string | null }): Promise<void> {
    const p = this.pending.get(agent.id);
    this.pending.delete(agent.id);
    if (!p || !agent.cwd) return;
    // The before shot may still be running: the pair is worth waiting for.
    await p.shot;
    if (p.dropped || !p.preview) return;
    const shot = await this.shoot(agent.cwd, p.preview, `${p.id}-after.png`);
    const { url } = captureLine(p.preview, "", portEnv(agent.cwd).FARO_PORT ?? null);
    await paseo.agents.ref(agent.id).timeline.append({
      type: "plugin",
      id: `visual-${p.id}`,
      kind: VISUAL_KIND,
      version: 1,
      data: { id: p.id, url, cwd: agent.cwd, before: p.before, after: shot.file, error: shot.error ?? p.error },
    });
  }

  forget(agentId: string): void {
    const p = this.pending.get(agentId);
    if (p) {
      p.dropped = true;
      p.abort?.abort();
    }
    this.pending.delete(agentId);
  }

  /**
   * A screenshot of the running page right now, kept as the card's "Live" frame so you can pin on what
   * the page looks like today, not only on the two shots from the turn. Needs the same trusted preview
   * command and a dev server that answers; says why when it can't.
   */
  async fresh(paseo: PaseoApi, agentId: string, id: string): Promise<{ file: string | null; error: string | null }> {
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const snap = handle.current();
    if (!snap?.cwd) return { file: null, error: "Agent not found." };
    const config = await configFor(snap.cwd);
    if (!config?.preview) return { file: null, error: "No preview command in this repo's .faro/config.json." };
    const shot = await this.shoot(snap.cwd, config.preview, `${id}-live.png`);
    if (shot.file) {
      // Another card may have written its live frame while this shot was taken: read and write
      // under the agent's lock so both frames stay.
      await withMetaLock(agentId, async () => {
        await handle.refresh();
        const latest = handle.current() ?? snap;
        const prev = recordOf(latest.metadata?.[VISUAL_LIVE_META]);
        await handle.setMetadata({ [VISUAL_LIVE_META]: { ...keepNewest(prev, id), [id]: { file: shot.file, at: Date.now() } } as never });
      });
    }
    return shot;
  }
}

const recordOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {});

/** The metadata record of per-card data, without its oldest entries once it holds many cards (`keep` is never dropped). */
function keepNewest(rec: Record<string, unknown>, keep: string, max = 12): Record<string, unknown> {
  const keys = Object.keys(rec).filter((k) => k !== keep);
  for (const k of keys.slice(0, Math.max(0, keys.length - (max - 1)))) delete rec[k];
  return rec;
}

/** Keeps the pins of one card on the agent, so every device sees them. An empty list forgets the card. */
export async function setPins(paseo: PaseoApi, agentId: string, id: string, pins: readonly Pin[]): Promise<void> {
  const handle = paseo.agents.ref(agentId);
  // The whole read-modify-write is one turn of the agent's queue: two cards pinning at once both stay.
  await withMetaLock(agentId, async () => {
    await handle.refresh();
    const snap = handle.current();
    if (!snap) throw new Error("Agent not found.");
    const all = recordOf(snap.metadata?.[VISUAL_PINS_META]);
    delete all[id];
    const clean = readPins(pins).slice(0, MAX_PINS);
    await handle.setMetadata({ [VISUAL_PINS_META]: (clean.length ? { ...keepNewest(all, id), [id]: clean } : all) as never });
  });
}

/** A screenshot too large to ship with a message is described by its path instead. */
const SEND_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Sends a card's pins to its agent: one message with the marked frames attached (each number drawn on
 * its picture when the PNG allows it, the plain picture otherwise) and every note in words. Then it
 * leaves the frames in the chat as a card, and forgets the pins, since they were answered. A turn that
 * is running is steered, never interrupted: a pin is a note, not a stop.
 */
export async function sendPins(paseo: PaseoApi, agentId: string, id: string, note?: string): Promise<{ message: string; sent: number }> {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const snap = handle.current();
  if (!snap) throw new Error("Agent not found.");
  const pins = cardPins(snap.metadata?.[VISUAL_PINS_META], id);
  if (!pins.length) throw new Error("No pins to send.");
  const all = numbered(pins);
  const images: Array<{ data: string; mimeType: string }> = [];
  const attached: Frame[] = [];
  const sizes: Partial<Record<Frame, { w: number; h: number } | null>> = {};
  const files: Partial<Record<Frame, string | null>> = {};
  for (const frame of framesOf(pins)) {
    const file = `${id}-${frame}.png`;
    const png = await readFile(join(snap.cwd, SHOTS, file)).catch(() => null);
    files[frame] = png ? file : null;
    if (!png || png.length > SEND_MAX_BYTES) continue;
    sizes[frame] = pngSize(png.subarray(0, 32).toString("base64"));
    const marked = markPins(png, all.filter((p) => p.frame === frame)) ?? png;
    images.push({ data: marked.toString("base64"), mimeType: "image/png" });
    attached.push(frame);
  }
  const text = pinsText(pins, { id, sizes, attached, ...(note?.trim() ? { note } : {}) });
  await handle.send(text, { ...(images.length ? { images } : {}), ...(snap.status === "running" ? { activeTurnBehavior: "steer" as const } : {}) });
  // The pins were sent: the card starts clean, and the thread keeps what the agent was shown.
  const rest = recordOf(snap.metadata?.[VISUAL_PINS_META]);
  delete rest[id];
  await handle.setMetadata({ [VISUAL_PINS_META]: rest as never }).catch((error: unknown) => console.error("Faro: pins forget:", error));
  try {
    await handle.timeline.append({
      type: "plugin",
      id: `pins-${id}-${Date.now().toString(36)}`,
      kind: PINS_KIND,
      version: 1,
      data: {
        id,
        cwd: snap.cwd,
        text: note?.trim() || text.split("\n")[0]!,
        frames: framesOf(pins).map((frame) => ({ frame, file: files[frame] ?? null, pins: all.filter((p) => p.frame === frame) })),
        at: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Faro: pins card:", error);
  }
  return { message: `Sent ${pins.length} ${pins.length === 1 ? "pin" : "pins"}.`, sent: pins.length };
}

/** The RPCs behind the card's pins: keep them, send them, take a fresh screenshot to pin on. */
export function registerPins(server: PluginServerContext, visual: Visual): void {
  server.handle(visualPinsSet, async ({ agentId, id, pins }, { paseo }) => {
    await setPins(paseo, agentId, id, pins);
    return { ok: true };
  });
  server.handle(visualPinsSend, async ({ agentId, id, note }, { paseo }) => sendPins(paseo, agentId, id, note));
  server.handle(visualFresh, async ({ agentId, id }, { paseo }) => visual.fresh(paseo, agentId, id));
}

/** A screenshot as a data URL, only from the folder's .faro/shots. */
export async function readShot(cwd: string, file: string): Promise<string | null> {
  if (!/^[\w.-]+\.png$/.test(file)) return null;
  const data = await readFile(join(cwd, SHOTS, file)).catch(() => null);
  return data && data.length < 6 * 1024 * 1024 ? `data:image/png;base64,${data.toString("base64")}` : null;
}

/** Approve records the verdict; reject sends the note back to the agent. */
export async function visualVerdict(paseo: PaseoApi, agentId: string, id: string, verdict: "approve" | "reject", note?: string): Promise<string> {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const snap = handle.current();
  if (!snap) throw new Error("Agent not found.");
  const prev = ((snap.metadata as Record<string, unknown> | null)?.[VISUAL_META] as Record<string, string> | undefined) ?? {};
  await handle.setMetadata({ [VISUAL_META]: { ...prev, [id]: verdict } });
  if (verdict === "approve") return "Approved.";
  // Pins you left on the card go back with the rejection, marked on the frames, instead of a bare note.
  if (cardPins((snap.metadata as Record<string, unknown> | null)?.[VISUAL_PINS_META], id).length) {
    const said = note?.trim();
    await sendPins(paseo, agentId, id, said ? `The UI change doesn't look right: ${said}` : "The UI change doesn't look right.");
    return "Sent back to the agent.";
  }
  await handle.send(
    [`The UI change doesn't look right (screenshots .faro/shots/${id}-before.png and -after.png).`, note?.trim() || "Compare them and fix what regressed.", "Then check the page again."].join("\n"),
  );
  return "Sent back to the agent.";
}

// ── Faro 1.24: the deterministic UI gate, no model involved ────────────────────────────────────

export type UiViewport = { width: number; height: number };

export type UiProbe = {
  consoleErrors: number;
  pageErrors: number;
  /** How far the page is wider than the window, in CSS pixels; 0 when it fits. */
  overflowPx: number;
  /** Visible form fields with no label, aria-label or aria-labelledby. */
  unlabeledInputs: number;
  /** `[aria-invalid="true"]` elements whose aria-describedby names nothing with text in the page. */
  brokenAriaInvalid: number;
};

export type UiViewportResult = UiViewport & UiProbe;

export type UiAudit = { skipped: boolean; ok: boolean; reason?: string; viewports: UiViewportResult[] };

/** Opens `url` at one size and reads the page: the default uses Playwright, tests pass their own. */
export type UiRunner = (url: string, viewport: UiViewport, timeoutMs: number) => Promise<UiProbe>;

export type UiAuditOptions = {
  viewports?: UiViewport[];
  timeoutMs?: number;
  runner?: UiRunner;
  /** How Playwright is loaded; for tests. Resolves to the module, or rejects when it isn't installed. */
  load?: () => Promise<unknown>;
};

export const UI_VIEWPORTS: readonly UiViewport[] = [
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
];
const UI_TIMEOUT_MS = 30_000;

/** The URL when a page audit may open it: http or https, a host, no credentials. Null otherwise (file:, data:, javascript:...). */
export function safeAuditUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2000 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname || url.username || url.password) return null;
  return url;
}

/** The element shapes the in-page check reads: a real DOM in the browser, a small fake one in tests. */
export type AuditEl = {
  tagName: string;
  id?: string;
  textContent?: string | null;
  getAttribute(name: string): string | null;
  closest?(selector: string): unknown;
  getClientRects?(): { length: number };
  labels?: { length: number } | null;
};
export type AuditDoc = {
  documentElement: { scrollWidth: number };
  querySelectorAll(selector: string): ArrayLike<AuditEl>;
  getElementById(id: string): AuditEl | null;
};
export type AuditWin = { innerWidth: number; getComputedStyle?(el: AuditEl): { visibility?: string; display?: string } };

/**
 * The checks that need the page: overflow, unlabeled fields, broken aria-invalid. Self-contained (it uses nothing
 * from outside its own body), so Playwright sends its source to the browser as is. Exported for tests.
 */
export function domAudit(doc: AuditDoc, win: AuditWin): Pick<UiProbe, "overflowPx" | "unlabeledInputs" | "brokenAriaInvalid"> {
  const ids = (v: string | null): string[] => (v ?? "").split(/\s+/).filter(Boolean);
  const named = (v: string | null): boolean =>
    ids(v).some((id) => {
      const el = doc.getElementById(id);
      return !!el && !!(el.textContent ?? "").trim();
    });
  const visible = (el: AuditEl): boolean => {
    if (el.getClientRects && el.getClientRects().length === 0) return false;
    const style = win.getComputedStyle ? win.getComputedStyle(el) : null;
    return !style || (style.visibility !== "hidden" && style.display !== "none");
  };
  const skipTypes = ["hidden", "submit", "button", "reset", "image"];
  let unlabeledInputs = 0;
  const fields = doc.querySelectorAll("input, select, textarea");
  for (let i = 0; i < fields.length; i++) {
    const el = fields[i]!;
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (el.tagName.toLowerCase() === "input" && skipTypes.includes(type)) continue;
    if (el.getAttribute("aria-hidden") === "true" || !visible(el)) continue;
    if ((el.getAttribute("aria-label") ?? "").trim()) continue;
    if (named(el.getAttribute("aria-labelledby"))) continue;
    if (el.labels && el.labels.length > 0) continue;
    if (el.closest && el.closest("label")) continue;
    if (el.id && doc.querySelectorAll(`label[for="${el.id.replace(/["\\]/g, "\\$&")}"]`).length > 0) continue;
    unlabeledInputs++;
  }
  let brokenAriaInvalid = 0;
  const invalid = doc.querySelectorAll('[aria-invalid="true"]');
  for (let i = 0; i < invalid.length; i++) {
    const said = invalid[i]!.getAttribute("aria-describedby");
    const list = ids(said);
    if (!list.length || !list.every((id) => !!doc.getElementById(id)) || !named(said)) brokenAriaInvalid++;
  }
  return { overflowPx: Math.max(0, Math.round(doc.documentElement.scrollWidth - win.innerWidth)), unlabeledInputs, brokenAriaInvalid };
}

const probeClean = (p: UiProbe): boolean => p.consoleErrors === 0 && p.pageErrors === 0 && p.overflowPx === 0 && p.unlabeledInputs === 0 && p.brokenAriaInvalid === 0;
const reasonOf = (e: unknown): string => (String(e instanceof Error ? e.message : e).split(/\r?\n/)[0] ?? "").trim().slice(0, 200);
const count = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.round(x) : 0);

type PwPage = {
  on(event: string, fn: (arg: { type?: () => string }) => void): void;
  goto(url: string, opts: { timeout: number; waitUntil: string }): Promise<unknown>;
  evaluate<T>(fn: string): Promise<T>;
};
type PwContext = { newPage(): Promise<PwPage>; close(): Promise<void> };
type PwBrowser = { newContext(opts: { viewport: UiViewport }): Promise<PwContext>; close(): Promise<void> };
type PwModule = { chromium?: { launch(opts: { headless: boolean; timeout: number }): Promise<PwBrowser> } };

/**
 * Opens `url` at each size (a phone and a laptop by default) and counts what is wrong without any model: console
 * errors and uncaught page errors, a page wider than its window, form fields with no label, and aria-invalid fields
 * whose aria-describedby names nothing. Playwright is loaded only if it is installed; without it, or without a
 * browser for it, the audit is skipped rather than failed. Only http(s) URLs are opened. Never throws.
 */
export async function deterministicUiAudit(url: string, opts: UiAuditOptions = {}): Promise<UiAudit> {
  const safe = safeAuditUrl(url);
  if (!safe) return { skipped: true, ok: false, reason: "Refused: only http:// or https:// URLs can be audited.", viewports: [] };
  const sizes = (opts.viewports?.length ? opts.viewports : UI_VIEWPORTS)
    .filter((v) => Number.isInteger(v?.width) && Number.isInteger(v?.height) && v.width >= 200 && v.width <= 4000 && v.height >= 200 && v.height <= 4000)
    .slice(0, 6);
  if (!sizes.length) return { skipped: true, ok: false, reason: "No usable viewport.", viewports: [] };
  const timeoutMs = Math.max(1000, Math.min(120_000, opts.timeoutMs ?? UI_TIMEOUT_MS));

  let runner = opts.runner ?? null;
  let browser: PwBrowser | null = null;
  if (!runner) {
    // The name is in a variable so neither TypeScript nor the bundler goes looking for a package that is optional.
    const name = "playwright";
    const mod = (await (opts.load ? opts.load() : import(name)).catch(() => null)) as PwModule | null;
    if (!mod?.chromium) return { skipped: true, ok: false, reason: "Playwright isn't installed.", viewports: [] };
    try {
      browser = await mod.chromium.launch({ headless: true, timeout: timeoutMs });
    } catch (e) {
      return { skipped: true, ok: false, reason: `No browser for Playwright: ${reasonOf(e)}`, viewports: [] };
    }
    const b = browser;
    const script = `(${domAudit.toString()})(document, window)`;
    runner = async (target, viewport, ms) => {
      const context = await b.newContext({ viewport });
      try {
        const page = await context.newPage();
        let consoleErrors = 0;
        let pageErrors = 0;
        page.on("console", (m) => {
          if (m.type?.() === "error") consoleErrors++;
        });
        page.on("pageerror", () => {
          pageErrors++;
        });
        await page.goto(target, { timeout: ms, waitUntil: "load" });
        const dom = await page.evaluate<Pick<UiProbe, "overflowPx" | "unlabeledInputs" | "brokenAriaInvalid">>(script);
        return { consoleErrors, pageErrors, ...dom };
      } finally {
        await context.close().catch(() => undefined);
      }
    };
  }

  const viewports: UiViewportResult[] = [];
  try {
    for (const v of sizes) {
      try {
        const p = await runner(safe.href, { width: v.width, height: v.height }, timeoutMs);
        viewports.push({ width: v.width, height: v.height, consoleErrors: count(p?.consoleErrors), pageErrors: count(p?.pageErrors), overflowPx: count(p?.overflowPx), unlabeledInputs: count(p?.unlabeledInputs), brokenAriaInvalid: count(p?.brokenAriaInvalid) });
      } catch {
        // The page didn't open or answer at this size: that is a finding, counted as a page error.
        viewports.push({ width: v.width, height: v.height, consoleErrors: 0, pageErrors: 1, overflowPx: 0, unlabeledInputs: 0, brokenAriaInvalid: 0 });
      }
    }
  } finally {
    await browser?.close().catch(() => undefined);
  }
  return { skipped: false, ok: viewports.every(probeClean), viewports };
}

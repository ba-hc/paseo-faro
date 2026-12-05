/**
 * The repo's trusted `.faro/config.json`, wherever Faro is asked about it, and the deterministic UI
 * gate. (The before/after screenshots of a UI turn went in 2.0: nothing drew their card or read
 * their files.)
 */
import { recordFor } from "./bootstrap";
import { projectConfig } from "./project";

/** The trusted config of the folder, or of the repo a worktree came from. */
export async function configFor(cwd: string) {
  return (await projectConfig(cwd).catch(() => null)) ?? (recordFor(cwd)?.source ? await projectConfig(recordFor(cwd)!.source).catch(() => null) : null);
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

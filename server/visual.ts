/**
 * Visual before/after for UI turns. With `preview` in the repo's trusted `.faro/config.json`
 * (`url`, and a `capture` command that writes a PNG, e.g. `npx playwright screenshot {url} {out}`),
 * Faro screenshots the page when a `ui` turn starts and again when it ends, and puts both in the
 * chat as one card with Approve and Reject. `{port}` in the url is the worktree's own port.
 */
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { ROUTE_META, VISUAL_KIND, VISUAL_META } from "../shared/contracts";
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
  const q = (s: string) => `"${s.replace(/"/g, "")}"`;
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

type Pending = { id: string; before: string | null; error: string | null };

export class Visual {
  private pending = new Map<string, Pending>();

  private async shoot(cwd: string, preview: PreviewConfig, file: string): Promise<{ file: string | null; error: string | null }> {
    await mkdir(join(cwd, SHOTS), { recursive: true });
    void pruneShots(join(cwd, SHOTS)).catch((error) => console.error("Faro: visual prune:", error));
    const out = join(cwd, SHOTS, file);
    const env = portEnv(cwd);
    const { url, command } = captureLine(preview, out, env.FARO_PORT ?? null);
    // A dev server that isn't up would hold the capture to its 90 s timeout; ask it first.
    if (!(await answers(url))) return { file: null, error: `Nothing answers at ${url}. Start the dev server for before/after screenshots.` };
    const run = await runShell(cwd, command, { timeoutMs: CAPTURE_TIMEOUT_MS, env: { ...env, FARO_PREVIEW_URL: url, FARO_SHOT: out } });
    const made = await stat(out).then((s) => s.isFile() && s.size > 0, () => false);
    return made ? { file, error: null } : { file: null, error: run.ok ? "The capture command wrote no image." : run.output.slice(-400) || "The capture command failed." };
  }

  private static isUi(agent: { metadata?: Readonly<Record<string, unknown>> | null }): boolean {
    return agent.metadata?.[ROUTE_META.kind] === "ui";
  }

  /** `agent.turn.before`: the "before" shot. */
  async before(agent: { id: string; cwd?: string | null; background?: boolean; metadata?: Readonly<Record<string, unknown>> | null }, enabled: boolean): Promise<void> {
    if (!enabled || agent.background || !agent.cwd || !Visual.isUi(agent)) return;
    const config = await configFor(agent.cwd);
    if (!config?.preview) return;
    const id = `${agent.id.slice(0, 8)}-${Date.now().toString(36)}`;
    const shot = await this.shoot(agent.cwd, config.preview, `${id}-before.png`);
    this.pending.set(agent.id, { id, before: shot.file, error: shot.error });
  }

  /** `agent.turn.after` (completed): the "after" shot and the card. */
  async after(paseo: PaseoApi, agent: { id: string; cwd?: string | null }): Promise<void> {
    const p = this.pending.get(agent.id);
    this.pending.delete(agent.id);
    if (!p || !agent.cwd) return;
    const config = await configFor(agent.cwd);
    if (!config?.preview) return;
    const shot = await this.shoot(agent.cwd, config.preview, `${p.id}-after.png`);
    const { url } = captureLine(config.preview, "", portEnv(agent.cwd).FARO_PORT ?? null);
    await paseo.agents.ref(agent.id).timeline.append({
      type: "plugin",
      id: `visual-${p.id}`,
      kind: VISUAL_KIND,
      version: 1,
      data: { id: p.id, url, cwd: agent.cwd, before: p.before, after: shot.file, error: shot.error ?? p.error },
    });
  }

  forget(agentId: string): void {
    this.pending.delete(agentId);
  }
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
  await handle.send(
    [`The UI change doesn't look right (screenshots .faro/shots/${id}-before.png and -after.png).`, note?.trim() || "Compare them and fix what regressed.", "Then check the page again."].join("\n"),
  );
  return "Sent back to the agent.";
}

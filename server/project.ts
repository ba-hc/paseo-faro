/**
 * `.faro/config.json`: optional per-repo settings, read from the project with no model call.
 *
 *   {
 *     "check": "pnpm typecheck",            // per-turn check (beats .faro/check and package.json)
 *     "fullCheck": "pnpm test && pnpm e2e", // before a PR
 *     "rules": ["Never use WooCommerce; Next.js + Supabase.", "Don't touch main."],
 *     "route": { "overrides": { "ui": "claude/claude-opus-*" }, "workhorses": ["claude/claude-sonnet-*"] },
 *     "snippets": [{ "label": "Release notes", "text": "Write release notes for…", "steer": false }]
 *   }
 *
 * Every field is optional and anything malformed is dropped, never thrown: a typo in a repo file
 * must not stop an agent from opening.
 */
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isTrusted } from "./trust";

export type ProjectSnippet = { label: string; text: string; steer: boolean };
export type ProjectConfig = {
  check: string | null;
  fullCheck: string | null;
  rules: string[];
  route: { overrides: Record<string, string>; workhorses: string[] | null };
  snippets: ProjectSnippet[];
};

export const CONFIG_FILE = ".faro/config.json";
const MAX_BYTES = 64 * 1024;
const cache = new Map<string, { mtimeMs: number; size: number; value: ProjectConfig | null }>();

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** The config from raw JSON text; null when it isn't an object. Exported for tests. */
export function parseProjectConfig(raw: string): ProjectConfig | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const rules = Array.isArray(d.rules) ? d.rules.map((r) => str(r, 400)).filter((r): r is string => !!r).slice(0, 20) : [];
  const route = d.route && typeof d.route === "object" ? (d.route as Record<string, unknown>) : {};
  const overrides: Record<string, string> = {};
  if (route.overrides && typeof route.overrides === "object") {
    for (const [k, v] of Object.entries(route.overrides as Record<string, unknown>)) {
      const value = str(v, 120);
      if (value && /^[a-z]+$/.test(k)) overrides[k] = value;
    }
  }
  const workhorses = Array.isArray(route.workhorses)
    ? route.workhorses.map((w) => str(w, 120)).filter((w): w is string => !!w).slice(0, 8)
    : null;
  const snippets = Array.isArray(d.snippets)
    ? d.snippets
        .map((s) => {
          if (!s || typeof s !== "object") return null;
          const o = s as Record<string, unknown>;
          const label = str(o.label, 60);
          const text = str(o.text, 4000);
          return label && text ? { label, text, steer: o.steer === true } : null;
        })
        .filter((s): s is ProjectSnippet => !!s)
        .slice(0, 20)
    : [];
  return {
    check: str(d.check, 500),
    fullCheck: str(d.fullCheck, 500),
    rules,
    route: { overrides, workhorses: workhorses?.length ? workhorses : null },
    snippets,
  };
}

/**
 * The project's `.faro/config.json` once you trusted it (see trust.ts). Null when absent or not
 * trusted: an untrusted repo's rules, routes and snippets are ignored, not half-applied.
 */
export async function projectConfig(cwd: string): Promise<ProjectConfig | null> {
  const config = await readProjectConfig(cwd);
  if (!config) return null;
  return (await isTrusted(cwd)) ? config : null;
}

/** The file as written, trusted or not. For Doctor and the trust card only. */
export async function readProjectConfig(cwd: string): Promise<ProjectConfig | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const path = join(cwd, CONFIG_FILE);
  let info;
  try {
    info = await stat(path);
  } catch {
    cache.delete(cwd);
    return null;
  }
  if (!info.isFile() || info.size > MAX_BYTES) return null;
  const hit = cache.get(cwd);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.value;
  let value: ProjectConfig | null = null;
  try {
    value = parseProjectConfig(await readFile(path, "utf8"));
  } catch {
    value = null;
  }
  cache.set(cwd, { mtimeMs: info.mtimeMs, size: info.size, value });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return value;
}

/** The system prompt section with the repo's own rules. */
export function rulesNote(rules: string[]): string {
  return rules.length ? ["## Repo rules (from .faro/config.json)", ...rules.map((r) => `- ${r}`)].join("\n") : "";
}

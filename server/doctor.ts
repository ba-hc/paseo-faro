/**
 * /doctor: a one-second audit of the setup, with no model call and nothing sent out. Each line
 * says what was checked and what to do when it isn't right.
 */
import type { PaseoApi } from "./paseo";
import { isAbsolute } from "node:path";
import type { FaroValues } from "../shared/contracts";
import { healthByProvider } from "../shared/router";
import { checkCommand, pendingRepoCommands } from "./check";
import { DECIDER_LABEL, hasDeciderKey, resetDecider } from "./decider";
import { readFleet } from "./fleet";
import { run } from "./faro";
import { CONFIG_FILE, projectConfig } from "./project";
import { sceneryStatus } from "./scenery";

export type DoctorItem = { area: string; ok: boolean; warn?: boolean; detail: string };

/** The paintings the themes ship with. */
const PAINTINGS = ["atardecer", "aurora", "brasa", "duna", "faro", "glaciar", "lavanda", "marea", "matcha", "medianoche", "nebula", "pixel", "prisma", "sakura", "seda", "tinta"];

export async function doctor(paseo: PaseoApi, values: FaroValues | null, cwd?: string): Promise<DoctorItem[]> {
  const items: DoctorItem[] = [];
  items.push(values ? { area: "Settings", ok: true, detail: "Valid." } : { area: "Settings", ok: false, detail: "Faro's settings don't parse. Open Settings and save them again." });

  const gitVersion = await run("git", ["--version"], { timeout: 4000, windowsHide: true }).then(
    (r) => r.stdout.trim(),
    () => null,
  );
  items.push(gitVersion ? { area: "git", ok: true, detail: gitVersion } : { area: "git", ok: false, detail: "git isn't on the daemon's PATH. Changes, checks and worktrees need it." });

  try {
    const fleet = await readFleet(paseo, true);
    const enabled = fleet.providers.filter((p) => p.enabled);
    const ready = enabled.filter((p) => p.status !== "error" && p.models.length > 0);
    const broken = enabled.filter((p) => p.status === "error" || p.models.length === 0);
    items.push({
      area: "Agent CLIs",
      ok: ready.length > 0,
      warn: broken.length > 0,
      detail: ready.length
        ? `${ready.map((p) => p.label).join(", ")} ready${broken.length ? `; ${broken.map((p) => `${p.label} (${p.status})`).join(", ")} not` : ""}.`
        : "No provider is ready. Check the CLIs are installed and logged in.",
    });
    const health = healthByProvider(fleet.quotas, Date.now());
    const low: string[] = [];
    for (const q of fleet.quotas) {
      if (q.status === "error") low.push(`${q.label}: ${q.problem ?? "can't read usage (login expired?)"}`);
    }
    for (const [plan, h] of health) {
      if (h.remaining != null && h.remaining < 0.1) low.push(`${plan}: ${Math.round(h.remaining * 100)}% left${h.resetsAt ? `, resets ${h.resetsAt}` : ""}`);
    }
    items.push({
      area: "Quotas",
      ok: low.length === 0,
      warn: low.length > 0,
      detail: fleet.quotas.length === 0 ? "No usage reports: routing can't see quotas." : low.length ? low.join("; ") : `${fleet.quotas.length} subscriptions readable, none low.`,
    });
  } catch (error) {
    items.push({ area: "Agent CLIs", ok: false, detail: `Couldn't read providers: ${error instanceof Error ? error.message : String(error)}` });
  }

  const mode = values?.routeDecider ?? "off";
  if (mode === "off") items.push({ area: "Decider", ok: true, detail: "Off: the keyword rules pick the task kind." });
  else {
    resetDecider();
    const key = await hasDeciderKey(mode);
    items.push({
      area: "Decider",
      ok: key,
      detail: key
        ? `${DECIDER_LABEL[mode]}: key found (not called).`
        : `${DECIDER_LABEL[mode]}: no key. Set ${mode === "go" ? "OPENCODE_API_KEY or log in to OpenCode Go" : "GEMINI_API_KEY"} on the daemon, or turn the decider off.`,
    });
  }

  const scenery = await sceneryStatus(PAINTINGS);
  items.push(
    !scenery.dir
      ? { area: "Paintings", ok: false, detail: "The plugin's folder isn't in Paseo's config.json, so the theme paintings can't load." }
      : scenery.missing.length
        ? { area: "Paintings", ok: false, warn: true, detail: `Missing in ${scenery.dir}: ${scenery.missing.join(", ")}.` }
        : { area: "Paintings", ok: true, detail: `All ${scenery.found.length} found in ${scenery.dir}.` },
  );

  if (cwd && isAbsolute(cwd)) {
    const [check, config, pending] = await Promise.all([checkCommand(cwd).catch(() => null), projectConfig(cwd).catch(() => null), pendingRepoCommands(cwd).catch(() => null)]);
    if (pending) {
      items.push({
        area: "Repo trust",
        ok: false,
        warn: true,
        detail: `.faro files here aren't trusted yet${pending.check ? ` (check: \`${pending.check}\`)` : ""}. Review them, then Trust in the Overview panel.`,
      });
    }
    items.push(
      check
        ? { area: "Project check", ok: true, detail: `\`${check.command}\` from ${check.source}.` }
        : { area: "Project check", ok: false, warn: true, detail: "None found. Add one line to .faro/check or \"check\" to .faro/config.json." },
    );
    if (config) items.push({ area: "Repo config", ok: true, detail: `${CONFIG_FILE}: ${config.rules.length} rules, ${config.snippets.length} snippets${config.fullCheck ? ", full check set" : ""}.` });
    // Refused, not cut: these never run, and nothing else would say so.
    if (config?.refused.length) {
      items.push({
        area: "Repo config",
        ok: false,
        warn: true,
        // Commands and, since 1.17, house checks: a refused entry is left out whole, whichever it is.
        detail: `${config.refused.join(", ")} in ${CONFIG_FILE} ${config.refused.length > 1 ? "are" : "is"} left out: a command must be one line of at most 400 characters, without backticks, a house check needs a safe pattern of at most 200 characters, and bench needs 3 to 15 rounds and a minChange from 1 to 50.`,
      });
    }
  }
  return items;
}

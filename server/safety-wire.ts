/**
 * Faro 1.13 safety checks, wired to the daemon in one place so index.server.ts only needs a
 * registration block: keeping a secret, hidden characters, a lookalike package or (1.17) a data risk with a reason (it
 * goes to the PR like a kept skip), the tap that asks npm's public registry about a package, and
 * the tap that scans the agent instruction files at HEAD. The findings themselves ride along in
 * `faro.review.hard-checks`; nothing here starts a model.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { FaroValues } from "../shared/contracts";
import type { HardChecks } from "../shared/hardchecks";
import { dataAction, isDataKey } from "../shared/data";
import { agentFilesScan, registryCheck, safetyKeep } from "../shared/safety-contracts";
import { SECRET_LABEL, keyKind, type SecretKind } from "../shared/safety";
import { redactSecrets } from "../shared/redact";
import { keepDecision, readHardChecks, setSafetySettings, unkeepSkip } from "./hardchecks";
import { commentPr } from "./pr";
import { registryLookup, scanAgentFiles, type RegistryResult } from "./safety";

export type SafetyDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

/** The finding a key names, as words for the PR comment, or null when the branch no longer has it. */
export function findingFor(h: Pick<HardChecks, "secrets" | "hidden" | "deps" | "data">, key: string): { what: string; where: string; holds: boolean } | null {
  const secret = h.secrets?.find((s) => s.key === key);
  if (secret) return { what: SECRET_LABEL[secret.kind as SecretKind] ?? "a secret", where: `${secret.path}:${secret.line}`, holds: true };
  const hidden = h.hidden?.find((s) => s.key === key);
  if (hidden) return { what: `hidden characters (${hidden.chars.join(", ")})`, where: `${hidden.path}:${hidden.line}`, holds: true };
  const dep = h.deps?.find((d) => d.key === key);
  if (dep) return { what: `a package that looks like ${dep.lookalike ?? "a popular one"}`, where: `${dep.name} in ${dep.manifest}`, holds: !!dep.lookalike };
  // 1.17: data at risk. Only the ones that hold have anything to keep; the rest are notes.
  const data = h.data?.find((d) => d.key === key);
  if (data) return { what: "a change that puts data at risk", where: `${data.path}:${data.line} (${dataAction(data)})`, holds: data.severity === "holds" };
  return null;
}

const REGISTRY_TTL_MS = 10 * 60_000;

export function registerSafety(server: PluginServerContext, deps: SafetyDeps): { dispose(): void } {
  // The merge paths read the safetyHolds setting through this, with no settings in hand.
  setSafetySettings(deps.values);

  server.handle(safetyKeep, async ({ cwd, key, reason, undo }) => {
    if (keyKind(key) === "skip" && !isDataKey(key)) throw new Error("A skipped test is kept from its own row.");
    // Only what the branch really has: a client can't make Faro "keep" something that isn't there.
    const now = await readHardChecks(cwd, { fresh: true });
    const found = findingFor(now, key);
    if (!found) throw new Error("That isn't in the branch's changes any more.");
    if (undo) {
      unkeepSkip(cwd, key);
      return { message: "It holds the merge again.", commented: false };
    }
    if (!found.holds) throw new Error(isDataKey(key) ? "That one only warns: it doesn't hold the merge, so there is nothing to keep." : "Only a lookalike package holds the merge: there is nothing to keep.");
    keepDecision(cwd, key, reason ?? "");
    const why = redactSecrets((reason ?? "").replace(/\s+/g, " ").trim()).slice(0, 300);
    // The reason is yours and you pressed Keep with it in view: it goes to the PR, if there is one.
    const commented = await commentPr(cwd, `Kept ${found.what} on purpose: ${found.where}\n\nWhy: ${why}`).catch(() => false);
    return { message: commented ? "Kept. Your reason is on the PR." : "Kept. There's no open PR to note it on.", commented };
  });

  // Only on a tap: this sends the package name to npm's public registry.
  const lookups = new Map<string, { at: number; result: RegistryResult }>();
  server.handle(registryCheck, async ({ name, eco }) => {
    // registryLookup trims the name; key the cache the same way, or " react " asks twice.
    const id = `${eco}:${name.trim()}`;
    const hit = lookups.get(id);
    if (hit && Date.now() - hit.at < REGISTRY_TTL_MS) return pick(hit.result);
    const result = await registryLookup(name, eco);
    // An answer is worth keeping for a while; a timeout, a missing npm, or "the registry didn't
    // answer" is not, or a momentary network blip would stick for ten minutes.
    if (result.checked && !result.error && result.exists !== null) {
      lookups.set(id, { at: Date.now(), result });
      if (lookups.size > 100) lookups.delete(lookups.keys().next().value as string);
    }
    return pick(result);
  });

  server.handle(agentFilesScan, async ({ cwd }) => scanAgentFiles(cwd));

  return {
    dispose() {
      setSafetySettings(null);
      // The answers hold package names and registry text; do not keep them after unload.
      lookups.clear();
    },
  };
}

const pick = (r: RegistryResult) => ({ checked: r.checked, exists: r.exists, created: r.created, ageDays: r.ageDays, fresh: r.fresh, repository: r.repository, message: r.message });

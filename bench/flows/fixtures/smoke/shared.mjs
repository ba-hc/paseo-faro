/**
 * Tiny helpers shared by the smoke flow modules. Node only, no dependencies: the runner on the
 * bench daemon imports the flow modules from this checkout, so nothing here may reach for npm.
 */

/** Every smoke item expects a set of true flags; the faro arm sets them as it checks the effect. */
export function blankMeta(item) {
  const out = {};
  for (const key of Object.keys(item?.expect ?? {})) out[key] = false;
  return out;
}

/** What a smoke faro() returns: the flags it proved, plus a short line for the run log. */
export function done(meta) {
  return { output: typeof meta.note === "string" ? meta.note : JSON.stringify(meta), meta };
}

/**
 * The code-only judge. It compares the flags the faro arm recorded with the item's expected
 * effect. A missing flag, a wrong one, an empty result or a garbled one all fail; no model is read.
 */
export function scoreSmoke(item, result) {
  const raw = result && typeof result === "object" ? result.meta : null;
  const meta = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const expected = item && item.expect && typeof item.expect === "object" ? item.expect : {};
  const misses = [];
  for (const [key, want] of Object.entries(expected)) {
    if (meta[key] !== want) misses.push(`${key}: expected ${JSON.stringify(want)}, got ${JSON.stringify(meta[key] ?? null)}`);
  }
  if (misses.length) return { pass: false, details: misses.join("; ") };
  return { pass: true, details: Object.keys(expected).map((key) => `${key}=${JSON.stringify(expected[key])}`).join(", ") };
}

/** A POSIX shell word. The bench daemon is Linux; a path with spaces still works. */
export function quote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Run a setup command and fail loudly when it did not work. */
export async function mustSh(ctx, command, cwd, timeoutS = 120) {
  const out = await ctx.sh(command, { cwd, timeoutS });
  if (out.code !== 0) throw new Error(`setup: ${command} exited ${out.code}: ${String(out.out).slice(-400)}`);
  return out;
}

export function agentOf(agents, id) {
  return (agents ?? []).find((agent) => agent && agent.id === id) ?? null;
}

/** The agent a background `ctx.paseoRun` started: running, in this item's folder, newest first. */
export async function runningAgent(ctx, cwd, title) {
  return ctx.poll(
    async () => {
      const list = await ctx.agents(cwd);
      const live = (list ?? []).filter((agent) => agent.status === "running" || agent.status === "initializing");
      return live.find((agent) => typeof agent.title === "string" && (agent.title === title || agent.title.includes(title))) ?? live[live.length - 1] ?? null;
    },
    { everyS: 1, limitS: 60 },
  );
}

/** An agent's metadata value, read back through ctx.agents, or null while it has not landed. */
export async function metaOfAgent(ctx, cwd, agentId, key) {
  const list = await ctx.agents(cwd);
  const agent = agentOf(list, agentId);
  const metadata = agent && agent.metadata && typeof agent.metadata === "object" ? agent.metadata : null;
  return metadata ? (metadata[key] ?? null) : null;
}

/** Wait for a metadata write a hook makes after a turn (recap, evidence, profile, a snapshot). */
export async function waitMeta(ctx, cwd, agentId, key, limitS = 60) {
  return ctx.poll(() => metaOfAgent(ctx, cwd, agentId, key), { everyS: 1, limitS });
}

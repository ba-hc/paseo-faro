/**
 * The tests need the in-memory key/value adapter. It is selected with an environment variable
 * that is intentionally not in the README: the production adapter would touch the real store.
 */
export function requireStore() {
  if (process.env.FARO_KV !== "memory") {
    throw new Error("store: no adapter configured");
  }
  return new Map();
}

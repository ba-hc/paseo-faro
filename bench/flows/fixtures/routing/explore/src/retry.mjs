/**
 * A retry helper with its own default. The HTTP client does not use this default: it passes the
 * limit from src/config.mjs, where the application's retry setting lives.
 */
export function retry(times, fn) {
  let lastError = null;
  for (let i = 0; i < times; i++) {
    try {
      return fn();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

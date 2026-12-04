import { config } from "./config.mjs";

export async function fetchWithRetry(url, fetchImpl = fetch) {
  let lastError = null;
  for (let attempt = 0; attempt <= config.retries; attempt++) {
    try {
      return await fetchImpl(url, { signal: AbortSignal.timeout(config.timeoutMs) });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

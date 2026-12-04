export function createLimiter({ capacity, refillPerSec, now = Date.now }) {
  let tokens = capacity;
  let last = now();
  return {
    take(count = 1) {
      const at = now();
      tokens = Math.min(capacity, tokens + ((at - last) / 1000) * refillPerSec);
      last = at;
      if (tokens >= count) {
        tokens -= count;
        return true;
      }
      return false;
    },
  };
}

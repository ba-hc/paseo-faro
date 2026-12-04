export class LruCache {
  constructor(capacity, ttlMs = Infinity, now = Date.now) {
    this.capacity = Math.max(1, Math.floor(Number(capacity) || 1));
    this.ttlMs = ttlMs;
    this.now = now;
    this.map = new Map();
  }

  prune() {
    const at = this.now();
    for (const [key, entry] of this.map) {
      if (entry.expires <= at) this.map.delete(key);
      else break;
    }
  }

  get(key) {
    this.prune();
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    this.prune();
    this.map.delete(key);
    this.map.set(key, { value, expires: this.now() + this.ttlMs });
    while (this.map.size > this.capacity) this.map.delete(this.map.keys().next().value);
  }

  get size() {
    this.prune();
    return this.map.size;
  }
}

export function memo(load, keyOf) {
  const cache = new Map();
  return async (arg) => {
    const key = keyOf(arg);
    if (cache.has(key)) return cache.get(key);
    const value = await load(arg);
    cache.set(key, value);
    return value;
  };
}

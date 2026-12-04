export const MAX_BATCH = 100;

export function batchSize(requested) {
  const value = Number(requested);
  if (!Number.isInteger(value) || value < 1) return 20;
  return Math.min(value, MAX_BATCH);
}

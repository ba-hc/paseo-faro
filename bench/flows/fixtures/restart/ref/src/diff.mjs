export function diffSummary(previous, next) {
  const out = [];
  for (const key of Object.keys(previous)) if (!(key in next)) out.push(`-${key}`);
  for (const key of Object.keys(next)) if (!(key in previous)) out.push(`+${key}`);
  return out.sort();
}

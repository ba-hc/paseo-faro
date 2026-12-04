export function round(value, places = 0) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

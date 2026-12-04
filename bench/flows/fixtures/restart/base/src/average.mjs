export function average(values) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
}

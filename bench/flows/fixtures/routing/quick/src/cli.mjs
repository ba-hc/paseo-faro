export function receive() {
  return ["one", "two", "three"];
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  for (const item of receive()) console.log(item);
}

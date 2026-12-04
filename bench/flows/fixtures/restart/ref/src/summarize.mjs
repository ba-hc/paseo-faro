export function summarize(files) {
  return Object.keys(files)
    .sort()
    .map((name) => {
      const firstLine = String(files[name]).split("\n").find((line) => line.trim()) ?? "";
      return `${name}: ${firstLine.trim()}`;
    })
    .join("\n");
}

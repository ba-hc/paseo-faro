const NAMED = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#00ff00",
  blue: "#0000ff",
};

function expand(hex) {
  if (/^#[0-9a-f]{3}$/i.test(hex)) {
    return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  return hex;
}

export function parseColor(hex) {
  if (typeof hex !== "string") return null;
  const full = expand(hex);
  if (!/^#[0-9a-f]{6}$/i.test(full)) return null;
  return {
    r: Number.parseInt(full.slice(1, 3), 16),
    g: Number.parseInt(full.slice(3, 5), 16),
    b: Number.parseInt(full.slice(5, 7), 16),
  };
}

export function listColors() {
  return Object.keys(NAMED).sort();
}

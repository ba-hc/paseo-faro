export function validateEmail(value) {
  return typeof value === "string" && value.includes("@");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

export function render(template, vars = {}) {
  return String(template).replace(/\{\{\{\s*([\w.-]+)\s*\}\}\}|\{\{\s*([\w.-]+)\s*\}\}/g, (match, raw, escaped) => {
    const key = raw ?? escaped;
    if (!(key in vars)) return match;
    return raw !== undefined ? String(vars[key]) : escapeHtml(vars[key]);
  });
}

export function reportTitle(report) {
  return `${report.period} report`;
}

export function sumRows(rows) {
  return rows.reduce((total, row) => total + row.amount, 0);
}

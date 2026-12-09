// CSV for exports. Kept free of imports so tests can run it directly (node tests/csv.test.mjs).
//
// Lead data comes from outside sources, so a cell can hold text a spreadsheet would run as a formula
// ("=HYPERLINK(...)", "@SUM(...)", "-2+3+cmd|..."). Such cells get a leading apostrophe, which spreadsheets
// show as plain text (OWASP's advice for CSV injection). Phone numbers and plain numbers ("+44 7700 900123",
// "-12.5") are left exactly as they are.

const PLAIN_NUMBER = /^[+-][0-9 ().-]*$/;

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !PLAIN_NUMBER.test(s))) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** rows -> CSV text; the columns are the first row's keys, in order */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  return [headers.map(csvCell).join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\n');
}

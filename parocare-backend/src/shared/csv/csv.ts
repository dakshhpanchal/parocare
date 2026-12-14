export function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code > 32 && code !== 127) break;
    index += 1;
  }
  const prefix = text[index];
  const safe = prefix === '=' || prefix === '+' || prefix === '-' || prefix === '@'
    ? `'${text}`
    : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvDocument(headers: readonly string[], rows: readonly (readonly unknown[])[]) {
  const lines = [headers, ...rows].map((row) =>
    row.map((value) => csvEscape(value)).join(','),
  );
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Reads RFC 4180 text: quoted fields may hold commas, quotes ("") and line breaks.
 * A leading byte-order mark is ignored and blank lines are dropped.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => {
    row.push(field);
    if (row.some((value) => value.trim() !== '')) rows.push(row);
    row = [];
    field = '';
  };
  for (; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      endRow();
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

import { deliveryFields } from '../compilers/delivery_windows.mjs';
// SPDX-License-Identifier: Apache-2.0
// Tolerant CSV / Excel clipboard import for the industrial studios.
//
// Excel copies cells as tab-separated text; Turkish Excel saves CSV with ";" and
// decimal commas; other tools write "," and decimal points. The delimiter is
// detected per document (tab, then ";", then ","), a header row is skipped when
// its numeric columns are not numbers, and every rejected line is reported with
// its line number instead of failing the whole import.
//
//   parsePartsText   "Parça Adı, En (mm), Boy (mm), Adet, Döndürülebilir (1/0)"
//   parseStopsText   "Ad, Enlem, Boylam, Talep"  or  "Ad, Adres, Talep"

export const PART_COLUMNS_TR = ['Parça Adı', 'En (mm)', 'Boy (mm)', 'Adet', 'Döndürülebilir (1/0)'];
export const PART_COLUMNS_EN = ['Part name', 'Width (mm)', 'Height (mm)', 'Quantity', 'Rotatable (1/0)'];

/** Delimiter of a text block: tab, then ";", then ",". */
export function detectDelimiter(text) {
  const counts = { '\t': 0, ';': 0, ',': 0 };
  let quoted = false, lines = 0;
  const source = String(text);
  for (let i = 0; i < source.length && lines < 20; i++) {
    const ch = source[i];
    if (ch === '"') { if (quoted && source[i + 1] === '"') i++; else quoted = !quoted; }
    else if (!quoted) { if (ch in counts) counts[ch]++; if (ch === '\n') lines++; }
  }
  if (counts['\t']) return '\t';
  return counts[';'] ? ';' : ',';
}

/** Split one line, honouring double quotes ("a ""b"" c"). */
export function splitLine(line, delimiter) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let k = 0; k < line.length; k++) {
    const ch = line[k];
    if (quoted) {
      if (ch === '"' && line[k + 1] === '"') {
        cur += '"';
        k++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && cur.trim() === '') {
      quoted = true;
      cur = '';
    } else if (ch === delimiter) {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Parse a number written with a decimal comma or point ("1.250,5" and "1250.5" both work).
 * groupDots: also read "1.180" as 1180 (Turkish thousands separator); used for mm sizes,
 * never for coordinates, when the delimiter is not ",".
 */
export function parseNumber(raw, delimiter = ';', { groupDots = false } = {}) {
  let s = String(raw ?? '').trim().replace(/\s|mm$/gi, '');
  if (!s) return NaN;
  if (groupDots && delimiter !== ',' && /^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
  if (delimiter !== ',' && s.includes(',')) {
    // Turkish style: "." thousands, "," decimals.
    s = s.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  }
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN;
}

function rowsOf(text) {
  const source = String(text).replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(source), rows = [];
  let quoted = false, record = '', line = 1, startLine = 1;
  const push = () => {
    if (record.trim() && !/^\s*#/.test(record)) rows.push({ line: startLine, cells: splitLine(record, delimiter) });
    record = '';
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"') {
      record += ch;
      if (quoted && source[i + 1] === '"') record += source[++i];
      else quoted = !quoted;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      if (quoted) record += '\n'; else push();
      line++; if (!quoted) startLine = line;
    } else record += ch;
  }
  push();
  return { delimiter, rows };
}

const YES = new Set(['1', 'e', 'evet', 'y', 'yes', 'true', 'x', 'var', 'döner', 'doner']);
const NO = new Set(['0', 'h', 'hayir', 'hayır', 'n', 'no', 'false', 'yok', '-']);

/**
 * Parse an order list into cutting-stock parts.
 * Returns { parts: [{ id, label, w, h, qty, rotate }], errors: [{ line, message }], delimiter }.
 * Ids are P1, P2, ... in input order (labels keep the original names).
 */
export function parsePartsText(text, { maxRows = 200 } = {}) {
  const { delimiter, rows } = rowsOf(text);
  const parts = [];
  const errors = [];
  rows.forEach((row, index) => {
    const c = row.cells;
    const w = parseNumber(c[1], delimiter, { groupDots: true });
    const h = parseNumber(c[2], delimiter, { groupDots: true });
    if (index === 0 && !Number.isFinite(w) && !Number.isFinite(h)) return; // header
    if (parts.length >= maxRows) {
      errors.push({ line: row.line, message: `more than ${maxRows} rows` });
      return;
    }
    const qtyRaw = c[3] === undefined || c[3] === '' ? 1 : parseNumber(c[3], delimiter);
    const rotRaw = String(c[4] ?? '').trim().toLocaleLowerCase('tr');
    if (!c[0]) errors.push({ line: row.line, message: 'missing part name' });
    else if (!(w > 0) || !(h > 0)) errors.push({ line: row.line, message: 'width and height must be positive numbers' });
    else if (!(Number.isInteger(qtyRaw) && qtyRaw >= 1)) errors.push({ line: row.line, message: 'quantity must be a positive integer' });
    else if (rotRaw && !YES.has(rotRaw) && !NO.has(rotRaw)) errors.push({ line: row.line, message: 'rotatable must be 1 or 0' });
    else parts.push({ id: `P${parts.length + 1}`, label: c[0].slice(0, 60), w, h, qty: qtyRaw, rotate: rotRaw ? YES.has(rotRaw) : true });
  });
  return { parts, errors, delimiter };
}

/** Parts as CSV text (";" + decimal comma for Turkish Excel, "," for English). */
export function partsToCsv(parts, { lang = 'tr' } = {}) {
  const tr = lang === 'tr';
  const sep = tr ? ';' : ',';
  const cell = (v) => {
    const s = String(v ?? '');
    return /["\n\r;,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const num = (v) => (tr ? String(v).replace('.', ',') : String(v));
  const lines = [(tr ? PART_COLUMNS_TR : PART_COLUMNS_EN).map(cell).join(sep)];
  for (const p of parts) {
    const name = tr ? p.label : p.labelEn || p.label;
    lines.push([cell(name), num(p.w), num(p.h), p.qty, p.rotate === false ? 0 : 1].join(sep));
  }
  return lines.join('\r\n') + '\r\n';
}

/**
 * Parse a stop list. Each row is either
 *   name, latitude, longitude, demand      (coordinates in decimal degrees)
 *   name, address, demand                  (address to be geocoded)
 * Returns { stops: [{ label, lat?, lng?, address?, demand }], errors, delimiter }.
 */
export function parseStopsText(text, { maxRows = 39, defaultDemand = 5 } = {}) {
  const { delimiter, rows } = rowsOf(text);
  const stops = [];
  const errors = [];
  rows.forEach((row, index) => {
    const c = row.cells;
    if (!c[0]) {
      errors.push({ line: row.line, message: 'missing stop name' });
      return;
    }
    const lat = parseNumber(c[1], delimiter);
    const lng = parseNumber(c[2], delimiter);
    const isCoord = c.length >= 3 && Number.isFinite(lat) && Number.isFinite(lng);
    if (index === 0 && !isCoord && c.length >= 2 && /^(ad|isim|name|durak|stop|nokta)\b/i.test(c[0])) return; // header
    if (stops.length >= maxRows) {
      errors.push({ line: row.line, message: `more than ${maxRows} stops` });
      return;
    }
    if (isCoord) {
      if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
        errors.push({ line: row.line, message: 'latitude/longitude out of range' });
        return;
      }
      const demand = c[3] === undefined || c[3] === '' ? defaultDemand : parseNumber(c[3], delimiter);
      if (!(demand >= 0)) {
        errors.push({ line: row.line, message: 'demand must be a non-negative number' });
        return;
      }
      const fields = { windowStart: c[4] || '', windowEnd: c[5] || '', serviceMin: c[6] ? parseNumber(c[6], delimiter) : 0 };
      try {
        const checked = deliveryFields(fields);
        for (const key of ['windowStart', 'windowEnd']) {
          const n = checked[key];
          fields[key] = n === null ? '' : `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
        }
      } catch (err) { errors.push({ line: row.line, message: err.message }); return; }
      stops.push({ label: c[0].slice(0, 80), lat, lng, demand, ...(c.slice(4).some(v => v !== '') ? fields : {}) });
      return;
    }
    // name, address..., demand  (an address may itself contain the delimiter)
    let demand = defaultDemand;
    let addressCells = c.slice(1);
    if (addressCells.length >= 2 && Number.isFinite(parseNumber(addressCells[addressCells.length - 1], delimiter))) {
      demand = parseNumber(addressCells[addressCells.length - 1], delimiter);
      addressCells = addressCells.slice(0, -1);
    } else if (addressCells.length === 1 && Number.isFinite(parseNumber(addressCells[0], delimiter))) {
      demand = parseNumber(addressCells[0], delimiter);
      addressCells = [];
    }
    if (!(demand >= 0)) {
      errors.push({ line: row.line, message: 'demand must be a non-negative number' });
      return;
    }
    const address = addressCells.join(', ').trim() || c[0];
    stops.push({ label: c[0].slice(0, 80), address: address.slice(0, 160), demand });
  });
  return { stops, errors, delimiter };
}

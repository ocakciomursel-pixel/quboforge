// SPDX-License-Identifier: Apache-2.0
// Bounded, zero-dependency XLSX (ZIP + XML) reader. No macros or formulas execute.
// Reads the first workbook sheet, resolves relationships, shared/inline strings,
// sparse cells and cached formula values. Legacy binary .xls is deliberately rejected.
const MAX = 16 * 1024 * 1024;
const utf8 = { decode: bytes => new TextDecoder().decode(bytes) };
export function crc32(bytes) {
  let crc = -1;
  for (const b of bytes) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ -1) >>> 0;
}

// RFC1951 fallback for browsers without DecompressionStream('deflate-raw').
export function inflateRaw(data, size) {
  const out = new Uint8Array(size);
  let bit = 0, pos = 0;
  const read = n => {
    let v = 0;
    for (let i = 0; i < n; i++, bit++) {
      if (bit >= data.length * 8) throw new Error('Eksik DEFLATE verisi.');
      v |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
    }
    return v;
  };
  const tree = lengths => {
    const counts = Array(16).fill(0), next = Array(16).fill(0), map = new Map();
    lengths.forEach(n => { if (n) counts[n]++; });
    let code = 0;
    for (let n = 1; n <= 15; n++) { code = (code + counts[n - 1]) << 1; next[n] = code; if (code + counts[n] > 2 ** n) throw new Error('Geçersiz Huffman ağacı.'); }
    lengths.forEach((n, symbol) => {
      if (!n) return;
      let c = next[n]++, reversed = 0;
      for (let i = 0; i < n; i++) { reversed = (reversed << 1) | (c & 1); c >>>= 1; }
      map.set(`${n}:${reversed}`, symbol);
    });
    return map;
  };
  const decode = map => {
    let code = 0;
    for (let n = 1; n <= 15; n++) { code |= read(1) << (n - 1); const v = map.get(`${n}:${code}`); if (v !== undefined) return v; }
    throw new Error('Geçersiz Huffman kodu.');
  };
  const lb = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const le = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const db = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const de = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  let final;
  do {
    final = read(1);
    const type = read(2);
    if (type === 0) {
      bit = (bit + 7) & ~7;
      const n = read(16), inv = read(16);
      if ((n ^ inv) !== 65535 || pos + n > size) throw new Error('Geçersiz DEFLATE boyutu.');
      for (let i = 0; i < n; i++) out[pos++] = read(8);
      continue;
    }
    if (type === 3) throw new Error('Geçersiz DEFLATE bloğu.');
    let lit, dist;
    if (type === 1) {
      lit = tree(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
      dist = tree(Array(32).fill(5));
    } else {
      const nl = read(5) + 257, nd = read(5) + 1, nc = read(4) + 4;
      const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
      const cl = Array(19).fill(0);
      for (let i = 0; i < nc; i++) cl[order[i]] = read(3);
      const codes = tree(cl), lens = [];
      while (lens.length < nl + nd) {
        const v = decode(codes);
        if (v < 16) lens.push(v);
        else {
          if (v === 16 && !lens.length) throw new Error('Geçersiz tekrar kodu.');
          const count = v === 16 ? read(2) + 3 : v === 17 ? read(3) + 3 : read(7) + 11;
          const value = v === 16 ? lens[lens.length - 1] : 0;
          for (let i = 0; i < count; i++) lens.push(value);
        }
        if (lens.length > nl + nd) throw new Error('Huffman uzunluk taşması.');
      }
      if (!lens[256]) throw new Error('DEFLATE bitiş kodu yok.');
      lit = tree(lens.slice(0, nl)); dist = tree(lens.slice(nl));
    }
    while (true) {
      const sym = decode(lit);
      if (sym === 256) break;
      if (sym < 256) { if (pos >= size) throw new Error('Açılan dosya çok büyük.'); out[pos++] = sym; }
      else {
        if (sym > 285) throw new Error('Geçersiz uzunluk.');
        const n = lb[sym - 257] + read(le[sym - 257]), ds = decode(dist);
        if (ds > 29) throw new Error('Geçersiz mesafe.');
        const d = db[ds] + read(de[ds]);
        if (d > pos || pos + n > size) throw new Error('DEFLATE sınır ihlali.');
        for (let i = 0; i < n; i++) { out[pos] = out[pos - d]; pos++; }
      }
    }
  } while (!final);
  if (pos !== size) throw new Error('Dosya boyutu uyuşmuyor.');
  return out;
}

export async function unzipXlsx(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length > 8 * 1024 * 1024) throw new Error('Dosya en fazla 8 MB olabilir.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (view.getUint32(end, true) === 0x06054b50) break;
  if (end < 0 || end + 22 > bytes.length || view.getUint32(end, true) !== 0x06054b50) throw new Error('Geçerli bir XLSX ZIP dosyası değil.');
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Çok parçalı ZIP desteklenmiyor.');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true), total = 0;
  if (count > 2048) throw new Error('Çok fazla ZIP girdisi.');
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new Error('ZIP dizini bozuk.');
    const flags = view.getUint16(at + 8, true), method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true), compressed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true), offset = view.getUint32(at + 42, true);
    total += size;
    if (flags & 1 || ![0, 8].includes(method) || total > MAX) throw new Error('Şifreli, desteklenmeyen veya çok büyük XLSX.');
    const name = utf8.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extra + comment;
    if (name.includes('..') || name.startsWith('/') || files.has(name)) throw new Error('Geçersiz ZIP yolu.');
    if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034b50) throw new Error('ZIP başlığı bozuk.');
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (start + compressed > bytes.length) throw new Error('Eksik ZIP verisi.');
    const packed = bytes.subarray(start, start + compressed);
    let data;
    if (method === 0) data = packed;
    else {
      // Bounded fallback also provides consistent support on older factory browsers.
      data = inflateRaw(packed, size);
    }
    if (data.length !== size || crc32(data) !== crc) throw new Error('XLSX bütünlük kontrolü başarısız.');
    files.set(name, utf8.decode(data));
  }
  return files;
}
const unxml = s => String(s).replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi, (_, hex, dec, named) => hex || dec ? String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[named.toLowerCase()]);
const attr = (s, key) => unxml(new RegExp(`\\b${key}=["']([^"']*)["']`).exec(s)?.[1] ?? '');
const textRuns = s => [...s.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => unxml(m[1])).join('');
export async function xlsxRows(buffer) {
  const files = await unzipXlsx(buffer);
  const workbook = files.get('xl/workbook.xml') || '';
  const sheetTag = /<(?:\w+:)?sheet\b[^>]*\br:id=["'][^"']+["'][^>]*\/?\s*>/.exec(workbook)?.[0];
  const id = sheetTag && attr(sheetTag, 'r:id');
  const rels = files.get('xl/_rels/workbook.xml.rels') || '';
  const relation = [...rels.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)].find(m => attr(m[0], 'Id') === id)?.[0];
  const target = relation && attr(relation, 'Target');
  if (!target || /TargetMode=["']External/.test(relation)) throw new Error('İlk çalışma sayfası bulunamadı.');
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const xml = files.get(path.replace('/./', '/'));
  if (!xml || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Çalışma sayfası XML verisi geçersiz.');
  const shared = [...(files.get('xl/sharedStrings.xml') || '').matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m => textRuns(m[1]));
  const rows = [];
  for (const row of xml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    if (rows.length >= 1001) throw new Error('En fazla 1000 veri satırı destekleniyor.');
    const cells = [];
    for (const cell of row[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = attr(cell[1], 'r'), type = attr(cell[1], 't');
      let col = 0;
      for (const char of /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() || '') col = col * 26 + char.charCodeAt(0) - 64;
      col = col ? col - 1 : cells.length;
      if (col > 100) throw new Error('Çalışma sayfasında çok fazla sütun var.');
      const body = cell[2] || '', val = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1] ?? '';
      if (type === 'e') throw new Error(`${ref}: Excel hücre hatası.`);
      if (/<(?:\w+:)?f\b/.test(body) && !val) throw new Error(`${ref}: Formülün kaydedilmiş değeri yok. Excel'de hesaplayıp kaydedin.`);
      if (type === 's' && shared[Number(val)] === undefined) throw new Error('Paylaşılan metin dizini geçersiz.');
      cells[col] = type === 's' ? shared[Number(val)] : type === 'inlineStr' ? textRuns(body) : (!type || type === 'n') && val.trim() !== '' && Number.isFinite(Number(val)) ? Number(val) : unxml(val);
    }
    if (cells.some(v => String(v).trim())) rows.push(Array.from(cells, v => v ?? ''));
  }
  return rows;
}
export function rowsToTsv(rows) {
  // Explicit numeric cells must not be mistaken for Turkish grouped thousands:
  // Excel numeric 1.125 is 1.125, whereas a pasted mm string "1.125" may mean 1125.
  return rows.map(row => row.map(v => `"${(typeof v === 'number' ? String(v).replace('.', ',') : String(v ?? '')).replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`).join('\t')).join('\n');
}
export async function readSpreadsheet(file) {
  if (file.size > 8 * 1024 * 1024) throw new Error('Dosya en fazla 8 MB olabilir.');
  if (/\.xlsx$/i.test(file.name)) return rowsToTsv(await xlsxRows(await file.arrayBuffer()));
  if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error('CSV, TSV veya XLSX dosyası seçin.');
  return file.text();
}

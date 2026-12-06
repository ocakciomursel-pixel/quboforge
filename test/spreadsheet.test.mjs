import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { inflateRaw, xlsxRows, rowsToTsv, readSpreadsheet, unzipXlsx } from '../src/exporters/spreadsheet.mjs';
import { parsePartsText, parseStopsText, partsToCsv } from '../src/exporters/csv.mjs';
import { zip, fixtureEntries, partSheet, constants } from './helpers/xlsx.mjs';
test('xlsx: stored, fixed-Huffman and dynamic-Huffman real ZIP+XML workbooks import shared strings and cached formulas', async () => {
  for (const [method, strategy] of [[0], [8, constants.Z_FIXED], [8, constants.Z_DEFAULT_STRATEGY]]) {
    const rows = await xlsxRows(zip(fixtureEntries(partSheet), method, strategy));
    assert.deepEqual(rows[1], ['Muğla Leylak & Beyaz', 90.5, 50, 2, 1]);
    const parsed = parsePartsText(rowsToTsv(rows));
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.parts[0].w, 90.5);
    assert.equal(parsed.parts[0].rotate, true);
  }
});
test('xlsx: numeric dimensions with three decimal places retain decimal meaning instead of becoming grouped thousands', async () => {
  const sheet = '<row><c r="A1" t="inlineStr"><is><t>Hassas parça</t></is></c><c r="B1"><v>1.125</v></c><c r="C1"><v>12.375</v></c></row>';
  const parsed = parsePartsText(rowsToTsv(await xlsxRows(zip(fixtureEntries(sheet)))));
  assert.equal(parsed.parts[0].w, 1.125);
  assert.equal(parsed.parts[0].h, 12.375);
});
test('xlsx: fallback inflater agrees with Node zlib on stored/fixed/dynamic blocks and long backreferences', () => {
  const raw = Buffer.from(Array.from({ length: 12000 }, (_, i) => `Mermer-${i % 97} ğüşi ${i % 11}\n`).join(''));
  for (const options of [{ level: 0 }, { strategy: constants.Z_FIXED }, { level: 9 }]) assert.deepEqual(Buffer.from(inflateRaw(deflateRawSync(raw, options), raw.length)), raw);
  assert.throws(() => inflateRaw(deflateRawSync(raw), 1));
});
test('xlsx: sparse columns preserve empty time-window cells and Excel serial times', async () => {
  const xml = '<row><c r="A1" t="inlineStr"><is><t>Durak</t></is></c><c r="B1"><v>40.8</v></c><c r="C1"><v>29.4</v></c><c r="D1"><v>12</v></c><c r="F1"><v>0.75</v></c><c r="G1"><v>10</v></c></row>';
  const rows = await xlsxRows(zip(fixtureEntries(xml)));
  assert.equal(rows[0][4], '');
  const parsed = parseStopsText(rowsToTsv(rows));
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.stops[0].windowEnd, '18:00');
  assert.equal(parsed.stops[0].serviceMin, 10);
});
test('xlsx: truncated archives, corruption, encryption, traversal, invalid formula caches and cell errors are rejected', async () => {
  const bytes = zip(fixtureEntries(partSheet));
  await assert.rejects(() => xlsxRows(bytes.subarray(0, 30)));
  const corrupt = Buffer.from(bytes); corrupt[55] ^= 9;
  await assert.rejects(() => xlsxRows(corrupt));
  await assert.rejects(() => unzipXlsx(zip({ '../bad.xml': 'bad' })), /yolu/);
  for (const body of ['<c r="A1" t="e"><v>#REF!</v></c>', '<c r="A1"><f>SUM(B1:B2)</f></c>']) await assert.rejects(() => xlsxRows(zip(fixtureEntries(`<row>${body}</row>`))));
  const enc = Buffer.from(bytes), central = enc.indexOf(Buffer.from([0x50,0x4b,0x01,0x02])); enc.writeUInt16LE(1, central + 8);
  await assert.rejects(() => unzipXlsx(enc), /Şifreli/);
});
test('spreadsheet upload: file extension, size, CSV/TSV and XLSX go through the same bounded front door', async () => {
  const bytes = zip(fixtureEntries(partSheet));
  const file = { name: 'siparis.xlsx', size: bytes.length, arrayBuffer: async () => bytes };
  assert.equal(parsePartsText(await readSpreadsheet(file)).parts.length, 1);
  assert.equal(await readSpreadsheet({ name: 'siparis.tsv', size: 4, text: async () => 'a\tb' }), 'a\tb');
  await assert.rejects(() => readSpreadsheet({ ...file, size: 9 * 1024 * 1024 }), /8 MB/);
  await assert.rejects(() => readSpreadsheet({ ...file, name: 'old.xls' }), /CSV/);
});
test('csv: quoted separators, escaped quotes and multiline labels round-trip without changing dimensions or demand', () => {
  const parsed = parsePartsText('"Özel; parça\nİkinci satır ""A""",90.5,50,2,1');
  assert.equal(parsed.delimiter, ',');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.parts[0].label, 'Özel; parça\nİkinci satır "A"');
  assert.equal(parsed.parts[0].w, 90.5);
  assert.deepEqual(parsePartsText(partsToCsv(parsed.parts)).parts, parsed.parts);
});

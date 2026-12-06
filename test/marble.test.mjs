import test from 'node:test';
import assert from 'node:assert/strict';
import { MARBLE_PRESETS, MARBLE_SAMPLE, solveMarble, marbleDxf } from '../src/compilers/marble.mjs';
import { parsePartsText } from '../src/exporters/csv.mjs';
import { isGuillotineLayout } from '../src/compilers/cutting_stock.mjs';
import { marbleSheetHtml } from '../web/industrial.js';

const parts = () => parsePartsText(MARBLE_SAMPLE).parts.map(p => ({ ...p, veinLock: p.rotate, rotate: !p.rotate }));
const overlap = (a, b, gap = 0) => a.x < b.x + b.w + gap - 1e-7 && a.x + a.w + gap > b.x + 1e-7 && a.y < b.y + b.h + gap - 1e-7 && a.y + a.h + gap > b.y + 1e-7;
function checkGeometry(r) {
  const p = r.problem, counts = new Map();
  for (const sheet of r.sheets) {
    for (const [i, a] of sheet.placements.entries()) {
      counts.set(a.id, (counts.get(a.id) || 0) + 1);
      assert.ok(a.x >= p.trim && a.y >= p.trim);
      assert.ok(a.x + a.w <= p.w - p.trim + 1e-7 && a.y + a.h <= p.h - p.trim + 1e-7);
      assert.ok(sheet.placements.slice(i + 1).every(b => !overlap(a, b, p.kerf)), 'blade clearance');
      if (p.defect) assert.equal(overlap(a, p.defect, p.kerf), false, 'defect plus blade clearance');
      const original = p.parts.find(b => a.id === b.id);
      assert.deepEqual([a.w, a.h], a.rotated ? [original.h, original.w] : [original.w, original.h]);
      if (original.veinLock) assert.equal(a.rotated, false);
    }
    assert.ok(isGuillotineLayout([...sheet.placements, ...(p.defect ? [p.defect] : [])]), 'all pieces and defect admit guillotine separation');
  }
  for (const part of p.parts) assert.equal(counts.get(part.id), part.qty, 'exact demand');
}
test('marble: all Turkish presets, 4/6 mm kerf, edge trim and interior/edge defects satisfy independent geometry checks', () => {
  for (const preset of Object.values(MARBLE_PRESETS)) for (const kerfMm of [4, 6]) {
    for (const defect of [null, { x: 120, y: 60, w: 20, h: 30 }, { x: 0, y: 0, w: 15, h: 15 }]) {
      const r = solveMarble({ ...preset, kerfMm, trimMm: 20, parts: parts(), defect });
      checkGeometry(r);
      assert.ok(r.sheetCount <= r.baselineSlabs);
      assert.ok(r.wastePct >= 0 && r.wastePct < 100);
    }
  }
});
test('marble: kerf forces a second slab when exact adjacency would otherwise fit', () => {
  const make = w => solveMarble({ w, h: 44, trimMm: 20, kerfMm: 6, parts: [{ id: 'a', w: 50, h: 40, qty: 2, veinLock: true }] });
  assert.equal(make(104).sheetCount, 2);
  assert.equal(make(104.6).sheetCount, 1);
});
test('marble: global and per-piece vein locks forbid otherwise necessary rotation', () => {
  const input = { w: 100, h: 60, parts: [{ id: 'a', w: 50, h: 90 }] };
  const r = solveMarble(input);
  assert.equal(r.sheets[0].placements[0].rotated, true);
  assert.throws(() => solveMarble({ ...input, veinLock: true }), /sığmıyor/);
  assert.throws(() => solveMarble({ ...input, parts: [{ ...input.parts[0], veinLock: true }] }), /sığmıyor/);
});
test('marble: a blocking defect is never silently covered or ignored', () => {
  const input = { w: 100, h: 100, parts: [{ id: 'a', w: 80, h: 80 }] };
  assert.equal(solveMarble(input).sheetCount, 1);
  assert.throws(() => solveMarble({ ...input, defect: { x: 40, y: 0, w: 20, h: 100 } }), /sığmıyor/);
});
test('marble: default savings use actual input-order cutting, identical demand and unit economics', () => {
  const r = solveMarble({ ...MARBLE_PRESETS.afyon, parts: parts() });
  assert.equal(r.baselineSlabs, 3);
  assert.equal(r.sheetCount, 2);
  assert.equal(r.savedAreaM2, 4.48);
  assert.equal(r.netSavingsTl, 10752);
  assert.equal(r.materialCostTl, 21504);
  checkGeometry(r);
});
test('marble: invalid inputs and oversized orders fail before allocation', () => {
  const input = { w: 280, h: 160, parts: parts() };
  for (const patch of [{ w: Infinity }, { h: NaN }, { kerfMm: 3 }, { kerfMm: 7 }, { w: 30, trimMm: 200 }, { price: -1 }, { parts: [] }, { defect: { x: 275, y: 0, w: 20, h: 20 } }, { parts: [{ id: 'a', w: 1, h: 1, qty: 501 }] }, { parts: [{ id: 'a', w: 1, h: 1, qty: 1.5 }] }]) assert.throws(() => solveMarble({ ...input, ...patch }));
});
test('marble: DXF has valid R12 group pairs, closed contours and correctly scaled mm coordinates', () => {
  const r = solveMarble({ w: 100, h: 60, parts: [{ id: 'A', label: 'Ölçülü', w: 50, h: 30, veinLock: true }] });
  const dxf = marbleDxf(r);
  assert.ok(dxf.endsWith('0\r\nEOF\r\n'));
  const lines = dxf.trimEnd().split('\r\n');
  assert.equal(lines.length % 2, 0);
  const pairs = Array.from({ length: lines.length / 2 }, (_, i) => [Number(lines[i * 2]), lines[i * 2 + 1]]);
  assert.ok(pairs.every(([code]) => Number.isInteger(code) && code >= 0));
  assert.equal(pairs.filter(([code, val]) => code === 0 && val === 'POLYLINE').length, 2);
  assert.equal(pairs.filter(([code, val]) => code === 0 && val === 'VERTEX').length, 8);
  assert.ok(dxf.includes('1000.000'), '100 cm stock is 1000 mm');
  assert.ok(dxf.includes('520.000'), '2 cm trim plus 50 cm piece = 520 mm');
  assert.match(dxf, /Olculu|A/);
});
test('marble: printable foreman sheet escapes imported labels and lists every slab and coordinate', () => {
  const r = solveMarble({ w: 100, h: 100, parts: [{ id: 'A', label: '<script>alert(1)</script>', w: 50, h: 50, qty: 3 }] });
  const html = marbleSheetHtml(r);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
  assert.equal((html.match(/<section>/g) || []).length, r.sheetCount);
  assert.match(html, /X \/ Y cm/);
  assert.match(html, /@media print/);
});
test('marble: DXF preserves exclusion regions on a separate reference layer', () => {
  const r = solveMarble({ w: 100, h: 100, defect: { x: 40, y: 40, w: 20, h: 20 }, parts: [{ id: 'A', w: 25, h: 25, qty: 4 }] });
  const dxf = marbleDxf(r);
  assert.match(dxf, /DEFECT_NO_CUT/);
  assert.ok(dxf.includes('600.000'), '60 cm exclusion edge is 600 mm');
  checkGeometry(r);
});

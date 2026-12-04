// SPDX-License-Identifier: Apache-2.0
// v0.3.0 shop-floor exports: ASCII R12 DXF for laser / plasma CAM, CSV / Excel
// import of order lists and stop lists, and the CNC laser preset.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const { planToDxf, summariseDxf, readDxfPairs, dxfText, DXF_LAYERS } = qf.dxf;
const cs = qf.cuttingStock;
const FAST = { seed: 1, randomRuns: 8, maxPatterns: 40, sb: { steps: 150, nTrajectories: 8 } };

/** Entities of the ENTITIES section with their group codes. */
function entities(dxf) {
  const pairs = readDxfPairs(dxf);
  const out = [];
  let inside = false;
  let cur = null;
  for (let k = 0; k < pairs.length; k++) {
    const [code, value] = pairs[k];
    if (code === 0 && value === 'SECTION') {
      inside = pairs[++k][1] === 'ENTITIES';
      continue;
    }
    if (code === 0 && value === 'ENDSEC') {
      inside = false;
      continue;
    }
    if (!inside) continue;
    if (code === 0) {
      cur = { type: value, codes: [] };
      out.push(cur);
    } else cur.codes.push([code, value]);
  }
  return out;
}

const get = (entity, code) => (entity.codes.find(([c]) => c === code) || [])[1];

/** Closed polylines on a layer as arrays of [x, y] vertices. */
function polylines(dxf, layer) {
  const list = [];
  let current = null;
  for (const e of entities(dxf)) {
    if (e.type === 'POLYLINE') {
      current = get(e, 8) === layer ? { closed: get(e, 70) === '1', pts: [] } : null;
      if (current) list.push(current);
    } else if (e.type === 'VERTEX' && current) current.pts.push([Number(get(e, 10)), Number(get(e, 20))]);
    else if (e.type === 'SEQEND') current = null;
  }
  return list;
}

test('dxf: a solved cutting plan becomes an ASCII R12 DXF with one closed polyline per part', () => {
  const preset = cs.CUTTING_PRESETS.glass_facade;
  const result = cs.solveCuttingStock(preset, FAST);
  const dxf = planToDxf({ sheet: result.problem.sheet, sheets: result.optimized.sheets }, { title: 'glass_facade' });
  assert.ok(/^[\t\r\n\x20-\x7e]*$/.test(dxf), 'pure ASCII output');
  assert.ok(dxf.includes('\r\n'), 'CRLF line endings');
  const pairs = readDxfPairs(dxf);
  assert.deepEqual(pairs[pairs.length - 1], [0, 'EOF']);
  const at = (code, value) => pairs.findIndex(([c, v]) => c === code && v === value);
  assert.ok(at(1, 'AC1009') > at(2, 'HEADER') && at(2, 'HEADER') >= 0, 'R12 header');
  assert.ok(at(2, 'TABLES') > 0 && at(2, 'ENTITIES') > at(2, 'TABLES'));
  for (const layer of DXF_LAYERS) assert.ok(pairs.some(([c, v]) => c === 2 && v === layer), `layer ${layer} declared`);
  assert.ok(!pairs.some(([, v]) => v === 'LWPOLYLINE'), 'no R13+ entities');

  const parts = result.optimized.sheets.reduce((a, s) => a + s.placements.length, 0);
  const s = summariseDxf(dxf);
  assert.equal(s.parts, parts);
  assert.equal(s.sheets, result.optimized.sheetCount);
  assert.equal(s.vertices, 4 * (parts + result.optimized.sheetCount));
  assert.ok(s.labels >= result.optimized.sheetCount);
  for (const e of s.entities) assert.ok(DXF_LAYERS.includes(e.layer), `entity on unknown layer ${e.layer}`);
  for (const poly of polylines(dxf, 'CUT_PARTS')) {
    assert.equal(poly.closed, true);
    assert.equal(poly.pts.length, 4);
  }
});

test('dxf: millimetre coordinates, sheets side by side along +X, Y axis pointing up', () => {
  const plan = {
    sheet: { w: 1000, h: 500 },
    sheets: [
      { placements: [{ x: 0, y: 0, w: 400, h: 200, id: 'A' }], wastePct: 84 },
      { placements: [{ x: 100, y: 300, w: 300, h: 200, id: 'B', rotated: true }], wastePct: 88 },
    ],
  };
  const dxf = planToDxf(plan, { gap: 100 });
  const borders = polylines(dxf, 'SHEET_BORDER');
  assert.deepEqual(borders[0].pts, [[0, 0], [1000, 0], [1000, 500], [0, 500]]);
  assert.deepEqual(borders[1].pts, [[1100, 0], [2100, 0], [2100, 500], [1100, 500]]);
  const parts = polylines(dxf, 'CUT_PARTS');
  // Part A sits at the top-left corner of the plan, i.e. y 300..500 in DXF space.
  assert.deepEqual(parts[0].pts, [[0, 300], [400, 300], [400, 500], [0, 500]]);
  assert.deepEqual(parts[1].pts, [[1200, 0], [1500, 0], [1500, 200], [1200, 200]]);
  const texts = entities(dxf).filter((e) => e.type === 'TEXT').map((e) => get(e, 1));
  assert.ok(texts.includes('A'));
  assert.ok(texts.includes('BR'), 'rotated parts are marked with R');
  assert.ok(texts.some((t) => t.startsWith('PLAKA/SHEET 2')));
});

test('dxf: Turkish text is folded to ASCII and malformed plans are rejected', () => {
  assert.equal(dxfText('Kapı camı Şişecam ÇĞÜÖİ'), 'Kapi cami Sisecam CGUOI');
  assert.throws(() => planToDxf({ sheets: [] }));
  assert.throws(() => planToDxf({ sheet: { w: 0, h: 10 }, sheets: [] }));
  assert.throws(() => readDxfPairs('0\nSECTION\n2'));
  const empty = planToDxf({ sheet: { w: 100, h: 100 }, sheets: [] });
  assert.equal(summariseDxf(empty).parts, 0);
});

test('csv: Excel tab-separated order lists with a header, decimal commas and rotation flags', () => {
  const text = [
    'Parça Adı\tEn (mm)\tBoy (mm)\tAdet\tDöndürülebilir (1/0)',
    'Yan panel\t1.180\t560\t8\t1',
    'Kapak\t1120,5\t395\t4\t0',
    'Raf\t740\t520\t12\t',
    'Bozuk\tabc\t100\t1\t1',
    'Sifir\t100\t100\t0\t1',
  ].join('\r\n');
  const { parts, errors, delimiter } = qf.dataImport.parsePartsText(text);
  assert.equal(delimiter, '\t');
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[0], { id: 'P1', label: 'Yan panel', w: 1180, h: 560, qty: 8, rotate: true });
  assert.deepEqual(parts[1], { id: 'P2', label: 'Kapak', w: 1120.5, h: 395, qty: 4, rotate: false });
  assert.equal(parts[2].rotate, true, 'an empty rotation cell means rotatable');
  assert.deepEqual(errors.map((e) => e.line), [5, 6]);
  // Round trip through the sample CSV writer (";" + decimal comma for Turkish Excel).
  const csv = qf.dataImport.partsToCsv(parts, { lang: 'tr' });
  assert.ok(csv.startsWith('Parça Adı;En (mm);Boy (mm);Adet;Döndürülebilir (1/0)'));
  const again = qf.dataImport.parsePartsText(csv);
  assert.deepEqual(again.parts, parts);
  const en = qf.dataImport.parsePartsText(qf.dataImport.partsToCsv(parts, { lang: 'en' }));
  assert.deepEqual(en.parts, parts);
});

test('csv: stop lists accept "name, lat, lng, demand" and "name, address, demand" lines', () => {
  const text = [
    'Ad;Enlem;Boylam;Talep',
    'Gebze OSB;40,818;29,462;18',
    'İkitelli;İkitelli OSB, Başakşehir;20',
    'Yanlış;95;29;3',
    '"Depo, Tuzla";40.88;29.37;0',
  ].join('\n');
  const { stops, errors } = qf.dataImport.parseStopsText(text);
  assert.equal(stops.length, 3);
  assert.deepEqual(stops[0], { label: 'Gebze OSB', lat: 40.818, lng: 29.462, demand: 18 });
  assert.deepEqual(stops[1], { label: 'İkitelli', address: 'İkitelli OSB, Başakşehir', demand: 20 });
  assert.equal(stops[2].label, 'Depo, Tuzla');
  assert.equal(stops[2].lat, 40.88);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 4);
});

test('cutting presets: glass facade opens first and the CNC laser order saves sheets in free mode', () => {
  assert.equal(cs.CUTTING_PRESET_ORDER[0], 'glass_facade');
  assert.deepEqual([...cs.CUTTING_PRESET_ORDER].sort(), Object.keys(cs.CUTTING_PRESETS).sort());
  assert.equal(cs.CUTTING_PRESETS.glass_facade.cutMode, 'guillotine');
  const laser = cs.CUTTING_PRESETS.laser_steel_mix;
  assert.equal(laser.cutMode, 'free');
  const result = cs.solveCuttingStock(laser, { seed: 1, randomRuns: 24, maxPatterns: 100, sb: { steps: 400, nTrajectories: 32 } });
  assert.ok(result.validation.optimized.ok, result.validation.optimized.errors.join('; '));
  assert.ok(result.baseline.sheetCount - result.optimized.sheetCount >= 1, `shelf ${result.baseline.sheetCount} vs QuboForge ${result.optimized.sheetCount}`);
  assert.ok(result.optimized.sheetCount >= result.problem.lowerBoundSheets);
  const money = cs.cuttingSavings(result, { sheetPrice: laser.sheetPrice, jobsPerMonth: 22, usdTry: 45 });
  assert.ok(money.monthlyTry > 0, 'the default laser recipe shows a positive saving');
});

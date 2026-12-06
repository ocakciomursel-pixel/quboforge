// SPDX-License-Identifier: Apache-2.0
// All geometry is in cm. Blade and trim inputs are in mm. Rectangular pieces
// on already sawn slabs; block-to-slab sawing and continuous bookmatching are not modelled.
import { planToDxf } from '../exporters/dxf.mjs';

export const MARBLE_PRESETS = {
  afyon: { label: 'Afyon Beyaz 280×160 cm', w: 280, h: 160, price: 2400 },
  burdur: { label: 'Burdur Bej 300×180 cm', w: 300, h: 180, price: 1800 },
  mugla: { label: 'Muğla Leylak 260×150 cm', w: 260, h: 150, price: 2800 },
  emperador: { label: 'Emperador Dark 290×170 cm', w: 290, h: 170, price: 3200 },
};
export const MARBLE_SAMPLE = 'Parça;En (cm);Boy (cm);Adet;Damar kilidi (1/0)\r\nBasamak;135;30;5;1\r\nTezgah;95;55;3;1\r\nDenizlik;60;35;5;0\r\nSehpa;70;55;5;0\r\n';
const finite = (v, lo, hi, name) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name}: ${lo}–${hi} aralığında olmalı.`);
  return n;
};
export function normaliseMarble(input) {
  const w = finite(input.w, 1, 2000, 'Plaka eni');
  const h = finite(input.h, 1, 2000, 'Plaka boyu');
  const kerf = finite(input.kerfMm ?? 5, 4, 6, 'Bıçak payı') / 10;
  const trim = finite(input.trimMm ?? 20, 0, 500, 'Kenar payı') / 10;
  const price = finite(input.price ?? 0, 0, 1e7, 'Birim fiyat');
  if (w <= 2 * trim || h <= 2 * trim) throw new Error('Kenar payından sonra kullanılabilir plaka kalmadı.');
  let defect = null;
  if (input.defect) {
    defect = Object.fromEntries(['x', 'y', 'w', 'h'].map(k => [k, finite(input.defect[k], 0, 2000, `Kusur ${k}`)]));
    // Decimal cm input (e.g. 12.1 + 7.2) can exceed its exact edge by an ulp.
    if (!defect.w || !defect.h || defect.x + defect.w > w + 1e-8 || defect.y + defect.h > h + 1e-8) throw new Error('Kusur dikdörtgeni plakanın içinde olmalı.');
  }
  if (!Array.isArray(input.parts) || !input.parts.length) throw new Error('En az bir parça gerekli.');
  let count = 0;
  const ids = new Set();
  const parts = input.parts.map((p, i) => {
    const id = String(p.id ?? `M${i + 1}`);
    if (ids.has(id)) throw new Error('Parça kodları benzersiz olmalı.');
    ids.add(id);
    const qty = finite(p.qty ?? 1, 1, 500, 'Adet');
    if (!Number.isInteger(qty)) throw new Error('Adet tam sayı olmalı.');
    count += qty;
    return { id, label: String(p.label ?? id), w: finite(p.w, .1, 2000, 'Parça eni'), h: finite(p.h, .1, 2000, 'Parça boyu'), qty, veinLock: Boolean(input.veinLock || p.veinLock || p.rotate === false) };
  });
  if (count > 500) throw new Error('Bir sipariş en fazla 500 parça içerebilir.');
  return { w, h, kerf, trim, price, defect, parts };
}

// Two full-width cuts isolate the defect band, then two vertical cuts isolate
// the defect itself. Four disjoint guillotine sub-panels remain. Blade clearance
// around the defect is reserved too. Both partition directions are evaluated.
function initialRects(p, vertical) {
  const a = { x: p.trim, y: p.trim, w: p.w - 2 * p.trim, h: p.h - 2 * p.trim };
  if (!p.defect) return [a];
  let d = { x: Math.max(a.x, p.defect.x - p.kerf), y: Math.max(a.y, p.defect.y - p.kerf), right: Math.min(a.x + a.w, p.defect.x + p.defect.w + p.kerf), bottom: Math.min(a.y + a.h, p.defect.y + p.defect.h + p.kerf) };
  if (d.right <= d.x || d.bottom <= d.y) return [a];
  const full = vertical ? [
    { x: a.x, y: a.y, w: d.x - a.x, h: a.h },
    { x: d.right, y: a.y, w: a.x + a.w - d.right, h: a.h },
    { x: d.x, y: a.y, w: d.right - d.x, h: d.y - a.y },
    { x: d.x, y: d.bottom, w: d.right - d.x, h: a.y + a.h - d.bottom },
  ] : [
    { x: a.x, y: a.y, w: a.w, h: d.y - a.y },
    { x: a.x, y: d.bottom, w: a.w, h: a.y + a.h - d.bottom },
    { x: a.x, y: d.y, w: d.x - a.x, h: d.bottom - d.y },
    { x: d.right, y: d.y, w: a.x + a.w - d.right, h: d.bottom - d.y },
  ];
  return full.filter(r => r.w > 0 && r.h > 0);
}
function cleanRemnants(free, placements, kerf) {
  // Defect isolation creates neighbouring sub-panels. A free sub-panel can
  // touch a part on the other side of that cut, so reserve its blade clearance
  // too before calling it reusable stock.
  return placements.reduce((rectangles, part) => rectangles.flatMap(r => {
    const left = Math.max(r.x, part.x - kerf), top = Math.max(r.y, part.y - kerf);
    const right = Math.min(r.x + r.w, part.x + part.w + kerf);
    const bottom = Math.min(r.y + r.h, part.y + part.h + kerf);
    if (right <= left + 1e-8 || bottom <= top + 1e-8) return [r];
    return [
      { x: r.x, y: r.y, w: r.w, h: top - r.y },
      { x: r.x, y: bottom, w: r.w, h: r.y + r.h - bottom },
      { x: r.x, y: top, w: left - r.x, h: bottom - top },
      { x: right, y: top, w: r.x + r.w - right, h: bottom - top },
    ].filter(a => a.w > 1e-8 && a.h > 1e-8);
  }), free);
}
function pack(p, items, vertical, splitVertical, naive = false) {
  const sheets = [];
  for (const item of items) {
    const orientations = [[item.w, item.h, false]];
    if (!item.veinLock && item.w !== item.h) orientations.push([item.h, item.w, true]);
    let choice;
    const search = (s, si) => s.free.forEach((r, ri) => orientations.forEach(([w, h, rotated]) => {
      if (w > r.w + 1e-8 || h > r.h + 1e-8) return;
      const score = r.w * r.h - w * h;
      if (!choice || score < choice.score) choice = { si, ri, w, h, rotated, score };
    }));
    for (let si = 0; si < sheets.length; si++) {
      search(sheets[si], si);
      if (naive && choice) break;
    }
    if (!choice) {
      const s = { free: initialRects(p, vertical), placements: [] };
      search(s, sheets.length);
      if (!choice) throw new Error(`${item.label}: damar kilidi, kenar ve kusur paylarıyla plakaya sığmıyor.`);
      sheets.push(s);
    }
    const { si, ri, w, h, rotated } = choice;
    const s = sheets[si], r = s.free.splice(ri, 1)[0];
    s.placements.push({ id: item.id, label: item.label, x: r.x, y: r.y, w, h, rotated, veinLock: item.veinLock });
    const dx = r.w - w - p.kerf, dy = r.h - h - p.kerf;
    if (dx > 1e-8) s.free.push({ x: r.x + w + p.kerf, y: r.y, w: dx, h: splitVertical ? r.h : h });
    if (dy > 1e-8) s.free.push({ x: r.x, y: r.y + h + p.kerf, w: splitVertical ? w : r.w, h: dy });
  }
  // These disjoint rectangles are actual remaining guillotine panels, after
  // blade clearance, edge trim and defect isolation. Do not reconstruct a
  // bounding box across cuts: that could advertise unusable scrap as stock.
  return sheets.map(({ placements, free }) => {
    free = cleanRemnants(free, placements, p.kerf);
    const largestCleanRemnant = free.reduce((best, r) =>
      !best || r.w * r.h > best.w * best.h ? r : best, null);
    return { placements, freeRectangles: free, largestCleanRemnant,
      reusableAreaM2: free.reduce((sum, r) => sum + r.w * r.h, 0) / 10000,
      usedArea: placements.reduce((s, r) => s + r.w * r.h, 0) };
  });
}
export function solveMarble(input) {
  const problem = normaliseMarble(input);
  const items = problem.parts.flatMap(p => Array.from({ length: p.qty }, () => p));
  let best, baseline;
  for (const vertical of [false, true]) {
    // Input-order first-fit guillotine: same pieces, blade, trim and defects.
    try { baseline ||= pack(problem, items, vertical, false, true); } catch { /* other partition may fit */ }
    for (const split of [false, true]) for (const key of ['area', 'height', 'width', 'input']) {
      const ordered = items.slice();
      if (key === 'area') ordered.sort((a, b) => b.w * b.h - a.w * a.h);
      if (key === 'height') ordered.sort((a, b) => b.h - a.h || b.w - a.w);
      if (key === 'width') ordered.sort((a, b) => b.w - a.w || b.h - a.h);
      try {
        const sheets = pack(problem, ordered, vertical, split);
        if (!best || sheets.length < best.length) best = sheets;
      } catch { /* a different guillotine partition can fit */ }
    }
  }
  if (!best || !baseline) throw new Error('Parçalar damar/kusur/kenar sınırlarıyla giyotin kesime sığmıyor.');
  if (baseline.length < best.length) best = baseline;
  const area = problem.w * problem.h / 10000;
  const usedAreaM2 = items.reduce((s, p) => s + p.w * p.h / 10000, 0);
  const savedAreaM2 = (baseline.length - best.length) * area;
  best.forEach(s => { s.wastePct = 100 * (1 - s.usedArea / (problem.w * problem.h)); });
  const finalSlabRemnant = best.at(-1).largestCleanRemnant;
  const reusableRemnantM2 = finalSlabRemnant ? finalSlabRemnant.w * finalSlabRemnant.h / 10000 : 0;
  const totalReusableAreaM2 = best.reduce((sum, s) => sum + s.reusableAreaM2, 0);
  const processLossAreaM2 = Math.max(0, best.length * area - usedAreaM2 - totalReusableAreaM2);
  return { problem, sheets: best, sheetCount: best.length, baselineSlabs: baseline.length,
    baselineLabel: 'Sipariş sırasıyla ilk uygun plakaya giyotin kesim; aynı bıçak, kenar ve kusur sınırları',
    usedAreaM2, savedAreaM2, finalSlabRemnant, reusableRemnantM2, totalReusableAreaM2, processLossAreaM2,
    netSavingsTl: Math.round(savedAreaM2 * problem.price * 100) / 100,
    wastePct: 100 * (1 - usedAreaM2 / (best.length * area)),
    materialCostTl: Math.round(best.length * area * problem.price * 100) / 100,
    method: 'Giyotin dikdörtgen yerleşimi; 16 deterministik aday' };
}
export function marbleDxf(result) {
  // Existing audited R12 writer takes millimetres, not centimetres.
  const mm = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, ['x', 'y', 'w', 'h'].includes(k) ? v * 10 : v]));
  return planToDxf({ sheet: { w: result.problem.w * 10, h: result.problem.h * 10 },
    sheets: result.sheets.map(s => ({ ...s, defect: result.problem.defect ? mm(result.problem.defect) : null, placements: s.placements.map(mm) })) }, { title: 'o2io Mermer Kesim | finished contours; apply blade compensation in CAM' });
}

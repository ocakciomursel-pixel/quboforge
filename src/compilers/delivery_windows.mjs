// SPDX-License-Identifier: Apache-2.0
export function clockMinutes(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1440) return value;
  const s = String(value).trim().replace(',', '.');
  if (s === '0') return 0;
  if (/^\d{1,2}:\d{2}$/.test(s)) {
    const [h, m] = s.split(':').map(Number);
    if (h < 24 && m < 60) return h * 60 + m;
  }
  // Excel time cells are serial fractions of one day.
  if (/^0?\.\d+$/.test(s) && Number(s) < 1) return Math.min(1439, Math.round(Number(s) * 1440));
  throw new Error(`Teslimat saati geçersiz: ${s}; SS:DD kullanın.`);
}
export function deliveryFields(c) {
  const windowStart = clockMinutes(c.windowStart);
  const windowEnd = clockMinutes(c.windowEnd);
  const serviceMin = Number(c.serviceMin ?? 0);
  if (!Number.isFinite(serviceMin) || serviceMin < 0 || serviceMin > 480) throw new Error('Servis süresi 0–480 dk olmalı.');
  if (windowStart !== null && windowEnd !== null && windowStart > windowEnd) throw new Error('Teslimat penceresi aynı gün içinde olmalı; bitiş başlangıçtan önce olamaz.');
  return { windowStart, windowEnd, serviceMin };
}
export function scheduleRoute(inst, route) {
  let clock = inst.departureMin, previous = 0, waitingMin = 0, serviceMin = 0, lateMin = 0;
  const stops = [];
  for (const i of route) {
    const c = inst.customers[i];
    clock += inst.duration[previous * inst.m + i + 1];
    const arrivalMin = clock, waitMin = Math.max(0, (c.windowStart ?? 0) - clock);
    clock += waitMin;
    const late = Math.max(0, clock - (c.windowEnd ?? Infinity));
    stops.push({ index: i, arrivalMin, startMin: clock, waitMin, lateMin: late, serviceMin: c.serviceMin ?? 0 });
    waitingMin += waitMin; lateMin += late; serviceMin += c.serviceMin ?? 0;
    clock += c.serviceMin ?? 0;
    previous = i + 1;
  }
  if (route.length) clock += inst.duration[previous * inst.m];
  return { stops, waitingMin, serviceMin, lateMin, returnMin: clock, elapsedMin: clock - inst.departureMin };
}
export function improveWindows(inst, route) {
  const rank = r => { const s = scheduleRoute(inst, r); return s.lateMin * 1e8 + s.elapsedMin; };
  const early = route.slice().sort((a, b) => (inst.customers[a].windowEnd ?? Infinity) - (inst.customers[b].windowEnd ?? Infinity));
  let best = rank(early) < rank(route) ? early : route.slice();
  // Bounded relocation descent; also reduces waiting at early-window customers.
  for (let pass = 0; pass < 8; pass++) {
    let changed = false, score = rank(best);
    for (let a = 0; a < best.length; a++) for (let b = 0; b < best.length; b++) {
      const r = best.slice(), [item] = r.splice(a, 1); r.splice(b, 0, item);
      const v = rank(r);
      if (v + 1e-7 < score) { best = r; score = v; changed = true; }
    }
    if (!changed) break;
  }
  return best;
}

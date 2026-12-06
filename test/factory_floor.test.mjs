// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { clampDefectRectangle } from '../src/defect_geometry.mjs';
import { validateFactoryProfile, serializeFactoryProfile, parseFactoryProfile, createFactoryProfileStore, FACTORY_PROFILE_KEY, FACTORY_PROFILE_MAX_BYTES } from '../src/factory_profile.mjs';
import { solveCvrp, dispatchRows, formatDriverDispatch, driverDispatchWhatsAppUrl, googleMapsRouteUrls } from '../src/compilers/cvrp.mjs';
import { solveMarble, normaliseMarble } from '../src/compilers/marble.mjs';
import { slabSvg } from '../web/industrial.js';
import { fixtureDocument } from './helpers/dom-fixture.mjs';

const profile = () => ({ version: 1,
  marble: { preset: 'afyon', w: 280, h: 160, kerfMm: 5, trimMm: 20, price: 2400, veinLock: false,
    defect: { x: 120, y: 60, w: 20, h: 30 }, parts: [{ id: 'M1', label: 'Tezgah <özel>', w: 60, h: 40, qty: 2, veinLock: true }] },
  fleet: { preset: 'istanbul_osb', kind: 'geo', vehicles: 2, capacity: 60, customers: 24, seed: 2026,
    objective: 'cost', traffic: 'midday', departureClock: '07:45', fuel: 12, fuelPrice: 55, driverCost: 9, days: 300, fx: 45,
    depot: { label: 'Depo', lat: 40.88, lng: 29.37 }, stops: [
      { label: 'Birinci & Şantiye', lat: 40.9, lng: 29.4, demand: 10, windowStart: '08:00', windowEnd: '12:00', serviceMin: 5 },
      { label: 'İkinci', lat: 40.91, lng: 29.41, demand: 12, windowStart: '', windowEnd: '', serviceMin: 0 },
    ] },
});
const fast = { seed: 1, sb: { steps: 50, nTrajectories: 4 }, optimizeBy: 'cost' };
const dispatchResult = () => solveCvrp({ depot: { label: 'Merkez', lat: 40.8, lng: 29.3 }, departureClock: '08:00', vehicles: 1, capacity: 30,
  customers: [{ id: 1, label: 'Geç & Çelik', lat: 40.9, lng: 29.4, demand: 10, windowStart: '09:00', windowEnd: '10:00', serviceMin: 15 },
    { id: 2, label: 'Erken #2', lat: 41, lng: 29.5, demand: 10, windowStart: '08:00', windowEnd: '08:30', serviceMin: 5 }],
  distanceMatrix: [[0,10,20],[10,0,10],[20,10,0]], durationMatrix: [[0,10,20],[10,0,10],[20,10,0]],
}, fast);

test('driver dispatch: actual visit order, arrival ETA, delivery windows, waiting, service and elapsed totals', () => {
  const r = dispatchResult(), rows = dispatchRows(r), route = r.optimized.routes[0];
  const text = formatDriverDispatch(r, 0, { vehicleLabel: 'Kamyon 06 ABC' });
  assert.match(text, /o2io · Sefer emri · Kamyon 06 ABC/);
  assert.match(text, /Çıkış 08:00/);
  assert.ok(text.indexOf('1. Erken #2') < text.indexOf('2. Geç & Çelik'));
  assert.match(text, /ETA 08:20 · Pencere 08:00–08:30 · Servis 5 dk/);
  assert.match(text, /ETA 08:35 · Pencere 09:00–10:00 · Servis 15 dk · Teslimat 09:00 \(bekleme 25 dk\)/);
  assert.match(text, /Depoya dönüş: 09:25/);
  assert.match(text, /Toplam: 40 km \/ 85 dk/);
  assert.equal(rows.at(-1).cumMin, route.elapsedMin);
  for (const url of googleMapsRouteUrls(r.instance, route)) assert.ok(text.includes(url));
  const url = new URL(driverDispatchWhatsAppUrl(r, 0, { vehicleLabel: 'Kamyon 06 ABC' }));
  assert.equal(url.origin + url.pathname, 'https://wa.me/');
  assert.equal(url.searchParams.get('text'), text, 'all Turkish letters, &, #, newlines and map URLs round-trip');
  assert.throws(() => formatDriverDispatch(r, -1));
  assert.throws(() => formatDriverDispatch({ ...r, validation: { optimized: { ok: false } } }, 0));
});

test('driver dispatch: long routes retain every Maps segment and midnight ETAs include the next day', () => {
  const customers = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, label: `Durak ${i + 1}`, lat: 40.8 + i / 1000, lng: 29.3 + i / 1000, demand: 1, serviceMin: 0, windowStart: null, windowEnd: null }));
  const route = { indices: customers.map((_, i) => i), distance: 24, durationMin: 26, elapsedMin: 26, legs: Array.from({ length: 13 }, () => ({ km: 2, min: 2 })) };
  const r = { instance: { depot: { label: 'Depo', lat: 40.8, lng: 29.3 }, customers, departureClock: '23:58', departureMin: 1438 }, optimized: { routes: [route] } };
  const text = formatDriverDispatch(r, 0);
  assert.match(text, /Araç 1/);
  assert.match(text, /ETA 00:00 \(\+1 gün\)/);
  assert.match(text, /12\. Durak 12/);
  assert.equal(googleMapsRouteUrls(r.instance, route).length, 2);
  assert.match(text, /Bölüm 1\/2/); assert.match(text, /Bölüm 2\/2/);
  assert.equal((text.match(/https:\/\/www.google.com\/maps\/dir/g) || []).length, 2);
});

test('factory profile: lossless geo/grid serialization with explicit version and detached snapshots', () => {
  const p = profile(), parsed = parseFactoryProfile(serializeFactoryProfile(p));
  assert.deepEqual(parsed, p);
  parsed.marble.parts[0].w = 80; parsed.fleet.stops[0].label = 'Değişti';
  assert.equal(p.marble.parts[0].w, 60); assert.equal(p.fleet.stops[0].label, 'Birinci & Şantiye');
  const grid = profile(); Object.assign(grid.fleet, { kind: 'grid', preset: 'grid24', depot: null, stops: [] });
  assert.deepEqual(parseFactoryProfile(serializeFactoryProfile(grid)), grid);
});

test('factory profile: imported extras, photos, keys, cached roads and prototype keys never enter persisted data', () => {
  const p = profile(); p.apiKey = 'secret'; p.marble.photo = 'data:image/png;base64,AAAA'; p.fleet.road = { keyUsed: 'secret' }; p.fleet.stops[0].apiKey = 'secret';
  const json = serializeFactoryProfile(p);
  assert.ok(!/secret|data:image|apiKey|keyUsed|photo/.test(json));
  const malicious = JSON.parse(json.replace('"version": 1', '"version": 1, "__proto__": {"polluted": true}'));
  assert.ok(!Object.hasOwn(validateFactoryProfile(malicious), '__proto__'));
  assert.equal({}.polluted, undefined);
});

test('factory profile: malformed, oversized and incompatible inputs, nonfinite fields and invalid geometry/windows rejected', () => {
  assert.throws(() => parseFactoryProfile('{broken'));
  assert.throws(() => parseFactoryProfile(' '.repeat(FACTORY_PROFILE_MAX_BYTES + 1)));
  for (const mutate of [
    p => { p.version = 2; }, p => { p.marble = null; }, p => { p.marble.w = Infinity; }, p => { p.marble.w = '280'; },
    p => { p.marble.defect.x = 275; }, p => { p.marble.parts[0].qty = 1.5; }, p => { p.marble.parts[0].qty = 501; },
    p => { p.marble.parts.push({ ...p.marble.parts[0] }); }, p => { p.marble.veinLock = 'false'; },
    p => { p.marble.preset = 'unknown'; }, p => { p.fleet.vehicles = 6; }, p => { p.fleet.stops[0].lat = 91; },
    p => { p.fleet.stops[0].windowStart = '25:00'; }, p => { p.fleet.stops[0].windowStart = '13:00'; },
    p => { p.fleet.stops[0].serviceMin = -1; }, p => { p.fleet.stops = []; },
    p => { p.fleet.traffic = 'unknown'; }, p => { p.fleet.objective = 'unknown'; }, p => { p.fleet.departureClock = ''; },
    p => { p.fleet.kind = 'grid'; },
  ]) { const p = profile(); mutate(p); assert.throws(() => validateFactoryProfile(p)); }
});

test('factory profile: exact storage key, reload, absent/corrupt storage and latest-session quota fallback', () => {
  const values = new Map(), storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const store = createFactoryProfileStore(() => storage);
  assert.equal(store.load(), null);
  assert.deepEqual(store.save(profile()), { persisted: true });
  assert.ok(values.has('quboforge_factory_profile_v1'));
  assert.deepEqual(createFactoryProfileStore(() => storage).load(), profile());
  const blocked = createFactoryProfileStore(() => { throw new Error('SecurityError'); });
  assert.equal(blocked.load(), null);
  assert.deepEqual(blocked.save(profile()), { persisted: false }); assert.deepEqual(blocked.load(), profile());
  const quota = createFactoryProfileStore(() => ({ getItem: storage.getItem, setItem() { throw new Error('QuotaExceededError'); } }));
  const newer = profile(); newer.marble.price = 5000;
  assert.equal(quota.save(newer).persisted, false); assert.deepEqual(quota.load(), newer);
  values.set(FACTORY_PROFILE_KEY, '{broken');
  assert.throws(() => createFactoryProfileStore(() => storage).load());
});

test('interactive defect: reversed, outside, tiny, fractional and zero-size drags clamp to slab bounds', () => {
  const slab = { w: 280, h: 160 };
  assert.deepEqual(clampDefectRectangle({ x: 140, y: 90 }, { x: 120, y: 60 }, slab), { x: 120, y: 60, w: 20, h: 30 });
  assert.deepEqual(clampDefectRectangle({ x: -10, y: 170 }, { x: 300, y: -20 }, slab), { x: 0, y: 0, w: 280, h: 160 });
  assert.deepEqual(clampDefectRectangle({ x: 280, y: 160 }, { x: 280, y: 160 }, slab), { x: 279.9, y: 159.9, w: .1, h: .1 });
  assert.deepEqual(clampDefectRectangle({ x: 1.24, y: 2.26 }, { x: 1.25, y: 2.27 }, slab), { x: 1.2, y: 2.3, w: .1, h: .1 });
  for (let i = 1; i <= 500; i++) {
    const s = { w: 280 + i / 1000, h: 160 + i / 1000 };
    const d = clampDefectRectangle({ x: i * .37, y: i * .13 }, { x: 1000, y: 1000 }, s);
    assert.ok(d.x >= 0 && d.y >= 0 && d.w >= .1 && d.h >= .1 && d.x + d.w <= s.w + 1e-8 && d.y + d.h <= s.h + 1e-8);
    // A snapped edge must also pass the solver's decimal-coordinate validation.
    const edgeSlab = { w: 100 + i / 10, h: 160 };
    const edge = clampDefectRectangle({ x: edgeSlab.w * .413, y: 60 }, { x: 1000, y: 1000 }, edgeSlab);
    assert.doesNotThrow(() => normaliseMarble({ ...profile().marble, ...edgeSlab, defect: edge }));
  }
  assert.throws(() => clampDefectRectangle({ x: NaN, y: 0 }, { x: 0, y: 0 }, slab));
  assert.throws(() => clampDefectRectangle({ x: 0, y: 0 }, { x: Infinity, y: 0 }, slab));
  assert.throws(() => clampDefectRectangle({ x: 0, y: 0 }, { x: 1, y: 1 }, { w: 0, h: 1 }));
});

test('interactive defect: solved pieces retain blade clearance from the clamped drawn crack', () => {
  const defect = clampDefectRectangle({ x: 140, y: 90 }, { x: 120, y: 60 }, { w: 280, h: 160 });
  const r = solveMarble({ ...profile().marble, defect });
  for (const s of r.sheets) for (const a of s.placements) {
    assert.ok(a.x + a.w + r.problem.kerf <= defect.x || a.x >= defect.x + defect.w + r.problem.kerf || a.y + a.h + r.problem.kerf <= defect.y || a.y >= defect.y + defect.h + r.problem.kerf);
  }
});

test('slab photo: only inline image data is accepted, under pieces, and absent from printable slabs', () => {
  const r = solveMarble(profile().marble), data = 'data:image/png;base64,AAAA';
  const html = slabSvg(r, 0, true, data);
  assert.ok(html.includes(`href="${data}"`)); assert.match(html, /opacity="\.45"/);
  assert.ok(html.indexOf('<image') < html.indexOf('data-piece-info'));
  for (const url of ['https://external.invalid/photo.jpg', 'javascript:alert(1)', 'data:text/html;base64,AAAA', 'data:image/png;base64,AAAA" onload="x']) assert.ok(!slabSvg(r, 0, true, url).includes('<image'));
  assert.ok(!slabSvg(r, 0, false).includes('<image'));
});

async function studio({ blockedStorage = false } = {}) {
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
  const document = fixtureDocument(await read('web/studio/index.html')), timers = [], frames = new Map(), values = new Map(), readers = [], downloads = [];
  let frameId = 0;
  const context = vm.createContext({ document, console, TextDecoder, Blob, performance, Intl,
    URL: class extends URL { static createObjectURL(blob) { downloads.push(blob); return `blob:test-${downloads.length}`; } static revokeObjectURL() {} },
    location: { protocol: 'file:', hash: '' }, history: { replaceState() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#888' }),
    localStorage: { getItem: k => { if (blockedStorage) throw new Error('SecurityError'); return values.get(k) ?? null; }, setItem(k, v) { if (blockedStorage) throw new Error('SecurityError'); values.set(k, v); } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, navigator: {},
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    requestAnimationFrame: fn => { frames.set(++frameId, fn); return frameId; }, cancelAnimationFrame: id => frames.delete(id),
    FileReader: class { constructor() { readers.push(this); } readAsDataURL(file) { this.file = file; } },
  });
  context.window = context; context.matchMedia = () => ({ matches: true }); context.addEventListener = () => {};
  vm.runInContext(await read('web/bench-data.js'), context);
  vm.runInContext(await read('web/quboforge.bundle.js'), context, { timeout: 20000 });
  const flush = async () => { let n = 0; while (timers.length && n++ < 50) await timers.shift()(); };
  return { document, $: id => document.getElementById(id), values, readers, downloads, flush,
    frame: () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn()); } };
}

test('studio factory profile: save/load/import restore both modules, stops, per-piece locks and custom departure; invalid import is atomic', async () => {
  const { $, values, flush } = await studio();
  $('fleetDeparture').value = '07:45'; await $('fleetDeparture').fire('change'); await flush();
  assert.equal($('fleetDeparture').value, '07:45', 'rendering must not reset a custom departure');
  await $('factoryProfileSave').fire('click');
  const saved = parseFactoryProfile(values.get(FACTORY_PROFILE_KEY));
  assert.equal(saved.fleet.departureClock, '07:45');
  $('marbleW').value = '500'; await $('marbleForm').fire('input');
  await $('factoryProfileLoad').fire('click');
  assert.equal($('marbleW').value, '280'); assert.equal($('fleetDeparture').value, '07:45');
  assert.equal($('marbleError').hidden, true); assert.equal($('cvrpError').hidden, true);
  assert.ok($('cvrpDrivers').querySelectorAll('.whatsapp-dispatch').length > 0);
  const imported = profile(); imported.marble.w = 300;
  await $('factoryProfileImport').fire('change', { target: { files: [{ size: 1000, text: async () => serializeFactoryProfile(imported) }] } });
  assert.equal($('marbleW').value, '300'); assert.equal($('fleetDeparture').value, '07:45');
  assert.equal($('marbleParts').querySelectorAll('[data-part="veinLock"]')[0].checked, true);
  assert.equal($('cvrpStops').querySelectorAll('[data-stop]').length, 2);
  await $('factoryProfileSave').fire('click');
  assert.deepEqual(parseFactoryProfile(values.get(FACTORY_PROFILE_KEY)), imported);
  const invalid = profile(); invalid.fleet.vehicles = 99; invalid.marble.w = 900;
  await $('factoryProfileImport').fire('change', { target: { files: [{ size: 1000, text: async () => JSON.stringify(invalid) }] } });
  assert.equal($('marbleW').value, '300'); assert.match($('factoryProfileStatus').textContent, /içe aktarılamadı/);
  const service = $('cvrpStops').querySelector('[data-window-field="serviceMin"]');
  service.value = '6'; await $('cvrpStops').fire('input', { target: service });
  assert.equal($('cvrpDrivers').querySelectorAll('.whatsapp-dispatch').length, 0, 'dirty plans cannot be sent to a driver');
});

test('studio factory profile: unavailable storage still saves/loads in session and exports current JSON independently', async () => {
  const { $, downloads } = await studio({ blockedStorage: true });
  await $('factoryProfileLoad').fire('click'); assert.match($('factoryProfileStatus').textContent, /Kayıtlı profil yok/);
  await $('factoryProfileSave').fire('click'); assert.match($('factoryProfileStatus').textContent, /bu oturumda/);
  $('marblePrice').value = '1';
  await $('factoryProfileExport').fire('click');
  assert.equal(parseFactoryProfile(await downloads[0].text()).marble.price, 1);
  assert.match($('factoryProfileStatus').textContent, /dışa aktarıldı/);
  await $('factoryProfileLoad').fire('click'); assert.equal($('marblePrice').value, '2400');
});

test('studio slab: mouse/touch pointers synchronize inputs while dragging, retain capture across solves, recover from unplaceable cracks', async () => {
  const { $, frame } = await studio(), layout = $('marbleLayout');
  let captured = null;
  layout.setPointerCapture = id => { captured = id; }; layout.hasPointerCapture = id => captured === id; layout.releasePointerCapture = () => { captured = null; };
  const start = async (pointerType, x, y) => {
    const svg = layout.querySelector('svg');
    svg.getScreenCTM = () => ({ inverse: () => ({}) });
    // Model a scaled/translated SVG: pointer coordinates must use the inverse CTM.
    svg.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform() { return { x: (this.x - 10) / 2, y: (this.y - 20) / 2 }; } });
    await layout.fire('pointerdown', { target: svg, pointerType, pointerId: 1, button: 0, clientX: x, clientY: y });
  };
  await start('mouse', 250, 140);
  await layout.fire('pointermove', { pointerId: 1, clientX: 290, clientY: 200 });
  assert.equal($('defectX').value, '120'); assert.equal($('defectY').value, '60');
  assert.equal($('defectW').value, '20'); assert.equal($('defectH').value, '30');
  assert.equal($('marbleDefect').checked, true); assert.equal($('marbleDefectFields').hidden, false);
  assert.equal($('marbleDxf').disabled, true);
  frame(); assert.equal($('marbleError').hidden, true); assert.equal(captured, 1); assert.equal($('marbleDxf').disabled, false);
  await layout.fire('pointerup', { type: 'pointerup', pointerId: 1, clientX: 290, clientY: 200 }); assert.equal(captured, null);
  await start('touch', 10, 20);
  await layout.fire('pointermove', { pointerId: 1, clientX: 1000, clientY: 1000 }); frame();
  assert.equal($('defectW').value, '280'); assert.equal($('defectH').value, '160');
  assert.equal($('marbleError').hidden, false); assert.equal($('marbleDxf').disabled, true);
  assert.equal(layout.querySelectorAll('svg').length, 1, 'failed nesting retains an editable slab');
  await layout.fire('pointercancel', { type: 'pointercancel', pointerId: 1 });
  await start('touch', 10, 20);
  await layout.fire('pointerup', { type: 'pointerup', pointerId: 1, clientX: 30, clientY: 40 });
  assert.equal($('marbleError').hidden, true); assert.equal($('marbleDxf').disabled, false);
});

test('studio slab photo: FileReader data stays local, removal defeats pending reads and profile excludes image data', async () => {
  const { $, readers, values } = await studio();
  const upload = async type => $('marblePhoto').fire('change', { target: { files: [{ type, size: 100 }] } });
  await upload('text/html'); assert.equal(readers.length, 0);
  await upload('image/png'); const first = readers[0]; first.result = 'data:image/png;base64,AAAA'; first.onload();
  assert.match($('marbleLayout').innerHTML, /<image href="data:image\/png;base64,AAAA"/);
  await $('factoryProfileSave').fire('click'); assert.ok(!values.get(FACTORY_PROFILE_KEY).includes('data:image'));
  await upload('image/jpeg'); const late = readers[1];
  await $('marblePhotoClear').fire('click'); late.result = 'data:image/jpeg;base64,AAAA'; late.onload();
  assert.ok(!$('marbleLayout').innerHTML.includes('<image')); assert.equal($('marblePhotoClear').disabled, true);
  assert.equal($('marblePhoto').value, '');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as vr from '../src/compilers/cvrp.mjs';
import { parseStopsText } from '../src/exporters/csv.mjs';
import { clockMinutes } from '../src/compilers/delivery_windows.mjs';
import { start } from '../server.mjs';
const FAST = { seed: 1, sb: { steps: 80, nTrajectories: 6 } };
test('industrial opening: true positive distance, driving minutes AND total TL ROI on the exact browser defaults', () => {
  const o = vr.INDUSTRIAL_ROUTING_DEFAULTS;
  const r = vr.solveCvrp(vr.cvrpPresetInstance(o.preset), o);
  assert.equal(r.instance.optimizeBy, 'cost');
  assert.equal(r.instance.source, 'estimate');
  assert.ok(r.validation.baseline.ok && r.validation.optimized.ok);
  assert.ok(r.baseline.distance > r.optimized.distance, 'km must strictly decrease');
  assert.ok(r.baseline.durationMin > r.optimized.durationMin, 'minutes must strictly decrease');
  assert.ok(r.baseline.estimatedCostTl > r.optimized.estimatedCostTl, 'TL must strictly decrease');
  assert.equal(r.savedKm, r.baseline.distance - r.optimized.distance);
  assert.equal(r.savedMinutes, r.baseline.durationMin - r.optimized.durationMin);
  assert.equal(r.savedTl, r.baseline.estimatedCostTl - r.optimized.estimatedCostTl);
  assert.ok(r.savedKm > 1 && r.savedMinutes > 1 && r.savedTl > 1);
});
const windowInput = () => ({ depot: { x: 0, y: 0 }, departureClock: '08:00',
  customers: [{ id: 1, x: 1, y: 0, demand: 10, windowStart: '09:00', windowEnd: '10:00', serviceMin: 15 }, { id: 2, x: 2, y: 0, demand: 10, windowStart: '08:00', windowEnd: '08:30', serviceMin: 5 }],
  vehicles: 1, capacity: 20, distanceMatrix: [[0,10,20],[10,0,10],[20,10,0]], durationMatrix: [[0,10,20],[10,0,10],[20,10,0]] });
test('fleet windows: deadlines reorder stops, waiting/service count in TL, schedules and exports agree', () => {
  const r = vr.solveCvrp(windowInput(), { ...FAST, optimizeBy: 'cost' });
  assert.ok(r.validation.optimized.ok, r.validation.optimized.errors.join('; '));
  const route = r.optimized.routes[0];
  assert.deepEqual(route.stops, [2, 1]);
  assert.equal(route.schedule.stops[0].arrivalMin, 500);
  assert.equal(route.schedule.stops[1].startMin, 540);
  assert.equal(route.schedule.waitingMin, 25);
  assert.equal(route.schedule.serviceMin, 20);
  assert.equal(route.elapsedMin, 85);
  assert.equal(route.estimatedCostTl, route.fuelKm * 18.5 + route.elapsedMin * 9);
  const rows = vr.dispatchRows(r);
  assert.equal(rows[1].startMin, 540);
  assert.equal(rows.at(-1).startMin, 565);
  assert.match(vr.dispatchCsv(r), /Pencere bitişi/);
});
test('fleet windows: impossible deadlines and too few vehicles report invalid; all stops still accounted for', () => {
  const impossible = windowInput(); impossible.customers[1].windowEnd = '08:01';
  const r = vr.solveCvrp(impossible, FAST);
  assert.equal(r.validation.optimized.ok, false);
  assert.ok(r.validation.optimized.windowViolations > 0);
  const full = windowInput(); full.capacity = 10;
  const extra = vr.solveCvrp(full, FAST);
  assert.equal(extra.validation.optimized.ok, false);
  assert.equal(extra.validation.optimized.missing, 0);
  assert.match(extra.validation.optimized.errors.join(' '), /fleet size/);
});
test('fleet: 1–5 vehicles, capacity and traffic fuel model behave consistently', () => {
  const input = vr.cvrpPresetInstance('istanbul_osb');
  for (const vehicles of [1, 2, 3, 4, 5]) {
    const r = vr.solveCvrp({ ...input, vehicles, capacity: 1000 }, { ...FAST, optimizeBy: 'cost', trafficProfile: 'midday', trafficFuel: true });
    assert.ok(r.validation.optimized.ok);
    assert.ok(r.optimized.vehiclesUsed <= vehicles);
    assert.ok(r.optimized.routes.every(r => r.load <= 1000));
  }
  const free = vr.solveCvrp(input, { ...FAST, trafficFuel: true, trafficProfile: 'free_flow' });
  const rush = vr.solveCvrp(input, { ...FAST, trafficFuel: true, trafficProfile: 'morning_rush' });
  assert.ok(rush.optimized.durationMin > free.optimized.durationMin);
  assert.ok(rush.optimized.fuelKm > free.optimized.fuelKm);
  assert.ok(rush.optimized.estimatedCostTl > free.optimized.estimatedCostTl);
});
test('fleet imports: windows, empty cells, Excel times and invalid windows are validated', () => {
  const parsed = parseStopsText('Ad;Enlem;Boylam;kg;Başlangıç;Bitiş;Servis\nA;40,8;29,4;12;08:00;10:00;5\nB;40,9;29,5;15;;0,75;10\nBozuk;40;29;1;20:00;10:00;5');
  assert.equal(parsed.stops.length, 2);
  assert.equal(parsed.stops[0].windowStart, '08:00');
  assert.equal(parsed.errors.length, 1);
  assert.equal(clockMinutes('.75'), 1080);
  assert.throws(() => clockMinutes('25:00'));
});
test('HTTP: server starts, home/studio and local assets return 200; hardware endpoint exactly matches evidence JSON', async () => {
  const { server, url } = await start(0, '127.0.0.1', { workers: 0 });
  try {
    for (const route of ['/', '/studio/']) {
      const response = await fetch(url + route);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.match(html, /v5\.1/);
      assert.ok(!/<script[^>]+src="https?:/.test(html));
      for (const [, src] of html.matchAll(/<script[^>]+src="([^"]+)"/g)) assert.equal((await fetch(new URL(src, url + route))).status, 200, src);
    }
    const response = await fetch(url + '/api/hardware-validation');
    assert.equal(response.status, 200);
    const actual = await response.json();
    const expected = JSON.parse(await readFile(new URL('../benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json', import.meta.url), 'utf8'));
    const { utilityScaleAndZne, ...original } = actual;
    assert.deepEqual(original, expected);
    assert.deepEqual(utilityScaleAndZne, JSON.parse(await readFile(new URL('../benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json', import.meta.url), 'utf8')));
    assert.equal(actual.job_id, 'dcacc306hquc73a7a3ag');
    assert.equal(actual.backend_qubits, 156);
    assert.equal(actual.shots_per_circuit * actual.circuit_stats.length, 20480);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('studio: single header and isolated workspaces, every module and import entry remains accessible', async () => {
  const html = await readFile(new URL('../web/studio/index.html', import.meta.url), 'utf8');
  assert.equal((html.match(/<header class="top">/g) || []).length, 1);
  assert.equal((html.match(/<nav class="sitebar"/g) || []).length, 0);
  assert.match(html, /data-workspace="business"/);
  for (const id of ['marble', 'cvrp', 'cut', 'industry', 'lab', 'noise', 'hardware', 'grant']) assert.match(html, new RegExp(`id="p-${id}"`));
  const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /INDUSTRIAL_ROUTING_DEFAULTS\.optimizeBy/);
  assert.match(app, /INDUSTRIAL_ROUTING_DEFAULTS\.trafficProfile/);
});

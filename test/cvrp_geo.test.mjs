// SPDX-License-Identifier: Apache-2.0
// v0.3.0 CVRP on real maps: lat/lng (haversine), explicit (asymmetric) road
// matrices, duration matrices, Turkish recipes, Google Maps links, dispatch CSV.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const vr = qf.cvrp;
const FAST = { seed: 1, sb: { steps: 200, nTrajectories: 12 } };

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('cvrp geo: haversine distance and lat/lng instances', () => {
  const istanbul = { lat: 41.0082, lng: 28.9784 };
  const ankara = { lat: 39.9334, lng: 32.8597 };
  const d = vr.haversineKm(istanbul, ankara);
  assert.ok(d > 345 && d < 355, `Istanbul - Ankara great circle ${d} km`);
  assert.equal(vr.haversineKm(istanbul, istanbul), 0);
  const input = {
    depot: { lat: 40.8846, lng: 29.3726, label: 'Tuzla' },
    customers: [
      { lat: 40.818, lng: 29.462, demand: 5 },
      { latitude: 41.07, longitude: 28.8, demand: 7, label: 'İkitelli' },
      { lat: 41.0, lon: 28.64, demand: 4 },
    ],
    vehicles: 2,
    capacity: 10,
  };
  const inst = vr.normaliseInstance(input);
  assert.equal(inst.metric, 'haversine');
  assert.equal(inst.geo, true);
  assert.equal(inst.symmetric, true);
  assert.equal(inst.customers[1].label, 'İkitelli');
  assert.ok(Math.abs(inst.dist[1] - vr.haversineKm(input.depot, input.customers[0])) < 1e-9);
  const road = vr.normaliseInstance({ ...input, roadFactor: vr.TR_ROAD_FACTOR });
  assert.ok(Math.abs(road.dist[1] - 1.28 * inst.dist[1]) < 1e-9);
  // Plane coordinates for drawing are derived around the depot (km east / north).
  assert.equal(inst.depot.x, 0);
  assert.ok(inst.customers[0].x > 0 && inst.customers[0].y < 0);
  assert.throws(() => vr.normaliseInstance({ ...input, customers: [{ lat: 95, lng: 29, demand: 1 }] }));
});

test('cvrp geo: a symmetric distanceMatrix reproduces the plane solution exactly', () => {
  const plane = vr.randomCvrpInstance({ customers: 14, vehicles: 3, seed: 11 });
  const pts = [plane.depot, ...plane.customers];
  const matrix = pts.map((a) => pts.map((b) => Math.hypot(a.x - b.x, a.y - b.y)));
  const a = vr.solveCvrp(plane, FAST);
  const b = vr.solveCvrp({ ...plane, distanceMatrix: matrix }, FAST);
  assert.equal(b.instance.metric, 'matrix');
  assert.equal(b.instance.symmetric, true);
  assert.equal(b.optimized.distance, a.optimized.distance);
  assert.equal(b.baseline.distance, a.baseline.distance);
  assert.deepEqual(b.optimized.routes.map((r) => r.indices), a.optimized.routes.map((r) => r.indices));
});

test('cvrp geo: 2-opt follows the direction of travel on an asymmetric matrix', () => {
  // 0 -> 1 -> 2 -> 0 costs 3, the reverse tour costs 30 (one-way streets).
  const D = [
    [0, 1, 10],
    [10, 0, 1],
    [1, 10, 0],
  ];
  const inst = vr.normaliseInstance({ depot: {}, customers: [{ demand: 1 }, { demand: 1 }], vehicles: 1, capacity: 5, distanceMatrix: D });
  assert.equal(inst.symmetric, false);
  assert.equal(vr.routeLength(inst, [1, 0]), 30);
  const better = vr.twoOpt(inst, [1, 0]);
  assert.deepEqual(better, [0, 1]);
  assert.equal(vr.routeLength(inst, better), 3);
});

test('cvrp geo: 2-opt never lengthens a route on random asymmetric matrices', () => {
  const rnd = seeded(2026);
  for (let trial = 0; trial < 60; trial++) {
    const m = 3 + Math.floor(rnd() * 9);
    const D = [];
    for (let a = 0; a < m; a++) {
      const row = [];
      for (let b = 0; b < m; b++) row.push(a === b ? 0 : Math.round((1 + rnd() * 99) * 10) / 10);
      D.push(row);
    }
    const customers = Array.from({ length: m - 1 }, () => ({ demand: 1 }));
    const inst = vr.normaliseInstance({ depot: {}, customers, vehicles: 1, capacity: m, distanceMatrix: D });
    const route = customers.map((_, i) => i).sort(() => rnd() - 0.5);
    const out = vr.twoOpt(inst, route);
    assert.deepEqual([...out].sort((x, y) => x - y), customers.map((_, i) => i), 'same customers');
    assert.ok(vr.routeLength(inst, out) <= vr.routeLength(inst, route) + 1e-9, `trial ${trial}`);
  }
});

test('cvrp geo: asymmetric road and duration matrices flow through the whole solve', () => {
  const preset = vr.cvrpPresetInstance('istanbul_osb');
  const m = preset.customers.length + 1;
  // Make crossings towards the Asian side 25 % longer than the way back.
  const km = preset.distanceMatrix.map((row, a) => row.map((v, b) => (a !== b && b % 3 === 0 ? v * 1.25 : v)));
  const result = vr.solveCvrp({ ...preset, distanceMatrix: km }, FAST);
  assert.equal(result.instance.symmetric, false);
  assert.equal(result.instance.hasDurations, true);
  assert.equal(result.validation.optimized.ok, true, result.validation.optimized.errors.join('; '));
  assert.equal(result.validation.baseline.ok, true);
  for (const r of result.optimized.routes) {
    const nodes = [0, ...r.indices.map((i) => i + 1), 0];
    let d = 0;
    let t = 0;
    for (let k = 1; k < nodes.length; k++) {
      d += km[nodes[k - 1]][nodes[k]];
      t += preset.durationMatrix[nodes[k - 1]][nodes[k]];
    }
    assert.ok(Math.abs(r.distance - d) < 1e-9, 'distance follows the direction of travel');
    assert.ok(Math.abs(r.durationMin - t) < 1e-9, 'duration follows the direction of travel');
    assert.equal(r.legs.length, r.indices.length + 1);
  }
  assert.ok(Math.abs(result.optimized.durationMin - result.optimized.routes.reduce((a, r) => a + r.durationMin, 0)) < 1e-9);
  assert.equal(km.length, m);
  assert.throws(() => vr.solveCvrp({ ...preset, distanceMatrix: km.slice(1) }), /distanceMatrix/);
  assert.throws(() => vr.solveCvrp({ ...preset, distanceMatrix: km.map((row) => row.map((v) => -v)) }), /non-negative/);
});

test('cvrp geo: the three Turkish recipes are real-map instances with an honest estimate table', () => {
  assert.deepEqual(vr.CVRP_PRESET_ORDER, ['istanbul_osb', 'ankara_ostim', 'izmir_ege', 'munich_de', 'london_uk', 'newyork_us', 'paris_fr', 'rotterdam_nl', 'tokyo_jp', 'dubai_ae', 'grid24']);
  const counts = { istanbul_osb: 18, ankara_ostim: 14, izmir_ege: 14 };
  for (const [key, n] of Object.entries(counts)) {
    const preset = vr.CVRP_PRESETS[key];
    assert.equal(preset.stops.length, n, key);
    for (const p of [preset.depot, ...preset.stops]) {
      assert.ok(p.lat > 35.8 && p.lat < 42.2 && p.lng > 25.6 && p.lng < 44.9, `${key} ${p.label} lies in Turkey`);
    }
    const inst = vr.cvrpPresetInstance(key);
    assert.equal(inst.distanceMatrix.length, n + 1);
    assert.equal(inst.source, preset.roadTable ? preset.roadTable.provider || 'embedded' : 'estimate');
    const total = preset.stops.reduce((a, s) => a + s.demand, 0);
    assert.ok(total <= preset.vehicles * preset.capacity, `${key}: fleet capacity covers the demand`);
    const result = vr.solveCvrp(inst, FAST);
    assert.equal(result.validation.optimized.ok, true, key);
    assert.equal(result.validation.baseline.ok, true, key);
    assert.equal(result.instance.geo, true, key);
  }
  const est = vr.estimateRoadMatrix([vr.CVRP_PRESETS.istanbul_osb.depot, vr.CVRP_PRESETS.istanbul_osb.stops[0]]);
  assert.ok(Math.abs(est.km[0][1] - Math.round(vr.haversineKm(vr.CVRP_PRESETS.istanbul_osb.depot, vr.CVRP_PRESETS.istanbul_osb.stops[0]) * 1.28 * 1000) / 1000) < 1e-9);
  assert.ok(Math.abs(est.min[0][1] - (60 * est.km[0][1]) / vr.ESTIMATE_SPEED_KMH) < 0.01);
  assert.equal(vr.cvrpPresetInstance('grid24').customers.length, 24);
});

test('cvrp geo: Google Maps driving links, split into legs of at most 9 waypoints', () => {
  const depot = { lat: 40.8846, lng: 29.3726 };
  const customers = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, lat: 40.9 + i / 100, lng: 29.1 + i / 100, demand: 1 }));
  const instance = { depot, customers };
  const short = vr.googleMapsRouteUrls(instance, { indices: [0, 1, 2] });
  assert.equal(short.length, 1);
  assert.equal(
    short[0],
    'https://www.google.com/maps/dir/?api=1&origin=40.884600,29.372600&destination=40.884600,29.372600&waypoints=40.900000,29.100000%7C40.910000,29.110000%7C40.920000,29.120000&travelmode=driving',
  );
  assert.equal(vr.googleMapsRouteUrl(instance, [0, 1, 2]), short[0]);
  const long = vr.googleMapsRouteUrls(instance, customers.map((_, i) => i));
  assert.equal(long.length, 2);
  const params = (u) => new URL(u).searchParams;
  assert.equal(params(long[0]).get('waypoints').split('|').length, 9);
  assert.equal(params(long[0]).get('destination'), '40.990000,29.190000', 'leg 1 ends at the 10th stop');
  assert.equal(params(long[1]).get('origin'), '40.990000,29.190000', 'leg 2 starts there');
  assert.equal(params(long[1]).get('destination'), '40.884600,29.372600', 'and returns to the depot');
  assert.equal(params(long[1]).get('waypoints').split('|').length, 2);
  for (const u of long) assert.equal(params(u).get('travelmode'), 'driving');
  assert.throws(() => vr.googleMapsRouteUrls({ depot: { x: 0, y: 0 }, customers: [{ x: 1, y: 1 }] }, [0]));
});

test('cvrp geo: dispatch rows and CSV (Turkish Excel and English)', () => {
  const result = vr.solveCvrp(vr.cvrpPresetInstance('ankara_ostim'), FAST);
  const rows = vr.dispatchRows(result);
  const stops = result.optimized.routes.reduce((a, r) => a + r.indices.length, 0);
  assert.equal(rows.length, stops + result.optimized.routes.length, 'one row per stop plus the return to the depot');
  for (const [v, route] of result.optimized.routes.entries()) {
    const own = rows.filter((r) => r.vehicle === v + 1);
    const back = own[own.length - 1];
    assert.equal(back.stopId, 0);
    assert.equal(back.load, route.load);
    assert.ok(Math.abs(back.cumKm - route.distance) < 1e-6);
    assert.ok(Math.abs(back.cumMin - route.durationMin) < 1e-6);
  }
  const tr = vr.dispatchCsv(result, { lang: 'tr' }).trim().split('\r\n');
  assert.equal(tr[0], 'Araç;Sıra;Durak No;Durak;Enlem;Boylam;Talep;Kümülatif Yük;Bacak km;Kümülatif km;Bacak dk;Kümülatif dk');
  assert.equal(tr.length, rows.length + 1);
  assert.match(tr[1], /^1;1;\d+;[^;]+;\d+,\d{6};\d+,\d{6};\d+;\d+;\d+,\d{2};\d+,\d{2};\d+,\d;\d+,\d$/);
  const en = vr.dispatchCsv(result, { lang: 'en' }).trim().split('\r\n');
  assert.match(en[1], /^1,1,\d+,[^,]+,\d+\.\d{6},\d+\.\d{6},/);
});

test('cvrp geo: offline gazetteer search folds Turkish letters', () => {
  assert.equal(vr.foldTr('İKİTELLİ  Başakşehir'), 'ikitelli basaksehir');
  const hit = vr.searchGazetteer('ikitelli osb');
  assert.ok(hit.length >= 1);
  assert.match(hit[0].label, /İkitelli OSB/);
  assert.equal(hit[0].provider, 'local');
  assert.ok(vr.searchGazetteer('Gebze Plastikçiler OSB')[0].label.startsWith('Gebze Plastikçiler OSB'));
  assert.deepEqual(vr.searchGazetteer('x'), []);
});

// SPDX-License-Identifier: Apache-2.0
// v0.3.1 traffic-aware fleet routing: time-of-day profiles, directed corridor
// asymmetry (Bosphorus, OSTİM / Eskişehir Yolu, Kemalpaşa, Altınyol), the
// optimizeBy objectives 'distance' | 'duration' | 'cost', the reported totals and
// the /api/route-matrix traffic layer (Google TRAFFIC_AWARE_OPTIMAL and the
// corridor model). Every expectation is deterministic.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';
import { start } from '../server.mjs';

const vr = qf.cvrp;
const FAST = { seed: 1, sb: { steps: 200, nTrajectories: 12 } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const EUROPE = { lat: 41.067, lng: 28.997 }; // Mecidiyeköy
const ASIA = { lat: 40.992, lng: 29.124 }; // Ataşehir

test('traffic: profiles, objectives and validation', () => {
  assert.deepEqual(vr.TRAFFIC_PROFILE_ORDER, ['free_flow', 'morning_rush', 'midday', 'evening_rush', 'night']);
  assert.deepEqual(vr.OPTIMIZE_BY, ['distance', 'duration', 'cost']);
  assert.equal(vr.DEFAULT_FUEL_COST_PER_KM, 18.5);
  assert.equal(vr.DEFAULT_DRIVER_COST_PER_MIN, 9.0);
  assert.equal(vr.TRAFFIC_PROFILES.morning_rush.clock, '08:30');
  assert.equal(vr.TRAFFIC_PROFILES.midday.clock, '13:00');
  assert.equal(vr.TRAFFIC_PROFILES.evening_rush.clock, '18:00');
  assert.equal(vr.TRAFFIC_PROFILES.night.clock, '23:00');
  assert.equal(vr.readTrafficProfile(undefined), 'free_flow');
  assert.equal(vr.readOptimizeBy(''), 'distance');
  assert.throws(() => vr.readTrafficProfile('rush'), /trafficProfile/);
  assert.throws(() => vr.readOptimizeBy('time'), /optimizeBy/);
  assert.equal(qf.traffic.applyTrafficProfile, vr.applyTrafficProfile, 'the traffic module is also exported on its own');
});

test('traffic: the Bosphorus is jammed towards Europe at 08:30 and towards Anatolia at 18:00', () => {
  const corridor = vr.TRAFFIC_CORRIDORS.find((c) => c.key === 'istanbul_bosphorus');
  assert.equal(corridor.side(EUROPE), 'A');
  assert.equal(corridor.side(ASIA), 'B');
  assert.equal(corridor.side({ lat: 41.043, lng: 29.007 }), 'A', 'Beşiktaş is European');
  assert.equal(corridor.side({ lat: 41.026, lng: 29.015 }), 'B', 'Üsküdar is Asian');
  const free = [
    [0, 30],
    [30, 0],
  ];
  const pts = [EUROPE, ASIA];
  const morning = vr.applyTrafficProfile(free, pts, 'morning_rush');
  const evening = vr.applyTrafficProfile(free, pts, 'evening_rush');
  const flow = vr.applyTrafficProfile(free, pts, 'free_flow');
  const night = vr.applyTrafficProfile(free, pts, 'night');
  assert.equal(morning.source, 'corridor-model');
  assert.equal(morning.corridorLegs, 2);
  // [0][1] = Europe -> Asia, [1][0] = Asia -> Europe.
  assert.ok(morning.durationMatrix[1][0] > morning.durationMatrix[0][1], 'morning: Anatolia -> Europe is slower');
  assert.ok(evening.durationMatrix[0][1] > evening.durationMatrix[1][0], 'evening: Europe -> Anatolia is slower');
  assert.ok(near(morning.durationMatrix[1][0], 30 * 2.45));
  assert.ok(near(morning.durationMatrix[0][1], 30 * 1.55));
  assert.ok(near(evening.durationMatrix[0][1], 30 * 2.55));
  assert.deepEqual(flow.durationMatrix, free, 'free flow changes nothing');
  assert.ok(night.durationMatrix[0][1] < 30 && night.durationMatrix[1][0] < 30, 'night is faster than free flow');
  assert.equal(morning.durationMatrix[0][0], 0);
  assert.equal(vr.legTrafficFactor(EUROPE, ASIA, 'midday').factor, vr.legTrafficFactor(ASIA, EUROPE, 'midday').factor, 'midday is symmetric');
  // Same side: the urban profile factor, no corridor.
  const sameSide = vr.legTrafficFactor(EUROPE, { lat: 41.07, lng: 28.8 }, 'morning_rush');
  assert.equal(sameSide.corridor, null);
  assert.equal(sameSide.factor, vr.TRAFFIC_PROFILES.morning_rush.urban);
  // Between two cities: the intercity factor.
  assert.equal(vr.legTrafficFactor(EUROPE, { lat: 39.92, lng: 32.854 }, 'evening_rush').factor, vr.TRAFFIC_PROFILES.evening_rush.intercity);
  // Flat Float64Array in, flat out.
  const flat = vr.applyTrafficProfile(Float64Array.from([0, 30, 30, 0]), pts, 'morning_rush').durationMatrix;
  assert.ok(ArrayBuffer.isView(flat));
  assert.ok(near(flat[2], 30 * 2.45));
});

test('traffic: Ankara OSTİM / Eskişehir Yolu and İzmir Kemalpaşa / Altınyol are directed too', () => {
  const ostim = { lat: 39.97, lng: 32.745 };
  const kizilay = { lat: 39.92, lng: 32.854 };
  const m = vr.legTrafficFactor(kizilay, ostim, 'morning_rush');
  assert.equal(m.corridor, 'ankara_ostim_eskisehir');
  assert.ok(m.factor > vr.legTrafficFactor(ostim, kizilay, 'morning_rush').factor);
  assert.ok(vr.legTrafficFactor(ostim, kizilay, 'evening_rush').factor > vr.legTrafficFactor(kizilay, ostim, 'evening_rush').factor);
  const kemalpasa = { lat: 38.452, lng: 27.356 };
  const konak = { lat: 38.418, lng: 27.129 };
  assert.ok(vr.legTrafficFactor(konak, kemalpasa, 'morning_rush').factor > vr.legTrafficFactor(kemalpasa, konak, 'morning_rush').factor);
  assert.ok(vr.legTrafficFactor(kemalpasa, konak, 'evening_rush').factor > vr.legTrafficFactor(konak, kemalpasa, 'evening_rush').factor);
  const karsiyaka = { lat: 38.46, lng: 27.11 };
  const alsancak = { lat: 38.438, lng: 27.142 };
  const toCentre = vr.legTrafficFactor(karsiyaka, alsancak, 'morning_rush');
  assert.equal(toCentre.corridor, 'izmir_altinyol');
  assert.ok(toCentre.factor > vr.legTrafficFactor(alsancak, karsiyaka, 'morning_rush').factor);
  assert.ok(vr.legTrafficFactor(alsancak, karsiyaka, 'evening_rush').factor > vr.legTrafficFactor(karsiyaka, alsancak, 'evening_rush').factor);
});

test('traffic: departure times are the next 08:30 / 13:00 / 18:00 / 23:00 in Türkiye (UTC+3)', () => {
  const at = (h, min = 0) => Date.UTC(2026, 11, 2, h, min);
  assert.equal(vr.departureTimeFor('free_flow', at(4)), null);
  assert.equal(vr.departureTimeFor('morning_rush', at(4)), '2026-12-02T05:30:00.000Z');
  assert.equal(vr.departureTimeFor('morning_rush', at(6)), '2026-12-03T05:30:00.000Z', 'already past: tomorrow');
  assert.equal(vr.departureTimeFor('evening_rush', at(4)), '2026-12-02T15:00:00.000Z');
  assert.equal(vr.departureTimeFor('night', at(21)), '2026-12-03T20:00:00.000Z');
  assert.ok(Date.parse(vr.departureTimeFor('midday')) > Date.now());
});

// Depot 0 and two customers. 0 -> 1 -> 2 -> 0 is the shortest tour (25 km) but its
// last leg crosses a jammed bridge (90 min); 0 -> 2 -> 1 -> 0 is 4 km longer and
// 28 minutes faster.
const BYPASS = {
  depot: { label: 'Depo' },
  customers: [
    { id: 'A', demand: 1 },
    { id: 'B', demand: 1 },
  ],
  vehicles: 1,
  capacity: 10,
  distanceMatrix: [
    [0, 10, 12],
    [12, 0, 5],
    [10, 5, 0],
  ],
  durationMatrix: [
    [0, 20, 22],
    [30, 0, 10],
    [60, 10, 0],
  ],
};

test('traffic: optimizeBy duration takes the 4 km longer bypass and saves 28 minutes', () => {
  const byKm = vr.solveCvrp(BYPASS, FAST);
  const byTime = vr.solveCvrp(BYPASS, { ...FAST, optimizeBy: 'duration' });
  assert.equal(byKm.instance.optimizeBy, 'distance');
  assert.equal(byTime.instance.optimizeBy, 'duration');
  assert.deepEqual(byKm.optimized.routes[0].indices, [0, 1]);
  assert.deepEqual(byTime.optimized.routes[0].indices, [1, 0]);
  assert.ok(near(byKm.optimized.distance, 25) && near(byKm.optimized.durationMin, 90));
  assert.ok(near(byTime.optimized.distance, 29) && near(byTime.optimized.durationMin, 62));
  // The classical baseline is the traffic-blind km plan in both runs.
  assert.ok(near(byTime.baseline.distance, 25) && near(byTime.baseline.durationMin, 90));
  assert.ok(near(byTime.savedMinutes, 28));
  assert.ok(near(byTime.optimized.savedMinutes, 28));
  assert.ok(near(byTime.optimized.savedKm, -4));
  assert.equal(byTime.baseline.savedMinutes, 0);
  assert.ok(near(byKm.savedMinutes, 0));
  assert.equal(byTime.objective.unit, 'min');
  assert.ok(near(byTime.objective.saved, 28));
  assert.equal(byKm.objective.unit, 'km');
  // Both plans report km, minutes and TL.
  for (const plan of [byKm.baseline, byKm.optimized, byTime.baseline, byTime.optimized]) {
    for (const key of ['distance', 'durationMin', 'freeFlowMin', 'trafficDelayMin', 'estimatedCostTl', 'savedMinutes', 'savedTl']) {
      assert.ok(Number.isFinite(plan[key]), key);
    }
    assert.ok(near(plan.estimatedCostTl, plan.distance * 18.5 + plan.durationMin * 9));
  }
  assert.equal(byTime.validation.optimized.ok, true, byTime.validation.optimized.errors.join('; '));
  // Legs follow the direction of travel and carry the free-flow reference.
  const legs = byTime.optimized.routes[0].legs;
  assert.deepEqual(legs.map((l) => l.km), [12, 5, 12]);
  assert.deepEqual(legs.map((l) => l.min), [22, 10, 30]);
  assert.ok(legs.every((l) => l.freeMin === l.min && l.delayMin === 0 && l.congestion === 'free'));
});

test('traffic: optimizeBy cost minimises fuel + driver time in TL', () => {
  const byKm = vr.solveCvrp(BYPASS, FAST);
  const byCost = vr.solveCvrp(BYPASS, { ...FAST, optimizeBy: 'cost' });
  assert.deepEqual(byCost.optimized.routes[0].indices, [1, 0]);
  assert.ok(near(byKm.optimized.estimatedCostTl, 25 * 18.5 + 90 * 9)); // 1272.5 TL
  assert.ok(near(byCost.optimized.estimatedCostTl, 29 * 18.5 + 62 * 9)); // 1094.5 TL
  assert.ok(near(byCost.savedTl, 178));
  assert.ok(near(byCost.optimized.savedTl, 178));
  assert.equal(byCost.objective.unit, 'TL');
  assert.ok(near(byCost.objective.optimized, 1094.5));
  // Time costs nothing: the cost objective falls back to the shortest tour.
  const fuelOnly = vr.solveCvrp(BYPASS, { ...FAST, optimizeBy: 'cost', driverCostPerMin: 0 });
  assert.deepEqual(fuelOnly.optimized.routes[0].indices, [0, 1]);
  assert.ok(near(fuelOnly.optimized.estimatedCostTl, 25 * 18.5));
  assert.equal(fuelOnly.instance.driverCostPerMin, 0);
  // Unit costs travel with the instance as well.
  const custom = vr.solveCvrp({ ...BYPASS, fuelCostPerKm: 20, driverCostPerMin: 10 }, { ...FAST, optimizeBy: 'cost' });
  assert.ok(near(custom.optimized.estimatedCostTl, 29 * 20 + 62 * 10));
  assert.throws(() => vr.solveCvrp(BYPASS, { ...FAST, fuelCostPerKm: -1 }), /fuelCostPerKm/);
  assert.throws(() => vr.solveCvrp(BYPASS, { ...FAST, optimizeBy: 'fastest' }), /optimizeBy/);
});

test('traffic: Istanbul at 08:30, duration and cost modes never lose to the distance plan', () => {
  const instance = { ...vr.cvrpPresetInstance('istanbul_osb'), capacity: 1000 };
  const free = vr.solveCvrp(instance, FAST);
  const byKm = vr.solveCvrp(instance, { ...FAST, trafficProfile: 'morning_rush' });
  const byTime = vr.solveCvrp(instance, { ...FAST, trafficProfile: 'morning_rush', optimizeBy: 'duration' });
  const byCost = vr.solveCvrp(instance, { ...FAST, trafficProfile: 'morning_rush', optimizeBy: 'cost' });
  for (const r of [free, byKm, byTime, byCost]) {
    assert.equal(r.validation.optimized.ok, true, r.validation.optimized.errors.join('; '));
    assert.equal(r.validation.baseline.ok, true);
    assert.equal(r.qubo.extraVehicles, 0);
  }
  assert.equal(free.instance.trafficSource, 'none');
  assert.equal(byKm.instance.trafficSource, 'corridor-model');
  assert.equal(byKm.instance.trafficProfile, 'morning_rush');
  assert.equal(byKm.instance.departureClock, '08:30');
  assert.equal(byKm.instance.durationSource, 'matrix');
  // Distance mode ignores traffic for the choice of routes, not for the report.
  assert.deepEqual(byKm.optimized.routes.map((r) => r.indices), free.optimized.routes.map((r) => r.indices));
  assert.ok(near(byKm.optimized.distance, free.optimized.distance));
  assert.ok(byKm.optimized.durationMin > free.optimized.durationMin, 'the rush hour costs time');
  assert.ok(byKm.optimized.trafficDelayMin > 0);
  assert.ok(near(free.optimized.trafficDelayMin, 0, 1e-6));
  assert.ok(byKm.optimized.congestedLegs >= 1, 'some leg crosses the Bosphorus towards Europe');
  assert.ok(byKm.optimized.routes.some((r) => r.legs.some((l) => l.congestion === 'heavy')));
  // The guarantee of the traffic-aware objectives.
  assert.ok(byTime.optimized.durationMin <= byKm.optimized.durationMin + 1e-6, `${byTime.optimized.durationMin} <= ${byKm.optimized.durationMin}`);
  assert.ok(byCost.optimized.estimatedCostTl <= byKm.optimized.estimatedCostTl + 1e-6);
  assert.ok(byTime.optimized.durationMin <= byTime.baseline.durationMin + 1e-6, 'never slower than the classical plan');
  assert.ok(byTime.savedMinutes >= -1e-6);
  assert.ok(byCost.savedTl >= -1e-6);
  assert.ok(['qubo', 'distance-plan', 'classical-plan'].includes(byTime.qubo.planOrigin));
});

test('traffic: live Google durations are used as given, without the corridor model', () => {
  const live = vr.solveCvrp(
    { ...BYPASS, trafficSource: 'google-live', staticDurationMatrix: [[0, 18, 20], [25, 0, 9], [30, 9, 0]] },
    { ...FAST, trafficProfile: 'morning_rush', optimizeBy: 'duration' },
  );
  assert.equal(live.instance.trafficSource, 'google-live');
  assert.ok(near(live.optimized.durationMin, 62));
  assert.ok(near(live.optimized.freeFlowMin, 20 + 9 + 25));
  assert.ok(near(live.optimized.trafficDelayMin, 62 - 54));
  // Without any duration matrix the free-flow minutes are estimated from the km.
  const est = vr.solveCvrp({ ...BYPASS, durationMatrix: undefined }, FAST);
  assert.equal(est.instance.durationSource, 'estimate');
  assert.equal(est.instance.hasDurations, false);
  assert.ok(near(est.optimized.durationMin, (60 * est.optimized.distance) / vr.ESTIMATE_SPEED_KMH, 1e-6));
});

const POINTS = [
  { lat: 40.8846, lng: 29.3726 }, // Tuzla (Anatolia)
  { lat: 40.818, lng: 29.462 }, // Gebze (Anatolia)
  { lat: 41.07, lng: 28.8 }, // İkitelli (Europe)
];
const KEY = 'AIzaTestKey_0123456789abcdefghijklmn';
const json = (data) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => data, arrayBuffer: async () => new ArrayBuffer(0) });

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [re, respond] of routes) if (re.test(String(url))) return respond(String(url), init);
    throw new TypeError('fetch failed (offline test)');
  };
  fn.calls = calls;
  return fn;
}

async function withServer(options, fn) {
  const { server, url } = await start(0, '127.0.0.1', { nominatimGapMs: 0, workers: 0, ...options });
  try {
    await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('traffic API: offline route matrix applies the corridor model of the requested profile', async () => {
  await withServer({ env: {}, fetch: fakeFetch([]) }, async (url) => {
    const config = await (await fetch(`${url}/api/map-config`)).json();
    assert.equal(config.traffic.source, 'corridor-model');
    assert.deepEqual(config.traffic.profiles, vr.TRAFFIC_PROFILE_ORDER);
    const out = await (await post(`${url}/api/route-matrix`, { points: POINTS, trafficProfile: 'morning_rush' })).json();
    assert.equal(out.provider, 'haversine');
    assert.equal(out.trafficSource, 'corridor-model');
    assert.equal(out.trafficProfile, 'morning_rush');
    assert.match(out.departureTime, /^\d{4}-\d{2}-\d{2}T05:30:00\.000Z$/);
    const est = vr.estimateRoadMatrix(POINTS);
    assert.deepEqual(out.staticDurationMatrixMin, est.min);
    assert.ok(near(out.durationMatrixMin[0][2], Math.round(est.min[0][2] * 2.45 * 100) / 100, 1e-9), 'Anatolia -> Europe at 08:30');
    assert.ok(near(out.durationMatrixMin[2][0], Math.round(est.min[2][0] * 1.55 * 100) / 100, 1e-9), 'Europe -> Anatolia at 08:30');
    assert.ok(out.durationMatrixMin[0][2] > out.durationMatrixMin[2][0]);
    assert.ok(out.meanTrafficDelayMin > 0);
    const flow = await (await post(`${url}/api/route-matrix`, { points: POINTS })).json();
    assert.equal(flow.trafficProfile, 'free_flow');
    assert.deepEqual(flow.durationMatrixMin, flow.staticDurationMatrixMin);
    assert.equal(flow.departureTime, undefined);
    assert.equal((await post(`${url}/api/route-matrix`, { points: POINTS, trafficProfile: 'rush' })).status, 400);
    assert.equal((await post(`${url}/api/route-matrix`, { points: POINTS, departureTime: '2020-01-01T08:30:00Z' })).status, 400);
    assert.equal((await post(`${url}/api/route-matrix`, { points: POINTS, departureTime: 'tomorrow' })).status, 400);
  });
});

test('traffic API: Google computeRouteMatrix is called with TRAFFIC_AWARE_OPTIMAL and a future departure', async () => {
  const elements = [];
  for (let a = 0; a < 3; a++) {
    for (let b = 0; b < 3; b++) {
      elements.push({
        originIndex: a,
        destinationIndex: b,
        distanceMeters: a === b ? 0 : 1000 * (10 + a + 2 * b),
        duration: `${a === b ? 0 : 60 * (5 + a + b)}s`,
        staticDuration: `${a === b ? 0 : 60 * (4 + a + b)}s`,
        condition: 'ROUTE_EXISTS',
      });
    }
  }
  const google = fakeFetch([[/routes\.googleapis\.com\/distanceMatrix\/v2:computeRouteMatrix/, () => json(elements)]]);
  const departure = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
  await withServer({ env: {}, fetch: google }, async (url) => {
    const text = await (await post(`${url}/api/route-matrix`, { points: POINTS, apiKey: KEY, trafficProfile: 'evening_rush', departureTime: departure })).text();
    assert.ok(!text.includes(KEY));
    const out = JSON.parse(text);
    assert.equal(out.provider, 'google');
    assert.equal(out.trafficSource, 'google-live');
    assert.equal(out.departureTime, departure);
    assert.equal(out.durationMatrixMin[2][1], 8);
    assert.equal(out.staticDurationMatrixMin[2][1], 7);
    const init = google.calls[0].init;
    const body = JSON.parse(init.body);
    assert.equal(body.routingPreference, 'TRAFFIC_AWARE_OPTIMAL');
    assert.equal(body.departureTime, departure);
    assert.match(init.headers['X-Goog-FieldMask'], /staticDuration/);
    // The live matrix feeds the solver as is.
    const result = vr.solveCvrp(
      {
        depot: POINTS[0],
        customers: POINTS.slice(1).map((p) => ({ ...p, demand: 3 })),
        vehicles: 1,
        capacity: 10,
        distanceMatrix: out.distanceMatrixKm,
        durationMatrix: out.durationMatrixMin,
        staticDurationMatrix: out.staticDurationMatrixMin,
        trafficSource: out.trafficSource,
      },
      { ...FAST, optimizeBy: 'duration', trafficProfile: 'evening_rush' },
    );
    assert.equal(result.instance.trafficSource, 'google-live');
    assert.ok(result.optimized.trafficDelayMin > 0);
    // The morning profile without an explicit time sends the next 08:30 (05:30 UTC).
    await post(`${url}/api/route-matrix`, { points: POINTS, apiKey: KEY, trafficProfile: 'morning_rush' });
    const second = JSON.parse(google.calls[google.calls.length - 1].init.body);
    assert.match(second.departureTime, /T05:30:00\.000Z$/);
  });
});

test('traffic API: POST /api/cvrp accepts optimizeBy, trafficProfile and unit costs', async () => {
  await withServer({ env: {} }, async (url) => {
    const preset = vr.cvrpPresetInstance('ankara_ostim');
    const options = { optimizeBy: 'duration', trafficProfile: 'evening_rush', fuelCostPerKm: 20, driverCostPerMin: 8, sb: { steps: 150, nTrajectories: 8 } };
    const res = await post(`${url}/api/cvrp`, { ...preset, options });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.instance.optimizeBy, 'duration');
    assert.equal(out.instance.trafficProfile, 'evening_rush');
    assert.equal(out.instance.trafficSource, 'corridor-model');
    assert.equal(out.instance.fuelCostPerKm, 20);
    assert.equal(out.instance.driverCostPerMin, 8);
    assert.equal(out.validation.optimized.ok, true);
    assert.ok(Number.isFinite(out.savedMinutes) && Number.isFinite(out.savedTl));
    assert.ok(Number.isFinite(out.optimized.estimatedCostTl) && Number.isFinite(out.baseline.estimatedCostTl));
    assert.ok(out.optimized.routes.every((r) => r.legs.every((l) => ['free', 'moderate', 'heavy'].includes(l.congestion))));
    const bad = await post(`${url}/api/cvrp`, { ...preset, options: { optimizeBy: 'fastest' } });
    assert.equal(bad.status, 400);
  });
});

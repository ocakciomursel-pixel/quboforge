// SPDX-License-Identifier: Apache-2.0
// v0.3.0 map endpoints: /api/map-config, /api/geocode, /api/route-matrix and the
// /api/map-tile proxy. Upstream services are replaced by an injected fetch, so the
// tests never touch the network and cover Google, OSM/OSRM and the offline paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../server.mjs';
import { readPngHeader, encodePng } from '../server/png.mjs';
import { decodePolyline, LruCache } from '../server/maps.mjs';
import * as qf from '../src/index.mjs';

const KEY = 'AIzaTestKey_0123456789abcdefghijklmn';

const json = (data, status = 200) => ({
  ok: status < 400,
  status,
  headers: { get: () => 'application/json' },
  json: async () => data,
  arrayBuffer: async () => new ArrayBuffer(0),
});

/** fetch stub: routes = [[regex, (url, init) => response]]; everything else is "offline". */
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
    await fn(url, server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('maps: /api/map-config reports the provider without leaking the server key', async () => {
  await withServer({ env: {} }, async (url) => {
    const c = await (await fetch(`${url}/api/map-config`)).json();
    assert.equal(c.googleConfigured, false);
    assert.equal(c.provider, 'osm-osrm');
    assert.equal(c.fallback, 'haversine');
    assert.equal(c.roadFactor, 1.28);
    assert.equal(c.tiles.url, '/api/map-tile/{z}/{x}/{y}.png');
  });
  await withServer({ env: { GOOGLE_MAPS_API_KEY: KEY } }, async (url) => {
    const res = await fetch(`${url}/api/map-config`);
    const text = await res.text();
    assert.ok(!text.includes(KEY), 'the key never reaches the client');
    const c = JSON.parse(text);
    assert.equal(c.googleConfigured, true);
    assert.equal(c.provider, 'google');
  });
});

test('maps: /api/geocode uses Nominatim with a proper User-Agent and caches the answer', async () => {
  const f = fakeFetch([[/nominatim\.openstreetmap\.org\/search/, () => json([{ display_name: 'İkitelli OSB, Başakşehir, İstanbul', lat: '41.0700', lon: '28.8000' }])]]);
  await withServer({ env: {}, fetch: f }, async (url) => {
    const out = await (await post(`${url}/api/geocode`, { query: 'İkitelli OSB Başakşehir' })).json();
    assert.equal(out.provider, 'nominatim');
    assert.deepEqual(out.results[0], { label: 'İkitelli OSB, Başakşehir, İstanbul', lat: 41.07, lng: 28.8, provider: 'nominatim' });
    const call = f.calls[0];
    assert.match(call.url, /format=jsonv2/);
    assert.match(call.url, /countrycodes=tr/);
    assert.match(call.init.headers['User-Agent'], new RegExp(`^quboforge/${qf.VERSION.replace(/\./g, '\\.')} `));
    const again = await (await post(`${url}/api/geocode`, { query: 'ikitelli osb  başakşehir' })).json();
    assert.equal(again.cached, true);
    assert.equal(f.calls.length, 1, 'the second, equivalent query is served from the LRU cache');
  });
});

test('maps: /api/geocode prefers Google with a key, falls back to Nominatim and never echoes the key', async () => {
  const google = fakeFetch([
    [/maps\.googleapis\.com\/maps\/api\/geocode\/json/, () => json({ status: 'OK', results: [{ formatted_address: 'Gebze OSB, Kocaeli', geometry: { location: { lat: 40.818, lng: 29.462 } } }] })],
  ]);
  await withServer({ env: {}, fetch: google }, async (url) => {
    const res = await post(`${url}/api/geocode`, { query: 'Gebze OSB', apiKey: KEY });
    const text = await res.text();
    assert.ok(!text.includes(KEY));
    const out = JSON.parse(text);
    assert.equal(out.provider, 'google');
    assert.equal(out.results[0].lat, 40.818);
    assert.match(google.calls[0].url, /components=country:TR/);
  });
  const denied = fakeFetch([
    [/maps\.googleapis\.com/, () => json({ status: 'REQUEST_DENIED', results: [] })],
    [/nominatim/, () => json([{ display_name: 'Gebze, Kocaeli', lat: '40.80', lon: '29.43' }])],
  ]);
  await withServer({ env: { GOOGLE_MAPS_API_KEY: KEY }, fetch: denied }, async (url) => {
    const text = await (await post(`${url}/api/geocode`, { query: 'Gebze' })).text();
    assert.ok(!text.includes(KEY));
    const out = JSON.parse(text);
    assert.equal(out.provider, 'nominatim');
    assert.ok(out.warnings.some((w) => w.startsWith('google:')));
  });
});

test('maps: /api/geocode works offline from the gazetteer and validates its input', async () => {
  await withServer({ env: {}, fetch: fakeFetch([]) }, async (url) => {
    const out = await (await post(`${url}/api/geocode`, { query: 'Gebze Plastikçiler OSB' })).json();
    assert.equal(out.provider, 'local');
    assert.match(out.results[0].label, /^Gebze Plastikçiler OSB/);
    assert.equal((await post(`${url}/api/geocode`, { query: '' })).status, 400);
    assert.equal((await post(`${url}/api/geocode`, { query: 'Gebze', apiKey: 'not a key!' })).status, 400);
    const none = await (await post(`${url}/api/geocode`, { query: 'zzqqxx yokboyle' })).json();
    assert.equal(none.provider, 'none');
    assert.deepEqual(none.results, []);
  });
});

const POINTS = [
  { lat: 40.8846, lng: 29.3726 },
  { lat: 40.818, lng: 29.462 },
  { lat: 41.07, lng: 28.8 },
];

test('maps: /api/route-matrix converts an OSRM table (asymmetric entries kept) to km and minutes', async () => {
  const f = fakeFetch([
    [
      /router\.project-osrm\.org\/table\/v1\/driving\//,
      () =>
        json({
          code: 'Ok',
          distances: [
            [0, 12500, 61000],
            [13100, 0, 72000],
            [60500, null, 0],
          ],
          durations: [
            [0, 900, 3600],
            [960, 0, 4200],
            [3500, 4100, 0],
          ],
        }),
    ],
  ]);
  await withServer({ env: {}, fetch: f }, async (url) => {
    const out = await (await post(`${url}/api/route-matrix`, { points: POINTS })).json();
    assert.equal(out.provider, 'osrm');
    assert.equal(out.distanceMatrixKm[0][1], 12.5);
    assert.equal(out.distanceMatrixKm[1][0], 13.1, 'one-way differences survive');
    assert.equal(out.durationMatrixMin[0][2], 60);
    const est = qf.cvrp.estimateRoadMatrix(POINTS);
    assert.equal(out.distanceMatrixKm[2][1], est.km[2][1], 'a pair without a route is estimated');
    assert.ok(out.warnings.some((w) => /estimated/.test(w)));
    assert.match(f.calls[0].url, /29\.372600,40\.884600;29\.462000,40\.818000;28\.800000,41\.070000\?annotations=distance,duration$/);
    // The matrix feeds the solver directly.
    const result = qf.cvrp.solveCvrp({ depot: POINTS[0], customers: POINTS.slice(1).map((p) => ({ ...p, demand: 3 })), vehicles: 1, capacity: 10, distanceMatrix: out.distanceMatrixKm, durationMatrix: out.durationMatrixMin });
    assert.equal(result.instance.symmetric, false);
    assert.equal(result.validation.optimized.ok, true);
  });
});

test('maps: /api/route-matrix uses Google computeRouteMatrix with a key and falls back to haversine offline', async () => {
  const elements = [];
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) elements.push({ originIndex: a, destinationIndex: b, distanceMeters: a === b ? 0 : 1000 * (10 + a + 2 * b), duration: `${60 * (5 + a + b)}s`, condition: 'ROUTE_EXISTS' });
  const google = fakeFetch([[/routes\.googleapis\.com\/distanceMatrix\/v2:computeRouteMatrix/, () => json(elements)]]);
  await withServer({ env: {}, fetch: google }, async (url) => {
    const text = await (await post(`${url}/api/route-matrix`, { points: POINTS, apiKey: KEY })).text();
    assert.ok(!text.includes(KEY));
    const out = JSON.parse(text);
    assert.equal(out.provider, 'google');
    assert.equal(out.distanceMatrixKm[1][2], 15);
    assert.equal(out.durationMatrixMin[2][1], 8);
    const init = google.calls[0].init;
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['X-Goog-Api-Key'], KEY);
    assert.match(init.headers['X-Goog-FieldMask'], /distanceMeters/);
    const body = JSON.parse(init.body);
    assert.equal(body.travelMode, 'DRIVE');
    assert.equal(body.origins.length, 3);
  });
  await withServer({ env: {}, fetch: fakeFetch([]) }, async (url) => {
    const out = await (await post(`${url}/api/route-matrix`, { points: POINTS })).json();
    assert.equal(out.provider, 'haversine');
    assert.equal(out.roadFactor, 1.28);
    const expected = Math.round(qf.cvrp.haversineKm(POINTS[0], POINTS[1]) * 1.28 * 1000) / 1000;
    assert.equal(out.distanceMatrixKm[0][1], expected);
    assert.ok(out.warnings.some((w) => w.startsWith('osrm:')));
  });
});

test('maps: /api/route-matrix returns road geometry for routes and validates its input', async () => {
  const f = fakeFetch([
    [/\/route\/v1\/driving\//, () => json({ code: 'Ok', routes: [{ distance: 25400, duration: 1800, geometry: { type: 'LineString', coordinates: [[29.3726, 40.8846], [29.4, 40.86], [29.462, 40.818], [29.3726, 40.8846]] } }] })],
  ]);
  await withServer({ env: {}, fetch: f }, async (url) => {
    const out = await (await post(`${url}/api/route-matrix`, { points: POINTS, routes: [[0, 1, 0]], skipMatrix: true })).json();
    assert.equal(out.distanceMatrixKm, undefined);
    assert.equal(out.geometryProvider, 'osrm');
    assert.deepEqual(out.geometries[0].points[1], [40.86, 29.4]);
    assert.equal(out.geometries[0].km, 25.4);
    assert.equal(out.geometries[0].min, 30);
    assert.match(f.calls[0].url, /overview=full&geometries=geojson$/);
    const many = Array.from({ length: 41 }, (_, i) => ({ lat: 40 + i / 100, lng: 29 }));
    assert.equal((await post(`${url}/api/route-matrix`, { points: many })).status, 400);
    assert.equal((await post(`${url}/api/route-matrix`, { points: [POINTS[0]] })).status, 400);
    assert.equal((await post(`${url}/api/route-matrix`, { points: [{ lat: 91, lng: 0 }, POINTS[1]] })).status, 400);
    assert.equal((await post(`${url}/api/route-matrix`, { points: POINTS, routes: [[0, 7]] })).status, 400);
  });
});

test('maps: /api/map-tile proxies PNG tiles with an LRU cache and a transparent offline fallback', async () => {
  const png = encodePng(2, 2, new Uint8Array(2 * 2 * 3).fill(200));
  const f = fakeFetch([
    [
      /tile\.openstreetmap\.org\/10\/600\/380\.png$/,
      () => ({ ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) }),
    ],
  ]);
  await withServer({ env: {}, fetch: f }, async (url) => {
    const first = await fetch(`${url}/api/map-tile/10/600/380.png`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'image/png');
    assert.equal(first.headers.get('x-tile-source'), 'upstream');
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), png);
    const second = await fetch(`${url}/api/map-tile/10/600/380.png`);
    assert.equal(second.headers.get('x-tile-source'), 'cache');
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0].init.headers['User-Agent'], /^quboforge\//);

    const offline = await fetch(`${url}/api/map-tile/10/601/380.png`);
    assert.equal(offline.status, 200, 'a missing tile never shows up as a network error in the browser');
    assert.equal(offline.headers.get('x-tile-source'), 'fallback');
    const header = readPngHeader(Buffer.from(await offline.arrayBuffer()));
    assert.deepEqual([header.width, header.height, header.colourType, header.crcOk], [256, 256, 6, true]);

    assert.equal((await fetch(`${url}/api/map-tile/19/0/0.png`)).status, 400);
    assert.equal((await fetch(`${url}/api/map-tile/2/4/0.png`)).status, 400);
    assert.equal((await fetch(`${url}/api/map-tile/a/b/c.png`)).status, 400);
    assert.match((await fetch(`${url}/api/map-tile/10/600/380.png`)).headers.get('content-security-policy'), /img-src 'self' data:/);
  });
});

test('maps: helpers (polyline decoding, LRU eviction)', () => {
  // Example from the Google encoded polyline documentation.
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  const cache = new LruCache(2);
  cache.set('a', 1);
  cache.set('b', 2);
  cache.get('a');
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined, 'least recently used entry is evicted');
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.size, 2);
});

test('maps: POST /api/cvrp accepts lat/lng with an asymmetric distanceMatrix', async () => {
  await withServer({ env: {}, workers: 1 }, async (url) => {
    const preset = qf.cvrp.cvrpPresetInstance('izmir_ege');
    const km = preset.distanceMatrix.map((row, a) => row.map((v, b) => (b > a ? v * 1.1 : v)));
    const res = await post(`${url}/api/cvrp`, { ...preset, distanceMatrix: km, options: { sb: { steps: 150, nTrajectories: 8 } } });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.instance.symmetric, false);
    assert.equal(out.instance.geo, true);
    assert.equal(out.validation.optimized.ok, true);
    assert.ok(out.optimized.routes.every((r) => Number.isFinite(r.durationMin)));
    const bad = await post(`${url}/api/cvrp`, { ...preset, distanceMatrix: km.slice(2) });
    assert.equal(bad.status, 400);
  });
});

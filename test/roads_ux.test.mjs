// SPDX-License-Identifier: Apache-2.0
// v0.4.0 real-road fleet routing by default and the simpler fleet studio:
//  - the studio opens on the fleet tab, keeps every tab / panel id and shows the
//    3-step strip, the road source bar, the KPI cards and the advanced section;
//  - web/app.js runs the real-road pipeline automatically (route matrix, solve,
//    skipMatrix geometry) with a stale-answer guard and validates Google keys
//    with the server rule before sending them;
//  - web/assets/fleet-map.js (classic script) draws pins, the depot badge and
//    pending routes without errors and turns a click into a lat/lng stop;
//  - the exact request sequence of the studio works end to end against
//    /api/route-matrix with a stubbed OSRM (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { start } from '../server.mjs';
import * as qf from '../src/index.mjs';
import { I18N } from '../web/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const vr = qf.cvrp;

const studioHtml = () => readFile(path.join(WEB, 'studio', 'index.html'), 'utf8');
const appJs = () => readFile(path.join(WEB, 'app.js'), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

test('roads ux: the studio opens on the fleet tab and keeps every tab and panel id', async () => {
  const html = await studioHtml();
  const order = [...html.matchAll(/<button type="button" class="tab" role="tab" (?:hidden )?id="t-([a-z]+)" data-tab="([a-z]+)"/g)].map((m) => {
    assert.equal(m[1], m[2]);
    return m[1];
  });
  assert.deepEqual(order, ['marble', 'cvrp', 'cut', 'industry', 'lab', 'noise', 'hardware', 'pqc', 'grant']);
  assert.match(html, /id="t-cvrp" data-tab="cvrp" aria-controls="p-cvrp" aria-selected="true">/);
  assert.match(html, /id="t-lab" data-tab="lab" aria-controls="p-lab" aria-selected="false" tabindex="-1">/);
  for (const tab of ['lab', 'cut', 'industry', 'noise', 'grant']) {
    assert.match(html, new RegExp(`<section class="panel" id="p-${tab}" role="tabpanel" aria-labelledby="t-${tab}" hidden>`), `p-${tab} starts hidden`);
  }
  assert.match(html, /<section class="panel" id="p-cvrp" role="tabpanel" aria-labelledby="t-cvrp">/, 'p-cvrp starts visible');
  const app = await appJs();
  assert.ok(app.includes("selectTab(location.hash.replace('#', '') || 'cvrp')"), 'no hash: the fleet tab');
  assert.ok(app.includes("if (!tabs.some((tab) => tab.dataset.tab === name)) name = 'cvrp';"));
  assert.equal(I18N.tr.tabCvrp, 'Trafik & Filo Rotalama');
  assert.equal(I18N.tr.optimizeRoutes, 'Rotayı Hesapla');
});

test('roads ux: 3-step strip, road source bar, Google key controls, KPI cards and advanced details', async () => {
  const html = await studioHtml();
  for (const id of ['cvrpSteps', 'cvrpRoadBar', 'cvrpRoadBadge', 'cvrpRoadText', 'cvrpKeyBtn', 'cvrpKeyRemember', 'cvrpKeyApply', 'cvrpKeyClear', 'cvrpKeyMsg', 'cvrpKpis', 'cvrpAdvanced', 'cvrpRoadStatus', 'cvrpAddHint', 'mapAddStop', 'mapBasemap', 'cvrpGoogle', 'cvrpKey', 'cvrpLive', 'cvrpMetrics', 'cvrpBase', 'cvrpOpt', 'cvrpRoutes', 'cvrpNote', 'cvrpDrivers']) {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `#${id} exactly once`);
  }
  const steps = html.slice(html.indexOf('id="cvrpSteps"'), html.indexOf('</ol>', html.indexOf('id="cvrpSteps"')));
  assert.equal((steps.match(/<li>/g) || []).length, 3);
  for (const key of ['step1Title', 'step2Title', 'step3Title']) assert.ok(steps.includes(`data-i18n="${key}"`), key);
  assert.equal(I18N.tr.step1Title, 'Depo ve Durakları Belirleyin');
  assert.equal(I18N.tr.step2Title, 'Araç, Kapasite ve Çıkış Saatini Seçin');
  assert.equal(I18N.tr.step3Title, 'Gerçek Yol Rotasını ve Kazancınızı Görün');
  assert.equal(I18N.tr.roadBadgeOsm, 'Yol Ağı: Gerçek Karayolu (OpenStreetMap / OSRM)');
  assert.equal(I18N.tr.roadBadgeGoogle, 'Google Maps Canlı Trafik Aktif');
  assert.equal(I18N.tr.gmapsKeyBtn, 'Google Maps API Anahtarı Gir (Canlı Trafik)');
  assert.equal(I18N.tr.gmapsNav, "Google Haritalar'da Navigasyonu Aç");
  assert.equal(I18N.tr.advancedTitle, 'Gelişmiş Kuantum / QUBO Çözücü Detayları');
  assert.equal(I18N.tr.basemapLight, 'Açık Sokak Haritası');
  assert.equal(I18N.tr.mapAddMode, 'Haritaya Tıklayarak Durak Ekle');
  // The technical blocks live inside the collapsible advanced section, closed by default.
  const adv = html.slice(html.indexOf('id="cvrpAdvanced"'), html.indexOf('</details>', html.indexOf('id="cvrpAdvanced"')));
  for (const id of ['cvrpMetrics', 'cvrpBase', 'cvrpOpt', 'cvrpRoutes', 'cvrpNote']) assert.ok(adv.includes(`id="${id}"`), `#${id} in the advanced section`);
  assert.ok(!/id="cvrpAdvanced"[^>]*\bopen\b/.test(html), 'advanced details start closed');
  // KPI cards come before the map; trip plans after it.
  assert.ok(html.indexOf('id="cvrpKpis"') < html.indexOf('id="cvrpMap"'));
  assert.ok(html.indexOf('id="cvrpMap"') < html.indexOf('id="cvrpDrivers"'));
  assert.ok(html.indexOf('id="cvrpDrivers"') < html.indexOf('id="cvrpAdvanced"'));
  // Basemap switch: light street map and dark map.
  assert.match(html, /data-basemap="light" aria-pressed="true"/);
  assert.match(html, /data-basemap="dark" aria-pressed="false"/);
  const css = await readFile(path.join(WEB, 'styles.css'), 'utf8');
  for (const sel of ['.steps3', '.roadbar', '.road-badge', '.kpis', '.kpi', '.map-status', '.trip-steps', '.btn.gmaps-nav']) assert.ok(css.includes(sel), `styles.css: ${sel}`);
  assert.match(css, /@media \(max-width: 720px\) \{\s*\.steps3 \{ grid-template-columns: minmax\(0, 1fr\); \}\s*\.kpis \{ grid-template-columns: minmax\(0, 1fr\); \}/, 'one column at 375 px');
});

test('roads ux: app.js runs the real-road pipeline automatically with a stale-answer guard', async () => {
  const app = await appJs();
  const code = stripComments(app);
  // Bundler compatibility (scripts/build-bundle.mjs).
  assert.ok(!/\bexport\s+default\b/.test(code), 'no export default');
  assert.ok(!/\bimport\s*\(/.test(code), 'no dynamic import()');
  assert.ok(!/import\.meta/.test(code), 'no import.meta');
  assert.ok(code.includes("location.protocol === 'file:'"));
  // The pipeline: matrix -> solve -> skipMatrix geometry, guarded by roadReqSeq.
  assert.match(code, /let roadReqSeq = 0;/);
  assert.match(code, /const seq = \+\+roadReqSeq;/);
  assert.match(code, /const stale = \(\) => seq !== roadReqSeq \|\| state\.fleet !== f;/);
  assert.match(code, /postJson\('\/api\/route-matrix', \{ points, apiKey, trafficProfile: state\.cvrpTraffic \}\)/);
  assert.match(code, /postJson\('\/api\/route-matrix', \{ points, apiKey, routes, skipMatrix: true \}\)/);
  assert.match(code, /function roadsWanted\(\) \{\s*return !isFile && Boolean\(state\.fleet\) && state\.fleet\.kind === 'geo';/);
  // Every trigger goes through solveCvrp (quick solve, then realRoads) ...
  assert.match(code, /function solveCvrp\(forceMatrix = false, keepView = false\) \{\s*withBusy\(\$\('cvrpRun'\), \(\) => runCvrp\(keepView\), \(\) => \{\s*if \(roadsWanted\(\)\) realRoads\(forceMatrix\);/);
  const bindBody = code.slice(code.indexOf('function bind()'), code.indexOf('function init()'));
  assert.match(bindBody, /\$\('cvrpForm'\)\.addEventListener\('submit', \(event\) => \{\s*event\.preventDefault\(\);\s*solveCvrp\(false\);/, 'the main button');
  assert.match(bindBody, /loadCvrpPreset\(btn\.dataset\.cvrpPreset\);\s*solveCvrp\(false\);/, 'recipes');
  assert.match(bindBody, /state\.cvrpObjective = btn\.dataset\.cvrpObj;\s*syncTrafficControls\(\);\s*solveCvrp\(false, true\);/, 'objective');
  assert.match(bindBody, /state\.cvrpTraffic = btn\.dataset\.cvrpTraffic;\s*syncTrafficControls\(\);\s*solveCvrp\(false, true\);/, 'departure');
  assert.ok(!/withBusy\(\$\('cvrpRun'\), runCvrp\)/.test(code), 'no solve path skips the real roads');
  // ... stops added, removed or imported go through fleetChanged -> solveCvrp, the first visit of the tab too.
  assert.match(code, /function fleetChanged\(keepView = false\) \{[\s\S]*?solveCvrp\(false, keepView\);\s*\}/);
  assert.match(code, /runCvrp\(\);\s*if \(!state.opening\) \{\s*if \(roadsWanted\(\)\) realRoads\(false\);/);
  // A new recipe cancels pending answers.
  assert.match(code, /function cancelRoads\(\) \{\s*roadReqSeq\+\+;/);
  // Google keys: the server's format rule, sessionStorage only, never a malformed key on the wire.
  const serverMaps = await readFile(path.join(ROOT, 'server', 'maps.mjs'), 'utf8');
  const serverRule = /const KEY_RE = (\/[^\n]+\/);/.exec(serverMaps)[1];
  assert.ok(code.includes(`const GOOGLE_KEY_RE = ${serverRule};`), 'same key rule as the server');
  assert.ok(code.includes('sessionStorage.setItem(KEY_STORE, key)'));
  assert.ok(!code.includes('localStorage.setItem(KEY_STORE') && !/store\(\s*'gmaps/i.test(code) && !/store\([^)]*gkey/.test(code), 'the key never goes to localStorage');
  assert.ok(!/\$\('cvrpKey'\)\.value\.trim\(\) \|\| undefined/.test(code), 'requests use the validated key only');
  // Trip cards: Google Maps navigation per vehicle.
  assert.match(code, /qf\.cvrp\.googleMapsRouteUrls\(inst, r\)/);
  assert.match(code, /class="btn gmaps gmaps-nav"/);
});

// ------------------------------------------------------------- fleet map (vm)

function loadFleetMap() {
  return readFile(path.join(WEB, 'assets', 'fleet-map.js'), 'utf8').then((code) => {
    const calls = [];
    const ctx = new Proxy(
      {},
      {
        get(target, key) {
          if (key in target) return target[key];
          if (key === 'measureText') return (s) => ({ width: String(s).length * 7 });
          return (...args) => calls.push([key, ...args]);
        },
        set(target, key, value) {
          target[key] = value;
          return true;
        },
      },
    );
    const handlers = {};
    const canvas = {
      width: 0,
      height: 0,
      clientWidth: 800,
      clientHeight: 500,
      style: {},
      getContext: () => ctx,
      addEventListener: (type, fn) => {
        handlers[type] = fn;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
      setPointerCapture() {},
    };
    const context = vm.createContext({
      window: { devicePixelRatio: 1 },
      document: { documentElement: { getAttribute: () => 'dark' } },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      requestAnimationFrame: (fn) => setTimeout(fn, 0),
      Image: class {},
      Math,
    });
    vm.runInContext(code, context, { filename: 'fleet-map.js' });
    return { api: context.window.QuboFleetMap, canvas, handlers, calls };
  });
}

const GEO = {
  geo: true,
  labels: { depot: 'DEPO' },
  depot: { lat: 41.0, lng: 29.0, label: 'Depo' },
  stops: [
    { id: 1, label: 'A', lat: 41.2, lng: 29.4, demand: 5, tip: ['1. A', 'Yük: 5', '1. araç · 1. durak'] },
    { id: 2, label: 'B', lat: 40.9, lng: 28.8, demand: 7, tip: ['2. B', 'Yük: 7', '1. araç · 2. durak'] },
  ],
  routes: [{ indices: [0, 1], geometry: [[41.0, 29.0], [41.1, 29.2], [41.2, 29.4], [40.95, 29.0], [40.9, 28.8], [41.0, 29.0]], dashed: false, legs: ['free', 'heavy', 'free'] }],
};

test('roads ux: fleet-map draws pins, the depot badge, chevrons and pending routes; mercator round-trips', async () => {
  const { api, canvas, calls } = await loadFleetMap();
  for (const [lat, lng] of [[41.0151, 28.9795], [38.4237, 27.1428], [39.9334, 32.8597]]) {
    const w = api.mercator(lat, lng);
    const back = api.unmercator(w[0], w[1]);
    assert.ok(Math.abs(back[0] - lat) < 1e-9 && Math.abs(back[1] - lng) < 1e-9, `${lat}, ${lng}`);
  }
  const map = api.create(canvas, { tiles: false, basemap: 'light' });
  assert.equal(map.basemap(), 'light');
  map.setData(GEO);
  assert.equal(canvas.width, 800);
  const texts = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.ok(texts.includes('DEPO'), 'depot badge');
  assert.ok(texts.includes('1') && texts.includes('2'), 'numbered pins');
  assert.ok(calls.filter((c) => c[0] === 'rotate').length >= 1, 'direction chevrons on a solid route');
  const solidChevrons = calls.filter((c) => c[0] === 'rotate').length;
  calls.length = 0;
  map.setData({ ...GEO, pending: true }, true);
  assert.equal(calls.filter((c) => c[0] === 'rotate').length, 0, 'no chevrons while the real road is loading');
  assert.ok(calls.some((c) => c[0] === 'setLineDash' && Array.isArray(c[1]) && c[1][0] === 3), 'pending routes are dashed');
  map.setBasemap('dark');
  assert.equal(map.basemap(), 'dark');
  map.setBasemap('anything');
  assert.equal(map.basemap(), 'light');
  assert.ok(solidChevrons >= 2);
});

test('roads ux: fleet-map add mode turns a click into a stop coordinate; drags and pins do not', async () => {
  const { api, canvas, handlers } = await loadFleetMap();
  const picks = [];
  const map = api.create(canvas, { tiles: false, onPick: (lat, lng) => picks.push([lat, lng]) });
  map.setData(GEO);
  const ev = (x, y, id = 1) => ({ pointerId: id, clientX: x, clientY: y, pointerType: 'mouse', preventDefault() {} });
  // add mode off: a click does not add anything
  handlers.pointerdown(ev(400, 250));
  handlers.pointerup(ev(400, 250));
  assert.equal(picks.length, 0);
  map.setAddMode(true);
  assert.equal(map.view().addMode, true);
  assert.equal(canvas.style.cursor, 'crosshair');
  // the centre of the canvas is the centre of the fitted bounding box
  handlers.pointerdown(ev(400, 250));
  handlers.pointerup(ev(400, 250));
  assert.equal(picks.length, 1);
  const [lat, lng] = picks[0];
  assert.ok(Math.abs(lng - 29.1) < 1e-6, `lng ${lng}`);
  assert.ok(lat > 40.9 && lat < 41.2, `lat ${lat}`);
  // a drag pans the map and adds nothing
  handlers.pointerdown(ev(100, 100));
  handlers.pointermove(ev(160, 140));
  handlers.pointerup(ev(160, 140));
  assert.equal(picks.length, 1);
  map.setAddMode(false);
  handlers.pointerdown(ev(300, 200));
  handlers.pointerup(ev(300, 200));
  assert.equal(picks.length, 1);
});

// ------------------------------------------- the studio's request sequence (API)

const json = (data) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => data, arrayBuffer: async () => new ArrayBuffer(0) });
const coordsOf = (url) =>
  /driving\/([^?]+)/
    .exec(url)[1]
    .split(';')
    .map((s) => {
      const [lng, lat] = s.split(',').map(Number);
      return { lat, lng };
    });

function stubOsrm() {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    if (/\/table\/v1\/driving\//.test(url)) {
      const est = vr.estimateRoadMatrix(coordsOf(String(url)));
      return json({ code: 'Ok', distances: est.km.map((row) => row.map((v) => v * 1000)), durations: est.min.map((row) => row.map((v) => v * 60)) });
    }
    if (/\/route\/v1\/driving\//.test(url)) {
      const pts = coordsOf(String(url));
      const line = [];
      pts.forEach((p, i) => {
        line.push([p.lng, p.lat]);
        if (i < pts.length - 1) line.push([(p.lng + pts[i + 1].lng) / 2 + 0.001, (p.lat + pts[i + 1].lat) / 2]);
      });
      return json({ code: 'Ok', routes: [{ distance: 12345, duration: 900, geometry: { type: 'LineString', coordinates: line } }] });
    }
    throw new TypeError('fetch failed (offline test)');
  };
  fn.calls = calls;
  return fn;
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('roads ux: matrix -> solve -> skipMatrix geometry, exactly as the studio sends it (stubbed OSRM)', async () => {
  const osrm = stubOsrm();
  const { server, url } = await start(0, '127.0.0.1', { nominatimGapMs: 0, workers: 0, env: {}, fetch: osrm });
  try {
    const preset = vr.CVRP_PRESETS.istanbul_osb;
    const points = [preset.depot, ...preset.stops].map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) }));
    assert.ok(points.length <= 40);
    // 1) the road matrix for the chosen departure
    const matrix = await (await post(`${url}/api/route-matrix`, { points, trafficProfile: 'morning_rush' })).json();
    assert.equal(matrix.provider, 'osrm');
    assert.equal(matrix.distanceMatrixKm.length, points.length);
    // 2) the same instance the studio builds (fleetInstance): free-flow minutes in, corridor model applied by the compiler
    const instance = {
      depot: { ...preset.depot },
      customers: preset.stops.map((s, i) => ({ id: i + 1, label: s.label, lat: s.lat, lng: s.lng, demand: s.demand })),
      vehicles: preset.vehicles,
      capacity: preset.capacity,
      distanceMatrix: matrix.distanceMatrixKm,
      durationMatrix: matrix.staticDurationMatrixMin || matrix.durationMatrixMin,
      source: matrix.provider,
    };
    const result = vr.solveCvrp(instance, { solver: 'dsb', seed: 1, sb: { steps: 200, nTrajectories: 12 }, trafficProfile: 'morning_rush' });
    assert.equal(result.validation.optimized.ok, true, result.validation.optimized.errors.join('; '));
    assert.equal(result.instance.source, 'osrm');
    // 3) the road polylines of both plans
    const lists = (plan) => plan.routes.map((r) => [0, ...r.indices.map((i) => i + 1), 0]);
    const forge = lists(result.optimized);
    const classic = lists(result.baseline);
    const routes = forge.length + classic.length <= 24 ? forge.concat(classic) : forge;
    const geo = await (await post(`${url}/api/route-matrix`, { points, routes, skipMatrix: true })).json();
    assert.equal(geo.distanceMatrixKm, undefined, 'skipMatrix returns geometry only');
    assert.equal(geo.geometryProvider, 'osrm');
    assert.equal(geo.geometries.length, routes.length);
    geo.geometries.forEach((g, k) => {
      assert.ok(g.points.length > routes[k].length, `route ${k}: more vertices than stops (a road, not a straight line)`);
      assert.ok(Math.abs(g.points[0][0] - points[0].lat) < 1e-5 && Math.abs(g.points[0][1] - points[0].lng) < 1e-5, `route ${k} starts at the depot`);
    });
    // Google navigation links for every vehicle of the plan.
    for (const r of result.optimized.routes) {
      const urls = vr.googleMapsRouteUrls(result.instance, r);
      assert.ok(urls.length >= 1 && urls.every((u) => u.startsWith('https://www.google.com/maps/dir/?api=1&origin=')));
    }
    // A malformed browser key is refused by the server, which is why the studio never sends one.
    assert.equal((await post(`${url}/api/route-matrix`, { points, apiKey: 'not a key!' })).status, 400);
    assert.ok(osrm.calls.some((u) => /\/table\/v1\/driving\//.test(u)) && osrm.calls.some((u) => /overview=full&geometries=geojson$/.test(u)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// SPDX-License-Identifier: Apache-2.0
// Map services of the fleet studio: geocoding, road distance / duration matrices,
// route geometry and an OpenStreetMap tile proxy. Zero npm dependencies.
//
// Provider chain (every step falls through on error, timeout or empty answer):
//   geocode       Google Geocoding API (key)  -> OSM Nominatim -> offline gazetteer
//   route matrix  Google Routes computeRouteMatrix (key) -> OSRM table -> haversine x 1.28
//                 traffic (v0.3.1): Google with routingPreference TRAFFIC_AWARE_OPTIMAL and a
//                 future departureTime ('google-live': duration vs staticDuration); OSRM and
//                 haversine durations are free flow and get the directed corridor model of
//                 the requested trafficProfile ('corridor-model', src/compilers/traffic.mjs)
//   geometry      Google Routes computeRoutes (key) -> OSRM route -> straight segments
//   tiles         tile.openstreetmap.org (or MAP_TILE_URL) -> transparent PNG
//
// SSRF safety: upstream hosts are fixed (or set by the operator through the
// environment); requests only carry validated numbers and an URL-encoded query.
// An API key sent by a client is used for that one request: it is never cached,
// logged or echoed. Results are kept in in-memory LRU caches; Nominatim calls are
// spaced at least 1.1 s apart as its usage policy requires.

import * as qf from '../src/index.mjs';
import { transparentTile } from './png.mjs';

export const MAX_POINTS = 40;
export const MAX_ROUTES = 24;
/** computeRouteMatrix accepts at most 100 elements per request with TRAFFIC_AWARE_OPTIMAL. */
export const GOOGLE_OPTIMAL_ELEMENTS = 100;
export const USER_AGENT = `quboforge/${qf.VERSION} (+https://quantum.o2io.com.tr; fleet routing studio)`;
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
const KEY_RE = /^[A-Za-z0-9_-]{20,128}$/;

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

/** Least-recently-used cache with an optional time-to-live per entry. */
export class LruCache {
  constructor(max = 500, ttlMs = 0) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }

  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires && hit.expires < Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    this.map.delete(key);
    this.map.set(key, { value, expires: ttlMs ? Date.now() + ttlMs : 0 });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }

  get size() {
    return this.map.size;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cleanKey(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !KEY_RE.test(raw.trim())) throw httpError('apiKey has an invalid format');
  return raw.trim();
}

function readPoints(raw) {
  if (!Array.isArray(raw) || raw.length < 2) throw httpError('points must be an array of at least 2 { lat, lng } objects');
  if (raw.length > MAX_POINTS) throw httpError(`at most ${MAX_POINTS} points are accepted`);
  return raw.map((p, i) => {
    const lat = Number(p && p.lat);
    const lng = Number(p && (p.lng ?? p.lon));
    if (!(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
      throw httpError(`points[${i}] needs a valid lat and lng`);
    }
    return { lat, lng };
  });
}

function readRoutes(raw, n) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > MAX_ROUTES) throw httpError(`routes must be an array of at most ${MAX_ROUTES} index lists`);
  return raw.map((r, k) => {
    if (!Array.isArray(r) || r.length < 2 || r.length > MAX_POINTS + 2) throw httpError(`routes[${k}] must list 2..${MAX_POINTS + 2} point indices`);
    return r.map((i) => {
      if (!Number.isInteger(i) || i < 0 || i >= n) throw httpError(`routes[${k}] contains an index outside 0..${n - 1}`);
      return i;
    });
  });
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const coordKey = (points) => points.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(';');

/** Decode a Google encoded polyline into [[lat, lng], ...]. */
export function decodePolyline(encoded) {
  const out = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1]) {
      let result = 0;
      let shift = 0;
      let b;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20); // past the end charCodeAt gives NaN, which ends the loop
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    out.push([lat / 1e5, lng / 1e5]);
  }
  return out;
}

/** Keep at most `max` points of a polyline (uniform decimation, both ends kept). */
export function thinLine(points, max = 1500) {
  if (points.length <= max) return points;
  const out = [];
  const step = (points.length - 1) / (max - 1);
  for (let k = 0; k < max; k++) out.push(points[Math.round(k * step)]);
  return out;
}

const parseSeconds = (s) => (typeof s === 'string' && /^\d+(\.\d+)?s$/.test(s) ? Number(s.slice(0, -1)) : Number(s));

/**
 * Create the map services. Every dependency can be injected for tests:
 *   fetch          fetch implementation (default globalThis.fetch)
 *   env            environment (default process.env): GOOGLE_MAPS_API_KEY, OSRM_URL,
 *                  NOMINATIM_URL, MAP_TILE_URL, NOMINATIM_EMAIL
 *   nominatimGapMs spacing of Nominatim calls (default 1100)
 *   timeoutMs      upstream timeout (default 8000; tiles use min(timeoutMs, 5000))
 */
export function createMapServices({ fetch: fetchImpl = globalThis.fetch, env = process.env, nominatimGapMs = 1100, timeoutMs = 8000 } = {}) {
  const geocodeCache = new LruCache(500, 24 * 3600 * 1000);
  const matrixCache = new LruCache(200, 30 * 60 * 1000);
  const geometryCache = new LruCache(300, 30 * 60 * 1000);
  const tileCache = new LruCache(600, 24 * 3600 * 1000);
  const tileInflight = new Map();
  let nominatimNext = 0;
  let tileFailures = 0;
  let tilesDownUntil = 0;
  let tileActive = 0;
  const tileWaiters = [];

  const serverKey = () => {
    const k = env.GOOGLE_MAPS_API_KEY;
    return typeof k === 'string' && KEY_RE.test(k.trim()) ? k.trim() : null;
  };
  const osrmBase = () => String(env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/+$/, '');
  const nominatimBase = () => String(env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
  const tileTemplate = () => String(env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');

  async function getJson(url, init = {}, ms = timeoutMs) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
    const res = await fetchImpl(url, { ...init, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
    return res.json();
  }

  function config() {
    const google = Boolean(serverKey());
    return {
      googleConfigured: google,
      provider: google ? 'google' : 'osm-osrm',
      geocoder: google ? 'google' : 'nominatim',
      router: google ? 'google-routes' : 'osrm',
      fallback: 'haversine',
      roadFactor: qf.cvrp.TR_ROAD_FACTOR,
      maxPoints: MAX_POINTS,
      traffic: { source: google ? 'google-live' : 'corridor-model', profiles: qf.cvrp.TRAFFIC_PROFILE_ORDER },
      tiles: { url: '/api/map-tile/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 18, attribution: OSM_ATTRIBUTION },
    };
  }

  // ------------------------------------------------------------------ geocode

  async function googleGeocode(query, country, key) {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&components=country:${country.toUpperCase()}&language=tr&key=${encodeURIComponent(key)}`;
    const data = await getJson(url);
    if (data.status !== 'OK' || !Array.isArray(data.results)) throw new Error(`google geocoding status ${data.status}`);
    return data.results.slice(0, 5).map((r) => ({
      label: String(r.formatted_address || query),
      lat: r6(Number(r.geometry.location.lat)),
      lng: r6(Number(r.geometry.location.lng)),
      provider: 'google',
    }));
  }

  async function nominatimGeocode(query, country) {
    const wait = Math.max(0, nominatimNext - Date.now());
    nominatimNext = Math.max(Date.now(), nominatimNext) + nominatimGapMs;
    if (wait) await sleep(wait);
    const email = env.NOMINATIM_EMAIL ? `&email=${encodeURIComponent(env.NOMINATIM_EMAIL)}` : '';
    const url = `${nominatimBase()}/search?format=jsonv2&countrycodes=${country}&limit=5&accept-language=tr&q=${encodeURIComponent(query)}${email}`;
    const data = await getJson(url);
    if (!Array.isArray(data)) throw new Error('nominatim: unexpected answer');
    return data
      .map((r) => ({ label: String(r.display_name || query), lat: r6(Number(r.lat)), lng: r6(Number(r.lon)), provider: 'nominatim' }))
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  }

  async function geocode(body) {
    const query = typeof body.query === 'string' ? body.query.trim().replace(/\s+/g, ' ') : '';
    if (query.length < 2 || query.length > 200) throw httpError('query must be a string of 2..200 characters');
    const country = typeof body.country === 'string' && /^[a-z]{2}$/i.test(body.country) ? body.country.toLowerCase() : 'tr';
    const key = cleanKey(body.apiKey) || serverKey();
    const warnings = [];
    const cacheKey = `${country}|${qf.cvrp.foldTr(query)}`;
    if (key) {
      try {
        const results = await googleGeocode(query, country, key);
        if (results.length) return { query, provider: 'google', results, warnings };
        warnings.push('google: no result');
      } catch (err) {
        warnings.push(`google: ${String(err.message || err).replace(key, '***')}`);
      }
    }
    const cached = geocodeCache.get(cacheKey);
    if (cached) return { query, provider: cached.provider, results: cached.results, warnings, cached: true };
    try {
      const results = await nominatimGeocode(query, country);
      if (results.length) {
        geocodeCache.set(cacheKey, { provider: 'nominatim', results });
        return { query, provider: 'nominatim', results, warnings };
      }
      warnings.push('nominatim: no result');
    } catch (err) {
      warnings.push(`nominatim: ${String(err.message || err)}`);
    }
    const local = qf.cvrp.searchGazetteer(query, 5);
    return { query, provider: local.length ? 'local' : 'none', results: local, warnings };
  }

  // ------------------------------------------------------------- route matrix

  /**
   * Google Routes computeRouteMatrix with live / predicted traffic:
   * routingPreference TRAFFIC_AWARE_OPTIMAL (at most 100 elements per call) and an
   * optional future departureTime. `duration` is the time in traffic,
   * `staticDuration` the time without traffic.
   */
  async function googleMatrix(points, key, departureTime) {
    const n = points.length;
    const km = Array.from({ length: n }, () => new Array(n).fill(null));
    const min = Array.from({ length: n }, () => new Array(n).fill(null));
    const staticMin = Array.from({ length: n }, () => new Array(n).fill(null));
    const wp = (p) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });
    const perCall = Math.max(1, Math.floor(GOOGLE_OPTIMAL_ELEMENTS / n));
    for (let start = 0; start < n; start += perCall) {
      const origins = points.slice(start, start + perCall);
      const request = { origins: origins.map(wp), destinations: points.map(wp), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE_OPTIMAL' };
      if (departureTime) request.departureTime = departureTime;
      const data = await getJson('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'originIndex,destinationIndex,distanceMeters,duration,staticDuration,condition',
        },
        body: JSON.stringify(request),
      });
      if (!Array.isArray(data)) throw new Error('google routes: unexpected answer');
      for (const el of data) {
        const a = start + Number(el.originIndex ?? 0);
        const b = Number(el.destinationIndex ?? 0);
        if (!(a >= 0 && a < n && b >= 0 && b < n)) continue;
        if (el.condition && el.condition !== 'ROUTE_EXISTS') continue;
        if (Number.isFinite(Number(el.distanceMeters))) km[a][b] = Number(el.distanceMeters) / 1000;
        const s = parseSeconds(el.duration);
        if (Number.isFinite(s)) min[a][b] = s / 60;
        const st = parseSeconds(el.staticDuration);
        if (Number.isFinite(st)) staticMin[a][b] = st / 60;
      }
    }
    return { km, min, staticMin };
  }

  async function osrmMatrix(points) {
    const coords = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const data = await getJson(`${osrmBase()}/table/v1/driving/${coords}?annotations=distance,duration`);
    if (data.code !== 'Ok' || !Array.isArray(data.distances)) throw new Error(`osrm: ${data.code || 'unexpected answer'}`);
    const n = points.length;
    const km = [];
    const min = [];
    for (let a = 0; a < n; a++) {
      km.push(points.map((_, b) => (data.distances[a] && Number.isFinite(data.distances[a][b]) ? data.distances[a][b] / 1000 : null)));
      min.push(points.map((_, b) => (data.durations && data.durations[a] && Number.isFinite(data.durations[a][b]) ? data.durations[a][b] / 60 : null)));
    }
    return { km, min };
  }

  /** Fill gaps (no route found) with the haversine estimate; round; zero diagonal. */
  function complete(points, raw, warnings, provider) {
    const est = qf.cvrp.estimateRoadMatrix(points);
    let gaps = 0;
    const n = points.length;
    const km = [];
    const min = [];
    const staticMin = raw.staticMin ? [] : null;
    for (let a = 0; a < n; a++) {
      const rk = [];
      const rm = [];
      const rs = [];
      for (let b = 0; b < n; b++) {
        if (a === b) {
          rk.push(0);
          rm.push(0);
          rs.push(0);
          continue;
        }
        let d = raw.km[a][b];
        let t = raw.min[a][b];
        if (!(Number.isFinite(d) && d >= 0)) {
          d = est.km[a][b];
          gaps++;
        }
        if (!(Number.isFinite(t) && t >= 0)) t = est.min[a][b];
        let s = raw.staticMin ? raw.staticMin[a][b] : null;
        if (!(Number.isFinite(s) && s >= 0)) s = t;
        rk.push(Math.round(d * 1000) / 1000);
        rm.push(Math.round(t * 100) / 100);
        rs.push(Math.round(s * 100) / 100);
      }
      km.push(rk);
      min.push(rm);
      if (staticMin) staticMin.push(rs);
    }
    if (gaps) warnings.push(`${provider}: ${gaps} pair(s) without a route were estimated`);
    return staticMin ? { km, min, staticMin } : { km, min };
  }

  /** Optional ISO 8601 departure time; Google only accepts future instants. */
  function readDeparture(raw, profile) {
    if (raw === undefined || raw === null || raw === '') return qf.cvrp.departureTimeFor(profile);
    if (typeof raw !== 'string' || raw.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) throw httpError('departureTime must be an ISO 8601 timestamp');
    const t = Date.parse(raw);
    if (!Number.isFinite(t)) throw httpError('departureTime must be an ISO 8601 timestamp');
    if (t < Date.now() - 60 * 1000) throw httpError('departureTime must lie in the future');
    if (t > Date.now() + 366 * 24 * 3600 * 1000) throw httpError('departureTime must lie within one year');
    return new Date(t).toISOString();
  }

  /** Free-flow minutes x the directed corridor model of the profile, rounded like the matrix. */
  function corridorDurations(points, freeFlow, profile) {
    const out = qf.cvrp.applyTrafficProfile(freeFlow, points, profile).durationMatrix;
    return out.map((row) => row.map((v) => Math.round(v * 100) / 100));
  }

  async function routeMatrix(body) {
    const points = readPoints(body.points);
    const routes = readRoutes(body.routes, points.length);
    const key = cleanKey(body.apiKey) || serverKey();
    let trafficProfile;
    try {
      trafficProfile = qf.cvrp.readTrafficProfile(body.trafficProfile);
    } catch (err) {
      throw httpError(String(err.message || err).replace(/^cvrp: /, ''));
    }
    const departureTime = body.skipMatrix ? null : readDeparture(body.departureTime, trafficProfile);
    const warnings = [];
    const out = { points: points.length };
    if (!body.skipMatrix) {
      let result = null;
      if (key) {
        try {
          result = { provider: 'google', ...complete(points, await googleMatrix(points, key, departureTime), warnings, 'google') };
        } catch (err) {
          warnings.push(`google: ${String(err.message || err).replace(key, '***')}`);
        }
      }
      if (!result) {
        const cacheKey = `osrm|${coordKey(points)}`;
        const cached = matrixCache.get(cacheKey);
        if (cached) result = { ...cached, cached: true };
        else {
          try {
            result = { provider: 'osrm', ...complete(points, await osrmMatrix(points), warnings, 'osrm') };
            matrixCache.set(cacheKey, result);
          } catch (err) {
            warnings.push(`osrm: ${String(err.message || err)}`);
          }
        }
      }
      if (!result) {
        const est = qf.cvrp.estimateRoadMatrix(points);
        result = { provider: 'haversine', km: est.km, min: est.min, roadFactor: est.roadFactor };
      }
      out.provider = result.provider;
      out.distanceMatrixKm = result.km;
      out.trafficProfile = trafficProfile;
      if (departureTime) out.departureTime = departureTime;
      if (result.provider === 'google') {
        // Live / predicted traffic from Google: duration in traffic and without.
        out.trafficSource = 'google-live';
        out.durationMatrixMin = result.min;
        out.staticDurationMatrixMin = result.staticMin || result.min;
      } else {
        // OSRM / haversine durations are free flow: apply the directed corridor model.
        out.trafficSource = 'corridor-model';
        out.staticDurationMatrixMin = result.min;
        out.durationMatrixMin = trafficProfile === 'free_flow' ? result.min : corridorDurations(points, result.min, trafficProfile);
      }
      let delay = 0;
      for (let a = 0; a < points.length; a++) for (let b = 0; b < points.length; b++) delay += Math.max(0, out.durationMatrixMin[a][b] - out.staticDurationMatrixMin[a][b]);
      out.meanTrafficDelayMin = points.length > 1 ? Math.round((100 * delay) / (points.length * (points.length - 1))) / 100 : 0;
      if (result.roadFactor) out.roadFactor = result.roadFactor;
      if (result.cached) out.cached = true;
    }
    if (routes) {
      const geo = await routeGeometry(points, routes, key, warnings);
      out.geometryProvider = geo.provider;
      out.geometries = geo.geometries;
      if (!out.provider) out.provider = geo.provider;
    }
    out.warnings = warnings;
    return out;
  }

  // ----------------------------------------------------------- route geometry

  async function googleRoute(stops, key) {
    // computeRoutes accepts at most 25 intermediates: split long routes into legs.
    const pieces = [];
    for (let start = 0; start < stops.length - 1; start += 26) pieces.push(stops.slice(start, Math.min(stops.length, start + 27)));
    const line = [];
    let km = 0;
    let min = 0;
    const wp = (p) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
    for (const piece of pieces) {
      const data = await getJson('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration' },
        body: JSON.stringify({
          origin: wp(piece[0]),
          destination: wp(piece[piece.length - 1]),
          intermediates: piece.slice(1, -1).map(wp),
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          polylineQuality: 'OVERVIEW',
        }),
      });
      const r = data && Array.isArray(data.routes) ? data.routes[0] : null;
      if (!r || !r.polyline || typeof r.polyline.encodedPolyline !== 'string') throw new Error('google routes: no route');
      const pts = decodePolyline(r.polyline.encodedPolyline);
      line.push(...(line.length ? pts.slice(1) : pts));
      km += Number(r.distanceMeters || 0) / 1000;
      min += parseSeconds(r.duration || '0s') / 60;
    }
    return { points: thinLine(line), km, min };
  }

  async function osrmRoute(stops) {
    const coords = stops.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const data = await getJson(`${osrmBase()}/route/v1/driving/${coords}?overview=full&geometries=geojson`);
    const r = data && data.code === 'Ok' && Array.isArray(data.routes) ? data.routes[0] : null;
    if (!r || !r.geometry || !Array.isArray(r.geometry.coordinates)) throw new Error(`osrm: ${(data && data.code) || 'no route'}`);
    return { points: thinLine(r.geometry.coordinates.map(([lng, lat]) => [r6(lat), r6(lng)])), km: Number(r.distance) / 1000, min: Number(r.duration) / 60 };
  }

  async function routeGeometry(points, routes, key, warnings) {
    const geometries = [];
    let provider = null;
    for (const route of routes) {
      const stops = route.map((i) => points[i]);
      const cacheKey = `${coordKey(stops)}`;
      let geom = null;
      if (key) {
        try {
          geom = { ...(await googleRoute(stops, key)), provider: 'google' };
        } catch (err) {
          warnings.push(`google: ${String(err.message || err).replace(key, '***')}`);
        }
      }
      if (!geom) {
        const cached = geometryCache.get(cacheKey);
        if (cached) geom = cached;
        else {
          try {
            geom = { ...(await osrmRoute(stops)), provider: 'osrm' };
            geometryCache.set(cacheKey, geom);
          } catch (err) {
            warnings.push(`osrm: ${String(err.message || err)}`);
          }
        }
      }
      if (!geom) {
        let km = 0;
        for (let k = 1; k < stops.length; k++) km += qf.cvrp.haversineKm(stops[k - 1], stops[k]) * qf.cvrp.TR_ROAD_FACTOR;
        geom = { points: stops.map((p) => [p.lat, p.lng]), km, min: (60 * km) / qf.cvrp.ESTIMATE_SPEED_KMH, provider: 'straight' };
      }
      provider = provider && provider !== geom.provider ? 'mixed' : geom.provider;
      geometries.push({ points: geom.points, km: Math.round(geom.km * 1000) / 1000, min: Math.round(geom.min * 100) / 100, provider: geom.provider });
    }
    return { provider, geometries };
  }

  // -------------------------------------------------------------------- tiles

  async function withTileSlot(fn) {
    if (tileActive >= 4) await new Promise((resolve) => tileWaiters.push(resolve));
    tileActive++;
    try {
      return await fn();
    } finally {
      tileActive--;
      const next = tileWaiters.shift();
      if (next) next();
    }
  }

  /** Returns { body: Buffer, fallback: boolean, cached: boolean }; never throws for upstream errors. */
  async function tile(z, x, y) {
    if (!(Number.isInteger(z) && z >= 0 && z <= 18)) throw httpError('zoom must be an integer in 0..18');
    const max = 2 ** z;
    if (!(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < max && y < max)) throw httpError('tile x/y out of range');
    const key = `${z}/${x}/${y}`;
    const hit = tileCache.get(key);
    if (hit) return { body: hit, fallback: false, cached: true };
    if (Date.now() < tilesDownUntil) return { body: transparentTile(), fallback: true, cached: false };
    if (tileInflight.has(key)) return tileInflight.get(key);
    const job = withTileSlot(async () => {
      try {
        if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
        const url = tileTemplate().replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
        const res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'image/png,image/*' }, signal: AbortSignal.timeout(Math.min(timeoutMs, 5000)) });
        if (!res.ok) throw new Error(`tile HTTP ${res.status}`);
        const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || 'image/png');
        if (!/^image\/png/i.test(type)) throw new Error('tile is not a PNG');
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length < 40 || body.length > 600 * 1024 || body[0] !== 0x89 || body[1] !== 0x50) throw new Error('tile is not a PNG');
        tileCache.set(key, body);
        tileFailures = 0;
        return { body, fallback: false, cached: false };
      } catch {
        tileFailures++;
        if (tileFailures >= 3) tilesDownUntil = Date.now() + 60000;
        return { body: transparentTile(), fallback: true, cached: false };
      }
    });
    tileInflight.set(key, job);
    try {
      return await job;
    } finally {
      tileInflight.delete(key);
    }
  }

  return {
    config,
    geocode,
    routeMatrix,
    tile,
    stats: () => ({ geocode: geocodeCache.size, matrix: matrixCache.size, geometry: geometryCache.size, tiles: tileCache.size, tilesDown: Date.now() < tilesDownUntil }),
  };
}

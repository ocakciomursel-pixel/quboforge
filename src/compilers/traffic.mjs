// SPDX-License-Identifier: Apache-2.0
// Traffic model of the fleet router (v0.3.1): time-of-day profiles and directed
// Turkish corridor congestion factors applied to a free-flow duration matrix.
//
// Without a live traffic source (Google Routes TRAFFIC_AWARE_OPTIMAL) the solver
// starts from free-flow road durations (OSRM, an embedded table or the haversine
// estimate) and multiplies every directed leg a -> b by a factor:
//
//   factor(a, b) = max over the corridors the leg crosses of corridor[profile][dir]
//                  otherwise profile.urban (both ends inside a metro area)
//                  otherwise profile.intercity
//
// A corridor splits a metro area into two sides A and B; a leg "crosses" it when
// its ends lie on different sides. The direction A -> B or B -> A selects the
// factor, which is what makes the matrix asymmetric: in the 08:30 peak the
// Bosphorus bridges are jammed towards Europe, at 18:00 towards Anatolia.
//
// The factors are a documented planning model (typical peak / free-flow travel
// time ratios of the named corridors), not a measurement: they are deterministic,
// testable and replaced by real numbers as soon as a Google Routes key is set.

/** Time-of-day profiles; `urban` / `intercity` apply to legs outside every corridor. */
export const TRAFFIC_PROFILES = {
  free_flow: { key: 'free_flow', clock: null, urban: 1.0, intercity: 1.0 },
  morning_rush: { key: 'morning_rush', clock: '08:30', urban: 1.35, intercity: 1.12 },
  midday: { key: 'midday', clock: '13:00', urban: 1.15, intercity: 1.05 },
  evening_rush: { key: 'evening_rush', clock: '18:00', urban: 1.45, intercity: 1.15 },
  night: { key: 'night', clock: '23:00', urban: 0.85, intercity: 0.92 },
};

export const TRAFFIC_PROFILE_ORDER = ['free_flow', 'morning_rush', 'midday', 'evening_rush', 'night'];

/** Optimisation objectives of the CVRP compiler. */
export const OPTIMIZE_BY = ['distance', 'duration', 'cost'];

/** Default unit costs of the 'cost' objective (TL). */
export const DEFAULT_FUEL_COST_PER_KM = 18.5;
export const DEFAULT_DRIVER_COST_PER_MIN = 9.0;

/** A leg whose traffic / free-flow ratio reaches these values is drawn as moderate / heavy. */
export const CONGESTION_MODERATE = 1.25;
export const CONGESTION_HEAVY = 1.6;

const inBox = (p, b) => p.lat >= b.minLat && p.lat <= b.maxLat && p.lng >= b.minLng && p.lng <= b.maxLng;

/**
 * Directed corridors. side(p) returns 'A' or 'B' for a point inside the bbox.
 * factors[profile] = { AB, BA }: multiplier for a leg from side A to side B and back.
 */
export const TRAFFIC_CORRIDORS = [
  {
    key: 'istanbul_bosphorus',
    city: 'istanbul',
    label: 'İstanbul Boğaz geçişleri (15 Temmuz, FSM, Yavuz Sultan Selim, Avrasya; TEM / E-5)',
    sides: { A: 'Avrupa yakası', B: 'Anadolu yakası' },
    bbox: { minLat: 40.75, maxLat: 41.4, minLng: 27.95, maxLng: 29.95 },
    // The strait runs from Kadıköy / Eminönü (41.00 N, 29.00 E) north-east to the
    // Black Sea (41.22 N, 29.10 E); south of 41.00 N the Marmara coast splits the sides.
    side: (p) => (p.lng > 29.0 + Math.max(0, p.lat - 41.0) * 0.45 ? 'B' : 'A'),
    factors: {
      free_flow: { AB: 1.0, BA: 1.0 },
      morning_rush: { AB: 1.55, BA: 2.45 },
      midday: { AB: 1.35, BA: 1.35 },
      evening_rush: { AB: 2.55, BA: 1.6 },
      night: { AB: 0.95, BA: 0.95 },
    },
  },
  {
    key: 'ankara_ostim_eskisehir',
    city: 'ankara',
    label: 'Ankara OSTİM - İvedik / Eskişehir Yolu (İstanbul Yolu, Konya Yolu bağlantıları)',
    sides: { A: 'Batı sanayi ve Eskişehir Yolu aksı', B: 'Merkez ve doğu' },
    bbox: { minLat: 39.75, maxLat: 40.15, minLng: 32.4, maxLng: 33.1 },
    side: (p) => (p.lng < 32.8 ? 'A' : 'B'),
    factors: {
      free_flow: { AB: 1.0, BA: 1.0 },
      morning_rush: { AB: 1.25, BA: 1.85 },
      midday: { AB: 1.2, BA: 1.2 },
      evening_rush: { AB: 1.9, BA: 1.3 },
      night: { AB: 0.9, BA: 0.9 },
    },
  },
  {
    key: 'izmir_kemalpasa',
    city: 'izmir',
    label: 'İzmir Kemalpaşa OSB - Bornova (Ankara Asfaltı, Kemalpaşa Yolu)',
    sides: { A: 'Kent merkezi', B: 'Kemalpaşa ve doğu sanayi' },
    bbox: { minLat: 38.25, maxLat: 38.6, minLng: 26.95, maxLng: 27.55 },
    side: (p) => (p.lng < 27.22 ? 'A' : 'B'),
    factors: {
      free_flow: { AB: 1.0, BA: 1.0 },
      morning_rush: { AB: 1.7, BA: 1.2 },
      midday: { AB: 1.2, BA: 1.2 },
      evening_rush: { AB: 1.25, BA: 1.75 },
      night: { AB: 0.92, BA: 0.92 },
    },
  },
  {
    key: 'izmir_altinyol',
    city: 'izmir',
    label: 'İzmir Altınyol (Konak / Alsancak - Bayraklı - Karşıyaka - Çiğli)',
    sides: { A: 'Konak ve güney', B: 'Bayraklı, Karşıyaka, Çiğli' },
    bbox: { minLat: 38.38, maxLat: 38.56, minLng: 26.95, maxLng: 27.22 },
    side: (p) => (p.lat < 38.445 ? 'A' : 'B'),
    factors: {
      free_flow: { AB: 1.0, BA: 1.0 },
      morning_rush: { AB: 1.2, BA: 1.8 },
      midday: { AB: 1.25, BA: 1.25 },
      evening_rush: { AB: 1.85, BA: 1.25 },
      night: { AB: 0.9, BA: 0.9 },
    },
  },
];

/** Metro areas in which a leg counts as urban (profile.urban instead of profile.intercity). */
export const TRAFFIC_METROS = [
  { key: 'istanbul', bbox: { minLat: 40.75, maxLat: 41.4, minLng: 27.95, maxLng: 29.95 } },
  { key: 'ankara', bbox: { minLat: 39.75, maxLat: 40.15, minLng: 32.4, maxLng: 33.1 } },
  { key: 'izmir', bbox: { minLat: 38.25, maxLat: 38.6, minLng: 26.95, maxLng: 27.55 } },
];

/** Validate a profile name; undefined / null / '' mean free flow. */
export function readTrafficProfile(raw) {
  if (raw === undefined || raw === null || raw === '') return 'free_flow';
  const key = String(raw);
  if (!TRAFFIC_PROFILES[key]) throw new Error(`cvrp: unknown trafficProfile "${key}" (expected ${TRAFFIC_PROFILE_ORDER.join(', ')})`);
  return key;
}

/** Validate an objective name; undefined / null / '' mean 'distance'. */
export function readOptimizeBy(raw) {
  if (raw === undefined || raw === null || raw === '') return 'distance';
  const key = String(raw);
  if (!OPTIMIZE_BY.includes(key)) throw new Error(`cvrp: unknown optimizeBy "${key}" (expected distance, duration or cost)`);
  return key;
}

const hasLatLng = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/**
 * Directed traffic factor of the leg a -> b for a profile, plus the corridor that
 * set it (null when the urban / intercity profile factor applies).
 */
export function legTrafficFactor(a, b, profile) {
  const key = readTrafficProfile(profile);
  const prof = TRAFFIC_PROFILES[key];
  if (!hasLatLng(a) || !hasLatLng(b)) return { factor: prof.urban, corridor: null };
  let best = null;
  for (const c of TRAFFIC_CORRIDORS) {
    if (!inBox(a, c.bbox) || !inBox(b, c.bbox)) continue;
    const sa = c.side(a);
    const sb = c.side(b);
    if (sa === sb) continue;
    const f = c.factors[key][sa === 'A' ? 'AB' : 'BA'];
    if (!best || f > best.factor) best = { factor: f, corridor: c.key, direction: `${sa}${sb}` };
  }
  if (best) return best;
  const urban = TRAFFIC_METROS.some((m) => inBox(a, m.bbox) && inBox(b, m.bbox));
  return { factor: urban ? prof.urban : prof.intercity, corridor: null };
}

/**
 * Apply a profile to a free-flow duration matrix (minutes, (n+1) x (n+1), depot
 * first). points: the depot and the stops ({ lat, lng }; plane points get the
 * urban factor). Accepts nested arrays or a flat Float64Array of size m * m and
 * returns the same shape.
 *   returns { durationMatrix, factors (flat m*m), profile, source, corridorLegs }
 */
export function applyTrafficProfile(durations, points, profile = 'free_flow') {
  const key = readTrafficProfile(profile);
  const m = points.length;
  const flat = ArrayBuffer.isView(durations);
  const factors = new Float64Array(m * m);
  let corridorLegs = 0;
  const out = flat ? new Float64Array(m * m) : [];
  for (let a = 0; a < m; a++) {
    const row = flat ? null : [];
    for (let b = 0; b < m; b++) {
      const base = flat ? durations[a * m + b] : Number(durations[a][b]);
      let f = 1;
      if (a !== b && key !== 'free_flow') {
        const leg = legTrafficFactor(points[a], points[b], key);
        f = leg.factor;
        if (leg.corridor) corridorLegs++;
      }
      factors[a * m + b] = a === b ? 1 : f;
      const v = a === b ? 0 : base * f;
      if (flat) out[a * m + b] = v;
      else row.push(v);
    }
    if (!flat) out.push(row);
  }
  return { durationMatrix: out, factors, profile: key, source: 'corridor-model', corridorLegs };
}

/** 'free' | 'moderate' | 'heavy' for a traffic / free-flow ratio. */
export function congestionLevel(ratio) {
  if (!(ratio >= CONGESTION_MODERATE)) return 'free';
  return ratio >= CONGESTION_HEAVY ? 'heavy' : 'moderate';
}

/**
 * Next future occurrence (ISO 8601, UTC) of a profile's clock time in Türkiye
 * (UTC+3, no daylight saving since 2016). free_flow has no clock: null.
 *   now: Date or epoch ms (default Date.now())
 */
export function departureTimeFor(profile, now = Date.now()) {
  const key = readTrafficProfile(profile);
  const clock = TRAFFIC_PROFILES[key].clock;
  if (!clock) return null;
  const t = typeof now === 'number' ? now : now.getTime();
  const [h, min] = clock.split(':').map(Number);
  const local = new Date(t + 3 * 3600 * 1000); // wall clock of Türkiye, read with getUTC*
  let target = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, min) - 3 * 3600 * 1000;
  if (target <= t + 60 * 1000) target += 24 * 3600 * 1000;
  return new Date(target).toISOString();
}

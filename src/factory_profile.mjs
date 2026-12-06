// SPDX-License-Identifier: Apache-2.0
import { normaliseMarble, MARBLE_PRESETS } from './compilers/marble.mjs';
import { CVRP_PRESETS } from './compilers/cvrp_presets.mjs';
import { TRAFFIC_PROFILES } from './compilers/traffic.mjs';
import { clockMinutes, deliveryFields } from './compilers/delivery_windows.mjs';

export const FACTORY_PROFILE_KEY = 'quboforge_factory_profile_v1';
export const FACTORY_PROFILE_MAX_BYTES = 1024 * 1024;
const fail = () => { throw new Error('Fabrika profili geçersiz veya sürümü desteklenmiyor.'); };
const object = v => { if (!v || typeof v !== 'object' || Array.isArray(v)) fail(); return v; };
const number = (v, min, max, integer = false) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) fail();
  return v;
};
const text = (v, max = 200) => { if (typeof v !== 'string' || v.length > max) fail(); return v; };
const boolean = v => { if (typeof v !== 'boolean') fail(); return v; };
const choice = (v, values) => { if (!values.includes(v)) fail(); return v; };
const time = v => { text(v, 5); if (v !== '' && !/^\d{2}:\d{2}$/.test(v)) fail(); clockMinutes(v); return v; };
const point = v => { object(v); return { label: text(v.label), lat: number(v.lat, -90, 90), lng: number(v.lng, -180, 180) }; };

/** Validate completely before applying; rebuild an allowlisted object, never merge imported keys. */
export function validateFactoryProfile(value) {
  const p = object(value);
  if (p.version !== 1) fail();
  const m = object(p.marble), f = object(p.fleet);
  if (!Array.isArray(m.parts) || !m.parts.length || m.parts.length > 500) fail();
  const marble = {
    preset: choice(m.preset, Object.keys(MARBLE_PRESETS)), w: number(m.w, 1, 2000), h: number(m.h, 1, 2000),
    kerfMm: number(m.kerfMm, 4, 6), trimMm: number(m.trimMm, 0, 500), price: number(m.price, 0, 1e7), veinLock: boolean(m.veinLock),
    defect: m.defect === null ? null : Object.fromEntries(['x', 'y', 'w', 'h'].map(k => [k, number(object(m.defect)[k], 0, 2000)])),
    parts: m.parts.map(v => { const a = object(v); return { id: text(a.id), label: text(a.label), w: number(a.w, .1, 2000), h: number(a.h, .1, 2000), qty: number(a.qty, 1, 500, true), veinLock: boolean(a.veinLock) }; }),
  };
  normaliseMarble(marble); // Shared trim, defect bounds, unique ids and total-piece limits.
  const fleet = {
    preset: choice(f.preset, Object.keys(CVRP_PRESETS)), kind: choice(f.kind, ['geo', 'grid']),
    vehicles: number(f.vehicles, 1, 5, true), capacity: number(f.capacity, 1, 1e6),
    customers: number(f.customers, 8, 40, true), seed: number(f.seed, 1, 999999, true),
    objective: choice(f.objective, ['distance', 'duration', 'cost']), traffic: choice(f.traffic, Object.keys(TRAFFIC_PROFILES)),
    departureClock: time(f.departureClock), fuel: number(f.fuel, 0, 1000), fuelPrice: number(f.fuelPrice, 0, 1e6),
    driverCost: number(f.driverCost, 0, 1e6), days: number(f.days, 1, 366, true), fx: number(f.fx, 1, 1e6),
    depot: null, stops: [],
  };
  if (!fleet.departureClock || CVRP_PRESETS[fleet.preset].kind !== fleet.kind) fail();
  if (fleet.kind === 'geo') {
    fleet.depot = point(f.depot);
    if (!Array.isArray(f.stops) || f.stops.length < 2 || f.stops.length > 39) fail();
    fleet.stops = f.stops.map(v => {
      const s = { ...point(v), demand: number(v.demand, 0, 100000), windowStart: time(v.windowStart), windowEnd: time(v.windowEnd), serviceMin: number(v.serviceMin, 0, 480) };
      deliveryFields(s);
      return s;
    });
  }
  return { version: 1, marble, fleet };
}

export function serializeFactoryProfile(profile) {
  return JSON.stringify(validateFactoryProfile(profile), null, 2);
}
export function parseFactoryProfile(json) {
  if (typeof json !== 'string' || json.length > FACTORY_PROFILE_MAX_BYTES) fail();
  return validateFactoryProfile(JSON.parse(json));
}

/** Session fallback also works when accessing localStorage itself throws. */
export function createFactoryProfileStore(getStorage = () => globalThis.localStorage) {
  let session = null;
  return {
    save(profile) {
      const json = serializeFactoryProfile(profile);
      session = json;
      try { getStorage().setItem(FACTORY_PROFILE_KEY, json); return { persisted: true }; }
      catch { return { persisted: false }; }
    },
    load() {
      let json;
      // The latest session save must win over an older value after quota failure.
      try { json = session ?? getStorage().getItem(FACTORY_PROFILE_KEY); } catch { json = session; }
      return json ? parseFactoryProfile(json) : null;
    },
  };
}

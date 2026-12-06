import { clockMinutes, deliveryFields, scheduleRoute, improveWindows } from './delivery_windows.mjs';
// SPDX-License-Identifier: Apache-2.0
// Capacitated vehicle routing compiler (cluster-first, route-second).
//
// Assignment QUBO over x_{i,k} = 1 if customer i is served by vehicle k:
//
//   H = A * sum_i (sum_k x_ik - 1)^2                        one vehicle per customer
//     + B * sum_k ((sum_i q_i x_ik [+ slack_k] - T) / C)^2  capacity term
//     + D * sum_k sum_{i<j} d_ij x_ik x_jk                  compact clusters
//
// capacityMode 'balance' (default): T = total demand / K, no slack variables.
//   A soft load-balancing surrogate; exact feasibility is enforced when decoding.
// capacityMode 'slack': T = C with binary slack bits per vehicle, i.e. the exact
//   inequality sum_i q_i x_ik <= C written as an equality.
//
// After solving, each customer is assigned to exactly one vehicle, capacity
// violations are repaired by cheapest moves, and each cluster is routed with a
// nearest-neighbour tour improved by 2-opt.
//
// Distances (v0.3.0). normaliseInstance accepts three kinds of input:
//   - plane coordinates { x, y } in km (Euclidean distance),
//   - geographic coordinates { lat, lng } (great-circle km, optionally multiplied
//     by input.roadFactor, e.g. TR_ROAD_FACTOR = 1.28 for Turkish roads),
//   - an explicit road matrix input.distanceMatrix ((n+1) x (n+1) km, depot first),
//     which may be asymmetric (one-way streets, bridge and ferry crossings), plus
//     an optional input.durationMatrix in minutes.
// Route lengths always follow the direction of travel. The QUBO and the
// clustering use the symmetrised distance (d_ij + d_ji) / 2, which is identical to
// d_ij for symmetric inputs. 2-opt computes the exact directed length change of a
// reversed segment, so it never lengthens a route on asymmetric matrices either.
//
// Traffic-aware routing (v0.3.1). Options (or instance fields) of normaliseInstance
// and solveCvrp:
//   optimizeBy        'distance' (default) | 'duration' | 'cost'
//                     The QUBO, the clustering, the nearest-neighbour tours and
//                     2-opt all run on the chosen weight matrix W:
//                       distance  W = km
//                       duration  W = minutes in traffic (durationMatrix after the profile)
//                       cost      W = km * fuelCostPerKm + min * driverCostPerMin  (TL)
//   trafficProfile    'free_flow' (default) | 'morning_rush' | 'midday' | 'evening_rush' | 'night'
//                     applied to the free-flow durationMatrix with the directed
//                     corridor model of traffic.mjs (Bosphorus, OSTİM / Eskişehir
//                     Yolu, Kemalpaşa, Altınyol). Not applied when
//                     input.trafficSource === 'google-live' (the durations already
//                     contain live / predicted traffic; input.staticDurationMatrix
//                     then gives the free-flow reference).
//   fuelCostPerKm     TL per km (default 18.5)
//   driverCostPerMin  TL per minute of driver and vehicle time (default 9.0)
// Without a durationMatrix the free-flow durations are estimated from the
// distances at ESTIMATE_SPEED_KMH. Every plan reports distance (km), durationMin,
// freeFlowMin, trafficDelayMin and estimatedCostTl, whatever the objective. The
// classical baseline is the traffic-blind nearest-neighbour plan on km (what a
// dispatcher does by hand), so savedMinutes / savedTl measure what traffic-aware
// planning gains. With optimizeBy 'duration' or 'cost' the distance-optimised plan
// and the baseline (2-opt re-optimised on W) are decoded as extra candidates: the
// returned plan is never worse on the chosen objective than either of them.

import { createQubo, quboToIsing, quboEnergy, spinsToBits } from '../qubo_ising.mjs';
import { simulatedBifurcation } from '../sb.mjs';
import { simulatedAnnealing, tabuSearch } from '../baselines.mjs';
import { makeRng, now } from '../rng.mjs';
import { CVRP_PRESETS, CVRP_PRESET_ORDER, TR_GAZETTEER } from './cvrp_presets.mjs';
import {
  TRAFFIC_PROFILES,
  TRAFFIC_PROFILE_ORDER,
  TRAFFIC_CORRIDORS,
  TRAFFIC_METROS,
  OPTIMIZE_BY,
  DEFAULT_FUEL_COST_PER_KM,
  DEFAULT_DRIVER_COST_PER_MIN,
  CONGESTION_MODERATE,
  CONGESTION_HEAVY,
  readTrafficProfile,
  readOptimizeBy,
  legTrafficFactor,
  applyTrafficProfile,
  congestionLevel,
  departureTimeFor,
} from './traffic.mjs';

export { CVRP_PRESETS, CVRP_PRESET_ORDER, TR_GAZETTEER };
export {
  TRAFFIC_PROFILES,
  TRAFFIC_PROFILE_ORDER,
  TRAFFIC_CORRIDORS,
  TRAFFIC_METROS,
  OPTIMIZE_BY,
  DEFAULT_FUEL_COST_PER_KM,
  DEFAULT_DRIVER_COST_PER_MIN,
  CONGESTION_MODERATE,
  CONGESTION_HEAVY,
  readTrafficProfile,
  readOptimizeBy,
  legTrafficFactor,
  applyTrafficProfile,
  congestionLevel,
  departureTimeFor,
};

/** Mean Earth radius (IUGG) in km. */
export const EARTH_RADIUS_KM = 6371.0088;

/** Detour factor of the Turkish road network over the great-circle distance (fallback estimate). */
export const TR_ROAD_FACTOR = 1.28;

/** Average speed (km/h) used to estimate durations when no duration matrix is given. */
export const ESTIMATE_SPEED_KMH = 40;

// Frozen opening recipe: coordinate-based distance estimate + documented midday model.
// Both plans use identical demand, capacities, traffic and monetary assumptions.
export const INDUSTRIAL_ROUTING_DEFAULTS = {
  preset: 'istanbul_osb', optimizeBy: 'cost', trafficProfile: 'midday', trafficFuel: true,
  fuelCostPerKm: 6.6, driverCostPerMin: 9, seed: 1,
  sb: { steps: 400, nTrajectories: 24 },
};

/** Great-circle distance in km between two { lat, lng } points (haversine formula). */
export function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

const present = (v) => v !== undefined && v !== null && v !== '';

function readPoint(p, what) {
  if (!p || typeof p !== 'object') throw new Error(`cvrp: ${what} is not an object`);
  const out = {};
  const lat = present(p.lat) ? p.lat : p.latitude;
  const lng = present(p.lng) ? p.lng : present(p.lon) ? p.lon : p.longitude;
  if (present(lat) && present(lng)) {
    out.lat = Number(lat);
    out.lng = Number(lng);
    if (!(Math.abs(out.lat) <= 90) || !(Math.abs(out.lng) <= 180)) throw new Error(`cvrp: ${what} has an invalid latitude/longitude`);
  }
  if (present(p.x) && present(p.y)) {
    out.x = Number(p.x);
    out.y = Number(p.y);
  }
  return out;
}

function readMatrix(raw, m, name) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length !== m) throw new Error(`cvrp: ${name} must be a ${m} x ${m} matrix (depot first, then the customers)`);
  const out = new Float64Array(m * m);
  for (let a = 0; a < m; a++) {
    const row = raw[a];
    if (!(Array.isArray(row) || ArrayBuffer.isView(row)) || row.length !== m) throw new Error(`cvrp: ${name} row ${a} must have ${m} entries`);
    for (let b = 0; b < m; b++) {
      const v = Number(row[b]);
      if (!Number.isFinite(v) || v < 0) throw new Error(`cvrp: ${name}[${a}][${b}] must be a finite, non-negative number`);
      out[a * m + b] = a === b ? 0 : v;
    }
  }
  return out;
}

function readCost(raw, fallback, name) {
  if (!present(raw)) return fallback;
  const v = Number(raw);
  if (!(Number.isFinite(v) && v >= 0)) throw new Error(`cvrp: ${name} must be a finite, non-negative number`);
  return v;
}

function isSymmetric(mat, m) {
  for (let a = 0; a < m; a++) {
    for (let b = a + 1; b < m; b++) {
      if (Math.abs(mat[a * m + b] - mat[b * m + a]) > 1e-9) return false;
    }
  }
  return true;
}

export function normaliseInstance(input, options = {}) {
  if (!input || typeof input !== 'object' || !input.depot || !Array.isArray(input.customers)) {
    throw new Error('cvrp: expected { depot, customers, vehicles, capacity }');
  }
  const opt = options && typeof options === 'object' ? options : {};
  const optimizeBy = readOptimizeBy(present(opt.optimizeBy) ? opt.optimizeBy : input.optimizeBy);
  const fuelCostPerKm = readCost(present(opt.fuelCostPerKm) ? opt.fuelCostPerKm : input.fuelCostPerKm, DEFAULT_FUEL_COST_PER_KM, 'fuelCostPerKm');
  const driverCostPerMin = readCost(present(opt.driverCostPerMin) ? opt.driverCostPerMin : input.driverCostPerMin, DEFAULT_DRIVER_COST_PER_MIN, 'driverCostPerMin');
  const live = input.trafficSource === 'google-live';
  const requestedProfile = readTrafficProfile(present(opt.trafficProfile) ? opt.trafficProfile : input.trafficProfile);
  const depot = readPoint(input.depot, 'depot');
  if (present(input.depot.label)) depot.label = String(input.depot.label);
  const customers = input.customers.map((c, i) => {
    const out = { id: c && present(c.id) ? c.id : i + 1, ...readPoint(c, `customer ${i + 1}`), demand: Number(c.demand) };
    if (present(c.label)) out.label = String(c.label);
    if (present(c.address)) out.address = String(c.address);
    Object.assign(out, deliveryFields(c));
    return out;
  });
  const vehicles = Math.floor(Number(input.vehicles));
  const capacity = Number(input.capacity);
  if (!(vehicles >= 1)) throw new Error('cvrp: at least one vehicle is required');
  if (!(capacity > 0)) throw new Error('cvrp: capacity must be positive');
  if (!customers.length) throw new Error('cvrp: no customers');
  const n = customers.length;
  const m = n + 1;
  // Node 0 is the depot; customer i is node i + 1.
  const pts = [depot, ...customers];
  const given = readMatrix(input.distanceMatrix, m, 'distanceMatrix');
  const duration = readMatrix(input.durationMatrix, m, 'durationMatrix');
  const geo = pts.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const plane = pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const roadFactor = present(input.roadFactor) ? Number(input.roadFactor) : 1;
  if (!(roadFactor > 0)) throw new Error('cvrp: roadFactor must be positive');
  let total = 0;
  for (const c of customers) {
    if (!(c.demand >= 0) || (!given && !geo && !(Number.isFinite(c.x) && Number.isFinite(c.y)))) throw new Error('cvrp: malformed customer');
    if (c.demand > capacity) throw new Error(`cvrp: customer ${c.id} demand exceeds the vehicle capacity`);
    total += c.demand;
  }
  if (!given && !geo && !plane) throw new Error('cvrp: malformed depot');
  // Plane coordinates for drawing: an equirectangular projection around the depot (km).
  if (geo) {
    const kx = 111.32 * Math.cos((depot.lat * Math.PI) / 180);
    for (const p of pts) {
      if (!(Number.isFinite(p.x) && Number.isFinite(p.y))) {
        p.x = (p.lng - depot.lng) * kx;
        p.y = (p.lat - depot.lat) * 110.574;
      }
    }
  } else {
    for (const p of pts) {
      if (!(Number.isFinite(p.x) && Number.isFinite(p.y))) {
        p.x = 0;
        p.y = 0;
      }
    }
  }
  let dist = given;
  let metric = 'matrix';
  if (!dist) {
    dist = new Float64Array(m * m);
    metric = geo ? 'haversine' : 'euclidean';
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < m; b++) {
        dist[a * m + b] = geo ? haversineKm(pts[a], pts[b]) * roadFactor : Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y);
      }
    }
  }
  const symmetric = isSymmetric(dist, m);

  // Free-flow durations: the given matrix (or the static one of a live answer), else
  // an estimate from the distances. Traffic: live durations as given, otherwise the
  // corridor model of the requested profile.
  const staticDuration = readMatrix(input.staticDurationMatrix, m, 'staticDurationMatrix');
  let durationSource = 'matrix';
  let freeFlow = live && staticDuration ? staticDuration : duration;
  if (!freeFlow) {
    durationSource = 'estimate';
    freeFlow = new Float64Array(m * m);
    for (let k = 0; k < m * m; k++) freeFlow[k] = (60 * dist[k]) / ESTIMATE_SPEED_KMH;
  }
  let traffic;
  const trafficProfile = requestedProfile;
  let trafficSource = 'none';
  if (live && duration) {
    traffic = duration;
    trafficSource = 'google-live';
  } else if (requestedProfile === 'free_flow') {
    traffic = freeFlow;
  } else {
    traffic = applyTrafficProfile(freeFlow, pts, requestedProfile).durationMatrix;
    trafficSource = 'corridor-model';
  }

  const trafficFuel = Boolean(opt.trafficFuel ?? input.trafficFuel);
  const fuelKm = Float64Array.from(dist, (km, k) => km * (trafficFuel && freeFlow[k] > 0 ? 1 + Math.max(-.2, Math.min(2, traffic[k] / freeFlow[k] - 1)) * .12 : 1));
  const departureClock = input.departureClock || TRAFFIC_PROFILES[trafficProfile].clock || '08:00';
  const departureMin = clockMinutes(departureClock);
  const hasWindows = customers.some(c => c.windowStart !== null || c.windowEnd !== null || c.serviceMin > 0);
  let weight = dist;
  if (optimizeBy === 'duration') weight = traffic;
  else if (optimizeBy === 'cost') {
    weight = new Float64Array(m * m);
    for (let k = 0; k < m * m; k++) weight[k] = fuelKm[k] * fuelCostPerKm + traffic[k] * driverCostPerMin;
  }
  const wSym = weight === dist ? symmetric : isSymmetric(weight, m);
  return {
    depot,
    customers,
    vehicles,
    capacity,
    totalDemand: total,
    n,
    dist,
    m,
    metric,
    geo,
    symmetric,
    duration: traffic,
    freeFlow,
    hasDurations: Boolean(duration),
    durationSource,
    roadFactor,
    optimizeBy,
    trafficProfile,
    trafficSource,
    fuelCostPerKm,
    driverCostPerMin,
    weight,
    weightSymmetric: wSym,
    trafficFuel, fuelKm, departureClock, departureMin, hasWindows,
  };
}

const D = (inst, a, b) => inst.dist[a * inst.m + b];
/** Objective weight of the leg a -> b (km, minutes or TL; the distance for plain instances). */
const W = (inst, a, b) => (inst.weight || inst.dist)[a * inst.m + b];
const weightSymmetric = (inst) => (inst.weight && inst.weight !== inst.dist ? inst.weightSymmetric !== false : inst.symmetric !== false);
/** Symmetrised weight used by the QUBO and the clustering (exactly w_ab when the matrix is symmetric). */
const S = (inst, a, b) => (weightSymmetric(inst) ? W(inst, a, b) : 0.5 * (W(inst, a, b) + W(inst, b, a)));

/** Directed length of a route in km. */
export function routeLength(inst, route) {
  if (!route.length) return 0;
  let len = D(inst, 0, route[0] + 1);
  for (let k = 1; k < route.length; k++) len += D(inst, route[k - 1] + 1, route[k] + 1);
  return len + D(inst, route[route.length - 1] + 1, 0);
}

/** Directed objective value of a route (km, minutes or TL by inst.optimizeBy). */
export function routeCost(inst, route) {
  if (!route.length) return 0;
  let c = W(inst, 0, route[0] + 1);
  for (let k = 1; k < route.length; k++) c += W(inst, route[k - 1] + 1, route[k] + 1);
  return c + W(inst, route[route.length - 1] + 1, 0);
}

function sumOver(mat, m, route) {
  if (!route.length) return 0;
  let t = mat[route[0] + 1];
  for (let k = 1; k < route.length; k++) t += mat[(route[k - 1] + 1) * m + route[k] + 1];
  return t + mat[(route[route.length - 1] + 1) * m];
}

/** Driving time of a route in minutes (in traffic), or null when the instance has no durations. */
export function routeDuration(inst, route) {
  if (!inst.duration) return null;
  return sumOver(inst.duration, inst.m, route);
}

/** Free-flow driving time of a route in minutes, or null when the instance has no durations. */
export function routeFreeFlowDuration(inst, route) {
  const mat = inst.freeFlow || inst.duration;
  if (!mat) return null;
  return sumOver(mat, inst.m, route);
}

const costOf = (inst, km, min) => km * (inst.fuelCostPerKm ?? DEFAULT_FUEL_COST_PER_KM) + min * (inst.driverCostPerMin ?? DEFAULT_DRIVER_COST_PER_MIN);

/** Per-leg distances, durations and congestion depot -> stop 1 -> ... -> depot. */
function routeLegs(inst, route) {
  const nodes = [0, ...route.map((i) => i + 1), 0];
  const legs = [];
  for (let k = 1; k < nodes.length; k++) {
    const at = nodes[k - 1] * inst.m + nodes[k];
    const leg = { km: inst.dist[at] };
    if (inst.duration) {
      leg.min = inst.duration[at];
      const free = inst.freeFlow ? inst.freeFlow[at] : leg.min;
      leg.freeMin = free;
      leg.delayMin = leg.min - free;
      leg.fuelKm = inst.fuelKm?.[at] ?? leg.km;
      leg.congestion = free > 0 ? congestionLevel(leg.min / free) : 'free';
    }
    legs.push(leg);
  }
  return legs;
}

function summarise(inst, routes, method, extra = {}) {
  const kept = routes.filter((r) => r.length > 0);
  const details = kept.map((r) => {
    const out = {
      stops: r.map((i) => inst.customers[i].id),
      indices: r.slice(),
      load: r.reduce((a, i) => a + inst.customers[i].demand, 0),
      distance: routeLength(inst, r),
    };
    if (inst.duration) {
      out.durationMin = routeDuration(inst, r);
      out.freeFlowMin = routeFreeFlowDuration(inst, r);
      out.trafficDelayMin = out.durationMin - out.freeFlowMin;
out.fuelKm = sumOver(inst.fuelKm || inst.dist, inst.m, r);
      out.schedule = scheduleRoute(inst, r);
      out.elapsedMin = out.schedule.elapsedMin;
      out.estimatedCostTl = costOf(inst, out.fuelKm, out.elapsedMin);
    }
    if (inst.geo || inst.duration || inst.metric === 'matrix') out.legs = routeLegs(inst, r);
    return out;
  });
  const plan = {
    method,
    routes: details,
    vehiclesUsed: details.length,
    distance: details.reduce((a, r) => a + r.distance, 0),
    maxLoad: details.reduce((a, r) => Math.max(a, r.load), 0),
    ...extra,
  };
  if (inst.duration) {
    plan.durationMin = details.reduce((a, r) => a + r.durationMin, 0);
    plan.freeFlowMin = details.reduce((a, r) => a + r.freeFlowMin, 0);
    plan.trafficDelayMin = plan.durationMin - plan.freeFlowMin;
    plan.fuelKm = details.reduce((a, r) => a + r.fuelKm, 0);
    plan.elapsedMin = details.reduce((a, r) => a + r.elapsedMin, 0);
    plan.waitingMin = details.reduce((a, r) => a + r.schedule.waitingMin, 0);
    plan.lateMin = details.reduce((a, r) => a + r.schedule.lateMin, 0);
    plan.estimatedCostTl = details.reduce((a, r) => a + r.estimatedCostTl, 0);
    plan.congestedLegs = details.reduce((a, r) => a + r.legs.filter((l) => l.congestion === 'heavy').length, 0);
  }
  plan.objectiveValue = inst.optimizeBy === 'cost' ? plan.estimatedCostTl : inst.optimizeBy === 'duration' && inst.hasWindows ? plan.elapsedMin : kept.reduce((a, r) => a + routeCost(inst, r), 0);
  return plan;
}

// -------------------------------------------------------------- route tools

/** Nearest-neighbour tour of a cluster on the objective weights. */
export function nearestNeighbourTour(inst, members) {
  const left = new Set(members);
  const route = [];
  let cur = 0;
  while (left.size) {
    let best = -1;
    let bestD = Infinity;
    for (const i of left) {
      const d = W(inst, cur, i + 1);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    route.push(best);
    left.delete(best);
    cur = best + 1;
  }
  return route;
}

/** 2-opt on an explicit flat m x m matrix (see twoOpt). */
function twoOptOn(inst, route, mat, symmetric) {
  const m = inst.m;
  const X = (a, b) => mat[a * m + b];
  const r = route.slice();
  const len = r.length;
  const asym = !symmetric;
  if (len < (asym ? 2 : 3)) return r;
  const node = (k) => (k < 0 || k >= len ? 0 : r[k] + 1);
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < len - 1; i++) {
      for (let j = i + 1; j < len; j++) {
        const a = node(i - 1);
        const b = node(i);
        const c = node(j);
        const d = node(j + 1);
        let delta = X(a, c) + X(b, d) - X(a, b) - X(c, d);
        if (asym) {
          for (let k = i; k < j; k++) delta += X(r[k + 1] + 1, r[k] + 1) - X(r[k] + 1, r[k + 1] + 1);
        }
        if (delta < -1e-9) {
          for (let lo = i, hi = j; lo < hi; lo++, hi--) {
            const tmp = r[lo];
            r[lo] = r[hi];
            r[hi] = tmp;
          }
          improved = true;
        }
      }
    }
  }
  // Every accepted move strictly lowers the route weight; this guard only protects
  // against floating-point drift on degenerate matrices.
  if (asym) {
    const total = (list) => {
      let s = X(0, list[0] + 1);
      for (let k = 1; k < list.length; k++) s += X(list[k - 1] + 1, list[k] + 1);
      return s + X(list[list.length - 1] + 1, 0);
    };
    if (total(r) > total(route)) return route.slice();
  }
  return r;
}

/**
 * 2-opt with the depot fixed at both ends; first-improvement until a local optimum,
 * on the objective weights (the distance unless optimizeBy says otherwise).
 * On an asymmetric matrix reversing r[i..j] also reverses the direction of every
 * edge inside the segment, so that change is added to the move delta: the move is
 * only taken when the true directed route weight drops.
 */
export function twoOpt(inst, route) {
  return twoOptOn(inst, route, inst.weight || inst.dist, weightSymmetric(inst));
}

// ------------------------------------------------------------------ baseline

/**
 * Classical nearest-neighbour CVRP: each vehicle repeatedly drives to the
 * closest unserved customer that still fits, then returns to the depot.
 *   byDistance true: on km whatever the objective (the traffic-blind baseline)
 */
export function nearestNeighbourCvrp(inst, { byDistance = false } = {}) {
  const left = new Set(inst.customers.map((_, i) => i));
  const routes = [];
  const near = byDistance ? D : W;
  while (left.size) {
    const route = [];
    let load = 0;
    let cur = 0;
    for (;;) {
      let best = -1;
      let bestD = Infinity;
      for (const i of left) {
        if (load + inst.customers[i].demand > inst.capacity + 1e-9) continue;
        const d = near(inst, cur, i + 1);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best < 0) break;
      route.push(best);
      left.delete(best);
      load += inst.customers[best].demand;
      cur = best + 1;
    }
    routes.push(route);
  }
  return routes;
}

// ----------------------------------------------------------------------- QUBO

export function buildCvrpQubo(inst, options = {}) {
  const { n, vehicles: K, capacity: C } = inst;
  const mode = options.capacityMode || 'balance';
  let meanD = 0;
  let pairs = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      meanD += S(inst, i + 1, j + 1);
      pairs++;
    }
  }
  meanD = pairs ? meanD / pairs : 1;
  if (!(meanD > 0)) meanD = 1;
  const perCluster = n / K;
  const wDist = options.distanceWeight ?? 1;
  // The largest normalised distance is below ~2.8 (diagonal / mean), so leaving a
  // customer unassigned can never pay for itself with A = 3 * (customers per vehicle).
  const A = options.assignPenalty ?? 3 * wDist * perCluster;
  const B = options.capacityPenalty ?? 2.0 * wDist * perCluster * K;
  const slackBits = mode === 'slack' ? Math.max(1, Math.ceil(Math.log2(C + 1))) : 0;
  const size = n * K + K * slackBits;
  const qubo = createQubo(size, 0);
  const Q = qubo.Q;
  const v = (i, k) => i * K + k;
  const add = (a, b, w) => {
    if (a === b) Q[a * size + a] += w;
    else {
      Q[a * size + b] += 0.5 * w;
      Q[b * size + a] += 0.5 * w;
    }
  };
  // A * (sum_k x_ik - 1)^2 = A * (-sum_k x_ik + 2 sum_{k<l} x_ik x_il + 1)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < K; k++) {
      add(v(i, k), v(i, k), -A);
      for (let l = k + 1; l < K; l++) add(v(i, k), v(i, l), 2 * A);
    }
    qubo.offset += A;
  }
  // B * ((sum_t coef_t z_t - T) / C)^2
  const target = mode === 'slack' ? C : inst.totalDemand / K;
  const scale = B / (C * C);
  for (let k = 0; k < K; k++) {
    const terms = [];
    for (let i = 0; i < n; i++) terms.push([v(i, k), inst.customers[i].demand]);
    for (let b = 0; b < slackBits; b++) terms.push([n * K + k * slackBits + b, 2 ** b]);
    for (let a = 0; a < terms.length; a++) {
      const [va, ca] = terms[a];
      add(va, va, scale * (ca * ca - 2 * target * ca));
      for (let b = a + 1; b < terms.length; b++) add(va, terms[b][0], scale * 2 * ca * terms[b][1]);
    }
    qubo.offset += scale * target * target;
  }
  // D * sum_k sum_{i<j} (d_ij / mean d) x_ik x_jk
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const w = (wDist * S(inst, i + 1, j + 1)) / meanD;
      for (let k = 0; k < K; k++) add(v(i, k), v(j, k), w);
    }
  }
  return { qubo, variables: size, slackBits, penalties: { A, B, distanceWeight: wDist }, mode };
}

// --------------------------------------------------------------------- decode

function centroidCost(inst, members, i) {
  // Mean distance from customer i to the members of a cluster (depot if empty).
  if (!members.length) return S(inst, 0, i + 1);
  let acc = 0;
  for (const j of members) acc += S(inst, i + 1, j + 1);
  return acc / members.length;
}

/**
 * Turn a bit vector into a feasible assignment: exactly one vehicle per
 * customer and no vehicle above capacity. Returns clusters and repair counts.
 */
export function decodeAssignment(inst, x) {
  const { n, vehicles: K, capacity: C } = inst;
  const clusters = Array.from({ length: K }, () => []);
  const loads = new Float64Array(K);
  const pending = [];
  let conflicts = 0;
  for (let i = 0; i < n; i++) {
    const on = [];
    for (let k = 0; k < K; k++) if (x[i * K + k]) on.push(k);
    if (on.length === 1) {
      clusters[on[0]].push(i);
      loads[on[0]] += inst.customers[i].demand;
    } else {
      conflicts++;
      pending.push({ i, options: on.length ? on : null });
    }
  }
  for (const { i, options } of pending) {
    const q = inst.customers[i].demand;
    let best = -1;
    let bestCost = Infinity;
    for (const pool of [options, null]) {
      const candidates = pool || Array.from({ length: K }, (_, k) => k);
      for (const k of candidates) {
        if (loads[k] + q > C + 1e-9) continue;
        const cost = centroidCost(inst, clusters[k], i);
        if (cost < bestCost) {
          bestCost = cost;
          best = k;
        }
      }
      if (best >= 0) break;
    }
    if (best < 0) {
      // No vehicle has room right now: park on the least loaded one, repaired below.
      best = 0;
      for (let k = 1; k < K; k++) if (loads[k] < loads[best]) best = k;
    }
    clusters[best].push(i);
    loads[best] += q;
  }
  // Capacity repair: move the cheapest customer out of an overloaded vehicle.
  let moves = 0;
  for (let guard = 0; guard < 4 * n; guard++) {
    let over = -1;
    for (let k = 0; k < K; k++) if (loads[k] > C + 1e-9 && (over < 0 || loads[k] > loads[over])) over = k;
    if (over < 0) break;
    let best = null;
    for (const i of clusters[over]) {
      const q = inst.customers[i].demand;
      const own = centroidCost(inst, clusters[over].filter((j) => j !== i), i);
      for (let k = 0; k < K; k++) {
        if (k === over || loads[k] + q > C + 1e-9) continue;
        const cost = centroidCost(inst, clusters[k], i) - own;
        if (!best || cost < best.cost) best = { i, k, cost };
      }
    }
    if (!best) break;
    clusters[over] = clusters[over].filter((j) => j !== best.i);
    clusters[best.k].push(best.i);
    const q = inst.customers[best.i].demand;
    loads[over] -= q;
    loads[best.k] += q;
    moves++;
  }
  // Last resort (bin-packing dead end): spill the overflow to an extra vehicle.
  let extraVehicles = 0;
  for (let k = 0; k < K; k++) {
    while (loads[k] > C + 1e-9) {
      const i = clusters[k].pop();
      const q = inst.customers[i].demand;
      loads[k] -= q;
      let spill = -1;
      for (let e = K; e < clusters.length; e++) {
        const load = clusters[e].reduce((a, j) => a + inst.customers[j].demand, 0);
        if (load + q <= C + 1e-9) {
          spill = e;
          break;
        }
      }
      if (spill < 0) {
        clusters.push([]);
        spill = clusters.length - 1;
        extraVehicles++;
      }
      clusters[spill].push(i);
    }
  }
  return { clusters, conflicts, moves, extraVehicles };
}

// ----------------------------------------------------------------- validation

export function validateCvrp(input, solution) {
  const inst = input.dist ? input : normaliseInstance(input);
  const errors = [];
  const visits = new Int32Array(inst.n);
  let capacityViolations = 0, windowViolations = 0;
  if (solution.routes.length > inst.vehicles) errors.push('Requested fleet size exceeded');
  for (const r of solution.routes) {
    let load = 0;
    for (const i of r.indices) {
      if (!(i >= 0 && i < inst.n)) {
        errors.push(`unknown customer index ${i}`);
        continue;
      }
      visits[i]++;
      load += inst.customers[i].demand;
    }
    if (load > inst.capacity + 1e-9) {
      capacityViolations++;
      errors.push(`route load ${load} exceeds capacity ${inst.capacity}`);
    }
    if (inst.hasWindows && scheduleRoute(inst, r.indices).lateMin > 1e-6) { windowViolations++; errors.push('Teslimat zaman penceresi aşıldı'); }
    if (Math.abs(routeLength(inst, r.indices) - r.distance) > 1e-6) errors.push('route distance mismatch');
  }
  let missing = 0;
  let repeated = 0;
  for (let i = 0; i < inst.n; i++) {
    if (visits[i] === 0) missing++;
    if (visits[i] > 1) repeated++;
  }
  if (missing) errors.push(`${missing} customer(s) not visited`);
  if (repeated) errors.push(`${repeated} customer(s) visited more than once`);
  return { ok: errors.length === 0, errors: errors.slice(0, 20), missing, repeated, capacityViolations, windowViolations };
}

// ------------------------------------------------------------------- pipeline

export function solveCvrp(input, options = {}) {
  const t0 = now();
  const inst = normaliseInstance(input, options);
  const seed = options.seed ?? 1;
  const solver = options.solver || 'dsb';

  // Classical baseline: traffic-blind nearest neighbour on km (+ 2-opt on km).
  const tBase = now();
  const nnRoutes = nearestNeighbourCvrp(inst, { byDistance: true });
  const baseline = summarise(inst, nnRoutes, 'nearest-neighbour', { elapsedMs: now() - tBase });
  const baseline2opt = summarise(inst, nnRoutes.map((r) => twoOptOn(inst, r, inst.dist, inst.symmetric)), 'nearest-neighbour+2opt');

  const tQ = now();
  const built = buildCvrpQubo(inst, options);
  const ising = quboToIsing(built.qubo);
  if (!['dsb', 'bsb', 'sa', 'tabu'].includes(solver)) {
    throw new Error(`cvrp: unknown solver "${solver}" (expected dsb, bsb, sa or tabu)`);
  }
  const result =
    solver === 'sa'
      ? simulatedAnnealing(ising, { sweeps: 600, restarts: 16, seed, ...options.sa })
      : solver === 'tabu'
      ? tabuSearch(ising, { restarts: 8, seed, ...options.tabu })
      : simulatedBifurcation(ising, {
          mode: solver === 'bsb' ? 'bsb' : 'dsb',
          steps: 800,
          nTrajectories: 64,
          seed,
          ...options.sb,
        });
  const candidates = [];
  if (result.trajectorySpins) {
    const order = Array.from(result.trajectoryEnergies.keys()).sort(
      (a, b) => result.trajectoryEnergies[a] - result.trajectoryEnergies[b],
    );
    const seen = new Set();
    for (const idx of order) {
      const key = result.trajectorySpins[idx].join('');
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(result.trajectorySpins[idx]);
      if (candidates.length >= (options.decodeTop ?? 16)) break;
    }
  } else {
    candidates.push(result.spins);
  }
  let best = null;
  const consider = (routes, decoded, energy, origin) => {
if (inst.hasWindows) routes = routes.map(r => improveWindows(inst, r));
    const evaluated = summarise(inst, routes, 'candidate');
    const value = evaluated.objectiveValue;
    const rank = decoded.extraVehicles * 1e12 + (evaluated.lateMin || 0) * 1e8 + value;
    if (!best || rank < best.rank) best = { rank, routes, decoded, energy, origin };
  };
  for (const spins of candidates) {
    const x = spinsToBits(spins);
    const decoded = decodeAssignment(inst, x);
    const routes = decoded.clusters.map((members) => twoOpt(inst, nearestNeighbourTour(inst, members)));
    consider(routes, decoded, quboEnergy(built.qubo, x), 'qubo');
  }
  if (inst.optimizeBy !== 'distance' && !options._reference) {
    // Never return a plan that is worse on the chosen objective than the
    // distance-optimised plan or the classical one: both are re-optimised on W.
    const ref = solveCvrp(input, { ...options, optimizeBy: 'distance', _reference: true });
    const refDecoded = { conflicts: ref.qubo.assignmentConflicts, moves: ref.qubo.capacityRepairMoves, extraVehicles: ref.qubo.extraVehicles };
    consider(ref.optimized.routes.map((r) => twoOpt(inst, r.indices)), refDecoded, ref.qubo.energy, 'distance-plan');
    const nnExtra = Math.max(0, nnRoutes.filter((r) => r.length).length - inst.vehicles);
    consider(nnRoutes.map((r) => twoOpt(inst, r)), { conflicts: 0, moves: 0, extraVehicles: nnExtra }, null, 'classical-plan');
  }
  const optimized = summarise(inst, best.routes, `qubo-${solver}+2opt`, { elapsedMs: now() - tQ });
  const saving = baseline.distance - optimized.distance;
  const savedMinutes = baseline.durationMin - optimized.durationMin;
  const savedTl = baseline.estimatedCostTl - optimized.estimatedCostTl;
  baseline.savedKm = 0;
  baseline.savedMinutes = 0;
  baseline.savedTl = 0;
  optimized.savedKm = saving;
  optimized.savedMinutes = savedMinutes;
  optimized.savedTl = savedTl;
  const unit = inst.optimizeBy === 'distance' ? 'km' : inst.optimizeBy === 'duration' ? 'min' : 'TL';
  const objSaved = baseline.objectiveValue - optimized.objectiveValue;
  return {
    instance: {
      depot: inst.depot,
      customers: inst.customers,
      vehicles: inst.vehicles,
      capacity: inst.capacity,
      totalDemand: inst.totalDemand,
      metric: inst.metric,
      geo: inst.geo,
      symmetric: inst.symmetric,
      hasDurations: inst.hasDurations,
      durationSource: inst.durationSource,
      roadFactor: inst.roadFactor,
      source: typeof input.source === 'string' ? input.source : inst.metric,
      optimizeBy: inst.optimizeBy,
      trafficProfile: inst.trafficProfile,
      trafficSource: inst.trafficSource,
      departureClock: input.departureClock || TRAFFIC_PROFILES[inst.trafficProfile].clock,
      trafficFuel: inst.trafficFuel, hasWindows: inst.hasWindows,
      fuelCostPerKm: inst.fuelCostPerKm,
      driverCostPerMin: inst.driverCostPerMin,
    },
    baseline,
    baseline2opt,
    optimized,
    qubo: {
      solver,
      variables: built.variables,
      slackBits: built.slackBits,
      capacityMode: built.mode,
      penalties: built.penalties,
      energy: best.energy,
      solverEnergy: result.energy,
      assignmentConflicts: best.decoded.conflicts,
      capacityRepairMoves: best.decoded.moves,
      extraVehicles: best.decoded.extraVehicles,
      solverMs: result.elapsedMs,
      planOrigin: best.origin,
    },
    validation: {
      baseline: validateCvrp(inst, baseline),
      optimized: validateCvrp(inst, optimized),
    },
    distanceSaved: saving,
    improvementPct: baseline.distance > 0 ? (100 * saving) / baseline.distance : 0,
    savedKm: saving,
    savedMinutes,
    savedTl,
    objective: {
      optimizeBy: inst.optimizeBy,
      unit,
      baseline: baseline.objectiveValue,
      optimized: optimized.objectiveValue,
      saved: objSaved,
      improvementPct: baseline.objectiveValue > 0 ? (100 * objSaved) / baseline.objectiveValue : 0,
    },
    timing: { totalMs: now() - t0 },
  };
}

/**
 * Fuel economics. Distances are taken as kilometres per delivery day.
 *   litersPer100Km, fuelPriceTry, workingDaysPerYear, usdTry
 */
export function cvrpSavings(result, { litersPer100Km = 12, fuelPriceTry = 0, workingDaysPerYear = 300, usdTry = 1 } = {}) {
  const kmPerDay = result.baseline.distance - result.optimized.distance;
  const litersPerDay = ((result.baseline.fuelKm ?? result.baseline.distance) - (result.optimized.fuelKm ?? result.optimized.distance)) * litersPer100Km / 100;
  const yearlyKm = kmPerDay * workingDaysPerYear;
  const yearlyLiters = litersPerDay * workingDaysPerYear;
  const yearlyTry = yearlyLiters * fuelPriceTry;
  return {
    kmSavedPerDay: kmPerDay,
    fuelSavedPct: result.improvementPct,
    yearlyKm,
    yearlyLiters,
    yearlyTry,
    yearlyUsd: usdTry > 0 ? yearlyTry / usdTry : 0,
  };
}

/** Seeded synthetic instance: clustered delivery points around a depot (km). */
export function randomCvrpInstance({ customers = 24, vehicles = 4, seed = 2026, span = 60, fill = 0.82 } = {}) {
  const rng = makeRng(seed);
  const hubs = [];
  const hubCount = Math.max(3, Math.round(customers / 5));
  for (let k = 0; k < hubCount; k++) hubs.push({ x: rng.uniform(0.1, 0.9) * span, y: rng.uniform(0.1, 0.9) * span });
  const list = [];
  for (let i = 0; i < customers; i++) {
    const clustered = rng.next() < 0.7;
    const hub = hubs[rng.int(hubCount)];
    const x = clustered ? hub.x + rng.normal() * span * 0.07 : rng.uniform(0, span);
    const y = clustered ? hub.y + rng.normal() * span * 0.07 : rng.uniform(0, span);
    list.push({
      id: i + 1,
      x: Math.round(Math.min(span, Math.max(0, x)) * 10) / 10,
      y: Math.round(Math.min(span, Math.max(0, y)) * 10) / 10,
      demand: 4 + rng.int(15),
    });
  }
  const total = list.reduce((a, c) => a + c.demand, 0);
  const capacity = Math.ceil(total / (vehicles * fill));
  return { depot: { x: span / 2, y: span / 2 }, customers: list, vehicles, capacity };
}

// ------------------------------------------------------- real-map helpers (v0.3.0)

const round = (v, digits) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Offline road estimate for { lat, lng } points: great-circle km x roadFactor and
 * minutes at speedKmh. Used when no road matrix (OSRM / Google) is available.
 */
export function estimateRoadMatrix(points, { roadFactor = TR_ROAD_FACTOR, speedKmh = ESTIMATE_SPEED_KMH } = {}) {
  const m = points.length;
  const km = [];
  const min = [];
  for (let a = 0; a < m; a++) {
    const rowKm = [];
    const rowMin = [];
    for (let b = 0; b < m; b++) {
      const d = a === b ? 0 : haversineKm(points[a], points[b]) * roadFactor;
      rowKm.push(round(d, 3));
      rowMin.push(round((60 * d) / speedKmh, 2));
    }
    km.push(rowKm);
    min.push(rowMin);
  }
  return { km, min, provider: 'haversine', roadFactor, speedKmh };
}

/**
 * Solver input for a recipe of CVRP_PRESETS. Real-map recipes carry lat/lng and
 * either their embedded road table or the documented offline estimate.
 *   overrides { vehicles, capacity, customers, seed }
 */
export function cvrpPresetInstance(key, overrides = {}) {
  const preset = CVRP_PRESETS[key];
  if (!preset) throw new Error(`cvrp: unknown preset "${key}"`);
  if (preset.kind === 'grid') {
    return randomCvrpInstance({
      customers: overrides.customers ?? preset.customers,
      vehicles: overrides.vehicles ?? preset.vehicles,
      seed: overrides.seed ?? preset.seed,
    });
  }
  const depot = { ...preset.depot };
  const customers = preset.stops.map((s, i) => ({ id: i + 1, label: s.label, lat: s.lat, lng: s.lng, demand: s.demand }));
  const instance = {
    depot,
    customers,
    vehicles: overrides.vehicles ?? preset.vehicles,
    capacity: overrides.capacity ?? preset.capacity,
  };
  if (preset.roadTable) {
    instance.distanceMatrix = preset.roadTable.km;
    if (preset.roadTable.min) instance.durationMatrix = preset.roadTable.min;
    instance.source = preset.roadTable.provider || 'embedded';
  } else {
    const est = estimateRoadMatrix([depot, ...customers]);
    instance.distanceMatrix = est.km;
    instance.durationMatrix = est.min;
    instance.source = 'estimate';
  }
  return instance;
}

/** Lower-case and strip Turkish diacritics so "İKİTELLİ" matches "ikitelli". */
export function foldTr(text) {
  const map = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };
  return String(text)
    .replace(/[İIı]/g, 'i')
    .toLowerCase()
    .replace(/[çğıöşüâîû]/g, (c) => map[c])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Search the offline gazetteer; every query word must occur in the place name or region. */
export function searchGazetteer(query, limit = 6) {
  const words = foldTr(query).split(/[\s,;]+/).filter((w) => w.length >= 2);
  if (!words.length) return [];
  const scored = [];
  for (const place of TR_GAZETTEER) {
    const hay = foldTr(`${place.label} ${place.region}`);
    let score = 0;
    let all = true;
    for (const w of words) {
      const at = hay.indexOf(w);
      if (at < 0) {
        all = false;
        break;
      }
      score += at === 0 ? 3 : hay[at - 1] === ' ' ? 2 : 1;
    }
    if (all) scored.push({ place, score });
  }
  scored.sort((a, b) => b.score - a.score || a.place.label.localeCompare(b.place.label));
  return scored.slice(0, limit).map(({ place }) => ({ label: `${place.label}, ${place.region}`, lat: place.lat, lng: place.lng, provider: 'local' }));
}

const latLng = (p) => `${Number(p.lat).toFixed(6)},${Number(p.lng).toFixed(6)}`;

/**
 * Google Maps driving links for one vehicle (depot -> stops -> depot). A Maps URL
 * carries at most 9 waypoints, so longer routes are split into consecutive legs.
 *   route: { indices } or an array of customer indices
 */
export function googleMapsRouteUrls(instance, route, { maxWaypoints = 9, travelMode = 'driving' } = {}) {
  const indices = Array.isArray(route) ? route : route.indices;
  const pts = [instance.depot, ...indices.map((i) => instance.customers[i]), instance.depot];
  if (!pts.every((p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) && present(p.lat) && present(p.lng))) {
    throw new Error('cvrp: Google Maps links need lat/lng for the depot and every stop');
  }
  const per = Math.max(1, Math.min(23, Math.floor(maxWaypoints)));
  const urls = [];
  let start = 0;
  while (start < pts.length - 1) {
    const end = Math.min(pts.length - 1, start + per + 1);
    const params = ['api=1', `origin=${latLng(pts[start])}`, `destination=${latLng(pts[end])}`];
    const mid = pts.slice(start + 1, end);
    if (mid.length) params.push(`waypoints=${mid.map(latLng).join('%7C')}`);
    params.push(`travelmode=${travelMode}`);
    urls.push(`https://www.google.com/maps/dir/?${params.join('&')}`);
    start = end;
  }
  return urls;
}

/** The first (for routes of up to 9 stops: the only) Google Maps link of a route. */
export function googleMapsRouteUrl(instance, route, options) {
  return googleMapsRouteUrls(instance, route, options)[0];
}

/**
 * Dispatch order rows (one per stop, plus the return to the depot) of a solved plan.
 *   plan: 'optimized' (default) or 'baseline'
 */
export function dispatchRows(result, { plan = 'optimized' } = {}) {
  const chosen = result[plan];
  if (!chosen) throw new Error(`cvrp: unknown plan "${plan}"`);
  const inst = result.instance;
  const rows = [];
  chosen.routes.forEach((route, v) => {
    let load = 0;
    let cumKm = 0;
    let cumMin = 0;
    const legs = route.legs || [];
    route.indices.forEach((idx, k) => {
      const c = inst.customers[idx];
      load += c.demand;
      const leg = legs[k] || {};
      cumKm += leg.km ?? 0;
      if (leg.min !== undefined) cumMin += leg.min;
      rows.push({
        vehicle: v + 1,
        seq: k + 1,
        stopId: c.id,
        label: c.label ?? String(c.id),
        lat: c.lat ?? null,
        lng: c.lng ?? null,
        demand: c.demand,
        load,
        legKm: leg.km ?? null,
        cumKm: legs.length ? cumKm : null,
        legMin: leg.min ?? null,
cumMin: leg.min !== undefined ? cumMin : null,
        arrivalMin: route.schedule?.stops[k]?.arrivalMin ?? null,
        startMin: route.schedule?.stops[k]?.startMin ?? null,
        waitMin: route.schedule?.stops[k]?.waitMin ?? 0,
        lateMin: route.schedule?.stops[k]?.lateMin ?? 0,
        serviceMin: c.serviceMin ?? 0,
        windowStart: c.windowStart, windowEnd: c.windowEnd,
      });
    });
    const back = legs[route.indices.length] || {};
    rows.push({
      vehicle: v + 1,
      seq: route.indices.length + 1,
      stopId: 0,
      label: inst.depot.label ?? 'depot',
      lat: inst.depot.lat ?? null,
      lng: inst.depot.lng ?? null,
      demand: 0,
      load,
      legKm: back.km ?? null,
      cumKm: legs.length ? cumKm + (back.km ?? 0) : route.distance,
      legMin: back.min ?? null,
      cumMin: route.schedule?.elapsedMin ?? (back.min !== undefined ? cumMin + back.min : route.durationMin ?? null),
      startMin: route.schedule?.returnMin ?? null,
    });
  });
  return rows;
}

/** Plain-text sefer order, suitable for sharing without a WhatsApp API or phone number. */
export function formatDriverDispatch(result, vehicleIndex, { vehicleLabel = `Araç ${vehicleIndex + 1}` } = {}) {
  const route = result.optimized.routes[vehicleIndex], inst = result.instance;
  if (!Number.isInteger(vehicleIndex) || !route) throw new Error('cvrp: unknown dispatch vehicle');
  if (result.validation && !result.validation.optimized.ok) throw new Error('cvrp: dispatch needs a feasible plan');
  const clock = value => {
    if (value == null || !Number.isFinite(value)) return '—';
    const min = Math.round(value), day = Math.floor(min / 1440), wrapped = ((min % 1440) + 1440) % 1440;
    return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}${day ? ` (+${day} gün)` : ''}`;
  };
  const clean = value => String(value).replace(/[\r\n]+/g, ' ');
  const lines = [`o2io · Sefer emri · ${clean(vehicleLabel)}`, `Depo: ${clean(inst.depot.label || 'Depo')} · Çıkış ${inst.departureClock || clock(inst.departureMin)}`];
  for (const row of dispatchRows(result).filter(r => r.vehicle === vehicleIndex + 1)) {
    const arrival = row.arrivalMin ?? row.startMin ?? (row.cumMin == null ? null : (inst.departureMin || 0) + row.cumMin);
    if (row.stopId === 0) { lines.push(`Depoya dönüş: ${clock(arrival)}`); continue; }
    lines.push(`${row.seq}. ${clean(row.label)} · ETA ${clock(arrival)} · Pencere ${clock(row.windowStart)}–${clock(row.windowEnd)} · Servis ${row.serviceMin} dk${row.waitMin ? ` · Teslimat ${clock(row.startMin)} (bekleme ${row.waitMin} dk)` : ''}${row.lateMin ? ` · Gecikme ${row.lateMin} dk` : ''}`);
  }
  const nf = value => Number.isFinite(value) ? new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 }).format(value) : '—';
  lines.push(`Toplam: ${nf(route.distance)} km / ${nf(route.elapsedMin ?? route.durationMin)} dk`, 'Google Maps navigasyon:');
  const urls = googleMapsRouteUrls(inst, route);
  urls.forEach((url, i) => lines.push(urls.length > 1 ? `Bölüm ${i + 1}/${urls.length}: ${url}` : url));
  return lines.join('\n');
}

export function driverDispatchWhatsAppUrl(result, vehicleIndex, options) {
  return `https://wa.me/?text=${encodeURIComponent(formatDriverDispatch(result, vehicleIndex, options))}`;
}

/**
 * Dispatch order as CSV text. lang 'tr' uses ";" and decimal commas (Turkish
 * Excel); 'en' uses "," and decimal points.
 */
export function dispatchCsv(result, { plan = 'optimized', lang = 'tr' } = {}) {
  const tr = lang === 'tr';
  const sep = tr ? ';' : ',';
  const head = tr
    ? ['Araç', 'Sıra', 'Durak No', 'Durak', 'Enlem', 'Boylam', 'Talep', 'Kümülatif Yük', 'Bacak km', 'Kümülatif km', 'Bacak dk', 'Kümülatif dk']
    : ['Vehicle', 'Seq', 'Stop No', 'Stop', 'Latitude', 'Longitude', 'Demand', 'Cumulative load', 'Leg km', 'Cumulative km', 'Leg min', 'Cumulative min'];
  if (result.instance.hasWindows) head.push(...(tr
    ? ['Varış (gün dk)', 'Servis başlangıcı (gün dk)', 'Bekleme dk', 'Gecikme dk', 'Servis dk', 'Pencere başlangıcı (gün dk)', 'Pencere bitişi (gün dk)']
    : ['Arrival (day min)', 'Service start (day min)', 'Wait min', 'Late min', 'Service min', 'Window start (day min)', 'Window end (day min)']));
  const numText = (v, digits) => {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
    const s = Number(v).toFixed(digits);
    return tr ? s.replace('.', ',') : s;
  };
  const cell = (v) => {
    const s = String(v ?? '');
    return /["\n\r;,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [head.map(cell).join(sep)];
  for (const r of dispatchRows(result, { plan })) {
    lines.push(
      [
        r.vehicle,
        r.seq,
        r.stopId,
        cell(r.label),
        numText(r.lat, 6),
        numText(r.lng, 6),
        r.demand,
        r.load,
        numText(r.legKm, 2),
        numText(r.cumKm, 2),
        numText(r.legMin, 1),
        numText(r.cumMin, 1),
        ...(result.instance.hasWindows ? [r.arrivalMin, r.startMin, r.waitMin, r.lateMin, r.serviceMin, r.windowStart, r.windowEnd].map(v => numText(v, 1)) : []),
      ].join(sep),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

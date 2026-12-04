// SPDX-License-Identifier: Apache-2.0
// Energy arbitrage compiler: rooftop PV (GES), a three-rate grid tariff, a
// battery and shiftable production batches over one day in hourly slots.
//
// Variables
//   x_{j,t} = 1  if batch j starts at hour t (t inside its time window)
//   c_h, d_h     battery charges / discharges at full power P_b during hour h
// Net grid power  g_h = k_h + sum_j P_j run_{j,h}(x) + P_b (c_h - d_h),  k_h = base_h - pv_h
//
// The true hourly cost is piecewise linear: price_h * g_h when importing and
// export_price * g_h when exporting. The QUBO uses the convex quadratic
// surrogate  pi_h g_h + rho_h g_h^2  with pi_h = (price_h + export) / 2 and
// rho_h = (price_h - export) / (4 G), G the typical |k_h|, plus
//   A_j (sum_t x_jt - 1)^2                         each batch runs exactly once
//   B   sum_h c_h d_h                              no simultaneous charge and discharge
//   S   (sum_h eta_c P_b c_h - P_b / eta_d d_h)^2  energy-neutral battery over the day
// Decoding enforces the hard rules (one start per batch, state of charge in
// [min, capacity] every hour, final state of charge >= initial) and a local
// search on the exact cost polishes the result. Reported costs are always the
// exact piecewise-linear cost, never the surrogate.

import { createQubo, quboToIsing, quboEnergy, spinsToBits } from '../qubo_ising.mjs';
import { simulatedBifurcation } from '../sb.mjs';
import { simulatedAnnealing, tabuSearch } from '../baselines.mjs';
import { now } from '../rng.mjs';

const EPS = 1e-9;

export const DEFAULT_TARIFF = [
  { id: 'T1', label: 'Gece', labelEn: 'Night', from: 22, to: 6, price: 2.2 },
  { id: 'T2', label: 'Gündüz', labelEn: 'Day', from: 6, to: 17, price: 3.6 },
  { id: 'T3', label: 'Puant', labelEn: 'Peak', from: 17, to: 22, price: 5.8 },
];

function inBand(band, h) {
  return band.from < band.to ? h >= band.from && h < band.to : h >= band.from || h < band.to;
}

export function normaliseEnergy(input) {
  const pv = (input.pv || []).map(Number);
  const base = (input.baseLoad || []).map(Number);
  const H = pv.length;
  if (!H || base.length !== H) throw new Error('energy: "pv" and "baseLoad" must be arrays of the same non-zero length');
  if (pv.some((v) => !(v >= 0)) || base.some((v) => !(v >= 0))) throw new Error('energy: power values must be >= 0');
  const bands = (input.tariff || DEFAULT_TARIFF).map((b) => ({ ...b, from: Number(b.from), to: Number(b.to), price: Number(b.price) }));
  const price = [];
  const band = [];
  for (let h = 0; h < H; h++) {
    const k = bands.findIndex((b) => inBand(b, h % 24));
    if (k < 0) throw new Error(`energy: no tariff band covers hour ${h}`);
    band.push(k);
    price.push(bands[k].price);
  }
  const exportPrice = Number(input.exportPrice ?? 0);
  const bat = input.battery || {};
  const battery = {
    capacity: Number(bat.capacity ?? 0),
    power: Number(bat.power ?? 0),
    efficiency: Number(bat.efficiency ?? 0.9),
    initial: Number(bat.initial ?? 0),
    min: Number(bat.min ?? 0),
  };
  if (!(battery.capacity >= 0 && battery.power >= 0 && battery.efficiency > 0 && battery.efficiency <= 1)) throw new Error('energy: invalid battery');
  if (battery.initial < battery.min - EPS || battery.initial > battery.capacity + EPS) throw new Error('energy: initial state of charge outside [min, capacity]');
  battery.etaC = Math.sqrt(battery.efficiency);
  battery.etaD = Math.sqrt(battery.efficiency);
  const jobs = (input.jobs || []).map((j, i) => {
    const job = {
      index: i,
      id: String(j.id ?? i + 1),
      label: j.label ?? String(j.id ?? i + 1),
      labelEn: j.labelEn ?? j.label ?? String(j.id ?? i + 1),
      duration: Math.floor(Number(j.duration)),
      power: Number(j.power),
      earliest: Math.floor(Number(j.earliest ?? 0)),
      latest: Math.floor(Number(j.latest ?? H)),
    };
    if (!(job.duration >= 1 && job.power >= 0)) throw new Error(`energy: batch ${job.id} needs duration >= 1 and power >= 0`);
    job.earliest = Math.max(0, job.earliest);
    job.latest = Math.min(H, job.latest);
    if (job.latest - job.earliest < job.duration) throw new Error(`energy: batch ${job.id} does not fit in its time window`);
    job.starts = [];
    for (let t = job.earliest; t + job.duration <= job.latest; t++) job.starts.push(t);
    return job;
  });
  return { H, pv, base, bands, price, band, exportPrice, battery, jobs };
}

// ------------------------------------------------------------- exact model

/** Exact simulation of a schedule { starts: [t_j], modes: [-1 | 0 | 1 per hour] }. */
export function simulateEnergy(problem, schedule) {
  const { H, pv, base, price, exportPrice, battery, jobs } = problem;
  const jobLoad = new Array(H).fill(0);
  jobs.forEach((job, j) => {
    const t = schedule.starts[j];
    for (let h = t; h < t + job.duration && h < H; h++) jobLoad[h] += job.power;
  });
  let soc = battery.initial;
  let cost = 0;
  let importKwh = 0;
  let exportKwh = 0;
  let peakKw = 0;
  let socMin = soc;
  let socMax = soc;
  const hourly = [];
  const pvTotal = pv.reduce((a, b) => a + b, 0);
  for (let h = 0; h < H; h++) {
    const m = schedule.modes[h] || 0;
    const charge = m > 0 ? battery.power : 0;
    const discharge = m < 0 ? battery.power : 0;
    soc += charge * battery.etaC - discharge / battery.etaD;
    socMin = Math.min(socMin, soc);
    socMax = Math.max(socMax, soc);
    const load = base[h] + jobLoad[h];
    const grid = load - pv[h] + charge - discharge;
    const c = grid > 0 ? grid * price[h] : grid * exportPrice;
    cost += c;
    if (grid > 0) importKwh += grid;
    else exportKwh -= grid;
    peakKw = Math.max(peakKw, grid);
    hourly.push({ h, load, jobLoad: jobLoad[h], pv: pv[h], grid, soc, price: price[h], mode: m, cost: c });
  }
  return {
    cost,
    importKwh,
    exportKwh,
    peakKw,
    socMin,
    socMax,
    finalSoc: soc,
    selfConsumptionPct: pvTotal > 0 ? (100 * (pvTotal - Math.min(pvTotal, exportKwh))) / pvTotal : 100,
    hourly,
  };
}

/** Make battery modes feasible: SoC within [min, capacity] and final SoC >= initial. */
export function fixBattery(problem, modes) {
  const { H, battery } = problem;
  const out = modes.slice(0, H).map((m) => (m > 0 ? 1 : m < 0 ? -1 : 0));
  while (out.length < H) out.push(0);
  if (!(battery.power > 0 && battery.capacity > 0)) return out.fill(0);
  for (let guard = 0; guard <= 2 * H + 1; guard++) {
    let soc = battery.initial;
    for (let h = 0; h < H; h++) {
      if (out[h] > 0 && soc + battery.power * battery.etaC > battery.capacity + EPS) out[h] = 0;
      if (out[h] < 0 && soc - battery.power / battery.etaD < battery.min - EPS) out[h] = 0;
      soc += out[h] > 0 ? battery.power * battery.etaC : out[h] < 0 ? -battery.power / battery.etaD : 0;
    }
    if (soc >= battery.initial - 1e-6) break;
    const last = out.lastIndexOf(-1);
    if (last < 0) break;
    out[last] = 0;
  }
  return out;
}

export function validateEnergy(input, schedule) {
  const problem = input.jobs && input.price ? input : normaliseEnergy(input);
  const errors = [];
  let badStarts = 0;
  problem.jobs.forEach((job, j) => {
    if (!job.starts.includes(schedule.starts[j])) {
      badStarts++;
      errors.push(`batch ${job.id}: start ${schedule.starts[j]} outside its window`);
    }
  });
  if (schedule.starts.length !== problem.jobs.length) errors.push('every batch must have exactly one start');
  let socViolations = 0;
  const sim = simulateEnergy(problem, schedule);
  for (const row of sim.hourly) {
    if (row.soc < problem.battery.min - 1e-6 || row.soc > problem.battery.capacity + 1e-6) socViolations++;
  }
  if (socViolations) errors.push(`${socViolations} hour(s) with state of charge outside [min, capacity]`);
  const finalShort = sim.finalSoc < problem.battery.initial - 1e-6;
  if (finalShort) errors.push('final state of charge below the initial one');
  const badModes = schedule.modes.filter((m) => ![-1, 0, 1].includes(m)).length;
  if (badModes) errors.push(`${badModes} invalid battery mode(s)`);
  return { ok: errors.length === 0, errors, badStarts, socViolations, finalShort, badModes };
}

// -------------------------------------------------------------------- QUBO

export function buildEnergyQubo(problem, options = {}) {
  const { H, pv, base, price, exportPrice, battery, jobs } = problem;
  const vars = [];
  jobs.forEach((job, j) => job.starts.forEach((t) => vars.push({ kind: 'job', j, t })));
  const useBattery = battery.power > 0 && battery.capacity > 0;
  const cIndex = [];
  const dIndex = [];
  if (useBattery) {
    for (let h = 0; h < H; h++) {
      cIndex.push(vars.length);
      vars.push({ kind: 'charge', h });
      dIndex.push(vars.length);
      vars.push({ kind: 'discharge', h });
    }
  }
  const n = vars.length;
  const qubo = createQubo(n, 0);
  const Q = qubo.Q;
  const add = (a, b, w) => {
    if (a === b) Q[a * n + a] += w;
    else {
      Q[a * n + b] += 0.5 * w;
      Q[b * n + a] += 0.5 * w;
    }
  };
  const k = base.map((b, h) => b - pv[h]);
  const G = Math.max(10, k.reduce((a, v) => a + Math.abs(v), 0) / H);
  const maxPrice = Math.max(...price);
  const rhoMax = (maxPrice - exportPrice) / (4 * G);
  const kMax = Math.max(...k.map(Math.abs));
  // hour -> [(var, contribution kW)]
  const affects = Array.from({ length: H }, () => []);
  vars.forEach((v, idx) => {
    if (v.kind === 'job') {
      const job = jobs[v.j];
      for (let h = v.t; h < v.t + job.duration; h++) affects[h].push([idx, job.power]);
    } else if (v.kind === 'charge') affects[v.h].push([idx, battery.power]);
    else affects[v.h].push([idx, -battery.power]);
  });
  for (let h = 0; h < H; h++) {
    const pi = (price[h] + exportPrice) / 2;
    const rho = Math.max(0, price[h] - exportPrice) / (4 * G);
    qubo.offset += pi * k[h] + rho * k[h] * k[h];
    const list = affects[h];
    for (let a = 0; a < list.length; a++) {
      const [va, ca] = list[a];
      add(va, va, pi * ca + 2 * rho * k[h] * ca + rho * ca * ca);
      for (let b = a + 1; b < list.length; b++) add(va, list[b][0], 2 * rho * ca * list[b][1]);
    }
  }
  const penaltyScale = options.penaltyScale ?? 2;
  const A = jobs.map((job) => penaltyScale * (job.power * job.duration * (maxPrice + rhoMax * (2 * kMax + job.power))) + 1);
  let offsetIdx = 0;
  jobs.forEach((job, j) => {
    const members = [];
    for (let s = 0; s < job.starts.length; s++) members.push(offsetIdx + s);
    offsetIdx += job.starts.length;
    for (let a = 0; a < members.length; a++) {
      add(members[a], members[a], -A[j]);
      for (let b = a + 1; b < members.length; b++) add(members[a], members[b], 2 * A[j]);
    }
    qubo.offset += A[j];
  });
  let B = 0;
  let S = 0;
  if (useBattery) {
    B = penaltyScale * battery.power * (maxPrice + rhoMax * (2 * kMax + battery.power)) + 1;
    S = options.balanceWeight ?? maxPrice / battery.power;
    const energy = [];
    for (let h = 0; h < H; h++) {
      add(cIndex[h], dIndex[h], B);
      energy.push([cIndex[h], battery.power * battery.etaC], [dIndex[h], -battery.power / battery.etaD]);
    }
    for (let a = 0; a < energy.length; a++) {
      add(energy[a][0], energy[a][0], S * energy[a][1] * energy[a][1]);
      for (let b = a + 1; b < energy.length; b++) add(energy[a][0], energy[b][0], 2 * S * energy[a][1] * energy[b][1]);
    }
  }
  return { qubo, vars, variables: n, penalties: { A, B, S, G, rhoMax } };
}

// ---------------------------------------------------------------- heuristics

/** Classical schedule: every batch at its earliest start; battery charges on PV surplus and discharges in the most expensive band. */
export function baselineEnergy(problem) {
  const { H, pv, base, battery, jobs, price } = problem;
  const starts = jobs.map((job) => job.earliest);
  const jobLoad = new Array(H).fill(0);
  jobs.forEach((job, j) => {
    for (let h = starts[j]; h < starts[j] + job.duration; h++) jobLoad[h] += job.power;
  });
  const top = Math.max(...price);
  const modes = new Array(H).fill(0);
  let soc = battery.initial;
  for (let h = 0; h < H; h++) {
    const net = base[h] + jobLoad[h] - pv[h];
    if (battery.power > 0 && net < 0 && soc + battery.power * battery.etaC <= battery.capacity + EPS) modes[h] = 1;
    else if (battery.power > 0 && price[h] >= top && net > 0 && soc - battery.power / battery.etaD >= Math.max(battery.min, battery.initial) - EPS) modes[h] = -1;
    soc += modes[h] > 0 ? battery.power * battery.etaC : modes[h] < 0 ? -battery.power / battery.etaD : 0;
  }
  return { starts, modes: fixBattery(problem, modes) };
}

/** First-improvement local search on the exact cost: batch starts and battery modes. */
export function localSearchEnergy(problem, schedule, { passes = 6 } = {}) {
  let cur = { starts: schedule.starts.slice(), modes: fixBattery(problem, schedule.modes) };
  let curCost = simulateEnergy(problem, cur).cost;
  let moves = 0;
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    problem.jobs.forEach((job, j) => {
      for (const t of job.starts) {
        if (t === cur.starts[j]) continue;
        const starts = cur.starts.slice();
        starts[j] = t;
        const cost = simulateEnergy(problem, { starts, modes: cur.modes }).cost;
        if (cost < curCost - 1e-9) {
          cur = { starts, modes: cur.modes };
          curCost = cost;
          improved = true;
          moves++;
        }
      }
    });
    if (problem.battery.power > 0) {
      for (let h = 0; h < problem.H; h++) {
        for (const m of [-1, 0, 1]) {
          if (m === cur.modes[h]) continue;
          const modes = cur.modes.slice();
          modes[h] = m;
          const fixed = fixBattery(problem, modes);
          if (fixed[h] !== m) continue;
          const cost = simulateEnergy(problem, { starts: cur.starts, modes: fixed }).cost;
          if (cost < curCost - 1e-9) {
            cur = { starts: cur.starts, modes: fixed };
            curCost = cost;
            improved = true;
            moves++;
          }
        }
      }
    }
    if (!improved) break;
  }
  return { schedule: cur, cost: curCost, moves };
}

function decodeEnergy(problem, built, x) {
  const starts = problem.jobs.map((job) => job.earliest);
  const modes = new Array(problem.H).fill(0);
  const chosen = problem.jobs.map(() => []);
  let conflicts = 0;
  built.vars.forEach((v, idx) => {
    if (!x[idx]) return;
    if (v.kind === 'job') chosen[v.j].push(v.t);
    else if (v.kind === 'charge') modes[v.h] += 1;
    else modes[v.h] -= 1;
  });
  problem.jobs.forEach((job, j) => {
    if (chosen[j].length === 1) {
      starts[j] = chosen[j][0];
      return;
    }
    conflicts++;
    const options = chosen[j].length ? chosen[j] : job.starts;
    let best = options[0];
    let bestCost = Infinity;
    for (const t of options) {
      const trial = starts.slice();
      trial[j] = t;
      const cost = simulateEnergy(problem, { starts: trial, modes: fixBattery(problem, modes) }).cost;
      if (cost < bestCost) {
        bestCost = cost;
        best = t;
      }
    }
    starts[j] = best;
  });
  return { schedule: { starts, modes: fixBattery(problem, modes) }, conflicts };
}

function planOf(problem, schedule, method, extra = {}) {
  return { method, schedule, ...simulateEnergy(problem, schedule), ...extra };
}

/**
 * Full compiler entry point.
 *   input   { pv: [kW], baseLoad: [kW], tariff: [{ from, to, price }], exportPrice,
 *             battery: { capacity, power, efficiency, initial, min }, jobs: [{ id, duration, power, earliest, latest }] }
 *   options { solver, seed, sb, sa, tabu, decodeTop, localSearch (default true) }
 */
export function solveEnergy(input, options = {}) {
  const t0 = now();
  const problem = normaliseEnergy(input);
  const seed = options.seed ?? 1;
  const solver = options.solver || 'dsb';
  if (!['dsb', 'bsb', 'sa', 'tabu'].includes(solver)) throw new Error(`energy: unknown solver "${solver}"`);
  const baseSchedule = baselineEnergy(problem);
  const baseline = planOf(problem, baseSchedule, 'earliest-start+rule-battery');
  const reference = localSearchEnergy(problem, baseSchedule);

  const built = buildEnergyQubo(problem, options);
  const ising = quboToIsing(built.qubo);
  const result =
    solver === 'sa'
      ? simulatedAnnealing(ising, { sweeps: 500, restarts: 8, seed, ...options.sa })
      : solver === 'tabu'
      ? tabuSearch(ising, { restarts: 4, seed, ...options.tabu })
      : simulatedBifurcation(ising, { mode: solver, steps: 600, nTrajectories: 32, seed, ...options.sb });
  const candidates = [];
  if (result.trajectorySpins) {
    const order = Array.from(result.trajectoryEnergies.keys()).sort((a, b) => result.trajectoryEnergies[a] - result.trajectoryEnergies[b]);
    const seen = new Set();
    for (const i of order) {
      const key = result.trajectorySpins[i].join('');
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(result.trajectorySpins[i]);
      if (candidates.length >= (options.decodeTop ?? 6)) break;
    }
  } else candidates.push(result.spins);
  let best = null;
  for (const spins of candidates) {
    const x = spinsToBits(spins);
    const decoded = decodeEnergy(problem, built, x);
    const decodedCost = simulateEnergy(problem, decoded.schedule).cost;
    const polished = options.localSearch === false ? { schedule: decoded.schedule, cost: decodedCost, moves: 0 } : localSearchEnergy(problem, decoded.schedule);
    if (!best || polished.cost < best.polished.cost) best = { decoded, decodedCost, polished, energy: quboEnergy(built.qubo, x) };
  }
  let optimized = planOf(problem, best.polished.schedule, `qubo-${solver}+local-search`);
  let source = 'qubo';
  if ((options.safeguard ?? true) && reference.cost < optimized.cost - 1e-9) {
    optimized = planOf(problem, reference.schedule, 'baseline+local-search');
    source = 'heuristic';
  }
  return {
    problem: {
      hours: problem.H,
      pv: problem.pv,
      baseLoad: problem.base,
      price: problem.price,
      band: problem.band,
      bands: problem.bands,
      exportPrice: problem.exportPrice,
      battery: problem.battery,
      jobs: problem.jobs.map((j) => ({ id: j.id, label: j.label, labelEn: j.labelEn, duration: j.duration, power: j.power, earliest: j.earliest, latest: j.latest })),
    },
    baseline,
    optimized: { ...optimized, source },
    quboDecoded: { cost: best.decodedCost, conflicts: best.decoded.conflicts, localSearchMoves: best.polished.moves },
    reference: { method: 'baseline+local-search', cost: reference.cost, moves: reference.moves },
    qubo: { solver, variables: built.variables, penalties: built.penalties, energy: best.energy, solverEnergy: result.energy, solverMs: result.elapsedMs },
    validation: { baseline: validateEnergy(problem, baseline.schedule), optimized: validateEnergy(problem, optimized.schedule) },
    saving: baseline.cost - optimized.cost,
    savingPct: baseline.cost !== 0 ? (100 * (baseline.cost - optimized.cost)) / Math.abs(baseline.cost) : 0,
    timing: { totalMs: now() - t0 },
  };
}

// -------------------------------------------------------------------- presets

const PV_SHAPE = [0, 0, 0, 0, 0, 0, 0.03, 0.12, 0.28, 0.45, 0.6, 0.7, 0.74, 0.72, 0.63, 0.48, 0.3, 0.13, 0.03, 0, 0, 0, 0, 0];
const BASE = [60, 60, 60, 60, 60, 60, 90, 140, 140, 140, 140, 140, 140, 140, 140, 140, 140, 140, 110, 110, 110, 110, 70, 70];

export const ENERGY_PRESETS = {
  factory_ges: {
    key: 'factory_ges',
    pvPeakKw: 400,
    pv: PV_SHAPE.map((f) => Math.round(400 * f)),
    baseLoad: BASE,
    tariff: DEFAULT_TARIFF,
    exportPrice: 2.0,
    battery: { capacity: 400, power: 100, efficiency: 0.9, initial: 80, min: 40 },
    jobs: [
      { id: 'J1', label: 'Isıl işlem fırını', labelEn: 'Heat-treatment furnace', duration: 3, power: 180, earliest: 0, latest: 24 },
      { id: 'J2', label: 'Kompresör dolumu', labelEn: 'Compressor charging', duration: 2, power: 90, earliest: 6, latest: 20 },
      { id: 'J3', label: 'Pres hattı partisi', labelEn: 'Press line batch', duration: 4, power: 150, earliest: 6, latest: 22 },
      { id: 'J4', label: 'Boya kurutma', labelEn: 'Paint curing', duration: 3, power: 120, earliest: 0, latest: 24 },
      { id: 'J5', label: 'Soğuk oda ön soğutma', labelEn: 'Cold-room pre-cooling', duration: 2, power: 80, earliest: 10, latest: 24 },
      { id: 'J6', label: 'CNC partisi', labelEn: 'CNC batch', duration: 4, power: 110, earliest: 7, latest: 19 },
    ],
  },
};

// SPDX-License-Identifier: Apache-2.0
// Shift rostering compiler (nurse / factory scheduling).
//
// Binary x_{e,d,s} = 1 if employee e works shift s on day d. Variables exist
// only where the employee is available. The QUBO is
//
//   H = A * sum_{d,s} (sum_e x_eds - r_ds)^2              coverage
//     + B * sum_{e,d} sum_{s<s'} x_eds x_eds'             at most one shift per day
//     + C * sum_{e,d} sum_{(s,s') forbidden} x_eds x_e(d+1)s'   minimum rest (11 h)
//     + W * sum_e (sum_{d,s} x_eds - T)^2                 fair workload, T = demand / employees
//     + P * sum_{(e,d,s) avoided} x_eds                   personal shift preferences
//
// A pair of shifts on consecutive days is forbidden when the rest between the
// end of the first and the start of the second is shorter than `minRestHours`
// (11 h by default, as in the Turkish Labour Act). Decoding always returns a
// roster without hard violations: double shifts, rest conflicts and over-quota
// assignments are removed, open slots are filled by the least-loaded feasible
// employee, and workload is levelled by feasible moves.

import { createQubo, quboToIsing, quboEnergy, spinsToBits } from '../qubo_ising.mjs';
import { simulatedBifurcation } from '../sb.mjs';
import { simulatedAnnealing, tabuSearch } from '../baselines.mjs';
import { now } from '../rng.mjs';

export const DEFAULT_SHIFTS = [
  { id: 'M', label: 'Sabah', labelEn: 'Morning', start: 7, end: 15 },
  { id: 'E', label: 'Akşam', labelEn: 'Evening', start: 15, end: 23 },
  { id: 'N', label: 'Gece', labelEn: 'Night', start: 23, end: 31 },
];

export function normaliseRoster(input) {
  const shifts = (input.shifts || DEFAULT_SHIFTS).map((s, i) => ({
    index: i,
    id: String(s.id),
    label: s.label ?? String(s.id),
    labelEn: s.labelEn ?? s.label ?? String(s.id),
    start: Number(s.start),
    end: Number(s.end),
  }));
  const S = shifts.length;
  if (!S) throw new Error('roster: at least one shift is required');
  for (const s of shifts) {
    if (!(Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)) throw new Error(`roster: shift ${s.id} needs start < end (hours)`);
  }
  if (!Array.isArray(input.demand) || !input.demand.length) throw new Error('roster: "demand" must be a non-empty array of days');
  const demand = input.demand.map((row, d) => {
    if (!Array.isArray(row) || row.length !== S) throw new Error(`roster: demand row ${d} must have ${S} entries`);
    return row.map((v) => Math.max(0, Math.floor(Number(v) || 0)));
  });
  const D = demand.length;
  const shiftIndex = (v) => {
    if (typeof v === 'number') return v;
    const k = shifts.findIndex((s) => s.id === String(v));
    if (k < 0) throw new Error(`roster: unknown shift "${v}"`);
    return k;
  };
  if (!Array.isArray(input.employees) || !input.employees.length) throw new Error('roster: no employees');
  const employees = input.employees.map((e, i) => {
    const unavailable = new Set();
    for (const entry of e.unavailable || []) {
      const [d, s] = Array.isArray(entry) ? entry : [entry];
      if (s === undefined) for (let k = 0; k < S; k++) unavailable.add(`${d}:${k}`);
      else unavailable.add(`${d}:${shiftIndex(s)}`);
    }
    const avoid = new Set((e.avoid || []).map(shiftIndex));
    const maxShifts = Math.max(0, Math.floor(Number(e.maxShifts ?? D)));
    return { index: i, id: String(e.id ?? i + 1), name: e.name ?? String(e.id ?? i + 1), maxShifts, unavailable, avoid };
  });
  const E = employees.length;
  const minRest = Number(input.minRestHours ?? 11);
  const forbidden = [];
  for (let s = 0; s < S; s++) {
    for (let s2 = 0; s2 < S; s2++) {
      if (24 + shifts[s2].start - shifts[s].end < minRest) forbidden.push([s, s2]);
    }
  }
  const forbiddenSet = new Set(forbidden.map(([a, b]) => `${a}:${b}`));
  const totalDemand = demand.reduce((a, row) => a + row.reduce((x, y) => x + y, 0), 0);
  return {
    shifts,
    demand,
    employees,
    E,
    D,
    S,
    minRest,
    forbidden,
    isForbidden: (s, s2) => forbiddenSet.has(`${s}:${s2}`),
    isAvailable: (e, d, s) => !employees[e].unavailable.has(`${d}:${s}`),
    totalDemand,
    target: totalDemand / E,
  };
}

// ---------------------------------------------------------------------- QUBO

export function buildRosterQubo(problem, options = {}) {
  const { E, D, S, demand } = problem;
  const A = options.coveragePenalty ?? 4;
  const B = options.dailyPenalty ?? 6;
  const C = options.restPenalty ?? 6;
  const W = options.fairnessWeight ?? 0.5;
  const P = options.avoidPenalty ?? 1;
  const index = new Int32Array(E * D * S).fill(-1);
  const vars = [];
  for (let e = 0; e < E; e++) {
    for (let d = 0; d < D; d++) {
      for (let s = 0; s < S; s++) {
        if (!problem.isAvailable(e, d, s)) continue;
        index[(e * D + d) * S + s] = vars.length;
        vars.push({ e, d, s });
      }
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
  const idx = (e, d, s) => index[(e * D + d) * S + s];
  // weight * (sum_i x_i - target)^2 over a group of variables
  const squareTerm = (members, target, weight) => {
    for (let a = 0; a < members.length; a++) {
      add(members[a], members[a], weight * (1 - 2 * target));
      for (let b = a + 1; b < members.length; b++) add(members[a], members[b], 2 * weight);
    }
    qubo.offset += weight * target * target;
  };
  for (let d = 0; d < D; d++) {
    for (let s = 0; s < S; s++) {
      const members = [];
      for (let e = 0; e < E; e++) if (idx(e, d, s) >= 0) members.push(idx(e, d, s));
      squareTerm(members, demand[d][s], A);
    }
  }
  for (let e = 0; e < E; e++) {
    const all = [];
    for (let d = 0; d < D; d++) {
      const day = [];
      for (let s = 0; s < S; s++) if (idx(e, d, s) >= 0) day.push(idx(e, d, s));
      for (let a = 0; a < day.length; a++) for (let b = a + 1; b < day.length; b++) add(day[a], day[b], B);
      all.push(...day);
      if (d + 1 < D) {
        for (const [s, s2] of problem.forbidden) {
          const a = idx(e, d, s);
          const b = idx(e, d + 1, s2);
          if (a >= 0 && b >= 0) add(a, b, C);
        }
      }
      for (const s of problem.employees[e].avoid) if (idx(e, d, s) >= 0) add(idx(e, d, s), idx(e, d, s), P);
    }
    squareTerm(all, problem.target, W);
  }
  return { qubo, vars, index, variables: n, penalties: { A, B, C, W, P } };
}

// -------------------------------------------------------------- evaluation

export function rosterGrid(problem, assignments) {
  const grid = Array.from({ length: problem.E }, () => new Array(problem.D).fill(-1));
  for (const { e, d, s } of assignments) if (grid[e][d] < 0) grid[e][d] = s;
  return grid;
}

/** Hard and soft quality figures of a roster given as a list of { e, d, s }. */
export function evaluateRoster(problem, assignments) {
  const { E, D, S, demand } = problem;
  const cover = Array.from({ length: D }, () => new Array(S).fill(0));
  const perDay = Array.from({ length: E }, () => Array.from({ length: D }, () => []));
  const loads = new Array(E).fill(0);
  let unavailable = 0;
  let avoided = 0;
  for (const { e, d, s } of assignments) {
    cover[d][s]++;
    perDay[e][d].push(s);
    loads[e]++;
    if (!problem.isAvailable(e, d, s)) unavailable++;
    if (problem.employees[e].avoid.has(s)) avoided++;
  }
  let shortfall = 0;
  let overstaff = 0;
  for (let d = 0; d < D; d++) {
    for (let s = 0; s < S; s++) {
      shortfall += Math.max(0, demand[d][s] - cover[d][s]);
      overstaff += Math.max(0, cover[d][s] - demand[d][s]);
    }
  }
  let doubleShifts = 0;
  let restViolations = 0;
  let maxShiftViolations = 0;
  for (let e = 0; e < E; e++) {
    for (let d = 0; d < D; d++) {
      doubleShifts += Math.max(0, perDay[e][d].length - 1);
      if (d + 1 < D) {
        for (const s of perDay[e][d]) for (const s2 of perDay[e][d + 1]) if (problem.isForbidden(s, s2)) restViolations++;
      }
    }
    maxShiftViolations += Math.max(0, loads[e] - problem.employees[e].maxShifts);
  }
  const mean = loads.reduce((a, b) => a + b, 0) / E;
  const deviation = loads.reduce((a, l) => a + (l - problem.target) ** 2, 0);
  const std = Math.sqrt(loads.reduce((a, l) => a + (l - mean) ** 2, 0) / E);
  const hard = doubleShifts + restViolations + unavailable + maxShiftViolations;
  return {
    assignments: assignments.length,
    shortfall,
    overstaff,
    doubleShifts,
    restViolations,
    unavailable,
    maxShiftViolations,
    avoided,
    loads,
    loadSpread: Math.max(...loads) - Math.min(...loads),
    loadStd: std,
    deviation,
    hardViolations: hard,
    // Open slots and hard violations dominate every soft term (lexicographic in practice).
    cost: 10000 * (shortfall + hard) + 10 * overstaff + 10 * deviation + 3 * avoided,
    ok: hard === 0 && shortfall === 0 && overstaff === 0,
  };
}

export function validateRoster(input, plan) {
  const problem = input.employees && input.isAvailable ? input : normaliseRoster(input);
  const ev = evaluateRoster(problem, plan.assignments);
  const errors = [];
  if (ev.shortfall) errors.push(`${ev.shortfall} open shift slot(s)`);
  if (ev.overstaff) errors.push(`${ev.overstaff} surplus assignment(s)`);
  if (ev.doubleShifts) errors.push(`${ev.doubleShifts} double shift(s) on the same day`);
  if (ev.restViolations) errors.push(`${ev.restViolations} rest-time violation(s) (< ${problem.minRest} h)`);
  if (ev.unavailable) errors.push(`${ev.unavailable} assignment(s) on unavailable days`);
  if (ev.maxShiftViolations) errors.push(`${ev.maxShiftViolations} shift(s) above personal maximum`);
  return { ok: errors.length === 0, errors, ...ev };
}

// ------------------------------------------------------------ construction

function makeState(problem) {
  return {
    work: Array.from({ length: problem.E }, () => Array.from({ length: problem.D }, () => [])),
    cover: Array.from({ length: problem.D }, () => new Array(problem.S).fill(0)),
    load: new Array(problem.E).fill(0),
  };
}

function canTake(problem, st, e, d, s) {
  if (!problem.isAvailable(e, d, s)) return false;
  if (st.work[e][d].length) return false;
  if (st.load[e] >= problem.employees[e].maxShifts) return false;
  if (d > 0 && st.work[e][d - 1].some((s0) => problem.isForbidden(s0, s))) return false;
  if (d + 1 < problem.D && st.work[e][d + 1].some((s1) => problem.isForbidden(s, s1))) return false;
  return true;
}

function assign(st, e, d, s) {
  st.work[e][d].push(s);
  st.cover[d][s]++;
  st.load[e]++;
}

function unassign(st, e, d, s) {
  const list = st.work[e][d];
  list.splice(list.indexOf(s), 1);
  st.cover[d][s]--;
  st.load[e]--;
}

function toList(st) {
  const out = [];
  st.work.forEach((days, e) => days.forEach((list, d) => list.forEach((s) => out.push({ e, d, s }))));
  return out;
}

/** Classical "first available" roster: slots in calendar order, employees in list order. */
export function greedyRoster(problem) {
  const st = makeState(problem);
  for (let d = 0; d < problem.D; d++) {
    for (let s = 0; s < problem.S; s++) {
      for (let e = 0; e < problem.E && st.cover[d][s] < problem.demand[d][s]; e++) {
        if (canTake(problem, st, e, d, s)) assign(st, e, d, s);
      }
    }
  }
  return toList(st);
}

/**
 * Turn any list of assignments into a roster without hard violations and with
 * levelled workload. Deterministic.
 */
export function repairRoster(problem, assignments) {
  const { E, D, S, demand } = problem;
  const st = makeState(problem);
  for (const { e, d, s } of assignments) if (problem.isAvailable(e, d, s)) assign(st, e, d, s);
  const need = (d, s) => demand[d][s] - st.cover[d][s];
  // 1. one shift per day: keep the most needed one
  for (let e = 0; e < E; e++) {
    for (let d = 0; d < D; d++) {
      while (st.work[e][d].length > 1) {
        const list = st.work[e][d];
        let drop = list[0];
        for (const s of list) {
          const worse = need(d, s) < need(d, drop) || (need(d, s) === need(d, drop) && problem.employees[e].avoid.has(s));
          if (worse) drop = s;
        }
        unassign(st, e, d, drop);
      }
    }
  }
  // 2. rest conflicts between consecutive days
  for (let e = 0; e < E; e++) {
    for (let d = 0; d + 1 < D; d++) {
      const a = st.work[e][d][0];
      const b = st.work[e][d + 1][0];
      if (a === undefined || b === undefined || !problem.isForbidden(a, b)) continue;
      if (need(d, a) < need(d + 1, b)) unassign(st, e, d, a);
      else unassign(st, e, d + 1, b);
    }
  }
  // 3. personal maximum
  for (let e = 0; e < E; e++) {
    while (st.load[e] > problem.employees[e].maxShifts) {
      let drop = null;
      for (let d = 0; d < D; d++) {
        for (const s of st.work[e][d]) if (!drop || need(d, s) < need(drop.d, drop.s)) drop = { d, s };
      }
      unassign(st, e, drop.d, drop.s);
    }
  }
  // 4. surplus coverage: drop the most loaded worker (avoiders first)
  for (let d = 0; d < D; d++) {
    for (let s = 0; s < S; s++) {
      while (st.cover[d][s] > demand[d][s]) {
        let drop = -1;
        for (let e = 0; e < E; e++) {
          if (!st.work[e][d].includes(s)) continue;
          if (drop < 0) {
            drop = e;
            continue;
          }
          const ka = [problem.employees[e].avoid.has(s) ? 1 : 0, st.load[e]];
          const kb = [problem.employees[drop].avoid.has(s) ? 1 : 0, st.load[drop]];
          if (ka[0] > kb[0] || (ka[0] === kb[0] && ka[1] > kb[1])) drop = e;
        }
        unassign(st, drop, d, s);
      }
    }
  }
  // 5. fill open slots, scarcest slot first
  for (;;) {
    let best = null;
    for (let d = 0; d < D; d++) {
      for (let s = 0; s < S; s++) {
        if (need(d, s) <= 0) continue;
        const candidates = [];
        for (let e = 0; e < E; e++) if (canTake(problem, st, e, d, s)) candidates.push(e);
        if (!candidates.length) continue;
        if (!best || candidates.length < best.candidates.length) best = { d, s, candidates };
      }
    }
    if (!best) break;
    const { d, s, candidates } = best;
    candidates.sort((a, b) =>
      (problem.employees[a].avoid.has(s) ? 1 : 0) - (problem.employees[b].avoid.has(s) ? 1 : 0) ||
      st.load[a] - st.load[b] || a - b);
    assign(st, candidates[0], d, s);
  }
  // 6. level the workload with feasible single moves
  for (let guard = 0; guard < 4 * E * D; guard++) {
    let moved = false;
    const order = Array.from({ length: E }, (_, e) => e).sort((a, b) => st.load[b] - st.load[a] || a - b);
    for (const hi of order) {
      for (let d = 0; d < D && !moved; d++) {
        for (const s of st.work[hi][d].slice()) {
          const takers = [];
          for (let lo = 0; lo < E; lo++) {
            if (lo === hi || st.load[lo] > st.load[hi] - 2) continue;
            if (canTake(problem, st, lo, d, s) && !(problem.employees[lo].avoid.has(s) && !problem.employees[hi].avoid.has(s))) takers.push(lo);
          }
          if (!takers.length) continue;
          takers.sort((a, b) => st.load[a] - st.load[b] || a - b);
          unassign(st, hi, d, s);
          assign(st, takers[0], d, s);
          moved = true;
          break;
        }
      }
      if (moved) break;
    }
    if (!moved) break;
  }
  return toList(st);
}

// ------------------------------------------------------------------ pipeline

function planOf(problem, assignments, method) {
  // evaluateRoster() reports `assignments` as a count; spread it first so the
  // assignment list itself is never overwritten by that number.
  return { method, ...evaluateRoster(problem, assignments), assignmentCount: assignments.length, assignments, grid: rosterGrid(problem, assignments) };
}

/**
 * Full compiler entry point.
 *   input   { shifts?, demand: [[r_d,s]], employees: [{ id, name, maxShifts, unavailable, avoid }], minRestHours }
 *   options { solver: 'dsb'|'bsb'|'sa'|'tabu', seed, sb, sa, tabu, decodeTop, penalties }
 */
export function solveRoster(input, options = {}) {
  const t0 = now();
  const problem = normaliseRoster(input);
  const seed = options.seed ?? 1;
  const solver = options.solver || 'dsb';
  if (!['dsb', 'bsb', 'sa', 'tabu'].includes(solver)) throw new Error(`roster: unknown solver "${solver}"`);
  const baseline = planOf(problem, greedyRoster(problem), 'greedy-first-available');

  const tQ = now();
  const built = buildRosterQubo(problem, options.penalties || {});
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
      if (candidates.length >= (options.decodeTop ?? 8)) break;
    }
  } else candidates.push(result.spins);
  let best = null;
  for (const spins of candidates) {
    const x = spinsToBits(spins);
    const raw = [];
    for (let v = 0; v < built.variables; v++) if (x[v]) raw.push(built.vars[v]);
    const rawEval = evaluateRoster(problem, raw);
    const repaired = repairRoster(problem, raw);
    const ev = evaluateRoster(problem, repaired);
    if (!best || ev.cost < best.ev.cost) best = { repaired, ev, rawEval, energy: quboEnergy(built.qubo, x) };
  }
  let optimized = planOf(problem, best.repaired, `qubo-${solver}+repair`);
  let source = 'qubo';
  if (options.safeguard ?? true) {
    // Safeguard: the same repair applied to the classical roster; never return a worse plan.
    const reference = repairRoster(problem, baseline.assignments);
    const refEval = evaluateRoster(problem, reference);
    if (refEval.cost < optimized.cost) {
      optimized = planOf(problem, reference, 'greedy+repair');
      source = 'heuristic';
    }
  }
  optimized.source = source;
  return {
    problem: {
      employees: problem.employees.map((e) => ({ id: e.id, name: e.name, maxShifts: e.maxShifts, avoid: [...e.avoid] })),
      shifts: problem.shifts,
      days: problem.D,
      demand: problem.demand,
      totalDemand: problem.totalDemand,
      target: problem.target,
      minRestHours: problem.minRest,
      forbidden: problem.forbidden,
    },
    baseline,
    optimized,
    qubo: {
      solver,
      variables: built.variables,
      penalties: built.penalties,
      energy: best.energy,
      solverEnergy: result.energy,
      rawShortfall: best.rawEval.shortfall,
      rawHardViolations: best.rawEval.hardViolations,
      solverMs: result.elapsedMs,
      elapsedMs: now() - tQ,
    },
    validation: {
      baseline: validateRoster(problem, baseline),
      optimized: validateRoster(problem, optimized),
    },
    costSaved: baseline.cost - optimized.cost,
    timing: { totalMs: now() - t0 },
  };
}

// -------------------------------------------------------------------- presets

const NAMES = ['Ayşe', 'Mehmet', 'Elif', 'Can', 'Zeynep', 'Burak', 'Selin', 'Emre', 'Deniz', 'Murat', 'Gül', 'Kerem', 'Derya', 'Onur'];

export const ROSTER_PRESETS = {
  factory_3shift: {
    key: 'factory_3shift',
    minRestHours: 11,
    shifts: DEFAULT_SHIFTS,
    // Monday .. Sunday, [morning, evening, night]
    demand: [[4, 3, 2], [4, 3, 2], [4, 3, 2], [4, 3, 2], [4, 3, 2], [3, 2, 2], [2, 2, 1]],
    employees: NAMES.map((name, i) => ({
      id: `P${String(i + 1).padStart(2, '0')}`,
      name,
      maxShifts: name === 'Gül' ? 3 : name === 'Derya' ? 4 : 5,
      unavailable: name === 'Ayşe' ? [[0]] : name === 'Can' ? [[5], [6]] : name === 'Elif' ? [[2]] : name === 'Murat' ? [[3, 'N'], [4, 'N']] : [],
      avoid: ['Zeynep', 'Selin', 'Gül'].includes(name) ? ['N'] : [],
    })),
  },
};

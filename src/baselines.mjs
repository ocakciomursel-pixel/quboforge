// SPDX-License-Identifier: Apache-2.0
// Classical reference solvers on the same Ising form: simulated annealing,
// tabu search and a constructive greedy heuristic.

import { toCsr, localFields, energyFromFields, asIsing } from './qubo_ising.mjs';
import { makeRng, now } from './rng.mjs';

function typicalField(csr) {
  // RMS local field of a random spin configuration: sqrt(sum_j J_ij^2 + h_i^2).
  const { n, rowPtr, val, h } = csr;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    let sq = h[i] * h[i];
    for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) sq += val[p] * val[p];
    acc += Math.sqrt(sq);
  }
  return acc / Math.max(1, n) || 1;
}

/**
 * Metropolis-Hastings simulated annealing with geometric cooling.
 * One sweep = n single-spin-flip proposals in random order.
 */
export function simulatedAnnealing(model, options = {}) {
  const csr = options.csr || toCsr(asIsing(model));
  const { n, rowPtr, col, val } = csr;
  const sweeps = Math.max(1, Math.floor(options.sweeps ?? 400));
  const restarts = Math.max(1, Math.floor(options.restarts ?? 8));
  const rng = makeRng(options.seed ?? 1);
  const scale = typicalField(csr);
  const tHot = options.tHot ?? 2 * scale;
  const tCold = options.tCold ?? 0.02 * scale;
  const ratio = sweeps > 1 ? Math.pow(tCold / tHot, 1 / (sweeps - 1)) : 1;
  const t0 = now();
  const s = new Int8Array(n);
  const g = new Float64Array(n);
  let bestEnergy = Infinity;
  let bestSpins = null;
  const restartEnergies = new Float64Array(restarts);

  for (let r = 0; r < restarts; r++) {
    for (let i = 0; i < n; i++) s[i] = rng.next() < 0.5 ? -1 : 1;
    localFields(csr, s, g);
    let e = energyFromFields(csr, s, g);
    let runBest = e;
    let runBestSpins = Int8Array.from(s);
    let temp = tHot;
    for (let sweep = 0; sweep < sweeps; sweep++) {
      for (let k = 0; k < n; k++) {
        const i = rng.int(n);
        const dE = 2 * s[i] * g[i];
        if (dE <= 0 || rng.next() < Math.exp(-dE / temp)) {
          const delta = -2 * s[i];
          s[i] = -s[i];
          for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) g[col[p]] += val[p] * delta;
          e += dE;
          if (e < runBest - 1e-12) {
            runBest = e;
            runBestSpins = Int8Array.from(s);
          }
        }
      }
      temp *= ratio;
    }
    restartEnergies[r] = runBest;
    if (runBest < bestEnergy) {
      bestEnergy = runBest;
      bestSpins = runBestSpins;
    }
  }
  // Re-evaluate exactly to remove accumulated floating point drift.
  localFields(csr, bestSpins, g);
  return {
    solver: 'sa',
    spins: bestSpins,
    energy: energyFromFields(csr, bestSpins, g),
    restartEnergies,
    params: { sweeps, restarts, tHot, tCold },
    elapsedMs: now() - t0,
  };
}

/**
 * Tabu search with single-flip moves, randomised tenure and the usual
 * aspiration criterion (a tabu move is allowed if it yields a new global best).
 */
export function tabuSearch(model, options = {}) {
  const csr = options.csr || toCsr(asIsing(model));
  const { n, rowPtr, col, val } = csr;
  const iterations = Math.max(1, Math.floor(options.iterations ?? 40 * n));
  const restarts = Math.max(1, Math.floor(options.restarts ?? 4));
  const tenure = options.tenure ?? Math.max(4, Math.round(n / 8));
  const rng = makeRng(options.seed ?? 1);
  const t0 = now();
  const s = new Int8Array(n);
  const g = new Float64Array(n);
  const tabuUntil = new Int32Array(n);
  let bestEnergy = Infinity;
  let bestSpins = null;

  for (let r = 0; r < restarts; r++) {
    for (let i = 0; i < n; i++) s[i] = rng.next() < 0.5 ? -1 : 1;
    tabuUntil.fill(0);
    localFields(csr, s, g);
    let e = energyFromFields(csr, s, g);
    let runBest = e;
    let runBestSpins = Int8Array.from(s);
    for (let it = 1; it <= iterations; it++) {
      let pick = -1;
      let pickDelta = Infinity;
      for (let i = 0; i < n; i++) {
        const dE = 2 * s[i] * g[i];
        const isTabu = tabuUntil[i] > it;
        if (isTabu && !(e + dE < runBest - 1e-12)) continue;
        if (dE < pickDelta) {
          pickDelta = dE;
          pick = i;
        }
      }
      if (pick < 0) {
        // Every move is tabu: release the oldest one.
        let oldest = 0;
        for (let i = 1; i < n; i++) if (tabuUntil[i] < tabuUntil[oldest]) oldest = i;
        pick = oldest;
        pickDelta = 2 * s[pick] * g[pick];
      }
      const delta = -2 * s[pick];
      s[pick] = -s[pick];
      for (let p = rowPtr[pick]; p < rowPtr[pick + 1]; p++) g[col[p]] += val[p] * delta;
      e += pickDelta;
      tabuUntil[pick] = it + tenure + rng.int(Math.max(1, tenure >> 1));
      if (e < runBest - 1e-12) {
        runBest = e;
        runBestSpins = Int8Array.from(s);
      }
    }
    if (runBest < bestEnergy) {
      bestEnergy = runBest;
      bestSpins = runBestSpins;
    }
  }
  localFields(csr, bestSpins, g);
  return {
    solver: 'tabu',
    spins: bestSpins,
    energy: energyFromFields(csr, bestSpins, g),
    params: { iterations, restarts, tenure },
    elapsedMs: now() - t0,
  };
}

/**
 * Constructive greedy: spins start undecided (0). At every step the undecided
 * spin with the strongest local field is fixed along that field. No search.
 */
export function greedy(model, options = {}) {
  const csr = options.csr || toCsr(asIsing(model));
  const { n, rowPtr, col, val, h } = csr;
  const t0 = now();
  const s = new Int8Array(n);
  const g = Float64Array.from(h);
  const done = new Uint8Array(n);
  for (let step = 0; step < n; step++) {
    let pick = -1;
    let strength = -1;
    for (let i = 0; i < n; i++) {
      if (done[i]) continue;
      const a = Math.abs(g[i]);
      if (a > strength) {
        strength = a;
        pick = i;
      }
    }
    const value = g[pick] >= 0 ? 1 : -1;
    s[pick] = value;
    done[pick] = 1;
    for (let p = rowPtr[pick]; p < rowPtr[pick + 1]; p++) g[col[p]] += val[p] * value;
  }
  localFields(csr, s, g);
  return { solver: 'greedy', spins: s, energy: energyFromFields(csr, s, g), params: {}, elapsedMs: now() - t0 };
}

/** Exhaustive search (n <= 24) used as ground truth in tests and benchmarks. */
export function bruteForce(model) {
  const ising = asIsing(model);
  const csr = toCsr(ising);
  const { n, rowPtr, col, val } = csr;
  if (n > 24) throw new Error('bruteForce: n must be <= 24');
  const t0 = now();
  const s = new Int8Array(n).fill(-1);
  const g = new Float64Array(n);
  localFields(csr, s, g);
  let e = energyFromFields(csr, s, g);
  let bestEnergy = e;
  let worstEnergy = e;
  let bestCode = 0;
  let code = 0;
  const total = 2 ** n;
  // Gray-code walk: exactly one spin flips between consecutive states.
  for (let k = 1; k < total; k++) {
    const i = 31 - Math.clz32(k & -k);
    const dE = 2 * s[i] * g[i];
    const delta = -2 * s[i];
    s[i] = -s[i];
    for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) g[col[p]] += val[p] * delta;
    e += dE;
    code ^= 1 << i;
    if (e < bestEnergy - 1e-12) {
      bestEnergy = e;
      bestCode = code;
    }
    if (e > worstEnergy) worstEnergy = e;
  }
  const spins = new Int8Array(n);
  for (let i = 0; i < n; i++) spins[i] = (bestCode >> i) & 1 ? 1 : -1;
  localFields(csr, spins, g);
  return {
    solver: 'bruteforce',
    spins,
    energy: energyFromFields(csr, spins, g),
    worstEnergy,
    elapsedMs: now() - t0,
  };
}

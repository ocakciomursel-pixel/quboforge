// SPDX-License-Identifier: Apache-2.0
// B is row-major and its columns generate the lattice B Z^d.
import { createQubo, quboEnergy, quboToIsing } from '../qubo_ising.mjs';
import { dSB, bSB } from '../sb.mjs';
import { simulatedAnnealing, tabuSearch } from '../baselines.mjs';
import { energyTable, MAX_STATEVECTOR_QUBITS, optimizeQaoa, qaoaQasm3 } from '../quantum_bridge.mjs';
import { makeRng, now } from '../rng.mjs';

const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const normal = (basis, z) => basis.map((row) => dot(row, z));
const squared = (v) => dot(v, v);
const transpose = (rows) => rows[0].map((_, i) => rows.map((row) => row[i]));
const exactDot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0n);
const limit = 2 ** 45;

function validateBasis(basis) {
  const d = basis?.length;
  if (!Array.isArray(basis) || d < 4 || d > 10 ||
      !Array.from(basis).every((row) => Array.isArray(row) && row.length === d && Array.from(row).every(Number.isSafeInteger))) {
    throw new RangeError('B must be a square integer basis of dimension 4..10');
  }
}

// Fraction-free Gram–Schmidt. pivot[k] is the leading Gram determinant;
// terms[j][k] / pivot[k] is mu[j,k], and pivot[k] / pivot[k-1] is ||b*k||².
function gramSchmidt(columns) {
  const work = columns.map((a) => columns.map((b) => exactDot(a, b)));
  const terms = columns.map(() => []);
  const pivots = [];
  let previous = 1n;
  for (let k = 0; k < columns.length; k++) {
    const pivot = work[k][k];
    if (pivot <= 0n) throw new RangeError('B must have full rank');
    pivots.push(pivot);
    for (let j = k + 1; j < columns.length; j++) terms[j][k] = work[j][k];
    for (let i = k + 1; i < columns.length; i++) {
      for (let j = i; j < columns.length; j++) {
        const value = (pivot * work[i][j] - terms[i][k] * terms[j][k]) / previous;
        work[i][j] = work[j][i] = value;
      }
    }
    previous = pivot;
  }
  return { pivots, terms };
}

function nearest(numerator, denominator) {
  const sign = numerator < 0n ? -1n : 1n;
  return sign * ((2n * sign * numerator + denominator) / (2n * denominator));
}

function integerSqrt(n) {
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  while (true) {
    const next = (x + n / x) / 2n;
    if (next >= x) return x;
    x = next;
  }
}

function reduceLll(columns, gs) {
  const d = columns.length;
  const transform = columns.map((_, i) => columns.map((__, j) => i === j ? 1n : 0n));
  const determinant = integerSqrt(gs.pivots[d - 1]);
  let swaps = 0;
  for (let k = 1; k < d;) {
    for (let j = k - 1; j >= 0; j--) {
      const term = gs.terms[k][j];
      if (2n * term >= -gs.pivots[j] && 2n * term <= gs.pivots[j]) continue;
      const multiple = nearest(term, gs.pivots[j]);
      columns[k] = columns[k].map((x, i) => x - multiple * columns[j][i]);
      transform[k] = transform[k].map((x, i) => x - multiple * transform[j][i]);
      gs = gramSchmidt(columns);
    }
    const p = gs.pivots[k - 1];
    const u = gs.terms[k][k - 1];
    if (4n * gs.pivots[k] * (gs.pivots[k - 2] ?? 1n) >= 3n * p * p - 4n * u * u) {
      k++;
    } else {
      [columns[k - 1], columns[k]] = [columns[k], columns[k - 1]];
      [transform[k - 1], transform[k]] = [transform[k], transform[k - 1]];
      gs = gramSchmidt(columns);
      swaps++;
      k = Math.max(1, k - 1);
    }
  }
  return { columns, transform, determinant, swaps };
}

const jsonInteger = (x) => x >= -BigInt(Number.MAX_SAFE_INTEGER) && x <= BigInt(Number.MAX_SAFE_INTEGER)
  ? Number(x) : x.toString();

function vectorMetrics(z, vector, normSquared, determinant) {
  const norm = Math.sqrt(Number(normSquared));
  return { z, vector, normSquared, norm, hermiteFactor: norm / Number(determinant) ** (1 / z.length) };
}

/** Exact integer LLL with delta=3/4. The reported candidate is the shortest reduced column. */
export function lllReduce(basis) {
  const start = now();
  validateBasis(basis);
  const columns = transpose(basis).map((column) => column.map(BigInt));
  const reduced = reduceLll(columns, gramSchmidt(columns));
  const norms = reduced.columns.map((v) => exactDot(v, v));
  const best = norms.reduce((i, v, j) => v < norms[i] ? j : i, 0);
  return {
    ...vectorMetrics(reduced.transform[best].map(jsonInteger), reduced.columns[best].map(jsonInteger),
      jsonInteger(norms[best]), reduced.determinant),
    reducedBasis: transpose(reduced.columns).map((row) => row.map(jsonInteger)),
    transform: transpose(reduced.transform).map((row) => row.map(jsonInteger)),
    determinant: reduced.determinant.toString(),
    swaps: reduced.swaps,
    elapsedMs: now() - start,
  };
}

// The last bit is truncated so all bit configurations lie in [0, max].
function boundedWeights(max) {
  const weights = [];
  for (let w = 1; max > 0; w *= 2) {
    const value = Math.min(w, max);
    weights.push(value);
    max -= value;
  }
  return weights;
}

export function compileLatticeSvp(basis, { M = 1 } = {}) {
  validateBasis(basis);
  if (!Number.isInteger(M) || M < 1 || M > 31) throw new RangeError('M must be an integer in 1..31');
  const d = basis.length;
  const exactColumns = transpose(basis).map((column) => column.map(BigInt));
  const determinant = integerSqrt(gramSchmidt(exactColumns).pivots[d - 1]);
  const penalty = Number(exactColumns.reduce((min, v) => {
    const norm2 = exactDot(v, v);
    return min === null || norm2 < min ? norm2 : min;
  }, null) + 1n);
  const weights = boundedWeights(M);
  const variables = [];
  for (let coordinate = 0; coordinate < d; coordinate++) {
    for (const sign of [1, -1]) {
      for (const weight of weights) variables.push({ coordinate, sign, weight });
    }
  }
  const dataBits = variables.length;
  const slackWeights = boundedWeights(dataBits - 1);
  const count = [...Array(dataBits).fill(1), ...slackWeights.map((w) => -w)];
  // A bound on the sum of absolute coefficients, including cancellation inside
  // dot products, keeps all energies and quarter-integer Ising terms exact.
  const radius = basis.reduce((sum, row) => sum + (M * row.reduce((acc, x) => acc + Math.abs(x), 0)) ** 2, 0);
  if (4 * radius + penalty * ((2 * dataBits) ** 2 + d * weights.length ** 2) > limit) {
    throw new RangeError('B and M exceed the exact QUBO coefficient budget');
  }
  const columns = transpose(basis);
  const gram = columns.map((a) => columns.map((b) => dot(a, b)));
  const n = count.length;
  const model = createQubo(n, penalty);
  // E = ||Bz||² + P(sum(data bits) - 1 - slack)²
  //              + P sum(positive_i_bits * negative_i_bits).
  for (let i = 0; i < n; i++) {
    model.Q[i * n + i] = penalty * (count[i] ** 2 - 2 * count[i]);
    if (i < dataBits) {
      const a = variables[i];
      model.Q[i * n + i] += a.weight ** 2 * gram[a.coordinate][a.coordinate];
    }
    for (let j = i + 1; j < n; j++) {
      let value = 2 * penalty * count[i] * count[j];
      if (j < dataBits) {
        const a = variables[i], b = variables[j];
        value += 2 * a.sign * b.sign * a.weight * b.weight * gram[a.coordinate][b.coordinate];
        if (a.coordinate === b.coordinate && a.sign !== b.sign) value += penalty;
      }
      model.Q[i * n + j] = value;
    }
  }
  return { model, ising: quboToIsing(model), basis: basis.map((row) => [...row]), d, M, weights, variables,
    dataBits, slackWeights, determinant: determinant.toString(), penalty, normSquaredUpperBound: radius };
}

export function decodeLatticeSvp(compiled, bits) {
  const { d, model, basis, determinant, variables, dataBits, slackWeights } = compiled;
  if (bits?.length !== model.n || Array.from(bits).some((bit) => bit !== 0 && bit !== 1)) {
    throw new RangeError('Expected a binary assignment of the model width');
  }
  const z = Array(d).fill(0);
  const signs = Array(d).fill(0);
  let active = 0;
  let conflicts = 0;
  for (let i = 0; i < dataBits; i++) {
    if (!bits[i]) continue;
    const { coordinate, sign, weight } = variables[i];
    if (signs[coordinate] && sign !== signs[coordinate]) conflicts++;
    signs[coordinate] ||= sign;
    z[coordinate] += sign * weight;
    active++;
  }
  const slack = slackWeights.reduce((sum, w, i) => sum + w * bits[dataBits + i], 0);
  const vector = normal(basis, z);
  const feasible = conflicts === 0 && active === 1 + slack;
  return { ...vectorMetrics(z, vector, squared(vector), determinant), feasible, energy: quboEnergy(model, bits) };
}

export function encodeLatticeSvp(compiled, z) {
  const { weights, d, M, model, dataBits, slackWeights } = compiled;
  if (z.length !== d || Array.from(z).some((v) => !Number.isInteger(v) || Math.abs(v) > M) || !Array.from(z).some(Boolean)) {
    throw new RangeError('z must be nonzero with integer coordinates in [-M, M]');
  }
  const bits = new Uint8Array(model.n);
  const encode = (value, weights, offset) => {
    let active = 0;
    for (let i = weights.length - 1; i >= 0; i--) {
      if (value < weights[i]) continue;
      bits[offset + i] = 1;
      value -= weights[i];
      active++;
    }
    return active;
  };
  let active = 0;
  for (let i = 0; i < d; i++) {
    active += encode(Math.abs(z[i]), weights, (2 * i + Number(z[i] < 0)) * weights.length);
  }
  encode(active - 1, slackWeights, dataBits);
  return bits;
}

/** Reproducible public benchmark bases with q=31 and no secret or error samples. */
export function latticePreset(family = 'goldstein-mayer', d = 4, seed = 7) {
  if (!Number.isInteger(d) || d < 4 || d > 10) throw new RangeError('d must be an integer in 4..10');
  if (!['goldstein-mayer', 'ajtai', 'lwe-primal'].includes(family)) throw new RangeError('Unknown lattice family');
  const q = 31, rng = makeRng(seed);
  const k = family === 'goldstein-mayer' ? 1 : Math.floor(d / 2);
  const lwe = family === 'lwe-primal';
  const basis = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => {
    if (i === j) return (lwe ? i >= k : i < k) ? q : 1;
    if (lwe ? i >= k && j < k : i < k && j >= k) return Math.floor(rng.next() * q) - (q - 1) / 2;
    return 0;
  }));
  return { family, basis, q, k };
}

function boundedReference(compiled) {
  const { M, d, basis, determinant } = compiled;
  const count = (2 * M + 1) ** d;
  if (count > 100_000) return null;
  const start = now();
  const z = Array(d).fill(-M);
  let best = Infinity, winner;
  for (let assignment = 0; assignment < count; assignment++) {
    if (z.some(Boolean)) {
      const norm2 = squared(normal(basis, z));
      if (norm2 < best) { best = norm2; winner = [...z]; }
    }
    for (let i = 0; i < d; i++) {
      if (++z[i] <= M) break;
      z[i] = -M;
    }
  }
  return { ...vectorMetrics(winner, normal(basis, winner), best, determinant), elapsedMs: now() - start };
}

// Exact minimax height between a bounded ground state and its negative,
// using single-bit moves and allowing constraint violations along the path.
function barrier(compiled, reference, table) {
  const { model, penalty } = compiled;
  const lowerBound = Math.max(0, penalty - reference.normSquared);
  if (!table) return { lowerBound, exact: null };
  const bitCode = (z) => encodeLatticeSvp(compiled, z).reduce((code, bit, i) => code | (bit << i), 0);
  const start = bitCode(reference.z), finish = bitCode(reference.z.map((v) => -v));
  const heights = [...new Set(table)].sort((a, b) => a - b);
  const queue = new Uint16Array(table.length), seen = new Uint8Array(table.length);
  let lo = 0, hi = heights.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (table[start] > heights[mid]) { lo = mid + 1; continue; }
    seen.fill(0);
    queue[0] = start;
    seen[start] = 1;
    let count = 1;
    for (let pos = 0; pos < count && !seen[finish]; pos++) {
      for (let j = 0; j < model.n; j++) {
        const next = queue[pos] ^ (1 << j);
        if (seen[next] || table[next] > heights[mid]) continue;
        seen[next] = 1;
        queue[count++] = next;
      }
    }
    if (seen[finish]) hi = mid;
    else lo = mid + 1;
  }
  return { lowerBound, exact: heights[lo] - table[start] };
}

/** Run the existing solvers on one identical Hamiltonian. QAOA is sampled when statevector size permits. */
export function benchmarkLatticeSvp(basis, { M = 1, seed = 7, p = 1 } = {}) {
  if (!Number.isInteger(p) || p < 1 || p > 3) throw new RangeError('p must be an integer in 1..3');
  const compiled = compileLatticeSvp(basis, { M });
  const { model, ising, d } = compiled;
  const lll = lllReduce(basis);
  const inBox = lll.z.every((v) => typeof v === 'number' && Math.abs(v) <= M);
  const tableInfo = model.n <= MAX_STATEVECTOR_QUBITS ? energyTable(ising) : null;
  const reference = boundedReference(compiled);
  const results = [
    ['dsb', dSB(ising, { seed, steps: 280, nTrajectories: 20 })],
    ['bsb', bSB(ising, { seed, steps: 280, nTrajectories: 20 })],
    ['sa', simulatedAnnealing(ising, { seed, sweeps: 220, restarts: 8 })],
    ['tabu', tabuSearch(ising, { seed, iterations: 40 * model.n, restarts: 5 })],
  ].map(([solver, run]) => ({ solver, elapsedMs: run.elapsedMs,
    ...decodeLatticeSvp(compiled, Array.from(run.spins, (s) => Number(s > 0))) }));
  let angles = {};
  let qaoa = { status: 'circuit-only', limit: MAX_STATEVECTOR_QUBITS };
  if (tableInfo) {
    const run = optimizeQaoa(ising, { p, seed, shots: 512, gridGamma: 5, gridBeta: 6, maxEvals: 90, tableInfo });
    const bits = run.bestSample.bits;
    angles = { gammas: run.gammas, betas: run.betas };
    qaoa = { status: 'sampled', shots: 512, expectation: run.expectation, evaluated: run.evals };
    results.push({ solver: 'qaoa', elapsedMs: run.elapsedMs, ...decodeLatticeSvp(compiled, bits) });
  }
  return { d, M, n: model.n, determinant: compiled.determinant, dataBits: compiled.dataBits,
    penalty: compiled.penalty, normSquaredUpperBound: compiled.normSquaredUpperBound,
    lll: { ...lll, inBox }, reference, results, barrier: reference ? barrier(compiled, reference, tableInfo?.table) : null,
    qaoa, qasm: qaoaQasm3(ising, { p, ...angles }) };
}

/** Model-size projections for the indicated vector spaces, without building those matrices. */
export function latticeScaling(M = 1) {
  if (!Number.isInteger(M) || M < 1 || M > 31) throw new RangeError('M must be an integer in 1..31');
  return [
    ['ML-KEM · polynomial', 256, 3329], ['ML-KEM-512', 512, 3329], ['ML-KEM-768', 768, 3329],
    ['ML-KEM-1024', 1024, 3329], ['ML-DSA-65 · signing', 1280, 8380417], ['ML-DSA-65 · public', 1536, 8380417],
  ].map(([profile, d, q]) => {
    const dataBits = 2 * d * boundedWeights(M).length;
    const qubits = dataBits + boundedWeights(dataBits - 1).length;
    return { profile, d, q, qubits, log10States: qubits * Math.log10(2),
      log10Vectors: d * Math.log10(2 * M + 1), maxZzTerms: qubits * (qubits - 1) / 2,
      // For B=qI, the exact objective of M e₁ is q²M².
      log10EnergyScale: 2 * (Math.log10(q) + Math.log10(M)), qIdentitySignBarrier: 1,
      // Hypothetical coefficient range M=2^d, under the same qI model.
      growingBoundQubits: 2 * d * (d + 1) + boundedWeights(2 * d * (d + 1) - 1).length,
      log10GrowingEnergyScale: 2 * (Math.log10(q) + d * Math.log10(2)) };
  });
}

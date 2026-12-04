// SPDX-License-Identifier: Apache-2.0
// Noisy QAOA and zero-noise extrapolation (ZNE).
//
// The emitted OpenQASM 3 circuit is executed on an exact density matrix
// (n <= 8 qubits) with a gate-level depolarizing noise model:
//
//   after every 1-qubit gate:  rho -> (1 - 4 p1 / 3) rho + (4 p1 / 3) Tr_q(rho) (x) I / 2
//   after every 2-qubit gate:  rho -> (1 - 16 p2 / 15) rho + (16 p2 / 15) Tr_ab(rho) (x) I / 4
//
// which is the uniform Pauli channel with total error probability p1 (p2).
// An optional symmetric readout error flips each measured bit with probability
// `readout`. Noise is scaled by unitary gate folding, G -> G (G^dagger G)^k with
// scale factor lambda = 2k + 1 (lambda in {1, 3, 5} by default), exactly what
// Mitiq's fold_gates_from_left does for odd integer scale factors. The
// zero-noise value is recovered by Richardson extrapolation
//
//   E(0) = sum_k E(lambda_k) prod_{j != k} lambda_j / (lambda_j - lambda_k)
//
// and, for comparison, by a least-squares linear fit. Everything is
// deterministic: there is no shot noise, so the mitigation effect is visible on
// its own. Readout error is not scaled by folding and therefore not removed.

import { asIsing } from './qubo_ising.mjs';
import { parseQasm3, energyTable, optimizeQaoa, qaoaQasm3 } from './quantum_bridge.mjs';
import { now } from './rng.mjs';

export const MAX_DENSITY_QUBITS = 8;

const R = Math.SQRT1_2;

/** 2x2 gate matrix [a_re, a_im, b_re, b_im, c_re, c_im, d_re, d_im] for [[a, b], [c, d]]. */
function matrix1(gate, params) {
  const t = params[0] || 0;
  const c = Math.cos(t / 2);
  const s = Math.sin(t / 2);
  switch (gate) {
    case 'h': return [R, 0, R, 0, R, 0, -R, 0];
    case 'x': return [0, 0, 1, 0, 1, 0, 0, 0];
    case 'y': return [0, 0, 0, -1, 0, 1, 0, 0];
    case 'z': return [1, 0, 0, 0, 0, 0, -1, 0];
    case 's': return [1, 0, 0, 0, 0, 0, 0, 1];
    case 'sdg': return [1, 0, 0, 0, 0, 0, 0, -1];
    case 'sx': return [0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5];
    case 'sxdg': return [0.5, -0.5, 0.5, 0.5, 0.5, 0.5, 0.5, -0.5];
    case 'rx': return [c, 0, 0, -s, 0, -s, c, 0];
    case 'ry': return [c, 0, -s, 0, s, 0, c, 0];
    case 'rz': return [c, -s, 0, 0, 0, 0, c, s];
    case 'p': return [1, 0, 0, 0, 0, 0, Math.cos(t), Math.sin(t)];
    default: throw new Error(`noise model: no matrix for gate "${gate}"`);
  }
}

const SELF_INVERSE = new Set(['h', 'x', 'y', 'z', 'cx', 'cz']);
const INVERSE_NAME = { s: 'sdg', sdg: 's', sx: 'sxdg', sxdg: 'sx' };

export function inverseOp(op) {
  if (SELF_INVERSE.has(op.gate)) return { ...op };
  if (INVERSE_NAME[op.gate]) return { ...op, gate: INVERSE_NAME[op.gate] };
  if (['rx', 'ry', 'rz', 'p'].includes(op.gate)) return { ...op, params: op.params.map((v) => -v) };
  throw new Error(`noise model: cannot invert gate "${op.gate}"`);
}

/**
 * Unitary gate folding: every gate G becomes G (G^dagger G)^k, k = (scale - 1) / 2.
 * The folded circuit implements the same unitary with `scale` times as many gates.
 */
export function foldGates(ops, scale) {
  if (!(Number.isInteger(scale) && scale >= 1 && scale % 2 === 1)) {
    throw new Error(`gate folding needs an odd integer scale factor, got ${scale}`);
  }
  const k = (scale - 1) / 2;
  const out = [];
  for (const op of ops) {
    out.push(op);
    for (let r = 0; r < k; r++) {
      out.push(inverseOp(op));
      out.push(op);
    }
  }
  return out;
}

// ------------------------------------------------------------ density matrix

export function createDensityMatrix(n) {
  if (n > MAX_DENSITY_QUBITS) throw new Error(`density matrix simulation is limited to ${MAX_DENSITY_QUBITS} qubits (got ${n})`);
  const dim = 2 ** n;
  const re = new Float64Array(dim * dim);
  const im = new Float64Array(dim * dim);
  re[0] = 1;
  return { n, dim, re, im };
}

function applyUnitary1(state, q, m) {
  const { re, im, dim } = state;
  const bit = 1 << q;
  for (let c = 0; c < dim; c++) {
    for (let r0 = 0; r0 < dim; r0++) {
      if (r0 & bit) continue;
      const i0 = r0 * dim + c;
      const i1 = (r0 | bit) * dim + c;
      const ar = re[i0];
      const ai = im[i0];
      const br = re[i1];
      const bi = im[i1];
      re[i0] = m[0] * ar - m[1] * ai + m[2] * br - m[3] * bi;
      im[i0] = m[0] * ai + m[1] * ar + m[2] * bi + m[3] * br;
      re[i1] = m[4] * ar - m[5] * ai + m[6] * br - m[7] * bi;
      im[i1] = m[4] * ai + m[5] * ar + m[6] * bi + m[7] * br;
    }
  }
  for (let r = 0; r < dim; r++) {
    const row = r * dim;
    for (let c0 = 0; c0 < dim; c0++) {
      if (c0 & bit) continue;
      const i0 = row + c0;
      const i1 = row + (c0 | bit);
      const ar = re[i0];
      const ai = im[i0];
      const br = re[i1];
      const bi = im[i1];
      // (rho M^dagger)[r, c] = sum_k rho[r, k] conj(M[c, k])
      re[i0] = ar * m[0] + ai * m[1] + br * m[2] + bi * m[3];
      im[i0] = ai * m[0] - ar * m[1] + bi * m[2] - br * m[3];
      re[i1] = ar * m[4] + ai * m[5] + br * m[6] + bi * m[7];
      im[i1] = ai * m[4] - ar * m[5] + bi * m[6] - br * m[7];
    }
  }
}

function applyCx(state, control, target) {
  const { re, im, dim } = state;
  const cb = 1 << control;
  const tb = 1 << target;
  const swap = (a, b) => {
    let t = re[a];
    re[a] = re[b];
    re[b] = t;
    t = im[a];
    im[a] = im[b];
    im[b] = t;
  };
  for (let r = 0; r < dim; r++) {
    if (!(r & cb) || r & tb) continue;
    const r2 = r | tb;
    for (let c = 0; c < dim; c++) swap(r * dim + c, r2 * dim + c);
  }
  for (let c = 0; c < dim; c++) {
    if (!(c & cb) || c & tb) continue;
    const c2 = c | tb;
    for (let r = 0; r < dim; r++) swap(r * dim + c, r * dim + c2);
  }
}

function applyCz(state, a, b) {
  const { re, im, dim } = state;
  const mask = (1 << a) | (1 << b);
  for (let r = 0; r < dim; r++) {
    const sr = (r & mask) === mask ? -1 : 1;
    for (let c = 0; c < dim; c++) {
      const sc = (c & mask) === mask ? -1 : 1;
      if (sr * sc < 0) {
        re[r * dim + c] = -re[r * dim + c];
        im[r * dim + c] = -im[r * dim + c];
      }
    }
  }
}

/** rho -> (1 - lam) rho + lam Tr_q(rho) (x) I / 2 */
export function depolarize1(state, q, lam) {
  if (!(lam > 0)) return;
  const { re, im, dim } = state;
  const bit = 1 << q;
  const keep = 1 - lam;
  for (let r0 = 0; r0 < dim; r0++) {
    if (r0 & bit) continue;
    const r1 = r0 | bit;
    for (let c0 = 0; c0 < dim; c0++) {
      if (c0 & bit) continue;
      const c1 = c0 | bit;
      const i00 = r0 * dim + c0;
      const i11 = r1 * dim + c1;
      const i01 = r0 * dim + c1;
      const i10 = r1 * dim + c0;
      const avgRe = 0.5 * (re[i00] + re[i11]);
      const avgIm = 0.5 * (im[i00] + im[i11]);
      re[i00] = keep * re[i00] + lam * avgRe;
      im[i00] = keep * im[i00] + lam * avgIm;
      re[i11] = keep * re[i11] + lam * avgRe;
      im[i11] = keep * im[i11] + lam * avgIm;
      re[i01] *= keep;
      im[i01] *= keep;
      re[i10] *= keep;
      im[i10] *= keep;
    }
  }
}

/** rho -> (1 - lam) rho + lam Tr_ab(rho) (x) I / 4 */
export function depolarize2(state, a, b, lam) {
  if (!(lam > 0)) return;
  const { re, im, dim } = state;
  const ba = 1 << a;
  const bb = 1 << b;
  const subs = [0, ba, bb, ba | bb];
  const keep = 1 - lam;
  for (let r0 = 0; r0 < dim; r0++) {
    if (r0 & ba || r0 & bb) continue;
    for (let c0 = 0; c0 < dim; c0++) {
      if (c0 & ba || c0 & bb) continue;
      let avgRe = 0;
      let avgIm = 0;
      for (const s of subs) {
        avgRe += re[(r0 | s) * dim + (c0 | s)];
        avgIm += im[(r0 | s) * dim + (c0 | s)];
      }
      avgRe *= 0.25;
      avgIm *= 0.25;
      for (const sr of subs) {
        for (const sc of subs) {
          const idx = (r0 | sr) * dim + (c0 | sc);
          if (sr === sc) {
            re[idx] = keep * re[idx] + lam * avgRe;
            im[idx] = keep * im[idx] + lam * avgIm;
          } else {
            re[idx] *= keep;
            im[idx] *= keep;
          }
        }
      }
    }
  }
}

export function applyOp(state, op, noise = {}) {
  const p1 = noise.p1 ?? 0;
  const p2 = noise.p2 ?? 0;
  if (op.gate === 'cx' || op.gate === 'cz') {
    if (op.gate === 'cx') applyCx(state, op.qubits[0], op.qubits[1]);
    else applyCz(state, op.qubits[0], op.qubits[1]);
    depolarize2(state, op.qubits[0], op.qubits[1], (16 * p2) / 15);
  } else {
    applyUnitary1(state, op.qubits[0], matrix1(op.gate, op.params));
    depolarize1(state, op.qubits[0], (4 * p1) / 3);
  }
}

export function diagonal(state) {
  const { re, dim } = state;
  const probs = new Float64Array(dim);
  for (let z = 0; z < dim; z++) probs[z] = Math.max(0, re[z * dim + z]);
  return probs;
}

export function trace(state) {
  let t = 0;
  for (let z = 0; z < state.dim; z++) t += state.re[z * state.dim + z];
  return t;
}

/** Symmetric readout error: every measured bit flips with probability e. */
export function applyReadoutError(probs, n, e) {
  if (!(e > 0)) return probs;
  let cur = Float64Array.from(probs);
  for (let q = 0; q < n; q++) {
    const bit = 1 << q;
    const next = new Float64Array(cur.length);
    for (let z = 0; z < cur.length; z++) next[z] = (1 - e) * cur[z] + e * cur[z ^ bit];
    cur = next;
  }
  return cur;
}

/**
 * Execute an OpenQASM 3 subset program on a density matrix with depolarizing
 * gate noise, folded by `scale`. Returns measurement probabilities.
 *   noise { p1, p2, readout, scale }
 */
export function simulateNoisyQasm(text, noise = {}, inputs = {}) {
  const { ok, errors, program } = parseQasm3(text, inputs);
  if (!ok) throw new Error(`invalid OpenQASM 3 program: ${errors.join('; ')}`);
  const n = program.numQubits;
  const state = createDensityMatrix(n);
  const ops = foldGates(program.ops, noise.scale ?? 1);
  for (const op of ops) applyOp(state, op, noise);
  const probs = applyReadoutError(diagonal(state), n, noise.readout ?? 0);
  return { numQubits: n, probs, trace: trace(state), gates: ops.length, twoQubitGates: ops.filter((o) => o.qubits.length === 2).length };
}

// ---------------------------------------------------------------- extrapolation

/** Richardson (Lagrange) extrapolation of values measured at `scales` to scale 0. */
export function richardsonExtrapolate(scales, values) {
  if (scales.length !== values.length || !scales.length) throw new Error('richardson: scales and values must have the same non-zero length');
  let e = 0;
  for (let k = 0; k < scales.length; k++) {
    let w = 1;
    for (let j = 0; j < scales.length; j++) {
      if (j === k) continue;
      if (scales[j] === scales[k]) throw new Error('richardson: scale factors must be distinct');
      w *= scales[j] / (scales[j] - scales[k]);
    }
    e += w * values[k];
  }
  return e;
}

/** Least-squares straight line through (scale, value); returns the intercept at scale 0. */
export function linearExtrapolate(scales, values) {
  const m = scales.length;
  if (m < 2) return values[0];
  const mx = scales.reduce((a, b) => a + b, 0) / m;
  const my = values.reduce((a, b) => a + b, 0) / m;
  let sxx = 0;
  let sxy = 0;
  for (let k = 0; k < m; k++) {
    sxx += (scales[k] - mx) ** 2;
    sxy += (scales[k] - mx) * (values[k] - my);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return my - slope * mx;
}

// --------------------------------------------------------------------- driver

/**
 * Optimise a QAOA circuit on the ideal statevector, run it under depolarizing
 * noise at several folding scale factors and extrapolate to zero noise.
 *   options { p (1..3), seed, p1, p2, readout, scales ([1, 3, 5]), gammas, betas, maxEvals }
 */
export function zneQaoa(model, options = {}) {
  const t0 = now();
  const ising = asIsing(model);
  if (ising.n > MAX_DENSITY_QUBITS) throw new Error(`ZNE demo is limited to ${MAX_DENSITY_QUBITS} qubits (got ${ising.n})`);
  const table = energyTable(ising);
  let gammas = options.gammas;
  let betas = options.betas;
  let ideal;
  const p = options.p ?? (gammas ? gammas.length : 1);
  let qasm;
  if (gammas && betas) {
    qasm = qaoaQasm3(ising, { p, gammas, betas });
    const exact = simulateNoisyQasm(qasm, {});
    ideal = exact.probs.reduce((a, pr, z) => a + pr * table.table[z], 0);
  } else {
    const q = optimizeQaoa(ising, { p, seed: options.seed ?? 1, tableInfo: table, maxEvals: options.maxEvals ?? 1500 });
    gammas = q.gammas;
    betas = q.betas;
    qasm = q.qasm;
    ideal = q.expectation;
  }
  const noise = { p1: options.p1 ?? 0.001, p2: options.p2 ?? 0.01, readout: options.readout ?? 0 };
  const scales = options.scales ?? [1, 3, 5];
  const noisy = scales.map((scale) => {
    const run = simulateNoisyQasm(qasm, { ...noise, scale });
    const expectation = run.probs.reduce((a, pr, z) => a + pr * table.table[z], 0);
    return { scale, expectation, gates: run.gates, twoQubitGates: run.twoQubitGates };
  });
  const values = noisy.map((r) => r.expectation);
  const richardson = richardsonExtrapolate(scales, values);
  const linear = linearExtrapolate(scales, values);
  const mixed = table.table.reduce((a, e) => a + e, 0) / table.dim;
  return {
    numQubits: ising.n,
    p,
    gammas,
    betas,
    qasm,
    noise,
    scales,
    ideal,
    mixed,
    groundEnergy: table.min,
    noisy,
    zne: { richardson, linear },
    errors: {
      unmitigated: Math.abs(values[0] - ideal),
      richardson: Math.abs(richardson - ideal),
      linear: Math.abs(linear - ideal),
    },
    elapsedMs: now() - t0,
  };
}

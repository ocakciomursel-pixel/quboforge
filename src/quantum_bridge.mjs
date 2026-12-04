// SPDX-License-Identifier: Apache-2.0
// Quantum bridge: OpenQASM 3.0 QAOA circuits, an exact statevector QAOA
// simulator, a gate-level OpenQASM 3 subset simulator used for cross-checking,
// and Hamiltonian exporters for Qiskit and PennyLane.
//
// Qubit encoding: measured bit b_i = 1  <=>  x_i = 1  <=>  s_i = +1, hence
// s_i = -Z_i and the cost Hamiltonian of E(s) = -1/2 s^T J s - h^T s + c is
//
//   H_C = sum_{i<j} (-J_ij) Z_i Z_j + sum_i h_i Z_i + c
//
// QAOA layer l:  exp(-i gamma_l H_C) then exp(-i beta_l sum_i X_i), realised as
//   cx q[i], q[j]; rz(2 gamma w_ij) q[j]; cx q[i], q[j];      (w_ij = -J_ij)
//   rz(2 gamma h_i) q[i];
//   rx(2 beta) q[i];

import { asIsing, toCsr, localFields, energyFromFields } from './qubo_ising.mjs';
import { makeRng, now } from './rng.mjs';

export const MAX_STATEVECTOR_QUBITS = 14;

// ------------------------------------------------------------ Pauli operators

export function isingToPauli(model) {
  const ising = asIsing(model);
  const { n, J, h } = ising;
  const zz = [];
  const z = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const w = -0.5 * (J[i * n + j] + J[j * n + i]);
      if (w !== 0) zz.push({ i, j, coeff: w });
    }
    if (h[i] !== 0) z.push({ i, coeff: h[i] });
  }
  return { numQubits: n, zz, z, offset: ising.offset };
}

function fmt(v) {
  if (Object.is(v, -0)) return '0';
  const s = Number(v.toPrecision(12)).toString();
  return s;
}

/**
 * Emit an OpenQASM 3.0 QAOA circuit.
 *   p        number of layers (1..3 in the product UI; any p >= 1 works)
 *   gammas   numeric angles; if omitted the circuit is parametric and declares
 *            `input float[64] gamma_l; input float[64] beta_l;`
 *   measureStyle  'arrow' -> `measure q -> c;`   'assign' -> `c = measure q;`
 */
export function qaoaQasm3(model, options = {}) {
  const pauli = isingToPauli(model);
  const n = pauli.numQubits;
  const p = options.p ?? (options.gammas ? options.gammas.length : 1);
  const { gammas, betas } = options;
  const parametric = !gammas || !betas;
  if (!parametric && (gammas.length !== p || betas.length !== p)) {
    throw new Error('qaoaQasm3: gammas and betas must both have length p');
  }
  const measure = options.measure ?? true;
  const style = options.measureStyle || 'arrow';
  const lines = [];
  lines.push('OPENQASM 3.0;');
  lines.push('include "stdgates.inc";');
  lines.push('');
  lines.push(`// quboforge QAOA circuit: ${n} qubits, p = ${p}`);
  lines.push('// H_C = sum_{i<j} w_ij Z_i Z_j + sum_i h_i Z_i   (bit 1 <=> x_i = 1)');
  lines.push(`// ${pauli.zz.length} ZZ terms, ${pauli.z.length} Z terms, offset ${fmt(pauli.offset)}`);
  if (parametric) {
    for (let l = 1; l <= p; l++) {
      lines.push(`input float[64] gamma_${l};`);
      lines.push(`input float[64] beta_${l};`);
    }
  }
  lines.push(`qubit[${n}] q;`);
  lines.push(`bit[${n}] c;`);
  lines.push('');
  lines.push('h q;');
  for (let l = 1; l <= p; l++) {
    lines.push('');
    lines.push(`// layer ${l}: cost unitary exp(-i gamma H_C)`);
    const angle = (coeff) =>
      parametric ? `${fmt(2 * coeff)} * gamma_${l}` : fmt(2 * gammas[l - 1] * coeff);
    for (const term of pauli.zz) {
      lines.push(`cx q[${term.i}], q[${term.j}];`);
      lines.push(`rz(${angle(term.coeff)}) q[${term.j}];`);
      lines.push(`cx q[${term.i}], q[${term.j}];`);
    }
    for (const term of pauli.z) lines.push(`rz(${angle(term.coeff)}) q[${term.i}];`);
    lines.push(`// layer ${l}: mixer unitary exp(-i beta sum X)`);
    lines.push(parametric ? `rx(2 * beta_${l}) q;` : `rx(${fmt(2 * betas[l - 1])}) q;`);
  }
  if (measure) {
    lines.push('');
    lines.push(style === 'assign' ? 'c = measure q;' : 'measure q -> c;');
  }
  return lines.join('\n') + '\n';
}

// ----------------------------------------------------- energy table (diagonal)

/** Energies of all 2^n computational basis states (index bit i = b_i). */
export function energyTable(model) {
  const ising = asIsing(model);
  const csr = toCsr(ising);
  const { n, rowPtr, col, val } = csr;
  if (n > MAX_STATEVECTOR_QUBITS) {
    throw new Error(`statevector simulation is limited to ${MAX_STATEVECTOR_QUBITS} qubits (got ${n})`);
  }
  const dim = 2 ** n;
  const table = new Float64Array(dim);
  const s = new Int8Array(n).fill(-1);
  const g = new Float64Array(n);
  localFields(csr, s, g);
  let e = energyFromFields(csr, s, g);
  table[0] = e;
  let code = 0;
  let min = e;
  let max = e;
  let argmin = 0;
  for (let k = 1; k < dim; k++) {
    const i = 31 - Math.clz32(k & -k);
    const dE = 2 * s[i] * g[i];
    const delta = -2 * s[i];
    s[i] = -s[i];
    for (let q = rowPtr[i]; q < rowPtr[i + 1]; q++) g[col[q]] += val[q] * delta;
    e += dE;
    code ^= 1 << i;
    table[code] = e;
    if (e < min) {
      min = e;
      argmin = code;
    }
    if (e > max) max = e;
  }
  // Remove Gray-walk drift on the extremal value.
  for (let i = 0; i < n; i++) s[i] = (argmin >> i) & 1 ? 1 : -1;
  localFields(csr, s, g);
  min = energyFromFields(csr, s, g);
  table[argmin] = min;
  return { n, dim, table, min, max, argmin };
}

// ------------------------------------------------------- statevector QAOA core

function applyRxAll(re, im, n, beta) {
  const c = Math.cos(beta);
  const sn = Math.sin(beta);
  const dim = re.length;
  for (let q = 0; q < n; q++) {
    const bit = 1 << q;
    for (let base = 0; base < dim; base += bit << 1) {
      for (let off = 0; off < bit; off++) {
        const i0 = base + off;
        const i1 = i0 + bit;
        const r0 = re[i0];
        const m0 = im[i0];
        const r1 = re[i1];
        const m1 = im[i1];
        re[i0] = c * r0 + sn * m1;
        im[i0] = c * m0 - sn * r1;
        re[i1] = c * r1 + sn * m0;
        im[i1] = c * m1 - sn * r0;
      }
    }
  }
}

/** |psi(gamma, beta)> = prod_l exp(-i beta_l B) exp(-i gamma_l H_C) |+>^n */
export function qaoaStatevector(tableInfo, gammas, betas) {
  const { n, dim, table } = tableInfo;
  const re = new Float64Array(dim).fill(1 / Math.sqrt(dim));
  const im = new Float64Array(dim);
  for (let l = 0; l < gammas.length; l++) {
    const gamma = gammas[l];
    for (let z = 0; z < dim; z++) {
      const theta = -gamma * table[z];
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      const r = re[z];
      const m = im[z];
      re[z] = r * c - m * sn;
      im[z] = r * sn + m * c;
    }
    applyRxAll(re, im, n, betas[l]);
  }
  return { re, im };
}

export function probabilities(state) {
  const { re, im } = state;
  const probs = new Float64Array(re.length);
  for (let z = 0; z < re.length; z++) probs[z] = re[z] * re[z] + im[z] * im[z];
  return probs;
}

export function qaoaExpectation(tableInfo, gammas, betas) {
  const { re, im } = qaoaStatevector(tableInfo, gammas, betas);
  const table = tableInfo.table;
  let e = 0;
  for (let z = 0; z < re.length; z++) e += (re[z] * re[z] + im[z] * im[z]) * table[z];
  return e;
}

function codeToBits(code, n) {
  const bits = new Uint8Array(n);
  for (let i = 0; i < n; i++) bits[i] = (code >> i) & 1;
  return bits;
}

/**
 * Optimise the 2p QAOA angles on the exact statevector.
 * p = 1 starts from a coarse grid; p > 1 starts from the INTERP extension of the
 * (p - 1) optimum. Refinement is derivative-free coordinate descent with step
 * halving (pattern search), so no external optimiser is needed.
 */
export function optimizeQaoa(model, options = {}) {
  const ising = asIsing(model);
  const p = options.p ?? 1;
  const t0 = now();
  const info = options.tableInfo || energyTable(ising);
  const csr = toCsr(ising);
  const { n, dim, table } = info;
  // Energy scale: RMS local field. Sets the natural range of gamma.
  let scale = 0;
  for (let i = 0; i < n; i++) {
    let sq = csr.h[i] * csr.h[i];
    for (let q = csr.rowPtr[i]; q < csr.rowPtr[i + 1]; q++) sq += csr.val[q] * csr.val[q];
    scale += sq;
  }
  scale = Math.sqrt(scale / Math.max(1, n)) || 1;
  const gammaMax = Math.PI / (2 * scale);
  // F(gamma, beta) = F(-gamma, -beta), so gamma > 0 loses nothing. Without fields
  // the model is Z2-symmetric and beta has period pi/2; with fields the period is pi.
  let hasField = false;
  for (let i = 0; i < n; i++) if (csr.h[i] !== 0) hasField = true;
  const betaSpan = hasField ? Math.PI : Math.PI / 2;
  const maxEvals = options.maxEvals ?? 4000;
  let evals = 0;
  const f = (params, layers) => {
    evals++;
    return qaoaExpectation(info, params.slice(0, layers), params.slice(layers));
  };

  let best = null; // { params, value } for the current depth
  const trace = [];
  for (let depth = 1; depth <= p; depth++) {
    let params;
    if (depth === 1) {
      const gridG = options.gridGamma ?? 40;
      const gridB = options.gridBeta ?? 24;
      let bestVal = Infinity;
      params = [0, 0];
      for (let a = 1; a <= gridG; a++) {
        for (let b = 0; b < gridB; b++) {
          const cand = [(gammaMax * a) / gridG, betaSpan * ((b + 0.5) / gridB - 0.5)];
          const v = f(cand, 1);
          if (v < bestVal) {
            bestVal = v;
            params = cand;
          }
        }
      }
    } else {
      // INTERP: linear interpolation of the previous schedule (Zhou et al. 2020).
      const prev = best.params;
      const q = depth - 1;
      const g = [];
      const b = [];
      for (let i = 1; i <= depth; i++) {
        const lo = i - 2 >= 0 ? i - 2 : null;
        const hi = i - 1 < q ? i - 1 : null;
        const gl = lo === null ? 0 : prev[lo];
        const gh = hi === null ? 0 : prev[hi];
        const bl = lo === null ? 0 : prev[q + lo];
        const bh = hi === null ? 0 : prev[q + hi];
        g.push(((i - 1) / q) * gl + ((q - i + 1) / q) * gh);
        b.push(((i - 1) / q) * bl + ((q - i + 1) / q) * bh);
      }
      params = [...g, ...b];
    }
    let value = f(params, depth);
    let stepG = gammaMax / 16;
    let stepB = Math.PI / 32;
    const budget = Math.floor(maxEvals / p);
    const start = evals;
    while (stepB > 1e-5 && evals - start < budget) {
      let improved = false;
      for (let k = 0; k < 2 * depth; k++) {
        const step = k < depth ? stepG : stepB;
        for (const dir of [1, -1]) {
          const cand = params.slice();
          cand[k] += dir * step;
          const v = f(cand, depth);
          if (v < value - 1e-12) {
            value = v;
            params = cand;
            improved = true;
            break;
          }
        }
      }
      if (!improved) {
        stepG *= 0.5;
        stepB *= 0.5;
      }
    }
    if (best && best.value < value) {
      // Never report a deeper circuit that is worse than padding the shallower one.
      const q = depth - 1;
      params = [...best.params.slice(0, q), 0, ...best.params.slice(q), 0];
      value = best.value;
    }
    best = { params, value };
    trace.push({ p: depth, expectation: value });
  }

  const gammas = best.params.slice(0, p);
  const betas = best.params.slice(p);
  const state = qaoaStatevector(info, gammas, betas);
  const probs = probabilities(state);
  let expectation = 0;
  let pOptimal = 0;
  let mostProbable = 0;
  const tol = 1e-9 * Math.max(1, Math.abs(info.min));
  for (let z = 0; z < dim; z++) {
    expectation += probs[z] * table[z];
    if (table[z] <= info.min + tol) pOptimal += probs[z];
    if (probs[z] > probs[mostProbable]) mostProbable = z;
  }
  // Finite-shot sampling, exactly what a QPU run would return.
  const shots = Math.max(1, Math.floor(options.shots ?? 1024));
  const rng = makeRng(options.seed ?? 1);
  const cdf = new Float64Array(dim);
  let acc = 0;
  for (let z = 0; z < dim; z++) {
    acc += probs[z];
    cdf[z] = acc;
  }
  let bestSample = -1;
  for (let k = 0; k < shots; k++) {
    const u = rng.next() * acc;
    let lo = 0;
    let hi = dim - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    if (bestSample < 0 || table[lo] < table[bestSample]) bestSample = lo;
  }
  const span = info.max - info.min;
  return {
    solver: 'qaoa',
    p,
    numQubits: n,
    gammas,
    betas,
    expectation,
    groundEnergy: info.min,
    maxEnergy: info.max,
    approxRatio: span > 0 ? (info.max - expectation) / span : 1,
    pOptimal,
    groundBits: codeToBits(info.argmin, n),
    mostProbable: { bits: codeToBits(mostProbable, n), energy: table[mostProbable], probability: probs[mostProbable] },
    bestSample: { bits: codeToBits(bestSample, n), energy: table[bestSample], shots },
    probs,
    trace,
    evals,
    qasm: qaoaQasm3(ising, { p, gammas, betas }),
    elapsedMs: now() - t0,
  };
}

// --------------------------------------------- OpenQASM 3 subset: parse/verify

const GATES = {
  h: { qubits: 1, params: 0 },
  x: { qubits: 1, params: 0 },
  y: { qubits: 1, params: 0 },
  z: { qubits: 1, params: 0 },
  s: { qubits: 1, params: 0 },
  sdg: { qubits: 1, params: 0 },
  rx: { qubits: 1, params: 1 },
  ry: { qubits: 1, params: 1 },
  rz: { qubits: 1, params: 1 },
  p: { qubits: 1, params: 1 },
  cx: { qubits: 2, params: 0 },
  cz: { qubits: 2, params: 0 },
};

function evalExpression(text, env) {
  const tokens = text.match(/\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|[A-Za-z_π][A-Za-z_0-9]*|[-+*/()]/g) || [];
  if (tokens.join('') !== text.replace(/\s+/g, '')) throw new Error(`cannot parse expression "${text}"`);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  function primary() {
    const t = take();
    if (t === undefined) throw new Error(`unexpected end of expression "${text}"`);
    if (t === '(') {
      const v = sum();
      if (take() !== ')') throw new Error(`missing ")" in "${text}"`);
      return v;
    }
    if (t === '-') return -primary();
    if (t === '+') return primary();
    if (/^[\d.]/.test(t)) return Number(t);
    if (t === 'pi' || t === 'π') return Math.PI;
    if (t === 'tau') return 2 * Math.PI;
    if (t === 'euler') return Math.E;
    if (Object.prototype.hasOwnProperty.call(env, t)) return env[t];
    throw new Error(`undefined identifier "${t}"`);
  }
  function product() {
    let v = primary();
    while (peek() === '*' || peek() === '/') {
      const op = take();
      const r = primary();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function sum() {
    let v = product();
    while (peek() === '+' || peek() === '-') {
      const op = take();
      const r = product();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  const value = sum();
  if (pos !== tokens.length) throw new Error(`trailing tokens in "${text}"`);
  if (!Number.isFinite(value)) throw new Error(`expression "${text}" is not finite`);
  return value;
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/**
 * Parse the OpenQASM 3 subset emitted by quboforge (and a little more):
 * version header, stdgates include, input float/angle declarations, qubit/bit
 * registers, the gates in GATES with register broadcast, barrier and measure in
 * both `c = measure q;` and `measure q -> c;` forms.
 * Returns { ok, errors, program } and never throws on malformed input.
 */
export function parseQasm3(text, inputs = {}) {
  const errors = [];
  const program = { version: null, qregs: {}, cregs: {}, numQubits: 0, numBits: 0, inputs: [], ops: [], measures: [] };
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  if (clean.trim().length && !/;\s*$/.test(clean)) errors.push('last statement is not terminated by ";"');
  const statements = clean.split(';').map((s) => s.trim()).filter((s) => s.length);
  const env = { ...inputs };
  const resolve = (operand, regs, label) => {
    const m = /^([A-Za-z_][A-Za-z_0-9]*)(?:\[(\d+)\])?$/.exec(operand);
    if (!m) throw new Error(`bad ${label} operand "${operand}"`);
    const reg = regs[m[1]];
    if (!reg) throw new Error(`undeclared ${label} register "${m[1]}"`);
    if (m[2] === undefined) return Array.from({ length: reg.size }, (_, k) => reg.offset + k);
    const idx = parseInt(m[2], 10);
    if (idx >= reg.size) throw new Error(`index ${idx} out of range for "${m[1]}[${reg.size}]"`);
    return [reg.offset + idx];
  };
  statements.forEach((stmt, index) => {
    try {
      let m;
      if (index === 0) {
        m = /^OPENQASM\s+(\d+(?:\.\d+)?)$/.exec(stmt);
        if (!m) throw new Error('first statement must be "OPENQASM 3.0;"');
        if (parseFloat(m[1]) < 3 || parseFloat(m[1]) >= 4) throw new Error(`unsupported OpenQASM version ${m[1]}`);
        program.version = m[1];
        return;
      }
      if (/^include\s+"[^"]+"$/.test(stmt)) return;
      if ((m = /^input\s+(?:float(?:\[\d+\])?|angle(?:\[\d+\])?)\s+([A-Za-z_][A-Za-z_0-9]*)$/.exec(stmt))) {
        program.inputs.push(m[1]);
        if (!Object.prototype.hasOwnProperty.call(env, m[1])) env[m[1]] = 0;
        return;
      }
      if ((m = /^qubit(?:\[(\d+)\])?\s+([A-Za-z_][A-Za-z_0-9]*)$/.exec(stmt))) {
        const size = m[1] === undefined ? 1 : parseInt(m[1], 10);
        if (size < 1) throw new Error('qubit register must have positive size');
        if (program.qregs[m[2]] || program.cregs[m[2]]) throw new Error(`redeclaration of "${m[2]}"`);
        program.qregs[m[2]] = { offset: program.numQubits, size };
        program.numQubits += size;
        return;
      }
      if ((m = /^bit(?:\[(\d+)\])?\s+([A-Za-z_][A-Za-z_0-9]*)$/.exec(stmt))) {
        const size = m[1] === undefined ? 1 : parseInt(m[1], 10);
        if (program.qregs[m[2]] || program.cregs[m[2]]) throw new Error(`redeclaration of "${m[2]}"`);
        program.cregs[m[2]] = { offset: program.numBits, size };
        program.numBits += size;
        return;
      }
      if (/^barrier\b/.test(stmt)) return;
      let measure = /^measure\s+(\S+)\s*->\s*(\S+)$/.exec(stmt);
      if (!measure) {
        const alt = /^(\S+)\s*=\s*measure\s+(\S+)$/.exec(stmt);
        if (alt) measure = [alt[0], alt[2], alt[1]];
      }
      if (measure) {
        const qs = resolve(measure[1], program.qregs, 'qubit');
        const cs = resolve(measure[2], program.cregs, 'bit');
        if (qs.length !== cs.length) throw new Error('measure: qubit and bit operands differ in size');
        qs.forEach((q, k) => program.measures.push({ qubit: q, bit: cs[k] }));
        return;
      }
      m = /^([A-Za-z_][A-Za-z_0-9]*)\s*(?:\(([\s\S]*)\))?\s+([\s\S]+)$/.exec(stmt);
      if (!m) throw new Error(`unrecognised statement "${stmt}"`);
      const spec = GATES[m[1]];
      if (!spec) throw new Error(`unknown gate "${m[1]}"`);
      const params = m[2] === undefined ? [] : splitTopLevel(m[2]).map((e) => evalExpression(e, env));
      if (params.length !== spec.params) throw new Error(`gate "${m[1]}" expects ${spec.params} parameter(s)`);
      const operands = splitTopLevel(m[3]).map((o) => resolve(o, program.qregs, 'qubit'));
      if (operands.length !== spec.qubits) throw new Error(`gate "${m[1]}" expects ${spec.qubits} qubit operand(s)`);
      if (program.measures.length) throw new Error('gate after measurement is not supported by this subset');
      const width = Math.max(...operands.map((o) => o.length));
      for (const o of operands) {
        if (o.length !== 1 && o.length !== width) throw new Error('broadcast operands differ in size');
      }
      for (let k = 0; k < width; k++) {
        const qubits = operands.map((o) => (o.length === 1 ? o[0] : o[k]));
        if (new Set(qubits).size !== qubits.length) throw new Error(`gate "${m[1]}" applied twice to the same qubit`);
        program.ops.push({ gate: m[1], params, qubits });
      }
    } catch (err) {
      errors.push(`statement ${index + 1}: ${err.message}`);
    }
  });
  if (!program.version) errors.push('missing OPENQASM version header');
  if (program.numQubits === 0) errors.push('no qubit register declared');
  return { ok: errors.length === 0, errors, program };
}

export function validateQasm3(text) {
  const { ok, errors, program } = parseQasm3(text);
  const counts = {};
  const depthAt = new Int32Array(Math.max(1, program.numQubits));
  for (const op of program.ops) {
    counts[op.gate] = (counts[op.gate] || 0) + 1;
    let d = 0;
    for (const q of op.qubits) d = Math.max(d, depthAt[q]);
    for (const q of op.qubits) depthAt[q] = d + 1;
  }
  let depth = 0;
  for (const d of depthAt) depth = Math.max(depth, d);
  return {
    ok,
    errors,
    stats: {
      version: program.version,
      qubits: program.numQubits,
      bits: program.numBits,
      gates: program.ops.length,
      twoQubitGates: (counts.cx || 0) + (counts.cz || 0),
      depth,
      measurements: program.measures.length,
      inputs: program.inputs,
      counts,
    },
  };
}

function apply1q(re, im, q, m) {
  // m = [a_re, a_im, b_re, b_im, c_re, c_im, d_re, d_im] for [[a, b], [c, d]]
  const bit = 1 << q;
  const dim = re.length;
  for (let base = 0; base < dim; base += bit << 1) {
    for (let off = 0; off < bit; off++) {
      const i0 = base + off;
      const i1 = i0 + bit;
      const r0 = re[i0];
      const m0 = im[i0];
      const r1 = re[i1];
      const m1 = im[i1];
      re[i0] = m[0] * r0 - m[1] * m0 + m[2] * r1 - m[3] * m1;
      im[i0] = m[0] * m0 + m[1] * r0 + m[2] * m1 + m[3] * r1;
      re[i1] = m[4] * r0 - m[5] * m0 + m[6] * r1 - m[7] * m1;
      im[i1] = m[4] * m0 + m[5] * r0 + m[6] * m1 + m[7] * r1;
    }
  }
}

function gateMatrix(gate, params) {
  const t = params[0] || 0;
  const c = Math.cos(t / 2);
  const s = Math.sin(t / 2);
  const r = Math.SQRT1_2;
  switch (gate) {
    case 'h': return [r, 0, r, 0, r, 0, -r, 0];
    case 'x': return [0, 0, 1, 0, 1, 0, 0, 0];
    case 'y': return [0, 0, 0, -1, 0, 1, 0, 0];
    case 'z': return [1, 0, 0, 0, 0, 0, -1, 0];
    case 's': return [1, 0, 0, 0, 0, 0, 0, 1];
    case 'sdg': return [1, 0, 0, 0, 0, 0, 0, -1];
    case 'rx': return [c, 0, 0, -s, 0, -s, c, 0];
    case 'ry': return [c, 0, -s, 0, s, 0, c, 0];
    case 'rz': return [c, -s, 0, 0, 0, 0, c, s];
    case 'p': return [1, 0, 0, 0, 0, 0, Math.cos(t), Math.sin(t)];
    default: throw new Error(`no matrix for gate ${gate}`);
  }
}

/**
 * Execute a parsed OpenQASM 3 subset program gate by gate on a statevector.
 * This is deliberately independent from the fast diagonal QAOA simulator, so
 * agreement between the two validates both the simulator and the emitted QASM.
 */
export function simulateQasm3(text, inputs = {}) {
  const { ok, errors, program } = parseQasm3(text, inputs);
  if (!ok) throw new Error(`invalid OpenQASM 3 program: ${errors.join('; ')}`);
  const n = program.numQubits;
  if (n > MAX_STATEVECTOR_QUBITS + 2) throw new Error('simulateQasm3: too many qubits');
  const dim = 2 ** n;
  const re = new Float64Array(dim);
  const im = new Float64Array(dim);
  re[0] = 1;
  for (const op of program.ops) {
    if (op.gate === 'cx' || op.gate === 'cz') {
      const cb = 1 << op.qubits[0];
      const tb = 1 << op.qubits[1];
      for (let z = 0; z < dim; z++) {
        if (!(z & cb) || z & tb) continue;
        const partner = z | tb;
        if (op.gate === 'cx') {
          const r = re[z];
          const m = im[z];
          re[z] = re[partner];
          im[z] = im[partner];
          re[partner] = r;
          im[partner] = m;
        } else {
          re[partner] = -re[partner];
          im[partner] = -im[partner];
        }
      }
    } else {
      apply1q(re, im, op.qubits[0], gateMatrix(op.gate, op.params));
    }
  }
  return { numQubits: n, re, im, probs: probabilities({ re, im }), program };
}

// ------------------------------------------------------------------- exporters

/** Qiskit: list for SparsePauliOp.from_list (labels are little-endian). */
export function toQiskit(model) {
  const pauli = isingToPauli(model);
  const n = pauli.numQubits;
  const label = (qubits) => {
    const chars = new Array(n).fill('I');
    for (const q of qubits) chars[n - 1 - q] = 'Z';
    return chars.join('');
  };
  const list = [];
  for (const t of pauli.zz) list.push([label([t.i, t.j]), t.coeff]);
  for (const t of pauli.z) list.push([label([t.i]), t.coeff]);
  if (pauli.offset !== 0) list.push([label([]), pauli.offset]);
  const sparseList = [
    ...pauli.zz.map((t) => ['ZZ', [t.i, t.j], t.coeff]),
    ...pauli.z.map((t) => ['Z', [t.i], t.coeff]),
  ];
  const python = [
    'from qiskit.quantum_info import SparsePauliOp',
    '',
    'hamiltonian = SparsePauliOp.from_list([',
    ...list.map(([l, c]) => `    ("${l}", ${fmt(c)}),`),
    '])',
    '',
  ].join('\n');
  return { numQubits: n, paulis: list, sparseList, offset: pauli.offset, python };
}

/** PennyLane: coefficients + PauliZ observables for qml.Hamiltonian. */
export function toPennyLane(model) {
  const pauli = isingToPauli(model);
  const terms = [
    ...pauli.zz.map((t) => ({ coeff: t.coeff, ops: [['Z', t.i], ['Z', t.j]] })),
    ...pauli.z.map((t) => ({ coeff: t.coeff, ops: [['Z', t.i]] })),
  ];
  const python = [
    'import pennylane as qml',
    '',
    `coeffs = [${terms.map((t) => fmt(t.coeff)).join(', ')}]`,
    'observables = [',
    ...terms.map((t) => `    ${t.ops.map(([, w]) => `qml.PauliZ(${w})`).join(' @ ')},`),
    ']',
    'hamiltonian = qml.Hamiltonian(coeffs, observables)',
    `offset = ${fmt(pauli.offset)}`,
    '',
  ].join('\n');
  return { numQubits: pauli.numQubits, terms, offset: pauli.offset, python };
}

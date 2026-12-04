// SPDX-License-Identifier: Apache-2.0
// QUBO <-> Ising conversion, energy evaluation and file formats.
//
// Conventions (used everywhere in quboforge):
//   QUBO  : E(x) = x^T Q x + offset,                x_i in {0, 1}
//   Ising : E(s) = -1/2 s^T J s - h^T s + offset,   s_i in {-1, +1}
//   Link  : x_i = (1 + s_i) / 2
// J is symmetric with a zero diagonal. Q may be any square matrix; only the
// symmetric part (Q + Q^T) / 2 matters for the energy.

import { makeRng } from './rng.mjs';

// ---------------------------------------------------------------- containers

export function createQubo(n, offset = 0) {
  return { kind: 'qubo', n, Q: new Float64Array(n * n), offset };
}

export function createIsing(n, offset = 0) {
  return { kind: 'ising', n, J: new Float64Array(n * n), h: new Float64Array(n), offset };
}

export function quboFromMatrix(rows, offset = 0) {
  const n = rows.length;
  const qubo = createQubo(n, offset);
  for (let i = 0; i < n; i++) {
    if (rows[i].length !== n) throw new Error('quboFromMatrix: matrix must be square');
    for (let j = 0; j < n; j++) qubo.Q[i * n + j] = rows[i][j];
  }
  return qubo;
}

function normaliseEntries(entries) {
  // Accepts Map<"i,j", w>, plain object {"i,j": w} or an array of [i, j, w].
  const out = [];
  if (Array.isArray(entries)) {
    for (const e of entries) out.push([e[0] | 0, e[1] | 0, Number(e[2])]);
  } else {
    const iter = entries instanceof Map ? entries.entries() : Object.entries(entries);
    for (const [key, w] of iter) {
      const parts = String(key).replace(/[()\s]/g, '').split(',');
      if (parts.length !== 2) throw new Error(`bad QUBO dictionary key: ${key}`);
      out.push([parseInt(parts[0], 10), parseInt(parts[1], 10), Number(w)]);
    }
  }
  for (const [i, j, w] of out) {
    if (!Number.isInteger(i) || !Number.isInteger(j) || i < 0 || j < 0 || !Number.isFinite(w)) {
      throw new Error(`bad QUBO entry: (${i}, ${j}) -> ${w}`);
    }
  }
  return out;
}

/** Build a QUBO from a dictionary {(i, j): w}; repeated keys accumulate. */
export function quboFromDict(entries, n = null, offset = 0) {
  const list = normaliseEntries(entries);
  let size = n;
  if (size === null || size === undefined) {
    size = 0;
    for (const [i, j] of list) size = Math.max(size, i + 1, j + 1);
  }
  const qubo = createQubo(size, offset);
  for (const [i, j, w] of list) {
    if (i >= size || j >= size) throw new Error('quboFromDict: index out of range');
    qubo.Q[i * size + j] += w;
  }
  return qubo;
}

/** Upper-triangular dictionary {"i,j": w} with i <= j (w = Q_ij + Q_ji for i < j). */
export function quboToDict(qubo) {
  const { n, Q } = qubo;
  const dict = {};
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const w = i === j ? Q[i * n + i] : Q[i * n + j] + Q[j * n + i];
      if (w !== 0) dict[`${i},${j}`] = w;
    }
  }
  return dict;
}

// ------------------------------------------------------------------ energies

export function quboEnergy(qubo, x) {
  const { n, Q } = qubo;
  let e = qubo.offset;
  for (let i = 0; i < n; i++) {
    if (!x[i]) continue;
    const row = i * n;
    let acc = 0;
    for (let j = 0; j < n; j++) if (x[j]) acc += Q[row + j];
    e += acc;
  }
  return e;
}

export function isingEnergy(ising, s) {
  const { n, J, h } = ising;
  let e = ising.offset;
  for (let i = 0; i < n; i++) {
    const row = i * n;
    let acc = 0;
    for (let j = 0; j < n; j++) acc += J[row + j] * s[j];
    e -= s[i] * (0.5 * acc + h[i]);
  }
  return e;
}

export function spinsToBits(s) {
  const x = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) x[i] = s[i] > 0 ? 1 : 0;
  return x;
}

export function bitsToSpins(x) {
  const s = new Int8Array(x.length);
  for (let i = 0; i < x.length; i++) s[i] = x[i] ? 1 : -1;
  return s;
}

// --------------------------------------------------------------- conversions

/**
 * QUBO -> Ising. With S = (Q + Q^T) / 2 and x = (1 + s) / 2:
 *   J_ij   = -S_ij / 2            (i != j)
 *   h_i    = -1/2 * sum_j S_ij
 *   offset = c + 1/4 sum_ij S_ij + 1/4 sum_i S_ii
 */
export function quboToIsing(qubo) {
  const { n, Q } = qubo;
  const ising = createIsing(n, qubo.offset);
  let total = 0;
  let trace = 0;
  for (let i = 0; i < n; i++) {
    let rowSum = 0;
    for (let j = 0; j < n; j++) {
      const sij = 0.5 * (Q[i * n + j] + Q[j * n + i]);
      rowSum += sij;
      if (i !== j) ising.J[i * n + j] = -0.5 * sij;
    }
    ising.h[i] = -0.5 * rowSum;
    total += rowSum;
    trace += Q[i * n + i];
  }
  ising.offset += 0.25 * total + 0.25 * trace;
  return ising;
}

/**
 * Ising -> QUBO (symmetric Q). With s = 2x - 1:
 *   Q_ij   = -2 J_ij              (i != j)
 *   Q_ii   = 2 sum_j J_ij - 2 h_i
 *   offset = c - 1/2 sum_ij J_ij + sum_i h_i
 */
export function isingToQubo(ising) {
  const { n, J, h } = ising;
  const qubo = createQubo(n, ising.offset);
  let sumJ = 0;
  let sumH = 0;
  for (let i = 0; i < n; i++) {
    let rowSum = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const jij = 0.5 * (J[i * n + j] + J[j * n + i]);
      rowSum += jij;
      qubo.Q[i * n + j] = -2 * jij;
    }
    qubo.Q[i * n + i] = 2 * rowSum - 2 * h[i];
    sumJ += rowSum;
    sumH += h[i];
  }
  qubo.offset += -0.5 * sumJ + sumH;
  return qubo;
}

/** Accepts either model and returns the Ising form. */
export function asIsing(model) {
  if (model.kind === 'ising' || (model.J && model.h)) return model;
  if (model.kind === 'qubo' || model.Q) return quboToIsing(model);
  throw new Error('asIsing: expected a QUBO or Ising model');
}

/**
 * Numerically verify the conversion: draws random assignments and returns
 * the largest |E_qubo(x) - E_ising(s)| observed (must be < 1e-9 for sane scales).
 */
export function verifyEquivalence(qubo, { samples = 64, seed = 7 } = {}) {
  const ising = quboToIsing(qubo);
  const back = isingToQubo(ising);
  const rng = makeRng(seed);
  const n = qubo.n;
  let maxDiff = 0;
  let maxRoundTrip = 0;
  let scale = 0;
  for (let k = 0; k < samples; k++) {
    const x = new Uint8Array(n);
    for (let i = 0; i < n; i++) x[i] = rng.next() < 0.5 ? 0 : 1;
    const eq = quboEnergy(qubo, x);
    const ei = isingEnergy(ising, bitsToSpins(x));
    const eb = quboEnergy(back, x);
    maxDiff = Math.max(maxDiff, Math.abs(eq - ei));
    maxRoundTrip = Math.max(maxRoundTrip, Math.abs(eq - eb));
    scale = Math.max(scale, Math.abs(eq));
  }
  return { maxDiff, maxRoundTrip, scale, samples };
}

// ---------------------------------------------------------- sparse (CSR) view

/** Compressed-row view of the couplings, shared by every solver. */
export function toCsr(ising) {
  const { n, J } = ising;
  let nnz = 0;
  for (let k = 0; k < n * n; k++) if (J[k] !== 0) nnz++;
  const rowPtr = new Int32Array(n + 1);
  const col = new Int32Array(nnz);
  const val = new Float64Array(nnz);
  let p = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    rowPtr[i] = p;
    const row = i * n;
    for (let j = 0; j < n; j++) {
      const v = J[row + j];
      if (v !== 0 && i !== j) {
        col[p] = j;
        val[p] = v;
        sumSq += v * v;
        p++;
      }
    }
  }
  rowPtr[n] = p;
  return { n, rowPtr, col, val, h: ising.h, offset: ising.offset, nnz: p, sumSq };
}

/** g_i = sum_j J_ij s_j + h_i  (minus the energy gradient). */
export function localFields(csr, s, out = new Float64Array(csr.n)) {
  const { n, rowPtr, col, val, h } = csr;
  for (let i = 0; i < n; i++) {
    let acc = h[i];
    for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) acc += val[p] * s[col[p]];
    out[i] = acc;
  }
  return out;
}

export function energyFromFields(csr, s, g) {
  let e = 0;
  for (let i = 0; i < csr.n; i++) e -= 0.5 * s[i] * (g[i] + csr.h[i]);
  return e + csr.offset;
}

// --------------------------------------------------------------------- graphs

/**
 * Parse a weighted graph. Supports DIMACS ("p edge N M" / "e i j [w]", 1-based)
 * and the Gset layout ("N M" header then "i j w" rows, 1-based).
 */
export function parseDimacs(text) {
  let n = 0;
  const edges = [];
  let headerSeen = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === 'c' || line[0] === '%' || line[0] === '#') continue;
    const tok = line.split(/\s+/);
    if (tok[0] === 'p') {
      n = parseInt(tok[2], 10);
      headerSeen = true;
    } else if (tok[0] === 'e' || tok[0] === 'a') {
      edges.push([parseInt(tok[1], 10) - 1, parseInt(tok[2], 10) - 1, tok.length > 3 ? Number(tok[3]) : 1]);
    } else if (!headerSeen) {
      n = parseInt(tok[0], 10);
      headerSeen = true;
    } else {
      edges.push([parseInt(tok[0], 10) - 1, parseInt(tok[1], 10) - 1, tok.length > 2 ? Number(tok[2]) : 1]);
    }
  }
  for (const [i, j, w] of edges) {
    if (!(i >= 0 && j >= 0 && i < n && j < n) || !Number.isFinite(w)) {
      throw new Error('parseDimacs: edge out of range or malformed');
    }
  }
  return { n, edges };
}

export function toDimacs(graph, comment = 'generated by quboforge') {
  const lines = [`c ${comment}`, `p edge ${graph.n} ${graph.edges.length}`];
  for (const [i, j, w] of graph.edges) lines.push(`e ${i + 1} ${j + 1} ${w}`);
  return lines.join('\n') + '\n';
}

/**
 * Max-Cut as an Ising model whose energy equals minus the cut weight:
 *   cut(s) = sum_{(i,j)} w_ij (1 - s_i s_j) / 2,   E(s) = -cut(s)
 */
export function maxCutToIsing(graph) {
  const { n, edges } = graph;
  const ising = createIsing(n, 0);
  let total = 0;
  for (const [i, j, w] of edges) {
    if (i === j) continue;
    ising.J[i * n + j] -= 0.5 * w;
    ising.J[j * n + i] -= 0.5 * w;
    total += w;
  }
  ising.offset = -0.5 * total;
  return ising;
}

export function cutValue(graph, s) {
  let cut = 0;
  for (const [i, j, w] of graph.edges) if (s[i] !== s[j]) cut += w;
  return cut;
}

/** Seeded Erdos-Renyi graph G(n, p) with unit or +-1 weights. */
export function randomGraph(n, density = 0.5, seed = 1, weights = 'unit') {
  const rng = makeRng(seed);
  const edges = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (rng.next() < density) {
        edges.push([i, j, weights === 'pm1' ? (rng.next() < 0.5 ? -1 : 1) : 1]);
      }
    }
  }
  return { n, edges };
}

/** Seeded random d-regular graph (pairing model with rejection). */
export function randomRegularGraph(n, d = 3, seed = 1) {
  if ((n * d) % 2 !== 0) throw new Error('randomRegularGraph: n * d must be even');
  const rng = makeRng(seed);
  for (let attempt = 0; attempt < 2000; attempt++) {
    const stubs = [];
    for (let i = 0; i < n; i++) for (let k = 0; k < d; k++) stubs.push(i);
    rng.shuffle(stubs);
    const seen = new Set();
    const edges = [];
    let ok = true;
    for (let k = 0; k < stubs.length; k += 2) {
      const a = Math.min(stubs[k], stubs[k + 1]);
      const b = Math.max(stubs[k], stubs[k + 1]);
      const key = a * n + b;
      if (a === b || seen.has(key)) {
        ok = false;
        break;
      }
      seen.add(key);
      edges.push([a, b, 1]);
    }
    if (ok) {
      edges.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      return { n, edges };
    }
  }
  throw new Error('randomRegularGraph: failed to sample a simple graph');
}

// ---------------------------------------------------------------------- QPLIB

function stripComment(line) {
  const cut = line.search(/[#!]/);
  return (cut >= 0 ? line.slice(0, cut) : line).trim();
}

/**
 * Read the unconstrained binary subset of QPLIB (problem type "QBN"/"QBL"-free
 * instances): objective 1/2 x^T Q0 x + b0^T x + q0 with a lower-triangular Q0.
 */
export function parseQplib(text) {
  const lines = text.split(/\r?\n/).map(stripComment).filter((l) => l.length > 0);
  let p = 0;
  const name = lines[p++];
  const type = lines[p++].split(/\s+/)[0].toUpperCase();
  if (type.length !== 3 || type[1] !== 'B' || type[2] !== 'N') {
    throw new Error(`parseQplib: only unconstrained binary instances (xBN) are supported, got ${type}`);
  }
  const sense = lines[p++].split(/\s+/)[0].toLowerCase();
  const n = parseInt(lines[p++], 10);
  const sign = sense.startsWith('max') ? -1 : 1;
  const qubo = createQubo(n, 0);
  if (type[0] !== 'L') {
    const nnz = parseInt(lines[p++], 10);
    for (let k = 0; k < nnz; k++) {
      const tok = lines[p++].split(/\s+/);
      const i = parseInt(tok[0], 10) - 1;
      const j = parseInt(tok[1], 10) - 1;
      const v = Number(tok[2]);
      if (!(i >= 0 && j >= 0 && i < n && j < n)) throw new Error('parseQplib: index out of range');
      if (i === j) qubo.Q[i * n + i] += 0.5 * v;
      else qubo.Q[Math.max(i, j) * n + Math.min(i, j)] += v;
    }
  }
  const bDefault = Number(lines[p++].split(/\s+/)[0]);
  const bCount = parseInt(lines[p++], 10);
  const b = new Float64Array(n).fill(bDefault);
  for (let k = 0; k < bCount; k++) {
    const tok = lines[p++].split(/\s+/);
    b[parseInt(tok[0], 10) - 1] = Number(tok[1]);
  }
  for (let i = 0; i < n; i++) qubo.Q[i * n + i] += b[i];
  qubo.offset = Number(lines[p++].split(/\s+/)[0]);
  if (sign < 0) {
    for (let k = 0; k < n * n; k++) qubo.Q[k] = -qubo.Q[k];
    qubo.offset = -qubo.offset;
  }
  return { name, type, sense, qubo };
}

export function toQplib(qubo, name = 'quboforge_instance') {
  const { n, Q } = qubo;
  const entries = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      const v = Q[i * n + j] + Q[j * n + i];
      if (v !== 0) entries.push(`${i + 1} ${j + 1} ${v}`);
    }
  }
  const linear = [];
  for (let i = 0; i < n; i++) if (Q[i * n + i] !== 0) linear.push(`${i + 1} ${Q[i * n + i]}`);
  return [
    name,
    'QBN',
    'minimize',
    `${n} # variables`,
    `${entries.length} # nonzeros in lower triangle of Q0`,
    ...entries,
    '0.0 # default value for linear coefficients b0',
    `${linear.length} # non-default linear coefficients`,
    ...linear,
    `${qubo.offset} # objective constant q0`,
    '1.0E+30 # value of infinity',
    '0.0 # default primal start',
    '0 # non-default primal starts',
    '0 # non-default variable names',
  ].join('\n') + '\n';
}

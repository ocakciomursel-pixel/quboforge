// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

function randomIsing(n, seed, withFields = true) {
  const rng = qf.makeRng(seed);
  const ising = qf.createIsing(n, rng.uniform(-1, 1));
  for (let i = 0; i < n; i++) {
    if (withFields) ising.h[i] = rng.uniform(-1, 1);
    for (let j = i + 1; j < n; j++) {
      if (rng.next() < 0.6) {
        const v = rng.uniform(-1, 1);
        ising.J[i * n + j] = v;
        ising.J[j * n + i] = v;
      }
    }
  }
  return ising;
}

const graph10 = qf.randomRegularGraph(10, 3, 510);
const ising10 = qf.maxCutToIsing(graph10);

test('energyTable matches isingEnergy for every basis state (bit 1 <=> s = +1)', () => {
  const ising = randomIsing(6, 3);
  const info = qf.energyTable(ising);
  assert.equal(info.dim, 64);
  let min = Infinity;
  for (let z = 0; z < 64; z++) {
    const s = Int8Array.from({ length: 6 }, (_, i) => ((z >> i) & 1 ? 1 : -1));
    const e = qf.isingEnergy(ising, s);
    min = Math.min(min, e);
    assert.ok(Math.abs(info.table[z] - e) < 1e-9);
  }
  assert.ok(Math.abs(info.min - min) < 1e-9);
  assert.ok(Math.abs(info.table[info.argmin] - min) < 1e-9);
  assert.throws(() => qf.energyTable(qf.createIsing(15)));
});

test('QAOA statevector stays normalised and gamma = beta = 0 gives the uniform average', () => {
  const info = qf.energyTable(ising10);
  const state = qf.qaoaStatevector(info, [0.37, -0.21], [0.4, 0.15]);
  const probs = qf.probabilities(state);
  let total = 0;
  for (const p of probs) total += p;
  assert.ok(Math.abs(total - 1) < 1e-10, `norm ${total}`);
  let mean = 0;
  for (const e of info.table) mean += e / info.dim;
  assert.ok(Math.abs(qf.qaoaExpectation(info, [0], [0]) - mean) < 1e-9);
});

test('emitted OpenQASM 3 executed gate by gate equals the diagonal simulator (fields, p = 2)', () => {
  const ising = randomIsing(6, 8);
  const gammas = [0.31, 0.62];
  const betas = [-0.45, 0.2];
  const qasm = qf.qaoaQasm3(ising, { p: 2, gammas, betas });
  const gateLevel = qf.simulateQasm3(qasm);
  const diagonal = qf.probabilities(qf.qaoaStatevector(qf.energyTable(ising), gammas, betas));
  let maxDiff = 0;
  for (let z = 0; z < diagonal.length; z++) maxDiff = Math.max(maxDiff, Math.abs(diagonal[z] - gateLevel.probs[z]));
  assert.ok(maxDiff < 1e-9, `max probability difference ${maxDiff}`);
});

test('N = 10 QAOA on 3-regular Max-Cut: p = 1 meets the 0.6924 guarantee and depth never hurts', () => {
  const optimum = qf.bruteForce(ising10).energy;
  const p1 = qf.optimizeQaoa(ising10, { p: 1, seed: 1 });
  assert.ok(Math.abs(p1.groundEnergy - optimum) < 1e-9);
  const ratio1 = p1.expectation / optimum;
  assert.ok(ratio1 >= 0.6924 - 1e-6, `p = 1 ratio ${ratio1}`);
  assert.ok(ratio1 <= 1 + 1e-9);
  const p2 = qf.optimizeQaoa(ising10, { p: 2, seed: 1 });
  assert.ok(p2.expectation <= p1.expectation + 1e-6, 'p = 2 must not be worse than p = 1');
  assert.equal(p2.gammas.length, 2);
  assert.equal(p2.betas.length, 2);
  assert.equal(p2.trace.length, 2);
  for (const q of [p1, p2]) {
    let total = 0;
    for (const p of q.probs) total += p;
    assert.ok(Math.abs(total - 1) < 1e-9);
    assert.ok(q.pOptimal > 1 / 2 ** 10 && q.pOptimal <= 1 + 1e-12, 'optimum must be amplified above uniform');
    assert.ok(q.approxRatio > 0.5 && q.approxRatio <= 1 + 1e-12);
    assert.ok(q.bestSample.energy >= optimum - 1e-9 && q.bestSample.energy <= q.maxEnergy + 1e-9);
    assert.ok(q.elapsedMs >= 0);
  }
});

test('the optimised QAOA circuit re-simulated from its QASM reproduces the reported expectation', () => {
  const q = qf.optimizeQaoa(ising10, { p: 1, seed: 4 });
  const sim = qf.simulateQasm3(q.qasm);
  const info = qf.energyTable(ising10);
  let expectation = 0;
  for (let z = 0; z < info.dim; z++) expectation += sim.probs[z] * info.table[z];
  assert.ok(Math.abs(expectation - q.expectation) < 1e-6, `${expectation} vs ${q.expectation}`);
});

test('OpenQASM 3.0 output is syntactically valid for p = 1, 2, 3 with the expected gate counts', () => {
  const ising = randomIsing(7, 21);
  const pauli = qf.isingToPauli(ising);
  for (const p of [1, 2, 3]) {
    const gammas = Array.from({ length: p }, (_, k) => 0.1 * (k + 1));
    const betas = Array.from({ length: p }, (_, k) => 0.2 * (k + 1));
    const qasm = qf.qaoaQasm3(ising, { p, gammas, betas });
    const lines = qasm.split('\n');
    assert.equal(lines[0], 'OPENQASM 3.0;');
    assert.equal(lines[1], 'include "stdgates.inc";');
    assert.ok(qasm.includes('qubit[7] q;'));
    assert.ok(qasm.includes('bit[7] c;'));
    assert.ok(qasm.includes('h q;'));
    assert.ok(qasm.trimEnd().endsWith('measure q -> c;'));
    const report = qf.validateQasm3(qasm);
    assert.deepEqual(report.errors, []);
    assert.ok(report.ok);
    assert.equal(report.stats.qubits, 7);
    assert.equal(report.stats.bits, 7);
    assert.equal(report.stats.measurements, 7);
    assert.equal(report.stats.counts.h, 7);
    assert.equal(report.stats.counts.cx, 2 * p * pauli.zz.length);
    assert.equal(report.stats.counts.rz, p * (pauli.zz.length + pauli.z.length));
    assert.equal(report.stats.counts.rx, 7 * p);
    assert.equal(report.stats.gates, 7 + p * (3 * pauli.zz.length + pauli.z.length + 7));
    assert.ok(report.stats.depth > 0);
  }
  const assign = qf.qaoaQasm3(ising, { p: 1, gammas: [0.1], betas: [0.2], measureStyle: 'assign' });
  assert.ok(assign.trimEnd().endsWith('c = measure q;'));
  assert.ok(qf.validateQasm3(assign).ok);
  assert.throws(() => qf.qaoaQasm3(ising, { p: 2, gammas: [0.1], betas: [0.2] }));
});

test('parametric QASM declares inputs and matches the numeric circuit when bound', () => {
  const ising = randomIsing(5, 17);
  const parametric = qf.qaoaQasm3(ising, { p: 2 });
  const report = qf.validateQasm3(parametric);
  assert.ok(report.ok, report.errors.join('; '));
  assert.deepEqual(report.stats.inputs, ['gamma_1', 'beta_1', 'gamma_2', 'beta_2']);
  const bound = qf.simulateQasm3(parametric, { gamma_1: 0.3, beta_1: 0.5, gamma_2: -0.2, beta_2: 0.1 });
  const numeric = qf.simulateQasm3(qf.qaoaQasm3(ising, { p: 2, gammas: [0.3, -0.2], betas: [0.5, 0.1] }));
  for (let z = 0; z < bound.probs.length; z++) assert.ok(Math.abs(bound.probs[z] - numeric.probs[z]) < 1e-9);
});

test('the QASM validator rejects malformed programs', () => {
  const cases = {
    'missing header': 'qubit[2] q;\nh q;\n',
    'OpenQASM 2 header': 'OPENQASM 2.0;\nqubit[2] q;\n',
    'unknown gate': 'OPENQASM 3.0;\nqubit[2] q;\nfoo q[0];\n',
    'index out of range': 'OPENQASM 3.0;\nqubit[2] q;\nh q[2];\n',
    'missing semicolon': 'OPENQASM 3.0;\nqubit[2] q;\nh q[0]\n',
    'wrong parameter count': 'OPENQASM 3.0;\nqubit[2] q;\nrz q[0];\n',
    'undeclared register': 'OPENQASM 3.0;\nqubit[2] q;\ncx q[0], r[1];\n',
    'same qubit twice': 'OPENQASM 3.0;\nqubit[2] q;\ncx q[0], q[0];\n',
    'measure size mismatch': 'OPENQASM 3.0;\nqubit[2] q;\nbit[1] c;\nmeasure q -> c;\n',
    'undefined identifier': 'OPENQASM 3.0;\nqubit[1] q;\nrx(theta) q[0];\n',
  };
  for (const [name, text] of Object.entries(cases)) {
    const report = qf.validateQasm3(text);
    assert.equal(report.ok, false, `${name} should be rejected`);
    assert.ok(report.errors.length > 0);
  }
  assert.throws(() => qf.simulateQasm3(cases['unknown gate']));
});

test('gate-level simulator: Bell state and basic identities', () => {
  const bell = qf.simulateQasm3('OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n');
  assert.ok(Math.abs(bell.probs[0] - 0.5) < 1e-12);
  assert.ok(Math.abs(bell.probs[3] - 0.5) < 1e-12);
  assert.ok(bell.probs[1] < 1e-12 && bell.probs[2] < 1e-12);
  const flip = qf.simulateQasm3('OPENQASM 3.0;\nqubit[1] q;\nrx(pi) q[0];\n');
  assert.ok(Math.abs(flip.probs[1] - 1) < 1e-12);
  const hzh = qf.simulateQasm3('OPENQASM 3.0;\nqubit[1] q;\nh q[0];\nrz(2 * pi / 2) q[0];\nh q[0];\n');
  assert.ok(Math.abs(hzh.probs[1] - 1) < 1e-12);
});

test('Qiskit and PennyLane exports reproduce the Ising energy from Pauli terms', () => {
  const ising = randomIsing(5, 29);
  const qiskit = qf.toQiskit(ising);
  const pennylane = qf.toPennyLane(ising);
  assert.equal(qiskit.numQubits, 5);
  assert.ok(qiskit.python.includes('SparsePauliOp.from_list'));
  assert.ok(pennylane.python.includes('qml.Hamiltonian'));
  for (const [labelText] of qiskit.paulis) {
    assert.equal(labelText.length, 5);
    assert.match(labelText, /^[IZ]+$/);
  }
  const rng = qf.makeRng(2);
  for (let k = 0; k < 20; k++) {
    const bits = Uint8Array.from({ length: 5 }, () => (rng.next() < 0.5 ? 0 : 1));
    const z = (q) => (bits[q] ? -1 : 1); // Z eigenvalue of measured bit
    let fromQiskit = 0;
    for (const [labelText, coeff] of qiskit.paulis) {
      let value = coeff;
      for (let q = 0; q < 5; q++) if (labelText[5 - 1 - q] === 'Z') value *= z(q);
      fromQiskit += value;
    }
    let fromPennyLane = pennylane.offset;
    for (const term of pennylane.terms) {
      let value = term.coeff;
      for (const [, wire] of term.ops) value *= z(wire);
      fromPennyLane += value;
    }
    const exact = qf.isingEnergy(ising, qf.bitsToSpins(bits));
    assert.ok(Math.abs(fromQiskit - exact) < 1e-9);
    assert.ok(Math.abs(fromPennyLane - exact) < 1e-9);
  }
});

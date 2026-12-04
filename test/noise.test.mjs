// SPDX-License-Identifier: Apache-2.0
// Noisy QAOA, gate folding and zero-noise extrapolation.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const nz = qf.noise;

function ising6() {
  return qf.maxCutToIsing(qf.randomRegularGraph(6, 3, 3));
}

test('noise: gate folding repeats G (G^dagger G)^k and inverts rotations, S and SX correctly', () => {
  const ops = [
    { gate: 'h', params: [], qubits: [0] },
    { gate: 'rz', params: [0.4], qubits: [1] },
    { gate: 'cx', params: [], qubits: [0, 1] },
    { gate: 's', params: [], qubits: [0] },
    { gate: 'sx', params: [], qubits: [1] },
  ];
  assert.equal(nz.foldGates(ops, 1).length, 5);
  const three = nz.foldGates(ops, 3);
  assert.equal(three.length, 15);
  assert.deepEqual(three.slice(3, 6).map((o) => o.params[0]), [0.4, -0.4, 0.4]);
  assert.deepEqual(three.slice(9, 12).map((o) => o.gate), ['s', 'sdg', 's']);
  assert.deepEqual(three.slice(12, 15).map((o) => o.gate), ['sx', 'sxdg', 'sx']);
  assert.equal(nz.foldGates(ops, 5).length, 25);
  assert.throws(() => nz.foldGates(ops, 2));
  assert.throws(() => nz.foldGates(ops, 0));
});

test('noise: the noise-free density matrix reproduces the statevector QAOA probabilities', () => {
  const ising = ising6();
  const gammas = [0.31, 0.57];
  const betas = [0.44, -0.18];
  const qasm = qf.qaoaQasm3(ising, { p: 2, gammas, betas });
  const run = nz.simulateNoisyQasm(qasm, {});
  const exact = qf.probabilities(qf.qaoaStatevector(qf.energyTable(ising), gammas, betas));
  assert.equal(run.probs.length, exact.length);
  let worst = 0;
  for (let z = 0; z < exact.length; z++) worst = Math.max(worst, Math.abs(run.probs[z] - exact[z]));
  assert.ok(worst < 1e-10, `max deviation ${worst}`);
  assert.ok(Math.abs(run.trace - 1) < 1e-10);
  const folded = nz.simulateNoisyQasm(qasm, { scale: 5 });
  for (let z = 0; z < exact.length; z++) assert.ok(Math.abs(folded.probs[z] - exact[z]) < 1e-9, 'folding must not change the ideal unitary');
  assert.equal(folded.gates, 5 * run.gates);
});

test('noise: depolarizing channels keep the state Hermitian with unit trace; full noise gives the mixed state', () => {
  const state = nz.createDensityMatrix(3);
  for (let q = 0; q < 3; q++) nz.applyOp(state, { gate: 'h', params: [], qubits: [q] }, { p1: 0.05 });
  nz.applyOp(state, { gate: 'cx', params: [], qubits: [0, 2] }, { p2: 0.2 });
  nz.applyOp(state, { gate: 'rx', params: [0.7], qubits: [1] }, { p1: 0.05 });
  const { dim, re, im } = state;
  assert.ok(Math.abs(nz.trace(state) - 1) < 1e-12);
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      assert.ok(Math.abs(re[r * dim + c] - re[c * dim + r]) < 1e-12);
      assert.ok(Math.abs(im[r * dim + c] + im[c * dim + r]) < 1e-12);
    }
  }
  for (const p of nz.diagonal(state)) assert.ok(p >= 0);
  for (let q = 0; q < 3; q++) nz.depolarize1(state, q, 1);
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      const want = r === c ? 1 / dim : 0;
      assert.ok(Math.abs(re[r * dim + c] - want) < 1e-12 && Math.abs(im[r * dim + c]) < 1e-12);
    }
  }
});

test('noise: Richardson extrapolation is exact for quadratics and the linear fit for straight lines', () => {
  const f = (s) => 3 - 0.5 * s + 0.05 * s * s;
  const scales = [1, 3, 5];
  assert.ok(Math.abs(nz.richardsonExtrapolate(scales, scales.map(f)) - 3) < 1e-12);
  const g = (s) => -2 + 0.25 * s;
  assert.ok(Math.abs(nz.linearExtrapolate(scales, scales.map(g)) + 2) < 1e-12);
  assert.ok(Math.abs(nz.richardsonExtrapolate([1, 3], [g(1), g(3)]) + 2) < 1e-12);
  assert.throws(() => nz.richardsonExtrapolate([1, 1], [0, 0]));
  assert.throws(() => nz.richardsonExtrapolate([1, 3], [0]));
});

test('noise: error grows with the folding scale and Richardson ZNE recovers most of it', () => {
  const result = nz.zneQaoa(ising6(), { p: 1, seed: 3, p1: 0.001, p2: 0.01, maxEvals: 600 });
  const err = result.noisy.map((r) => Math.abs(r.expectation - result.ideal));
  assert.ok(err[0] > 1e-4, 'noise must be visible at scale 1');
  assert.ok(err[0] < err[1] && err[1] < err[2], `errors ${err.join(', ')}`);
  assert.ok(result.errors.richardson < result.errors.unmitigated, JSON.stringify(result.errors));
  assert.ok(result.errors.richardson < 0.5 * result.errors.unmitigated, 'Richardson should remove at least half of the bias');
  // The heavily folded run drifts towards the fully mixed state's energy.
  assert.ok(Math.abs(result.noisy[2].expectation - result.mixed) < Math.abs(result.ideal - result.mixed));
  assert.equal(result.scales.length, 3);
  assert.ok(qf.validateQasm3(result.qasm).ok);
});

test('noise: without noise every scale and the extrapolation equal the ideal value', () => {
  const result = nz.zneQaoa(ising6(), { gammas: [0.4], betas: [0.3], p1: 0, p2: 0, scales: [1, 3, 5] });
  for (const r of result.noisy) assert.ok(Math.abs(r.expectation - result.ideal) < 1e-10);
  assert.ok(Math.abs(result.zne.richardson - result.ideal) < 1e-9);
  assert.ok(Math.abs(result.zne.linear - result.ideal) < 1e-9);
});

test('noise: readout error preserves normalisation and is not removed by folding', () => {
  const probs = Float64Array.from([0.7, 0.1, 0.15, 0.05]);
  const out = nz.applyReadoutError(probs, 2, 0.1);
  assert.ok(Math.abs(out.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  assert.ok(out[0] < probs[0]);
  assert.deepEqual(Array.from(nz.applyReadoutError(probs, 2, 0)), Array.from(probs));
  const clean = nz.zneQaoa(ising6(), { gammas: [0.4], betas: [0.3], p1: 0, p2: 0, readout: 0.05 });
  const spread = Math.max(...clean.noisy.map((r) => r.expectation)) - Math.min(...clean.noisy.map((r) => r.expectation));
  assert.ok(spread < 1e-10, 'readout bias is identical at every scale');
  assert.ok(Math.abs(clean.noisy[0].expectation - clean.ideal) > 1e-4);
  assert.throws(() => nz.zneQaoa(qf.maxCutToIsing(qf.randomRegularGraph(10, 3, 1))));
});

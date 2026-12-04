// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const smallGraph = qf.randomRegularGraph(12, 3, 2026);
const smallIsing = qf.maxCutToIsing(smallGraph);
const smallOptimum = qf.bruteForce(smallIsing).energy;

const midGraph = qf.randomGraph(40, 0.5, 4040);
const midIsing = qf.maxCutToIsing(midGraph);

function meanRandomEnergy(ising, samples, seed) {
  const rng = qf.makeRng(seed);
  let acc = 0;
  for (let k = 0; k < samples; k++) {
    const s = Int8Array.from({ length: ising.n }, () => (rng.next() < 0.5 ? -1 : 1));
    acc += qf.isingEnergy(ising, s);
  }
  return acc / samples;
}

function isLocalMinimum(ising, spins) {
  const base = qf.isingEnergy(ising, spins);
  for (let i = 0; i < ising.n; i++) {
    const flipped = Int8Array.from(spins);
    flipped[i] = -flipped[i];
    if (qf.isingEnergy(ising, flipped) < base - 1e-9) return false;
  }
  return true;
}

for (const mode of ['dsb', 'bsb']) {
  test(`${mode}: lowers the energy far below random and ends in a 1-opt local minimum (n = 40)`, () => {
    const result = qf.simulatedBifurcation(midIsing, { mode, seed: 3, nTrajectories: 16, steps: 400 });
    const random = meanRandomEnergy(midIsing, 200, 8);
    assert.equal(result.spins.length, 40);
    assert.ok(result.spins.every((s) => s === 1 || s === -1));
    assert.ok(Math.abs(result.energy - qf.isingEnergy(midIsing, result.spins)) < 1e-9, 'reported energy must be exact');
    assert.ok(result.energy < random - 20, `energy ${result.energy} should beat the random mean ${random}`);
    assert.ok(isLocalMinimum(midIsing, result.spins));
    assert.equal(result.trajectoryEnergies.length, 16);
    assert.ok(result.energy <= Math.min(...result.trajectoryEnergies) + 1e-12);
  });

  test(`${mode}: reaches the brute-force optimum on a 12-spin Max-Cut`, () => {
    const result = qf.simulatedBifurcation(smallIsing, { mode, seed: 5, nTrajectories: 64, steps: 300 });
    assert.ok(Math.abs(result.energy - smallOptimum) < 1e-9, `${mode} ${result.energy} vs optimum ${smallOptimum}`);
  });

  test(`${mode}: the raw bifurcated state (no polish) already beats random`, () => {
    const result = qf.simulatedBifurcation(midIsing, { mode, seed: 9, nTrajectories: 8, steps: 500, polish: false });
    assert.equal(result.polishFlips, 0);
    assert.ok(Math.abs(result.energy - result.rawEnergy) < 1e-12);
    // Average over all raw trajectories, so one lucky trajectory cannot carry the test.
    let meanRaw = 0;
    for (const e of result.trajectoryRawEnergies) meanRaw += e / result.trajectoryRawEnergies.length;
    assert.ok(meanRaw < meanRandomEnergy(midIsing, 200, 8) - 10, `mean raw energy ${meanRaw}`);
  });
}

test('SB is deterministic for a fixed seed and changes with the seed', () => {
  const a = qf.dSB(midIsing, { seed: 42, nTrajectories: 4, steps: 200, polish: false });
  const b = qf.dSB(midIsing, { seed: 42, nTrajectories: 4, steps: 200, polish: false });
  const c = qf.dSB(midIsing, { seed: 43, nTrajectories: 4, steps: 200, polish: false });
  assert.deepEqual(Array.from(a.trajectoryRawEnergies), Array.from(b.trajectoryRawEnergies));
  assert.deepEqual(Array.from(a.spins), Array.from(b.spins));
  assert.notDeepEqual(a.trajectorySpins.map((s) => Array.from(s)), c.trajectorySpins.map((s) => Array.from(s)));
});

test('history records bounded positions, the pump ramp and wall statistics', () => {
  for (const schedule of ['linear', 'cosine']) {
    const result = qf.dSB(midIsing, { seed: 1, nTrajectories: 4, steps: 300, historyPoints: 60, traceSpins: 10, schedule });
    const H = result.history;
    assert.equal(H.points, 60);
    assert.equal(H.x.length, 60);
    assert.equal(H.x[0].length, 10);
    for (const row of H.x) for (const v of row) assert.ok(v >= -1 && v <= 1, 'inelastic wall keeps |x| <= 1');
    for (let k = 1; k < H.points; k++) {
      assert.ok(H.t[k] > H.t[k - 1]);
      assert.ok(H.pump[k] >= H.pump[k - 1] - 1e-12, 'pump must be non-decreasing');
    }
    assert.ok(H.pump[H.points - 1] <= 1 && H.pump[H.points - 1] > 0.9);
    for (let k = 0; k < H.points; k++) {
      assert.ok(Number.isFinite(H.bestEnergy[k]) && H.bestEnergy[k] <= H.meanEnergy[k] + 1e-9);
      assert.ok(H.bifurcated[k] >= 0 && H.bifurcated[k] <= 1 + 1e-12);
    }
    assert.ok(H.bestEnergy[H.points - 1] < meanRandomEnergy(midIsing, 200, 8), 'the final state must beat random spins');
  }
  assert.throws(() => qf.dSB(midIsing, { schedule: 'sawtooth' }));
  assert.throws(() => qf.simulatedBifurcation(midIsing, { mode: 'asb' }));
});

test('external fields are honoured: a field-only model aligns every spin with h', () => {
  const ising = qf.createIsing(9, 0);
  const expected = [];
  for (let i = 0; i < 9; i++) {
    ising.h[i] = (i % 2 === 0 ? 1 : -1) * (0.5 + i * 0.1);
    expected.push(i % 2 === 0 ? 1 : -1);
  }
  for (const mode of ['dsb', 'bsb']) {
    const result = qf.simulatedBifurcation(ising, { mode, seed: 2, nTrajectories: 4, steps: 200, polish: false });
    assert.deepEqual(Array.from(result.spins), expected, `${mode} must follow the field without polishing`);
  }
});

test('autoC0 follows c0 = 0.5 a0 / (sqrt(N) sigma_J) and the stability cap never raises it', () => {
  const csr = qf.toCsr(midIsing);
  let sumSq = 0;
  for (const v of midIsing.J) sumSq += v * v;
  const sigma = Math.sqrt(sumSq / (40 * 39));
  assert.ok(Math.abs(qf.autoC0(csr, 1) - 0.5 / (Math.sqrt(40) * sigma)) < 1e-12);
  assert.ok(Math.abs(qf.autoC0(csr, 2) - 2 * qf.autoC0(csr, 1)) < 1e-12);
  const rho = qf.spectralRadius(csr);
  assert.ok(rho > 0);
  // Power iteration must not exceed the true spectral radius bound max_i sum_j |J_ij|.
  let bound = 0;
  for (let i = 0; i < 40; i++) {
    let row = 0;
    for (let j = 0; j < 40; j++) row += Math.abs(midIsing.J[i * 40 + j]);
    bound = Math.max(bound, row);
  }
  assert.ok(rho <= bound + 1e-9);
  assert.ok(qf.stableC0(10, rho, 1, 1) <= 10);
  assert.equal(qf.stableC0(1e-6, rho, 1, 1), 1e-6);
  const run = qf.dSB(midIsing, { seed: 1, nTrajectories: 2, steps: 50 });
  assert.ok(run.params.c0 <= run.params.c0Auto + 1e-15);
});

test('polish1opt reaches a state where no single flip lowers the energy', () => {
  const csr = qf.toCsr(midIsing);
  const rng = qf.makeRng(6);
  const s = Int8Array.from({ length: 40 }, () => (rng.next() < 0.5 ? -1 : 1));
  const before = qf.isingEnergy(midIsing, s);
  const g = qf.localFields(csr, s);
  const flips = qf.polish1opt(csr, s, g);
  assert.ok(flips > 0);
  assert.ok(qf.isingEnergy(midIsing, s) < before);
  assert.ok(Math.abs(qf.energyFromFields(csr, s, g) - qf.isingEnergy(midIsing, s)) < 1e-9);
  assert.ok(isLocalMinimum(midIsing, s));
});

test('simulated annealing reaches the brute-force optimum on 12 spins', () => {
  const result = qf.simulatedAnnealing(smallIsing, { seed: 1, sweeps: 200, restarts: 8 });
  assert.ok(Math.abs(result.energy - smallOptimum) < 1e-9);
  assert.ok(Math.abs(result.energy - qf.isingEnergy(smallIsing, result.spins)) < 1e-9);
});

test('tabu search reaches the brute-force optimum on 12 spins', () => {
  const result = qf.tabuSearch(smallIsing, { seed: 1, iterations: 600, restarts: 6 });
  assert.ok(Math.abs(result.energy - smallOptimum) < 1e-9);
  assert.ok(Math.abs(result.energy - qf.isingEnergy(smallIsing, result.spins)) < 1e-9);
});

test('greedy returns a complete assignment with a consistent energy', () => {
  const result = qf.greedy(midIsing);
  assert.ok(result.spins.every((s) => s === 1 || s === -1));
  assert.ok(Math.abs(result.energy - qf.isingEnergy(midIsing, result.spins)) < 1e-9);
  assert.ok(result.energy < meanRandomEnergy(midIsing, 200, 8));
});

test('bruteForce agrees with naive enumeration (n = 8, with fields)', () => {
  const rng = qf.makeRng(13);
  const n = 8;
  const ising = qf.createIsing(n, 0.75);
  for (let i = 0; i < n; i++) {
    ising.h[i] = rng.uniform(-1, 1);
    for (let j = i + 1; j < n; j++) {
      const v = rng.uniform(-1, 1);
      ising.J[i * n + j] = v;
      ising.J[j * n + i] = v;
    }
  }
  let best = Infinity;
  let worst = -Infinity;
  for (let z = 0; z < 2 ** n; z++) {
    const e = qf.isingEnergy(ising, Int8Array.from({ length: n }, (_, i) => ((z >> i) & 1 ? 1 : -1)));
    best = Math.min(best, e);
    worst = Math.max(worst, e);
  }
  const result = qf.bruteForce(ising);
  assert.ok(Math.abs(result.energy - best) < 1e-9);
  assert.ok(Math.abs(result.worstEnergy - worst) < 1e-9);
});

test('solve() front door: every solver returns bits whose QUBO energy matches', () => {
  const qubo = qf.isingToQubo(smallIsing);
  for (const solver of qf.SOLVERS) {
    const result = qf.solve(qubo, { solver, seed: 3, nTrajectories: 8, steps: 150, sweeps: 80, restarts: 2, iterations: 200, p: 1 });
    assert.equal(result.x.length, 12);
    assert.ok(Math.abs(qf.quboEnergy(qubo, result.x) - result.energy) < 1e-9, `${solver}: energy mismatch`);
    assert.ok(result.energy >= smallOptimum - 1e-9, `${solver}: below the proven optimum`);
  }
  assert.throws(() => qf.solve(qubo, { solver: 'magic' }));
});

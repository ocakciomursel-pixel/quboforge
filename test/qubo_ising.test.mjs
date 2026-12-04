// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

function randomQubo(n, seed, symmetric = false) {
  const rng = qf.makeRng(seed);
  const qubo = qf.createQubo(n, rng.uniform(-3, 3));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (symmetric && j < i) qubo.Q[i * n + j] = qubo.Q[j * n + i];
      else qubo.Q[i * n + j] = rng.uniform(-5, 5);
    }
  }
  return qubo;
}

function allBits(n) {
  const out = [];
  for (let z = 0; z < 2 ** n; z++) out.push(Uint8Array.from({ length: n }, (_, i) => (z >> i) & 1));
  return out;
}

test('QUBO -> Ising preserves the energy of every state (dense, n = 8)', () => {
  const qubo = randomQubo(8, 11, true);
  const ising = qf.quboToIsing(qubo);
  let maxDiff = 0;
  for (const x of allBits(8)) {
    maxDiff = Math.max(maxDiff, Math.abs(qf.quboEnergy(qubo, x) - qf.isingEnergy(ising, qf.bitsToSpins(x))));
  }
  assert.ok(maxDiff < 1e-9, `max energy difference ${maxDiff}`);
});

test('QUBO -> Ising handles a non-symmetric Q matrix', () => {
  const qubo = randomQubo(7, 12, false);
  const ising = qf.quboToIsing(qubo);
  for (let i = 0; i < 7; i++) {
    assert.equal(ising.J[i * 7 + i], 0, 'J must have a zero diagonal');
    for (let j = 0; j < 7; j++) assert.equal(ising.J[i * 7 + j], ising.J[j * 7 + i], 'J must be symmetric');
  }
  for (const x of allBits(7)) {
    assert.ok(Math.abs(qf.quboEnergy(qubo, x) - qf.isingEnergy(ising, qf.bitsToSpins(x))) < 1e-9);
  }
});

test('Ising -> QUBO round trip preserves the energy of every state', () => {
  const rng = qf.makeRng(5);
  const n = 8;
  const ising = qf.createIsing(n, 1.25);
  for (let i = 0; i < n; i++) {
    ising.h[i] = rng.uniform(-2, 2);
    for (let j = i + 1; j < n; j++) {
      const v = rng.uniform(-2, 2);
      ising.J[i * n + j] = v;
      ising.J[j * n + i] = v;
    }
  }
  const qubo = qf.isingToQubo(ising);
  const back = qf.quboToIsing(qubo);
  for (const x of allBits(n)) {
    const s = qf.bitsToSpins(x);
    const e = qf.isingEnergy(ising, s);
    assert.ok(Math.abs(e - qf.quboEnergy(qubo, x)) < 1e-9);
    assert.ok(Math.abs(e - qf.isingEnergy(back, s)) < 1e-9);
  }
});

test('verifyEquivalence reports a difference below 1e-9 for n = 40', () => {
  const report = qf.verifyEquivalence(randomQubo(40, 3), { samples: 100, seed: 9 });
  assert.equal(report.samples, 100);
  assert.ok(report.maxDiff < 1e-9, `maxDiff ${report.maxDiff}`);
  assert.ok(report.maxRoundTrip < 1e-9, `maxRoundTrip ${report.maxRoundTrip}`);
});

test('dictionary import and export round trip ({(i, j): w}, Map and tuples)', () => {
  const fromObject = qf.quboFromDict({ '0,0': -1, '0,1': 2, '(1, 2)': -3, '2,2': 0.5 }, null, 4);
  assert.equal(fromObject.n, 3);
  const fromMap = qf.quboFromDict(new Map([['0,0', -1], ['0,1', 2], ['1,2', -3], ['2,2', 0.5]]), 3, 4);
  const fromList = qf.quboFromDict([[0, 0, -1], [0, 1, 2], [1, 2, -3], [2, 2, 0.5]], 3, 4);
  const dict = qf.quboToDict(fromObject);
  assert.deepEqual(dict, { '0,0': -1, '0,1': 2, '1,2': -3, '2,2': 0.5 });
  const again = qf.quboFromDict(dict, 3, 4);
  for (const x of allBits(3)) {
    const e = qf.quboEnergy(fromObject, x);
    assert.equal(qf.quboEnergy(fromMap, x), e);
    assert.equal(qf.quboEnergy(fromList, x), e);
    assert.equal(qf.quboEnergy(again, x), e);
  }
  assert.equal(qf.quboEnergy(fromObject, [1, 1, 1]), 4 - 1 + 2 - 3 + 0.5);
});

test('quboFromDict rejects malformed keys and out-of-range indices', () => {
  assert.throws(() => qf.quboFromDict({ '0;1': 2 }));
  assert.throws(() => qf.quboFromDict({ '0,1': Number.NaN }));
  assert.throws(() => qf.quboFromDict({ '0,5': 1 }, 3));
});

test('DIMACS round trip and Max-Cut energy equals minus the cut weight', () => {
  const graph = qf.randomGraph(12, 0.4, 21, 'pm1');
  const parsed = qf.parseDimacs(qf.toDimacs(graph));
  assert.equal(parsed.n, graph.n);
  assert.deepEqual(parsed.edges, graph.edges);
  const ising = qf.maxCutToIsing(parsed);
  const rng = qf.makeRng(4);
  for (let k = 0; k < 50; k++) {
    const s = Int8Array.from({ length: 12 }, () => (rng.next() < 0.5 ? -1 : 1));
    assert.ok(Math.abs(qf.isingEnergy(ising, s) + qf.cutValue(parsed, s)) < 1e-9);
  }
});

test('Gset layout ("N M" header, "i j w" rows) is parsed', () => {
  const graph = qf.parseDimacs('4 3\n1 2 1\n2 3 -1\n3 4 2\n');
  assert.equal(graph.n, 4);
  assert.deepEqual(graph.edges, [[0, 1, 1], [1, 2, -1], [2, 3, 2]]);
  assert.throws(() => qf.parseDimacs('p edge 2 1\ne 1 5 1\n'));
});

test('QPLIB (unconstrained binary) round trip preserves every energy', () => {
  const qubo = randomQubo(6, 31);
  const text = qf.toQplib(qubo, 'unit_test');
  const parsed = qf.parseQplib(text);
  assert.equal(parsed.name, 'unit_test');
  assert.equal(parsed.type, 'QBN');
  for (const x of allBits(6)) {
    assert.ok(Math.abs(qf.quboEnergy(qubo, x) - qf.quboEnergy(parsed.qubo, x)) < 1e-9);
  }
  assert.throws(() => qf.parseQplib('bad\nQCL\nminimize\n2\n'));
});

test('random regular graph generator is simple, d-regular and seeded', () => {
  const a = qf.randomRegularGraph(14, 3, 77);
  const b = qf.randomRegularGraph(14, 3, 77);
  assert.deepEqual(a, b);
  assert.equal(a.edges.length, (14 * 3) / 2);
  const degree = new Array(14).fill(0);
  const seen = new Set();
  for (const [i, j] of a.edges) {
    assert.notEqual(i, j);
    assert.ok(!seen.has(`${i}-${j}`));
    seen.add(`${i}-${j}`);
    degree[i]++;
    degree[j]++;
  }
  assert.ok(degree.every((d) => d === 3));
});

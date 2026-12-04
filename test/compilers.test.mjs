// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const cs = qf.cuttingStock;
const vr = qf.cvrp;
const FAST = { seed: 1, randomRuns: 12, maxPatterns: 60, sb: { steps: 250, nTrajectories: 16 } };

// ------------------------------------------------------------ cutting stock

test('cutting: the classical FFD shelf baseline is geometrically valid on every preset', () => {
  for (const preset of Object.values(cs.CUTTING_PRESETS)) {
    const problem = cs.normaliseInput(preset);
    const plan = cs.makePlan(cs.packShelfFFD(problem), problem, 'ffd');
    const check = cs.validatePlan(preset, plan);
    assert.deepEqual(check.errors, [], preset.key);
    assert.equal(check.overlaps, 0);
    assert.equal(check.outOfBounds, 0);
    assert.equal(check.missing, 0);
    assert.equal(check.extra, 0);
    assert.ok(plan.sheetCount >= Math.ceil(problem.partArea / problem.sheetArea));
  }
});

test('cutting: the dSB plan covers every part exactly once with zero overlap and zero overflow', () => {
  for (const preset of Object.values(cs.CUTTING_PRESETS)) {
    const result = cs.solveCuttingStock(preset, { ...FAST, solver: 'dsb' });
    const total = preset.parts.reduce((a, p) => a + p.qty, 0);
    for (const plan of [result.optimized, result.quboPlan, result.bestHeuristic, result.baseline]) {
      const check = cs.validatePlan(preset, plan);
      assert.deepEqual(check.errors, [], `${preset.key} ${plan.method}`);
      assert.equal(check.overlaps, 0);
      assert.equal(check.outOfBounds, 0);
      assert.equal(check.missing, 0);
      assert.equal(check.extra, 0);
      assert.equal(plan.sheets.reduce((a, s) => a + s.placements.length, 0), total);
      assert.ok(plan.sheetCount >= result.problem.lowerBoundSheets);
      assert.ok(Math.abs(plan.usedArea - result.problem.partArea) < 1e-6);
      assert.ok(plan.wastePct >= 0 && plan.wastePct < 100);
    }
    assert.ok(result.validation.optimized.ok && result.validation.baseline.ok);
    assert.ok(result.optimized.sheetCount <= result.baseline.sheetCount, 'safeguarded plan never uses more sheets than FFD');
    assert.equal(result.sheetsSaved, result.baseline.sheetCount - result.optimized.sheetCount);
    assert.ok(['qubo', 'heuristic'].includes(result.optimized.source));
    assert.ok(result.qubo.variables > 0);
  }
});

test('cutting: SA and tabu on the same QUBO also decode to valid plans', () => {
  const preset = cs.CUTTING_PRESETS.metal_cabinet;
  for (const solver of ['sa', 'tabu']) {
    const result = cs.solveCuttingStock(preset, { ...FAST, solver, safeguard: false, sa: { sweeps: 150, restarts: 4 }, tabu: { iterations: 800, restarts: 2 } });
    const check = cs.validatePlan(preset, result.optimized);
    assert.deepEqual(check.errors, [], solver);
    assert.equal(result.optimized.source, 'qubo');
    assert.equal(result.optimized.method, `qubo-${solver}`);
  }
});

test('cutting: the kerf is respected and non-rotatable parts keep their orientation', () => {
  const input = {
    sheet: { w: 1000, h: 600 },
    kerf: 10,
    parts: [
      { id: 'L', w: 495, h: 200, qty: 6, rotate: false },
      { id: 'S', w: 300, h: 140, qty: 7, rotate: true },
      { id: 'T', w: 120, h: 590, qty: 3, rotate: false },
    ],
  };
  const result = cs.solveCuttingStock(input, { ...FAST, solver: 'dsb' });
  for (const plan of [result.baseline, result.optimized, result.quboPlan]) {
    assert.deepEqual(cs.validatePlan(input, plan).errors, []);
    for (const sheet of plan.sheets) {
      for (const p of sheet.placements) {
        if (p.id === 'L') assert.deepEqual([p.w, p.h], [495, 200]);
        if (p.id === 'T') assert.deepEqual([p.w, p.h], [120, 590]);
      }
    }
  }
  // Two 495 mm parts plus a 10 mm kerf fill the 1000 mm width exactly; with a
  // zero-kerf check the same plan is still valid, with a larger kerf it is not.
  const stricter = cs.validatePlan({ ...input, kerf: 40 }, result.baseline);
  assert.ok(stricter.overlaps > 0, 'validator must detect kerf violations');
});

test('cutting: validatePlan detects overlap, overflow, missing and surplus parts', () => {
  const preset = cs.CUTTING_PRESETS.glass_facade;
  const problem = cs.normaliseInput(preset);
  const good = cs.makePlan(cs.packShelfFFD(problem), problem, 'ffd');
  const clone = () => JSON.parse(JSON.stringify(good));

  const overlap = clone();
  overlap.sheets[0].placements[1].x = overlap.sheets[0].placements[0].x;
  overlap.sheets[0].placements[1].y = overlap.sheets[0].placements[0].y;
  assert.ok(cs.validatePlan(preset, overlap).overlaps > 0);

  const overflow = clone();
  overflow.sheets[0].placements[0].x = preset.sheet.w - 10;
  assert.ok(cs.validatePlan(preset, overflow).outOfBounds > 0);

  const missing = clone();
  missing.sheets[0].placements.pop();
  assert.equal(cs.validatePlan(preset, missing).missing, 1);

  const surplus = clone();
  surplus.sheets.push({ placements: [{ ...surplus.sheets[0].placements[0] }], usedArea: 0, wastePct: 0 });
  assert.equal(cs.validatePlan(preset, surplus).extra, 1);

  const resized = clone();
  resized.sheets[0].placements[0].w += 5;
  assert.ok(cs.validatePlan(preset, resized).sizeMismatch > 0);
});

test('cutting: the exact-cover QUBO equals alpha * sheets + lambda * squared coverage error', () => {
  const problem = cs.normaliseInput(cs.CUTTING_PRESETS.metal_cabinet);
  const runs = cs.runHeuristics(problem, { randomRuns: 6, seed: 3 });
  const { patterns } = cs.buildPatternPool(problem, runs, { maxPatterns: 40 });
  const alpha = 1.5;
  const lambda = 2.5;
  const qubo = cs.buildCoverQubo(problem, patterns, { alpha, lambda });
  assert.equal(qubo.n, patterns.length);
  const rng = qf.makeRng(12);
  for (let trial = 0; trial < 30; trial++) {
    const x = Uint8Array.from({ length: patterns.length }, () => (rng.next() < 0.2 ? 1 : 0));
    let sheets = 0;
    const produced = new Array(problem.types.length).fill(0);
    patterns.forEach((pattern, p) => {
      if (!x[p]) return;
      sheets++;
      pattern.counts.forEach((c, k) => {
        produced[k] += c;
      });
    });
    let penalty = 0;
    produced.forEach((got, k) => {
      penalty += (got - problem.demand[k]) ** 2;
    });
    const direct = alpha * sheets + lambda * penalty;
    assert.ok(Math.abs(qf.quboEnergy(qubo, x) - direct) < 1e-6, `trial ${trial}`);
  }
  // Every heuristic run is an exact cover, so the pool contains a zero-penalty selection.
  const best = runs.slice().sort((a, b) => a.sheets.length - b.sheets.length)[0];
  assert.ok(best.sheets.length >= Math.ceil(problem.partArea / problem.sheetArea));
});

test('cutting: decoding is always valid, even for empty and all-ones selections', () => {
  const preset = cs.CUTTING_PRESETS.furniture_mdf;
  const problem = cs.normaliseInput(preset);
  const runs = cs.runHeuristics(problem, { randomRuns: 4, seed: 9 });
  const { patterns } = cs.buildPatternPool(problem, runs, { maxPatterns: 30 });
  const rng = qf.makeRng(77);
  const selections = [
    new Uint8Array(patterns.length),
    new Uint8Array(patterns.length).fill(1),
    Uint8Array.from({ length: patterns.length }, () => (rng.next() < 0.5 ? 1 : 0)),
  ];
  for (const x of selections) {
    const decoded = cs.decodeSelection(problem, patterns, x, { repairRuns: 4 });
    const plan = cs.makePlan(decoded.sheets, problem, 'decoded');
    assert.deepEqual(cs.validatePlan(preset, plan).errors, []);
  }
  const empty = cs.decodeSelection(problem, patterns, selections[0], { repairRuns: 4 });
  assert.equal(empty.selected, 0);
  assert.equal(empty.exactCover, false);
  assert.equal(empty.repairedParts, preset.parts.reduce((a, p) => a + p.qty, 0));
});

test('cutting: bad inputs are rejected and the savings arithmetic is exact', () => {
  assert.throws(() => cs.solveCuttingStock({ sheet: { w: 100, h: 100 }, kerf: 0, parts: [{ id: 'X', w: 150, h: 120, qty: 1 }] }));
  assert.throws(() => cs.solveCuttingStock({ sheet: { w: 0, h: 100 }, kerf: 0, parts: [{ id: 'X', w: 10, h: 10, qty: 1 }] }));
  assert.throws(() => cs.solveCuttingStock({ sheet: { w: 100, h: 100 }, kerf: 0, parts: [] }));
  const fake = { baseline: { sheetCount: 12, wastePct: 30 }, optimized: { sheetCount: 10, wastePct: 16 } };
  const money = cs.cuttingSavings(fake, { sheetPrice: 2500, jobsPerMonth: 20, usdTry: 50 });
  assert.equal(money.sheetsSavedPerJob, 2);
  assert.equal(money.sheetsSavedPerMonth, 40);
  assert.equal(money.monthlyTry, 100000);
  assert.equal(money.monthlyUsd, 2000);
  assert.equal(money.yearlyTry, 1200000);
  assert.equal(money.yearlyUsd, 24000);
});

// --------------------------------------------------------------------- cvrp

test('cvrp: the nearest-neighbour baseline visits everyone once within capacity', () => {
  for (const seed of [1, 2, 3]) {
    const instance = vr.randomCvrpInstance({ customers: 20, vehicles: 4, seed });
    const result = vr.solveCvrp(instance, { seed: 1, sb: { steps: 200, nTrajectories: 8 } });
    const check = vr.validateCvrp(instance, result.baseline);
    assert.deepEqual(check.errors, []);
    assert.equal(check.missing, 0);
    assert.equal(check.repeated, 0);
    assert.equal(check.capacityViolations, 0);
    assert.ok(result.baseline2opt.distance <= result.baseline.distance + 1e-9, '2-opt never lengthens a tour');
  }
});

test('cvrp: the dSB + 2-opt plan visits all 24 customers exactly once within capacity', () => {
  for (const seed of [2026, 7, 99]) {
    const instance = vr.randomCvrpInstance({ customers: 24, vehicles: 4, seed });
    const result = vr.solveCvrp(instance, { solver: 'dsb', seed: 1, sb: { steps: 300, nTrajectories: 16 } });
    const visited = result.optimized.routes.flatMap((r) => r.indices).sort((a, b) => a - b);
    assert.deepEqual(visited, Array.from({ length: 24 }, (_, i) => i));
    for (const route of result.optimized.routes) assert.ok(route.load <= instance.capacity + 1e-9);
    const check = vr.validateCvrp(instance, result.optimized);
    assert.deepEqual(check.errors, []);
    assert.ok(result.validation.optimized.ok);
    assert.equal(result.qubo.variables, 24 * 4);
    assert.ok(result.optimized.distance > 0);
    assert.ok(Math.abs(result.distanceSaved - (result.baseline.distance - result.optimized.distance)) < 1e-9);
    assert.ok(result.optimized.vehiclesUsed <= 4 + result.qubo.extraVehicles);
  }
});

test('cvrp: the assignment QUBO equals the written Hamiltonian (balance and slack modes)', () => {
  const instance = vr.normaliseInstance(vr.randomCvrpInstance({ customers: 9, vehicles: 3, seed: 5 }));
  const { n, vehicles: K, capacity: C } = instance;
  let meanD = 0;
  let pairs = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    meanD += instance.dist[(i + 1) * instance.m + (j + 1)];
    pairs++;
  }
  meanD /= pairs;
  for (const capacityMode of ['balance', 'slack']) {
    const built = vr.buildCvrpQubo(instance, { capacityMode, assignPenalty: 7, capacityPenalty: 11, distanceWeight: 1.3 });
    const bits = capacityMode === 'slack' ? Math.ceil(Math.log2(C + 1)) : 0;
    assert.equal(built.slackBits, bits);
    assert.equal(built.variables, n * K + K * bits);
    const target = capacityMode === 'slack' ? C : instance.totalDemand / K;
    const rng = qf.makeRng(31);
    for (let trial = 0; trial < 25; trial++) {
      const x = Uint8Array.from({ length: built.variables }, () => (rng.next() < 0.35 ? 1 : 0));
      let direct = 0;
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let k = 0; k < K; k++) sum += x[i * K + k];
        direct += 7 * (sum - 1) ** 2;
      }
      for (let k = 0; k < K; k++) {
        let load = 0;
        for (let i = 0; i < n; i++) load += instance.customers[i].demand * x[i * K + k];
        for (let b = 0; b < bits; b++) load += 2 ** b * x[n * K + k * bits + b];
        direct += 11 * ((load - target) / C) ** 2;
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
          direct += ((1.3 * instance.dist[(i + 1) * instance.m + (j + 1)]) / meanD) * x[i * K + k] * x[j * K + k];
        }
      }
      assert.ok(Math.abs(qf.quboEnergy(built.qubo, x) - direct) < 1e-6, `${capacityMode} trial ${trial}`);
    }
  }
});

test('cvrp: decoding repairs empty, saturated and random bit vectors into feasible assignments', () => {
  const instance = vr.normaliseInstance(vr.randomCvrpInstance({ customers: 18, vehicles: 3, seed: 8 }));
  const size = 18 * 3;
  const rng = qf.makeRng(3);
  const vectors = [
    new Uint8Array(size),
    new Uint8Array(size).fill(1),
    Uint8Array.from({ length: size }, () => (rng.next() < 0.5 ? 1 : 0)),
    Uint8Array.from({ length: size }, (_, v) => (v % 3 === 0 ? 1 : 0)), // everyone on vehicle 0
  ];
  for (const x of vectors) {
    const decoded = vr.decodeAssignment(instance, x);
    const seen = decoded.clusters.flat().sort((a, b) => a - b);
    assert.deepEqual(seen, Array.from({ length: 18 }, (_, i) => i));
    for (const members of decoded.clusters) {
      const load = members.reduce((a, i) => a + instance.customers[i].demand, 0);
      assert.ok(load <= instance.capacity + 1e-9, `load ${load} > capacity ${instance.capacity}`);
    }
  }
});

test('cvrp: 2-opt keeps the customer set and never increases the route length', () => {
  const instance = vr.normaliseInstance(vr.randomCvrpInstance({ customers: 16, vehicles: 2, seed: 44 }));
  const rng = qf.makeRng(10);
  for (let trial = 0; trial < 10; trial++) {
    const route = rng.shuffle(Array.from({ length: 16 }, (_, i) => i));
    const improved = vr.twoOpt(instance, route);
    assert.deepEqual(improved.slice().sort((a, b) => a - b), route.slice().sort((a, b) => a - b));
    assert.ok(vr.routeLength(instance, improved) <= vr.routeLength(instance, route) + 1e-9);
  }
  const tour = vr.nearestNeighbourTour(instance, [3, 1, 4, 15, 9]);
  assert.deepEqual(tour.slice().sort((a, b) => a - b), [1, 3, 4, 9, 15]);
});

test('cvrp: the validator flags repeated, missing and overloaded routes; savings arithmetic', () => {
  const instance = vr.randomCvrpInstance({ customers: 12, vehicles: 3, seed: 6 });
  const result = vr.solveCvrp(instance, { seed: 1, sb: { steps: 150, nTrajectories: 8 } });
  const broken = JSON.parse(JSON.stringify(result.optimized));
  const moved = broken.routes[0].indices[0];
  broken.routes[broken.routes.length - 1].indices.push(moved);
  const repeated = vr.validateCvrp(instance, broken);
  assert.equal(repeated.ok, false);
  assert.equal(repeated.repeated, 1);

  const dropped = JSON.parse(JSON.stringify(result.optimized));
  dropped.routes[0].indices.shift();
  assert.equal(vr.validateCvrp(instance, dropped).missing, 1);

  const overloaded = { routes: [{ indices: instance.customers.map((_, i) => i), distance: 0 }] };
  assert.ok(vr.validateCvrp(instance, overloaded).capacityViolations > 0);

  assert.throws(() => vr.solveCvrp({ ...instance, capacity: 1 }));
  const money = vr.cvrpSavings(
    { baseline: { distance: 250 }, optimized: { distance: 200 }, improvementPct: 20 },
    { litersPer100Km: 10, fuelPriceTry: 50, workingDaysPerYear: 300, usdTry: 40 },
  );
  assert.equal(money.kmSavedPerDay, 50);
  assert.equal(money.yearlyKm, 15000);
  assert.equal(money.yearlyLiters, 1500);
  assert.equal(money.yearlyTry, 75000);
  assert.equal(money.yearlyUsd, 1875);
  assert.equal(money.fuelSavedPct, 20);
});

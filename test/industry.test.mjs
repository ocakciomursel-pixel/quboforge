// SPDX-License-Identifier: Apache-2.0
// Shift rostering, 3D loading and energy arbitrage compilers.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const ro = qf.shiftRostering;
const bp = qf.binPacking3d;
const en = qf.energyArbitrage;

// ------------------------------------------------------------------ roster

test('roster: the 11-hour rest rule forbids evening->morning, night->morning and night->evening', () => {
  const problem = ro.normaliseRoster(ro.ROSTER_PRESETS.factory_3shift);
  const names = problem.forbidden.map(([a, b]) => `${problem.shifts[a].id}>${problem.shifts[b].id}`).sort();
  assert.deepEqual(names, ['E>M', 'N>E', 'N>M']);
  const relaxed = ro.normaliseRoster({ ...ro.ROSTER_PRESETS.factory_3shift, minRestHours: 8 });
  assert.deepEqual(relaxed.forbidden.map(([a, b]) => `${a}${b}`), ['20']);
  assert.equal(problem.totalDemand, 57);
  assert.equal(problem.E, 14);
});

test('roster: the QUBO energy equals the written Hamiltonian on random assignments', () => {
  const input = {
    demand: [[1, 1, 0], [1, 0, 1], [2, 1, 1]],
    employees: [
      { id: 'a', avoid: ['N'] },
      { id: 'b', unavailable: [[1]] },
      { id: 'c', unavailable: [[2, 'M']] },
      { id: 'd' },
    ],
  };
  const problem = ro.normaliseRoster(input);
  const pen = { coveragePenalty: 3, dailyPenalty: 5, restPenalty: 7, fairnessWeight: 0.75, avoidPenalty: 2 };
  const built = ro.buildRosterQubo(problem, pen);
  assert.equal(built.variables, 4 * 3 * 3 - 3 - 1);
  const rng = qf.makeRng(21);
  for (let trial = 0; trial < 40; trial++) {
    const x = Uint8Array.from({ length: built.variables }, () => (rng.next() < 0.4 ? 1 : 0));
    const on = built.vars.filter((_, v) => x[v]);
    let direct = 0;
    for (let d = 0; d < problem.D; d++) {
      for (let s = 0; s < problem.S; s++) {
        const n = on.filter((a) => a.d === d && a.s === s).length;
        direct += 3 * (n - problem.demand[d][s]) ** 2;
      }
    }
    for (let e = 0; e < problem.E; e++) {
      const mine = on.filter((a) => a.e === e);
      for (let d = 0; d < problem.D; d++) {
        const k = mine.filter((a) => a.d === d).length;
        direct += (5 * k * (k - 1)) / 2;
        for (const a of mine.filter((m) => m.d === d)) {
          for (const b of mine.filter((m) => m.d === d + 1)) if (problem.isForbidden(a.s, b.s)) direct += 7;
          if (problem.employees[e].avoid.has(a.s)) direct += 2;
        }
      }
      direct += 0.75 * (mine.length - problem.target) ** 2;
    }
    assert.ok(Math.abs(qf.quboEnergy(built.qubo, x) - direct) < 1e-9, `trial ${trial}`);
  }
});

test('roster: repair always removes hard violations, even from empty and saturated assignments', () => {
  const problem = ro.normaliseRoster(ro.ROSTER_PRESETS.factory_3shift);
  const all = [];
  for (let e = 0; e < problem.E; e++) for (let d = 0; d < problem.D; d++) for (let s = 0; s < problem.S; s++) all.push({ e, d, s });
  for (const start of [[], all, all.filter((_, i) => i % 3 === 0)]) {
    const repaired = ro.repairRoster(problem, start);
    const ev = ro.evaluateRoster(problem, repaired);
    assert.equal(ev.hardViolations, 0);
    assert.equal(ev.overstaff, 0);
    for (let e = 0; e < problem.E; e++) assert.ok(ev.loads[e] <= problem.employees[e].maxShifts);
  }
});

test('roster: the validator reports double shifts, rest violations, days off and open slots', () => {
  const problem = ro.normaliseRoster(ro.ROSTER_PRESETS.factory_3shift);
  const bad = [
    { e: 1, d: 0, s: 0 },
    { e: 1, d: 0, s: 1 },
    { e: 2, d: 0, s: 2 },
    { e: 2, d: 1, s: 0 },
    { e: 0, d: 0, s: 0 },
  ];
  const v = ro.validateRoster(problem, { assignments: bad });
  assert.equal(v.ok, false);
  assert.equal(v.doubleShifts, 1);
  assert.equal(v.restViolations, 1);
  assert.equal(v.unavailable, 1);
  assert.ok(v.shortfall > 40);
});

test('roster: the preset roster is valid and never worse than the classical first-available roster', () => {
  const result = ro.solveRoster(ro.ROSTER_PRESETS.factory_3shift, { seed: 1, sb: { steps: 300, nTrajectories: 8 }, decodeTop: 4 });
  assert.equal(result.optimized.hardViolations, 0);
  assert.equal(result.validation.baseline.hardViolations, 0);
  assert.ok(result.optimized.cost <= result.baseline.cost);
  assert.ok(result.optimized.shortfall <= result.baseline.shortfall);
  assert.equal(result.optimized.grid.length, 14);
  assert.ok(['qubo', 'heuristic'].includes(result.optimized.source));
  assert.ok(result.qubo.variables > 250);
});

// -------------------------------------------------------------- 3D loading

test('3D loading: orientation rules, intersection volume and support ratio', () => {
  const problem = bp.normaliseLoad({
    container: { l: 3000, w: 2000, h: 2000 },
    boxes: [
      { id: 'cube', l: 500, w: 500, h: 500, qty: 1, rotate: 'all' },
      { id: 'all', l: 100, w: 200, h: 300, qty: 1, rotate: 'all' },
      { id: 'up', l: 100, w: 200, h: 300, qty: 1, rotate: 'upright' },
      { id: 'none', l: 100, w: 200, h: 300, qty: 1, rotate: 'none' },
    ],
  });
  assert.deepEqual(problem.types.map((t) => t.orientations.length), [1, 6, 2, 1]);
  const a = { x: 0, y: 0, z: 0, dx: 500, dy: 500, dz: 500 };
  const b = { x: 250, y: 0, z: 0, dx: 500, dy: 500, dz: 500 };
  assert.equal(bp.intersectionVolume(a, b), 250 * 500 * 500);
  assert.equal(bp.intersectionVolume(a, { ...b, x: 500 }), 0);
  const top = { x: 250, y: 0, z: 500, dx: 500, dy: 500, dz: 100 };
  assert.equal(bp.supportRatio(top, [a, top]), 0.5);
  assert.equal(bp.supportRatio(a, [a]), 1);
});

test('3D loading: the validator detects intersections, floating boxes, overflow, forbidden turns and overweight', () => {
  const input = {
    container: { l: 1000, w: 1000, h: 1000, maxWeight: 15 },
    minSupport: 0.75,
    boxes: [
      { id: 'A', l: 500, w: 500, h: 500, weight: 10, qty: 2, rotate: 'upright' },
      { id: 'B', l: 1000, w: 200, h: 200, weight: 1, qty: 1, rotate: 'none' },
    ],
  };
  const box = (id, x, y, z, dx, dy, dz) => ({ id, x, y, z, dx, dy, dz });
  const plan = (boxes) => ({ containers: [{ boxes }] });
  const B = box('B', 0, 800, 0, 1000, 200, 200);
  const crash = bp.validateLoad(input, plan([box('A', 0, 0, 0, 500, 500, 500), box('A', 250, 0, 0, 500, 500, 500), B]));
  assert.equal(crash.intersections, 1);
  const floating = bp.validateLoad(input, plan([box('A', 0, 0, 0, 500, 500, 500), box('A', 500, 0, 600, 500, 500, 500), B]));
  assert.equal(floating.unsupported, 1);
  const outside = bp.validateLoad(input, plan([box('A', 0, 0, 0, 500, 500, 500), box('A', 600, 0, 0, 500, 500, 500), B]));
  assert.ok(outside.outOfBounds >= 1);
  const turned = bp.validateLoad(input, plan([box('A', 0, 0, 0, 500, 500, 500), box('A', 500, 0, 0, 500, 500, 500), box('B', 0, 500, 0, 200, 200, 1000)]));
  assert.equal(turned.wrongOrientation, 1);
  assert.equal(turned.overweight, 1);
  const missing = bp.validateLoad(input, plan([box('A', 0, 0, 0, 500, 500, 500)]));
  assert.equal(missing.missing, 2);
});

test('3D loading: the preset plan has zero intersections, full support and never more containers than FFD', () => {
  const preset = bp.LOAD_PRESETS.container_20ft;
  const result = bp.solveLoad3d(preset, { seed: 1, randomRuns: 4, sb: { steps: 300, nTrajectories: 12 } });
  for (const plan of [result.baseline, result.optimized, result.quboPlan, result.bestHeuristic]) {
    const v = bp.validateLoad(preset, plan);
    assert.deepEqual(v.errors, [], plan.method);
    assert.equal(v.intersections, 0);
    assert.equal(v.unsupported, 0);
    const count = plan.containers.reduce((a, c) => a + c.boxes.length, 0);
    assert.equal(count, preset.boxes.reduce((a, b) => a + b.qty, 0));
  }
  assert.ok(result.optimized.containerCount <= result.baseline.containerCount);
  assert.ok(result.optimized.containerCount >= result.problem.lowerBoundContainers);
  assert.ok(result.qubo.variables > 0);
});

// ------------------------------------------------------------------ energy

const SMALL = {
  pv: [0, 50, 120, 80, 0, 0],
  baseLoad: [40, 40, 60, 60, 50, 40],
  exportPrice: 1.5,
  battery: { capacity: 100, power: 30, efficiency: 0.9, initial: 20, min: 10 },
  jobs: [
    { id: 'x', duration: 2, power: 50, earliest: 0, latest: 6 },
    { id: 'y', duration: 1, power: 30, earliest: 2, latest: 6 },
  ],
};

test('energy: the QUBO energy equals the written surrogate Hamiltonian', () => {
  const problem = en.normaliseEnergy(SMALL);
  const built = en.buildEnergyQubo(problem);
  const { A, B, S, G } = built.penalties;
  const { battery } = problem;
  const rng = qf.makeRng(8);
  for (let trial = 0; trial < 40; trial++) {
    const x = Uint8Array.from({ length: built.variables }, () => (rng.next() < 0.3 ? 1 : 0));
    const g = problem.base.map((b, h) => b - problem.pv[h]);
    const starts = problem.jobs.map(() => 0);
    let both = 0;
    let energy = 0;
    const c = new Array(problem.H).fill(0);
    built.vars.forEach((v, i) => {
      if (!x[i]) return;
      if (v.kind === 'job') {
        starts[v.j]++;
        for (let h = v.t; h < v.t + problem.jobs[v.j].duration; h++) g[h] += problem.jobs[v.j].power;
      } else if (v.kind === 'charge') {
        g[v.h] += battery.power;
        c[v.h] += 1;
        energy += battery.power * battery.etaC;
      } else {
        g[v.h] -= battery.power;
        if (c[v.h]) both++;
        energy -= battery.power / battery.etaD;
      }
    });
    // charge variables precede discharge variables of the same hour, so `both` counts pairs
    let direct = 0;
    for (let h = 0; h < problem.H; h++) {
      const pi = (problem.price[h] + problem.exportPrice) / 2;
      const rho = Math.max(0, problem.price[h] - problem.exportPrice) / (4 * G);
      direct += pi * g[h] + rho * g[h] * g[h];
    }
    problem.jobs.forEach((_, j) => {
      direct += A[j] * (starts[j] - 1) ** 2;
    });
    direct += B * both + S * energy * energy;
    assert.ok(Math.abs(qf.quboEnergy(built.qubo, x) - direct) < 1e-6 * Math.max(1, Math.abs(direct)), `trial ${trial}`);
  }
});

test('energy: battery repair keeps the state of charge within limits and ends no lower than it started', () => {
  const problem = en.normaliseEnergy(SMALL);
  const rng = qf.makeRng(5);
  for (let trial = 0; trial < 30; trial++) {
    const modes = Array.from({ length: problem.H }, () => [-1, 0, 1][rng.int(3)]);
    const fixed = en.fixBattery(problem, modes);
    const sim = en.simulateEnergy(problem, { starts: problem.jobs.map((j) => j.earliest), modes: fixed });
    assert.ok(sim.socMin >= problem.battery.min - 1e-9 && sim.socMax <= problem.battery.capacity + 1e-9);
    assert.ok(sim.finalSoc >= problem.battery.initial - 1e-6);
    assert.ok(en.validateEnergy(problem, { starts: problem.jobs.map((j) => j.earliest), modes: fixed }).ok);
  }
  const pvOnly = en.normaliseEnergy({ ...SMALL, baseLoad: [0, 0, 0, 0, 0, 0], jobs: [], battery: { capacity: 0, power: 0 } });
  const sim = en.simulateEnergy(pvOnly, { starts: [], modes: new Array(6).fill(0) });
  assert.ok(Math.abs(sim.cost + 1.5 * 250) < 1e-9, 'pure export is paid at the export price');
  assert.equal(sim.exportKwh, 250);
});

test('energy: the factory plan is valid, keeps every batch in its window and never costs more than the classical plan', () => {
  const preset = en.ENERGY_PRESETS.factory_ges;
  const result = en.solveEnergy(preset, { seed: 1, sb: { steps: 300, nTrajectories: 12 }, decodeTop: 3 });
  assert.ok(result.validation.baseline.ok, result.validation.baseline.errors.join('; '));
  assert.ok(result.validation.optimized.ok, result.validation.optimized.errors.join('; '));
  assert.ok(result.optimized.cost <= result.baseline.cost + 1e-9);
  assert.ok(result.optimized.cost <= result.reference.cost + 1e-9);
  assert.ok(Math.abs(result.saving - (result.baseline.cost - result.optimized.cost)) < 1e-9);
  assert.equal(result.optimized.hourly.length, 24);
  result.problem.jobs.forEach((job, j) => {
    const t = result.optimized.schedule.starts[j];
    assert.ok(t >= job.earliest && t + job.duration <= job.latest, job.id);
  });
  assert.throws(() => en.solveEnergy({ ...preset, jobs: [{ id: 'z', duration: 30, power: 10 }] }));
});

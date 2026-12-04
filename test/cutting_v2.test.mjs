// SPDX-License-Identifier: Apache-2.0
// v0.2.0 cutting-stock additions: Maximal-Rectangles, staged guillotine,
// guillotine checker, cut modes and tail repack.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qf from '../src/index.mjs';

const cs = qf.cuttingStock;
const FAST = { seed: 1, randomRuns: 8, maxPatterns: 50, sb: { steps: 200, nTrajectories: 12 } };

function assertValid(input, plan, label) {
  const check = cs.validatePlan(input, plan);
  assert.deepEqual(check.errors, [], label);
  assert.equal(check.overlaps, 0, label);
  assert.equal(check.outOfBounds, 0, label);
  assert.equal(check.missing, 0, label);
  assert.equal(check.extra, 0, label);
  return check;
}

test('cutting v2: Maximal-Rectangles packs every preset validly in free cut mode with every fit rule', () => {
  for (const preset of Object.values(cs.CUTTING_PRESETS)) {
    const input = { ...preset, cutMode: 'free' };
    const problem = cs.normaliseInput(input);
    const items = [];
    for (const t of problem.types) for (let k = 0; k < t.qty; k++) items.push(t);
    items.sort(cs.ORDERINGS.area);
    for (const fit of Object.keys(cs.MAXRECT_RULES)) {
      const plan = cs.makePlan(cs.packMaxRects(problem, items, { fit }), problem, `maxrects-${fit}`);
      assertValid(input, plan, `${preset.key} ${fit}`);
      assert.ok(plan.sheetCount >= Math.ceil(problem.partArea / problem.sheetArea));
    }
  }
});

test('cutting v2: splitMaxRects keeps only maximal free rectangles that avoid the placed part', () => {
  const free = cs.splitMaxRects([{ x: 0, y: 0, w: 100, h: 60 }], { x: 20, y: 10, w: 30, h: 20 });
  assert.equal(free.length, 4);
  for (const f of free) {
    const hit = f.x < 50 && f.x + f.w > 20 && f.y < 30 && f.y + f.h > 10;
    assert.equal(hit, false, JSON.stringify(f));
    for (const g of free) {
      if (f === g) continue;
      const inside = f.x >= g.x && f.y >= g.y && f.x + f.w <= g.x + g.w && f.y + f.h <= g.y + g.h;
      assert.equal(inside, false, 'a free rectangle is contained in another one');
    }
  }
  const area = free.reduce((a, f) => a + f.w * f.h, 0);
  assert.ok(area > 100 * 60 - 30 * 20, 'maximal rectangles overlap, so their total area exceeds the free area');
});

test('cutting v2: 2- and 3-stage guillotine strips are valid and guillotine in both orientations', () => {
  for (const preset of Object.values(cs.CUTTING_PRESETS)) {
    const input = { ...preset, cutMode: 'guillotine' };
    const problem = cs.normaliseInput(input);
    const items = [];
    for (const t of problem.types) for (let k = 0; k < t.qty; k++) items.push(t);
    for (const orientation of ['horizontal', 'vertical']) {
      for (const stages of [2, 3]) {
        const plan = cs.makePlan(cs.packStaged(problem, items, { orientation, stages }), problem, 'staged');
        const check = assertValid(input, plan, `${preset.key} ${orientation} ${stages}`);
        assert.equal(check.nonGuillotine, 0);
      }
    }
  }
});

test('cutting v2: the guillotine checker accepts grids and rejects the five-piece pinwheel', () => {
  const grid = [
    { x: 0, y: 0, w: 50, h: 50 },
    { x: 50, y: 0, w: 50, h: 50 },
    { x: 0, y: 50, w: 100, h: 50 },
  ];
  assert.equal(cs.isGuillotineLayout(grid), true);
  const pinwheel = [
    { x: 0, y: 0, w: 60, h: 40 },
    { x: 60, y: 0, w: 40, h: 60 },
    { x: 40, y: 60, w: 60, h: 40 },
    { x: 0, y: 40, w: 40, h: 60 },
    { x: 40, y: 40, w: 20, h: 20 },
  ];
  assert.equal(cs.isGuillotineLayout(pinwheel), false);
  assert.equal(cs.isGuillotineLayout([]), true);
  assert.equal(cs.isGuillotineLayout([{ x: 5, y: 5, w: 1, h: 1 }]), true);
});

test('cutting v2: validatePlan flags non-guillotine sheets only in guillotine mode', () => {
  const parts = [
    { id: 'a', w: 60, h: 40, qty: 2, rotate: true },
    { id: 's', w: 20, h: 20, qty: 1, rotate: false },
  ];
  const placements = [
    { x: 0, y: 0, w: 60, h: 40, id: 'a' },
    { x: 60, y: 0, w: 40, h: 60, id: 'a' },
    { x: 40, y: 60, w: 60, h: 40, id: 'a' },
    { x: 0, y: 40, w: 40, h: 60, id: 'a' },
    { x: 40, y: 40, w: 20, h: 20, id: 's' },
  ];
  const plan = { sheets: [{ placements }] };
  const base = { sheet: { w: 100, h: 100 }, kerf: 0, parts: [{ ...parts[0], qty: 4 }, parts[1]] };
  const guillotine = cs.validatePlan({ ...base, cutMode: 'guillotine' }, plan);
  assert.equal(guillotine.ok, false);
  assert.equal(guillotine.nonGuillotine, 1);
  const free = cs.validatePlan({ ...base, cutMode: 'free' }, plan);
  assert.equal(free.ok, true, free.errors.join('; '));
  assert.equal(free.nonGuillotine, 0);
});

test('cutting v2: the vertical split uses the full-height column beside long doors (phase 1 K1 regression)', () => {
  // Four 1996 x 446 doors leave an 800 mm wide, full-height column on a 2800 x 2100 sheet.
  // Shelf FFD cannot reach it and needs two sheets; the guillotine pool fits everything on one.
  const input = {
    sheet: { w: 2800, h: 2100 },
    kerf: 4,
    cutMode: 'guillotine',
    parts: [
      { id: 'K1', w: 1996, h: 446, qty: 4, rotate: false },
      { id: 'S', w: 700, h: 500, qty: 4, rotate: false },
    ],
  };
  const result = cs.solveCuttingStock(input, FAST);
  assert.equal(result.baseline.sheetCount, 2);
  assert.equal(result.optimized.sheetCount, 1);
  assertValid(input, result.optimized, 'optimized');
  const sheet = result.optimized.sheets[0];
  const column = new Set(sheet.placements.filter((p) => p.id === 'S').map((p) => p.x));
  assert.equal(column.size, 1, 'the four 700 x 500 panels are stacked in one full-height column');
  const [x] = [...column];
  const doors = sheet.placements.filter((p) => p.id === 'K1');
  assert.equal(doors.length, 4);
  assert.ok(doors.every((d) => x >= d.x + d.w || x + 700 <= d.x), 'the column runs beside the doors, not through them');
  assert.equal(result.validation.optimized.nonGuillotine, 0);
});

test('cutting v2: guillotine mode never uses Maximal-Rectangles; free mode does', () => {
  const guillotine = cs.normaliseInput(cs.CUTTING_PRESETS.furniture_mdf);
  assert.equal(guillotine.cutMode, 'guillotine');
  const runs = cs.runHeuristics(guillotine, { randomRuns: 6, seed: 2 });
  assert.ok(runs.every((r) => r.family !== 'maxrects'));
  for (const run of runs) for (const sheet of run.sheets) assert.ok(cs.isGuillotineLayout(sheet.placements), run.name);
  const free = cs.normaliseInput(cs.CUTTING_PRESETS.metal_cabinet);
  assert.equal(free.cutMode, 'free');
  const freeRuns = cs.runHeuristics(free, { randomRuns: 6, seed: 2 });
  assert.ok(freeRuns.some((r) => r.family === 'maxrects'));
  assert.ok(freeRuns.some((r) => r.family === 'staged'));
  assert.ok(cs.runHeuristics(free, { randomRuns: 0, light: true }).length < freeRuns.length);
});

test('cutting v2: the tail repack keeps every part and never adds sheets', () => {
  const problem = cs.normaliseInput(cs.CUTTING_PRESETS.glass_facade);
  const items = [];
  for (const t of problem.types) for (let k = 0; k < t.qty; k++) items.push(t);
  const start = cs.packShelfFFD(problem, items);
  const repacked = cs.repackTail(problem, start, { rounds: 6, seed: 4 });
  assert.ok(repacked.length <= start.length);
  const plan = cs.makePlan(repacked, problem, 'repack');
  assertValid(cs.CUTTING_PRESETS.glass_facade, plan, 'repack');
});

test('cutting v2: every preset result reports the best plan of each family and beats or ties FFD', () => {
  for (const preset of Object.values(cs.CUTTING_PRESETS)) {
    const result = cs.solveCuttingStock(preset, FAST);
    assert.ok(result.families.shelf && result.families.guillotine && result.families.staged, preset.key);
    if (preset.cutMode === 'free') assert.ok(result.families.maxrects, preset.key);
    for (const plan of Object.values(result.families)) assertValid(preset, plan, `${preset.key} ${plan.method}`);
    assert.ok(result.optimized.sheetCount <= result.baseline.sheetCount);
    assert.ok(result.bestHeuristic.sheetCount <= result.families.shelf.sheetCount);
    assert.equal(result.problem.cutMode, preset.cutMode);
  }
});

test('cutting v2: the new split rules choose a valid side and the cover QUBO honours pattern costs', () => {
  for (const split of ['maxas', 'minas']) {
    const value = cs.SPLIT_RULES[split](1000, 800, 600, 300);
    assert.equal(typeof value, 'boolean');
  }
  const problem = { demand: [2] };
  const patterns = [{ counts: [2], cost: 1 }, { counts: [2], cost: 3 }];
  const qubo = cs.buildCoverQubo(problem, patterns, { alpha: 1, lambda: 5 });
  assert.equal(qf.quboEnergy(qubo, [1, 0]), 1);
  assert.equal(qf.quboEnergy(qubo, [0, 1]), 3);
  assert.equal(qf.quboEnergy(qubo, [1, 1]), 4 + 5 * 4);
});

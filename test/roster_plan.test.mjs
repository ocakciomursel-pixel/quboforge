// SPDX-License-Identifier: Apache-2.0
// Regression: planOf() must keep the assignment list. evaluateRoster() reports
// `assignments` as a count; spreading it last used to overwrite the list with a
// number, which broke the safeguard (repairRoster iterated over a number).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as qf from '../src/index.mjs';

const ro = qf.shiftRostering;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('roster plan: baseline and optimized keep the assignment list next to assignmentCount', () => {
  const result = ro.solveRoster(ro.ROSTER_PRESETS.factory_3shift, { seed: 1, decodeTop: 2, sb: { steps: 120, nTrajectories: 4 } });
  const problem = ro.normaliseRoster(ro.ROSTER_PRESETS.factory_3shift);
  for (const name of ['baseline', 'optimized']) {
    const plan = result[name];
    assert.ok(Array.isArray(plan.assignments), `${name}.assignments must be an array`);
    assert.equal(plan.assignmentCount, plan.assignments.length);
    for (const a of plan.assignments) assert.ok(Number.isInteger(a.e) && Number.isInteger(a.d) && Number.isInteger(a.s));
    assert.deepEqual(plan.grid, ro.rosterGrid(problem, plan.assignments));
  }
  assert.equal(result.optimized.hardViolations, 0);
  assert.ok(result.optimized.cost <= result.baseline.cost);
});

test('roster plan: the safeguard path (repair of the classical roster) runs without throwing', () => {
  for (const solver of ['dsb', 'sa']) {
    const result = ro.solveRoster(ro.ROSTER_PRESETS.factory_3shift, { solver, seed: 2, safeguard: true, sb: { steps: 100, nTrajectories: 4 }, sa: { sweeps: 60, restarts: 2 } });
    assert.ok(['qubo', 'heuristic'].includes(result.optimized.source));
    assert.ok(Array.isArray(result.optimized.assignments));
  }
});

test('roster plan: JS and Python sources spread the evaluation before the list', async () => {
  const js = await readFile(path.join(ROOT, 'src', 'compilers', 'shift_rostering.mjs'), 'utf8');
  assert.match(js, /\{ method, \.\.\.evaluateRoster\(problem, assignments\), assignmentCount: assignments\.length, assignments, grid/);
  const py = await readFile(path.join(ROOT, 'python', 'quboforge', 'compilers', 'shift_rostering.py'), 'utf8');
  assert.match(py, /\*\*evaluate_roster\(problem, assignments\),\s*"assignment_count": len\(assignments\),\s*"assignments": assignments,/);
});

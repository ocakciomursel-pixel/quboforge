// SPDX-License-Identifier: Apache-2.0
// Reproducible benchmark suite.
//
//   node benchmarks/run-benchmarks.mjs            full run
//   node benchmarks/run-benchmarks.mjs --quick    smaller budgets (smoke test)
//
// Writes benchmarks/results.json, benchmarks/BENCHMARK_REPORT.md and
// web/bench-data.js (so the double-clicked file:// web lab can show the same
// tables), and refreshes the tables between the BENCH:START / BENCH:END
// markers in README.md and grant/UNITARY_FOUNDATION_APPLICATION.md. Every
// number is measured in this run: seeds are fixed, so objective values are
// reproducible; wall-clock times depend on the machine and are reported as the
// median of `repeats` runs.

import { writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as qf from '../src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const QUICK = process.argv.includes('--quick');
const REPEATS = QUICK ? 1 : 3;

function timed(fn, repeats = REPEATS) {
  // Median wall-clock of `repeats` identical (seeded, hence deterministic) runs.
  const times = [];
  let result;
  for (let r = 0; r < repeats; r++) {
    const t0 = performance.now();
    result = fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { result, ms: times[Math.floor(times.length / 2)] };
}

const round = (v, digits = 3) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(digits)));

// ------------------------------------------------------------------ Max-Cut

function benchMaxCut(n, seed) {
  const graph = qf.randomGraph(n, 0.5, seed);
  const ising = qf.maxCutToIsing(graph);
  const scale = QUICK ? 0.25 : 1;
  const solvers = [
    ['Greedy', () => qf.greedy(ising)],
    ['Simulated Annealing', () => qf.simulatedAnnealing(ising, { seed: 1, sweeps: Math.round(600 * scale), restarts: 16 })],
    ['Tabu Search', () => qf.tabuSearch(ising, { seed: 1, iterations: Math.round(60 * n * scale), restarts: 8 })],
    ['bSB', () => qf.bSB(ising, { seed: 1, steps: Math.round(1000 * scale), nTrajectories: 64 })],
    ['dSB', () => qf.dSB(ising, { seed: 1, steps: Math.round(1000 * scale), nTrajectories: 64 })],
    ['dSB (no polish)', () => qf.dSB(ising, { seed: 1, steps: Math.round(1000 * scale), nTrajectories: 64, polish: false })],
  ];
  const rows = solvers.map(([solver, fn]) => {
    const { result, ms } = timed(fn);
    const cut = qf.cutValue(graph, result.spins);
    if (Math.abs(cut + result.energy) > 1e-6) throw new Error(`${solver}: energy and cut disagree`);
    return { solver, cut, ms: round(ms, 2) };
  });
  const bestCut = Math.max(...rows.map((r) => r.cut));
  for (const row of rows) row.gapPct = round((100 * (bestCut - row.cut)) / bestCut, 3);
  return { n, edges: graph.edges.length, density: 0.5, seed, bestCut, rows };
}

// ------------------------------------------------------------- QAOA vs dSB

function benchQaoa(n, seed) {
  const graph = qf.randomRegularGraph(n, 3, seed);
  const ising = qf.maxCutToIsing(graph);
  const exact = timed(() => qf.bruteForce(ising));
  const optimumCut = -exact.result.energy;
  const rows = [];
  for (const p of [1, 2, 3]) {
    const { result, ms } = timed(() => qf.optimizeQaoa(ising, { p, seed: 1 }));
    const check = qf.validateQasm3(result.qasm);
    if (!check.ok) throw new Error(`QAOA p=${p}: emitted QASM failed validation`);
    rows.push({
      solver: `QAOA p=${p} (statevector, expected cut)`,
      cut: round(-result.expectation, 4),
      ratio: round(result.expectation / exact.result.energy, 4),
      pOptimal: round(result.pOptimal, 4),
      bestSampleCut: -result.bestSample.energy,
      gates: check.stats.gates,
      twoQubitGates: check.stats.twoQubitGates,
      depth: check.stats.depth,
      ms: round(ms, 2),
    });
  }
  const sb = timed(() => qf.dSB(ising, { seed: 1, steps: 300, nTrajectories: 32 }));
  const hits = Array.from(sb.result.trajectoryEnergies).filter((e) => Math.abs(e - exact.result.energy) < 1e-9).length;
  rows.push({
    solver: 'dSB (32 trajectories, best cut)',
    cut: -sb.result.energy,
    ratio: round(sb.result.energy / exact.result.energy, 4),
    pOptimal: round(hits / sb.result.trajectoryEnergies.length, 4),
    ms: round(sb.ms, 2),
  });
  rows.push({ solver: 'Exhaustive search (ground truth)', cut: optimumCut, ratio: 1, pOptimal: null, ms: round(exact.ms, 2) });
  return { n, edges: graph.edges.length, seed, optimumCut, rows };
}

// ------------------------------------------------------------ cutting stock

function benchCutting(key) {
  const cs = qf.cuttingStock;
  const preset = cs.CUTTING_PRESETS[key];
  const problem = cs.normaliseInput(preset);
  const rows = [];
  const add = (method, plan, ms, extra = {}) =>
    rows.push({ method, sheets: plan.sheetCount, wastePct: round(plan.wastePct, 3), valid: cs.validatePlan(problem, plan).ok, ms: round(ms, 2), ...extra });
  const ffd = timed(() => cs.makePlan(cs.packShelfFFD(problem), problem, 'ffd-shelf'));
  add('Greedy FFD shelf (classical, single pass)', ffd.result, ffd.ms);
  const options = { seed: 1, safeguard: false, randomRuns: QUICK ? 10 : 40, maxPatterns: QUICK ? 50 : 120 };
  const runs = {};
  for (const [label, solver] of [['QUBO + Simulated Annealing', 'sa'], ['QUBO + dSB', 'dsb']]) {
    runs[solver] = timed(() => cs.solveCuttingStock(preset, { ...options, solver }), QUICK ? 1 : 2);
  }
  const ref = runs.dsb.result;
  const familyLabels = {
    guillotine: 'Best guillotine free-rectangle run (BAF/BSSF/BLSF x 6 split rules)',
    staged: 'Best 2/3-stage guillotine strip run',
    maxrects: 'Best Maximal-Rectangles run (free cut mode)',
    repack: 'Best run after tail-sheet repack',
  };
  for (const [family, label] of Object.entries(familyLabels)) {
    if (ref.families[family]) add(label, ref.families[family], ref.timing.poolMs);
  }
  for (const [label, solver] of [['QUBO + Simulated Annealing', 'sa'], ['QUBO + dSB', 'dsb']]) {
    const { result, ms } = runs[solver];
    add(label, result.quboPlan, ms, {
      solverMs: round(result.qubo.solverMs, 2),
      quboVariables: result.qubo.variables,
      exactCover: result.qubo.exactCover,
      repairedParts: result.qubo.repairedParts,
    });
  }
  const final = cs.solveCuttingStock(preset, { ...options, safeguard: true, solver: 'dsb' });
  add('QuboForge final (dSB, safeguarded)', final.optimized, runs.dsb.ms, { source: final.optimized.source });
  const last = rows[rows.length - 1];
  return {
    scenario: {
      name: key,
      sheet: problem.sheet,
      kerf: problem.kerf,
      cutMode: problem.cutMode,
      parts: problem.demand.reduce((a, b) => a + b, 0),
      partTypes: problem.types.length,
      lowerBoundSheets: ref.problem.lowerBoundSheets,
    },
    rows,
    sheetsSavedVsFfd: rows[0].sheets - last.sheets,
    wasteReductionPts: round(rows[0].wastePct - last.wastePct, 3),
  };
}

// --------------------------------------------------------------------- cvrp

function benchCvrp() {
  const vr = qf.cvrp;
  const instance = vr.randomCvrpInstance({ customers: 24, vehicles: 4, seed: 2026 });
  const rows = [];
  let reference = null;
  for (const [label, solver] of [['QUBO + Simulated Annealing + 2-opt', 'sa'], ['QUBO + dSB + 2-opt', 'dsb']]) {
    const { result, ms } = timed(() => vr.solveCvrp(instance, { solver, seed: 1 }));
    reference = result;
    rows.push({
      method: label,
      distanceKm: round(result.optimized.distance, 3),
      vehicles: result.optimized.vehiclesUsed,
      improvementPct: round(result.improvementPct, 3),
      valid: result.validation.optimized.ok,
      ms: round(ms, 2),
      quboVariables: result.qubo.variables,
    });
  }
  const base = reference.baseline;
  rows.unshift(
    { method: 'Greedy Nearest Neighbour (classical)', distanceKm: round(base.distance, 3), vehicles: base.vehiclesUsed, improvementPct: 0, valid: reference.validation.baseline.ok, ms: round(base.elapsedMs, 2) },
    {
      method: 'Nearest Neighbour + 2-opt (reference)',
      distanceKm: round(reference.baseline2opt.distance, 3),
      vehicles: reference.baseline2opt.vehiclesUsed,
      improvementPct: round((100 * (base.distance - reference.baseline2opt.distance)) / base.distance, 3),
      valid: vr.validateCvrp(instance, reference.baseline2opt).ok,
      ms: null,
    },
  );
  return { scenario: { customers: 24, vehicles: 4, capacity: instance.capacity, seed: 2026, totalDemand: reference.instance.totalDemand }, rows, improvementPct: rows[rows.length - 1].improvementPct };
}

// ---------------------------------------------------------- industry packs

function benchRoster() {
  const ro = qf.shiftRostering;
  const preset = ro.ROSTER_PRESETS.factory_3shift;
  const problem = ro.normaliseRoster(preset);
  const rows = [];
  const add = (method, ev, ms) =>
    rows.push({ method, shortfall: ev.shortfall, hard: ev.hardViolations, spread: ev.loadSpread, std: round(ev.loadStd, 3), cost: round(ev.cost, 1), valid: ev.ok, ms: round(ms, 2) });
  const greedy = timed(() => ro.greedyRoster(problem));
  add('Greedy first-available roster (classical)', ro.evaluateRoster(problem, greedy.result), greedy.ms);
  const repaired = timed(() => ro.repairRoster(problem, greedy.result));
  add('Classical roster + the same repair/levelling (reference)', ro.evaluateRoster(problem, repaired.result), greedy.ms + repaired.ms);
  const steps = QUICK ? 200 : 600;
  for (const [label, solver] of [['Roster QUBO + Simulated Annealing + repair', 'sa'], ['Roster QUBO + dSB + repair', 'dsb']]) {
    const { result, ms } = timed(() => ro.solveRoster(preset, { solver, seed: 1, safeguard: false, sb: { steps, nTrajectories: 32 }, sa: { sweeps: QUICK ? 150 : 500 } }), QUICK ? 1 : 2);
    add(label, result.optimized, ms);
  }
  return {
    scenario: { e: problem.E, d: problem.D, t: problem.totalDemand, minRestHours: problem.minRest },
    columns: [
      { key: 'method', i18n: 'colMethod', label: 'Method' },
      { key: 'shortfall', i18n: 'colShortfall', label: 'Open slots', num: true, digits: 0 },
      { key: 'hard', i18n: 'colHard', label: 'Rule violations', num: true, digits: 0 },
      { key: 'spread', i18n: 'colSpread', label: 'Load spread', num: true, digits: 0 },
      { key: 'std', i18n: 'colStd', label: 'Load std.', num: true, digits: 3 },
      { key: 'cost', i18n: 'colCost', label: 'Penalty score', num: true, digits: 1 },
      { key: 'valid', i18n: 'colValid', label: 'Valid', bool: true },
      { key: 'ms', i18n: 'colMs', label: 'Time (ms)', num: true, digits: 1 },
    ],
    rows,
    bestIndex: rows.reduce((best, r, i) => (r.cost < rows[best].cost ? i : best), 0),
  };
}

function benchLoad() {
  const bp = qf.binPacking3d;
  const preset = bp.LOAD_PRESETS.container_20ft;
  const rows = [];
  const add = (method, plan, problem, ms) => {
    const v = bp.validateLoad(problem, plan);
    rows.push({ method, containers: plan.containerCount, fillPct: round(plan.fillPct, 2), intersections: v.intersections, unsupported: v.unsupported, valid: v.ok, ms: round(ms, 2) });
  };
  const problem = bp.normaliseLoad(preset);
  const base = timed(() => bp.makeLoadPlan(bp.baselineLoad(problem), problem, 'ffd'));
  add('Volume FFD, bottom-left-back, no rotation (classical)', base.result, problem, base.ms);
  const runs = {};
  for (const solver of ['sa', 'dsb']) {
    runs[solver] = timed(() => bp.solveLoad3d(preset, { solver, seed: 1, safeguard: false, randomRuns: QUICK ? 4 : 12, sb: { steps: QUICK ? 200 : 500, nTrajectories: 32 } }), QUICK ? 1 : 2);
  }
  add('Best extreme-point heuristic in the pool (reference)', runs.dsb.result.bestHeuristic, problem, runs.dsb.ms);
  add('Load QUBO + Simulated Annealing', runs.sa.result.quboPlan, problem, runs.sa.ms);
  add('Load QUBO + dSB', runs.dsb.result.quboPlan, problem, runs.dsb.ms);
  return {
    scenario: { n: runs.dsb.result.problem.boxCount, lb: runs.dsb.result.problem.lowerBoundContainers, container: problem.container },
    columns: [
      { key: 'method', i18n: 'colMethod', label: 'Method' },
      { key: 'containers', i18n: 'colContainers', label: 'Containers', num: true, digits: 0 },
      { key: 'fillPct', i18n: 'colFill', label: 'Fill (%)', num: true, digits: 2 },
      { key: 'intersections', i18n: 'colIntersections', label: '3D intersections', num: true, digits: 0 },
      { key: 'unsupported', i18n: 'colUnsupported', label: 'Unsupported', num: true, digits: 0 },
      { key: 'valid', i18n: 'colValid', label: 'Valid', bool: true },
      { key: 'ms', i18n: 'colMs', label: 'Time (ms)', num: true, digits: 1 },
    ],
    rows,
    bestIndex: rows.reduce((best, r, i) => (r.containers < rows[best].containers ? i : best), 0),
  };
}

function benchEnergy() {
  const en = qf.energyArbitrage;
  const preset = en.ENERGY_PRESETS.factory_ges;
  const problem = en.normaliseEnergy(preset);
  const rows = [];
  let baseCost = null;
  const add = (method, plan, ms) => {
    const v = en.validateEnergy(problem, plan.schedule);
    if (baseCost === null) baseCost = plan.cost;
    rows.push({ method, cost: round(plan.cost, 2), savingPct: round((100 * (baseCost - plan.cost)) / Math.abs(baseCost), 3), peakKw: round(plan.peakKw, 1), selfPct: round(plan.selfConsumptionPct, 2), valid: v.ok, ms: round(ms, 2) });
  };
  const base = timed(() => en.baselineEnergy(problem));
  add('Earliest start + rule-based battery (classical)', { schedule: base.result, ...en.simulateEnergy(problem, base.result) }, base.ms);
  const ls = timed(() => en.localSearchEnergy(problem, base.result));
  add('Classical + exact-cost local search (reference)', { schedule: ls.result.schedule, ...en.simulateEnergy(problem, ls.result.schedule) }, base.ms + ls.ms);
  const sb = { steps: QUICK ? 200 : 600, nTrajectories: 32 };
  const raw = timed(() => en.solveEnergy(preset, { seed: 1, safeguard: false, localSearch: false, sb }), 1);
  add('Energy QUBO + dSB, decoded (no local search)', raw.result.optimized, raw.ms);
  for (const [label, solver] of [['Energy QUBO + Simulated Annealing + local search', 'sa'], ['Energy QUBO + dSB + local search', 'dsb']]) {
    const { result, ms } = timed(() => en.solveEnergy(preset, { solver, seed: 1, safeguard: false, sb, sa: { sweeps: QUICK ? 150 : 500 } }), QUICK ? 1 : 2);
    add(label, result.optimized, ms);
  }
  return {
    scenario: { pv: preset.pvPeakKw, cap: preset.battery.capacity, pow: preset.battery.power, j: preset.jobs.length, tariff: preset.tariff, exportPrice: preset.exportPrice },
    columns: [
      { key: 'method', i18n: 'colMethod', label: 'Method' },
      { key: 'cost', i18n: 'colDailyCost', label: 'Daily cost (TRY)', num: true, digits: 2 },
      { key: 'savingPct', i18n: 'colSavingPct', label: 'Saving (%)', num: true, digits: 2 },
      { key: 'peakKw', i18n: 'colPeak', label: 'Peak (kW)', num: true, digits: 1 },
      { key: 'selfPct', i18n: 'colSelf', label: 'Self-consumption (%)', num: true, digits: 2 },
      { key: 'valid', i18n: 'colValid', label: 'Valid', bool: true },
      { key: 'ms', i18n: 'colMs', label: 'Time (ms)', num: true, digits: 1 },
    ],
    rows,
    bestIndex: rows.reduce((best, r, i) => (r.cost < rows[best].cost ? i : best), 0),
  };
}

function benchZne() {
  const n = 6;
  const graph = qf.randomRegularGraph(n, 3, 3);
  const noise = { p1: 0.001, p2: 0.01, readout: 0 };
  const { result, ms } = timed(() => qf.noise.zneQaoa(qf.maxCutToIsing(graph), { p: 1, seed: 3, ...noise }), 1);
  const ideal = -result.ideal;
  const row = (method, cut) => ({ method, expectedCut: round(cut, 5), absError: round(Math.abs(cut - ideal), 5) });
  const rows = result.noisy.map((r) => row(`Noisy, scale factor ${r.scale} (${r.gates} gates)`, -r.expectation));
  rows.push(row('ZNE, Richardson (1, 3, 5)', -result.zne.richardson));
  rows.push(row('ZNE, linear least squares', -result.zne.linear));
  rows.push(row('Ideal, noise-free (reference)', ideal));
  return {
    scenario: { n, p: 1, p2: 100 * noise.p2, p1: 100 * noise.p1, edges: graph.edges.length, ms: round(ms, 1) },
    columns: [
      { key: 'method', i18n: 'colMethod', label: 'Method' },
      { key: 'expectedCut', i18n: 'colExpCut', label: 'Expected cut', num: true, digits: 4 },
      { key: 'absError', i18n: 'colAbsError', label: 'Absolute error', num: true, digits: 4 },
    ],
    rows,
    bestIndex: 3,
    errorReduction: round(result.errors.unmitigated / Math.max(1e-15, result.errors.richardson), 2),
  };
}

// ------------------------------------------------------------------ reports

function mdTable(headers, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}

const show = (v, digits) => (v === null || v === undefined ? '-' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'number' && digits !== undefined ? v.toFixed(digits) : String(v));

function genericTable(block) {
  return mdTable(block.columns.map((c) => c.label), block.rows.map((r) => block.columns.map((c) => show(r[c.key], c.num ? c.digits : undefined))));
}

function summaryMarkdown(R) {
  const out = [];
  out.push(`Measured on ${R.meta.generatedAt} with Node ${R.meta.node} on ${R.meta.platform} ${R.meta.arch} (${R.meta.cpu}, ${R.meta.cores} logical cores). Times are medians of up to ${R.meta.repeats} run(s); objective values are seeded and reproducible.${R.meta.quick ? ' Quick mode: reduced budgets.' : ''}`);
  for (const block of R.maxcut) {
    out.push('', `**Max-Cut, N = ${block.n}** (G(n, 0.5), ${block.edges} edges, seed ${block.seed})`, '');
    out.push(mdTable(['Solver', 'Cut', 'Gap to best (%)', 'Time (ms)'], block.rows.map((r) => [r.solver, r.cut, show(r.gapPct, 3), show(r.ms, 2)])));
  }
  for (const block of R.qaoa) {
    out.push('', `**QAOA vs dSB, N = ${block.n}** (3-regular Max-Cut, ${block.edges} edges, seed ${block.seed}, optimal cut ${block.optimumCut})`, '');
    out.push(mdTable(['Solver', 'Cut', 'Ratio to optimum', 'P(optimum)', 'Gates', 'Time (ms)'], block.rows.map((r) => [r.solver, show(r.cut), show(r.ratio, 4), show(r.pOptimal, 4), show(r.gates), show(r.ms, 2)])));
  }
  for (const c of R.cutting) {
    const s = c.scenario;
    out.push('', `**Sheet cutting, ${s.name}**: ${s.parts} parts (${s.partTypes} types) on ${s.sheet.w} x ${s.sheet.h} mm sheets, kerf ${s.kerf} mm, cut mode ${s.cutMode}, area lower bound ${s.lowerBoundSheets} sheets`, '');
    out.push(mdTable(['Method', 'Sheets', 'Waste (%)', 'Valid plan', 'Time (ms)'], c.rows.map((r) => [r.method, r.sheets, show(r.wastePct, 2), show(r.valid), show(r.ms, 2)])));
  }
  const v = R.cvrp;
  out.push('', `**Fleet routing**: ${v.scenario.customers} deliveries, ${v.scenario.vehicles} vehicles, capacity ${v.scenario.capacity}, seed ${v.scenario.seed}`, '');
  out.push(mdTable(['Method', 'Distance (km)', 'Vehicles', 'Versus Nearest Neighbour (%)', 'Valid plan', 'Time (ms)'], v.rows.map((r) => [r.method, show(r.distanceKm, 2), r.vehicles, show(r.improvementPct, 2), show(r.valid), show(r.ms, 2)])));
  out.push('', `**Shift rostering**: ${R.roster.scenario.e} employees, ${R.roster.scenario.d} days, 3 shifts, ${R.roster.scenario.t} shift slots, minimum rest ${R.roster.scenario.minRestHours} h`, '');
  out.push(genericTable(R.roster));
  out.push('', `**3D container loading**: ${R.load3d.scenario.n} boxes into ${R.load3d.scenario.container.l} x ${R.load3d.scenario.container.w} x ${R.load3d.scenario.container.h} mm containers, lower bound ${R.load3d.scenario.lb}`, '');
  out.push(genericTable(R.load3d));
  out.push('', `**Energy arbitrage**: ${R.energy.scenario.pv} kWp PV, ${R.energy.scenario.cap} kWh / ${R.energy.scenario.pow} kW battery, ${R.energy.scenario.j} shiftable batches, 24 hourly slots, tariff and export prices are scenario assumptions`, '');
  out.push(genericTable(R.energy));
  out.push('', `**Noisy QAOA and zero-noise extrapolation**: ${R.zne.scenario.n} qubits, p = 1, depolarizing 1-qubit ${R.zne.scenario.p1} %, 2-qubit ${R.zne.scenario.p2} %, exact density matrix; error reduction ${R.zne.errorReduction}x`, '');
  out.push(genericTable(R.zne));
  return out.join('\n');
}

async function patchMarkers(file, body) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return false;
  }
  const start = '<!-- BENCH:START -->';
  const end = '<!-- BENCH:END -->';
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a < 0 || b < a) return false;
  await writeFile(file, `${text.slice(0, a + start.length)}\n${body}\n${text.slice(b)}`, 'utf8');
  return true;
}

// --------------------------------------------------------------------- main

async function main() {
  const started = performance.now();
  const log = (msg) => console.log(`[bench] ${msg}`);
  log(`quboforge ${qf.VERSION}${QUICK ? ' (quick mode)' : ''}`);
  const results = {
    meta: {
      generatedAt: new Date().toISOString(),
      quboforge: qf.VERSION,
      node: process.versions.node,
      platform: os.platform(),
      arch: os.arch(),
      cpu: (os.cpus()[0] && os.cpus()[0].model.trim()) || 'unknown',
      cores: os.cpus().length,
      repeats: REPEATS,
      quick: QUICK,
      command: `node benchmarks/run-benchmarks.mjs${QUICK ? ' --quick' : ''}`,
    },
    maxcut: [],
    qaoa: [],
    cutting: [],
    cvrp: null,
    roster: null,
    load3d: null,
    energy: null,
    zne: null,
  };
  for (const [n, seed] of [[60, 1060], [120, 1120]]) {
    log(`Max-Cut N=${n}`);
    results.maxcut.push(benchMaxCut(n, seed));
  }
  for (const [n, seed] of [[10, 510], [12, 512]]) {
    log(`QAOA vs dSB N=${n}`);
    results.qaoa.push(benchQaoa(n, seed));
  }
  for (const key of Object.keys(qf.cuttingStock.CUTTING_PRESETS)) {
    log(`sheet cutting: ${key}`);
    results.cutting.push(benchCutting(key));
  }
  log('fleet routing (24 deliveries, 4 vehicles)');
  results.cvrp = benchCvrp();
  log('shift rostering (14 employees, 7 days)');
  results.roster = benchRoster();
  log('3D container loading');
  results.load3d = benchLoad();
  log('energy arbitrage (24 h)');
  results.energy = benchEnergy();
  log('noisy QAOA + ZNE');
  results.zne = benchZne();
  results.meta.totalSeconds = round((performance.now() - started) / 1000, 2);

  const summary = summaryMarkdown(results);
  const json = JSON.stringify(results, null, 2);
  await writeFile(path.join(HERE, 'results.json'), json + '\n', 'utf8');
  await writeFile(
    path.join(ROOT, 'web', 'bench-data.js'),
    `/* SPDX-License-Identifier: Apache-2.0 */\n/* Generated by ${results.meta.command} on ${results.meta.generatedAt}. Do not edit by hand. */\nwindow.QUBOFORGE_BENCH = ${json};\n`,
    'utf8',
  );
  const report = [
    '# quboforge benchmark report',
    '',
    'Generated by `node benchmarks/run-benchmarks.mjs`. Do not edit by hand: rerun the command instead.',
    '',
    summary,
    '',
    '## How to read this',
    '',
    '- Max-Cut tables compare solvers on the same seeded graph; "gap" is relative to the best cut found by any solver in the table, not to a proven optimum.',
    '- In the QAOA tables the QAOA rows report the exact expected cut of the optimised circuit (statevector simulation, no noise); "P(optimum)" is the probability of measuring an optimal bitstring. For dSB the same column is the fraction of trajectories that ended in an optimal state.',
    '- Sheet-cutting rows marked "QUBO" are decoded directly from the solver output with the safeguard disabled, so they show what the QUBO approach achieves on its own. The best run of each placement family is listed with the time of the whole pattern-pool construction. The final row is what the product returns.',
    '- Routing improvement is relative to plain Nearest Neighbour; Nearest Neighbour + 2-opt is listed so the contribution of the clustering step can be separated from that of 2-opt.',
    '- Rostering, 3D loading and energy rows marked "QUBO" run with the safeguard disabled. Each table also lists a reference that applies the same repair or local search to the classical plan, so the contribution of the QUBO step is visible on its own.',
    '- The ZNE table is exact (density matrix, no shot noise). Readout error is set to zero here because folding does not scale it.',
    '',
  ].join('\n');
  await writeFile(path.join(HERE, 'BENCHMARK_REPORT.md'), report, 'utf8');
  const patched = [];
  for (const rel of ['README.md', path.join('grant', 'UNITARY_FOUNDATION_APPLICATION.md')]) {
    if (await patchMarkers(path.join(ROOT, rel), summary)) patched.push(rel);
  }
  log(`wrote benchmarks/results.json, benchmarks/BENCHMARK_REPORT.md and web/bench-data.js in ${results.meta.totalSeconds} s`);
  if (patched.length) log(`refreshed benchmark tables in: ${patched.join(', ')}`);
  console.log('\n' + summary + '\n');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

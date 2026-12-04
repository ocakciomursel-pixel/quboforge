// SPDX-License-Identifier: Apache-2.0
// Heavy compute tasks of the JSON API. They run inside the worker_threads pool
// (server/worker.mjs) so that a long solve never blocks the HTTP event loop; the
// same functions run inline when the pool is disabled (QUBOFORGE_WORKERS=0).
// Every task validates and clamps its input before allocating any matrix.

import * as qf from '../src/index.mjs';

export const MAX_VARIABLES = 2000;
export const MAX_ROUTE_POINTS = 40;

export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

/** JSON.stringify cannot handle typed arrays as arrays; convert them. */
export function plain(value) {
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = plain(v);
    return out;
  }
  return value;
}

/** Sizes are checked before any matrix is allocated. */
export function modelFromBody(body) {
  if (body.graph && typeof body.graph === 'object') {
    const n = Number(body.graph.n);
    const edges = body.graph.edges;
    if (!Number.isInteger(n) || n < 1 || n > MAX_VARIABLES) fail(`graph.n must be an integer in 1..${MAX_VARIABLES}`);
    if (!Array.isArray(edges)) fail('graph.edges must be an array of [i, j, w]');
    const clean = edges.map((e) => {
      const w = Array.isArray(e) && e.length > 2 ? Number(e[2]) : 1;
      if (!Array.isArray(e) || !Number.isInteger(e[0]) || !Number.isInteger(e[1]) || e[0] < 0 || e[1] < 0 || e[0] >= n || e[1] >= n || !Number.isFinite(w)) {
        fail('graph.edges contains a malformed or out-of-range edge');
      }
      return [e[0], e[1], w];
    });
    return qf.maxCutToIsing({ n, edges: clean });
  }
  if (body.qubo && typeof body.qubo === 'object') {
    if (body.n !== undefined && body.n !== null && (!Number.isInteger(body.n) || body.n < 1 || body.n > MAX_VARIABLES)) {
      fail(`n must be an integer in 1..${MAX_VARIABLES}`);
    }
    const pairs = Array.isArray(body.qubo)
      ? body.qubo
      : Object.keys(body.qubo).map((key) => key.replace(/[()\s]/g, '').split(',').map(Number));
    for (const pair of pairs) {
      if (!Array.isArray(pair) || !(pair[0] >= 0 && pair[0] < MAX_VARIABLES) || !(pair[1] >= 0 && pair[1] < MAX_VARIABLES)) {
        fail(`QUBO indices must lie in 0..${MAX_VARIABLES - 1}`);
      }
    }
    return qf.quboFromDict(body.qubo, body.n ?? null, Number(body.offset) || 0);
  }
  return fail('expected "qubo" (dictionary) or "graph" ({ n, edges })');
}

/** Whitelist and clamp solver options so one request cannot stall a worker for long. */
export function safeOptions(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  const int = (key, lo, hi) => {
    if (o[key] === undefined) return;
    const v = Math.floor(Number(o[key]));
    out[key] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
  };
  int('seed', 1, 2147483647);
  int('steps', 1, 5000);
  int('nTrajectories', 1, 256);
  int('sweeps', 1, 5000);
  int('restarts', 1, 64);
  int('iterations', 1, 200000);
  int('p', 1, 3);
  int('shots', 1, 100000);
  int('randomRuns', 0, 80);
  int('maxPatterns', 10, 200);
  int('decodeTop', 1, 32);
  for (const key of ['solver', 'schedule', 'capacityMode', 'optimizeBy', 'trafficProfile']) if (typeof o[key] === 'string') out[key] = o[key];
  // Unit costs of the CVRP 'cost' objective (TL per km, TL per minute).
  for (const key of ['fuelCostPerKm', 'driverCostPerMin']) if (Number.isFinite(o[key]) && o[key] >= 0) out[key] = Math.min(10000, o[key]);
  for (const key of ['polish', 'safeguard']) if (typeof o[key] === 'boolean') out[key] = o[key];
  for (const key of ['lambda', 'alpha', 'dt', 'a0']) if (Number.isFinite(o[key]) && o[key] > 0) out[key] = o[key];
  for (const key of ['sb', 'sa', 'tabu']) if (o[key] && typeof o[key] === 'object') out[key] = safeOptions(o[key]);
  return out;
}

export const TASKS = {
  solve: (body) => {
    const model = modelFromBody(body);
    const result = qf.solve(model, { ...safeOptions(body.options), solver: String(body.solver || 'dsb') });
    return {
      solver: result.solver,
      energy: result.energy,
      x: result.x,
      spins: result.spins,
      elapsedMs: result.elapsedMs,
      params: result.params ?? null,
    };
  },
  qaoa: (body) => {
    const model = modelFromBody(body);
    const p = Math.min(3, Math.max(1, Math.floor(body.p ?? 1)));
    if (model.n > qf.MAX_STATEVECTOR_QUBITS) fail(`QAOA statevector simulation is limited to ${qf.MAX_STATEVECTOR_QUBITS} qubits`);
    const q = qf.optimizeQaoa(model, { p, seed: Math.max(1, Math.floor(Number(body.seed)) || 1) });
    return {
      p: q.p,
      numQubits: q.numQubits,
      gammas: q.gammas,
      betas: q.betas,
      expectation: q.expectation,
      groundEnergy: q.groundEnergy,
      approxRatio: q.approxRatio,
      pOptimal: q.pOptimal,
      bestSample: q.bestSample,
      qasm: q.qasm,
      elapsedMs: q.elapsedMs,
    };
  },
  'cutting-stock': (body) => {
    if (!body.sheet || !Array.isArray(body.parts)) fail('expected { sheet: { w, h }, kerf, parts: [...] }');
    const total = body.parts.reduce((a, p) => a + Math.max(0, Math.floor(Number(p && p.qty) || 0)), 0);
    if (body.parts.length > 100 || total > 1000) fail('the demo API accepts at most 100 part types and 1000 parts');
    return qf.cuttingStock.solveCuttingStock(body, safeOptions(body.options));
  },
  cvrp: (body) => {
    if (!body.depot || !Array.isArray(body.customers)) fail('expected { depot, customers, vehicles, capacity }');
    const vehicles = Math.floor(Number(body.vehicles));
    if (!(vehicles >= 1) || body.customers.length * vehicles > 1500) {
      fail('the demo API accepts at most customers x vehicles = 1500 assignment variables');
    }
    if (body.customers.length > 200) fail('the demo API accepts at most 200 customers');
    for (const key of ['distanceMatrix', 'durationMatrix', 'staticDurationMatrix']) {
      if (body[key] !== undefined && body[key] !== null && (!Array.isArray(body[key]) || body[key].length !== body.customers.length + 1)) {
        fail(`${key} must be a (customers + 1) x (customers + 1) matrix`);
      }
    }
    return qf.cvrp.solveCvrp(body, safeOptions(body.options));
  },
  roster: (body) => {
    if (!Array.isArray(body.demand) || !Array.isArray(body.employees)) fail('expected { demand: [[...]], employees: [...] }');
    if (body.employees.length > 60 || body.demand.length > 31) fail('the demo API accepts at most 60 employees and 31 days');
    return qf.shiftRostering.solveRoster(body, safeOptions(body.options));
  },
  'load-3d': (body) => {
    if (!body.container || !Array.isArray(body.boxes)) fail('expected { container: { l, w, h, maxWeight }, boxes: [...] }');
    const total = body.boxes.reduce((a, b) => a + Math.max(0, Math.floor(Number(b && b.qty) || 0)), 0);
    if (body.boxes.length > 30 || total > 300) fail('the demo API accepts at most 30 box types and 300 boxes');
    return qf.binPacking3d.solveLoad3d(body, safeOptions(body.options));
  },
  energy: (body) => {
    if (!Array.isArray(body.pv) || !Array.isArray(body.baseLoad)) fail('expected { pv: [...], baseLoad: [...], battery, jobs }');
    if (body.pv.length > 96 || (Array.isArray(body.jobs) && body.jobs.length > 30)) fail('the demo API accepts at most 96 slots and 30 batches');
    return qf.energyArbitrage.solveEnergy(body, safeOptions(body.options));
  },
  zne: (body) => {
    const model = modelFromBody(body);
    if (model.n > qf.noise.MAX_DENSITY_QUBITS) fail(`ZNE density-matrix simulation is limited to ${qf.noise.MAX_DENSITY_QUBITS} qubits`);
    const rate = (v, d, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(0, Number(v))) : d);
    const scales = Array.isArray(body.scales) ? body.scales.map(Number).filter((s) => Number.isInteger(s) && s >= 1 && s <= 9 && s % 2 === 1) : [1, 3, 5];
    if (new Set(scales).size !== scales.length || scales.length < 2) fail('scales must be at least two distinct odd integers in 1..9');
    const z = qf.noise.zneQaoa(model, {
      p: Math.min(2, Math.max(1, Math.floor(Number(body.p) || 1))),
      seed: Math.max(1, Math.floor(Number(body.seed)) || 1),
      p1: rate(body.p1, 0.001, 0.2),
      p2: rate(body.p2, 0.01, 0.3),
      readout: rate(body.readout, 0, 0.2),
      scales,
    });
    return { ...z, qasm: z.qasm };
  },
  // Test hook for the pool: busy-waits for `ms` milliseconds (capped), then echoes.
  sleep: (body) => {
    const ms = Math.min(5000, Math.max(0, Number(body.ms) || 0));
    const until = Date.now() + ms;
    while (Date.now() < until) {
      /* burn CPU on purpose: this is what a heavy solve does to an event loop */
    }
    return { slept: ms, threadId: body.threadId ?? null };
  },
};

/** Run one task by name and return a structured-clone / JSON friendly result. */
export function runTask(name, body) {
  const task = TASKS[name];
  if (!task) fail(`unknown task "${name}"`, 404);
  return plain(task(body && typeof body === 'object' ? body : {}));
}

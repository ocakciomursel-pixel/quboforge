// SPDX-License-Identifier: Apache-2.0
// v0.2.0 HTTP endpoints and static assets (version checks follow src/index.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../server.mjs';
import * as qf from '../src/index.mjs';

async function withServer(fn) {
  const { server, url } = await start(0, '127.0.0.1');
  try {
    await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('server: serves the classic bundle and benchmark script; health lists the industrial and lattice compilers', async () => {
  await withServer(async (url) => {
    for (const file of ['quboforge.bundle.js', 'bench-data.js', 'i18n.js', 'app.js']) {
      const res = await fetch(`${url}/${file}`);
      assert.equal(res.status, 200, file);
      assert.match(res.headers.get('content-type'), /javascript/);
    }
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.version, qf.VERSION);
    assert.match(health.version, /^5\.\d+\.\d+$/);
    assert.deepEqual(health.compilers, qf.COMPILERS);
    assert.deepEqual(health.compilers, ['cutting_stock', 'cvrp', 'shift_rostering', 'bin_packing_3d', 'energy_arbitrage', 'lattice_svp']);
  });
});

test('server v2: roster, 3D loading and energy endpoints return validated plans', async () => {
  await withServer(async (url) => {
    const roster = await post(`${url}/api/roster`, {
      demand: [[2, 1, 1], [2, 1, 1], [1, 1, 1]],
      employees: [{ id: 'a' }, { id: 'b' }, { id: 'c', avoid: ['N'] }, { id: 'd' }, { id: 'e' }, { id: 'f' }],
      options: { sb: { steps: 120, nTrajectories: 4 } },
    });
    assert.equal(roster.status, 200);
    const r = await roster.json();
    assert.equal(r.optimized.hardViolations, 0);
    assert.equal(r.validation.optimized.ok, true);

    const load = await post(`${url}/api/load-3d`, {
      container: { l: 2400, w: 1200, h: 1200, maxWeight: 2000 },
      boxes: [
        { id: 'A', l: 600, w: 400, h: 400, weight: 20, qty: 12, rotate: 'all' },
        { id: 'B', l: 800, w: 600, h: 500, weight: 35, qty: 6, rotate: 'upright' },
      ],
      options: { randomRuns: 2, sb: { steps: 120, nTrajectories: 6 } },
    });
    assert.equal(load.status, 200);
    const l = await load.json();
    assert.equal(l.validation.optimized.intersections, 0);
    assert.equal(l.validation.optimized.ok, true);

    const energy = await post(`${url}/api/energy`, {
      pv: [0, 50, 120, 80, 0, 0],
      baseLoad: [40, 40, 60, 60, 50, 40],
      exportPrice: 1.5,
      battery: { capacity: 100, power: 30, efficiency: 0.9, initial: 20, min: 10 },
      jobs: [{ id: 'x', duration: 2, power: 50, earliest: 0, latest: 6 }],
      options: { sb: { steps: 120, nTrajectories: 6 } },
    });
    assert.equal(energy.status, 200);
    const e = await energy.json();
    assert.equal(e.validation.optimized.ok, true);
    assert.ok(e.optimized.cost <= e.baseline.cost + 1e-9);

    const bad = await post(`${url}/api/roster`, { demand: 'x' });
    assert.equal(bad.status, 400);
  });
});

test('server v2: POST /api/zne extrapolates and rejects bad scale factors', async () => {
  await withServer(async (url) => {
    const graph = qf.randomRegularGraph(4, 3, 1);
    const ok = await post(`${url}/api/zne`, { graph, p: 1, p2: 0.02, scales: [1, 3, 5] });
    assert.equal(ok.status, 200);
    const z = await ok.json();
    assert.equal(z.noisy.length, 3);
    assert.ok(Number.isFinite(z.zne.richardson));
    assert.ok(z.errors.richardson < z.errors.unmitigated);
    const bad = await post(`${url}/api/zne`, { graph, scales: [1, 2] });
    assert.equal(bad.status, 400);
    const big = await post(`${url}/api/zne`, { graph: qf.randomRegularGraph(10, 3, 1) });
    assert.equal(big.status, 400);
  });
});

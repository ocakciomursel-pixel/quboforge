// SPDX-License-Identifier: Apache-2.0
// v0.3.0 server hardening: node:worker_threads solver pool, request timeouts and
// the per-IP rate limit (429 + Retry-After).
import test from 'node:test';
import assert from 'node:assert/strict';
import { SolverPool } from '../server/pool.mjs';
import { runTask, TASKS } from '../server/tasks.mjs';
import { start, COMPUTE_ROUTES, RateLimiter } from '../server.mjs';
import * as qf from '../src/index.mjs';

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('pool: heavy jobs run on worker threads and leave the event loop responsive', async () => {
  const pool = new SolverPool({ size: 2, timeoutMs: 20000 });
  try {
    await pool.run('sleep', { ms: 1 }); // warm up the first worker
    const t0 = Date.now();
    let tickAt = 0;
    const ticker = new Promise((resolve) => setTimeout(() => resolve((tickAt = Date.now() - t0)), 20));
    const jobs = Promise.all([pool.run('sleep', { ms: 600 }), pool.run('sleep', { ms: 600 })]);
    await ticker;
    assert.ok(tickAt < 400, `a 20 ms timer fired after ${tickAt} ms while two solvers were busy`);
    const out = await jobs;
    const elapsed = Date.now() - t0;
    assert.deepEqual(out.map((r) => r.slept), [600, 600]);
    assert.ok(elapsed < 1150, `two 600 ms jobs in parallel took ${elapsed} ms`);
    const stats = pool.stats();
    assert.equal(stats.size, 2);
    assert.equal(stats.workers, 2);
    assert.equal(stats.completed, 3);
  } finally {
    await pool.close();
  }
});

test('pool: results match the inline computation; errors keep their HTTP status', async () => {
  const pool = new SolverPool({ size: 1, timeoutMs: 20000 });
  try {
    const instance = qf.cvrp.randomCvrpInstance({ customers: 10, vehicles: 2, seed: 4 });
    const body = { ...instance, options: { sb: { steps: 120, nTrajectories: 6 } } };
    const viaPool = await pool.run('cvrp', body);
    const inline = runTask('cvrp', body);
    assert.equal(viaPool.optimized.distance, inline.optimized.distance);
    assert.ok(Array.isArray(viaPool.optimized.routes[0].indices), 'typed arrays arrive as plain arrays');
    await assert.rejects(pool.run('cvrp', {}), (err) => err.status === 400);
    await assert.rejects(pool.run('nope', {}), (err) => err.status === 404);
    assert.equal((await pool.run('sleep', { ms: 1 })).slept, 1, 'the worker survives task errors');
  } finally {
    await pool.close();
  }
  await assert.rejects(pool.run('sleep', { ms: 1 }), (err) => err.status === 503, 'a closed pool refuses work');
});

test('pool: a job over the time limit is stopped with 503 and the pool recovers', async () => {
  const pool = new SolverPool({ size: 1, timeoutMs: 300 });
  try {
    const t0 = Date.now();
    await assert.rejects(pool.run('sleep', { ms: 4000 }), (err) => err.status === 503 && /timed out/.test(err.message));
    assert.ok(Date.now() - t0 < 2500, 'the timeout answers long before the job would have finished');
    assert.equal(pool.stats().timeouts, 1);
    assert.equal((await pool.run('sleep', { ms: 5 })).slept, 5, 'a fresh worker takes the next job');
  } finally {
    await pool.close();
  }
});

test('pool: size 0 runs inline (no threads)', async () => {
  const pool = new SolverPool({ size: 0 });
  assert.equal(pool.inline, true);
  const out = await pool.run('solve', { graph: qf.randomRegularGraph(8, 3, 3), solver: 'bruteforce' });
  assert.equal(out.x.length, 8);
  await pool.close();
});

test('server: the eight compute routes go through the pool; health reports it', async () => {
  assert.deepEqual(Object.values(COMPUTE_ROUTES).sort(), ['cutting-stock', 'cvrp', 'energy', 'load-3d', 'qaoa', 'roster', 'solve', 'zne']);
  for (const task of Object.values(COMPUTE_ROUTES)) assert.equal(typeof TASKS[task], 'function', task);
  const { server, url } = await start(0, '127.0.0.1', { workers: 2 });
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.pool.size, 2);
    assert.equal(health.pool.inline, false);
    const graph = qf.randomRegularGraph(8, 3, 3);
    const solved = await (await post(`${url}/api/solve`, { graph, solver: 'dsb', options: { seed: 1, steps: 150, nTrajectories: 8 } })).json();
    assert.equal(solved.x.length, 8);
    assert.ok(server.quboforge.pool.stats().completed >= 1);
    assert.ok(server.quboforge.pool.stats().spawned >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('server: per-IP rate limit answers 429 with Retry-After and keeps buckets separate', async () => {
  const { server, url } = await start(0, '127.0.0.1', { workers: 0, rateLimit: { compute: 2, maps: 1 } });
  try {
    const graph = qf.randomRegularGraph(6, 3, 1);
    const body = { graph, solver: 'bruteforce' };
    const a = await post(`${url}/api/solve`, body);
    const b = await post(`${url}/api/solve`, body);
    const c = await post(`${url}/api/solve`, body);
    assert.deepEqual([a.status, b.status, c.status], [200, 200, 429]);
    assert.equal(a.headers.get('x-ratelimit-limit'), '2');
    assert.equal(b.headers.get('x-ratelimit-remaining'), '0');
    assert.ok(Number(c.headers.get('retry-after')) >= 1);
    const err = await c.json();
    assert.equal(err.bucket, 'compute');
    assert.equal((await fetch(`${url}/api/health`)).status, 200, 'other routes are not affected');
    assert.equal((await fetch(`${url}/`)).status, 200, 'static pages are not rate limited');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const limiter = new RateLimiter({ x: 1 }, 50);
  assert.equal(limiter.check('ip', 'x').ok, true);
  assert.equal(limiter.check('ip', 'x').ok, false);
  assert.equal(limiter.check('other-ip', 'x').ok, true);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(limiter.check('ip', 'x').ok, true, 'the window resets');
  limiter.close();
});

// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../server.mjs';
import * as qf from '../src/index.mjs';
import { I18N } from '../web/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('server: serves the home page, the shared ES modules and the health endpoint', async () => {
  await withServer(async (url) => {
    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /QuboForge/);

    const module = await fetch(`${url}/src/index.mjs`);
    assert.equal(module.status, 200);
    assert.match(module.headers.get('content-type'), /javascript/);

    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.version, qf.VERSION);

    const bench = await (await fetch(`${url}/api/benchmarks`)).json();
    assert.equal(typeof bench.available, 'boolean');
  });
});

test('server: rejects path traversal, unknown routes, bad JSON and wrong methods', async () => {
  await withServer(async (url) => {
    assert.notEqual((await fetch(`${url}/src/..%2Fserver.mjs`)).status, 200);
    assert.notEqual((await fetch(`${url}/..%2Fpackage.json`)).status, 200);
    assert.equal((await fetch(`${url}/missing.html`)).status, 404);
    assert.equal((await fetch(`${url}/api/nope`)).status, 404);
    assert.equal((await fetch(`${url}/index.html`, { method: 'DELETE' })).status, 405);
    const bad = await fetch(`${url}/api/solve`, { method: 'POST', body: '{not json' });
    assert.equal(bad.status, 400);
    const empty = await post(`${url}/api/solve`, {});
    assert.equal(empty.status, 400);
  });
});

test('server: POST /api/solve and /api/qaoa return consistent energies', async () => {
  await withServer(async (url) => {
    const graph = qf.randomRegularGraph(8, 3, 3);
    const optimum = qf.bruteForce(qf.maxCutToIsing(graph)).energy;
    const solved = await (await post(`${url}/api/solve`, { graph, solver: 'dsb', options: { seed: 1, nTrajectories: 32, steps: 200 } })).json();
    assert.equal(solved.x.length, 8);
    assert.ok(Math.abs(solved.energy - optimum) < 1e-9);

    const qubo = qf.quboToDict(qf.isingToQubo(qf.maxCutToIsing(graph)));
    const viaDict = await (await post(`${url}/api/solve`, { qubo, n: 8, solver: 'bruteforce' })).json();
    // A Max-Cut QUBO has zero offset (x = 0 cuts nothing), so the dictionary alone is exact.
    assert.ok(Math.abs(viaDict.energy - optimum) < 1e-9);

    const qaoa = await (await post(`${url}/api/qaoa`, { graph, p: 1 })).json();
    assert.equal(qaoa.numQubits, 8);
    assert.ok(qf.validateQasm3(qaoa.qasm).ok);
    assert.ok(qaoa.expectation >= qaoa.groundEnergy - 1e-9);
  });
});

test('server: POST /api/cutting-stock and /api/cvrp return validated plans', async () => {
  await withServer(async (url) => {
    const cutting = await (
      await post(`${url}/api/cutting-stock`, {
        sheet: { w: 1000, h: 800 },
        kerf: 3,
        parts: [
          { id: 'A', w: 480, h: 390, qty: 5 },
          { id: 'B', w: 300, h: 200, qty: 6 },
        ],
        options: { randomRuns: 6, maxPatterns: 30, sb: { steps: 150, nTrajectories: 8 } },
      })
    ).json();
    assert.equal(cutting.validation.optimized.ok, true);
    assert.equal(cutting.problem.partCount, 11);
    assert.ok(Array.isArray(cutting.optimized.sheets[0].placements));

    const instance = qf.cvrp.randomCvrpInstance({ customers: 10, vehicles: 2, seed: 4 });
    const routing = await (await post(`${url}/api/cvrp`, { ...instance, options: { sb: { steps: 150, nTrajectories: 8 } } })).json();
    assert.equal(routing.validation.optimized.ok, true);
    assert.equal(routing.optimized.routes.reduce((a, r) => a + r.indices.length, 0), 10);

    const bad = await post(`${url}/api/cutting-stock`, { sheet: { w: 10, h: 10 }, parts: [{ id: 'X', w: 50, h: 50, qty: 1 }] });
    assert.equal(bad.status, 400);
  });
});

test('web: TR and EN dictionaries have identical keys and every data-i18n key exists', async () => {
  const trKeys = Object.keys(I18N.tr).sort();
  const enKeys = Object.keys(I18N.en).sort();
  assert.deepEqual(trKeys, enKeys);
  const html = await readFile(path.join(ROOT, 'web', 'studio', 'index.html'), 'utf8');
  const used = new Set();
  for (const m of html.matchAll(/data-i18n(?:-title)?="([^"]+)"/g)) used.add(m[1]);
  const app = await readFile(path.join(ROOT, 'web', 'app.js'), 'utf8');
  for (const m of app.matchAll(/\bt\('([A-Za-z0-9]+)'/g)) used.add(m[1]);
  assert.ok(used.size > 60);
  for (const key of used) assert.ok(key in I18N.tr, `missing i18n key "${key}"`);
});

test('brand and style rules: lowercase o2io only, no emoji, tabular numerals in the UI', async () => {
  const upperBrand = new RegExp(['O', '2', 'I', 'O'].join(''));
  const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/u;
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'kontrol', '__pycache__'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (/\.(mjs|js|css|html|md|json|py|toml|txt)$/.test(entry.name) || entry.name === 'LICENSE' || entry.name === 'NOTICE') files.push(full);
    }
  }
  await walk(ROOT);
  assert.ok(files.length > 20);
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.ok(!upperBrand.test(text), `upper-case brand found in ${rel}`);
    assert.ok(!emoji.test(text), `emoji found in ${rel}`);
  }
  const css = await readFile(path.join(ROOT, 'web', 'styles.css'), 'utf8');
  assert.match(css, /font-variant-numeric:\s*tabular-nums/);
});

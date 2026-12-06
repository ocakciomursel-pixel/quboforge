import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { start, SITE_ORIGIN } from '../server.mjs';
import { MARBLE_PRESETS, MARBLE_SAMPLE, solveMarble } from '../src/compilers/marble.mjs';
import { parsePartsText } from '../src/exporters/csv.mjs';
import { hardwareEvidenceHtml } from '../web/industrial.js';
import { fixtureDocument } from './helpers/dom-fixture.mjs';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const stop = server => new Promise(resolve => server.close(resolve));
const post = (url, body, origin = SITE_ORIGIN) => fetch(url + '/api/pqc-audit', {
  method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
});

test('unified PQC API inherits CORS, security headers, JSON validation and the dedicated PQC rate bucket', async () => {
  let lookups = 0;
  const { server, url } = await start(0, '127.0.0.1', { workers: 0,
    env: { API_RATE_LIMIT_PER_MIN: '60', RATE_LIMIT_PQC: '2' },
    pqc: { resolve: async () => { lookups++; return [{ address: '169.254.169.254', family: 4 }]; },
      connect: () => assert.fail('blocked requests must never dial') },
  });
  try {
    const rejected = await post(url, { domain: 'example.com' }, 'https://untrusted.example');
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get('access-control-allow-origin'), null);
    assert.equal(lookups, 0);
    const preflight = await fetch(url + '/api/pqc-audit', { method: 'OPTIONS', headers: { origin: SITE_ORIGIN } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), SITE_ORIGIN);
    assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
    const blocked = await post(url, { domain: 'example.com' });
    assert.equal(blocked.status, 400);
    assert.equal((await blocked.json()).code, 'blocked_target');
    assert.equal(lookups, 1);
    assert.equal(blocked.headers.get('access-control-allow-origin'), SITE_ORIGIN);
    assert.equal(blocked.headers.get('x-frame-options'), 'DENY');
    assert.equal(blocked.headers.get('x-content-type-options'), 'nosniff');
    assert.match(blocked.headers.get('content-security-policy'), /default-src 'self'/);
    const limited = await post(url, { domain: 'example.com' });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).bucket, 'pqc');
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.equal(lookups, 1);
    assert.equal((await fetch(url + '/api/health')).status, 200);
  } finally { await stop(server); }
});

test('unified PQC requests share the global API budget and honor its disable switch', async () => {
  const first = await start(0, '127.0.0.1', { workers: 0, env: { API_RATE_LIMIT_PER_MIN: '1' } });
  try {
    assert.equal((await post(first.url, { domain: 'localhost' })).status, 400);
    assert.equal((await fetch(first.url + '/api/health')).status, 429);
  } finally { await stop(first.server); }
  const disabled = await start(0, '127.0.0.1', { workers: 0,
    env: { API_RATE_LIMIT_PER_MIN: '0', RATE_LIMIT_PQC: '1' } });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(disabled.url, { domain: 'localhost' })).status, 400);
    const malformed = await fetch(disabled.url + '/api/pqc-audit', { method: 'POST', body: '{' });
    assert.equal(malformed.status, 400);
    assert.match((await malformed.json()).error, /valid JSON/);
  } finally { await stop(disabled.server); }
});

test('utility hardware panel renders all six measured rows, four new runs and the separate 12q ZNE gain', async () => {
  const data = JSON.parse(await read('benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json'));
  const u = JSON.parse(await read('benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json'));
  data.utilityScaleAndZne = u;
  const html = hardwareEvidenceHtml(data);
  const doc = fixtureDocument(html);
  const rows = doc.querySelector('.hardware-comparison').querySelector('tbody').children;
  assert.equal(rows.length, 6);
  const nf = (v, digits) => new Intl.NumberFormat('tr-TR', { maximumFractionDigits: digits }).format(v);
  let i = 2;
  for (const problem of [u.utility_scale_40q, u.utility_scale_60q]) for (const backend of ['ibm_fez', 'ibm_marrakesh']) {
    const cells = rows[i++].children.map(c => c.textContent);
    assert.equal(cells[0], backend);
    assert.match(cells[1], new RegExp(problem.qubits + 'q'));
    assert.equal(cells[2], nf(problem[backend].raw_qpu_mean_cut, 4));
    assert.equal(cells[5], nf(problem[backend].hybrid_refined_best_cut, 4));
    assert.equal(cells[7], nf(problem[backend].ratio_vs_classical_ref * 100, 2) + '%');
    assert.equal(cells[9], u.jobs[backend + '_job_id']);
  }
  assert.match(html, /1x → 3x → 5x/);
  assert.match(html, /\+0\.4117/);
  const z = u.real_hardware_zne_12q_ibm_fez;
  assert.ok(Math.abs(z.zne_linear_extrapolated_zero_noise - z.scale_1x - z.zne_improvement_over_raw_1x) < 1e-10);
  for (const key of ['scale_1x', 'scale_3x', 'scale_5x', 'zne_linear_extrapolated_zero_noise', 'zne_richardson_extrapolated_zero_noise']) assert.ok(html.includes(nf(z[key], 4)), key);
  data.backend = '<script>unsafe</script>';
  assert.ok(!hardwareEvidenceHtml(data).includes('<script>'));
});

test('offline bundle embeds the exact utility/ZNE evidence and exposes the lattice compiler', async () => {
  const context = vm.createContext({});
  vm.runInContext(await read('web/quboforge.bundle.js'), context);
  const expected = JSON.parse(await read('benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json'));
  assert.deepEqual(JSON.parse(JSON.stringify(context.QUBOFORGE_HERON.utilityScaleAndZne)), expected);
  assert.equal(typeof context.QuboForge.latticeSvp.compileLatticeSvp, 'function');
});

test('actual HTTP-mode studio opens PQC from ZNE, classifies blocked scan errors and keeps the lab after language changes', async () => {
  const { server, url } = await start(0, '127.0.0.1', { workers: 0 });
  const document = fixtureDocument(await read('web/studio/index.html'));
  const timers = [];
  let submitted = 0;
  const context = vm.createContext({ document, console, TextDecoder, Blob, URL, performance, Intl,
    location: { protocol: 'http:', hash: '#noise' }, history: { replaceState() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#888888' }),
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {}, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    fetch: async (path, options) => {
      if (path === '/api/pqc-audit') { submitted++; return fetch(url + path, options); }
      return { ok: true, json: async () => ({}) };
    },
  });
  context.window = context;
  context.matchMedia = () => ({ matches: true });
  context.addEventListener = () => {};
  const flush = async () => { let n = 0; while (timers.length && n++ < 50) await timers.shift()(); };
  try {
    vm.runInContext(await read('web/bench-data.js'), context);
    vm.runInContext(await read('web/quboforge.bundle.js'), context, { timeout: 20000 });
    const $ = id => document.getElementById(id);
    await $('openPqc').fire('click'); await flush();
    assert.equal(document.body.dataset.workspace, 'research');
    assert.equal($('p-pqc').hidden, false);
    assert.equal($('auditRun').disabled, false);
    $('auditDomain').value = 'localhost';
    await $('auditForm').fire('submit'); await flush();
    assert.equal(submitted, 1);
    assert.equal($('auditError').hidden, false);
    assert.match($('auditError').textContent, /engellendi/);
    assert.equal($('auditRun').disabled, false);
    await document.querySelector('[data-lang="en"]').fire('click');
    assert.match($('auditError').textContent, /blocked/);
    assert.match($('svpResults').innerHTML, /Exact box search/);
    assert.match($('svpQasm').textContent, /^OPENQASM 3\.0;/);
  } finally { await stop(server); }
});

test('marble remnant is the largest real cut rectangle on the final slab, with exact units and zero-area behavior', () => {
  const r = solveMarble({ w: 100, h: 60, trimMm: 20, kerfMm: 5,
    parts: [{ id: 'a', w: 50, h: 30, veinLock: true }] });
  assert.deepEqual(r.finalSlabRemnant, { x: 2, y: 32.5, w: 96, h: 25.5 });
  assert.equal(r.reusableRemnantM2, 0.2448);
  assert.ok(r.reusableRemnantM2 < r.totalReusableAreaM2, 'largest rectangle is not all unused area');
  assert.ok(Math.abs(r.usedAreaM2 + r.totalReusableAreaM2 + r.processLossAreaM2 - 0.6) < 1e-10);
  const full = solveMarble({ w: 100, h: 60, trimMm: 0, parts: [{ id: 'a', w: 100, h: 60, qty: 2, veinLock: true }] });
  assert.equal(full.sheetCount, 2);
  assert.equal(full.finalSlabRemnant, null);
  assert.equal(full.reusableRemnantM2, 0);
  assert.equal(full.wastePct, 0);
});

test('marble reusable rectangles independently avoid every piece, kerf, trim and defect across factory presets', () => {
  const overlaps = (a, b, gap = 0) => a.x < b.x + b.w + gap - 1e-7 && a.x + a.w + gap > b.x + 1e-7 && a.y < b.y + b.h + gap - 1e-7 && a.y + a.h + gap > b.y + 1e-7;
  const parts = parsePartsText(MARBLE_SAMPLE).parts.map(p => ({ ...p, veinLock: p.rotate }));
  for (const preset of Object.values(MARBLE_PRESETS)) for (const kerfMm of [4, 6]) for (const defect of [null, { x: 120, y: 60, w: 20, h: 30 }, { x: 0, y: 0, w: 15, h: 15 }]) {
    const r = solveMarble({ ...preset, kerfMm, trimMm: 20, defect, parts });
    const p = r.problem;
    for (const sheet of r.sheets) for (const [i, a] of sheet.freeRectangles.entries()) {
      assert.ok(a.w > 0 && a.h > 0);
      assert.ok(a.x >= p.trim && a.y >= p.trim && a.x + a.w <= p.w - p.trim + 1e-7 && a.y + a.h <= p.h - p.trim + 1e-7);
      assert.ok(sheet.placements.every(b => !overlaps(a, b, p.kerf)), JSON.stringify({ a, pieces: sheet.placements.filter(b => overlaps(a, b, p.kerf)), preset, kerfMm, defect }));
      assert.ok(sheet.freeRectangles.slice(i + 1).every(b => !overlaps(a, b)), 'stock area must never double count');
      if (defect) assert.ok(!overlaps(a, defect, p.kerf));
    }
    const finalFree = r.sheets.at(-1).freeRectangles;
    assert.equal(r.reusableRemnantM2, Math.max(0, ...finalFree.map(a => a.w * a.h)) / 10000);
    assert.ok(Math.abs(r.usedAreaM2 + r.totalReusableAreaM2 + r.processLossAreaM2 - r.sheetCount * p.w * p.h / 10000) < 1e-8);
  }
});

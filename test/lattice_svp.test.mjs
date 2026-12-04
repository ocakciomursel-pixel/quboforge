// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { latticeSvp, bitsToSpins, isingEnergy, validateQasm3 } from '../src/index.mjs';
import { I18N } from '../web/i18n.js';
import { createPqcPanel } from '../web/pqc.js';

const { benchmarkLatticeSvp, compileLatticeSvp, decodeLatticeSvp, encodeLatticeSvp, latticePreset, latticeScaling, lllReduce } = latticeSvp;
const identity = (d) => Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => Number(i === j)));
const multiply = (a, b) => a.map((row) => row.reduce((sum, v, i) => sum + v * b[i], 0));
const basis = [[3, 1, 1, 0], [0, 1, 0, -1], [0, 0, 2, 1], [0, 0, 0, 1]];

test('SVP exhaustively preserves QUBO/Ising energies and excludes every invalid assignment from its ground states', () => {
  const c = compileLatticeSvp(basis);
  let optimum = Infinity;
  let feasible = 0;
  for (let code = 0; code < 2 ** c.model.n; code++) {
    const bits = Array.from({ length: c.model.n }, (_, i) => (code >> i) & 1);
    const out = decodeLatticeSvp(c, bits);
    assert.equal(isingEnergy(c.ising, bitsToSpins(bits)), out.energy);
    assert.deepEqual(multiply(basis, out.z), out.vector);
    if (out.feasible) {
      feasible++;
      assert.ok(out.normSquared > 0);
      assert.equal(out.energy, out.normSquared);
      optimum = Math.min(optimum, out.energy);
    } else {
      assert.ok(out.energy >= c.penalty);
    }
  }
  assert.equal(feasible, 3 ** 4 - 1);
  assert.equal(optimum, 2);
  assert.equal(decodeLatticeSvp(c, new Uint8Array(c.model.n)).energy, c.penalty);
});

test('SVP signed truncated binary encoding covers every allowed coordinate at all supported bounds', () => {
  for (let M = 1; M <= 31; M++) {
    const c = compileLatticeSvp(identity(4), { M });
    for (let n = -M; n <= M; n++) {
      const z = [n, M, -M, 0 - n];
      const out = decodeLatticeSvp(c, encodeLatticeSvp(c, z));
      assert.deepEqual(out.z, z);
      assert.equal(out.feasible, true);
      assert.equal(out.energy, 2 * (n * n + M * M));
    }
  }
  const c = compileLatticeSvp(basis);
  assert.throws(() => encodeLatticeSvp(c, [0, 0, 0, 0]));
  assert.throws(() => encodeLatticeSvp(c, [1, 2, 0, 0]));
  assert.throws(() => decodeLatticeSvp(c, Array(c.model.n).fill(2)));
  assert.throws(() => compileLatticeSvp(identity(3)), /dimension/);
  assert.throws(() => compileLatticeSvp(Array(4).fill([1, 2, 3, 4])), /full rank/);
  assert.throws(() => compileLatticeSvp(identity(4).map((r) => r.map((x) => x * 10 ** 8))), /coefficient budget/);
});

test('exact LLL preserves integer basis transforms and the Lovász and size reduction conditions', () => {
  for (const family of ['goldstein-mayer', 'ajtai', 'lwe-primal']) {
    const { basis, k, q } = latticePreset(family, 10, 23);
    const out = lllReduce(basis);
    assert.equal(out.determinant, (BigInt(q) ** BigInt(family === 'lwe-primal' ? 10 - k : k)).toString());
    assert.deepEqual(multiply(basis, out.z), out.vector);
    // Reconstruct the reduced columns from B times the unimodular change of basis.
    const reduced = out.reducedBasis[0].map((_, j) => out.reducedBasis.map((r) => r[j]));
    const ortho = [], norm = [];
    for (let j = 0; j < reduced.length; j++) {
      assert.deepEqual(multiply(basis, out.transform.map((r) => r[j])), reduced[j]);
      let star = [...reduced[j]];
      for (let i = 0; i < j; i++) {
        const mu = reduced[j].reduce((sum, v, l) => sum + v * ortho[i][l], 0) / norm[i];
        assert.ok(Math.abs(mu) <= 0.50000001);
        star = star.map((v, l) => v - mu * ortho[i][l]);
        if (i === j - 1) {
          assert.ok(star.reduce((sum, v) => sum + v * v, 0) + 1e-8 >= (0.75 - mu ** 2) * norm[i]);
        }
      }
      ortho.push(star);
      norm.push(star.reduce((sum, v) => sum + v * v, 0));
    }
  }
  const h = 2 ** 48;
  const difficult = [[h + 1, h, 0, 0], [h, h - 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const result = lllReduce(difficult);
  assert.equal(result.determinant, '1');
  assert.equal(result.normSquared, 1);
});

test('benchmark reports measured solvers, exact single-flip barrier and a valid QAOA circuit', () => {
  const r = benchmarkLatticeSvp(latticePreset().basis);
  assert.deepEqual(r.results.map((x) => x.solver), ['dsb', 'bsb', 'sa', 'tabu', 'qaoa']);
  assert.equal(r.lll.normSquared, 2);
  assert.equal(r.reference.normSquared, 2);
  assert.deepEqual(r.barrier, { lowerBound: 196, exact: 199 });
  assert.ok(r.results.every((x) => x.elapsedMs >= 0 && (!x.feasible || x.energy === x.normSquared)));
  assert.equal(r.qaoa.status, 'sampled');
  assert.equal(validateQasm3(r.qasm).ok, true);
  const scaled = benchmarkLatticeSvp(identity(10), { M: 3, p: 3 });
  assert.equal(scaled.reference, null);
  assert.equal(scaled.qaoa.status, 'circuit-only');
  assert.match(scaled.qasm, /input float\[64\] gamma_3;/);
  assert.equal(validateQasm3(scaled.qasm).ok, true);
  const rows = latticeScaling(1);
  assert.deepEqual(rows.map((x) => x.d), [256, 512, 768, 1024, 1280, 1536]);
  assert.ok(rows.every((x) => x.log10States === x.qubits * Math.log10(2) && x.growingBoundQubits > x.qubits));
  assert.equal(rows[1].log10EnergyScale, rows[3].log10EnergyScale);
  assert.ok(rows[3].log10GrowingEnergyScale > rows[1].log10GrowingEnergyScale);
});

test('studio PQC controller renders in both languages, calls the same-origin audit and disables live scans from disk', async () => {
  const fields = new Map();
  const $ = (id) => {
    if (!fields.has(id)) fields.set(id, { handlers: {}, disabled: false, hidden: false, innerHTML: '',
      addEventListener(type, fn) { this.handlers[type] = fn; },
      replaceChildren() { this.innerHTML = ''; } });
    return fields.get(id);
  };
  const state = { lang: 'tr' };
  const t = (key, values = {}) => Object.entries(values).reduce((text, [k, v]) => text.replaceAll(`{${k}}`, v),
    I18N[state.lang][key] ?? key);
  const group = { mode: 'hybrid', group: 'X25519MLKEM768' };
  let submitted = 0;
  const deps = { $, t, nf: (x) => String(x), esc: (x) => String(x), metric: (key, value) => `<b>${key} ${value}</b>`,
    withBusy: (_, fn) => fn(), withBusyAsync: (_, fn) => fn(), downloadText: () => {},
    postJson: async (url, body) => {
      assert.equal(url, '/api/pqc-audit');
      assert.deepEqual(body, { domain: 'audit.example.com' });
      submitted++;
      return { domain: body.domain, ip: '93.184.216.34', port: 443, score: 90, protocol: 'TLSv1.3', tls13: true,
        keyExchange: group, hybridProbe: { status: 'default', keyExchange: group }, hnDlRisk: 'mitigated',
        breakdown: { tls13: 25, hybrid: 50, trustedCertificate: 15, pqAuthentication: 0 },
        recipes: { nginx: { snippet: 'ssl_conf_command Groups X25519MLKEM768;', verify: 'openssl s_client' } } };
    } };
  for (const [id, value] of Object.entries({ svpFamily: 'goldstein-mayer', svpDimension: '4', svpSeed: '7',
    svpBound: '1', svpDepth: '1', auditDomain: 'audit.example.com', auditPlatform: 'nginx' })) $(id).value = value;
  const panel = createPqcPanel({ ...deps, isFile: false });
  panel.bind();
  panel.open();
  assert.match($('svpResults').innerHTML, /Tam kutu taraması/);
  assert.match($('svpQasm').textContent, /^OPENQASM 3\.0;/);
  assert.match($('svpScale').innerHTML, /ML-DSA-65 · açık vektör/);
  await $('auditForm').handlers.submit({ preventDefault() {} });
  assert.equal(submitted, 1);
  assert.match($('auditResults').innerHTML, /90.*100/);
  assert.match($('auditRecipe').textContent, /ssl_conf_command Groups X25519MLKEM768;/);
  state.lang = 'en';
  panel.render();
  assert.match($('svpResults').innerHTML, /Exact box search/);
  assert.match($('auditResults').innerHTML, /Confirmed in default offer/);
  createPqcPanel({ ...deps, isFile: true }).bind();
  assert.equal($('auditRun').disabled, true);
  assert.equal($('auditOffline').hidden, false);
  await $('auditForm').handlers.submit({ preventDefault() {} });
  assert.equal(submitted, 1);
});

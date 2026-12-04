// SPDX-License-Identifier: Apache-2.0
// The classic-script bundle that lets the studio (web/studio/index.html) run from file://.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildBundle, transformModule, OUTPUT } from '../scripts/build-bundle.mjs';
import * as qf from '../src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('bundle: transformModule rewrites every supported import and export form', () => {
  const src = [
    "import { a, b as c } from './x.mjs';",
    "import * as ns from '../y/z.mjs';",
    "export * from './x.mjs';",
    "export * as sub from './w.mjs';",
    "export { a as aa } from './x.mjs';",
    'export const K = 1;',
    'export function f() { return c + ns.v; }',
    'const local = 2;',
    'export { local as L };',
  ].join('\n');
  const out = transformModule('src/m.mjs', src);
  assert.deepEqual(out.deps, ['src/x.mjs', 'y/z.mjs', 'src/x.mjs', 'src/w.mjs', 'src/x.mjs']);
  assert.ok(!/^\s*(import|export)\b/m.test(out.code), out.code);
  const modules = { 'src/x.mjs': { a: 1, b: 2, extra: 9 }, 'y/z.mjs': { v: 10 }, 'src/w.mjs': { q: 1 } };
  const exportsObj = {};
  const star = (target, source) => {
    for (const key of Object.keys(source)) if (!(key in target)) target[key] = source[key];
  };
  new Function('__exports', '__require', '__exportStar', out.code)(exportsObj, (id) => modules[id], star);
  assert.equal(exportsObj.K, 1);
  assert.equal(exportsObj.f(), 12);
  assert.equal(exportsObj.sub, modules['src/w.mjs']);
  assert.equal(exportsObj.aa, 1);
  assert.equal(exportsObj.L, 2);
  assert.equal(exportsObj.extra, 9);
  assert.throws(() => transformModule('m.mjs', 'export default 1;'));
  assert.throws(() => transformModule('m.mjs', "import x from './y.mjs';"));
  assert.throws(() => transformModule('m.mjs', "import { a } from 'node:fs';"));
});

test('bundle: web/quboforge.bundle.js is up to date with src/ and web/ (npm test rebuilds it first)', async () => {
  const committed = await readFile(path.join(ROOT, ...OUTPUT.split('/')), 'utf8');
  const fresh = await buildBundle();
  assert.equal(committed, fresh, 'run: node scripts/build-bundle.mjs');
  assert.ok(!/^(import|export)\s/m.test(fresh));
  for (const id of ['src/index.mjs', 'src/noise_mitigation.mjs', 'src/compilers/cutting_stock.mjs', 'src/compilers/cvrp.mjs', 'src/compilers/cvrp_presets.mjs', 'src/compilers/traffic.mjs', 'src/compilers/shift_rostering.mjs', 'src/compilers/bin_packing_3d.mjs', 'src/compilers/energy_arbitrage.mjs', 'src/exporters/dxf.mjs', 'src/exporters/csv.mjs', 'web/i18n.js', 'web/app.js']) {
    assert.ok(fresh.includes(`__factories[${JSON.stringify(id)}]`), id);
  }
});

test('bundle: evaluated as a classic script it exposes the same library as the ES modules', async () => {
  const text = await readFile(path.join(ROOT, ...OUTPUT.split('/')), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(text, context, { filename: OUTPUT });
  const Q = context.QuboForge;
  assert.equal(Q.VERSION, qf.VERSION);
  assert.equal(typeof Q.cuttingStock.solveCuttingStock, 'function');
  assert.equal(typeof Q.cvrp.solveCvrp, 'function');
  assert.equal(typeof Q.shiftRostering.solveRoster, 'function');
  assert.equal(typeof Q.binPacking3d.solveLoad3d, 'function');
  assert.equal(typeof Q.energyArbitrage.solveEnergy, 'function');
  assert.equal(typeof Q.noise.zneQaoa, 'function');
  assert.deepEqual([...Q.COMPILERS], qf.COMPILERS);
  assert.equal(typeof Q.dxf.planToDxf, 'function');
  assert.equal(typeof Q.dataImport.parsePartsText, 'function');
  assert.equal(typeof Q.cvrp.googleMapsRouteUrls, 'function');
  assert.equal(typeof Q.cvrp.applyTrafficProfile, 'function');
  assert.deepEqual([...Q.cvrp.TRAFFIC_PROFILE_ORDER], qf.cvrp.TRAFFIC_PROFILE_ORDER);
  assert.equal(Q.cvrp.CVRP_PRESETS.istanbul_osb.stops.length, 18);
  assert.equal(Q.cuttingStock.CUTTING_PRESET_ORDER[0], 'glass_facade');
  const geo = Q.cvrp.cvrpPresetInstance('izmir_ege');
  const fastGeo = { seed: 1, sb: { steps: 100, nTrajectories: 6 } };
  assert.equal(Q.cvrp.solveCvrp(geo, fastGeo).optimized.distance, qf.cvrp.solveCvrp(qf.cvrp.cvrpPresetInstance('izmir_ege'), fastGeo).optimized.distance);
  // Every declaration keyword is followed by a space (v0.2.0 shipped "functionname(" lines).
  assert.ok(!/^(?:async function|function|class|const|let|var)[A-Za-z_$]/m.test(text), 'broken declaration in the bundle');
  const opts = { solver: 'dsb', seed: 1, steps: 200, nTrajectories: 8 };
  const a = Q.solve(Q.maxCutToIsing(Q.randomRegularGraph(10, 3, 4)), opts);
  const b = qf.solve(qf.maxCutToIsing(qf.randomRegularGraph(10, 3, 4)), opts);
  assert.equal(a.energy, b.energy);
  const input = { sheet: { w: 1000, h: 800 }, kerf: 2, parts: [{ id: 'A', w: 480, h: 390, qty: 5 }, { id: 'B', w: 300, h: 200, qty: 6 }] };
  const fast = { randomRuns: 4, maxPatterns: 20, sb: { steps: 100, nTrajectories: 6 } };
  assert.equal(Q.cuttingStock.solveCuttingStock(input, fast).optimized.sheetCount, qf.cuttingStock.solveCuttingStock(input, fast).optimized.sheetCount);
});

test('bundle: studio/index.html loads only classic deferred scripts with relative paths', async () => {
  const html = await readFile(path.join(ROOT, 'web', 'studio', 'index.html'), 'utf8');
  assert.match(html, /<script defer src="\.\.\/quboforge\.bundle\.js"><\/script>/);
  assert.match(html, /<script defer src="\.\.\/bench-data\.js"><\/script>/);
  // The fleet map is a classic script that must run before the bundle starts the app.
  assert.ok(html.indexOf('src="../assets/fleet-map.js"') > 0 && html.indexOf('src="../assets/fleet-map.js"') < html.indexOf('src="../quboforge.bundle.js"'));
  const fleetMap = await readFile(path.join(ROOT, 'web', 'assets', 'fleet-map.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(fleetMap, { filename: 'fleet-map.js' }));
  assert.ok(!/\bimport\s|\bexport\s/.test(fleetMap.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')), 'fleet-map.js stays a classic script');
  for (const id of ['cvrpMap', 'cvrpDrivers', 'cvrpKey', 'cvrpAddr', 'cvrpCsv', 'cvrpLive', 'cutDxf', 'cutSheet', 'cutJson', 'cutCsv', 'cutCsvFile']) {
    assert.ok(html.includes(`id="${id}"`), `studio element #${id}`);
  }
  assert.ok(html.includes('data-cvrp-preset="istanbul_osb" aria-pressed="true"'), 'the Istanbul real-map recipe opens by default');
  assert.ok(html.includes('data-preset="glass_facade" aria-pressed="true"'), 'the glass facade recipe opens by default');
  // Not even inside an HTML comment: the check is a plain text search.
  assert.ok(!/type="module"/.test(html), 'file:// cannot load ES modules');
  assert.ok(!/src="\/|href="\//.test(html), 'absolute paths break file://');
  for (const file of ['styles.css', 'bench-data.js', 'quboforge.bundle.js']) {
    assert.ok((await stat(path.join(ROOT, 'web', file))).size > 0, file);
  }
  const app = await readFile(path.join(ROOT, 'web', 'app.js'), 'utf8');
  assert.ok(app.includes("location.protocol === 'file:'"), 'the app must not fetch() under file://');
});

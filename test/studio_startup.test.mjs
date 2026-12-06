import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fixtureDocument } from './helpers/dom-fixture.mjs';
import { zip, fixtureEntries, partSheet } from './helpers/xlsx.mjs';
const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
test('studio bundle: actual offline startup, mode switching, marble solve and every lab tab execute in a synthetic DOM', async () => {
  const document = fixtureDocument(await read('web/studio/index.html'));
  const timers = [], windowEvents = {};
  const context = vm.createContext({ document, console, TextDecoder, Blob, URL, performance, Intl,
    location: { protocol: 'file:', hash: '' }, history: { replaceState() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#888888' }),
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {}, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  });
  context.window = context; context.matchMedia = () => ({ matches: true });
  context.addEventListener = (name, fn) => { windowEvents[name] = fn; };
  const flush = async () => { let count = 0; while (timers.length && count++ < 50) await timers.shift()(); };
  vm.runInContext(await read('web/bench-data.js'), context);
  vm.runInContext(await read('web/quboforge.bundle.js'), context, { timeout: 20000 });
  const $ = id => document.getElementById(id);
  assert.equal(document.body.dataset.ready, '1');
  assert.equal(document.body.dataset.workspace, 'business');
  assert.equal($('t-cvrp').getAttribute('aria-selected'), 'true');
  assert.equal($('t-grant').hidden, true);
  assert.equal($('cvrpKpis').querySelectorAll('.kpi').length, 4);
  assert.equal($('cvrpError').hidden, true, $('cvrpError').textContent);
  assert.equal($('marbleError').hidden, true, $('marbleError').textContent);
  assert.equal($('marbleMetrics').querySelectorAll('.metric').length, 4);
  await document.querySelector('[data-workspace-mode="research"]').fire('click');
  assert.equal(document.body.dataset.workspace, 'research');
  assert.equal($('p-hardware').hidden, false);
  assert.equal($('t-marble').hidden, true);
  assert.equal($('hardwareJob').textContent, 'dcacc306hquc73a7a3ag');
  for (const name of ['lab', 'noise', 'grant']) { await $('t-' + name).fire('click'); await flush(); assert.equal($('p-' + name).hidden, false); }
  assert.equal($('zneError').hidden, true, $('zneError').textContent);
  await $('t-pqc').fire('click'); await flush();
  assert.equal($('p-pqc').hidden, false);
  assert.equal($('svpError').hidden, true, $('svpError').textContent);
  assert.match($('svpQasm').textContent, /^OPENQASM 3\.0;/);
  assert.ok($('svpResults').querySelector('tbody').querySelectorAll('tr').length >= 6);
  assert.equal($('auditRun').disabled, true);
  await document.querySelector('[data-workspace-mode="business"]').fire('click');
  assert.equal($('p-marble').hidden, false);
  assert.equal($('t-grant').hidden, true);
  $('marbleDefect').checked = true; await $('marbleDefect').fire('change');
  await $('marbleForm').fire('submit');
  assert.equal($('marbleError').hidden, true, $('marbleError').textContent);
  assert.equal($('marbleLayout').querySelectorAll('svg').length, 1);
  const bytes = zip(fixtureEntries(partSheet));
  const file = { name: 'gercek-siparis.xlsx', size: bytes.length, arrayBuffer: async () => bytes };
  await $('marbleFile').fire('change', { target: { files: [file] } });
  assert.equal($('marbleDxf').disabled, true, 'a new order invalidates the previous machining output');
  await $('marbleForm').fire('submit');
  assert.equal($('marbleError').hidden, true, $('marbleError').textContent);
  assert.equal($('marbleParts').querySelectorAll('tr').length, 1);
  assert.match($('marbleLayout').innerHTML, /Muğla/);
  await $('t-cut').fire('click'); await flush();
  assert.equal($('cutError').hidden, true, $('cutError').textContent);
  assert.ok($('cutOpt').querySelectorAll('svg').length > 0);
  await $('cutCsvFile').fire('change', { target: { files: [file] } }); await flush();
  assert.equal($('cutError').hidden, true, $('cutError').textContent);
  assert.equal($('cutParts').querySelectorAll('.part-card').length, 1);
  $('cutW').value = '3100'; await $('cutW').fire('input');
  assert.equal($('cutDxf').disabled, true, 'stock changes cannot export an old cutting layout');
  await $('t-cvrp').fire('click');
  const stopXml = '<row><c r="A1" t="inlineStr"><is><t>Tuzla A</t></is></c><c r="B1"><v>40.9</v></c><c r="C1"><v>29.3</v></c><c r="D1"><v>10</v></c><c r="E1"><v>0.55</v></c><c r="F1"><v>0.9</v></c><c r="G1"><v>5</v></c></row><row><c r="A2" t="inlineStr"><is><t>Tuzla B</t></is></c><c r="B2"><v>40.91</v></c><c r="C2"><v>29.32</v></c><c r="D2"><v>12</v></c></row>';
  const stopBytes = zip(fixtureEntries(stopXml));
  await $('cvrpCsvFile').fire('change', { target: { files: [{ name: 'durak.xlsx', size: stopBytes.length, arrayBuffer: async () => stopBytes }] } }); await flush();
  assert.equal($('cvrpError').hidden, true, $('cvrpError').textContent);
  assert.equal($('cvrpStops').querySelectorAll('[data-stop]').length, 2);
  assert.equal($('cvrpSheet').disabled, false);
  const service = $('cvrpStops').querySelector('[data-window-field="serviceMin"]');
  service.value = '15'; await $('cvrpStops').fire('input', { target: service });
  await $('cvrpDays').fire('input');
  assert.equal($('cvrpSheet').disabled, true, 'other KPI updates cannot re-enable a stale dispatch export');
  await $('t-industry').fire('click'); await flush();
  assert.equal($('rosterError').hidden, true, $('rosterError').textContent);
  assert.ok($('rosterOpt').querySelectorAll('table').length > 0);
});

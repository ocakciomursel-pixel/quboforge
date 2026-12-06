// SPDX-License-Identifier: Apache-2.0
// quantum.o2io.com.tr: routes, SEO metadata, JSON-LD, bilingual markup, contact links,
// internal links and the static files of the public site.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { start, SITE_ORIGIN, SITE_PAGES } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const PKG_VERSION = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
const SEO_PAGES = ['/kesim-optimizasyonu-qubo/', '/lojistik-rota-ve-konteyner-optimizasyonu/', '/vardiya-ve-enerji-optimizasyonu/', '/openqasm-qaoa-ve-zne/'];
const SITE_ONLY = SITE_PAGES.filter((p) => p !== '/studio/');

const fileOf = (route) => path.join(WEB, ...route.split('/').filter(Boolean), 'index.html');
const read = (route) => readFile(fileOf(route), 'utf8');

async function exists(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function withServer(fn) {
  const { server, url } = await start(0, '127.0.0.1');
  try {
    await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function meta(html, attr, name) {
  const re = new RegExp(`<meta ${attr}="${name.replace(/[.:]/g, '\\$&')}" content="([^"]*)"`);
  const m = re.exec(html);
  return m ? m[1] : null;
}

function jsonLd(html) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const nodes = [];
  for (const block of blocks) nodes.push(...(block['@graph'] || [block]));
  return nodes;
}

const types = (nodes) => new Set(nodes.map((n) => n['@type']));

test('site: SITE_PAGES lists home, studio, docs, research and the four SEO pages', () => {
  assert.equal(SITE_ORIGIN, 'https://quboforge.com');
  assert.deepEqual(SITE_PAGES, ['/', '/studio/', '/docs/', '/research/', ...SEO_PAGES]);
});

test('site: every route is served as HTML; folders redirect; unknown paths get the 404 page', async () => {
  await withServer(async (url) => {
    for (const route of SITE_PAGES) {
      const res = await fetch(`${url}${route}`);
      assert.equal(res.status, 200, route);
      assert.match(res.headers.get('content-type'), /text\/html/, route);
      assert.match(res.headers.get('content-security-policy'), /script-src 'self'/, route);
      const html = await res.text();
      assert.match(html, /QuboForge/, route);
    }
    const redirect = await fetch(`${url}/docs`, { redirect: 'manual' });
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get('location'), '/docs/');
    const studio = await fetch(`${url}/studio`, { redirect: 'manual' });
    assert.equal(studio.headers.get('location'), '/studio/');

    const missing = await fetch(`${url}/yok-boyle-bir-sayfa/`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /text\/html/);
    assert.match(await missing.text(), /404/);

    for (const [file, type] of [['/sitemap.xml', /xml/], ['/robots.txt', /text\/plain/], ['/assets/site.css', /css/], ['/assets/site.js', /javascript/], ['/assets/favicon.svg', /svg/], ['/bench-data.js', /javascript/], ['/quboforge.bundle.js', /javascript/]]) {
      const res = await fetch(`${url}${file}`);
      assert.equal(res.status, 200, file);
      assert.match(res.headers.get('content-type'), type, file);
    }
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.deepEqual(health.pages, SITE_PAGES);
    assert.equal((await fetch(`${url}/api/unknown`)).status, 404);
  });
});

test('site: canonical, OpenGraph and description metadata are correct on every page', async () => {
  for (const route of SITE_PAGES) {
    const html = await read(route);
    const canonical = `${SITE_ORIGIN}${route}`;
    assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`), `${route}: canonical`);
    assert.equal(meta(html, 'property', 'og:url'), canonical, `${route}: og:url`);
    for (const key of ['og:title', 'og:description', 'og:image', 'og:type']) assert.ok(meta(html, 'property', key), `${route}: ${key}`);
    assert.equal(meta(html, 'property', 'og:image'), `${SITE_ORIGIN}/assets/og-card.png`, `${route}: og:image is the 1200 x 630 PNG card`);
    assert.equal(meta(html, 'name', 'twitter:image'), `${SITE_ORIGIN}/assets/og-card.png`, `${route}: twitter:image`);
    assert.equal(meta(html, 'name', 'twitter:card'), 'summary_large_image', `${route}: twitter:card`);
    const description = meta(html, 'name', 'description');
    assert.ok(description && description.length >= 80 && description.length <= 320, `${route}: description length ${description && description.length}`);
    const title = /<title>([^<]+)<\/title>/.exec(html);
    assert.ok(title && /QuboForge/.test(title[1]), `${route}: title`);
    assert.match(html, /<html lang="tr" data-theme="dark"/, `${route}: default language and theme`);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  }
});

test('site: JSON-LD parses and carries the required schema types', async () => {
  for (const route of SITE_PAGES.filter((r) => r !== '/studio/')) {
    const nodes = jsonLd(await read(route));
    assert.ok(nodes.length >= 2, `${route}: JSON-LD nodes`);
    for (const node of nodes) assert.ok(node['@type'], `${route}: node without @type`);
    assert.ok(types(nodes).has('SoftwareSourceCode'), `${route}: SoftwareSourceCode`);
  }
  const home = types(jsonLd(await read('/')));
  for (const t of ['Organization', 'WebSite', 'SoftwareApplication', 'SoftwareSourceCode']) assert.ok(home.has(t), `home: ${t}`);
  for (const route of SEO_PAGES) {
    const html = await read(route);
    const nodes = jsonLd(html);
    const set = types(nodes);
    for (const t of ['SoftwareApplication', 'SoftwareSourceCode', 'FAQPage', 'BreadcrumbList']) assert.ok(set.has(t), `${route}: ${t}`);
    const app = nodes.find((n) => n['@type'] === 'SoftwareApplication');
    assert.equal(app.softwareVersion, PKG_VERSION);
    assert.equal(app.url, `${SITE_ORIGIN}${route}`);
    // FAQ rich results must match visible content: same questions, same count.
    const faq = nodes.find((n) => n['@type'] === 'FAQPage');
    const visible = (html.match(/<div class="faq">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/) || [''])[0];
    const count = (visible.match(/<details/g) || []).length;
    assert.equal(faq.mainEntity.length, count, `${route}: FAQ count`);
    for (const q of faq.mainEntity) {
      assert.equal(q['@type'], 'Question');
      assert.ok(html.includes(`<span lang="tr">${q.name}</span>`), `${route}: visible question "${q.name}"`);
      assert.ok(html.includes(q.acceptedAnswer.text), `${route}: visible answer for "${q.name}"`);
    }
  }
  const research = types(jsonLd(await read('/research/')));
  assert.ok(research.has('ScholarlyArticle'));
  const docs = types(jsonLd(await read('/docs/')));
  assert.ok(docs.has('TechArticle'));
});

test('site: every page is fully bilingual (TR and EN spans come in pairs) and has the theme and language controls', async () => {
  for (const route of SITE_ONLY) {
    const html = await read(route);
    const body = html.slice(html.indexOf('<body'));
    const tr = (body.match(/ lang="tr"/g) || []).length;
    const en = (body.match(/ lang="en"/g) || []).length;
    assert.ok(en >= 20, `${route}: only ${en} English blocks`);
    assert.equal(tr, en, `${route}: ${tr} Turkish vs ${en} English blocks`);
    assert.match(html, /data-title-en="[^"]+"/, `${route}: English title`);
    assert.match(html, /data-setlang="tr"/);
    assert.match(html, /data-setlang="en"/);
    assert.match(html, /id="siteTheme"/);
    assert.match(html, /<script src="\.\.?\/assets\/site\.js"><\/script>/, `${route}: site.js in head`);
  }
  const css = await readFile(path.join(WEB, 'assets', 'site.css'), 'utf8');
  assert.match(css, /html\[lang="tr"\] \[lang="en"\]/);
  assert.match(css, /font-variant-numeric: tabular-nums/);
  assert.match(css, /html\[data-theme="dark"\]/);
  assert.match(css, /html\[data-theme="light"\]/);
});

test('site: navigation, contact and ecosystem links are on every page', async () => {
  for (const route of SITE_PAGES) {
    const html = await read(route);
    assert.ok(html.includes('https://wa.me/905017037004'), `${route}: WhatsApp link`);
    assert.ok(html.includes('+90 501 703 70 04'), `${route}: phone number with +90`);
    assert.ok(!html.includes('https://asistan.o2io.com.tr/'), `${route}: no legacy asistan link`);
    assert.ok(html.includes('https://o2io.com'), `${route}: o2io.com link`);
    for (const target of ['studio/', 'docs/', 'research/', ...SEO_PAGES.map((p) => p.slice(1))]) {
      if (`/${target}` === route) continue;
      assert.ok(html.includes(`${route === '/' ? './' : '../'}${target}"`), `${route}: link to ${target}`);
    }
  }
  const home = await read('/');
  assert.ok(home.includes(`<b>QuboForge</b> <small>v${PKG_VERSION}</small>`));
  for (const label of ['Ana Sayfa', 'Canlı Stüdyo', 'Dokümantasyon', 'Araştırma &amp; Benchmark', 'Sanayi Çözümleri', 'Stüdyoyu Aç']) assert.ok(home.includes(label), label);
  assert.ok(home.includes('npm i github:ocakciomursel-pixel/quboforge') && home.includes('pip install git+https://github.com/ocakciomursel-pixel/quboforge.git'));
  for (const name of ['OpenQASM 3.0', 'Qiskit', 'IBM Heron r2 Runtime', 'PennyLane', 'Cirq', 'Mitiq ZNE', 'D-Wave dimod']) assert.ok(home.includes(`<b>${name}</b>`), name);
});

test('site: the home page shows the six benchmark cards with the reference values and a canvas lab', async () => {
  const html = await read('/');
  const kinds = [...html.matchAll(/data-bench="([a-z0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual(kinds, ['cutting', 'roster', 'energy', 'cvrp', 'load3d', 'zne']);
  for (const text of ['8 &rarr; 7', '%12,97', '12.97%', '0 kural ihlali', '%12,72', '%3,64', '0 <small><span lang="tr">kesişim', '56,76']) {
    assert.ok(html.includes(text), `home: ${text}`);
  }
  assert.equal((html.match(/data-slot="status"/g) || []).length, 6);
  assert.match(html, /<script defer src="\.\/bench-data\.js"><\/script>/);
  assert.match(html, /<canvas id="phase"/);
  assert.match(html, /id="heroSolve"/);
});

test('site: internal links and assets resolve to files, and in-page anchors exist', async () => {
  const pages = [...SITE_PAGES.map((r) => fileOf(r)), path.join(WEB, '404.html')];
  for (const file of pages) {
    const html = await readFile(file, 'utf8');
    const rel = path.relative(WEB, file);
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const ref = m[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) continue;
      const [pathPart, hash] = ref.split('#');
      let target;
      if (pathPart === '') target = file;
      else if (pathPart.startsWith('/')) target = path.join(WEB, ...pathPart.split('/').filter(Boolean));
      else target = path.resolve(path.dirname(file), pathPart);
      if (pathPart.endsWith('/') || pathPart === '' && false) target = path.join(target, 'index.html');
      assert.ok(await exists(target), `${rel}: broken link ${ref}`);
      if (hash && target.endsWith('.html') && !target.endsWith(path.join('studio', 'index.html'))) {
        const other = await readFile(target, 'utf8');
        assert.ok(other.includes(`id="${hash}"`), `${rel}: missing anchor ${ref}`);
      }
    }
  }
});

test('site: sitemap.xml and robots.txt list the canonical pages', async () => {
  const sitemap = await readFile(path.join(WEB, 'sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, SITE_PAGES.map((p) => `${SITE_ORIGIN}${p}`));
  assert.match(sitemap, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  const robots = await readFile(path.join(WEB, 'robots.txt'), 'utf8');
  assert.match(robots, /^Sitemap: https:\/\/quboforge\.com\/sitemap\.xml$/m);
  assert.match(robots, /^Disallow: \/api\/$/m);
  const notFound = await readFile(path.join(WEB, '404.html'), 'utf8');
  assert.match(notFound, /<meta name="robots" content="noindex">/);
});

test('site: no HTML file mentions type="module", and site.js compiles as a classic script', async () => {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.html')) files.push(full);
    }
  }
  await walk(WEB);
  assert.ok(files.length >= 9, `found ${files.length} html files`);
  for (const file of files) {
    const html = await readFile(file, 'utf8');
    assert.ok(!/type="module"/.test(html), `${path.relative(WEB, file)} contains type="module"`);
    assert.ok(!/<script>(?!\s*<\/script>)/.test(html), `${path.relative(WEB, file)} has an inline script (blocked by the CSP)`);
  }
  const siteJs = await readFile(path.join(WEB, 'assets', 'site.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(siteJs, { filename: 'site.js' }));
  assert.ok(siteJs.includes("location.protocol === 'file:'"));
  assert.ok(!/\bimport\s|\bexport\s/.test(siteJs.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')), 'site.js must stay a classic script');
});

test('site: site.js fills the benchmark cards from results.json data', async () => {
  const siteJs = await readFile(path.join(WEB, 'assets', 'site.js'), 'utf8');
  // Minimal DOM: one card per kind with value, detail and status slots.
  const slots = {};
  const makeEl = (key) => {
    const el = { innerHTML: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] ?? null; } };
    slots[key] = el;
    return el;
  };
  const cards = ['cutting', 'roster', 'energy', 'cvrp', 'load3d', 'zne'].map((kind) => ({
    getAttribute: (k) => (k === 'data-bench' ? kind : null),
    querySelector: (sel) => {
      const m = /data-slot="(\w+)"/.exec(sel);
      const key = `${kind}.${m[1]}`;
      return slots[key] || makeEl(key);
    },
  }));
  const results = {
    meta: { generatedAt: '2026-12-02T10:00:00.000Z' },
    cutting: [{ scenario: { name: 'glass_facade', lowerBoundSheets: 6, parts: 51 }, rows: [{ sheets: 8 }, { sheets: 7, wastePct: 12.97 }] }],
    roster: { scenario: { e: 14, d: 7 }, rows: [{ shortfall: 3, hard: 2 }, { shortfall: 0, hard: 0 }] },
    energy: { rows: [{ cost: 10000 }, { cost: 8728, savingPct: 12.72 }] },
    cvrp: { improvementPct: 3.64, rows: [{ distanceKm: 500 }, { distanceKm: 481.8 }] },
    load3d: { scenario: { n: 70 }, rows: [{ containers: 2, fillPct: 50, intersections: 0 }] },
    zne: { errorReduction: 56.76, scenario: { n: 6 } },
  };
  const documentStub = {
    readyState: 'complete',
    title: 't',
    body: { getAttribute: () => null, setAttribute() {} },
    querySelectorAll: (sel) => (sel === '[data-bench]' ? cards : []),
    querySelector: () => null,
    getElementById: () => null,
    addEventListener() {},
  };
  const rootStub = { lang: 'tr', attrs: {}, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; } };
  documentStub.documentElement = rootStub;
  const context = vm.createContext({
    document: documentStub,
    window: { QUBOFORGE_BENCH: results, addEventListener() {}, matchMedia: () => ({ matches: true }) },
    location: { protocol: 'http:', search: '' },
    localStorage: { getItem: () => null, setItem() {} },
    URLSearchParams,
    Intl,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    performance,
    navigator: {},
    setTimeout,
    clearTimeout,
  });
  context.window.QUBOFORGE_BENCH = results;
  context.QUBOFORGE_BENCH = results;
  vm.runInContext(siteJs.replace(/window\.QUBOFORGE_BENCH/g, 'QUBOFORGE_BENCH'), context);
  assert.match(slots['cutting.value'].innerHTML, /8 &rarr; 7/);
  assert.match(slots['cutting.detail'].innerHTML, /%12,97/);
  assert.match(slots['cutting.detail'].innerHTML, /12\.97%/);
  assert.match(slots['roster.value'].innerHTML, /^0 /);
  assert.match(slots['energy.value'].innerHTML, /%12,72/);
  assert.match(slots['cvrp.value'].innerHTML, /3\.64%/);
  assert.match(slots['load3d.value'].innerHTML, /^0 /);
  assert.match(slots['zne.value'].innerHTML, /56,76/);
  for (const kind of ['cutting', 'roster', 'energy', 'cvrp', 'load3d', 'zne']) {
    assert.equal(slots[`${kind}.status`].attrs['data-state'], 'measured', kind);
    assert.match(slots[`${kind}.status`].innerHTML, /2026-12-02/);
  }
});


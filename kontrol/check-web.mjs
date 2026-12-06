// SPDX-License-Identifier: Apache-2.0
// Visual and behavioural check of quantum.o2io.com.tr with Playwright Chromium.
//
//   node kontrol/check-web.mjs            site pages + studio (http and file)
//   node kontrol/check-web.mjs --site     site pages only
//   node kontrol/check-web.mjs --studio   studio only
//
// Part 1, site: the seven site pages (/, /docs/, /research/ and the four SEO
// pages) over http at desktop 1440x900 and mobile 375x812, in TR and EN (the
// mobile EN pass uses the light theme), plus the home page from file://. Every
// load asserts: 0 console / network errors, 0 px horizontal overflow
// (scrollWidth <= innerWidth), no element past the viewport, no upper-case brand,
// no emoji, tabular numerals, the requested language applied with no text of the
// other language visible, and JSON-LD that parses. The desktop TR pass also
// exercises the header (dropdown, language and theme switch), the hero solver and
// the docs code tabs; the mobile pass opens the hamburger menu.
//
// Part 2, studio: eight passes {http://, file://} x {desktop, mobile} x {TR, EN}
// of /studio/ (web/studio/index.html). The file passes open the page straight
// from disk, exactly like a double click, which only works because it loads the
// classic-script bundle web/quboforge.bundle.js. Every pass opens all seven tabs and
// asserts the same rules plus clipped inputs and tab-specific content; the desktop
// TR pass of each protocol clicks through presets, industry views and the ZNE run.
// v0.4.0 adds: the studio opens on the fleet tab, four KPI cards, the road source
// bar, one Google Maps navigation button per vehicle, click-to-add stops on the
// map and the light / dark street map switch (http).
// v0.3.0 adds: the fleet map canvas (tiles via /api/map-tile under http, vector
// base under file://), Google Maps driver links, stop CSV import, dispatch CSV and
// driver sheet downloads, the CNC laser recipe, DXF / cutting sheet / JSON
// downloads, Excel part import, the og-card.png meta tags and the mobile
// ecosystem cards of the home page.
//
// Screenshots and kontrol/web-check-report.json are written next to this file.
// Exit code 1 on any failure.
//
// Playwright is not a dependency of quboforge. The script looks for it in this
// order: PLAYWRIGHT_MODULE (path to a playwright or playwright-core folder),
// a normally resolvable "playwright" package, then node_modules folders of
// sibling projects under the parent directory.

import { readdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { start, SITE_PAGES } from '../server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const UPPER_BRAND = new RegExp(['O', '2', 'I', 'O'].join(''));
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/u;
const TABS = ['lab', 'cut', 'cvrp', 'industry', 'noise', 'pqc', 'grant'];
const ONLY_SITE = process.argv.includes('--site');
const ONLY_STUDIO = process.argv.includes('--studio');
const ONLY_PQC = process.argv.includes('--pqc');
const SITE_ROUTES = SITE_PAGES.filter((p) => p !== '/studio/');
const slug = (route) => (route === '/' ? 'home' : route.replace(/^\/|\/$/g, ''));
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 375, height: 812 };

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function candidateModules() {
  const list = [];
  if (process.env.PLAYWRIGHT_MODULE) list.push(path.resolve(process.env.PLAYWRIGHT_MODULE));
  list.push('playwright');
  if (ONLY_PQC) return list;
  const parent = path.resolve(ROOT, '..');
  const toolDirs = ['.', '_arac', 'arac', 'araclar', '_araclar', '.kontrol-araclari', 'tools', 'app', path.join('kontrol', 'arac')];
  let siblings = [];
  try {
    siblings = (await readdir(parent, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    /* no siblings */
  }
  siblings.sort().reverse(); // newest dated folders first
  for (const name of siblings) {
    for (const tool of toolDirs) {
      for (const pkg of ['playwright', 'playwright-core']) {
        const dir = path.join(parent, name, tool, 'node_modules', pkg);
        if (await exists(path.join(dir, 'package.json'))) list.push(dir);
      }
    }
  }
  return list;
}

async function launchBrowser() {
  const attempts = [];
  for (const candidate of await candidateModules()) {
    let mod;
    try {
      if (candidate === 'playwright') mod = await import('playwright');
      else {
        const entry = (await exists(path.join(candidate, 'index.mjs'))) ? 'index.mjs' : 'index.js';
        mod = await import(pathToFileURL(path.join(candidate, entry)).href);
      }
    } catch (err) {
      attempts.push(`${candidate}: ${String(err.message).split('\n')[0]}`);
      continue;
    }
    const chromium = mod.chromium || (mod.default && mod.default.chromium);
    if (!chromium) continue;
    for (const options of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
      try {
        const browser = await chromium.launch({ headless: true, ...options });
        return { browser, source: `${candidate}${options.channel ? ` (channel ${options.channel})` : ''}` };
      } catch (err) {
        attempts.push(`${candidate} ${JSON.stringify(options)}: ${String(err.message).split('\n')[0]}`);
      }
    }
  }
  throw new Error(`could not launch Chromium through Playwright.\n${attempts.join('\n')}`);
}

// ------------------------------------------------------------------ shared checks

async function pageChecks(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const overflow = Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth;
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('[hidden]')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.right <= window.innerWidth + 0.5) continue;
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') {
          clipped = true;
          break;
        }
      }
      if (!clipped && !el.closest('svg') && !el.closest('math')) offenders.push(`${el.tagName.toLowerCase()}.${el.className || ''} right=${Math.round(rect.right)}`);
    }
    // Phase 1 bug C: four-digit values were clipped inside narrow inputs.
    const clippedInputs = [];
    for (const input of document.querySelectorAll('input[type="number"], input[type="text"]')) {
      if (input.closest('[hidden]') || !input.offsetParent) continue;
      if (input.scrollWidth > input.clientWidth + 2) {
        clippedInputs.push(`${input.id || input.getAttribute('aria-label') || input.dataset.f || 'input'}="${input.value}" (${input.scrollWidth} > ${input.clientWidth})`);
      }
    }
    return {
      overflowPx: Math.max(0, overflow),
      scrollWidth: doc.scrollWidth,
      innerWidth: window.innerWidth,
      offenders: offenders.slice(0, 5),
      clippedInputs: clippedInputs.slice(0, 8),
      inputsChecked: document.querySelectorAll('input[type="number"], input[type="text"]').length,
      text: document.body.innerText,
      html: document.body.innerHTML,
      numeric: getComputedStyle(document.body).fontVariantNumeric,
    };
  });
}

function judge(report, where, checks) {
  const entry = {
    overflowPx: checks.overflowPx,
    scrollWidth: checks.scrollWidth,
    innerWidth: checks.innerWidth,
    offenders: checks.offenders,
    clippedInputs: checks.clippedInputs,
    upperBrand: UPPER_BRAND.test(checks.text) || UPPER_BRAND.test(checks.html),
    emoji: EMOJI.test(checks.text) || EMOJI.test(checks.html),
    tabularNums: /tabular-nums/.test(checks.numeric),
  };
  if (entry.overflowPx > 0 || entry.scrollWidth > entry.innerWidth) report.failures.push(`${where}: horizontal overflow ${entry.overflowPx}px (scrollWidth ${entry.scrollWidth} > innerWidth ${entry.innerWidth})`);
  if (entry.offenders.length) report.failures.push(`${where}: elements past the viewport: ${entry.offenders.join('; ')}`);
  if (entry.clippedInputs.length) report.failures.push(`${where}: clipped inputs: ${entry.clippedInputs.join('; ')}`);
  if (entry.upperBrand) report.failures.push(`${where}: upper-case brand text`);
  if (entry.emoji) report.failures.push(`${where}: emoji found`);
  if (!entry.tabularNums) report.failures.push(`${where}: tabular-nums not active`);
  return entry;
}

async function newContext(browser, pass) {
  const context = await browser.newContext({
    viewport: pass.viewport,
    deviceScaleFactor: pass.mobile ? 2 : 1,
    isMobile: Boolean(pass.mobile),
    hasTouch: Boolean(pass.mobile),
    acceptDownloads: true,
  });
  await context.addInitScript(
    ([lang, theme]) => {
      try {
        localStorage.setItem('quboforge.lang', lang);
        localStorage.setItem('quboforge.theme', theme);
      } catch {
        /* storage may be unavailable; the page falls back to its defaults */
      }
    },
    [pass.lang, pass.theme],
  );
  return context;
}

function watchErrors(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('requestfailed', (req) => errors.push(`requestfailed: ${req.url()}`));
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url()}`);
  });
  return errors;
}

// ------------------------------------------------------------------ part 1: site pages

async function siteContent(page, route, lang) {
  return page.evaluate(
    ([r, l]) => {
      const other = l === 'tr' ? 'en' : 'tr';
      const leaked = [...document.querySelectorAll(`body [lang="${other}"]`)].filter((el) => el.getClientRects().length > 0).length;
      let jsonLd = true;
      for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          JSON.parse(s.textContent);
        } catch {
          jsonLd = false;
        }
      }
      const out = {
        langApplied: document.documentElement.lang === l,
        otherLanguageHidden: leaked === 0,
        titleTranslated: l === 'en' ? document.title === document.documentElement.dataset.titleEn : !/^Page not found/.test(document.title),
        jsonLd,
        canonical: (document.querySelector('link[rel="canonical"]') || {}).href === `https://quboforge.com${r}`,
        whatsapp: Boolean(document.querySelector('a[href="https://wa.me/905017037004"]')),
        h1: document.querySelectorAll('h1').length === 1,
      };
      if (r === '/') {
        const canvas = document.getElementById('phase');
        let inked = false;
        if (canvas && canvas.width) {
          const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) { inked = true; break; }
        }
        out.heroCanvas = inked;
        out.benchCards = document.querySelectorAll('[data-bench]').length === 6;
        out.ecosystemRows = document.querySelectorAll('#ekosistem tbody tr').length === 7;
        // v0.3.0: at <= 680 px the ecosystem table turns into stacked cards; no API name may be cut off.
        const narrow = window.innerWidth <= 680;
        const firstRow = document.querySelector('#ekosistem tbody tr');
        out.ecosystemCards = !narrow || (firstRow && getComputedStyle(firstRow).display === 'block');
        out.ecosystemNoClip = [...document.querySelectorAll('#ekosistem code, #ekosistem b')].every((el) => el.getBoundingClientRect().right <= window.innerWidth + 0.5);
        out.ogCard = (document.querySelector('meta[property="og:image"]') || {}).content === 'https://quboforge.com/assets/og-card.png';
      }
      if (r === '/docs/') out.endpoints = document.querySelectorAll('.endpoint').length === 10;
      if (r === '/research/') out.equations = document.querySelectorAll('.eq math').length >= 8;
      if (r.includes('-')) out.faq = document.querySelectorAll('.faq details').length >= 4;
      return out;
    },
    [route, lang],
  );
}

async function siteInteractions(page, route, pass, report) {
  const tag = `${pass.name}${slug(route) === 'home' ? '' : `-${slug(route)}`}`;
  const out = {};
  if (!pass.mobile) {
    await page.click('.nav details summary');
    out.dropdownOpens = await page.isVisible('.nav .dropdown');
    const dd = await pageChecks(page);
    if (dd.overflowPx > 0 || dd.offenders.length) report.failures.push(`${tag}: open dropdown overflows`);
    await page.keyboard.press('Escape');
    out.dropdownCloses = !(await page.isVisible('.nav .dropdown'));
  } else {
    await page.click('details.menu summary');
    out.menuOpens = await page.isVisible('.menu-panel');
    const box = await page.locator('.menu-panel').boundingBox();
    out.menuInViewport = Boolean(box && box.x >= 0 && box.x + box.width <= pass.viewport.width + 0.5);
    await page.screenshot({ path: path.join(HERE, `site-${tag}-menu.png`) });
    await page.keyboard.press('Escape');
  }
  if (route === '/' && !pass.mobile) {
    await page.click('[data-n="16"]');
    await page.click('#heroSolve');
    await page.waitForTimeout(3000);
    out.heroSolved = await page.evaluate(() => /^\d+ \/ \d+$/.test(document.querySelector('[data-stat="cut"]').textContent.trim()));
    if (await page.locator('#langSelect').isVisible()) await page.selectOption('#langSelect', 'en');
    else await page.click('[data-setlang="en"]');
    out.switchToEnglish = await page.evaluate(() => document.documentElement.lang === 'en' && localStorage.getItem('quboforge.lang') === 'en');
    await page.click('#siteTheme');
    out.switchTheme = (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light';
    const light = await pageChecks(page);
    judge(report, `${tag}/en-light-after-switch`, light);
    await page.screenshot({ path: path.join(HERE, `site-${tag}-switched.png`), fullPage: true });
    await page.click('#siteTheme');
    if (await page.locator('#langSelect').isVisible()) await page.selectOption('#langSelect', 'tr');
    else await page.click('[data-setlang="tr"]');
    out.backToTurkish = await page.evaluate(() => document.documentElement.lang === 'tr');
    await page.click('[data-kind="pip"]');
    out.installTabs = await page.isVisible('#inst-pip');
  }
  if (route === '/docs/' && !pass.mobile) {
    await page.click('#api-solve [data-kind="python"]');
    out.codeTabs = (await page.isVisible('#s-py')) && !(await page.isVisible('#s-curl'));
    out.codeTabsSynced = await page.isVisible('#c-py');
    await page.click('#api-solve .copy');
    await page.waitForTimeout(150);
    out.copyFeedback = (await page.getAttribute('#api-solve .copy', 'data-done')) === '1';
    await page.click('#api-solve [data-kind="curl"]');
  }
  for (const [key, value] of Object.entries(out)) {
    if (value === false) report.failures.push(`${tag}: interaction "${key}" failed`);
  }
  report.interactions[`site-${tag}`] = out;
}

async function runSite(browser, url, report) {
  const passes = [
    { name: 'desktop-tr', viewport: DESKTOP, lang: 'tr', theme: 'dark', interact: true },
    { name: 'mobile-tr', viewport: MOBILE, lang: 'tr', theme: 'dark', mobile: true, interact: true },
    { name: 'desktop-en', viewport: DESKTOP, lang: 'en', theme: 'dark' },
    { name: 'mobile-en-light', viewport: MOBILE, lang: 'en', theme: 'light', mobile: true },
  ];
  for (const pass of passes) {
    const context = await newContext(browser, pass);
    const result = { part: 'site', name: `site-http-${pass.name}`, protocol: 'http', viewport: pass.viewport, lang: pass.lang, theme: pass.theme, pages: {} };
    for (const route of SITE_ROUTES) {
      const page = await context.newPage();
      const errors = watchErrors(page);
      const where = `site-http-${pass.name}${route}`;
      try {
        await page.goto(`${url}${route}`, { waitUntil: 'load' });
        await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
        if (route === '/') await page.waitForTimeout(2900);
        const checks = await pageChecks(page);
        const entry = judge(report, where, checks);
        entry.content = await siteContent(page, route, pass.lang);
        for (const [key, value] of Object.entries(entry.content)) {
          if (value === false) report.failures.push(`${where}: content check "${key}" failed`);
        }
        const file = `site-${pass.name}-${slug(route)}.png`;
        await page.screenshot({ path: path.join(HERE, file), fullPage: true });
        entry.screenshot = file;
        if (pass.interact) await siteInteractions(page, route, pass, report);
        result.pages[route] = entry;
      } catch (err) {
        report.failures.push(`${where}: ${String(err.message || err).split('\n')[0]}`);
      }
      if (errors.length) report.failures.push(`${where}: ${errors.length} console/network error(s): ${errors.slice(0, 3).join(' | ')}`);
      (result.consoleErrors ||= []).push(...errors);
      await page.close();
    }
    report.passes.push(result);
    await context.close();
  }

  // The home page from disk: links to folders must be rewritten to index.html.
  const pass = { name: 'file-desktop-tr', viewport: DESKTOP, lang: 'tr', theme: 'dark' };
  const context = await newContext(browser, pass);
  const page = await context.newPage();
  const errors = watchErrors(page);
  const fileUrl = pathToFileURL(path.join(ROOT, 'web', 'index.html')).href;
  const result = { part: 'site', name: 'site-file-desktop-tr', protocol: 'file', url: fileUrl, pages: {} };
  try {
    await page.goto(fileUrl, { waitUntil: 'load' });
    await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
    await page.waitForTimeout(2900);
    const entry = judge(report, 'site-file-desktop-tr/', await pageChecks(page));
    entry.content = {
      protocol: (await page.evaluate(() => document.body.dataset.protocol)) === 'file',
      folderLinksRewritten: await page.evaluate(() => [...document.querySelectorAll('.nav a[href]')].every((a) => /index\.html(#.*)?$/.test(a.getAttribute('href')))),
    };
    for (const [key, value] of Object.entries(entry.content)) if (value === false) report.failures.push(`site-file-desktop-tr: content check "${key}" failed`);
    await page.click('.nav a[href^="./docs/"]');
    await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
    entry.content.navigatesToDocs = /\/docs\/index\.html$/.test(page.url());
    if (!entry.content.navigatesToDocs) report.failures.push('site-file-desktop-tr: navigation to docs/index.html failed');
    result.pages['/'] = entry;
  } catch (err) {
    report.failures.push(`site-file-desktop-tr: ${String(err.message || err).split('\n')[0]}`);
  }
  if (errors.length) report.failures.push(`site-file-desktop-tr: ${errors.length} console/network error(s): ${errors.slice(0, 3).join(' | ')}`);
  result.consoleErrors = errors;
  report.passes.push(result);
  await context.close();
}

// ------------------------------------------------------------------ part 2: studio

async function tabContent(page, tab) {
  return page.evaluate((name) => {
    const inked = (id) => {
      const canvas = document.getElementById(id);
      if (!canvas || !canvas.width) return false;
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return true;
      return false;
    };
    const q = (sel) => document.querySelectorAll(sel).length;
    const hidden = (id) => document.getElementById(id).hidden;
    if (name === 'lab') {
      return {
        qasmHeader: document.getElementById('qasmCode').textContent.startsWith('OPENQASM 3.0;'),
        trajectoriesDrawn: inked('labTraj'),
        energyDrawn: inked('labEnergy'),
        metrics: q('#labMetrics .metric') >= 5,
        siteBar: q('.sitebar a, .footer-site-nav a') >= 9,
      };
    }
    if (name === 'cut') {
      const savedMetric = document.querySelectorAll('#cutMetrics .metric b')[2];
      return {
        classicSheets: q('#cutBase svg') > 0,
        forgeSheets: q('#cutOpt svg') > 0,
        parts: q('#cutOpt rect.part') > 0,
        metrics: q('#cutMetrics .metric') >= 6,
        partCards: q('#cutParts .part-card') >= 3 && q('#cutParts .part-card input[type="number"]') >= 9,
        families: q('#cutFamilies tbody tr') >= 3,
        noError: hidden('cutError'),
        exportButtons: q('#cutExport button:not([disabled])') === 3,
        // The default glass facade recipe opens with a real saving (no more "0 TL" first impression).
        defaultSavesSheets: !savedMetric || document.querySelector('[data-preset="glass_facade"]').getAttribute('aria-pressed') !== 'true' || Number(savedMetric.textContent.replace(/\D/g, '')) >= 1,
      };
    }
    if (name === 'cvrp') {
      const geo = document.querySelector('[data-cvrp-preset="grid24"]').getAttribute('aria-pressed') !== 'true';
      return {
        classicRoutes: q('#cvrpBase polyline.route') > 0,
        forgeRoutes: q('#cvrpOpt polyline.route') > 0,
        stops: q('#cvrpOpt circle.stop') >= 8,
        metrics: q('#cvrpMetrics .metric') >= 6,
        routeTable: q('#cvrpRoutes tbody tr') > 1,
        mapDrawn: inked('cvrpMap'),
        drivers: q('#cvrpDrivers .driver') >= 1,
        googleLinks: !geo || q('#cvrpDrivers a[href^="https://www.google.com/maps/dir/?api=1&origin="]') >= q('#cvrpDrivers .driver'),
        stopCards: !geo || q('#cvrpStops .stop-card') >= 15,
        attribution: document.getElementById('cvrpAttrib').textContent.length > 0,
        noError: hidden('cvrpError'),
        // v0.4.0: four plain-language result cards, the road source bar and one navigation button per vehicle
        kpiCards: q('#cvrpKpis .kpi') === 4,
        roadBar: !geo || !hidden('cvrpRoadBar'),
        navButtons: !geo || q('#cvrpDrivers a.gmaps-nav') >= q('#cvrpDrivers .driver'),
        roadBadge: document.getElementById('cvrpRoadBadge').dataset.state,
      };
    }
    if (name === 'industry') {
      return {
        rosterTables: q('#rosterBase table tbody tr') >= 14 && q('#rosterOpt table tbody tr') >= 14,
        rosterMetrics: q('#rosterMetrics .metric') >= 5,
        loadDrawn: q('#loadBase svg') > 0 && q('#loadOpt svg') > 0 && q('#loadOpt polygon.face-z') > 10,
        loadMetrics: q('#loadMetrics .metric') >= 5,
        energyChart: q('#energyChart rect.band') === 24 && q('#energyChart polyline.grid-opt') === 1 && q('#energyChart polygon.pv-area') === 1,
        energyJobs: q('#energyJobs tbody tr') === 6,
        noError: hidden('rosterError') && hidden('loadError') && hidden('energyError'),
      };
    }
    if (name === 'noise') {
      return {
        points: q('#zneChart circle.zne-point') === 3,
        fit: q('#zneChart polyline.zne-fit') === 1 && q('#zneChart polygon.zne-est') === 1,
        metrics: q('#zneMetrics .metric') >= 6,
        table: q('#zneTable tbody tr') === 3,
        noError: hidden('zneError'),
      };
    }
    if (name === 'pqc') {
      return {
        solvers: q('#svpResults tbody tr') === 7,
        sampledQasm: document.getElementById('svpQasm').textContent.startsWith('OPENQASM 3.0;'),
        scaleProfiles: q('.pqc-scale') === 6,
        fullVector: q('.pqc-vector-row') === 5,
        fileMode: document.getElementById('auditRun').disabled === (location.protocol === 'file:'),
        noError: hidden('svpError') && hidden('auditError'),
      };
    }
    return {
      benchmarkRendered: q('#benchBody table') > 0 || q('#benchBody .cmd') > 0,
      benchmarkTables: q('#benchBody table'),
      architecture: q('.arch svg') === 1,
      budgetRows: q('#p-grant tfoot td') > 0,
    };
  }, tab);
}

async function settle(page) {
  await page.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 180000 });
  await page.waitForTimeout(250);
}

async function interactions(page, pass, report) {
  const tag = pass.name;
  const out = {};
  if (await page.locator('[data-workspace-mode="research"]').count()) await page.click('[data-workspace-mode="research"]');
  await page.click('#t-lab');
  await page.click('[data-mode="bsb"]');
  await page.click('#labRun');
  await settle(page);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(HERE, `${tag}-lab-bsb.png`), fullPage: true });
  await page.click('[data-mode="qaoa"]');
  await page.selectOption('#labDepth', '2');
  await page.click('#labRun');
  await settle(page);
  const qaoaCode = await page.textContent('#qasmCode');
  out.qaoaQasmNumeric = qaoaCode.startsWith('OPENQASM 3.0;') && !qaoaCode.includes('input float');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#qasmDownload')]);
  out.qasmDownload = /^quboforge-qaoa-n\d+-seed\d+\.qasm$/.test(download.suggestedFilename());
  if (pass.protocol === 'http') await download.saveAs(path.join(HERE, 'sample-qaoa-circuit.qasm'));

  if (await page.locator('[data-workspace-mode="business"]').count()) await page.click('[data-workspace-mode="business"]');
  await page.click('#t-cut');
  await page.click('[data-preset="furniture_mdf"]');
  await settle(page);
  const mdf = await tabContent(page, 'cut');
  out.mdfPreset = mdf.forgeSheets && mdf.noError;
  out.mdfGuillotineMode = (await page.getAttribute('[data-cutmode="guillotine"]', 'aria-pressed')) === 'true';
  const mdfChecks = await pageChecks(page);
  out.mdfInputsNotClipped = mdfChecks.clippedInputs.length === 0;
  if (!out.mdfInputsNotClipped) report.failures.push(`${tag}: clipped inputs after MDF preset: ${mdfChecks.clippedInputs.join('; ')}`);
  await page.screenshot({ path: path.join(HERE, `${tag}-cut-mdf.png`), fullPage: true });
  await page.click('[data-cutmode="free"]');
  await page.click('#cutRun');
  await settle(page);
  out.freeModeRun = (await tabContent(page, 'cut')).forgeSheets;

  // v0.3.0: CNC laser recipe, DXF / cutting sheet / JSON downloads, CSV import.
  await page.click('[data-preset="laser_steel_mix"]');
  await settle(page);
  out.laserSavesSheets = await page.evaluate(() => Number(document.querySelectorAll('#cutMetrics .metric b')[2].textContent.replace(/\D/g, '')) >= 1);
  const [dxf] = await Promise.all([page.waitForEvent('download'), page.click('#cutDxf')]);
  out.dxfDownload = /^quboforge-laser-steel-mix-\d+-plaka-\d{4}-\d{2}-\d{2}\.dxf$/.test(dxf.suggestedFilename());
  if (pass.protocol === 'http') await dxf.saveAs(path.join(HERE, 'sample-laser-plan.dxf'));
  const [sheetHtml] = await Promise.all([page.waitForEvent('download'), page.click('#cutSheet')]);
  out.cutSheetDownload = /\.html$/.test(sheetHtml.suggestedFilename());
  const [planJson] = await Promise.all([page.waitForEvent('download'), page.click('#cutJson')]);
  out.planJsonDownload = /\.json$/.test(planJson.suggestedFilename());
  await page.click('#cutImport summary');
  await page.fill('#cutCsv', 'Parça Adı\tEn (mm)\tBoy (mm)\tAdet\tDöndürülebilir (1/0)\nYan sac\t1.450\t980\t6\t1\nTaban\t960\t700\t4\t1');
  await page.click('#cutCsvApply');
  await settle(page);
  out.csvImport = await page.evaluate(() => document.querySelectorAll('#cutParts .part-card').length === 2 && document.querySelector('#cutParts input[data-f="w"]').value === '1450');
  out.csvImportRun = (await tabContent(page, 'cut')).forgeSheets;
  await page.screenshot({ path: path.join(HERE, `${tag}-cut-csv.png`), fullPage: true });

  // v0.3.0: real-map fleet routing (Istanbul recipe by default).
  await page.click('#t-cvrp');
  await settle(page);
  const real = await tabContent(page, 'cvrp');
  out.cvrpRealMap = real.mapDrawn && real.googleLinks && real.stopCards;
  await page.click('#mapZoomIn');
  await page.click('[data-cvrp-layer="classic"]');
  out.cvrpClassicLayer = (await page.getAttribute('[data-cvrp-layer="classic"]', 'aria-pressed')) === 'true' && (await tabContent(page, 'cvrp')).mapDrawn;
  await page.click('[data-cvrp-layer="forge"]');
  await page.click('#mapReset');
  await page.click('#cvrpImport summary');
  await page.fill('#cvrpCsv', 'Ad;Enlem;Boylam;Talep\nGebze Plastikçiler OSB;40,856;29,417;9');
  await page.click('#cvrpCsvApply');
  await settle(page);
  out.cvrpCsvImport = await page.evaluate(() => document.querySelectorAll('#cvrpStops .stop-card').length === 20);
  if (pass.protocol === 'file') {
    // Offline gazetteer search (the http pass would reach the real geocoder).
    await page.fill('#cvrpAddr', 'ikitelli osb');
    await page.click('#cvrpAddrBtn');
    await settle(page);
    out.cvrpAddressSearch = (await page.$$('#cvrpAddrResults [data-addr-add]')).length >= 1;
  }
  const [dispatch] = await Promise.all([page.waitForEvent('download'), page.click('#cvrpCsvDl')]);
  out.dispatchCsv = /^quboforge-sefer-emri-istanbul_osb-\d{4}-\d{2}-\d{2}\.csv$/.test(dispatch.suggestedFilename());
  const [driverSheet] = await Promise.all([page.waitForEvent('download'), page.click('#cvrpSheet')]);
  out.driverSheet = /\.html$/.test(driverSheet.suggestedFilename());
  await page.screenshot({ path: path.join(HERE, `${tag}-cvrp-map.png`), fullPage: true });
  // v0.4.0: click-to-add a stop on the map (top-left corner: outside the 36 px fit padding, away from the pins).
  const before = await page.evaluate(() => document.querySelectorAll('#cvrpStops .stop-card').length);
  await page.click('#mapAddStop');
  await page.click('#cvrpMap', { position: { x: 6, y: 6 } });
  await settle(page);
  out.cvrpMapAddStop = (await page.evaluate(() => document.querySelectorAll('#cvrpStops .stop-card').length)) === before + 1;
  await page.click('#mapAddStop');
  out.cvrpMapAddStopOff = (await page.getAttribute('#mapAddStop', 'aria-pressed')) === 'false';
  if (pass.protocol === 'http') {
    await page.click('[data-basemap="dark"]');
    out.cvrpBasemapDark = (await page.getAttribute('[data-basemap="dark"]', 'aria-pressed')) === 'true' && (await tabContent(page, 'cvrp')).mapDrawn;
    await page.click('[data-basemap="light"]');
  }
  await page.click('[data-cvrp-preset="grid24"]');
  await settle(page);
  await page.fill('#cvrpSeed', '7');
  await page.click('#cvrpRun');
  await settle(page);
  out.cvrpRerun = (await tabContent(page, 'cvrp')).forgeRoutes;
  await page.click('[data-cvrp-preset="ankara_ostim"]');
  await settle(page);
  out.cvrpAnkara = (await tabContent(page, 'cvrp')).googleLinks;

  await page.click('#t-industry');
  await settle(page);
  for (const view of ['load', 'energy', 'roster']) {
    await page.click(`[data-ind="${view}"]`);
    await page.waitForSelector(`#ind-${view}:not([hidden])`);
    await page.screenshot({ path: path.join(HERE, `${tag}-industry-${view}.png`), fullPage: true });
    const checks = await pageChecks(page);
    if (checks.clippedInputs.length) report.failures.push(`${tag}/industry-${view}: clipped inputs: ${checks.clippedInputs.join('; ')}`);
    if (checks.overflowPx > 0) report.failures.push(`${tag}/industry-${view}: horizontal overflow ${checks.overflowPx}px`);
  }
  await page.fill('#rosRest', '8');
  await page.click('#rosterRun');
  await settle(page);
  out.rosterRerun = (await tabContent(page, 'industry')).rosterTables;
  await page.click('[data-ind="energy"]');
  await page.fill('#enT3', '7.5');
  await page.click('#energyRun');
  await settle(page);
  out.energyRerun = (await tabContent(page, 'industry')).energyChart;

  if (await page.locator('[data-workspace-mode="research"]').count()) await page.click('[data-workspace-mode="research"]');
  await page.click('#t-noise');
  await settle(page);
  await page.fill('#zneP2', '2');
  await page.click('#zneRun');
  await settle(page);
  out.zneRerun = (await tabContent(page, 'noise')).points;
  await page.screenshot({ path: path.join(HERE, `${tag}-noise-p2.png`), fullPage: true });

  // The site bar leads back to the home page under both protocols.
  const home = await page.getAttribute('.sitebar-brand', 'href');
  out.siteBarHomeLink = pass.protocol === 'file' ? home === '../index.html' : home === '../';

  for (const [key, value] of Object.entries(out)) {
    if (value === false) report.failures.push(`${tag}: interaction "${key}" failed`);
  }
  report.interactions[tag] = out;
}

async function runStudio(browser, url, report) {
  const fileUrl = pathToFileURL(path.join(ROOT, 'web', 'studio', 'index.html')).href;
  report.studioFileUrl = fileUrl;
  const passes = [];
  for (const protocol of ['http', 'file']) {
    passes.push(
      { name: `studio-${protocol}-desktop-tr`, protocol, viewport: DESKTOP, lang: 'tr', theme: 'dark', interact: true },
      { name: `studio-${protocol}-mobile-tr`, protocol, viewport: MOBILE, lang: 'tr', theme: 'dark', mobile: true },
      { name: `studio-${protocol}-desktop-en`, protocol, viewport: DESKTOP, lang: 'en', theme: 'dark' },
      { name: `studio-${protocol}-mobile-en-light`, protocol, viewport: MOBILE, lang: 'en', theme: 'light', mobile: true },
    );
  }
  for (const pass of passes) {
    const context = await newContext(browser, pass);
    const page = await context.newPage();
    const consoleErrors = watchErrors(page);
    const target = (pass.protocol === 'file' ? fileUrl : `${url}/studio/`) + (ONLY_PQC ? '#pqc' : '');
    const result = { part: 'studio', name: pass.name, protocol: pass.protocol, viewport: pass.viewport, lang: pass.lang, theme: pass.theme, tabs: {} };
    try {
      await page.goto(target, { waitUntil: 'load' });
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      result.servedProtocol = await page.evaluate(() => document.body.dataset.protocol);
      if (result.servedProtocol !== pass.protocol) report.failures.push(`${pass.name}: page reports protocol ${result.servedProtocol}`);
      result.langApplied = await page.evaluate(() => document.documentElement.lang);
      if (result.langApplied !== pass.lang) report.failures.push(`${pass.name}: language ${result.langApplied} instead of ${pass.lang}`);
      // v0.4.0: without a #hash the studio opens on the fleet tab.
      result.defaultTab = await page.evaluate(() => (document.querySelector('.tab[aria-selected="true"]') || {}).id);
      const expectedTab = ONLY_PQC ? 't-pqc' : 't-cvrp';
      if (result.defaultTab !== expectedTab) report.failures.push(`${pass.name}: opens on ${result.defaultTab} instead of ${expectedTab}`);
      for (const tab of ONLY_PQC ? ['pqc'] : TABS) {
        const mode = ['lab', 'noise', 'hardware', 'pqc', 'grant'].includes(tab) ? 'research' : 'business';
        if (await page.locator(`[data-workspace-mode="${mode}"]`).count()) await page.click(`[data-workspace-mode="${mode}"]`);
        await page.click(`#t-${tab}`);
        await page.waitForSelector(`#p-${tab}:not([hidden])`);
        await settle(page);
        if (tab === 'grant') await page.waitForFunction(() => document.querySelector('#benchBody table, #benchBody .cmd'), null, { timeout: 30000 });
        await page.waitForTimeout(tab === 'lab' ? 1800 : 200);
        const checks = await pageChecks(page);
        const where = `${pass.name}/${tab}`;
        const entry = judge(report, where, checks);
        entry.content = await tabContent(page, tab);
        entry.otherLanguageHidden = await page.evaluate((l) => [...document.querySelectorAll(`body [lang="${l === 'tr' ? 'en' : 'tr'}"]`)].every((el) => el.getClientRects().length === 0), pass.lang);
        if (!entry.otherLanguageHidden) report.failures.push(`${where}: site bar shows the other language`);
        const file = `${pass.name}-${tab}.png`;
        await page.screenshot({ path: path.join(HERE, file), fullPage: true });
        entry.screenshot = file;
        result.tabs[tab] = entry;
        for (const [key, value] of Object.entries(entry.content)) {
          if (value === false) report.failures.push(`${where}: content check "${key}" failed`);
        }
      }
      if (ONLY_PQC && pass.protocol === 'http') {
        // This browser fixture renders the positive audit state without outbound DNS or TLS.
        const group = { mode: 'hybrid', group: 'X25519MLKEM768' };
        await page.route('**/api/pqc-audit', (route) => route.fulfill({ json: {
          domain: 'audit.example.com', ip: '2001:4860:4860::8888', port: 443, protocol: 'TLSv1.3', tls13: true,
          keyExchange: group, hybridProbe: { status: 'default', keyExchange: group },
          score: 90, breakdown: { tls13: 25, hybrid: 50, trustedCertificate: 15, pqAuthentication: 0 },
          hnDlRisk: 'mitigated', tested: '2026-12-04T00:00:00Z', cipher: 'TLS_AES_256_GCM_SHA384',
          certificate: { certificateSignature: 'ECDSA/SHA-256', publicKey: 'ec', curve: 'prime256v1',
            trusted: true, hostnameMatches: true, chain: [{ algorithm: 'ECDSA/SHA-256' }] },
          recipes: Object.fromEntries(['nginx', 'caddy', 'node', 'cloudflare'].map((id) => [id,
            { snippet: 'X25519MLKEM768', verify: 'openssl s_client -groups X25519MLKEM768 -tls1_3' }])),
        } }));
        await page.fill('#auditDomain', 'audit.example.com');
        await page.click('#auditRun');
        await page.waitForSelector('#auditResults meter[value="90"]');
        await page.selectOption('#auditPlatform', 'cloudflare');
        await settle(page);
        result.auditFixture = judge(report, `${pass.name}/pqc-audit-fixture`, await pageChecks(page));
        const file = `${pass.name}-pqc-audit-fixture.png`;
        await page.screenshot({ path: path.join(HERE, file), fullPage: true });
        result.auditFixture.screenshot = file;
      }
      if (pass.interact && !ONLY_PQC) await interactions(page, pass, report);
    } catch (err) {
      report.failures.push(`${pass.name}: ${String(err.message || err).split('\n')[0]}`);
    }
    result.consoleErrors = consoleErrors;
    if (consoleErrors.length) report.failures.push(`${pass.name}: ${consoleErrors.length} console/network error(s): ${consoleErrors.slice(0, 3).join(' | ')}`);
    report.passes.push(result);
    await context.close();
  }
}

// ------------------------------------------------------------------ main

async function main() {
  const offlineFetch = async () => { throw new Error('External network is disabled in the PQC browser check'); };
  const { server, url } = await start(0, '127.0.0.1', ONLY_PQC
    ? { workers: 0, fetch: offlineFetch, pqc: { resolve: offlineFetch, connect: offlineFetch } } : {});
  const report = { url, startedAt: new Date().toISOString(), playwright: null, pages: SITE_PAGES, passes: [], interactions: {}, failures: [] };
  let browser;
  try {
    const launched = await launchBrowser();
    browser = launched.browser;
    report.playwright = launched.source;
    report.browserVersion = browser.version();
    if (!ONLY_STUDIO && !ONLY_PQC) await runSite(browser, url, report);
    if (!ONLY_SITE || ONLY_PQC) await runStudio(browser, url, report);
  } catch (err) {
    report.failures.push(`fatal: ${String(err.message || err)}`);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  report.ok = report.failures.length === 0;
  report.finishedAt = new Date().toISOString();
  report.summary = {
    sitePageLoads: report.passes.filter((p) => p.part === 'site').reduce((a, p) => a + Object.keys(p.pages).length, 0),
    studioPasses: report.passes.filter((p) => p.part === 'studio').length,
    failures: report.failures.length,
  };
  const reportName = ONLY_PQC ? 'pqc-web-check-report.json' : 'web-check-report.json';
  await writeFile(path.join(HERE, reportName), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(report.ok ? 'web check: PASS' : `web check: FAIL\n- ${report.failures.join('\n- ')}`);
  console.log(`report: kontrol/${reportName} (${report.summary.sitePageLoads} site page loads, ${report.summary.studioPasses} studio passes: http + file, desktop + mobile, TR + EN)`);
  process.exitCode = report.ok ? 0 : 1;
}

main();

// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { start, RateLimiter } from '../server.mjs';

const MAX_BODY = 64 * 1024;
const expectedHeaders = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(self)',
};

function securityHeaders(response) {
  for (const [name, value] of Object.entries(expectedHeaders)) assert.equal(response.headers.get(name), value, name);
}

async function withServer(fn, options = {}) {
  const { server, url } = await start(0, '127.0.0.1', { workers: 0, env: {}, ...options });
  try { await fn(url, server); }
  finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}

const solveBody = JSON.stringify({ qubo: { '0,0': -1 }, n: 1, solver: 'bruteforce' });
const post = (url, body = solveBody, headers = {}) => fetch(`${url}/api/solve`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
});

// No Content-Length: exercises the streaming byte counter independently of the
// declared-length shortcut. Buffers also let us split a UTF-8 character.
function chunkedPost(url, chunks) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${url}/api/solve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
    }, res => {
      const body = [];
      res.on('data', chunk => body.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: new Headers(res.headers), body: Buffer.concat(body).toString() }));
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('security: headers on HTML, assets, redirects, API success and errors; studio needs no login', async () => {
  await withServer(async url => {
    for (const [route, status] of [
      ['/', 200], ['/studio/', 200], ['/assets/site.css', 200], ['/docs', 301],
      ['/missing', 404], ['/api/health', 200], ['/api/map-config', 200], ['/api/missing', 404],
    ]) {
      const res = await fetch(url + route, { redirect: 'manual' });
      assert.equal(res.status, status, route);
      securityHeaders(res);
      await res.text();
    }
    const malformed = await post(url, '{bad json');
    assert.equal(malformed.status, 400);
    securityHeaders(malformed);
    const solved = await post(url);
    assert.equal(solved.status, 200);
    securityHeaders(solved);
  });
});

test('security: JSON body accepts exactly 64 KiB and returns HTTP 413 one byte over', async () => {
  await withServer(async url => {
    const exact = solveBody + ' '.repeat(MAX_BODY - Buffer.byteLength(solveBody));
    assert.equal(Buffer.byteLength(exact), MAX_BODY);
    assert.equal((await post(url, exact)).status, 200);
    const res = await post(url, exact + ' ');
    assert.equal(res.status, 413);
    securityHeaders(res);
    assert.deepEqual(await res.json(), { error: 'Payload Too Large' });
    assert.equal((await post(url)).status, 200, 'server still accepts subsequent requests');
  });
});

test('security: chunked UTF-8 JSON is limited by bytes rather than characters', async () => {
  await withServer(async url => {
    const prefix = solveBody.slice(0, -1) + ',"note":"';
    const suffix = '"}';
    const content = prefix + 'ğ'.repeat(Math.floor((MAX_BODY - Buffer.byteLength(prefix + suffix)) / 2));
    const exact = Buffer.from(content + ' '.repeat(MAX_BODY - Buffer.byteLength(content + suffix)) + suffix);
    assert.equal(exact.length, MAX_BODY);
    const accepted = await chunkedPost(url, [exact.subarray(0, prefix.length + 1), exact.subarray(prefix.length + 1)]);
    assert.equal(accepted.status, 200);
    const rejected = await chunkedPost(url, [exact, Buffer.from(' ')]);
    assert.equal(rejected.status, 413);
    securityHeaders(rejected);
    assert.deepEqual(JSON.parse(rejected.body), { error: 'Payload Too Large' });
  });
});

test('security: default global limit is 60 API requests per IP per minute', async () => {
  await withServer(async url => {
    for (let i = 0; i < 60; i++) {
      const res = await fetch(`${url}/api/health`);
      assert.equal(res.status, 200, `request ${i + 1}`);
      await res.json();
    }
    const blocked = await fetch(`${url}/api/health`);
    assert.equal(blocked.status, 429);
    securityHeaders(blocked);
    const data = await blocked.json();
    assert.equal(data.error, 'rate_limit_exceeded');
    assert.ok(Number.isInteger(data.retryAfterSec) && data.retryAfterSec >= 1 && data.retryAfterSec <= 60);
    assert.equal(blocked.headers.get('Retry-After'), String(data.retryAfterSec));
  });
});

test('security: configured limit spans endpoints; forwarded IP cannot spoof it by default', async () => {
  await withServer(async url => {
    assert.equal((await fetch(`${url}/api/health`)).status, 200);
    assert.equal((await fetch(`${url}/api/missing`)).status, 404);
    const res = await post(url, solveBody, { 'X-Forwarded-For': '198.51.100.99', Origin: 'http://localhost:3210' });
    assert.equal(res.status, 429);
    const body = await res.json();
    assert.deepEqual(body, { error: 'rate_limit_exceeded', retryAfterSec: Number(res.headers.get('Retry-After')) });
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3210');
    assert.equal((await fetch(url)).status, 200, 'static responses are outside the API limit');
  }, { env: { API_RATE_LIMIT_PER_MIN: '2' } });
});

test('security: API_RATE_LIMIT_PER_MIN=0 bypasses global and category limits for load tests', async () => {
  await withServer(async (url, server) => {
    for (let i = 0; i < 65; i++) {
      const res = await fetch(`${url}/api/health`);
      assert.equal(res.status, 200);
      await res.json();
    }
    assert.equal((await post(url)).status, 200);
    assert.equal((await post(url)).status, 200);
    assert.equal(server.quboforge.apiLimiter.hits.size, 0);
    assert.equal(server.quboforge.limiter.hits.size, 0);
  }, { env: { API_RATE_LIMIT_PER_MIN: '0' }, rateLimit: { other: 1, compute: 1 } });
});

test('security: sliding window releases individual requests, isolates IPs and prunes expired state', () => {
  let now = 0;
  const limiter = new RateLimiter({ api: 2 }, 60000, () => now);
  try {
    assert.equal(limiter.check('a', 'api').ok, true);
    now = 30000;
    assert.equal(limiter.check('a', 'api').ok, true);
    now = 59999;
    assert.equal(limiter.check('a', 'api').ok, false);
    assert.equal(limiter.check('b', 'api').ok, true);
    now = 60000;
    assert.equal(limiter.check('a', 'api').ok, true);
    now = 60001;
    const blocked = limiter.check('a', 'api');
    assert.equal(blocked.ok, false, 'a fixed window would allow another burst here');
    assert.equal(blocked.retryAfter, 30);
    now = 90000;
    assert.equal(limiter.check('a', 'api').ok, true);
    now = 150000;
    limiter.prune();
    assert.equal(limiter.hits.size, 0);
  } finally { limiter.close(); }
});

test('security: trusted origins, optional origins and origin-free API clients can POST', async () => {
  await withServer(async url => {
    for (const origin of [url, 'https://quantum.o2io.com.tr', 'http://127.0.0.1:9876',
      'http://localhost:12345', 'http://localhost', 'https://factory.example', 'https://erp.example']) {
      const res = await post(url, solveBody, { Origin: origin });
      assert.equal(res.status, 200, origin);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(res.headers.get('Vary'), 'Origin');
      securityHeaders(res);
    }
    const cli = await post(url);
    assert.equal(cli.status, 200);
    assert.equal(cli.headers.get('Access-Control-Allow-Origin'), null);
  }, { env: { ALLOWED_ORIGINS: 'https://factory.example, https://erp.example' } });
});

test('security: untrusted and malformed origins receive clean 403 JSON without CORS permission', async () => {
  await withServer(async url => {
    for (const origin of ['https://evil.example', 'https://quantum.o2io.com.tr.evil.example',
      'http://localhost.evil.example:3000', 'http://127.0.0.1.evil.example', 'null',
      'https://localhost:3000', 'http://localhost:3000/path', 'http://user@localhost:3000', 'not-an-origin']) {
      const res = await post(url, solveBody, { Origin: origin });
      assert.equal(res.status, 403, origin);
      assert.deepEqual(await res.json(), { error: 'origin_not_allowed' });
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
      securityHeaders(res);
    }
    const read = await fetch(`${url}/api/health`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(read.headers.get('Access-Control-Allow-Origin'), null);
  });
});

test('security: preflight permits trusted JSON requests and rejects untrusted origins', async () => {
  await withServer(async url => {
    const res = await fetch(`${url}/api/solve`, {
      method: 'OPTIONS', headers: { Origin: 'https://quantum.o2io.com.tr',
        'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://quantum.o2io.com.tr');
    assert.match(res.headers.get('Access-Control-Allow-Methods'), /POST/);
    assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
    securityHeaders(res);
    assert.equal((await fetch(`${url}/api/solve`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })).status, 403);
  });
});

test('Open-Core: three bilingual paths, all studio features free and direct o2io SVG contact links', async () => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const section = html.match(/<section[^>]+id="open-core"[\s\S]*?<\/section>/)?.[0];
  assert.ok(section, 'dedicated Open-Core section');
  for (const [tr, en] of [
    ['Açık Kaynak &amp; Kurumsal Çözümler (Open-Core)', 'Open Source &amp; Enterprise Solutions (Open-Core)'],
    ['Açık Kaynak Çekirdek', 'Open-Source Core'],
    ['Apache-2.0 · Ücretsiz', 'Apache-2.0 · Free'],
    ['Kurumsal Kurulum &amp; ERP/CNC Entegrasyonu', 'Enterprise Deployment &amp; ERP/CNC Integration'],
    ['QuboForge Cloud &amp; Destek SLA', 'QuboForge Cloud &amp; Support SLA'],
  ]) {
    assert.ok(section.includes(`<span lang="tr">${tr}</span>`), tr);
    assert.ok(section.includes(`<span lang="en">${en}</span>`), en);
  }
  const paths = [...section.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g)];
  assert.equal(paths.length, 3);
  for (const [, article] of paths) {
    const trCount = (article.match(/lang="tr"/g) || []).length;
    assert.ok(trCount >= 2);
    assert.equal(trCount, (article.match(/lang="en"/g) || []).length);
  }
  assert.match(section, /%100 açık kaynak, ücretsiz ve giriş gerektirmeden/);
  assert.match(section, /100% open source, free and requires no login/);
  for (const text of ['Mermer/Sac/Filo/Vardiya', 'Marble/Sheet/Fleet/Shift', 'CNC DXF', 'Usta Başı Föyü',
    'foreman cutting sheets', 'IBM QPU benchmark', 'Logo/Mikro/SAP', 'kamera tabanlı', 'camera-based',
    'Çoklu kullanıcı', 'multiple users', 'bulut kesim/sefer arşivi', 'cloud cutting/trip archives',
    'canlı trafik API yönetimi', 'live traffic API management', 'isteğe bağlıdır', 'optional']) assert.ok(section.includes(text), text);
  assert.match(section, /href="\.\/studio\/"/);
  for (const href of ['https://wa.me/905017037004', 'mailto:iletisim@o2io.com.tr']) {
    const link = [...section.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].find(m => m[1] === href);
    assert.ok(link, href);
    assert.match(link[2], /<svg[^>]*aria-hidden="true"/);
    assert.match(link[2], /o2io/);
    assert.match(link[2], /lang="tr"/);
    assert.match(link[2], /lang="en"/);
  }
  assert.equal((section.match(/lang="tr"/g) || []).length, (section.match(/lang="en"/g) || []).length);
  assert.doesNotMatch(section, /<form\b|type="password"|href="[^\"]*(?:login|checkout|subscribe)/i);
  assert.doesNotMatch(section, new RegExp(['O', '2', 'I', 'O'].join('')));
  assert.doesNotMatch(section, /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/u);
});
